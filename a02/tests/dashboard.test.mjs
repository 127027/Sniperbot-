import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {DashboardService,readPaperStrategyStatus} from "../src/runtime/dashboard.mjs";
import {writeJsonAtomic} from "../src/storage/index.mjs";

async function temp(){return mkdtemp(path.join(os.tmpdir(),"a02-dashboard-"));}
const holdings={schema_version:"1.0.0",generated_at:"2026-11-30T10:00:00.000Z",mode:"PAPER_ONLY",positions:[]};
const catalog={schema_version:"1.0.0",generated_at:"2026-11-30T10:00:00.000Z",mode:"PAPER_ONLY",candidates:[]};
test("dashboard only displays fresh production paper strategy checks",async()=>{
 const dir=await temp();try{
  const now=Date.parse("2026-12-06T15:00:00Z"),file=path.join(dir,"status","strategy-paper.json");
  assert.equal((await readPaperStrategyStatus(dir,now)).status,"WAITING");
  const visible={schema:"a02.local-strategy-status.v1",mode:"PAPER_ONLY",no_trade:true,integration_stage:"PAPER_LOCAL",
   status:"CHECKED",generated_at:new Date(now-1).toISOString(),buys:0,sells:0,top10:[],receipts:[{status:"BLOCKED"}]};
  await writeJsonAtomic(file,visible);
  assert.deepEqual(await readPaperStrategyStatus(dir,now),visible);
  assert.equal((await readPaperStrategyStatus(dir,now+120000)).status,"STALE");
  await writeJsonAtomic(file,{...visible,integration_stage:"SHADOW_ONLY"});
  assert.equal((await readPaperStrategyStatus(dir,now)).status,"UNAVAILABLE");
 }finally{await rm(dir,{recursive:true,force:true});}
});
test("dashboard reports missing Dot feeds explicitly and never treats them as success",async()=>{
 const dir=await temp();try{
  const files={"catalog/candidates.json":catalog,"portfolio/holdings.json":holdings};
  const transport={
   async readFile(p){return files[p]?{path:p,content:JSON.stringify(files[p]),blobSha:"blob"}:null;},
   async getBranchHead(){return"branch-head-test";}
  };
  const service=new DashboardService({transport,dataDir:dir,codeRoot:process.cwd(),config:{runtime:{holdings_max_age_seconds:300,dashboard_port:3030}},clock:()=>new Date("2026-11-30T10:00:30.000Z"),cacheMs:0});
  const state=await service.getState();
  assert.equal(state.mode,"PAPER_ONLY");
  assert.equal(state.candidates.status,"PRESENT");
  assert.equal(state.portfolio.status,"FRESH");
  assert.equal(state.portfolio.open_positions,0);
  assert.equal(state.feeds.length,4);
  assert.ok(state.feeds.every(f=>f.status==="MISSING"));
  assert.equal(state.scorecard.status,"MISSING");
  assert.equal(state.system.data_branch_head,"branch-head-test");
 }finally{await rm(dir,{recursive:true,force:true});}
});
test("dashboard marks stale holdings and verifies Dot 4 holdings input hash",async()=>{
 const dir=await temp();try{
  const stale={...holdings,generated_at:"2026-11-30T09:50:00.000Z"};
  const dot4={schema_version:"1.0.0",run_id:"dot-4-12345678",cycle_id:"2026-11-30T09:50:00.000Z",dot_id:"dot-4",run_status:"SUCCESS",feed_content_status:"EMPTY",generated_at:"2026-11-30T09:59:00.000Z",observed_at:"2026-11-30T09:59:00.000Z",expires_at:"2026-11-30T11:29:00.000Z",input_hashes:[{path:"portfolio/holdings.json",sha256:"f".repeat(64)}],sources:[],risks:[],results:{empty:true},self_report:{}};
  const files={"catalog/candidates.json":catalog,"portfolio/holdings.json":stale,"signals/dot-4.json":dot4};
  const transport={async readFile(p){return files[p]?{path:p,content:JSON.stringify(files[p]),blobSha:"blob"}:null;},async getBranchHead(){return"head";}};
  const service=new DashboardService({transport,dataDir:dir,codeRoot:process.cwd(),config:{runtime:{holdings_max_age_seconds:300}},clock:()=>new Date("2026-11-30T10:00:00.000Z"),cacheMs:0});
  const state=await service.getState();
  assert.equal(state.portfolio.status,"STALE");
  assert.equal(state.feeds.find(f=>f.dot_id==="dot-4").status,"HOLDINGS_INPUT_MISMATCH");
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("dashboard exposes local pilot receipt separately from absent canonical feeds",async()=>{
 const dir=await temp();try{
  const files={"catalog/candidates.json":catalog,"portfolio/holdings.json":holdings};
  const transport={async readFile(p){return files[p]?{content:JSON.stringify(files[p])}:null;},async getBranchHead(){return"head";}};
  await writeJsonAtomic(path.join(dir,"coordination","dot1-pilot.json"),{schema_version:"a02.dot1-coordinator.v1",mode:"PAPER_ONLY",no_trade:true,phase:"ACCEPTED_PARTIAL",job:{run_id:"pilot-test",cycle_id:"2026-11-30T09:59:00.000Z",expires_at:"2026-11-30T10:14:00.000Z"},report:{processed_count:2,externally_verified_count:0},research_leads:[{asset_id:"fixture"}]});
  const state=await new DashboardService({transport,dataDir:dir,clock:()=>new Date("2026-11-30T10:00:00.000Z"),cacheMs:0}).getState();
  assert.equal(state.pilot.status,"ACCEPTED_PARTIAL");assert.equal(state.pilot.lead_count,1);assert.equal(state.pilot.actionable,false);assert.equal(state.feeds[0].status,"MISSING");
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("dashboard distinguishes accepted V2 partial result from an unconnected expired role",async()=>{
 const dir=await temp();try{
 const transport={async readFile(p){const v=p==="catalog/candidates.json"?catalog:p==="portfolio/holdings.json"?holdings:null;return v?{content:JSON.stringify(v)}:null;},async getBranchHead(){return"head";}};
 const s={schema_version:"a02.coordinator.v2",mode:"PAPER_ONLY",no_trade:true,trade_status:"BLOCKED_RESEARCH_PILOT",cycle_id:"cycle",phase:"ROLE_NOT_CONNECTED",job:{dot_id:"dot-3",run_id:"r3",cycle_id:"cycle",expires_at:"2026-11-30T09:59:00.000Z",candidates:[]},completed:["dot-1","dot-2"].map((dot_id,i)=>({result_ref:{dot_id,run_id:"r"+i},run_status:"PARTIAL",report:{processed_count:3,input_count:3,discovery_count:i*2,research_attempts:6,research_supported_assets:0}})),deferred_discoveries:[]};
 await writeJsonAtomic(path.join(dir,"coordination","research-v2-state.json"),s);
 const service=new DashboardService({transport,dataDir:dir,clock:()=>new Date("2026-11-30T10:00:00.000Z"),cacheMs:0});
 const state=await service.getState();assert.equal(state.research.roles[0].status,"ACCEPTED");assert.equal(state.research.roles[1].run_status,"PARTIAL");assert.equal(state.research.roles[1].report.discovery_count,2);assert.equal(state.research.roles[2].status,"EXPIRED");assert.equal(state.research.actionable,false);assert.equal(state.feeds[0].status,"MISSING");
 s.completed.reverse();await writeJsonAtomic(path.join(dir,"coordination","research-v2-state.json"),s);assert.equal((await service.getState()).research.status,"INVALID");
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("local V2 advances while the GitHub catalog is still pending",{timeout:5000},async()=>{
 const dir=await temp();
 let readCatalog=false,releaseCatalog,fullState;
 const stalledCatalog=new Promise(resolve=>{releaseCatalog=resolve;});
 const transport={async readFile(p){
  if(p==="catalog/candidates.json"){readCatalog=true;await stalledCatalog;return {content:JSON.stringify(catalog)};}
  return null;
 },async getBranchHead(){return"head";}};
 const at="2026-11-30T10:00:30.000Z";
 const service=new DashboardService({transport,dataDir:dir,clock:()=>new Date(at),cacheMs:0});
 const researchPath=path.join(dir,"coordination","research-poll-v2-state.json");
 const initial={schema_version:"a02.coordinator.v2",mode:"PAPER_ONLY",no_trade:true,trade_status:"BLOCKED_RESEARCH_PILOT",cycle_id:"realtime-cycle",phase:"WAITING",updated_at:"2026-11-30T10:00:00.000Z",job:{dot_id:"dot-1",run_id:"r1",cycle_id:"realtime-cycle",dispatch_mode:"POLL",expires_at:"2026-11-30T11:30:00.000Z"},completed:[]};
 try{
  await writeJsonAtomic(researchPath,initial);
  assert.equal((await service.getLocalResearchState()).research.current_role,"dot-1");
  assert.equal(readCatalog,false);
  fullState=service.getState();
  assert.equal(readCatalog,true);
  const updatedAt="2026-11-30T10:00:15.000Z";
  await writeJsonAtomic(researchPath,{...initial,updated_at:updatedAt,job:{...initial.job,dot_id:"dot-2",run_id:"r2"},completed:[{result_ref:{dot_id:"dot-1",run_id:"r1"},run_status:"PARTIAL"}]});
  await writeJsonAtomic(path.join(dir,"status","coordinator.json"),{schema_version:"a02.coordinator-progress.v1",mode:"PAPER_ONLY",status:"WAITING",stage:"WAITING",dot_id:"dot-2",stage_started_at:updatedAt,generated_at:at});
  const local=await service.getLocalResearchState();
  assert.equal(local.research.current_role,"dot-2");
  assert.equal(local.research.roles[0].status,"ACCEPTED");
  assert.equal(local.research.roles[1].status,"WAITING");
  assert.equal(local.research.updated_at,updatedAt);
  assert.equal(local.coordinator_progress.generated_at,at);
  releaseCatalog();
  const state=await fullState;
  assert.deepEqual(state.research,local.research);
  assert.deepEqual(state.coordinator_progress,local.coordinator_progress);
 }finally{releaseCatalog();await fullState;await rm(dir,{recursive:true,force:true});}
});
