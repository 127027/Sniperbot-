// Isolated V3 coordinator. No legacy mailbox writes, no paper ledger authority.
// Each role has its own persistent state, independent of all other role results.
// The caller supplies verified V3 channels; the production launcher is not
// switched until all five worker prompts are migrated and accepted.
import path from "node:path";
import {randomUUID} from "node:crypto";
import {persistDiscoveryReceipt} from "./discovery-inbox.mjs";
import {readJson,writeJsonAtomic,withFileLock} from "../storage/index.mjs";
import {ROLES,buildParallelJobs,validateResearchJobV3,validateResearchResultV3,jobPathV3,eventCommandV3,blobShaV2} from "../contracts/research-v3.mjs";
const at=Date.parse,iso=n=>new Date(n).toISOString();
const sha=x=>typeof x==="string"&&/^[a-f0-9]{40}$/.test(x);
const uuid=x=>typeof x==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
const terminal=new Set(["COMPLETE","FAILED","REJECTED","EXPIRED"]);
const phases=new Set(["PREPARED","REQUEST_READY","POST_INTENT","WAITING","RESULT_READY",...terminal]);
const content=q=>JSON.stringify(q,null,2)+"\n";
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const ref=(q,f)=>({dot_id:q.dot_id,run_id:q.run_id,path:f.path,commit:f.commit,blob:f.blob});
const checkFile=(q,f,kind)=>f&&sha(f.commit)&&sha(f.blob)&&f.path===jobPathV3(q.dot_id,q.run_id,kind)&&typeof f.content==="string"&&blobShaV2(f.content)===f.blob;
const reason=e=>typeof e?.code==="string"&&/^[A-Z0-9_:.-]{1,120}$/.test(e.code)?e.code:typeof e?.message==="string"&&/^[A-Z0-9_:.-]{1,120}$/.test(e.message)?e.message:"V3_ROLE_ERROR";
function assert(ok,code){if(!ok)throw Error(code);}
export class ParallelResearchCoordinator{
 constructor({dataDir,channels={},clock=Date.now,uuidFactory=randomUUID}={}){
  assert(typeof dataDir==="string"&&dataDir.length&&Object.keys(channels).every(r=>ROLES.includes(r)&&channels[r]?.protocol==="V3"&&channels[r]?.role===r&&channels[r]?.dispatchMode==="POLL"),"V3_CONFIG_INVALID");
  this.dir=dataDir;this.channels=channels;this.clock=clock;this.uuidFactory=uuidFactory;
 }
 #cyclePath(id){assert(uuid(id),"V3_CYCLE_ID_INVALID");return path.join(this.dir,"coordination","parallel-v3",id,"cycle.json");}
 #rolePath(id,role){assert(uuid(id)&&ROLES.includes(role),"V3_ROLE_PATH_INVALID");return path.join(this.dir,"coordination","parallel-v3",id,role+".json");}
 #lock(id,role){return path.join(this.dir,"locks","parallel-v3-"+id+"-"+role+".lock");}
 async prepare(initial){
  const cycle=initial?.cycle_id,p=this.#cyclePath(cycle);
  return withFileLock(this.#lock(cycle,"setup"),async()=>{
   const old=await readJson(p,null);
   if(old){assert(same(old.initial,initial),"V3_CYCLE_CONFLICT");this.#checkCycle(old,cycle);return old;}
   assert(at(initial.created_at)<=this.clock()&&this.clock()<at(initial.expires_at),"V3_INITIAL_TIME_INVALID");
   const jobs=buildParallelJobs(initial,{uuid:this.uuidFactory});
   const s={schema_version:"a02.parallel-cycle.v3",mode:"PAPER_ONLY",no_trade:true,cycle_id:cycle,initial,jobs};
   this.#checkCycle(s,cycle);await writeJsonAtomic(p,s);return s;
  });
 }
 #checkCycle(s,id){
  assert(s?.schema_version==="a02.parallel-cycle.v3"&&s.mode==="PAPER_ONLY"&&s.no_trade===true&&s.cycle_id===id&&s.initial?.cycle_id===id&&s.jobs&&Object.keys(s.jobs).length===5,"V3_CYCLE_INVALID");
  assert(new Set(ROLES.map(r=>s.jobs[r]?.run_id)).size===5&&ROLES.every(r=>{const q=s.jobs[r];return validateResearchJobV3(q).valid&&q.dot_id===r&&q.cycle_id===id&&same(q,{...s.initial,schema_version:"a02.research.job.v3",dot_id:r,run_id:q.run_id,predecessors:[]});}),"V3_CYCLE_JOB_BINDING_INVALID");
 }
 async #load(id){const s=await readJson(this.#cyclePath(id));this.#checkCycle(s,id);return s;}
 async #save(q,s,patch={}){const next={...s,...patch,updated_at:iso(this.clock())};await writeJsonAtomic(this.#rolePath(q.cycle_id,q.dot_id),next);return next;}
 #checkState(s,q){
  assert(s?.schema_version==="a02.parallel-role.v3"&&s.mode==="PAPER_ONLY"&&s.no_trade===true&&s.run_id===q.run_id&&s.cycle_id===q.cycle_id&&s.dot_id===q.dot_id&&phases.has(s.phase),"V3_ROLE_STATE_INVALID");
  if(["REQUEST_READY","POST_INTENT","WAITING","RESULT_READY","COMPLETE","FAILED","REJECTED"].includes(s.phase)){
   const rr=s.request_ref;assert(rr?.dot_id===q.dot_id&&rr.run_id===q.run_id&&rr.path===jobPathV3(q.dot_id,q.run_id)&&sha(rr.commit)&&rr.blob===blobShaV2(content(q)),"V3_REQUEST_STATE_INVALID");
  }
  if(["WAITING","RESULT_READY","COMPLETE","FAILED","REJECTED"].includes(s.phase))assert(Number.isSafeInteger(s.comment_id)&&s.comment_id>0,"V3_COMMENT_STATE_INVALID");
 }
 async #role(q){
  return withFileLock(this.#lock(q.cycle_id,q.dot_id),async()=>{
   let s=await readJson(this.#rolePath(q.cycle_id,q.dot_id),null);
   if(!s)s=await this.#save(q,{schema_version:"a02.parallel-role.v3",mode:"PAPER_ONLY",no_trade:true,cycle_id:q.cycle_id,run_id:q.run_id,dot_id:q.dot_id,phase:"PREPARED"});
   this.#checkState(s,q);
   if(terminal.has(s.phase))return s;
   const tr=this.channels[q.dot_id],patch=async p=>{s=await this.#save(q,s,p);return s;};
   const expired=()=>this.clock()>=at(q.expires_at);
   if(s.phase!=="RESULT_READY"&&expired())return patch({phase:"EXPIRED",reason:"JOB_TTL_EXCEEDED"});
   if(this.clock()<at(q.created_at))return patch({reason:"LOCAL_CLOCK_BEFORE_JOB"});
   if(!tr)return patch({reason:"ROLE_CHANNEL_NOT_CONFIGURED"});
   try{
    if(s.phase==="RESULT_READY")return await this.#finalize(q,s,patch);
    if(s.phase==="PREPARED"){
     await tr.assertReady();await tr.verifyCatalogReference(q.catalog);
     if(expired())return patch({phase:"EXPIRED",reason:"JOB_TTL_EXCEEDED"});
     // Only the shared Git write is serialized, not the research, reads or result checks.
     const f=await withFileLock(path.join(this.dir,"locks","github-write.lock"),async()=>{
      if(expired())throw Error("JOB_TTL_EXCEEDED");return tr.publishRequest(q.run_id,content(q));
     },{timeoutMs:1000});
     assert(checkFile(q,f,"request")&&f.content===content(q),"V3_REQUEST_RECEIPT_INVALID");
     await patch({phase:"REQUEST_READY",request_ref:ref(q,f),reason:null});
    }
    const rr=s.request_ref,cmd=eventCommandV3(q.dot_id,q.run_id,rr.commit,rr.blob);
    if(expired())return patch({phase:"EXPIRED",reason:"JOB_TTL_EXCEEDED"});
    if(s.phase==="REQUEST_READY"){
     await tr.assertReady();const f=await tr.verifyRequest(q.run_id,rr.commit,rr.blob,content(q));
     assert(checkFile(q,f,"request")&&f.content===content(q)&&f.commit===rr.commit,"V3_REQUEST_READBACK_INVALID");
     const existing=await tr.findComment(cmd);
     if(existing){assert(Number.isSafeInteger(existing.id)&&existing.id>0,"V3_COMMENT_INVALID");await patch({phase:"WAITING",comment_id:existing.id,reason:null});}
     else{
      if(expired())return patch({phase:"EXPIRED",reason:"JOB_TTL_EXCEEDED"});
      // Persist intent BEFORE the call. A lost response is never blindly reposted.
      await patch({phase:"POST_INTENT",reason:null});
      if(expired())return patch({phase:"EXPIRED",reason:"JOB_TTL_EXCEEDED"});
      const c=await tr.postComment(cmd);assert(Number.isSafeInteger(c?.id)&&c.id>0,"V3_COMMENT_INVALID");
      await patch({phase:"WAITING",comment_id:c.id,reason:null});
     }
    }
    if(s.phase==="POST_INTENT"){
     const c=await tr.findComment(cmd);
     if(!c)return patch({reason:"POST_OUTCOME_UNCERTAIN_NO_REPOST"});
     assert(Number.isSafeInteger(c.id)&&c.id>0,"V3_COMMENT_INVALID");await patch({phase:"WAITING",comment_id:c.id,reason:null});
    }
    if(expired())return patch({phase:"EXPIRED",reason:"JOB_TTL_EXCEEDED"});
    if(s.phase==="WAITING"){
     const f=await tr.result(q.run_id);if(!f)return patch({reason:null});
     if(!checkFile(q,f,"result"))return patch({phase:"REJECTED",reason:"RESULT_BYTES_INVALID"});
     const pinned=await tr.readReference(ref(q,f),"result"),qf=await tr.verifyRequest(q.run_id,rr.commit,rr.blob,content(q));
     await tr.verifyComment(s.comment_id,cmd);
     assert(checkFile(q,pinned,"result")&&pinned.commit===f.commit&&pinned.blob===f.blob&&pinned.content===f.content&&checkFile(q,qf,"request")&&qf.commit===rr.commit&&qf.blob===rr.blob&&qf.content===content(q),"V3_RESULT_READBACK_INVALID");
     if(expired())return patch({phase:"EXPIRED",reason:"JOB_TTL_EXCEEDED"});
     let result;try{result=JSON.parse(pinned.content);}catch{return patch({phase:"REJECTED",reason:"RESULT_JSON_INVALID"});}
     const receipt={input_commit:rr.commit,input_blob:rr.blob,source_comment_id:s.comment_id},acceptedAt=this.clock(),v=validateResearchResultV3(q,result,receipt,acceptedAt);
     if(!v.valid)return patch({phase:"REJECTED",reason:"RESULT_CONTRACT_INVALID",errors:v.errors});
     await patch({phase:"RESULT_READY",reason:null,accepted_at:iso(acceptedAt),result_ref:ref(q,pinned),run_status:result.run_status,self_report:result.self_report,accepted_receipt:{request_file:qf,result_file:pinned,event_receipt:receipt}});
     return await this.#finalize(q,s,patch);
    }
    return s;
   }catch(e){return patch({reason:reason(e)});}
  },{timeoutMs:1000});
 }
 #accepted(q,s){
  const a=s.accepted_receipt,rr=s.request_ref,rf=s.result_ref;
  assert(a&&checkFile(q,a.request_file,"request")&&checkFile(q,a.result_file,"result")&&same(ref(q,a.request_file),rr)&&same(ref(q,a.result_file),rf)&&a.request_file.content===content(q)&&same(a.event_receipt,{input_commit:rr.commit,input_blob:rr.blob,source_comment_id:s.comment_id}),"V3_ACCEPTED_RECEIPT_INVALID");
  const result=JSON.parse(a.result_file.content);
  assert(at(s.accepted_at)<=this.clock()&&validateResearchResultV3(q,result,a.event_receipt,at(s.accepted_at)).valid&&result.run_status===s.run_status&&same(result.self_report,s.self_report),"V3_ACCEPTED_RESULT_INVALID");
  return {a,result};
 }
 async #finalize(q,s,patch){
  const {a,result}=this.#accepted(q,s);
  if(result.discoveries.length)await persistDiscoveryReceipt(this.dir,{requestFile:a.request_file,resultFile:a.result_file,eventReceipt:a.event_receipt,acceptedAt:s.accepted_at});
  return patch({phase:result.run_status==="FAILED"?"FAILED":"COMPLETE",reason:result.run_status==="FAILED"?"ROLE_REPORTED_FAILED":null});
 }
 async aggregate(id){
  const cycle=await this.#load(id),now=this.clock(),roles=[],items=[];
  for(const role of ROLES){
   const q=cycle.jobs[role];
   try{
    const s=await readJson(this.#rolePath(id,role),null);
    if(!s){roles.push({dot_id:role,phase:"NOT_STARTED",reason:null});continue;}
    this.#checkState(s,q);
    const row={dot_id:role,phase:s.phase,reason:s.reason??null,run_id:q.run_id,accepted_at:s.accepted_at??null};
    if(s.phase==="COMPLETE"){
     const {result}=this.#accepted(q,s),age=now-at(result.generated_at);
     row.run_status=result.run_status;row.fresh=age>=0&&age<=900000;row.generated_at=result.generated_at;row.result_blob=s.result_ref.blob;row.discovery_count=result.discoveries.length;
     for(const x of result.results)items.push({dot_id:role,asset_id:x.asset_id,pool_address:q.candidates.find(c=>c.asset_id===x.asset_id).pool_address,assessment:x.assessment,status:x.status,generated_at:result.generated_at,fresh:row.fresh,source_count:x.research.filter(e=>e.status==="SUPPORTED").length,conflict:x.research.some(e=>e.status==="CONFLICT"),risk:x.risk,missing_fields:x.missing_fields});
    }
    roles.push(row);
   }catch(e){roles.push({dot_id:role,phase:"UNAVAILABLE",reason:reason(e)});}
  }
  const assets=cycle.initial.candidates.map(c=>{
   const findings=items.filter(x=>x.asset_id===c.asset_id),fresh=findings.filter(x=>x.fresh&&x.status!=="FAILED");
   const adverse=fresh.some(x=>x.assessment==="RISK_REJECTED"||Object.values(x.risk??{}).includes("ADVERSE")),conflict=fresh.some(x=>x.conflict||["CONFLICT","AUDIT_MISMATCH"].includes(x.assessment));
   return {asset_id:c.asset_id,pool_address:c.pool_address,findings,fresh_role_count:fresh.length,research_status:adverse?"ADVERSE_RESEARCH":conflict?"CONFLICT_RESEARCH":fresh.length===5?"FIVE_FRESH_ROLE_REPORTS":"PARTIAL_RESEARCH",trade_status:"BLOCKED_INTEGRATION_SHADOW"};
  });
  return {schema_version:"a02.parallel-research-summary.v3",mode:"PAPER_ONLY",no_trade:true,trade_status:"BLOCKED_INTEGRATION_SHADOW",cycle_id:id,generated_at:iso(now),roles,assets,all_terminal:roles.every(x=>terminal.has(x.phase)),fresh_role_count:roles.filter(x=>x.fresh).length,scope:"BATCH_ONLY",global_market_coverage:"UNKNOWN"};
 }
 async tickRole(id,role){assert(ROLES.includes(role),"V3_ROLE_INVALID");const c=await this.#load(id);return this.#role(c.jobs[role]);}
 async tick(id){
  const c=await this.#load(id);
  const rows=await Promise.allSettled(ROLES.map(r=>this.#role(c.jobs[r])));
  return {cycle_id:id,mode:"PAPER_ONLY",no_trade:true,trade_status:"BLOCKED_INTEGRATION_SHADOW",roles:rows.map((x,i)=>x.status==="fulfilled"?x.value:{dot_id:ROLES[i],phase:"UNAVAILABLE",reason:reason(x.reason)}),all_terminal:rows.every(x=>x.status==="fulfilled"&&terminal.has(x.value.phase))};
 }
}
