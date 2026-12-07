// Read-only live integration of the Codex strategy with the actual local catalog.
// Read-only collector and paper-ledger inputs. Category evidence is optional.
import path from "node:path";
import {open} from "node:fs/promises";
import {MarketHistoryStore,readJson,writeJsonAtomic} from "../storage/index.mjs";
import {readPaperState} from "./local-paper-runtime.mjs";
import {evaluateTopTen} from "../../research/strategy-2026/a02-top10/top10.mjs";
import {ENTRY_POLICY} from "../../research/strategy-2026/a02-top10/entry-signals.mjs";
import {validateMarketPoint} from "../contracts/index.mjs";
import {strategyMemeClassifications} from "./strategy-classification.mjs";
import {readPoolLeads} from "./pool-event-inbox.mjs";
import {readPaperPoolSamples} from "./paper-pool-sampler.mjs";
const at=Date.parse,iso=n=>new Date(n).toISOString(),providers=new Set(["dexscreener","geckoterminal"]);
const SOLANA="solana:mainnet-beta";
const quoteMints=new Set(["So11111111111111111111111111111111111111112","EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"]);
const MAX_JOURNAL_ASSETS=12,MAX_JOURNAL_FILE_BYTES=256*1024;
const fresh=(t,n,ms)=>Number.isFinite(at(t))&&at(t)<=n&&n-at(t)<=ms;
const id=x=>typeof x==="string"&&x.length>0&&x.length<=128&&!/\s/.test(x);
const poolKey=(mint,pool)=>JSON.stringify([mint,pool]);
const candidatePoolKey=c=>poolKey(c?.contract_address,c?.current_market?.pool_address);
function validPoint(p,c,pool,source,now){
 return p&&p.chain_id===c.chain_id&&p.contract_address===c.contract_address&&p.pool_address===pool&&p.source_id===source&&p.data_quality?.observation_time_basis==="REQUEST_STARTED_AT"&&validateMarketPoint(p).length===0&&at(p.received_at)>=at(p.observed_at)&&at(p.received_at)<=now;
}
const marketFields=p=>JSON.stringify([p.price_usd,p.liquidity_usd,p.volume_5m_usd,p.buys_5m,p.sells_5m]);
function earlyPoolReceipts(state,now){
 const receipts=new Map();
 for(const event of state?.leads??[]){
  if(!quoteMints.has(event.quote_mint)||quoteMints.has(event.base_mint)||
     !fresh(event.received_at,now,ENTRY_POLICY.earlyPoolMaxAgeMs+ENTRY_POLICY.marketMaxAgeMs))continue;
  const key=poolKey(event.base_mint,event.pool_address);
  receipts.set(key,receipts.has(key)?null:event);
 }
 return receipts;
}
function wantsEarlyPool(candidate,create){
 const age=at(candidate.current_market?.observed_at)-at(create?.received_at);
 return Boolean(create)&&(!Number.isFinite(age)||age<ENTRY_POLICY.earlyPoolMaxAgeMs);
}
function marketFor(candidate,now,anchors=[],create=null,localSample=null){
 const early=wantsEarlyPool(candidate,create);
 if(early&&!localSample)return {market:null,reason:"EARLY_POOL_SAMPLE_MISSING"};
 const c=early?localSample:candidate;
 const cur=c.current_market,pool=cur?.pool_address,source=cur?.source_id;
 if(!id(pool)||!providers.has(source)||!fresh(cur.observed_at,now,90000)||!validPoint(cur,c,pool,source,now))return {market:null,reason:"CURRENT_MARKET_UNAVAILABLE"};
 const t=at(cur.observed_at);
 const map=new Map(),conflicts=new Set();
 for(const p of [...(Array.isArray(c.market_history)?c.market_history:[]),...(early?[]:anchors),cur]){
  if(!validPoint(p,c,pool,source,now))continue;
  const time=at(p.observed_at),received=at(p.received_at),previous=map.get(time);
  if(time>t||time<t&&received>t)continue;
  if(previous&&marketFields(previous)!==marketFields(p))conflicts.add(time);
  else if(!previous||received<at(previous.received_at))map.set(time,p);
 }
 if(conflicts.has(t))return {market:null,reason:"CONFLICTING_CURRENT_OBSERVATION"};
 const createReceivedAt=at(create?.received_at),createParsedAt=at(create?.parsed_at);
 const knownCreate=Number.isFinite(createParsedAt)&&createParsedAt<=t;
 if(early&&!knownCreate)return {market:null,reason:"EARLY_POOL_SAMPLE_BEFORE_CREATE"};
 const causal=[...map.entries()].filter(([time,p])=>!conflicts.has(time)&&at(p.received_at)<=t&&(!knownCreate||time>=createParsedAt));
 const select=(min,max)=>causal.filter(([time])=>t-time>=min&&t-time<=max).sort((a,b)=>b[0]-a[0])[0]?.[1];
 const previous=select(300000,420000);
 if(!previous)return {market:null,reason:"PRIOR_5M_ANCHOR_MISSING"};
 const market={observedAt:t,receivedAt:at(cur.received_at),previousObservedAt:at(previous.observed_at),previousReceivedAt:at(previous.received_at),sourceId:source,liquidityUsd:cur.liquidity_usd,volume5mUsd:cur.volume_5m_usd,buys5m:cur.buys_5m,sells5m:cur.sells_5m,buysPrev5m:previous.buys_5m,sellsPrev5m:previous.sells_5m,change5mPct:(cur.price_usd/previous.price_usd-1)*100};
 if(!early){
  const hour=select(3600000,4200000);
  return hour?{reason:null,market:{...market,change1hPct:(cur.price_usd/hour.price_usd-1)*100}}:{market:null,reason:"HOUR_ANCHOR_MISSING"};
 }
 // The first causal price after the verified notification bounds early growth.
 // It remains distinct from an hour return and supplies no risk or quote proof.
 const latestBaseline=Math.min(at(previous.observed_at),createReceivedAt+ENTRY_POLICY.earlyPoolBaselineMaxAgeMs);
 const baseline=causal.filter(([time])=>time<=latestBaseline).sort((a,b)=>a[0]-b[0])[0]?.[1];
 if(!baseline)return {market:null,reason:"EARLY_POOL_BASELINE_MISSING"};
 return {reason:null,market:{...market,earlyPool:{mint:c.contract_address,pool,createReceivedAt,createParsedAt,
  createSignature:create.signature,createSlot:create.slot,
  baselineObservedAt:at(baseline.observed_at),baselineReceivedAt:at(baseline.received_at),changeFromBaselinePct:(cur.price_usd/baseline.price_usd-1)*100}}};
}
function validCatalog(catalog,now){
 return catalog?.schema_version==="1.0.0"&&catalog.mode==="PAPER_ONLY"&&Array.isArray(catalog.candidates)&&catalog.candidates.length<=100000&&fresh(catalog.generated_at,now,300000);
}
function marketRows(catalog,now,samples=[]){
 const current=validCatalog(catalog,now)?catalog:null;
 if(!current&&!samples.length)return {status:catalog?"BLOCKED":"WAITING",reason:catalog?"LOCAL_CATALOG_STALE_OR_INVALID":"LOCAL_CATALOG_MISSING"};
 const candidates=current?.candidates??[],seen=new Set();
 for(const candidate of candidates){
  if(candidate?.chain_id!==SOLANA)continue;
  if(!id(candidate.contract_address)||candidate.asset_id!==SOLANA+":"+candidate.contract_address||seen.has(candidate.asset_id)){
   return {status:"BLOCKED",reason:"LOCAL_CATALOG_IDENTITY_INVALID"};
  }
  seen.add(candidate.asset_id);
 }
 const localSamples=new Map(samples.map(c=>[candidatePoolKey(c),c]));
 if(!samples.length)return {status:"READY",catalog:current,candidates,localSamples};
 const extra=new Map(localSamples);
 const merged=candidates.map(candidate=>{
  if(candidate?.chain_id!==SOLANA)return candidate;
  const key=candidatePoolKey(candidate),sample=extra.get(key);
  if(!sample)return candidate;
  extra.delete(key);
  const local=at(candidate.current_market.observed_at)>=at(sample.current_market.observed_at);
  return {...candidate,current_market:local?candidate.current_market:sample.current_market,
   market_history:[...(Array.isArray(candidate.market_history)?candidate.market_history:[]),...sample.market_history,sample.current_market,candidate.current_market]};
 });
 return {status:"READY",catalog:current,candidates:[...merged,...extra.values()],localSamples};
}
function useRecentTargeted(catalog,targeted,now){
 if(!validCatalog(catalog,now)||targeted?.schema_version!=="a02.targeted-market-evidence.v1"||targeted.mode!=="PAPER_ONLY"||targeted.no_trade!==true||
  !["SUCCESS","PARTIAL"].includes(targeted.status)||!["LOCAL_ONLY","NOT_DISPATCHED"].includes(targeted.dispatch_status)||
  !fresh(targeted.generated_at,now,120000)||!Array.isArray(targeted.candidates)||targeted.candidates.length>10)return {catalog,applied:0};
 const records=new Map();
 for(const item of targeted.candidates){
  if(!id(item?.asset_id)||!Array.isArray(item.attempts)||item.attempts.length>4)continue;
  records.set(item.asset_id,records.has(item.asset_id)?null:item);
 }
 let applied=0;
 const candidates=catalog.candidates.map(c=>{
  const item=records.get(c?.asset_id),pool=c?.current_market?.pool_address;
  if(!item||c.chain_id!==item.chain_id||c.contract_address!==item.contract_address||!id(pool)||pool!==item.pool_address)return c;
  const points=item.attempts.filter(a=>providers.has(a?.provider_id)&&a.status==="OBSERVED"&&typeof a.request_url==="string"&&a.request_url===a.observation?.source_url&&
    validPoint(a.observation,c,pool,a.provider_id,at(targeted.generated_at))&&fresh(a.observation.observed_at,now,90000)).map(a=>a.observation);
  const current=points.sort((a,b)=>at(b.observed_at)-at(a.observed_at)||a.source_id.localeCompare(b.source_id))[0];
  if(!current||at(current.observed_at)<=at(c.current_market.observed_at))return c;
  applied++;
  return {...c,current_market:current,market_history:[...(Array.isArray(c.market_history)?c.market_history:[]),...points]};
 });
 return {catalog:{...catalog,candidates},applied};
}
async function readAnchorFile(file){
 let handle;
 try{
  handle=await open(file,"r");
  const stat=await handle.stat();
  if(!stat.isFile()||stat.size>MAX_JOURNAL_FILE_BYTES)return {points:[],reason:"JOURNAL_FILE_LIMIT"};
  const data=Buffer.alloc(stat.size);
  let offset=0;
  while(offset<data.length){
   const next=await handle.read(data,offset,data.length-offset,offset);
   if(!next.bytesRead)break;
   offset+=next.bytesRead;
  }
  const content=data.subarray(0,offset).toString("utf8");
  const complete=content.slice(0,content.lastIndexOf("\n")+1).trimEnd();
  return {points:complete?complete.split(/\r?\n/).map(line=>JSON.parse(line)):[],reason:null};
 }catch(error){
  return {points:[],reason:error.code==="ENOENT"?null:"JOURNAL_READ_OR_PARSE_FAILED"};
 }finally{await handle?.close();}
}
async function recoverHistory(dataDir,candidates,now,receipts){
 const anchors=new Map(),reasons={};
 const report={assets_checked:0,files_checked:0,assets_recovered:0,reasons};
 const journal=new MarketHistoryStore(path.join(dataDir,"history"));
 const waiting=[];
 for(const candidate of candidates){
  if(candidate?.chain_id!==SOLANA||
    !fresh(candidate.current_market?.observed_at,now,90000))continue;
  const key=candidatePoolKey(candidate),create=receipts.get(key);
  if(wantsEarlyPool(candidate,create))continue;
  const result=marketFor(candidate,now,[],create);
  if(["PRIOR_5M_ANCHOR_MISSING","HOUR_ANCHOR_MISSING"].includes(result.reason))waiting.push({candidate,key,create});
 }
 waiting.sort((a,b)=>Number(Boolean(b.create))-Number(Boolean(a.create))||
  at(b.candidate.current_market.observed_at)-at(a.candidate.current_market.observed_at)||a.key.localeCompare(b.key));
 if(waiting.length>MAX_JOURNAL_ASSETS)reasons.JOURNAL_ASSET_BUDGET=waiting.length-MAX_JOURNAL_ASSETS;
 for(const {candidate,key,create} of waiting.slice(0,MAX_JOURNAL_ASSETS)){
  const t=at(candidate.current_market.observed_at);
  const dates=new Set([iso(t).slice(0,10),iso(t-4200000).slice(0,10)]);
  const points=[];
  report.assets_checked++;
  for(const date of dates){
   report.files_checked++;
   const result=await readAnchorFile(journal.filePath(candidate.chain_id,candidate.contract_address,date+"T00:00:00.000Z"));
   if(result.reason)reasons[result.reason]=(reasons[result.reason]??0)+1;
   points.push(...result.points.filter(p=>p?.source_id===candidate.current_market.source_id&&p.pool_address===candidate.current_market.pool_address&&at(p.received_at)<=t));
  }
  if(!points.length)continue;
  anchors.set(key,points);
  if(marketFor(candidate,now,points,create).market)report.assets_recovered++;
 }
 return {anchors,report};
}
const empty=(now,status,reason)=>({schema_version:"a02.strategy-runtime-preview.v1",mode:"PAPER_ONLY",no_trade:true,scope:"LOCAL_CATALOG_MARKET_ONLY",generated_at:iso(now),status,reason,catalog_generated_at:null,candidate_count:null,market_qualified_count:null,top10:[],exit_checks:[],rejection_counts:{},paper_bookings:0});
function candidateInput(rows,now,{anchors=new Map(),journal=null,targetedApplied=0,classificationEvidence=null,receipts=new Map()}={}){
 if(!Number.isSafeInteger(now)||now<=0)throw Error("STRATEGY_CLOCK_INVALID");
 if(rows.status!=="READY")return {status:rows.status,reason:rows.reason,candidates:[],diagnostics:null};
 const candidates=[],gaps={};
 const classifications=strategyMemeClassifications(classificationEvidence,now);
 const inc=x=>gaps[x]=(gaps[x]??0)+1;
 for(const c of rows.candidates){
  if(c?.chain_id!==SOLANA){inc("CHAIN_NOT_SUPPORTED");continue;}
  const key=candidatePoolKey(c),x=marketFor(c,now,anchors.get(key),receipts.get(key),rows.localSamples.get(key));
  if(x.reason){inc(x.reason);continue;}
  const category=classifications.get(c.contract_address);
  candidates.push({chain:c.chain_id,mint:c.contract_address,pool:c.current_market.pool_address,classification:category?"MEME":null,name:category?.name,market:x.market,risk:null,roundTrip:null});
 }
 return {
  status:"READY",reason:null,candidates,
  diagnostics:{
   catalog_generated_at:rows.catalog?.generated_at??null,candidate_count:rows.catalog?.candidates.length??null,market_window_count:candidates.length,
   local_sample_count:rows.localSamples.size,early_pool_window_count:candidates.filter(c=>c.market.earlyPool).length,
   rejection_counts:gaps,market_journal:journal,targeted_updates_applied:targetedApplied,
   classification:{reference_count:classifications.size,classified_candidate_count:candidates.filter(c=>c.classification==="MEME").length},
  },
 };
}

/** Read the same market input and optional classification used by the preview, without reading or mutating the ledger. */
export async function readStrategyCandidateInput(sourceDataDir,now=Date.now(),{classificationEvidence=null}={}){
 const [savedCatalog,targeted,poolState,samples]=await Promise.all([
  readJson(path.join(sourceDataDir,"catalog","candidates.json"),null).catch(()=>({})),
  readJson(path.join(sourceDataDir,"opportunities","live-evidence.json"),null).catch(()=>null),
  readPoolLeads(sourceDataDir,now).catch(()=>null),
  readPaperPoolSamples(sourceDataDir,now),
 ]);
 const {catalog,applied}=useRecentTargeted(savedCatalog,targeted,now);
 const rows=marketRows(catalog,now,samples),receipts=earlyPoolReceipts(poolState,now);
 if(rows.status!=="READY")return candidateInput(rows,now);
 const {anchors,report:journal}=await recoverHistory(sourceDataDir,rows.candidates,now,receipts);
 return candidateInput(rows,now,{anchors,journal,targetedApplied:applied,classificationEvidence,receipts});
}

function previewFromCandidateInput(input,state,now,classificationEvidence){
 if(input.status!=="READY"&&input.reason!=="LOCAL_CATALOG_IDENTITY_INVALID")return empty(now,input.status,input.reason);
 const l=state?.ledger;
 if(state?.mode!=="PAPER_ONLY"||state.no_trade!==true||l?.mode!=="PAPER_ONLY"||!Number.isSafeInteger(l.cash_cents)||l.cash_cents<0||!Array.isArray(l.positions)||!Array.isArray(l.events))return empty(now,"WAITING","LOCAL_PAPER_LEDGER_UNAVAILABLE");
 if(input.status!=="READY")return empty(now,input.status,input.reason);
 const {candidates,diagnostics}=input;
 const classifications=strategyMemeClassifications(classificationEvidence,now);
 const gaps={...diagnostics.rejection_counts};
 const portfolio={cashCents:l.cash_cents,entriesLastHour:l.events.filter(e=>e.action==="BUY"&&at(e.simulated_at)<=now&&at(e.simulated_at)>now-3600000).length,openPositions:l.positions.map(p=>({chain:p.chain_id,mint:p.contract_address,pool:p.pool_address,openedAt:at(p.opened_at),entryCents:p.entry_cost_cents,quantityRaw:p.quantity_raw,peakNetReturnBps:p.peak_net_return_bps??0}))};
 const review=evaluateTopTen({now,inputKind:"OBSERVATION",candidates,portfolio});
 const inputs=new Map(candidates.map(c=>[JSON.stringify([c.chain,c.mint,c.pool]),c.market]));
 const ranked=review.top10.map(row=>({...row,observed_at:iso(inputs.get(JSON.stringify([row.chain,row.mint,row.pool])).observedAt),
  classification_evidence:classifications.get(row.mint)??{classification:"UNKNOWN"}}));
 if(review.signals.length||review.paperBookings||review.exits.some(x=>x.actionable))throw Error("PREVIEW_AUTHORITY_VIOLATION");
 for(const row of review.excluded)for(const reason of row.reasons)gaps[reason]=(gaps[reason]??0)+1;
 return {...empty(now,"OBSERVATION_ONLY",null),...diagnostics,market_qualified_count:review.rankedAssetCount,top10:ranked,exit_checks:review.exits,rejection_counts:gaps,
  limitations:["COINGECKO_PARTIAL_CATEGORY_COVERAGE","NO_RISK_OR_EXECUTION_QUOTES","REQUEST_START_NOT_EXCHANGE_TIME","CURRENT_POOL_ONLY","SOLANA_ONLY"]};
}
export function buildStrategyPreview(catalog,state,now=Date.now(),options={}){
 return previewFromCandidateInput(candidateInput(marketRows(catalog,now),now,options),state,now,options.classificationEvidence);
}
export function inspectStrategyPreview(s,now=Date.now()){
 if(!s)return empty(now,"NOT_STARTED",null);
 if(s.schema_version!=="a02.strategy-runtime-preview.v1"||s.mode!=="PAPER_ONLY"||s.no_trade!==true||s.paper_bookings!==0||!Array.isArray(s.top10)||s.top10.length>10||s.top10.some(x=>x.decision!=="WATCH"||!Number.isFinite(at(x.observed_at))||at(x.observed_at)>at(s.generated_at))||!Array.isArray(s.exit_checks)||s.exit_checks.some(x=>x.actionable!==false)||!["OBSERVATION_ONLY","WAITING","BLOCKED","ERROR","STOPPED"].includes(s.status)||!Number.isFinite(at(s.generated_at))||at(s.generated_at)>now)return empty(now,"BLOCKED","PREVIEW_INVALID");
 if(!fresh(s.generated_at,now,120000))return {...empty(now,"STALE","PREVIEW_STALE"),last_generated_at:s.generated_at};
 // A fresh worker timestamp must not keep an old market observation ranked.
 if(s.status==="OBSERVATION_ONLY"&&!s.local_sample_count&&!fresh(s.catalog_generated_at,now,300000))return {...empty(now,"STALE","CATALOG_STALE"),last_generated_at:s.generated_at};
 const current=s.top10.filter(row=>fresh(row.observed_at,now,90000));
 if(current.length!==s.top10.length)return {...s,status:"STALE_MARKET_ROWS",reason:"RANKED_MARKET_OBSERVATIONS_EXPIRED",top10:current,market_qualified_count:null};
 return s;
}
export async function updateStrategyPreview(dataDir,now=Date.now(),{sourceDataDir=dataDir,classificationEvidence=null}={}){
 let report;
 try{
  const [input,state]=await Promise.all([readStrategyCandidateInput(sourceDataDir,now,{classificationEvidence}),readPaperState(sourceDataDir)]);
  report=previewFromCandidateInput(input,state,now,classificationEvidence);
 }
 catch{report=empty(now,"ERROR","LOCAL_STRATEGY_INPUT_OR_EVALUATION_FAILED");}
 await writeJsonAtomic(path.join(dataDir,"status","strategy-preview.json"),report);return report;
}
export async function readStrategyPreview(dataDir,now=Date.now()){
 try{return inspectStrategyPreview(await readJson(path.join(dataDir,"status","strategy-preview.json"),null),now);}
 catch{return empty(now,"ERROR","PREVIEW_READ_FAILED");}
}
