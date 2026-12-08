// One PAPER_ONLY supervisor. Never dispatches a job itself or authorizes trades.
import path from "node:path";
import net from "node:net";
import {spawn} from "node:child_process";
import {createInterface} from "node:readline";
import {appendFileSync,statSync,rmSync,renameSync,mkdirSync} from "node:fs";
import {readFile,mkdir,writeFile,rename,unlink} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {randomUUID} from "node:crypto";
import {takeSupervisorStop} from "./stop-request.mjs";

export const WORKERS=Object.freeze([
 {id:"collector",script:"src/runtime/collector-process.mjs",args:[],timeoutMs:900000},
 {id:"engine",script:"src/runtime/engine-process.mjs",args:[],timeoutMs:600000},
 {id:"coordinator",script:"scripts/research-v2-pilot.mjs",args:["--run","--poll","--continuous"],timeoutMs:900000},
 {id:"dashboard",script:"src/runtime/dashboard-server.mjs",args:[],timeoutMs:120000},
 {id:"strategy-preview",script:"src/runtime/strategy-preview-process.mjs",args:[],timeoutMs:120000},
 {id:"pool-events",script:"src/runtime/pool-event-process.mjs",args:[],timeoutMs:180000}
]);
const PAPER_WORKER=Object.freeze({id:"strategy-paper",script:"src/runtime/strategy-paper-process.mjs",args:[],timeoutMs:240000});
export function selectWorkers(config){
 const configuredStage=config?.runtime?.integration_stage;
 const stage=configuredStage??"SHADOW_ONLY";
 const protocol=config?.runtime?.research_protocol??"V2";
 if(!["SHADOW_ONLY","PAPER_LOCAL"].includes(stage)||stage==="PAPER_LOCAL"&&config?.mode!=="PAPER_ONLY")throw Error("INTEGRATION_STAGE_CONFIG_INVALID");
 if(!["V2","V3","COIN_REVIEW_V1"].includes(protocol)||protocol==="V3"&&(config?.mode!=="PAPER_ONLY"||configuredStage==null)||
    protocol==="COIN_REVIEW_V1"&&(config.mode!=="PAPER_ONLY"||configuredStage!=="SHADOW_ONLY"||config.runtime?.coin_review_dispatch_approved!==true))throw Error("RESEARCH_PROTOCOL_CONFIG_INVALID");
 return WORKERS.map(worker=>{
  if(worker.id==="coordinator"&&protocol==="COIN_REVIEW_V1")return {...worker,script:"src/runtime/coin-review-process.mjs",args:[]};
  if(worker.id==="coordinator"&&protocol==="V3")return {...worker,script:"scripts/research-v3-pilot.mjs",args:[]};
  if(worker.id==="strategy-preview"&&stage==="PAPER_LOCAL")return PAPER_WORKER;
  return worker;
 });
}
const safe=x=>typeof x==="string"&&/^[A-Z0-9_:,.-]{1,160}$/.test(x)?x:null;
export function restartDelay(failures){return Math.min(300000,5000*2**Math.min(6,Math.max(0,failures-1)));}
export function statusAge(value,now=Date.now()){const t=Date.parse(value);return Number.isFinite(t)&&t<=now?Math.floor((now-t)/1000):null;}
export function redact(line,env=process.env){
 let s=String(line);
 for(const key of ["A02_GITHUB_TOKEN","R32_HELIUS_API_KEY","A02_JUPITER_API_KEY"]){const v=env[key];if(v)s=s.split(v).join("[REDACTED]");}
 return s.replace(/([?&](?:api[-_]?key|token|key)=)[^&\s"']+/gi,"$1[REDACTED]").replace(/Bearer\s+[^\s"']+/gi,"Bearer [REDACTED]").slice(0,4000);
}
export class Supervisor{
 constructor({root,workers=WORKERS,spawnImpl=spawn,clock=()=>performance.now(),wallClock=Date.now,log=()=>{},graceMs=45000}){
  this.root=root;this.spawnImpl=spawnImpl;this.clock=clock;this.wallClock=wallClock;this.log=log;this.graceMs=graceMs;this.stopping=false;
  this.records=workers.map(spec=>({spec,child:null,state:"PENDING",phase:null,reason:null,pid:null,failures:0,restarts:0,launches:0,nextAt:0,lastBeat:0,lastProgressAt:null,started:0,stopAt:null,lastExit:null}));
 }
 start(r){
  const n=this.clock();r.state="STARTING";r.started=n;r.lastBeat=n;r.lastProgressAt=null;r.stopAt=null;r.phase=null;r.reason=null;r.launches++;if(r.launches>1)r.restarts++;
  let child;
  try{child=this.spawnImpl(process.execPath,[path.join(this.root,r.spec.script),...r.spec.args],{cwd:this.root,windowsHide:true,stdio:["ignore","pipe","pipe","ipc"],env:process.env});}
  catch(e){this.finished(r,null,null,e?.code??"SPAWN_FAILED");return;}
  r.child=child;r.pid=child.pid??null;
  const finish=(code,signal)=>{if(r.child===child)this.finished(r,code,signal,null);};
  child.once("exit",finish);
  child.once("error",e=>{this.log(r.spec.id,"ERROR "+(safe(e?.code)??"CHILD_ERROR"));if(r.child===child&&!child.pid)this.finished(r,null,null,e?.code??"SPAWN_FAILED");});
  child.on("message",m=>{
   if(r.child!==child||r.stopAt!==null||m?.type!=="a02-heartbeat"||!safe(m.phase))return;
   r.lastBeat=this.clock();r.lastProgressAt=new Date(this.wallClock()).toISOString();r.state="RUNNING";r.phase=m.phase;r.reason=safe(m.reason);
  });
  for(const [name,stream] of [["OUT",child.stdout],["ERR",child.stderr]])if(stream){
   const lines=createInterface({input:stream,crlfDelay:Infinity});
   lines.on("line",line=>this.log(r.spec.id,name+" "+redact(line)));
  }
  this.log(r.spec.id,"START PID "+(r.pid??"UNKNOWN"));
 }
 finished(r,code,signal,error){
  const n=this.clock(),stable=n-r.started>=300000;
  r.lastExit={at:new Date(this.wallClock()).toISOString(),code:code??null,signal:signal??null,error:safe(error)};
  r.child=null;r.pid=null;r.stopAt=null;r.failures=stable?1:r.failures+1;
  r.state=this.stopping?"STOPPED":"BACKOFF";r.nextAt=n+restartDelay(r.failures);
  this.log(r.spec.id,"EXIT "+JSON.stringify(r.lastExit)+" "+r.state);
 }
 stopWorker(r,reason){
  if(!r.child||r.stopAt!==null)return;
  r.stopAt=this.clock();r.state="STOPPING";r.reason=reason;
  try{if(r.child.connected)r.child.send({type:"a02-shutdown"},()=>{});else r.child.kill("SIGTERM");}catch{}
  this.log(r.spec.id,"STOP "+reason);
 }
 tick(){
  const n=this.clock();
  for(const r of this.records){
   if(r.child){
    if(this.stopping)this.stopWorker(r,"SUPERVISOR_STOP");
    else if(r.stopAt===null&&n-r.lastBeat>r.spec.timeoutMs)this.stopWorker(r,"PROGRESS_TIMEOUT");
    if(r.stopAt!==null&&n-r.stopAt>=this.graceMs){
     try{r.child.kill("SIGKILL");}catch{}
     r.stopAt=n;r.state="STOPPING";this.log(r.spec.id,"FORCED_STOP_WAIT_FOR_EXIT");
    }
   }else if(!this.stopping&&n>=r.nextAt)this.start(r);
  }
  return this.snapshot();
 }
 stop(){this.stopping=true;for(const r of this.records)this.stopWorker(r,"SUPERVISOR_STOP");}
 snapshot(){
  const now=this.clock(),workers=this.records.map(r=>({id:r.spec.id,state:r.state,phase:r.phase,reason:r.reason,pid:r.pid,restarts:r.restarts,last_progress_at:r.lastProgressAt,progress_age_seconds:r.child?Math.max(0,Math.floor((now-r.lastBeat)/1000)):null,retry_in_seconds:r.child||this.stopping?null:Math.max(0,Math.ceil((r.nextAt-now)/1000)),last_exit:r.lastExit}));
  return {schema_version:"a02.supervisor.v1",mode:"PAPER_ONLY",trade_status:workers.some(w=>w.id==="strategy-paper")?"LOCAL_PAPER_STRATEGY_ENABLED":"BLOCKED_RESEARCH_PILOT",generated_at:new Date(this.wallClock()).toISOString(),status:this.stopping?(this.records.some(r=>r.child)?"STOPPING":"STOPPED"):workers.every(w=>w.state==="RUNNING"&&!["ERROR","RETRY_CHECK","BLOCKED","UNAVAILABLE"].includes(w.phase))?"RUNNING":"DEGRADED",workers};
 }
}
export async function acquireSupervisorLock(port=3031){
 const server=net.createServer(s=>s.destroy());
 await new Promise((resolve,reject)=>{server.once("error",reject);server.listen({host:"127.0.0.1",port,exclusive:true},resolve);});
 return ()=>new Promise(resolve=>server.close(resolve));
}
function makeLogger(dataDir){
 const dir=path.join(dataDir,"logs");mkdirSync(dir,{recursive:true});
 return (id,line)=>{
  try{const p=path.join(dir,id+".log");let size=0;try{size=statSync(p).size;}catch(e){if(e.code!=="ENOENT")throw e;}
   if(size>=1048576){rmSync(p+".1",{force:true});renameSync(p,p+".1");}
   appendFileSync(p,new Date().toISOString()+" "+redact(line)+"\n","utf8");
  }catch(e){console.error("LOG_WRITE_FAILED",safe(e?.code)??"ERROR");}
 };
}
async function localData(dataDir){
 const read=async n=>{try{return JSON.parse(await readFile(path.join(dataDir,"status",n+".json"),"utf8"));}catch{return null;}};
 const [c,e]=await Promise.all([read("collector"),read("engine")]);
 return {collector:{status:safe(c?.status)??"UNKNOWN",age_seconds:statusAge(c?.generated_at),publication_status:safe(c?.publication_status)??"UNKNOWN",last_error:safe(c?.last_error?.code)},engine:{status:safe(e?.status)??"UNKNOWN",age_seconds:statusAge(e?.generated_at),holdings_age_seconds:statusAge(e?.holdings?.generated_at),last_error:safe(e?.last_error?.code)}};
}
async function saveStatus(dataDir,s){
 const p=path.join(dataDir,"status","supervisor.json");await mkdir(path.dirname(p),{recursive:true});const tmp=p+"."+randomUUID()+".tmp";
 try{await writeFile(tmp,JSON.stringify(s,null,2)+"\n",{flag:"wx"});await rename(tmp,p);}finally{await unlink(tmp).catch(()=>{});}
}
async function main(){
 const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"../..");
 const config=JSON.parse(await readFile(path.join(root,"config/defaults.json"),"utf8"));
 if(config.mode!=="PAPER_ONLY"||!process.env.A02_GITHUB_TOKEN?.trim())throw Error("PAPER_ONLY_OR_GITHUB_AUTH_REQUIRED");
 const dataDir=path.resolve(root,config.runtime?.data_directory??".a02-data");
 if(dataDir!==path.resolve(root,".a02-data"))throw Error("DATA_DIRECTORY_MISMATCH");
 const log=makeLogger(dataDir),sup=new Supervisor({root,log,workers:selectWorkers(config)});
 const instanceId=randomUUID();
 const release=await acquireSupervisorLock();
 const stop=()=>sup.stop();process.once("SIGINT",stop);process.once("SIGTERM",stop);
 let lastPrint="",opened=false;
 async function persist(s){try{const data=await localData(dataDir);const stale=data.collector.age_seconds===null||data.collector.age_seconds>600||data.engine.holdings_age_seconds===null||data.engine.holdings_age_seconds>300||["ERROR","FAILED","UNAVAILABLE"].includes(data.collector.status)||data.collector.publication_status==="FAILED"||["ERROR","BLOCKED"].includes(data.engine.status);await saveStatus(dataDir,{...s,instance_id:instanceId,status:s.status==="RUNNING"&&stale?"DEGRADED":s.status,data});}catch(e){console.error("SUPERVISOR_STATUS_WRITE_FAILED",safe(e?.code)??"ERROR");}}
 try{
  console.log("A02 PAPER_ONLY: Supervisor aktiv. Ctrl+C zum Beenden. Dashboard http://127.0.0.1:"+(config.runtime?.dashboard_port??3030));
  while(!sup.stopping){
   try{if(await takeSupervisorStop(dataDir,instanceId)){sup.stop();break;}}
   catch(e){log("supervisor","STOP_REQUEST_READ_FAILED "+(safe(e?.code)??"ERROR"));}
   const s=sup.tick();await persist(s);
   if(!opened&&process.platform==="win32"&&s.workers.find(w=>w.id==="dashboard")?.state==="RUNNING"){
    opened=true;const browser=spawn("explorer.exe",["http://127.0.0.1:"+(config.runtime?.dashboard_port??3030)],{windowsHide:true,stdio:"ignore"});browser.once("error",()=>console.warn("DASHBOARD_BROWSER_OPEN_FAILED"));browser.unref();
   }
   const line=s.workers.map(w=>w.id+":"+w.state+(w.phase?"/"+w.phase:"")).join(" | ");
   if(line!==lastPrint){console.log(new Date().toISOString()+" "+line);lastPrint=line;}
   await delay(5000);
  }
 }finally{
  sup.stop();while(sup.records.some(r=>r.child)){await persist(sup.tick());await delay(1000);}
  await persist(sup.snapshot());await release();
  await takeSupervisorStop(dataDir,instanceId).catch(()=>{});
 }
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 main().catch(e=>{console.error("SUPERVISOR_FAILED",redact(e?.code??e?.message??"ERROR"));process.exitCode=1;});
}
