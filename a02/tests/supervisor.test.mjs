import test from "node:test";
import assert from "node:assert/strict";
import {EventEmitter} from "node:events";
import {spawn} from "node:child_process";
import net from "node:net";
import {mkdir,mkdtemp,writeFile,rm} from "node:fs/promises";
import {setTimeout as delay} from "node:timers/promises";
import os from "node:os";
import path from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {Supervisor,WORKERS,selectWorkers,restartDelay,redact,statusAge,acquireSupervisorLock} from "../src/runtime/supervisor.mjs";
import {requestSupervisorStop,takeSupervisorStop} from "../src/runtime/stop-request.mjs";

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),".."),epoch=Date.parse("2026-12-02T22:00:00.000Z");
class FakeChild extends EventEmitter{
 constructor(pid){super();this.pid=pid;this.connected=true;this.messages=[];this.kills=[];}
 send(m,cb){this.messages.push(m);cb?.();}
 kill(sig){this.kills.push(sig);return true;}
 beat(phase="RUNNING",reason=null){this.emit("message",{type:"a02-heartbeat",phase,reason});}
 exit(code=1,signal=null){this.emit("exit",code,signal);}
}
function fixture(workers=WORKERS){
 let now=0;const calls=[];
 const supervisor=new Supervisor({root,workers,clock:()=>now,wallClock:()=>epoch+now,graceMs:1000,spawnImpl:(exe,args,opts)=>{const child=new FakeChild(100+calls.length);calls.push({exe,args,opts,child});return child;}});
 return {supervisor,calls,advance:n=>{now+=n;return supervisor.tick();}};
}
test("one start launches exactly six processes including continuous POLL coordinator",()=>{
 const f=fixture();let s=f.supervisor.tick();assert.equal(f.calls.length,6);assert.deepEqual(WORKERS.map(w=>w.id),["collector","engine","coordinator","dashboard","strategy-preview","pool-events"]);assert.deepEqual(f.calls[2].args.slice(1),["--run","--poll","--continuous"]);
 assert.ok(f.calls.every(c=>c.opts.windowsHide&&c.opts.stdio.includes("ipc")&&c.opts.cwd===root));assert.equal(s.status,"DEGRADED");f.advance(5000);assert.equal(f.calls.length,6);
 f.calls.forEach(c=>c.child.beat());s=f.supervisor.snapshot();assert.equal(s.status,"RUNNING");assert.equal(s.trade_status,"BLOCKED_RESEARCH_PILOT");
});
test("PAPER_LOCAL replaces the read-only preview with one strategy worker and retains the V2 coordinator",()=>{
 const config={mode:"PAPER_ONLY",runtime:{integration_stage:"PAPER_LOCAL",research_protocol:"V2"}};
 const workers=selectWorkers(config),f=fixture(workers);
 const status=f.supervisor.tick();
 assert.deepEqual(workers.map(w=>w.id),["collector","engine","coordinator","dashboard","strategy-paper","pool-events"]);
 assert.equal(f.calls[4].args[0],path.join(root,"src/runtime/strategy-paper-process.mjs"));
 assert.deepEqual(f.calls[2].args.slice(1),["--run","--poll","--continuous"]);
 assert.equal(status.trade_status,"LOCAL_PAPER_STRATEGY_ENABLED");
 assert.throws(()=>selectWorkers({...config,mode:"LIVE"}),/INTEGRATION_STAGE_CONFIG_INVALID/);
});

test("PAPER_ONLY V3 runs alongside exactly one local strategy worker and can recover independently",()=>{
 const config={mode:"PAPER_ONLY",runtime:{integration_stage:"PAPER_LOCAL",research_protocol:"V3"}};
 const workers=selectWorkers(config),f=fixture(workers);
 const first=f.supervisor.tick();
 assert.equal(first.trade_status,"LOCAL_PAPER_STRATEGY_ENABLED");
 assert.deepEqual(workers.map(w=>w.id),["collector","engine","coordinator","dashboard","strategy-paper","pool-events"]);
 assert.deepEqual(f.calls[2].args,[path.join(root,"scripts/research-v3-pilot.mjs")]);
 assert.deepEqual(f.calls[4].args,[path.join(root,"src/runtime/strategy-paper-process.mjs")]);
 f.calls.forEach(c=>c.child.beat());
 f.calls[2].child.exit(7);
 f.calls[4].child.beat("MONITORING");
 const retrying=f.supervisor.snapshot();
 assert.equal(retrying.workers[2].state,"BACKOFF");
 assert.equal(retrying.workers[4].phase,"MONITORING");
 assert.equal(f.calls[4].child.messages.length,0);
 f.advance(5000);
 assert.equal(f.calls.length,7);
 assert.deepEqual(f.calls[6].args,[path.join(root,"scripts/research-v3-pilot.mjs")]);
 assert.equal(f.supervisor.snapshot().workers[4].pid,f.calls[4].child.pid);
});

test("V3 retains shadow preview and rejects a configuration outside PAPER_ONLY",()=>{
 const config={mode:"PAPER_ONLY",runtime:{integration_stage:"SHADOW_ONLY",research_protocol:"V3"}};
 const workers=selectWorkers(config);
 assert.equal(workers.find(w=>w.id==="coordinator").script,"scripts/research-v3-pilot.mjs");
 assert.equal(workers.filter(w=>w.id==="strategy-preview").length,1);
 assert.equal(workers.filter(w=>w.id==="strategy-paper").length,0);
 assert.throws(()=>selectWorkers({...config,mode:"LIVE"}),/RESEARCH_PROTOCOL_CONFIG_INVALID/);
 assert.throws(()=>selectWorkers({...config,runtime:{...config.runtime,research_protocol:"OTHER"}}),/RESEARCH_PROTOCOL_CONFIG_INVALID/);
 assert.throws(()=>selectWorkers({...config,runtime:{research_protocol:"V3"}}),/RESEARCH_PROTOCOL_CONFIG_INVALID/);
});
test("crashed child restarts only after backoff, leaves other workers untouched",()=>{
 const f=fixture();f.supervisor.tick();f.calls.forEach(c=>c.child.beat());f.calls[2].child.exit(7);assert.equal(f.supervisor.snapshot().workers[2].state,"BACKOFF");
 f.advance(4999);assert.equal(f.calls.length,6);f.advance(1);assert.equal(f.calls.length,7);assert.deepEqual(f.calls[6].args.slice(1),["--run","--poll","--continuous"]);f.calls[6].child.beat("WAITING");assert.equal(f.supervisor.snapshot().workers[2].restarts,1);
});
test("hang requests graceful shutdown, force kill after grace, never restarts until confirmed exit",()=>{
 const f=fixture([{id:"coordinator",script:"pilot.mjs",args:[],timeoutMs:100}]);f.supervisor.tick();const child=f.calls[0].child;child.beat("WAITING");f.advance(101);assert.equal(child.messages[0].type,"a02-shutdown");assert.equal(f.supervisor.snapshot().workers[0].state,"STOPPING");
 f.advance(999);assert.equal(child.kills.length,0);f.advance(1);assert.deepEqual(child.kills,["SIGKILL"]);f.advance(5000);assert.equal(f.calls.length,1);child.exit(null,"SIGKILL");f.advance(5000);assert.equal(f.calls.length,2);
});
test("manual stop never launches another worker",()=>{
 const f=fixture();f.supervisor.tick();f.supervisor.stop();assert.ok(f.calls.every(c=>c.child.messages.length===1));f.calls.forEach(c=>c.child.exit(0));f.advance(1000000);assert.equal(f.calls.length,6);assert.equal(f.supervisor.snapshot().status,"STOPPED");
});
test("local stop requests are fresh, idempotent and bound to the running instance",async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),"a02-stop-"));
 const active="6abccd7f-01ad-4ca9-8e72-62c870775bd1";
 const previous="ab51c3e3-a018-4959-b65d-b6d33f95208f";
 const status={schema_version:"a02.supervisor.v1",mode:"PAPER_ONLY",status:"RUNNING",instance_id:active,generated_at:new Date(epoch).toISOString()};
 try{
  await mkdir(path.join(dir,"status"));
  await assert.rejects(requestSupervisorStop(dir,{...status,instance_id:"../outside"},epoch),/INVALID_SUPERVISOR_INSTANCE/);
  await assert.rejects(requestSupervisorStop(dir,status,epoch+30_001),/NO_CURRENT_SUPERVISOR/);
  await requestSupervisorStop(dir,{...status,instance_id:previous},epoch);
  assert.equal(await takeSupervisorStop(dir,active),false);
  await Promise.all([requestSupervisorStop(dir,status,epoch),requestSupervisorStop(dir,status,epoch)]);
  assert.equal(await takeSupervisorStop(dir,active),true);
  assert.equal(await takeSupervisorStop(dir,active),false);
 }finally{await rm(dir,{recursive:true,force:true});}
});
test("heartbeat error is degraded, never a successful market or BUY result",()=>{
 const f=fixture();f.supervisor.tick();f.calls.forEach(c=>c.child.beat());f.calls[2].child.beat("RETRY_CHECK","GITHUB_ERROR");const s=f.supervisor.snapshot();assert.equal(s.status,"DEGRADED");assert.equal(s.workers[2].reason,"GITHUB_ERROR");assert.equal(s.trade_status,"BLOCKED_RESEARCH_PILOT");
});
test("backoff bounded, future status age unknown, secrets redacted",()=>{
 assert.equal(restartDelay(1),5000);assert.equal(restartDelay(2),10000);assert.equal(restartDelay(999),300000);assert.equal(statusAge(new Date(epoch-2000).toISOString(),epoch),2);assert.equal(statusAge(new Date(epoch+1).toISOString(),epoch),null);assert.equal(statusAge("invalid",epoch),null);
 const red=redact("Bearer abcd https://example.test?api-key=xyz token123 helius123",{A02_GITHUB_TOKEN:"token123",R32_HELIUS_API_KEY:"helius123"});for(const v of ["abcd","xyz","token123","helius123"])assert.ok(!red.includes(v));
});
test("loopback lock prevents a second supervisor and releases on stop",async()=>{
 const s=net.createServer();await new Promise(r=>s.listen(0,"127.0.0.1",r));const port=s.address().port;await new Promise(r=>s.close(r));
 const release=await acquireSupervisorLock(port);try{await assert.rejects(acquireSupervisorLock(port),{code:"EADDRINUSE"});}finally{await release();}
 const release2=await acquireSupervisorLock(port);await release2();
});
async function waitFor(fn,timeout=5000){const until=Date.now()+timeout;while(Date.now()<until){if(fn())return;await delay(20);}throw Error("FIXTURE_TIMEOUT");}
test("real Node child crash and restart, IPC heartbeat and controlled shutdown",{timeout:20000},async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),"a02-supervisor-"));
 const life=pathToFileURL(path.join(root,"src/runtime/worker-lifecycle.mjs")).href;
 let now=0,launches=0;const children=[];
 const sup=new Supervisor({root:dir,workers:[{id:"fixture",script:"worker.mjs",args:[],timeoutMs:100000}],clock:()=>now,wallClock:()=>epoch+now,spawnImpl:(exe,args,opts)=>{const c=spawn(exe,args,{...opts,env:{...opts.env,A02_TEST_CRASH:launches++===0?"1":"0"}});children.push(c);return c;}});
 try{
  await writeFile(path.join(dir,"worker.mjs"),"import {workerLifecycle} from "+JSON.stringify(life)+";\nlet stop=false;const beat=workerLifecycle(()=>{stop=true});beat('READY');if(process.env.A02_TEST_CRASH==='1'){setTimeout(()=>process.exit(7),100);}else{while(!stop){await new Promise(r=>setTimeout(r,20));}}\n");
  sup.tick();await waitFor(()=>sup.records[0].child===null);assert.equal(sup.records[0].lastExit.code,7);
  now+=5000;sup.tick();await waitFor(()=>sup.records[0].phase==="READY");assert.equal(launches,2);sup.stop();await waitFor(()=>sup.records[0].child===null);assert.equal(sup.records[0].lastExit.code,0);assert.equal(sup.snapshot().status,"STOPPED");
 }finally{for(const c of children)if(c.exitCode===null&&c.signalCode===null)c.kill("SIGKILL");await rm(dir,{recursive:true,force:true});}
});
