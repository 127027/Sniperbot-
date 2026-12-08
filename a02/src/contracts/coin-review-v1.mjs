import {randomUUID} from "node:crypto";
import {ROLES} from "./research-v2.mjs";
import {validatePaperCoinReviewResult} from "../experimental/paper-coin-review.mjs";

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const SHA=/^[a-f0-9]{40}$/;
const uuid=x=>typeof x==="string"&&UUID.test(x);
const sha=x=>typeof x==="string"&&SHA.test(x);
const ms=x=>typeof x==="string"&&Number.isFinite(Date.parse(x))&&new Date(Date.parse(x)).toISOString()===x?Date.parse(x):NaN;
const core=(x,role)=>x?.mode==="PAPER_ONLY"&&x.no_trade===true&&ROLES.includes(x.dot_id)&&
  (role===undefined||x.dot_id===role)&&uuid(x.cycle_id)&&uuid(x.run_id)&&x.cycle_id!==x.run_id;
const allowed={ENTRY_REVIEW:["BUY","NO_BUY","INSUFFICIENT_EVIDENCE"],POSITION_REVIEW:["HOLD","SELL","INSUFFICIENT_EVIDENCE"]};
function task(t){
 const list=Object.hasOwn(allowed,t?.intent)?allowed[t.intent]:null;
 if(!list||JSON.stringify(list)!==JSON.stringify(t.expected))return false;
 if(![t.chain_id,t.contract_address,t.pool_address].every(x=>typeof x==="string"&&x.length>0&&x.length<=128&&!/\s/.test(x))||
    t.asset_id!==t.chain_id+":"+t.contract_address)return false;
 return t.intent!=="ENTRY_REVIEW" ||
    (t.move_percent>=50&&Number.isFinite(t.move_percent)&&Number.isFinite(t.potential_score)&&t.potential_score>=0&&t.potential_score<=100&&
      ms(t.evidence?.baseline_at)<ms(t.evidence?.latest_at)&&typeof t.evidence?.provider==="string"&&
      Number.isFinite(t.evidence?.baseline_usd)&&t.evidence.baseline_usd>0&&Number.isFinite(t.evidence.latest_usd)&&
      t.evidence.latest_usd/t.evidence.baseline_usd>=1.5);
}
export function validateCoinReviewJob(q){
 const t=ms(q?.created_at),e=ms(q?.expires_at),valid=core(q)&&q.schema_version==="a02.paper.coin-review.job.v1"&&
   q.purpose==="RESEARCH_PILOT"&&q.dispatch_mode==="POLL"&&e>t&&e-t<=3_600_000&&ms(q.as_of)===t&&
   Array.isArray(q.tasks)&&q.tasks.length>=1&&q.tasks.length<=2&&q.tasks.every(task)&&new Set(q.tasks.map(x=>x.asset_id)).size===q.tasks.length;
 return {valid};
}
export function buildCoinReviewJob(draft,{now,runId=randomUUID()}){
 const createdAt=new Date(Math.floor(now/1000)*1000).toISOString();
 const record={...draft,run_id:runId,as_of:createdAt,created_at:createdAt,expires_at:new Date(Math.floor(now/1000)*1000+3_590_000).toISOString(),
   schema_version:"a02.paper.coin-review.job.v1",purpose:"RESEARCH_PILOT",dispatch_mode:"POLL"};
 if(!validateCoinReviewJob(record).valid)throw Error("COIN_REVIEW_JOB_INVALID");
 return record;
}
export function coinReviewPath(role,runId,kind="request"){
 if(!ROLES.includes(role)||!uuid(runId)||!["request","result"].includes(kind))throw Error("COIN_REVIEW_PATH_INVALID");
 return "coordination/coin-review-v1/"+role+"/"+runId+"/"+kind+".json";
}
export function coinReviewCommand(role,id,commit,blob){
 coinReviewPath(role,id);
 if(!sha(commit)||!sha(blob))throw Error("COIN_REVIEW_PINS_INVALID");
 return ["A02_REVIEW_V1",role,id,commit,blob].join(" ");
}
export function parseCoinReviewCommand(body){
 if(typeof body!=="string")return null;
 const [tag,dot_id,run_id,input_commit,input_blob,...rest]=body.split(" ");
 if(tag!=="A02_REVIEW_V1"||rest.length)return null;
 try{if(coinReviewCommand(dot_id,run_id,input_commit,input_blob)!==body)return null;}catch{return null;}
 return {dot_id,run_id,input_commit,input_blob,dispatch_mode:"POLL"};
}
export function validateCoinReviewReceipt(job,r,receipt,now){
 const accepted=Number.isFinite(now)&&validateCoinReviewJob(job).valid&&core(r,job.dot_id)&&
   r.run_id===job.run_id&&r.cycle_id===job.cycle_id&&r.schema_version==="a02.paper.coin-review.result.v1"&&
   ms(r.generated_at)>=ms(job.created_at)&&ms(r.generated_at)<=now&&ms(r.generated_at)<ms(job.expires_at)&&
   now<ms(job.expires_at)&&sha(receipt?.input_commit)&&sha(receipt?.input_blob)&&r.input_commit===receipt.input_commit&&
   r.input_blob===receipt.input_blob&&Number.isSafeInteger(receipt.source_comment_id)&&receipt.source_comment_id>0&&
   r.source_comment_id===receipt.source_comment_id;
 if(!accepted)return {valid:false,errors:["COIN_REVIEW_RECEIPT_INVALID"]};
 return validatePaperCoinReviewResult(job,r,r.generated_at);
}
