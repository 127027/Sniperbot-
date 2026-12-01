import { makeAssetId } from "../core/index.mjs";
import { validateMarketPoint } from "./index.mjs";
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA=/^[0-9a-f]{40}$/;
const UTC=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const obj=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const str=x=>typeof x==="string"&&x.trim().length>0;
const int=x=>Number.isSafeInteger(x)&&x>=0;
const nullableCount=x=>x===null||int(x);
const time=x=>typeof x==="string"&&UTC.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x;
const keys=(x,ks)=>obj(x)&&Object.keys(x).length===ks.length&&ks.every(k=>Object.hasOwn(x,k));
const strings=x=>Array.isArray(x)&&x.every(str);
const sameNum=(a,b)=>a===null?b===null:typeof b==="number"&&Number.isFinite(b)&&Math.abs(a-b)<=1e-6;
const prefix=["schema_version","mode","purpose","no_trade","dot_id","run_id","cycle_id"];
const requestKeys=[...prefix,"created_at","expires_at","catalog","batch","candidates","open_asset_ids"];
const resultKeys=[...prefix,"input_commit","input_blob","source_comment_id","generated_at","run_status","feed_content_status","results","self_report"];
const itemKeys=["asset_id","point_count","latest_observed_at","max_gap_seconds","pool_changed","price_change_percent","market_state","buyer_metrics","missing_fields","thesis","risks","external_checks","market_advisory"];
const states=new Set(["EARLY_MOMENTUM","LATE_OR_OVERHEATED","WEAKENING","NEUTRAL","INSUFFICIENT_EVIDENCE"]);
function base(x,version){return x.schema_version===version&&x.mode==="PAPER_ONLY"&&x.purpose==="PILOT_ONLY"&&x.no_trade===true&&x.dot_id==="dot-1"&&UUID.test(x.run_id)&&time(x.cycle_id);}
export function requestPath(runId){if(typeof runId!=="string"||!UUID.test(runId))throw Error("RUN_ID_INVALID");return "coordination/v1/dot-1/"+runId+"/request.json";}
export function resultPath(runId){return requestPath(runId).replace(/request\.json$/,"result.json");}
export function eventCommand(runId,commit,blob){requestPath(runId);if(!SHA.test(commit)||!SHA.test(blob))throw Error("HASH_INVALID");return "A02_RUN dot-1 "+runId+" "+commit+" "+blob;}
export function parseEventCommand(s){if(typeof s!=="string")return null;const p=s.split(" ");if(p.length!==5||p[0]!=="A02_RUN"||p[1]!=="dot-1"||!UUID.test(p[2])||!SHA.test(p[3])||!SHA.test(p[4])||s!==eventCommand(p[2],p[3],p[4]))return null;return {run_id:p[2],input_commit:p[3],input_blob:p[4]};}
export function validateDot1Job(q){
 const e=[];const need=(ok,code)=>{if(!ok)e.push(code);};
 if(!keys(q,requestKeys))return {valid:false,errors:["REQUEST_FIELDS_INVALID"]};
 need(base(q,"a02.job.v1"),"REQUEST_BASE_INVALID");
 need(time(q.created_at)&&time(q.expires_at)&&Date.parse(q.cycle_id)<=Date.parse(q.created_at)&&Date.parse(q.expires_at)>Date.parse(q.created_at)&&Date.parse(q.expires_at)-Date.parse(q.created_at)<=900000,"REQUEST_TIME_INVALID");
 need(keys(q.catalog,["commit","blob","total_candidates"])&&SHA.test(q.catalog.commit)&&SHA.test(q.catalog.blob)&&int(q.catalog.total_candidates),"CATALOG_INVALID");
 need(keys(q.batch,["index","count"])&&int(q.batch.index)&&q.batch.index>=1&&int(q.batch.count)&&q.batch.count>=q.batch.index,"BATCH_INVALID");
 need(Array.isArray(q.open_asset_ids)&&q.open_asset_ids.every(str)&&new Set(q.open_asset_ids).size===q.open_asset_ids.length,"HOLDINGS_INVALID");
 if(!Array.isArray(q.candidates)||q.candidates.length<1||q.candidates.length>12)return {valid:false,errors:[...e,"CANDIDATE_COUNT_INVALID"]};
 need(q.catalog?.total_candidates>=q.candidates.length,"CATALOG_COUNT_INVALID");
 const seen=new Set();
 for(const c of q.candidates){
  if(!keys(c,["asset_id","chain_id","contract_address","identity_status","market_history"])){e.push("CANDIDATE_FIELDS_INVALID");continue;}
  try{need(c.asset_id===makeAssetId(c.chain_id,c.contract_address),"ASSET_ID_INVALID");}catch{e.push("ASSET_ID_INVALID");}
  need(!seen.has(c.asset_id),"DUPLICATE_ASSET");seen.add(c.asset_id);
  need(["VERIFIED","UNCONFIRMED"].includes(c.identity_status),"IDENTITY_STATUS_INVALID");
  if(!Array.isArray(c.market_history)||c.market_history.length<1||c.market_history.length>5){e.push("HISTORY_COUNT_INVALID");continue;}
  let prev=-Infinity;
  for(const p of c.market_history){
   if(!obj(p)){e.push("POINT_INVALID");continue;}
   need(validateMarketPoint(p).length===0&&p.chain_id===c.chain_id&&p.contract_address===c.contract_address,"POINT_INVALID");
   const t=Date.parse(p.observed_at);
   need(time(p.observed_at)&&time(p.received_at)&&t>=prev&&Date.parse(p.received_at)<=Date.parse(q.created_at),"POINT_TIME_INVALID");prev=t;
  }
 }
 return {valid:e.length===0,errors:e};
}
export function marketSummary(c){
 const p=c.market_history,first=p[0],last=p.at(-1),pools=p.map(x=>x.pool_address).filter(str);
 const changed=new Set(pools).size>1?true:pools.length===p.length?false:null;
 return {point_count:p.length,latest_observed_at:last.observed_at,max_gap_seconds:p.length===1?null:Math.max(...p.slice(1).map((v,i)=>(Date.parse(v.observed_at)-Date.parse(p[i].observed_at))/1000)),pool_changed:changed,price_change_percent:changed===false?(last.price_usd/first.price_usd-1)*100:null};
}
export function validateDot1Result(q,r,{inputCommit,inputBlob,commentId,now=Date.now()}={}){
 const qv=validateDot1Job(q);if(!qv.valid)return qv;
 if(!keys(r,resultKeys))return {valid:false,errors:["RESULT_FIELDS_INVALID"]};
 const e=[];const need=(ok,code)=>{if(!ok)e.push(code);};
 need(base(r,"a02.dot1.result.v1")&&r.run_id===q.run_id&&r.cycle_id===q.cycle_id,"RESULT_BINDING_INVALID");
 need(SHA.test(inputCommit)&&SHA.test(inputBlob)&&r.input_commit===inputCommit&&r.input_blob===inputBlob&&int(commentId)&&commentId>0&&r.source_comment_id===commentId,"INPUT_RECEIPT_INVALID");
 const gen=Date.parse(r.generated_at);
 need(time(r.generated_at)&&gen>=Date.parse(q.created_at)&&gen<=Date.parse(q.expires_at)&&gen<=now&&now<=Date.parse(q.expires_at),"RESULT_EXPIRED_OR_TIME_INVALID");
 need(["SUCCESS","PARTIAL","FAILED"].includes(r.run_status),"RUN_STATUS_INVALID");
 if(!Array.isArray(r.results)||r.results.length!==q.candidates.length)return {valid:false,errors:[...e,"RESULT_COUNT_INVALID"]};
 const assets=new Map(q.candidates.map(c=>[c.asset_id,c])),seen=new Set();let attempts=0,verifiedCount=0,advisories=0,conflicts=0;
 for(const x of r.results){
  if(!keys(x,itemKeys)){e.push("ITEM_FIELDS_INVALID");continue;}
  const c=assets.get(x.asset_id);if(!c||seen.has(x.asset_id)){e.push("ITEM_ASSET_INVALID");continue;}seen.add(x.asset_id);
  const s=marketSummary(c),p=c.market_history.at(-1);
  need(x.point_count===s.point_count&&x.latest_observed_at===s.latest_observed_at&&sameNum(s.max_gap_seconds,x.max_gap_seconds)&&x.pool_changed===s.pool_changed&&sameNum(s.price_change_percent,x.price_change_percent),"SUMMARY_MISMATCH");
  need(states.has(x.market_state)&&str(x.thesis)&&strings(x.missing_fields)&&strings(x.risks),"THESIS_INVALID");
  const b=x.buyer_metrics;const buyerOK=keys(b,["buy_transactions_5m","unique_buyers_5m","possible_common_control","independent_buyers","independence_evidence"])&&b.buy_transactions_5m===(p.buys_5m??null)&&b.unique_buyers_5m===(p.unique_buyers_5m??null)&&nullableCount(b.independent_buyers)&&["EVIDENCE","UNKNOWN"].includes(b.possible_common_control)&&(b.independence_evidence===null||str(b.independence_evidence))&&(b.independent_buyers===null||(str(b.independence_evidence)&&(b.unique_buyers_5m===null||b.independent_buyers<=b.unique_buyers_5m)));
  need(buyerOK,"BUYER_METRICS_INVALID");
  if(!Array.isArray(x.external_checks)||x.external_checks.length<1||x.external_checks.length>2){e.push("EXTERNAL_CHECK_COUNT_INVALID");continue;}
  attempts+=x.external_checks.length;
  const freshFamilies=new Set();let verified=false,conflict=false;
  for(const z of x.external_checks){
   if(!keys(z,["provider_id","source_family","url","retrieved_at","observed_at","status","evidence"])){e.push("EXTERNAL_CHECK_FIELDS_INVALID");continue;}
   const urlOK=z.url===null||(str(z.url)&&/^https:\/\//.test(z.url));
   const observedOK=z.observed_at===null||(time(z.observed_at)&&Date.parse(z.observed_at)<=Date.parse(z.retrieved_at));
   const retrievedOK=time(z.retrieved_at)&&Date.parse(z.retrieved_at)>=Date.parse(q.created_at)&&Date.parse(z.retrieved_at)<=gen;
   need(str(z.provider_id)&&str(z.source_family)&&str(z.evidence)&&urlOK&&observedOK&&retrievedOK&&["VERIFIED","UNAVAILABLE","CONFLICT"].includes(z.status),"EXTERNAL_CHECK_INVALID");
   if(z.status==="CONFLICT")conflict=true;
   if(z.status==="VERIFIED"){
    const ok=z.url!==null&&time(z.observed_at)&&urlOK&&observedOK&&retrievedOK;need(ok,"VERIFIED_SOURCE_INVALID");
    if(ok){verified=true;if(gen-Date.parse(z.observed_at)<=300000)freshFamilies.add(z.source_family);}
   }
  }
  if(verified)verifiedCount++;if(conflict)conflicts++;
  need([null,"BUY","SELL"].includes(x.market_advisory),"ADVISORY_INVALID");
  if(x.market_advisory!==null){
   advisories++;
   const common=r.run_status==="SUCCESS"&&c.identity_status==="VERIFIED"&&s.point_count>=3&&s.pool_changed===false&&s.max_gap_seconds<=300&&gen-Date.parse(s.latest_observed_at)>=0&&gen-Date.parse(s.latest_observed_at)<=300000&&freshFamilies.size>=2&&!conflict&&buyerOK&&b.independent_buyers>0&&b.possible_common_control==="UNKNOWN"&&Number.isFinite(p.liquidity_usd)&&p.liquidity_usd>0;
   need(common&&(x.market_advisory==="BUY"?x.market_state==="EARLY_MOMENTUM":x.market_state==="WEAKENING"&&q.open_asset_ids.includes(x.asset_id)),"ADVISORY_GATE_FAILED");
  }
 }
 need(seen.size===assets.size,"ASSET_COVERAGE_INVALID");
 need(r.run_status!=="SUCCESS"||verifiedCount===assets.size&&conflicts===0,"SUCCESS_WITH_MISSING_EVIDENCE");
 need(r.run_status==="SUCCESS"||advisories===0,"ADVISORY_ON_INCOMPLETE_RUN");
 need(r.feed_content_status===(r.run_status==="FAILED"?"INVALID":advisories>0?"POPULATED":"EMPTY"),"CONTENT_STATUS_MISMATCH");
 const sr=r.self_report;
 need(keys(sr,["input_count","processed_count","external_attempts","externally_verified_count","advisory_count","coverage_scope","global_market_coverage","limitations"])&&sr.input_count===assets.size&&sr.processed_count===seen.size&&sr.external_attempts===attempts&&sr.externally_verified_count===verifiedCount&&sr.advisory_count===advisories&&sr.coverage_scope==="BATCH_ONLY"&&sr.global_market_coverage==="UNKNOWN"&&strings(sr.limitations),"SELF_REPORT_MISMATCH");
 return {valid:e.length===0,errors:e};
}
