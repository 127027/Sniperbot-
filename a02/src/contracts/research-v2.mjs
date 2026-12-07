// A02 v2: shared immutable research protocol. Deliberately PAPER_ONLY.
// A valid research result never authorizes an order.
import {makeAssetId,normalizeChainId,normalizeContractAddress} from "../core/index.mjs";
import {validateMarketPoint} from "./index.mjs";
import {IDENTITY_STATES} from "./identity.mjs";
import {createHash} from "node:crypto";
export const ROLES=Object.freeze(["dot-1","dot-2","dot-3","dot-4","dot-5"]);
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA=/^[0-9a-f]{40}$/;
const id=x=>typeof x==="string"&&UUID.test(x);
const sha=x=>typeof x==="string"&&SHA.test(x);
const obj=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const keys=(x,ks)=>obj(x)&&Object.keys(x).length===ks.length&&ks.every(k=>Object.hasOwn(x,k));
const str=x=>typeof x==="string"&&x.trim().length>0&&x.length<=4000;
const texts=x=>Array.isArray(x)&&x.length<=32&&x.every(str);
const time=x=>typeof x==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x;
const at=Date.parse;
const count=x=>Number.isSafeInteger(x)&&x>=0;
const noTrade=x=>x.mode==="PAPER_ONLY"&&x.no_trade===true&&x.purpose==="RESEARCH_PILOT";
const roleIndex=r=>ROLES.indexOf(r);
const report=e=>({valid:e.length===0,errors:e});
const check=(e,ok,code)=>{if(!ok)e.push(code);};
const validUrl=x=>{try{const u=new URL(x);return typeof x==="string"&&x.length<=2048&&u.protocol==="https:"&&!!u.hostname&&!u.username&&!u.password;}catch{return false;}};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export function blobShaV2(content){if(typeof content!=="string")throw Error("CONTENT_INVALID");const b=Buffer.from(content,"utf8");return createHash("sha1").update("blob "+b.length+"\0").update(b).digest("hex");}
export function jobPathV2(role,runId,kind="request"){
 if(!ROLES.includes(role)||!id(runId)||!["request","result"].includes(kind))throw Error("JOB_PATH_INVALID");
 return "coordination/v2/"+role+"/"+runId+"/"+kind+".json";
}
export function eventCommandV2(role,runId,commit,blob,dispatchMode="WORK"){
 jobPathV2(role,runId);if(!sha(commit)||!sha(blob))throw Error("HASH_INVALID");
 if(!["WORK","POLL"].includes(dispatchMode))throw Error("DISPATCH_MODE_INVALID");
 return [dispatchMode==="POLL"?"A02_POLL_V2":"A02_RUN_V2",role,runId,commit,blob].join(" ");
}
export function parseEventV2(body){
 if(typeof body!=="string")return null;
 const p=body.split(" ");if(p.length!==5||!["A02_RUN_V2","A02_POLL_V2"].includes(p[0])||!ROLES.includes(p[1])||!id(p[2])||!sha(p[3])||!sha(p[4]))return null;
 return {dot_id:p[1],run_id:p[2],input_commit:p[3],input_blob:p[4],...(p[0]==="A02_POLL_V2"?{dispatch_mode:"POLL"}:{})};
}
function refOK(r,kind="result"){
 if(!keys(r,["dot_id","run_id","path","commit","blob"])||!ROLES.includes(r.dot_id)||!id(r.run_id)||!sha(r.commit)||!sha(r.blob))return false;
 return r.path===jobPathV2(r.dot_id,r.run_id,kind);
}
function assetOK(c){
 try{return str(c.chain_id)&&str(c.contract_address)&&c.chain_id===normalizeChainId(c.chain_id)&&c.contract_address===normalizeContractAddress(c.chain_id,c.contract_address)&&c.asset_id===makeAssetId(c.chain_id,c.contract_address);}catch{return false;}
}
const candidateKeys=["asset_id","chain_id","contract_address","identity_status","origin","pool_address","source_series","missing_fields"];
function candidateErrors(c,created){
 const e=[];
 if(!keys(c,candidateKeys))return ["CANDIDATE_FIELDS_INVALID"];
 check(e,assetOK(c)&&IDENTITY_STATES.includes(c.identity_status)&&["LAPTOP","DOT2_DISCOVERY","DOT3_DISCOVERY"].includes(c.origin),"CANDIDATE_IDENTITY_INVALID");
 check(e,c.pool_address===null||str(c.pool_address),"POOL_INVALID");
 check(e,texts(c.missing_fields),"MISSING_FIELDS_INVALID");
 if(!Array.isArray(c.source_series)||c.source_series.length>4)return [...e,"SERIES_COUNT_INVALID"];
 const providers=new Set();
 for(const s of c.source_series){
  if(!keys(s,["provider_id","source_kind","points"])||!str(s.provider_id)||s.source_kind!=="LAPTOP_PROVIDER"||providers.has(s.provider_id)||!Array.isArray(s.points)||s.points.length<1||s.points.length>5){e.push("SERIES_INVALID");continue;}
  providers.add(s.provider_id);let prior=-Infinity;
  for(const p of s.points){
   if(!obj(p)||validateMarketPoint(p).length||p.chain_id!==c.chain_id||p.contract_address!==c.contract_address||p.source_id!==s.provider_id||!c.pool_address||p.pool_address!==c.pool_address||!time(p.observed_at)||!time(p.received_at)||at(p.received_at)>created||at(p.observed_at)<=prior){e.push("POINT_INVALID");continue;}
   prior=at(p.observed_at);
  }
 }
 if(!c.source_series.length)check(e,Array.isArray(c.missing_fields)&&c.missing_fields.includes("LOCAL_MARKET_EVIDENCE_REQUIRED"),"MISSING_MARKET_EVIDENCE_NOT_DECLARED");
 return e;
}
const reqKeys=["schema_version","mode","purpose","no_trade","dot_id","run_id","cycle_id","created_at","expires_at","catalog","predecessors","candidates","open_asset_ids"];
function localRiskOK(q){
 const r=q.local_risk;
 if(!["dot-4","dot-5"].includes(q.dot_id)||!keys(r,["schema_version","generated_at","source_kind","items"])||r.schema_version!=="a02.local-risk.v2"||r.source_kind!=="LAPTOP_CHAIN_PROVIDER"||!time(r.generated_at)||at(r.generated_at)>at(q.created_at)||!Array.isArray(r.items)||!Array.isArray(q.candidates)||r.items.length!==q.candidates.length)return false;
 const assets=new Map(q.candidates.map(c=>[c?.asset_id,c])),seen=new Set(),pct=x=>typeof x==="number"&&Number.isFinite(x)&&x>=0&&x<=100;
 for(const i of r.items){
  if(!keys(i,["asset_id","provider","holder","mint_authority","freeze_authority","sellability","executable_quote"])||!assets.has(i.asset_id)||seen.has(i.asset_id)||!(i.provider===null||i.provider==="helius-solana"&&assets.get(i.asset_id).chain_id==="solana:mainnet-beta")||!["UNKNOWN","PRESENT_REPORTED"].includes(i.mint_authority)||!["UNKNOWN","PRESENT_REPORTED"].includes(i.freeze_authority)||i.sellability!=="UNKNOWN"||i.executable_quote!=="UNKNOWN")return false;
  seen.add(i.asset_id);const h=i.holder;
  if(!keys(h,["coverage","checked_at","max_owner_pct","top10_owner_pct","reason"])||!["COMPLETE","PARTIAL","UNAVAILABLE"].includes(h.coverage)||!str(h.reason)||!(h.checked_at===null||time(h.checked_at)&&at(h.checked_at)<=at(r.generated_at)))return false;
  if(h.coverage==="COMPLETE"){
   if(i.provider!=="helius-solana"||!time(h.checked_at)||at(r.generated_at)-at(h.checked_at)>300000||!pct(h.max_owner_pct)||!pct(h.top10_owner_pct)||h.max_owner_pct>h.top10_owner_pct||h.reason!=="RECONCILED_PROVIDER_SCAN")return false;
  }else if(h.max_owner_pct!==null||h.top10_owner_pct!==null)return false;
  if(i.provider===null&&(h.coverage!=="UNAVAILABLE"||i.mint_authority!=="UNKNOWN"||i.freeze_authority!=="UNKNOWN"))return false;
 }
 return true;
}
export function validateResearchJobV2(q){return validateJob(q,false);}
export function validateResearchJobV3(q){return validateJob(q,true);}
function validateJob(q,parallel){
 if(!obj(q)||Object.hasOwn(q,"dispatch_mode")&&q.dispatch_mode!=="POLL")return report(["REQUEST_FIELDS_INVALID"]);
 const allowed=q.dispatch_mode==="POLL"?[...reqKeys,"dispatch_mode"]:reqKeys;
 if(!keys(q,allowed)&&!(keys(q,[...allowed,"local_risk"])&&localRiskOK(q)))return report(["REQUEST_FIELDS_INVALID"]);
 const e=[],ix=roleIndex(q.dot_id);
 check(e,q.schema_version===(parallel?"a02.research.job.v3":"a02.research.job.v2")&&(!parallel||q.dispatch_mode==="POLL")&&noTrade(q)&&ix>=0&&id(q.run_id)&&id(q.cycle_id),"REQUEST_BASE_INVALID");
 check(e,time(q.created_at)&&time(q.expires_at)&&at(q.expires_at)>at(q.created_at)&&at(q.expires_at)-at(q.created_at)<=(q.dispatch_mode==="POLL"?5400000:900000),"REQUEST_TIME_INVALID");
 check(e,keys(q.catalog,["commit","blob","total_candidates"])&&sha(q.catalog.commit)&&sha(q.catalog.blob)&&count(q.catalog.total_candidates),"CATALOG_INVALID");
 check(e,Array.isArray(q.open_asset_ids)&&q.open_asset_ids.length<=1000&&q.open_asset_ids.every(str)&&new Set(q.open_asset_ids).size===q.open_asset_ids.length,"HOLDINGS_INVALID");
 if(!Array.isArray(q.predecessors)||q.predecessors.length!==(parallel?0:ix)||q.predecessors.some((r,i)=>!refOK(r)||r.dot_id!==ROLES[i]||r.run_id===q.run_id)||new Set(q.predecessors.map(r=>r?.run_id)).size!==q.predecessors.length)e.push("PREDECESSOR_CHAIN_INVALID");
 if(!Array.isArray(q.candidates)||q.candidates.length>12||(!q.candidates.length&&ix===0))return report([...e,"CANDIDATE_COUNT_INVALID"]);
 const seen=new Set();
 for(const c of q.candidates){
  e.push(...candidateErrors(c,at(q.created_at)));
  if(!obj(c))continue;
  if(seen.has(c.asset_id))e.push("DUPLICATE_ASSET");seen.add(c.asset_id);
  if(ix===0&&(c.origin!=="LAPTOP"||!c.source_series?.length))e.push("DOT1_LOCAL_INPUT_REQUIRED");
 }
 if(ix===0&&q.catalog?.total_candidates<q.candidates.length)e.push("CATALOG_COUNT_INVALID");
 return report(e);
}
const ROLE_STATES={
 "dot-1":["EARLY_MOMENTUM","OVERHEATED","WEAKENING","NEUTRAL","INSUFFICIENT_EVIDENCE"],
 "dot-2":["DISCOVERY_LEAD","IDENTITY_CORROBORATED","CONFLICT","NO_NEW_EVIDENCE","INSUFFICIENT_EVIDENCE"],
 "dot-3":["CATALYST_LEAD","NO_KNOWN_CATALYST","CONFLICT","INSUFFICIENT_EVIDENCE"],
 "dot-4":["RISK_REJECTED","REVIEW_REQUIRED","EVIDENCE_INCOMPLETE"],
 "dot-5":["AUDIT_MATCH","AUDIT_MISMATCH","INSUFFICIENT_EVIDENCE"]
};
function checkEvidence(z,q,r){
 return keys(z,["source_kind","url","retrieved_at","observed_at","status","finding"])&&z.source_kind===(q.dispatch_mode==="POLL"?"CHATGPT_RESEARCH":"WORK_RESEARCH")&&[ "SUPPORTED","UNAVAILABLE","CONFLICT"].includes(z.status)&&str(z.finding)&&time(z.retrieved_at)&&at(z.retrieved_at)>=at(q.created_at)&&at(z.retrieved_at)<=at(r.generated_at)&&(z.observed_at===null||time(z.observed_at)&&at(z.observed_at)<=at(z.retrieved_at))&&(z.url===null||validUrl(z.url))&&(z.status!=="SUPPORTED"||validUrl(z.url));
}
function riskOK(r){
 // No positive risk verdict yet. Real chain/pool-bound safety evidence is
 // a separate prerequisite before production decision mapping is enabled.
 return keys(r,["holder_coverage","sellability","contract_rights","executable_quote"])&&Object.values(r).every(v=>["UNKNOWN","ADVERSE","REVIEW_REQUIRED"].includes(v));
}
const resKeys=["schema_version","mode","purpose","no_trade","dot_id","run_id","cycle_id","input_commit","input_blob","source_comment_id","generated_at","run_status","results","discoveries","self_report"];
export function validateResearchResultV2(q,r,receipt,now=Date.now(),options={}){return validateResult(q,r,receipt,now,options,false);}
export function validateResearchResultV3(q,r,receipt,now=Date.now()){return validateResult(q,r,receipt,now,{requireCanonicalDiscovery:true},true);}
function validateResult(q,r,receipt,now,{requireCanonicalDiscovery=false},parallel){
 const v=validateJob(q,parallel);if(!v.valid)return v;
 if(!keys(r,resKeys))return report(["RESULT_FIELDS_INVALID"]);
 const e=[];
 check(e,r.schema_version===(parallel?"a02.research.result.v3":"a02.research.result.v2")&&noTrade(r)&&r.dot_id===q.dot_id&&r.run_id===q.run_id&&r.cycle_id===q.cycle_id,"RESULT_BINDING_INVALID");
 check(e,receipt&&sha(receipt.input_commit)&&sha(receipt.input_blob)&&count(receipt.source_comment_id)&&receipt.source_comment_id>0&&r.input_commit===receipt.input_commit&&r.input_blob===receipt.input_blob&&r.source_comment_id===receipt.source_comment_id,"INPUT_RECEIPT_INVALID");
 check(e,time(r.generated_at)&&Number.isFinite(now)&&at(r.generated_at)>=at(q.created_at)&&at(r.generated_at)<=at(q.expires_at)&&at(r.generated_at)<=now&&now<=at(q.expires_at),"RESULT_TIME_INVALID");
 check(e,["SUCCESS","PARTIAL","FAILED"].includes(r.run_status),"RUN_STATUS_INVALID");
 if(!Array.isArray(r.results)||r.results.length!==q.candidates.length||!Array.isArray(r.discoveries)||r.discoveries.length>6)return report([...e,"RESULT_COUNT_INVALID"]);
 const assets=new Map(q.candidates.map(c=>[c.asset_id,c])),seen=new Set();let researchAttempts=0,supported=0,local=0;
 for(const x of r.results){
  if(!keys(x,["asset_id","assessment","status","thesis","missing_fields","research","risk"])){e.push("ITEM_FIELDS_INVALID");continue;}
  const c=assets.get(x.asset_id);
  if(!c||seen.has(x.asset_id)){e.push("ITEM_ASSET_INVALID");continue;}seen.add(x.asset_id);
  check(e,ROLE_STATES[q.dot_id].includes(x.assessment)&&["COMPLETE","PARTIAL","FAILED"].includes(x.status)&&str(x.thesis)&&texts(x.missing_fields),"ITEM_STATUS_INVALID");
  check(e,q.dot_id==="dot-4"?riskOK(x.risk):x.risk===null,"RISK_FIELDS_INVALID");
  if(q.dot_id==="dot-4"&&riskOK(x.risk)){
   const adverse=Object.values(x.risk).includes("ADVERSE");
   check(e,adverse===(x.assessment==="RISK_REJECTED"),"RISK_ASSESSMENT_MISMATCH");
   if(!adverse&&Object.values(x.risk).includes("UNKNOWN"))check(e,x.assessment==="EVIDENCE_INCOMPLETE"&&x.status!=="COMPLETE","RISK_UNKNOWN_NOT_COMPLETE");
  }
  if(c.source_series.length)local++;
  if(!Array.isArray(x.research)||x.research.length>3){e.push("RESEARCH_COUNT_INVALID");continue;}
  researchAttempts+=x.research.length;const ok=x.research.every(z=>checkEvidence(z,q,r));check(e,ok,"RESEARCH_INVALID");
  const hasSupport=ok&&x.research.some(z=>z.status==="SUPPORTED"),hasConflict=ok&&x.research.some(z=>z.status==="CONFLICT");
  if(hasSupport)supported++;
  if(x.status==="COMPLETE")check(e,hasSupport&&!hasConflict&&Array.isArray(x.missing_fields)&&x.missing_fields.length===0,"COMPLETE_WITHOUT_RESEARCH");
  // A local quantitative lead remains a legitimate PARTIAL result even
  // if no Work web fetch succeeded. Never label it externally verified.
  if(x.assessment==="EARLY_MOMENTUM")check(e,c.source_series.length>0&&x.status!=="FAILED","LEAD_WITHOUT_MARKET_EVIDENCE");
 }
 const newIds=new Set();
 if(!["dot-2","dot-3"].includes(q.dot_id)&&r.discoveries.length)e.push("ROLE_DISCOVERY_FORBIDDEN");
 for(const d of r.discoveries){
  if(!keys(d,["asset_id","chain_id","contract_address","pool_address","thesis","research"])||!assetOK(d)||assets.has(d.asset_id)||newIds.has(d.asset_id)||!(d.pool_address===null||str(d.pool_address))||!str(d.thesis)||!Array.isArray(d.research)||d.research.length<1||d.research.length>3){e.push("DISCOVERY_INVALID");continue;}
  // New live admissions must use a qualified chain namespace. Historical
  // immutable V2 receipts remain readable; never reinterpret an old asset ID.
  if(requireCanonicalDiscovery&&!/^[a-z0-9][a-z0-9_-]*:[a-z0-9][a-z0-9_-]*$/.test(d.chain_id))e.push("DISCOVERY_CHAIN_ID_NONCANONICAL");
  if(requireCanonicalDiscovery&&d.chain_id.startsWith("eip155:")&&!/^eip155:[1-9][0-9]*$/.test(d.chain_id))e.push("DISCOVERY_CHAIN_ID_NONCANONICAL");
  newIds.add(d.asset_id);researchAttempts+=d.research.length;
  check(e,d.research.every(z=>checkEvidence(z,q,r))&&d.research.some(z=>z.status==="SUPPORTED")&&!d.research.some(z=>z.status==="CONFLICT"),"DISCOVERY_EVIDENCE_INVALID");
 }
 const statuses=r.results.map(x=>x?.status),derived=statuses.length&&statuses.every(x=>x==="FAILED")&&!r.discoveries.length?"FAILED":statuses.every(x=>x==="COMPLETE")&&(statuses.length>0||r.discoveries.length>0)?"SUCCESS":"PARTIAL";
 check(e,r.run_status===derived,"RUN_STATUS_MISMATCH");
 const s=r.self_report;
 check(e,keys(s,["input_count","processed_count","local_evidence_count","research_attempts","research_supported_assets","discovery_count","coverage_scope","global_market_coverage","limitations"])&&s.input_count===assets.size&&s.processed_count===seen.size&&s.local_evidence_count===local&&s.research_attempts===researchAttempts&&s.research_supported_assets===supported&&s.discovery_count===newIds.size&&s.coverage_scope==="BATCH_ONLY"&&s.global_market_coverage==="UNKNOWN"&&texts(s.limitations),"SELF_REPORT_MISMATCH");
 return report(e);
}
// Build next job only from exact independently read-back request/result bytes.
// The caller must obtain these from the stated commits and verify ancestry and
// the event author/comment. Hashes alone cannot prove GitHub origin.
export function buildNextResearchJobV2({requestFile,resultFile,eventReceipt,nextRunId,createdAt,expiresAt}){
 const fail=code=>{throw Error(code);};
 if(!requestFile||!resultFile||!sha(requestFile.commit)||!sha(resultFile.commit)||!sha(requestFile.blob)||!sha(resultFile.blob)||blobShaV2(requestFile.content)!==requestFile.blob||blobShaV2(resultFile.content)!==resultFile.blob)fail("HANDOFF_BYTES_INVALID");
 let q,r;try{q=JSON.parse(requestFile.content);r=JSON.parse(resultFile.content);}catch{fail("HANDOFF_JSON_INVALID");}
 const qv=validateResearchJobV2(q);if(!qv.valid)fail("HANDOFF_REQUEST_INVALID");
 if(requestFile.path!==jobPathV2(q.dot_id,q.run_id)||resultFile.path!==jobPathV2(q.dot_id,q.run_id,"result"))fail("HANDOFF_PATH_INVALID");
 if(!eventReceipt||eventReceipt.input_commit!==requestFile.commit||eventReceipt.input_blob!==requestFile.blob)fail("HANDOFF_EVENT_INVALID");
 if(!time(createdAt)||!time(expiresAt)||!id(nextRunId)||nextRunId===q.run_id||q.predecessors.some(p=>p.run_id===nextRunId)||roleIndex(q.dot_id)>=4)fail("HANDOFF_NEXT_INVALID");
 const rv=validateResearchResultV2(q,r,eventReceipt,at(createdAt));if(!rv.valid)fail("HANDOFF_RESULT_INVALID:"+rv.errors.join(","));
 // In this pilot FAILED results require operator/retry policy, not blind advancement.
 if(r.run_status==="FAILED")fail("HANDOFF_PREDECESSOR_FAILED");
 const candidates=structuredClone(q.candidates),deferred=[];
 for(const d of r.discoveries){
  const c={asset_id:d.asset_id,chain_id:d.chain_id,contract_address:d.contract_address,identity_status:"UNCONFIRMED",origin:q.dot_id==="dot-2"?"DOT2_DISCOVERY":"DOT3_DISCOVERY",pool_address:d.pool_address,source_series:[],missing_fields:["LOCAL_MARKET_EVIDENCE_REQUIRED"]};
  if(candidates.length<12)candidates.push(c);else deferred.push(c);
 }
 const next={...q,dot_id:ROLES[roleIndex(q.dot_id)+1],run_id:nextRunId,created_at:createdAt,expires_at:expiresAt,predecessors:[...q.predecessors,{dot_id:q.dot_id,run_id:q.run_id,path:resultFile.path,commit:resultFile.commit,blob:resultFile.blob}],candidates};
 const nv=validateResearchJobV2(next);if(!nv.valid)fail("HANDOFF_NEXT_INVALID:"+nv.errors.join(","));
 return {job:next,deferred_discoveries:deferred,trade_status:"BLOCKED_RESEARCH_PILOT"};
}
