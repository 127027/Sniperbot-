// Local, redacted operational evidence. No dispatch or data-branch writes.
import path from "node:path";
import {writeJsonAtomic} from "../storage/index.mjs";
const code=x=>typeof x==="string"&&/^[A-Z0-9_:,.-]{1,160}$/.test(x)?x:null;
const iso=n=>new Date(n).toISOString();
export function safeCoordinatorError(e){return code(e?.code)??code(e?.message)??"V2_PILOT_ERROR";}
export class CoordinatorProgress{
 constructor({dataDir,clock=Date.now,beat=()=>{}}){this.path=path.join(dataDir,"status","coordinator.json");this.clock=clock;this.beat=beat;this.stage=null;this.stageStarted=null;this.context={};}
 async set(stage,{status="RUNNING",reason=null,dot_id=null,cycle_id=null,run_id=null}={}){
  if(!code(stage)||!["RUNNING","WAITING","RETRY_CHECK","COMPLETE","FAILED","STOPPED"].includes(status))throw Error("COORDINATOR_PROGRESS_INVALID");
  const now=this.clock();if(this.stage!==stage){this.stage=stage;this.stageStarted=now;}
  const id=x=>typeof x==="string"&&/^[a-z0-9-]{1,80}$/.test(x)?x:null;
  const snapshot={schema_version:"a02.coordinator-progress.v1",mode:"PAPER_ONLY",status,stage,reason:code(reason),dot_id:/^dot-[1-5]$/.test(dot_id??"")?dot_id:null,cycle_id:id(cycle_id),run_id:id(run_id),stage_started_at:iso(this.stageStarted),generated_at:iso(now)};
  // A disk failure is not a successful diagnostic. Never emit raw credentials.
  this.context={dot_id:snapshot.dot_id,cycle_id:snapshot.cycle_id,run_id:snapshot.run_id};await writeJsonAtomic(this.path,snapshot);this.beat(status==="RETRY_CHECK"?"RETRY_CHECK":stage,snapshot.reason);return snapshot;
 }
 async failure(e,context={}){return this.set(this.stage??"STARTING",{...this.context,...context,status:"RETRY_CHECK",reason:safeCoordinatorError(e)});}
}
export function inspectCoordinatorProgress(s,now=Date.now()){
 if(!s)return {status:"NOT_STARTED",stage:null,reason:null,fresh:false,age_seconds:null};
 const t=Date.parse(s.generated_at),start=Date.parse(s.stage_started_at);
 if(s.schema_version!=="a02.coordinator-progress.v1"||s.mode!=="PAPER_ONLY"||!code(s.stage)||!["RUNNING","WAITING","RETRY_CHECK","COMPLETE","FAILED","STOPPED"].includes(s.status)||!Number.isFinite(t)||!Number.isFinite(start)||start>t||t>now)return {status:"INVALID",stage:null,reason:null,fresh:false,age_seconds:null};
 const age=Math.floor((now-t)/1000);
 return {...s,reason:code(s.reason),fresh:age<=120,age_seconds:age,status:age>120?"STALE":s.status,recorded_status:s.status};
}
