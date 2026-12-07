import test from "node:test";
import assert from "node:assert/strict";
import {access,copyFile,mkdir,mkdtemp,rm,readdir,readFile} from "node:fs/promises";
import {spawn,spawnSync} from "node:child_process";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import {setTimeout as delay} from "node:timers/promises";
import {fileURLToPath,pathToFileURL} from "node:url";
import path from "node:path";
import os from "node:os";
import {writeJsonAtomic} from "../src/storage/index.mjs";
const here=path.dirname(fileURLToPath(import.meta.url));
const root=process.env.A02_PROBE_TEST_ROOT??path.resolve(here,"..");
const historical=Boolean(process.env.A02_PROBE_TEST_ROOT);
async function run(name){
 const cwd=await mkdtemp(path.join(os.tmpdir(),"a02-cli-"));
 try{
  const script=path.join(root,"scripts",name);
  const syntax=spawnSync(process.execPath,["--check",script],{encoding:"utf8",timeout:10000});
  assert.equal(syntax.status,0,syntax.stderr);
  const preload=path.join(here,historical?"probe-historical-preload.mjs":"probe-network-guard.mjs");
  const env={...process.env,R32_PROBE_OFFLINE:"1",R32_HELIUS_API_KEY:"fixture-key",A02_GITHUB_TOKEN:"fixture-token",A02_HELIUS_PROBE_MINT:"FixtureMint",NODE_OPTIONS:""};
  const result=spawnSync(process.execPath,["--import",pathToFileURL(preload).href,script],{cwd,env,encoding:"utf8",timeout:30000});
  assert.equal(result.status,0,result.stderr||String(result.error??"CLI failed"));
  return JSON.parse(result.stdout);
 }finally{await rm(cwd,{recursive:true,force:true});}
}
test("every delivered mjs script is covered by CLI smoke tests",async()=>{
 const names=(await readdir(path.join(root,"scripts"))).filter(x=>x.endsWith(".mjs")).sort();
 assert.deepEqual(names,historical?["check-github-data-transport.mjs","probe-providers.mjs"]:["check-github-data-transport.mjs","dot1-pilot.mjs","paper-coin-review-preview.mjs","probe-providers.mjs","research-v2-pilot.mjs","research-v3-pilot.mjs","stop-runtime.mjs","strategy-paper-test.mjs"]);
});
test("provider CLI executes all three providers offline",async()=>{
 const out=await run("probe-providers.mjs");
 assert.equal(out.mode,"OFFLINE_FIXTURE_PROVIDER_PROBE");
 assert.equal(out.network_access,"DISABLED");
 assert.equal(out.providers.length,3);
 for(const id of ["dexscreener","geckoterminal"]){
  const p=out.providers.find(x=>x.provider_id===id);
  assert.equal(p.status,"AVAILABLE");assert.equal(p.snapshots_received,1);
 }
 const h=out.providers.find(x=>x.provider_id==="helius-solana");
 assert.equal(h.health.slot,42);assert.equal(h.token_info.status,"SUPPORTED");assert.equal(h.holders.status,"SUPPORTED");
});
test("GitHub transport CLI reads all seven fixture paths without real network",async()=>{
 const out=await run("check-github-data-transport.mjs");
 assert.equal(out.mode,"OFFLINE_FIXTURE_READ_ONLY");assert.equal(out.network_access,"DISABLED");
 assert.equal(out.files.length,7);assert.equal(out.files.filter(x=>x.status==="PRESENT").length,2);
});

test("Dot 1 pilot CLI syntax, help and fail-closed missing credentials without network",{skip:historical},async()=>{
 const cwd=await mkdtemp(path.join(os.tmpdir(),"a02-pilot-cli-"));
 try{
  const script=path.join(root,"scripts","dot1-pilot.mjs"),env={...process.env,A02_GITHUB_TOKEN:"",NODE_OPTIONS:""};
  const syntax=spawnSync(process.execPath,["--check",script],{cwd,env,encoding:"utf8",timeout:10000});
  assert.equal(syntax.status,0,syntax.stderr);
  const guard=pathToFileURL(path.join(here,"probe-network-guard.mjs")).href;
  const call=(...args)=>spawnSync(process.execPath,["--import",guard,script,...args],{cwd,env,encoding:"utf8",timeout:10000});
  const help=call("--help");assert.equal(help.status,0,help.stderr);assert.match(help.stdout,/PAPER_ONLY/);
  const noToken=call();assert.equal(noToken.status,2,noToken.stderr);assert.match(noToken.stderr,/A02_GITHUB_TOKEN_NOT_CONFIGURED/);
  const invalid=call("--unknown");assert.equal(invalid.status,2,invalid.stderr);assert.match(invalid.stderr,/PILOT_ARGUMENT_INVALID/);
  assert.deepEqual(await readdir(cwd),[]);
 }finally{await rm(cwd,{recursive:true,force:true});}
});

test("V2 CLI requires explicit run and credentials, help makes no network calls",{skip:historical},async()=>{
 const cwd=await mkdtemp(path.join(os.tmpdir(),"a02-v2-cli-"));try{
 const script=path.join(root,"scripts","research-v2-pilot.mjs"),env={...process.env,A02_GITHUB_TOKEN:"",NODE_OPTIONS:""};
 const guard=pathToFileURL(path.join(here,"probe-network-guard.mjs")).href;
 const call=(...args)=>spawnSync(process.execPath,["--import",guard,script,...args],{cwd,env,encoding:"utf8",timeout:10000});
 const help=call("--help");assert.equal(help.status,0,help.stderr);assert.match(help.stdout,/PAPER_ONLY/);
 const plain=call();assert.equal(plain.status,2,plain.stderr);assert.match(plain.stderr,/EXPLICIT_V2_RUN_REQUIRED/);
 const noToken=call("--run");assert.equal(noToken.status,2,noToken.stderr);assert.match(noToken.stderr,/A02_GITHUB_TOKEN_NOT_CONFIGURED/);
 assert.deepEqual(await readdir(cwd),[]);
 }finally{await rm(cwd,{recursive:true,force:true});}
});

test("Dot3 bounded CLI accepts explicit flag and rejects duplicate or unknown flags offline",{skip:historical},()=>{
 const script=path.join(root,"scripts","research-v2-pilot.mjs"),env={...process.env,A02_GITHUB_TOKEN:"",NODE_OPTIONS:""};
 const guard=pathToFileURL(path.join(here,"probe-network-guard.mjs")).href;
 const call=(...args)=>spawnSync(process.execPath,["--import",guard,script,...args],{env,encoding:"utf8",timeout:10000});
 const help=call("--help");assert.match(help.stdout,/--through-dot3/);
 for(const args of [["--run","--through-dot3"],["--run","--through-dot3","--next"]]){const r=call(...args);assert.equal(r.status,2);assert.match(r.stderr,/A02_GITHUB_TOKEN_NOT_CONFIGURED/);}
 for(const args of [["--run","--through-dot3","--through-dot3"],["--run","--dot4"]]){const r=call(...args);assert.equal(r.status,2);assert.match(r.stderr,/EXPLICIT_V2_RUN_REQUIRED/);}
});

test("poll CLI is explicit and cannot be combined with legacy bounded mode",{skip:historical},()=>{
 const script=path.join(root,"scripts","research-v2-pilot.mjs"),env={...process.env,A02_GITHUB_TOKEN:"",NODE_OPTIONS:""};
 const guard=pathToFileURL(path.join(here,"probe-network-guard.mjs")).href;
 const call=(...args)=>spawnSync(process.execPath,["--import",guard,script,...args],{env,encoding:"utf8",timeout:10000});
 assert.match(call("--help").stdout,/--poll/);
 assert.match(call("--run","--poll").stderr,/A02_GITHUB_TOKEN_NOT_CONFIGURED/);
 assert.match(call("--run","--poll","--through-dot3").stderr,/EXPLICIT_V2_RUN_REQUIRED/);
});

test("continuous polling requires explicit poll mode, cannot reset active cycle",{skip:historical},()=>{
 const script=path.join(root,"scripts","research-v2-pilot.mjs"),env={...process.env,A02_GITHUB_TOKEN:"",NODE_OPTIONS:""};
 const guard=pathToFileURL(path.join(here,"probe-network-guard.mjs")).href;
 const call=(...args)=>spawnSync(process.execPath,["--import",guard,script,...args],{env,encoding:"utf8",timeout:10000});
 assert.match(call("--run","--poll","--continuous").stderr,/A02_GITHUB_TOKEN_NOT_CONFIGURED/);
 assert.match(call("--run","--continuous").stderr,/EXPLICIT_V2_RUN_REQUIRED/);
 assert.match(call("--run","--poll","--continuous","--next").stderr,/EXPLICIT_V2_RUN_REQUIRED/);
});

test("V3 CLI syntax and default-disabled startup fail closed without network",{skip:historical},()=>{
 const script=path.join(root,"scripts","research-v3-pilot.mjs"),env={...process.env,A02_GITHUB_TOKEN:"",NODE_OPTIONS:""};
 const syntax=spawnSync(process.execPath,["--check",script],{env,encoding:"utf8",timeout:10000});assert.equal(syntax.status,0,syntax.stderr);
 const guard=pathToFileURL(path.join(here,"probe-network-guard.mjs")).href;
 const result=spawnSync(process.execPath,["--import",guard,script],{env,encoding:"utf8",timeout:10000});
 assert.equal(result.status,1,result.stderr);assert.match(result.stderr,/V3_NOT_SELECTED/);
});

test("stop CLI requests and confirms the same local supervisor instance",{skip:historical,timeout:15_000},async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),"a02-stop-cli-"));
 let child;
 try{
  for(const name of ["scripts/stop-runtime.mjs","src/runtime/stop-request.mjs","src/storage/index.mjs","src/core/index.mjs"]){
   const copy=path.join(dir,name);
   await mkdir(path.dirname(copy),{recursive:true});
   await copyFile(path.join(root,name),copy);
  }
  const dirStatus=path.join(dir,".a02-data","status");
  const instance=randomUUID(),statusFile=path.join(dirStatus,"supervisor.json");
  const status={schema_version:"a02.supervisor.v1",mode:"PAPER_ONLY",status:"RUNNING",instance_id:instance,generated_at:new Date().toISOString()};
  const cli=path.join(dir,"scripts","stop-runtime.mjs");
  const guard=pathToFileURL(path.join(here,"probe-network-guard.mjs")).href;
  const args=["--import",guard,cli],options={cwd:dir,env:{...process.env,NODE_OPTIONS:""}};
  const empty=spawnSync(process.execPath,args,{...options,encoding:"utf8",timeout:5000});
  assert.equal(empty.status,1);
  assert.match(empty.stderr,/Kein laufender A02-Bot/);
  await writeJsonAtomic(statusFile,status);
  child=spawn(process.execPath,args,{...options,stdio:"ignore"});
  const ended=once(child,"exit");
  const request=path.join(dirStatus,"stop-"+instance),deadline=Date.now()+5000;
  while(Date.now()<deadline){
   if(await access(request).then(()=>true,()=>false))break;
   await delay(25);
  }
  await access(request);
  await writeJsonAtomic(statusFile,{...status,status:"STOPPED"});
  assert.deepEqual(await ended,[0,null]);
 }finally{
  if(child&&child.exitCode===null&&child.signalCode===null){
   const ended=once(child,"exit");
   child.kill();
   await ended;
  }
  await rm(dir,{recursive:true,force:true});
 }
});

test("bounded paper test CLI refuses source overlap and writes only its isolated test ledger",{skip:historical},async()=>{
 const cwd=await mkdtemp(path.join(os.tmpdir(),"a02-strategy-cli-"));
 const run=`smoke-${randomUUID()}`;
 const output=path.join(root,".a02-paper-test",run);
 try{
  const script=path.join(root,"scripts","strategy-paper-test.mjs");
  const guard=pathToFileURL(path.join(here,"probe-network-guard.mjs")).href;
  const env={...process.env,A02_GITHUB_TOKEN:"",NODE_OPTIONS:""};
  const call=(...args)=>spawnSync(process.execPath,["--import",guard,script,...args],{env,encoding:"utf8",timeout:10000});
  const overlap=call("--source-data",root,"--run",run);
  assert.equal(overlap.status,1);
  assert.match(overlap.stderr,/PAPER_TEST_SOURCE_OUTPUT_OVERLAP/);
  const result=call("--source-data",cwd,"--run",run);
  assert.equal(result.status,0,result.stderr);
  const visible=JSON.parse(result.stdout);
  assert.equal(visible.mode,"PAPER_ONLY");
  assert.equal(visible.input_status,"WAITING");
  assert.equal(visible.buys,0);
  assert.equal(visible.sells,0);
  assert.equal(visible.cash_cents,50000);
  const state=JSON.parse(await readFile(path.join(output,"portfolio","eur-paper-runtime.json"),"utf8"));
  assert.deepEqual(state.ledger.events,[]);
  assert.deepEqual(await readdir(cwd),[]);
 }finally{
  await rm(output,{recursive:true,force:true});
  await rm(cwd,{recursive:true,force:true});
 }
});
