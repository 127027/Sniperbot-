// One bounded research cycle, durable state, no orders or automatic new cycle.
// Explicitly configured role channels only. Production launcher stays unchanged.
import path from "node:path";
import {persistDiscoveryReceipt} from "./discovery-inbox.mjs";
import {buildPaperDecisionReport} from "../core/paper-decision-report.mjs";
import {randomUUID} from "node:crypto";
import {readJson,writeJsonAtomic,withFileLock} from "../storage/index.mjs";
import {ROLES,validateResearchJobV2,validateResearchResultV2,buildNextResearchJobV2,jobPathV2,eventCommandV2,blobShaV2} from "../contracts/research-v2.mjs";
const fail=code=>{throw Object.assign(Error(code),{code});};
const at=Date.parse,iso=x=>new Date(x).toISOString();
const terminal=new Set(["COMPLETE","EXPIRED","REJECTED","FAILED"]);
const phases=new Set(["PREPARED","REQUEST_READY","POST_INTENT","WAITING","RESULT_READY","ROLE_NOT_CONNECTED",...terminal]);
const sha=x=>typeof x==="string"&&/^[a-f0-9]{40}$/.test(x);
const ref=(f,q)=>({dot_id:q.dot_id,run_id:q.run_id,path:f.path,commit:f.commit,blob:f.blob});
const body=q=>JSON.stringify(q,null,2)+"\n";
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function fileOK(f,q,kind){return f&&sha(f.commit)&&sha(f.blob)&&f.path===jobPathV2(q.dot_id,q.run_id,kind)&&typeof f.content==="string"&&blobShaV2(f.content)===f.blob;}
export class ResearchCoordinatorV2{
 constructor({dataDir,channels,clock=()=>Date.now(),uuid=randomUUID,enricher=null,riskCollector=null,paperRuntime=null,dispatchMode="WORK"}={}){
  if(typeof dataDir!=="string"||!dataDir||!channels?.["dot-1"]||Object.keys(channels).some(r=>!ROLES.includes(r)))fail("V2_CONFIG_INVALID");
  if(!["WORK","POLL"].includes(dispatchMode))fail("DISPATCH_MODE_INVALID");
  this.dataDir=dataDir;this.dispatchMode=dispatchMode;this.channels=channels;this.clock=clock;this.uuid=uuid;this.enricher=enricher;this.riskCollector=riskCollector;this.paperRuntime=paperRuntime;
  this.statePath=path.resolve(dataDir,"coordination",dispatchMode==="POLL"?"research-poll-v2-state.json":"research-v2-state.json");this.lockPath=path.resolve(dataDir,"locks","research-v2.lock");
 }
 async #save(s){const out={...s,updated_at:iso(this.clock())};await writeJsonAtomic(this.statePath,out);return out;}
 async #patch(s,patch){return this.#save({...s,...patch});}
 #stateOK(s){
  if(!s||s.schema_version!=="a02.coordinator.v2"||s.mode!=="PAPER_ONLY"||s.no_trade!==true||!phases.has(s.phase)||!validateResearchJobV2(s.job).valid||(s.job.dispatch_mode??"WORK")!==this.dispatchMode||!Array.isArray(s.completed)||s.completed.length!==s.job.predecessors.length||!Array.isArray(s.deferred_discoveries)||s.cycle_id!==s.job.cycle_id)fail("V2_STATE_INVALID");
  if(!s.completed.every((x,i)=>x&&same(x.result_ref,s.job.predecessors[i])))fail("V2_STATE_PREDECESSOR_MISMATCH");
 }
 async #verifyCompleted(s){
  // Verify immutable predecessors again, including actual comment receipts.
  const verified=[];
  for(let i=0;i<s.completed.length;i++){
   const x=s.completed[i],tr=this.channels[x.result_ref.dot_id];if(!tr)fail("PREDECESSOR_CHANNEL_MISSING");
   const qf=await tr.readReference(x.request_ref,"request"),rf=await tr.readReference(x.result_ref,"result");
   let q,r;try{q=JSON.parse(qf.content);r=JSON.parse(rf.content);}catch{fail("PREDECESSOR_JSON_INVALID");}
   if(!fileOK(qf,q,"request")||!fileOK(rf,q,"result")||!validateResearchJobV2(q).valid||q.cycle_id!==s.cycle_id||(q.dispatch_mode??"WORK")!==this.dispatchMode||q.dot_id!==ROLES[i]||!same(q.predecessors,s.job.predecessors.slice(0,i)))fail("PREDECESSOR_BINDING_INVALID");
   if(x.event_receipt.input_commit!==qf.commit||x.event_receipt.input_blob!==qf.blob)fail("PREDECESSOR_RECEIPT_INVALID");
   await tr.verifyComment(x.event_receipt.source_comment_id,eventCommandV2(q.dot_id,q.run_id,qf.commit,qf.blob,this.dispatchMode));
   if(!validateResearchResultV2(q,r,x.event_receipt,at(x.accepted_at)).valid||r.run_status==="FAILED")fail("PREDECESSOR_RESULT_INVALID");
   verified.push({job:q,result:r});
  }
  return verified;
 }
 async tick({initialJob,nextCycle=false}={}){
  return withFileLock(this.lockPath,async()=>{
   let s=await readJson(this.statePath,null);
   if(s&&nextCycle){
    this.#stateOK(s);
    if(!terminal.has(s.phase)&&!(s.phase==="ROLE_NOT_CONNECTED"&&this.clock()>at(s.job.expires_at)))fail("V2_PREVIOUS_CYCLE_NOT_TERMINAL");
    if(!validateResearchJobV2(initialJob).valid||(initialJob.dispatch_mode??"WORK")!==this.dispatchMode||initialJob.dot_id!=="dot-1"||initialJob.cycle_id===s.cycle_id||initialJob.run_id===s.job.run_id||s.completed.some(x=>x.result_ref.run_id===initialJob.run_id)||at(initialJob.created_at)>this.clock()||at(initialJob.expires_at)<=this.clock())fail("V2_NEW_CYCLE_INVALID");
    const archive=path.join(path.dirname(this.statePath),this.dispatchMode==="POLL"?"poll-v2-archive":"v2-archive",s.cycle_id+".json"),prior=await readJson(archive,null);
    if(prior&&!same(prior,s))fail("V2_ARCHIVE_CONFLICT");
    if(!prior)await writeJsonAtomic(archive,s);
    s=null;
   }
   if(!s){
    if(!validateResearchJobV2(initialJob).valid||(initialJob.dispatch_mode??"WORK")!==this.dispatchMode||initialJob.dot_id!=="dot-1")fail("INITIAL_V2_JOB_REQUIRED");
    s=await this.#save({schema_version:"a02.coordinator.v2",mode:"PAPER_ONLY",no_trade:true,cycle_id:initialJob.cycle_id,phase:"PREPARED",job:initialJob,completed:[],deferred_discoveries:[],trade_status:"BLOCKED_RESEARCH_PILOT"});
   }
   this.#stateOK(s);
   if(terminal.has(s.phase))return s;
   let q=s.job;const tr=this.channels[q.dot_id];
   if(this.clock()<at(q.created_at))fail("LOCAL_CLOCK_BEFORE_JOB");
   if(this.clock()>at(q.expires_at))return this.#patch(s,{phase:"EXPIRED",reason:"JOB_TTL_EXCEEDED"});
   if(!tr){
    if(!["PREPARED","ROLE_NOT_CONNECTED"].includes(s.phase))fail("V2_DISCONNECTED_ACTIVE_JOB");
    await this.#verifyCompleted(s);
    return this.#patch(s,{phase:"ROLE_NOT_CONNECTED",reason:"ROLE_CHANNEL_NOT_CONFIGURED"});
   }
   if(s.phase==="ROLE_NOT_CONNECTED")s=await this.#patch(s,{phase:"PREPARED",reason:null});
   if(s.phase==="PREPARED"){
    await this.#verifyCompleted(s);await tr.assertReady();await tr.assertAncestor(q.catalog.commit);
    if(this.dispatchMode==="POLL")await tr.verifyCatalogReference(q.catalog);
    if(this.enricher&&ROLES.indexOf(q.dot_id)>=2&&!s.enrichment){
     const enriched=await this.enricher.enrich(q);q=enriched.job;
     s=await this.#patch(s,{job:q,enrichment:enriched.report});
    }
    if(q.dot_id==="dot-4"&&this.riskCollector&&!q.local_risk){
     const local_risk=await this.riskCollector.collect(q);q={...q,local_risk,created_at:local_risk.generated_at};
     if(!validateResearchJobV2(q).valid)fail("LOCAL_RISK_OUTPUT_INVALID");
     s=await this.#patch(s,{job:q});
    }
    if(this.clock()>=at(q.expires_at))return this.#patch(s,{phase:"EXPIRED",reason:"JOB_TTL_EXCEEDED"});
    const content=body(q);
    const f=await tr.publishRequest(q.run_id,content);
    if(!fileOK(f,q,"request")||f.content!==content)fail("REQUEST_RECEIPT_INVALID");
    s=await this.#patch(s,{phase:"REQUEST_READY",request_ref:ref(f,q)});
   }
   const content=body(q),rr=s.request_ref;
   if(!rr||rr.path!==jobPathV2(q.dot_id,q.run_id)||rr.blob!==blobShaV2(content)||!sha(rr.commit))fail("REQUEST_STATE_INVALID");
   const command=eventCommandV2(q.dot_id,q.run_id,rr.commit,rr.blob,this.dispatchMode);
   if(s.phase==="REQUEST_READY"){
    await this.#verifyCompleted(s);await tr.assertReady();await tr.verifyRequest(q.run_id,rr.commit,rr.blob,content);
    if(this.clock()>at(q.expires_at))return this.#patch(s,{phase:"EXPIRED",reason:"JOB_TTL_EXCEEDED"});
    const existing=await tr.findComment(command);
    if(existing)s=await this.#patch(s,{phase:"WAITING",comment_id:existing.id});
    else{
     s=await this.#patch(s,{phase:"POST_INTENT"});
     if(this.clock()>at(q.expires_at))return this.#patch(s,{phase:"EXPIRED",reason:"JOB_TTL_EXCEEDED"});
     const c=await tr.postComment(command);s=await this.#patch(s,{phase:"WAITING",comment_id:c.id});
    }
   }
   if(s.phase==="POST_INTENT"){
    const c=await tr.findComment(command);
    if(!c)return this.#patch(s,{reason:"POST_OUTCOME_UNCERTAIN_NO_REPOST"});
    s=await this.#patch(s,{phase:"WAITING",comment_id:c.id,reason:null});
   }
   if(s.phase==="WAITING"){
    const f=await tr.result(q.run_id);if(!f)return s;
    if(!fileOK(f,q,"result"))return this.#patch(s,{phase:"REJECTED",reason:"RESULT_BYTES_INVALID"});
    const pinned=await tr.readReference(ref(f,q),"result");
    const qf=await tr.verifyRequest(q.run_id,rr.commit,rr.blob,content);
    await tr.verifyComment(s.comment_id,command);
    if(!fileOK(qf,q,"request")||qf.content!==content||!fileOK(pinned,q,"result")||pinned.blob!==f.blob||pinned.content!==f.content)fail("RESULT_READBACK_INVALID");
    let r;try{r=JSON.parse(pinned.content);}catch{return this.#patch(s,{phase:"REJECTED",reason:"RESULT_JSON_INVALID"});}
    const event_receipt={input_commit:rr.commit,input_blob:rr.blob,source_comment_id:s.comment_id},accepted_at=iso(this.clock());
    const v=validateResearchResultV2(q,r,event_receipt,at(accepted_at),{requireCanonicalDiscovery:true});
    if(!v.valid)return this.#patch(s,{phase:"REJECTED",errors:v.errors});
    s=await this.#patch(s,{phase:"RESULT_READY",accepted:{request_ref:rr,result_ref:ref(pinned,q),event_receipt,accepted_at,run_status:r.run_status,report:r.self_report,...(s.enrichment?{enrichment:s.enrichment}:{})}});
   }
   if(s.phase==="RESULT_READY"){
    const a=s.accepted;if(!a||!same(a.request_ref,rr))fail("ACCEPTED_STATE_INVALID");
    const verifiedPredecessors=await this.#verifyCompleted(s);
    const qf=await tr.readReference(rr,"request"),rf=await tr.readReference(a.result_ref,"result");
    await tr.verifyComment(a.event_receipt.source_comment_id,command);
    if(!fileOK(qf,q,"request")||qf.content!==content||!fileOK(rf,q,"result"))fail("ACCEPTED_READBACK_INVALID");
    let r;try{r=JSON.parse(rf.content);}catch{fail("ACCEPTED_JSON_INVALID");}
    if(!validateResearchResultV2(q,r,a.event_receipt,at(a.accepted_at)).valid||a.run_status!==r.run_status)fail("ACCEPTED_RESULT_INVALID");
    if(r.run_status==="FAILED")return this.#patch(s,{phase:"FAILED",reason:"ROLE_REPORTED_FAILED"});
    if(q.dot_id==="dot-5"){
     const paper_decision=buildPaperDecisionReport({job:q,result:r,predecessors:verifiedPredecessors,nowMs:this.clock()});
     const paper_execution=this.paperRuntime&&this.dispatchMode==="POLL"?await this.paperRuntime.processVerifiedReport(paper_decision):null;
     return this.#patch(s,{phase:"COMPLETE",final_receipt:a,paper_decision,paper_execution});
    }
    const createdAt=iso(this.clock()),next=buildNextResearchJobV2({requestFile:qf,resultFile:rf,eventReceipt:a.event_receipt,nextRunId:this.uuid(),createdAt,expiresAt:iso(at(createdAt)+(this.dispatchMode==="POLL"?5400000:900000))});
    if(this.dispatchMode==="POLL"&&r.discoveries.length)await persistDiscoveryReceipt(this.dataDir,{requestFile:qf,resultFile:rf,eventReceipt:a.event_receipt,acceptedAt:a.accepted_at});
    // Persist deferred discoveries in the same atomic state update. No asset
    // enrichment yet; input stays explicit about missing local evidence.
    const queued=[...s.deferred_discoveries,...next.deferred_discoveries.map(c=>({candidate:c,discovered_by:q.dot_id,result_ref:a.result_ref}))];
    return this.#save({schema_version:s.schema_version,mode:s.mode,no_trade:true,cycle_id:s.cycle_id,phase:this.channels[next.job.dot_id]?"PREPARED":"ROLE_NOT_CONNECTED",job:next.job,completed:[...s.completed,a],deferred_discoveries:queued,trade_status:"BLOCKED_RESEARCH_PILOT"});
   }
   return s;
  },{timeoutMs:1000});
 }
}
