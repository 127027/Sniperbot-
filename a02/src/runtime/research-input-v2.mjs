// Prepare the first V2 job from the existing local refresh and pinned catalog.
// Pure function: no publication, no dispatch, no order.
import {randomUUID} from "node:crypto";
import {readVerifiedCatalogFile} from "../adapters/catalog-shards.mjs";
import {validateResearchJobV2,blobShaV2} from "../contracts/research-v2.mjs";
import {validateMarketPoint} from "../contracts/index.mjs";
import {catalogIdentity,identityGaps} from "../contracts/identity.mjs";
import {qualifiesForTargetedResearch} from "../core/research-capacity.mjs";
import {makeAssetId} from "../core/index.mjs";
const fail=code=>{throw Error(code);};
const at=Date.parse;
const sha=x=>typeof x==="string"&&/^[0-9a-f]{40}$/.test(x);
const iso=x=>new Date(x).toISOString();
const fresh=(x,now,ms)=>Number.isFinite(at(x))&&now-at(x)>=0&&now-at(x)<=ms;
function readPinned(f){
 if(!f||!sha(f.commit)||!sha(f.blob)||typeof f.content!=="string"||blobShaV2(f.content)!==f.blob)fail("PINNED_INPUT_INVALID");
 try{return JSON.parse(f.content);}catch{fail("PINNED_JSON_INVALID");}
}
function validPoint(p,c,pool,provider,now){
 return p&&validateMarketPoint(p).length===0&&p.chain_id===c.chain_id&&p.contract_address===c.contract_address&&p.pool_address===pool&&p.source_id===provider&&at(p.received_at)<=now;
}
export function buildInitialResearchJobV2({catalogFile,holdingsFile,evidence,localTargetedHistory=new Map(),localPaperAssetIds=[],nowMs=Date.now(),runId=randomUUID(),cycleId=randomUUID(),dispatchMode="WORK"}){
 if(!["WORK","POLL"].includes(dispatchMode))fail("DISPATCH_MODE_INVALID");
 if(!sha(catalogFile?.commit))fail("PINNED_INPUT_INVALID");
 const catalog=readVerifiedCatalogFile(catalogFile),holdings=readPinned(holdingsFile);
 if(catalogFile.commit!==holdingsFile.commit||catalog.mode!=="PAPER_ONLY"||holdings.mode!=="PAPER_ONLY"||catalog.schema_version!=="1.0.0"||holdings.schema_version!=="1.0.0"||!Array.isArray(catalog.candidates)||!Array.isArray(holdings.positions))fail("CATALOG_OR_HOLDINGS_INVALID");
 if(!fresh(holdings.generated_at,nowMs,300000))fail("HOLDINGS_STALE");
 if(evidence?.schema_version!=="a02.targeted-market-evidence.v1"||evidence.mode!=="PAPER_ONLY"||evidence.no_trade!==true||evidence.dispatch_status!=="NOT_DISPATCHED"||!["SUCCESS","PARTIAL"].includes(evidence.status)||!fresh(evidence.generated_at,nowMs,120000)||!Array.isArray(evidence.candidates)||evidence.candidates.length>10)fail("LOCAL_EVIDENCE_STALE_OR_INVALID");
 const byId=new Map(catalog.candidates.map(c=>[c.asset_id,c])),seen=new Set(),candidates=[],skipped=[];
 if(byId.size!==catalog.candidates.length)fail("DUPLICATE_CATALOG_ASSETS");
 for(const item of evidence.candidates){
  if(!item||seen.has(item.asset_id))fail("DUPLICATE_EVIDENCE_ASSETS");
  seen.add(item.asset_id);
  const c=byId.get(item.asset_id),pool=item.pool_address;
  if(!c||!pool||c.chain_id!==item.chain_id||c.contract_address!==item.contract_address||!Array.isArray(item.attempts)){skipped.push({asset_id:item.asset_id,reason:"EVIDENCE_IDENTITY_MISMATCH"});continue;}
  const series=[],missing=identityGaps(c.identity_status);
  for(const provider of ["dexscreener","geckoterminal"]){
   const quotes=item.attempts.filter(a=>a?.provider_id===provider&&a.status==="OBSERVED"&&a.request_url===a.observation?.source_url&&validPoint(a.observation,c,pool,provider,nowMs)&&fresh(a.observation.observed_at,nowMs,120000));
   if(quotes.length!==1){missing.push("FRESH_PROVIDER_QUOTE_MISSING:"+provider);continue;}
   const q=quotes[0].observation;
   if(!qualifiesForTargetedResearch(q.liquidity_usd)){missing.push("BELOW_PILOT_RESEARCH_LIQUIDITY:"+provider);continue;}
   const eligible=p=>validPoint(p,c,pool,provider,nowMs)&&at(p.observed_at)<=at(q.observed_at);
   const canonical=(c.market_history??[]).filter(eligible),pinned=new Map(canonical.map(p=>[p.observed_at,p]));
   const retained=(localTargetedHistory.get(c.asset_id)??[]).filter(eligible).filter(p=>{
    const prior=pinned.get(p.observed_at);
    if(!prior)return true;
    if(JSON.stringify(prior)!==JSON.stringify(p))missing.push("LOCAL_HISTORY_CONFLICT:"+provider);
    return false;
   });
   const points=[...canonical,...retained,q];
   // Dedup timestamps inside a single pool/provider; retain exact local quote.
   const ordered=[...new Map(points.map(p=>[p.observed_at,p])).values()].sort((a,b)=>at(a.observed_at)-at(b.observed_at)).slice(-5);
   series.push({provider_id:provider,source_kind:"LAPTOP_PROVIDER",points:ordered});
  }
  if(!series.length){skipped.push({asset_id:c.asset_id,reason:"NO_FRESH_ELIGIBLE_QUOTE"});continue;}
  if(series.length<2)missing.push("SECOND_LOCAL_PROVIDER_MISSING");
  // Distinct providers can share upstream data; do not claim independent
  // buyers or independent observations merely from their names.
  missing.push("SOURCE_INDEPENDENCE_UNVERIFIED");
  candidates.push({asset_id:c.asset_id,chain_id:c.chain_id,contract_address:c.contract_address,identity_status:catalogIdentity(c.identity_status),origin:"LAPTOP",pool_address:pool,source_series:series,missing_fields:[...new Set(missing)]});
 }
 if(!candidates.length)fail("NO_FRESH_MATCHED_CANDIDATES");
 if(!Array.isArray(localPaperAssetIds)||localPaperAssetIds.length>10||localPaperAssetIds.some(x=>typeof x!=="string"||!x))fail("LOCAL_PAPER_HOLDINGS_INVALID");
 const open=[...localPaperAssetIds];
 for(const p of holdings.positions){
  if(!p||!["OPEN","CLOSED"].includes(p.status))fail("HOLDING_INVALID");
  if(p.status==="OPEN")open.push(makeAssetId(p.chain_id,p.contract_address));
 }
 const job={schema_version:"a02.research.job.v2",mode:"PAPER_ONLY",purpose:"RESEARCH_PILOT",no_trade:true,dot_id:"dot-1",run_id:runId,cycle_id:cycleId,created_at:iso(nowMs),expires_at:iso(nowMs+(dispatchMode==="POLL"?5400000:900000)),...(dispatchMode==="POLL"?{dispatch_mode:"POLL"}:{}),catalog:{commit:catalogFile.commit,blob:catalogFile.blob,total_candidates:catalog.candidates.length},predecessors:[],candidates,open_asset_ids:[...new Set(open)]};
 const v=validateResearchJobV2(job);if(!v.valid)fail("V2_JOB_INVALID:"+v.errors.join(","));
 return {job,skipped,holdings_blob:holdingsFile.blob,local_evidence_generated_at:evidence.generated_at,trade_status:"BLOCKED_RESEARCH_PILOT"};
}
