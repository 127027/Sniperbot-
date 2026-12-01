import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {blobShaV2,validateResearchJobV2,validateResearchResultV2,buildNextResearchJobV2} from "../src/contracts/research-v2.mjs";
const f=JSON.parse(await readFile(new URL("./fixtures/poll-diagnostic-20261201.json",import.meta.url),"utf8"));
test("actual five-role manual ChatGPT GitHub diagnostic passes the V2 contract and deterministic handoffs",()=>{
 assert.equal(f.not_live_execution,true);assert.equal(f.records.length,5);
 const ids=new Set();let cycle;
 for(let i=0;i<f.records.length;i++){
  const {request,result,eventReceipt}=f.records[i],q=JSON.parse(request.content),r=JSON.parse(result.content);
  assert.equal(blobShaV2(request.content),request.blob);assert.equal(blobShaV2(result.content),result.blob);
  assert.equal(q.dispatch_mode,"POLL");assert.equal(q.dot_id,"dot-"+(i+1));cycle??=q.cycle_id;assert.equal(q.cycle_id,cycle);assert.ok(!ids.has(q.run_id));ids.add(q.run_id);
  const qv=validateResearchJobV2(q),rv=validateResearchResultV2(q,r,eventReceipt,Date.parse(r.generated_at));assert.equal(qv.valid,true,JSON.stringify(qv.errors));assert.equal(rv.valid,true,JSON.stringify(rv.errors));assert.equal(r.run_status,"PARTIAL");assert.equal(r.no_trade,true);
  if(i<4){const next=JSON.parse(f.records[i+1].request.content);const out=buildNextResearchJobV2({requestFile:request,resultFile:result,eventReceipt,nextRunId:next.run_id,createdAt:next.created_at,expiresAt:next.expires_at});assert.deepEqual(out.job,next);assert.equal(out.trade_status,"BLOCKED_RESEARCH_PILOT");}
 }
 const risk=JSON.parse(f.records[3].result.content);assert.ok(risk.results.every(x=>x.assessment==="EVIDENCE_INCOMPLETE"&&Object.values(x.risk).includes("UNKNOWN")));
 const audit=JSON.parse(f.records[4].result.content);assert.ok(audit.results.every(x=>x.assessment==="INSUFFICIENT_EVIDENCE"));assert.equal(audit.discoveries.length,0);
});
