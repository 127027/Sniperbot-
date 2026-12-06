import assert from "node:assert/strict";
import {fork,spawnSync} from "node:child_process";
import {createHash} from "node:crypto";
import {once} from "node:events";
import {copyFile,cp,mkdir,mkdtemp,readFile,rm,unlink} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {test} from "node:test";
import {ROLES} from "../src/contracts/research-v3.mjs";
import {paperStatePath} from "../src/runtime/local-paper-runtime.mjs";
import {parallelStatusPath} from "../src/runtime/parallel-research-runtime.mjs";
import {readJson,writeJsonAtomic} from "../src/storage/index.mjs";

const source=fileURLToPath(new URL("../",import.meta.url));
const guard=new URL("./probe-network-guard.mjs",import.meta.url).href;
const env={...process.env,A02_GITHUB_TOKEN:"fixture-token",NODE_OPTIONS:""};
const legacyState=phase=>({schema_version:"a02.coordinator.v2",mode:"PAPER_ONLY",no_trade:true,phase});

async function fixture(t){
 const root=await mkdtemp(path.join(os.tmpdir(),"a02-v3-cutover-"));
 t.after(()=>rm(root,{recursive:true,force:true}));
 await Promise.all([
  cp(path.join(source,"src"),path.join(root,"src"),{recursive:true}),
  cp(path.join(source,"prompts"),path.join(root,"prompts"),{recursive:true}),
  mkdir(path.join(root,"scripts")),
 ]);
 for(const name of ["research-v3-pilot.mjs","research-v2-pilot.mjs"]){
  await copyFile(path.join(source,"scripts",name),path.join(root,"scripts",name));
 }
 const dataDir=path.join(root,".a02-data"),coord=name=>path.join(dataDir,"coordination",name);
 const config=(stage="PAPER_LOCAL",mode="PAPER_ONLY")=>writeJsonAtomic(path.join(root,"config","defaults.json"),{
  mode,runtime:{integration_stage:stage,research_protocol:"V3"},
 });
 const roles=await Promise.all(ROLES.map(async dot_id=>{
  const prompt=await readFile(path.join(root,"prompts",dot_id+"-poll-v3-draft.md"),"utf8");
  return {dot_id,prompt_sha256:createHash("sha256").update(prompt.replace(/\r\n/g,"\n")).digest("hex")};
 }));
 const activation={schema_version:"a02.v3-activation.v1",mode:"PAPER_ONLY",no_trade:true,legacy_drained:true,roles};
 const activate=(gate=activation)=>writeJsonAtomic(coord("v3-activation.json"),gate);
 const script=name=>path.join(root,"scripts",name);
 const call=(name,...args)=>spawnSync(process.execPath,["--import",guard,script(name),...args],{cwd:root,env,encoding:"utf8",timeout:5000});
 const v3=()=>call("research-v3-pilot.mjs");
 return {root,dataDir,coord,config,activate,activation,script,call,v3};
}

function denied(child,reason){
 assert.equal(child.status,1,child.stderr||String(child.error));
 assert.match(child.stderr,reason);
 assert.doesNotMatch(child.stderr,/OFFLINE_GLOBAL_FETCH_FORBIDDEN/);
}

test("PAPER_LOCAL V3 fails closed before dispatch on missing proofs or an undrained V2 mailbox",{timeout:25_000},async t=>{
 const f=await fixture(t);
 await f.config("PAPER_LOCAL","LIVE");
 denied(f.v3(),/V3_NOT_SELECTED/);
 await f.config();
 denied(f.v3(),/V3_ACTIVATION_MISSING/);
 const roles=f.activation.roles.map((row,i)=>i===0?{...row,prompt_sha256:"0".repeat(64)}:row);
 await f.activate({...f.activation,roles});
 denied(f.v3(),/V3_PROMPT_HASH_MISMATCH/);
 await f.activate({...f.activation,roles:[null,...f.activation.roles.slice(1)]});
 denied(f.v3(),/V3_ACTIVATION_MISSING/);
 await f.activate();
 for(const name of ["research-poll-v2-state.json","research-v2-state.json"]){
  const legacy=f.coord(name);
  await writeJsonAtomic(legacy,legacyState("WAITING"));
  denied(f.v3(),/V2_LOCAL_STATE_NOT_DRAINED/);
  await unlink(legacy);
 }
 await writeJsonAtomic(f.coord("research-poll-v2-state.json"),{phase:"COMPLETE"});
 denied(f.v3(),/V2_LOCAL_STATE_NOT_DRAINED/);
 await writeJsonAtomic(f.coord("research-poll-v2-state.json"),legacyState("COMPLETE"));
 denied(f.v3(),/V3_PAPER_REQUIRES_SUPERVISOR/);
 denied(f.call("research-v2-pilot.mjs","--run","--poll"),/V2_DISABLED_WHILE_V3_SELECTED/);
 assert.equal(await readJson(parallelStatusPath(f.dataDir),null),null);
 assert.equal(await readJson(paperStatePath(f.dataDir),null),null);
});

async function runUntilOfflineTick(f){
 const child=fork(f.script("research-v3-pilot.mjs"),[],{
  cwd:f.root,env,execArgv:["--import",guard],stdio:["ignore","ignore","pipe","ipc"],
 });
 let stderr="";
 child.stderr.setEncoding("utf8").on("data",chunk=>{stderr+=chunk;});
 child.on("message",m=>{if(m?.phase==="RETRY_CHECK"&&child.connected)child.send({type:"a02-shutdown"},()=>{});});
 const exited=once(child,"exit"),deadline=setTimeout(()=>child.kill(),5000);
 try{
  assert.deepEqual(await exited,[0,null],stderr);
  const status=await readJson(parallelStatusPath(f.dataDir));
  assert.equal(status.status,"RETRY_CHECK");
  assert.equal(status.reason,"GITHUB_NETWORK_OR_TIMEOUT");
  assert.equal(status.no_trade,true);
 }finally{clearTimeout(deadline);}
}

test("the supervised V3 runner preserves paper ledger ownership in PAPER_LOCAL and the existing shadow initialization",{timeout:20_000},async t=>{
 const f=await fixture(t);
 await f.config();
 await f.activate();
 await writeJsonAtomic(f.coord("research-poll-v2-state.json"),legacyState("EXPIRED"));
 await writeJsonAtomic(f.coord("research-v2-state.json"),legacyState("COMPLETE"));
 await runUntilOfflineTick(f);
 assert.equal(await readJson(paperStatePath(f.dataDir),null),null);
 await f.config("SHADOW_ONLY");
 await runUntilOfflineTick(f);
 assert.equal((await readJson(paperStatePath(f.dataDir))).ledger.cash_cents,50_000);
});
