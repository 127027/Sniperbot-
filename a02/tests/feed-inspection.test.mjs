import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {inspectFeed,inspectScorecard,validateScorecard} from "../src/contracts/feed-inspection.mjs";
const nowMs=Date.parse("2026-11-30T10:20:00Z"),cycle="2026-11-30T10:15:00Z";
const base={schema_version:"1.0.0",run_id:"dot-1-fixture",cycle_id:cycle,dot_id:"dot-1",run_status:"SUCCESS",feed_content_status:"POPULATED",generated_at:"2026-11-30T10:19:00Z",observed_at:"2026-11-30T10:18:00Z",expires_at:"2026-11-30T11:49:00Z",input_hashes:[],sources:[],risks:[],results:{fixture:true},self_report:{}};
const file=f=>({content:JSON.stringify(f),blobSha:"a".repeat(40)});
const inspect=(over={},extra={})=>inspectFeed({dotId:"dot-1",path:"signals/dot-1.json",file:file({...base,...over}),nowMs,...extra});
test("feed identity is bound to canonical file owner",()=>{assert.equal(inspect({dot_id:"dot-2"}).status,"DOT_ID_MISMATCH");});
test("freshness is not run success or actionable trading",()=>{
 for(const [patch,status] of [[{run_status:"FAILED"},"RUN_FAILED"],[{run_status:"PARTIAL"},"RUN_PARTIAL"],[{feed_content_status:"INVALID"},"CONTENT_INVALID"],[{feed_content_status:"EMPTY",results:{empty:true}},"EMPTY"],[{},"FRESH"]]){
  const r=inspect(patch);assert.equal(r.status,status);assert.equal(r.freshness_status,"FRESH");assert.equal(r.actionable,false);assert.equal(r.publication_status,"UNKNOWN");
 }
});
test("future, reversed times and duplicate hashes are rejected",()=>{
 assert.equal(inspect({generated_at:"2026-11-30T10:20:01Z",expires_at:"2026-11-30T11:00:00Z"}).status,"FUTURE_TIMESTAMP");
 assert.equal(inspect({observed_at:"2026-11-30T10:19:30Z"}).status,"INVALID_TIME_ORDER");
 const h={path:"catalog/candidates.json",sha256:"a".repeat(64)};
 assert.equal(inspect({input_hashes:[h,h]}).status,"DUPLICATE_INPUT_PATH");
});
test("Dot4 current hash alone is not sufficient if the holdings snapshot is stale",()=>{
 const h="b".repeat(64),patch={dot_id:"dot-4",input_hashes:[{path:"portfolio/holdings.json",sha256:h}]};
 assert.equal(inspect(patch,{dotId:"dot-4",holdingsHash:h,holdingsGeneratedAt:"2026-11-30T10:10:00Z"}).status,"HOLDINGS_STALE");
 assert.equal(inspect(patch,{dotId:"dot-4",holdingsHash:h,holdingsGeneratedAt:"2026-11-30T10:16:00Z"}).status,"FRESH");
});
test("scorecard requires structure and proof fields for self-reported VERIFIED",()=>{
 assert.equal(validateScorecard({}).valid,false);
 const card={schema_version:"1.0.0",run_id:"dot-5-fixture",cycle_id:cycle,generated_at:"2026-11-30T10:20:00Z",status:"SUCCESS",feed_checks:[{dot_id:"dot-1",run_status:"SUCCESS",feed_content_status:"POPULATED",publication_status:"VERIFIED"}],coverage:{},self_report:{}};
 assert.equal(validateScorecard(card).valid,false);
});
test("scorecard matching current content is not independent publication proof",()=>{
 const feeds=["dot-1","dot-2","dot-3","dot-4"].map(dot_id=>inspect({dot_id,run_id:dot_id+"-fixture"},{dotId:dot_id,holdingsHash:"x"}));
 const checks=feeds.map(f=>({dot_id:f.dot_id,run_id:f.run_id,cycle_id:f.cycle_id,run_status:f.run_status,feed_content_status:f.feed_content_status,publication_status:"VERIFIED",commit_sha:"c".repeat(40),blob_sha:f.blob_sha,readback_sha256:f.content_sha256}));
 const card={schema_version:"1.0.0",run_id:"dot-5-fixture",cycle_id:cycle,generated_at:"2026-11-30T10:20:00Z",status:"SUCCESS",feed_checks:checks,coverage:{},self_report:{}};
 const result=inspectScorecard({file:file(card),feeds,nowMs});
 assert.equal(result.verification_status,"CONTENT_MATCH_ONLY");assert.equal(result.actionable,false);
 checks[0].readback_sha256="d".repeat(64);
 assert.equal(inspectScorecard({file:file(card),feeds,nowMs}).verification_status,"MISMATCH");
});
