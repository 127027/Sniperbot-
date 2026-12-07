// Persist a bounded active V3 batch before any dispatch. Research only.
import path from "node:path";
import {readJson,writeJsonAtomic,withFileLock} from "../storage/index.mjs";
import {validateResearchJobV2} from "../contracts/research-v2.mjs";
const at=Date.parse,iso=n=>new Date(n).toISOString();
export const parallelStatusPath=d=>path.join(d,"status","parallel-research.json");
const base=(now,status,reason=null)=>({schema_version:"a02.parallel-runtime.v3",mode:"PAPER_ONLY",no_trade:true,trade_status:"BLOCKED_INTEGRATION_SHADOW",status,reason,generated_at:iso(now),cycle_id:null,roles:[],assets:[]});
export class ParallelResearchRuntime{
 constructor({dataDir,coordinator,buildInitial,clock=Date.now}){
  this.dir=dataDir;this.coordinator=coordinator;this.buildInitial=buildInitial;this.clock=clock;this.path=path.join(dataDir,"coordination","parallel-v3","active.json");
 }
 async tick(){
  return withFileLock(path.join(this.dir,"locks","parallel-runtime.lock"),async()=>{
   let s=await readJson(this.path,null),now=this.clock();
   if(s&&(s.schema_version!=="a02.parallel-runtime-state.v3"||s.mode!=="PAPER_ONLY"||!validateResearchJobV2(s.initial).valid||s.initial.dispatch_mode!=="POLL"||s.finished_at!==null&&(!Number.isFinite(at(s.finished_at))||at(s.finished_at)>now)))throw Error("V3_RUNTIME_STATE_INVALID");
   if(s?.finished_at&&now-at(s.finished_at)<60000)return this.#status("CYCLE_BACKOFF",await this.coordinator.aggregate(s.initial.cycle_id));
   if(!s||s.finished_at){
    const initial=await this.buildInitial();
    if(!validateResearchJobV2(initial).valid||initial.dot_id!=="dot-1"||initial.dispatch_mode!=="POLL"||at(initial.created_at)>this.clock()||at(initial.expires_at)<=this.clock()||initial.cycle_id===s?.initial.cycle_id)throw Error("V3_RUNTIME_INITIAL_INVALID");
    s={schema_version:"a02.parallel-runtime-state.v3",mode:"PAPER_ONLY",initial,finished_at:null};await writeJsonAtomic(this.path,s);
   }
   await this.coordinator.prepare(s.initial);
   const report=await this.coordinator.tick(s.initial.cycle_id),aggregate=await this.coordinator.aggregate(s.initial.cycle_id);
   if(report.all_terminal&&aggregate.all_terminal){s={...s,finished_at:iso(this.clock())};await writeJsonAtomic(this.path,s);}
   return this.#status(s.finished_at?"CYCLE_COMPLETE":"OBSERVING",aggregate);
  },{timeoutMs:1000});
 }
 async #status(status,a){
  const row={...base(this.clock(),status),cycle_id:a.cycle_id,roles:a.roles,assets:a.assets,fresh_role_count:a.fresh_role_count};await writeJsonAtomic(parallelStatusPath(this.dir),row);return row;
 }
}
export async function readParallelStatus(dataDir,protocol,now=Date.now()){
 if(protocol!=="V3")return base(now,"NOT_ACTIVATED","V2_CURRENTLY_CONFIGURED");
 try{
  const s=await readJson(parallelStatusPath(dataDir),null);
  if(!s)return base(now,"NOT_STARTED");
  if(s.schema_version!=="a02.parallel-runtime.v3"||s.mode!=="PAPER_ONLY"||s.no_trade!==true||s.trade_status!=="BLOCKED_INTEGRATION_SHADOW"||!Array.isArray(s.roles)||s.roles.length>5||!Array.isArray(s.assets)||s.assets.length>12||!Number.isFinite(at(s.generated_at))||at(s.generated_at)>now)return base(now,"INVALID");
  if(now-at(s.generated_at)>180000)return base(now,"STALE","V3_STATUS_EXPIRED");
  const isFresh=f=>f.fresh===true&&Number.isFinite(at(f.generated_at))&&at(f.generated_at)<=now&&now-at(f.generated_at)<=900000;
  const roles=s.roles.map(r=>({...r,fresh:isFresh(r)}));
  const assets=s.assets.map(a=>{
   const findings=a.findings.map(f=>({...f,fresh:isFresh(f)})),fresh=findings.filter(f=>f.fresh&&f.status!=="FAILED");
   return {...a,findings,fresh_role_count:fresh.length,research_status:fresh.some(f=>f.assessment==="RISK_REJECTED"||Object.values(f.risk??{}).includes("ADVERSE"))?"ADVERSE_RESEARCH":fresh.some(f=>f.conflict||["CONFLICT","AUDIT_MISMATCH"].includes(f.assessment))?"CONFLICT_RESEARCH":fresh.length===5?"FIVE_FRESH_ROLE_REPORTS":"PARTIAL_RESEARCH",trade_status:"BLOCKED_INTEGRATION_SHADOW"};
  });
  return {...s,roles,assets,fresh_role_count:roles.filter(r=>r.fresh).length};
 }catch{return base(now,"UNAVAILABLE");}
}
