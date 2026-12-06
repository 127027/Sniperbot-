// Read-only bounded discovery intake. On-chain create events are tracking
// leads, never MEME classification, market quotes, risk PASS or BUY authority.
import path from "node:path";
import {createHash} from "node:crypto";
import {readJson,writeJsonAtomic,withFileLock} from "../storage/index.mjs";
import {createCandidate,makeAssetId} from "../core/index.mjs";
const WSOL="So11111111111111111111111111111111111111112";
const USDC="EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const QUOTES=new Set([WSOL,USDC]);
const chain="solana:mainnet-beta",at=Date.parse,iso=n=>new Date(n).toISOString();
const address=x=>typeof x==="string"&&/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x);
const sig=x=>typeof x==="string"&&/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(x);
const ts=x=>typeof x==="string"&&Number.isFinite(at(x))&&iso(at(x))===x;
const LIMIT=512,TTL=3600000;
const file=d=>path.join(d,"opportunities","pumpswap-leads.json");
const key=e=>createHash("sha256").update(JSON.stringify([e.signature,e.pool_address])).digest("hex");
function verifiedLead(e,now){
 return e?.event_type==="CreatePoolEvent"&&e.stream==="new_pools"&&["SCOPED_PROGRAM_LOG","CONFIRMED_INNER_INSTRUCTION"].includes(e.evidence)&&sig(e.signature)&&Number.isSafeInteger(e.slot)&&e.slot>0&&address(e.pool_address)&&address(e.base_mint)&&address(e.quote_mint)&&new Set([e.pool_address,e.base_mint,e.quote_mint]).size===3&&ts(e.received_at)&&ts(e.parsed_at)&&at(e.received_at)<=at(e.parsed_at)&&at(e.parsed_at)<=now;
}
const init=()=>({schema_version:"a02.pumpswap-leads.v1",mode:"PAPER_ONLY",no_trade:true,leads:[],evicted_count:0,updated_at:null});
function validateState(s,now){
 if(s?.schema_version!=="a02.pumpswap-leads.v1"||s.mode!=="PAPER_ONLY"||s.no_trade!==true||!Array.isArray(s.leads)||s.leads.length>LIMIT||!Number.isSafeInteger(s.evicted_count)||s.evicted_count<0||s.leads.some(e=>!verifiedLead(e,now)||e.id!==key(e))||new Set(s.leads.map(e=>e.id)).size!==s.leads.length)throw Error("POOL_LEAD_STATE_INVALID");
 return s;
}
export async function persistPoolLead(dataDir,event,now=Date.now()){
 if(!verifiedLead(event,now))throw Error("POOL_LEAD_INVALID");
 const e={id:key(event),event_type:event.event_type,stream:event.stream,evidence:event.evidence,signature:event.signature,slot:event.slot,pool_address:event.pool_address,base_mint:event.base_mint,quote_mint:event.quote_mint,received_at:event.received_at,parsed_at:event.parsed_at,estimated_event_to_receive_ms:Number.isSafeInteger(event.estimated_event_to_receive_ms)&&event.estimated_event_to_receive_ms>=0?event.estimated_event_to_receive_ms:null};
 return withFileLock(path.join(dataDir,"locks","pumpswap-leads.lock"),async()=>{
  const s=validateState(await readJson(file(dataDir),init()),now);
  const old=s.leads.find(x=>x.id===e.id);
  if(old){if(old.base_mint!==e.base_mint||old.quote_mint!==e.quote_mint||old.slot!==e.slot)throw Error("POOL_LEAD_CONFLICT");return {stored:false,reason:"DUPLICATE"};}
  const all=[...s.leads,e].sort((a,b)=>at(a.received_at)-at(b.received_at)||a.id.localeCompare(b.id));
  const next={...s,leads:all.slice(-LIMIT),evicted_count:s.evicted_count+Math.max(0,all.length-LIMIT),updated_at:iso(now)};
  await writeJsonAtomic(file(dataDir),next);return {stored:next.leads.some(x=>x.id===e.id),reason:null};
 });
}
export async function readPoolLeads(dataDir,now=Date.now()){
 return validateState(await readJson(file(dataDir),init()),now);
}
export async function ingestPoolLeads({dataDir,candidates,index,journal,now}){
 const n=at(now),report={scope:"PUMPSWAP_TRACKING_LEADS_ONLY",new_candidates:0,new_pools:0,already_known:0,unsupported_quote:0,expired:0,evicted_count:0,errors:[]};
 let state;
 try{state=await readPoolLeads(dataDir,n);}catch{report.errors.push("POOL_LEAD_STATE_INVALID");return report;}
 report.evicted_count=state.evicted_count;
 // Latest bounded per-asset pool leads only. Older evicted metadata must
 // not repeatedly re-enter the catalog at the expense of newer leads.
 const chosen=new Set(),perAsset=new Map();
 for(const e of [...state.leads].reverse()){
  if(n-at(e.received_at)>TTL||!QUOTES.has(e.quote_mint)||QUOTES.has(e.base_mint))continue;
  const k=e.base_mint+":"+e.pool_address;if(chosen.has(k))continue;
  const count=perAsset.get(e.base_mint)??0;if(count>=16)continue;chosen.add(k);perAsset.set(e.base_mint,count+1);
 }
 const handled=new Set();
 for(const e of [...state.leads].reverse()){
  if(n-at(e.received_at)>TTL){report.expired++;continue;}
  if(!QUOTES.has(e.quote_mint)||QUOTES.has(e.base_mint)){report.unsupported_quote++;continue;}
  const k=e.base_mint+":"+e.pool_address;if(!chosen.has(k)||handled.has(k))continue;handled.add(k);
  const asset=makeAssetId(chain,e.base_mint);
  try{
   let c=candidates.get(asset)??await index.get(chain,e.base_mint);
   if(c?.pool_discoveries?.some(p=>p.pool_address===e.pool_address)){report.already_known++;continue;}
   const lead={pool_address:e.pool_address,quote_mint:e.quote_mint,signature:e.signature,slot:e.slot,source:"pumpswap-confirmed-create-event",received_at:e.received_at,evidence:e.evidence};
   const isNew=!c;
   if(!c){
    const first=await journal.seedFirstDiscoveredAt(chain,e.base_mint,e.received_at);
    c=createCandidate({chain_id:chain,contract_address:e.base_mint,first_discovered_at:first,last_seen_at:e.received_at,identity_status:"UNCONFIRMED",chain_health:"UNAVAILABLE",capabilities:{market_data:"UNAVAILABLE",token_info:"NOT_CONFIGURED",holders:"NOT_CONFIGURED"},lifecycle_status:"DISCOVERED",sources:[]});
   }
   const next={...c,pool_discoveries:[...(Array.isArray(c.pool_discoveries)?c.pool_discoveries:[]),lead].sort((a,b)=>at(a.received_at)-at(b.received_at)).slice(-16)};
   await journal.record({chain_id:chain,contract_address:e.base_mint,observed_at:e.received_at,source_id:"pumpswap",event_type:"POOL_DISCOVERY_LEAD",details:{...lead,not_market_observation:true}});
   await index.upsert(next);candidates.set(asset,next);report.new_pools++;if(isNew)report.new_candidates++;
  }catch{report.errors.push("POOL_LEAD_INGEST_FAILED");}
 }
 return report;
}

export function inspectPoolEventStatus(status,leads,now=Date.now()){
 const base={status:"UNAVAILABLE",scope:"PUMPSWAP_ONLY",coverage:"UNKNOWN",backfill:"NOT_IMPLEMENTED",generated_at:null,recent_leads:null,evicted_count:null,latest:[]};
 if(!status||status.schema_version!=="a02.pool-event-status.v1"||status.mode!=="PAPER_ONLY"||status.no_trade!==true||!ts(status.generated_at)||at(status.generated_at)>now||!["CONNECTING","OBSERVING","PARTIAL","ERROR","STOPPED"].includes(status.status))return base;
 const age=now-at(status.generated_at),recent=leads?.leads?.filter(e=>now-at(e.received_at)<=TTL)??null;
 return {...base,status:age>180000?"STALE":status.status,generated_at:status.generated_at,reason:status.reason??null,reconnect_gap_ms:status.reconnect_gap_ms??null,notifications:status.notifications??null,create_events:status.create_events??null,recent_leads:recent?.length??null,evicted_count:leads?.evicted_count??null,latest:recent?.slice(-10).reverse().map(({pool_address,base_mint,received_at,evidence})=>({pool_address,base_mint,received_at,evidence}))??[]};
}
export async function readPoolEventStatus(dataDir,now=Date.now()){
 try{return inspectPoolEventStatus(await readJson(path.join(dataDir,"status","pool-events.json"),null),await readPoolLeads(dataDir,now),now);}catch{return inspectPoolEventStatus(null,null,now);}
}
