import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm,readFile} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {CoordinatorProgress,inspectCoordinatorProgress,safeCoordinatorError} from "../src/runtime/coordinator-progress.mjs";
import {DashboardService} from "../src/runtime/dashboard.mjs";
import {recordHourlyPaperStatus} from "../src/runtime/paper-hourly.mjs";
import {writeJsonAtomic} from "../src/storage/index.mjs";
const t=Date.parse("2026-12-04T07:00:00.000Z");
async function temp(fn){const dir=await mkdtemp(path.join(os.tmpdir(),"a02-progress-"));try{return await fn(dir);}finally{await rm(dir,{recursive:true,force:true});}}
test("persist exact failing pre-dispatch stage, safe reason, role and age; never pass a failed check",()=>temp(async dir=>{
 let now=t,beats=[];const p=new CoordinatorProgress({dataDir:dir,clock:()=>now,beat:(...args)=>beats.push(args)});
 await p.set("CHECK_CHANNEL",{dot_id:"dot-2"});now+=2000;const failure=await p.failure(Object.assign(Error("do not expose token"),{code:"GITHUB_ACTOR_MISMATCH"}));
 assert.equal(failure.stage,"CHECK_CHANNEL");assert.equal(failure.dot_id,"dot-2");assert.equal(failure.reason,"GITHUB_ACTOR_MISMATCH");assert.equal(failure.status,"RETRY_CHECK");assert.equal(failure.stage_started_at,new Date(t).toISOString());
 const stored=JSON.parse(await readFile(path.join(dir,"status","coordinator.json"),"utf8"));assert.deepEqual(stored,failure);assert.deepEqual(beats.at(-1),["RETRY_CHECK","GITHUB_ACTOR_MISMATCH"]);
 assert.equal(inspectCoordinatorProgress(stored,now).fresh,true);assert.equal(inspectCoordinatorProgress(stored,now+121000).status,"STALE");assert.equal(inspectCoordinatorProgress(stored,now-1).status,"INVALID");assert.equal(inspectCoordinatorProgress(null,now).status,"NOT_STARTED");assert.equal(safeCoordinatorError(Error("https://x?secret=abc")),"V2_PILOT_ERROR");
}));
test("dashboard and hourly report surface coordinator error before a cycle exists",()=>temp(async dir=>{
 const p=new CoordinatorProgress({dataDir:dir,clock:()=>t});await p.set("VALIDATE_DOT1_INPUT");await p.failure(Error("LOCAL_EVIDENCE_STALE_OR_INVALID"));
 await writeJsonAtomic(path.join(dir,"status","collector.json"),{status:"PARTIAL",generated_at:new Date(t).toISOString(),publication_status:"FAILED"});
 const transport={async readFile(){return null;},async getBranchHead(){return null;}};
 const state=await new DashboardService({transport,dataDir:dir,clock:()=>new Date(t),cacheMs:0}).getState();
 assert.equal(state.research.status,"NOT_STARTED");assert.equal(state.coordinator_progress.stage,"VALIDATE_DOT1_INPUT");assert.equal(state.coordinator_progress.reason,"LOCAL_EVIDENCE_STALE_OR_INVALID");assert.equal(state.coordinator_progress.status,"RETRY_CHECK");
 const row=await recordHourlyPaperStatus(dir,t);assert.equal(row.coordinator_stage,"VALIDATE_DOT1_INPUT");assert.equal(row.reason,"LOCAL_EVIDENCE_STALE_OR_INVALID");assert.equal(row.buy_count,null);assert.equal(row.sell_count,null);
}));
