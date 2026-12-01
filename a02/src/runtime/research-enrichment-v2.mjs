// Read-only bounded enrichment immediately before publishing a later-role job.
import {validateResearchJobV2} from "../contracts/research-v2.mjs";
import {validateMarketPoint} from "../contracts/index.mjs";
const at=Date.parse,iso=x=>new Date(x).toISOString();
const unique=values=>[...new Set(values)];
export class ResearchEnricherV2{
 constructor({refresher,clock=()=>Date.now()}={}){if(!refresher||typeof refresher.resolveAndRefresh!=="function")throw Error("ENRICHER_REQUIRED");this.refresher=refresher;this.clock=clock;}
 async enrich(job){
  if(!validateResearchJobV2(job).valid||job.dot_id==="dot-1")throw Error("ENRICHMENT_JOB_INVALID");
  const now=this.clock(),copy=structuredClone(job),latest=c=>Math.max(-Infinity,...c.source_series.flatMap(s=>s.points.map(p=>at(p.observed_at))));
  const ranked=[...copy.candidates].sort((a,b)=>Number(!b.source_series.length)-Number(!a.source_series.length)||(latest(a)===latest(b)?a.asset_id.localeCompare(b.asset_id):latest(a)-latest(b)));
  const targets=ranked.slice(0,this.refresher.maxTargets).map(c=>({asset_id:c.asset_id,chain_id:c.chain_id,contract_address:c.contract_address,pool_address:c.pool_address}));
  const evidence=await this.refresher.resolveAndRefresh(targets),end=this.clock();
  if(end>=at(job.expires_at)||end<now)throw Error("ENRICHMENT_JOB_EXPIRED");
  if(evidence?.mode!=="PAPER_ONLY"||evidence.no_trade!==true||!Array.isArray(evidence.candidates))throw Error("ENRICHMENT_EVIDENCE_INVALID");
  const updated=[];
  for(const c of copy.candidates){
   const item=evidence.candidates.find(x=>x.asset_id===c.asset_id);
   if(!item){if(end-latest(c)>120000)c.missing_fields=unique([...c.missing_fields,"LOCAL_QUOTE_REFRESH_DEFERRED"]);continue;}
   const pool=item.pool_address;
   if(item.chain_id!==c.chain_id||item.contract_address!==c.contract_address||(c.pool_address!==null&&pool!==c.pool_address)||!Array.isArray(item.attempts))throw Error("ENRICHMENT_IDENTITY_MISMATCH");
   const points=item.attempts.filter(a=>a.status==="OBSERVED"&&a.observation?.source_id===a.provider_id&&["dexscreener","geckoterminal"].includes(a.provider_id)&&a.observation.chain_id===c.chain_id&&a.observation.contract_address===c.contract_address&&pool&&a.observation.pool_address===pool&&a.observation.source_url===a.request_url&&!validateMarketPoint(a.observation).length&&at(a.observation.received_at)<=end&&end-at(a.observation.observed_at)>=0&&end-at(a.observation.observed_at)<=120000).map(a=>a.observation);
   if(!points.length){c.missing_fields=unique([...c.missing_fields,"LOCAL_QUOTE_REFRESH_UNAVAILABLE"]);continue;}
   const before=c.pool_address;c.pool_address=pool;
   for(const p of points){
    let series=c.source_series.find(s=>s.provider_id===p.source_id);
    if(!series){series={provider_id:p.source_id,source_kind:"LAPTOP_PROVIDER",points:[]};c.source_series.push(series);}
    series.points=[...new Map([...series.points,p].map(x=>[x.observed_at,x])).values()].sort((a,b)=>at(a.observed_at)-at(b.observed_at)).slice(-5);
   }
   const fresh=c.source_series.filter(s=>end-at(s.points.at(-1).observed_at)<=120000).map(s=>s.provider_id);
   c.missing_fields=c.missing_fields.filter(x=>!["LOCAL_MARKET_EVIDENCE_REQUIRED","LOCAL_QUOTE_REFRESH_UNAVAILABLE","LOCAL_QUOTE_REFRESH_DEFERRED","SECOND_LOCAL_PROVIDER_MISSING"].includes(x)&&!fresh.some(p=>x==="FRESH_PROVIDER_QUOTE_MISSING:"+p));
   if(fresh.length<2)c.missing_fields.push("SECOND_LOCAL_PROVIDER_MISSING");
   if(before===null)c.missing_fields.push("POOL_PROVIDER_RESOLVED_NOT_ONCHAIN");
   c.missing_fields=unique([...c.missing_fields,"SOURCE_INDEPENDENCE_UNVERIFIED"]);
   updated.push(c.asset_id);
  }
  copy.created_at=iso(end); // Original expiry is retained; no TTL extension.
  const v=validateResearchJobV2(copy);if(!v.valid)throw Error("ENRICHMENT_OUTPUT_INVALID:"+v.errors.join(","));
  return {job:copy,report:{generated_at:iso(end),targets:targets.map(t=>t.asset_id),updated,provider_evidence:evidence}};
 }
}
