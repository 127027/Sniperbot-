import path from "node:path";
import {randomUUID} from "node:crypto";
import {ROLES,blobShaV2} from "../contracts/research-v2.mjs";
import {buildCoinReviewJob,validateCoinReviewJob,coinReviewPath,coinReviewCommand,validateCoinReviewReceipt} from "../contracts/coin-review-v1.mjs";
import {readJson,writeJsonAtomic,withFileLock} from "../storage/index.mjs";

const at=Date.parse, iso=n=>new Date(n).toISOString();
const hour=n=>Math.floor(n/3_600_000);
const sha=x=>typeof x==="string"&&/^[a-f0-9]{40}$/.test(x);
const phases=new Set(["PREPARED","REQUEST_READY","POST_INTENT","WAITING","COMPLETE","REJECTED","EXPIRED"]);
const done=new Set(["COMPLETE","REJECTED","EXPIRED"]);
const bytes=q=>JSON.stringify(q,null,2)+"\n";
const reference=(job,file)=>({dot_id:job.dot_id,run_id:job.run_id,path:file.path,commit:file.commit,blob:file.blob});
const check=(condition,reason)=>{if(!condition)throw Error(reason);};
const fileOK=(j,f,k)=>f&&sha(f.commit)&&sha(f.blob)&&f.path===coinReviewPath(j.dot_id,j.run_id,k)&&
  typeof f.content==="string"&&blobShaV2(f.content)===f.blob;
const safeReason=e=>typeof e?.message==="string"&&/^[A-Z0-9_:.]{1,120}$/.test(e.message)?e.message:"REVIEW_TRANSPORT_ERROR";
export const coinReviewStatusPath=dir=>path.join(dir,"status","coin-review-v1.json");

export class CoinReviewCoordinator {
 constructor({dataDir,channels,readPlan,clock=Date.now,uuid=randomUUID}){
  check(typeof dataDir==="string"&&typeof readPlan==="function"&&
    Object.keys(channels??{}).every(k=>ROLES.includes(k)&&channels[k]?.role===k&&channels[k]?.protocol==="COIN_REVIEW_V1"),
  "COIN_REVIEW_CONFIG_INVALID");
  Object.assign(this,{dataDir,channels,readPlan,clock,uuid});
  this.statePath=path.join(dataDir,"coordination","coin-review-v1-state.json");
 }
 async tick(){
  return withFileLock(path.join(this.dataDir,"locks","coin-review-v1.lock"),async()=>{
   let state=await readJson(this.statePath,null);
   const now=this.clock();
   if(state){
    check(state.protocol==="COIN_REVIEW_V1"&&state.mode==="PAPER_ONLY"&&state.no_trade===true&&
      Number.isSafeInteger(state.hour)&&state.hour<=hour(now)&&Array.isArray(state.roles)&&state.roles.length<=5&&
      state.roles.every(s=>validateCoinReviewJob(s.job).valid&&s.job.cycle_id===state.cycle_id&&
        phases.has(s.phase)&&hour(at(s.job.created_at))===state.hour)&&new Set(state.roles.map(s=>s.job.dot_id)).size===state.roles.length,
      "COIN_REVIEW_STATE_INVALID");
   }
   if(!state||state.hour<hour(now)&&state.roles.every(r=>done.has(r.phase))){
    const cycle_id=this.uuid(),plan=await this.readPlan({now,cycle_id});
    check(plan?.mode==="PAPER_ONLY"&&plan.no_trade===true&&Array.isArray(plan.jobs)&&plan.jobs.length===5&&
      new Set(plan.jobs.map(j=>j.dot_id)).size===5&&plan.jobs.every(j=>ROLES.includes(j.dot_id)&&j.cycle_id===cycle_id&&
      j.mode==="PAPER_ONLY"&&j.no_trade===true&&Array.isArray(j.tasks)&&j.tasks.length<=2),"COIN_REVIEW_PLAN_INVALID");
    const roles=plan.jobs.filter(j=>j.tasks.length).map(j=>({job:buildCoinReviewJob(j,{now,runId:this.uuid()}),phase:"PREPARED"}));
    if(!roles.length){
     await writeJsonAtomic(coinReviewStatusPath(this.dataDir),this.#status(null,"NO_QUALIFYING_INPUT"));
     return this.#status(null,"NO_QUALIFYING_INPUT");
    }
    state={protocol:"COIN_REVIEW_V1",mode:"PAPER_ONLY",no_trade:true,hour:hour(now),cycle_id,roles};
    await writeJsonAtomic(this.statePath,state);
   }
   for(const role of state.roles){
    try{await this.#advance(state,role);}catch(e){role.reason=safeReason(e);await writeJsonAtomic(this.statePath,state);}
   }
   const report=this.#status(state,state.roles.every(r=>done.has(r.phase))?"CYCLE_COMPLETE":"OBSERVING");
   await writeJsonAtomic(coinReviewStatusPath(this.dataDir),report);return report;
  },{timeoutMs:1000});
 }
 async #advance(state,s){
  if(done.has(s.phase))return;
  const j=s.job,ch=this.channels[j.dot_id],content=bytes(j);
  const patch=async x=>{Object.assign(s,x);await writeJsonAtomic(this.statePath,state);};
  const expired=()=>this.clock()>=at(j.expires_at);
  if(expired())return patch({phase:"EXPIRED",reason:"JOB_EXPIRED"});
  if(!ch)return patch({reason:"ROLE_CHANNEL_UNAVAILABLE"});
  if(s.phase==="PREPARED"){
   await ch.assertReady();
   const f=await withFileLock(path.join(this.dataDir,"locks","github-write.lock"),async()=>{
    check(!expired(),"JOB_EXPIRED");
    return ch.publishRequest(j.run_id,content);
   },{timeoutMs:1000});
   check(fileOK(j,f,"request")&&f.content===content,"REQUEST_PUBLISH_INVALID");
   await patch({phase:"REQUEST_READY",request_ref:reference(j,f),reason:null});
  }
  const ref=s.request_ref;
  check(ref?.dot_id===j.dot_id&&ref.run_id===j.run_id&&ref.path===coinReviewPath(j.dot_id,j.run_id)&&
    sha(ref.commit)&&ref.blob===blobShaV2(content),"REQUEST_STATE_INVALID");
  const command=coinReviewCommand(j.dot_id,j.run_id,ref.commit,ref.blob);
  const verified=async()=>{
   const f=await ch.verifyRequest(j.run_id,ref.commit,ref.blob,content);
   check(fileOK(j,f,"request")&&f.content===content&&f.commit===ref.commit&&f.blob===ref.blob,"REQUEST_READBACK_INVALID");
  };
  if(s.phase==="REQUEST_READY"||s.phase==="POST_INTENT"){
   await verified();
   if(expired())return patch({phase:"EXPIRED",reason:"JOB_EXPIRED"});
   let c=await ch.findComment(command);
   if(!c&&s.phase==="POST_INTENT")return patch({reason:"POST_UNCERTAIN_NO_REPEAT"});
   if(!c){
    await patch({phase:"POST_INTENT",reason:null});
    if(expired())return patch({phase:"EXPIRED",reason:"JOB_EXPIRED"});
    c=await ch.postComment(command);
   }
   check(Number.isSafeInteger(c?.id)&&c.id>0,"COMMENT_ID_INVALID");
   const proof=await ch.verifyComment(c.id,command);
   const t=at(proof?.created_at);
   check(Number.isFinite(t)&&t>=at(j.created_at)&&t<at(j.expires_at)&&t<=this.clock(),"COMMENT_TIME_INVALID");
   await patch({phase:"WAITING",comment_id:c.id,comment_at:proof.created_at,reason:null});
  }
  if(expired())return patch({phase:"EXPIRED",reason:"JOB_EXPIRED"});
  if(s.phase==="WAITING"){
   check(Number.isSafeInteger(s.comment_id)&&s.comment_id>0,"COMMENT_STATE_INVALID");
   const f=await ch.result(j.run_id);if(!f)return;
   if(!fileOK(j,f,"result"))return patch({phase:"REJECTED",reason:"RESULT_BYTES_INVALID"});
   const proof=await ch.readReference(reference(j,f),"result");await verified();
   await ch.verifyComment(s.comment_id,command);
   if(expired())return patch({phase:"EXPIRED",reason:"JOB_EXPIRED"});
   if(!fileOK(j,proof,"result")||proof.content!==f.content||proof.blob!==f.blob||proof.commit!==f.commit)
    return patch({phase:"REJECTED",reason:"RESULT_READBACK_INVALID"});
   let result;try{result=JSON.parse(proof.content);}catch{return patch({phase:"REJECTED",reason:"RESULT_JSON_INVALID"});}
   const receipt={input_commit:ref.commit,input_blob:ref.blob,source_comment_id:s.comment_id};
   const acceptedAt=this.clock();
   if(at(result?.generated_at)<at(s.comment_at)||!validateCoinReviewReceipt(j,result,receipt,acceptedAt).valid)
    return patch({phase:"REJECTED",reason:"RESULT_RECEIPT_INVALID"});
   await patch({phase:"COMPLETE",reason:null,result_ref:reference(j,proof),result,received_at:iso(acceptedAt)});
  }
 }
 #status(state,status){
  return {schema_version:"a02.coin-review-status.v1",mode:"PAPER_ONLY",no_trade:true,execution:"ADVISORY_ONLY",
   status,cycle_id:state?.cycle_id??null,generated_at:iso(this.clock()),
   dots:ROLES.map(dot_id=>{
    const s=state?.roles.find(r=>r.job.dot_id===dot_id);
    return {dot_id,phase:s?.phase??"NO_ASSIGNMENT",reason:s?.reason??null,assignment_count:s?.job.tasks.length??0,
      run_id:s?.job.run_id??null,comment_id:s?.comment_id??null,received_at:s?.received_at??null,
      result_blob:s?.result_ref?.blob??null,decisions:(s?.result?.decisions??[]).map(d=>({
        asset_id:d.asset_id,pool_address:d.pool_address,decision:d.decision,reason:d.reason
      }))};
   })};
 }
}
