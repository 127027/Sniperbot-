import test from "node:test";
import assert from "node:assert/strict";
import {parsePaperSignal,buildExplicitPaperSignals,currentExplicitSignals} from "../src/core/paper-signals-v2.mjs";
import {buildPaperDecisionReport,paperDecisionStatus} from "../src/core/paper-decision-report.mjs";
const now=Date.parse("2026-12-03T19:00:00.000Z"),t=s=>new Date(now+s*1000).toISOString();
const chain="solana:mainnet-beta",id=chain+":MintA",id2=chain+":MintB",cycle="fixture-cycle",run="fixture-dot5";
const source={status:"SUPPORTED",url:"https://example.test/fixture",retrieved_at:t(-2),observed_at:null,finding:"fixture only"};
function fixture(){
 const c={asset_id:id,chain_id:chain,contract_address:"MintA",pool_address:"PoolA",identity_status:"EXTERNALLY_VERIFIED",source_series:[]};
 const job={dot_id:"dot-5",mode:"PAPER_ONLY",no_trade:true,cycle_id:cycle,run_id:run,created_at:t(-60),expires_at:t(5340),candidates:[c],open_asset_ids:[]};
 const result={dot_id:"dot-5",mode:"PAPER_ONLY",no_trade:true,cycle_id:cycle,run_id:run,run_status:"PARTIAL",generated_at:t(-1),results:[{asset_id:id,assessment:"AUDIT_MATCH",status:"PARTIAL",thesis:"PAPER_SIGNAL=BUY\nTOP10_RANK=1\nfixture research",research:[source]}]};
 const assessments=["EARLY_MOMENTUM","IDENTITY_CORROBORATED","CATALYST_LEAD","EVIDENCE_INCOMPLETE"];
 const predecessors=assessments.map((assessment,i)=>{const dot="dot-"+(i+1),x={asset_id:id,assessment,status:"PARTIAL",research:[source]};if(i===3)x.risk={holder_coverage:"UNKNOWN",sellability:"UNKNOWN",contract_rights:"UNKNOWN",executable_quote:"UNKNOWN"};return {job:{dot_id:dot,cycle_id:cycle,run_id:dot},result:{dot_id:dot,cycle_id:cycle,run_id:dot,run_status:"PARTIAL",results:[x]}}});
 return {job,result,predecessors,nowMs:now};
}
test("explicit research marker is exact and rank alone is not a BUY",()=>{
 assert.deepEqual(parsePaperSignal("TOP10_RANK=1"),{action:null,error:null});
 assert.deepEqual(parsePaperSignal("PAPER_SIGNAL=BUY\nreason"),{action:"BUY",error:null});
 assert.deepEqual(parsePaperSignal("PAPER_SIGNAL=SELL\r\nreason"),{action:"SELL",error:null});
 for(const s of ["PAPER_SIGNAL=HOLD","source says PAPER_SIGNAL=BUY","PAPER_SIGNAL=BUY\nPAPER_SIGNAL=SELL","paper_signal=BUY","PAPER_SIGNAL=BUY ","PAPER_SIGNAL=BUY\nPAPER_SIGNAL=BUY"])assert.equal(parsePaperSignal(s).error,"SIGNAL_MARKER_INVALID");
});
test("Dot 5 explicit BUY produces only a conditional signal, never an executable recommendation",()=>{
 const f=fixture(),x=buildExplicitPaperSignals(f);assert.equal(x.status,"CONDITIONAL_SIGNALS");assert.equal(x.signals.length,1);const s=x.signals[0];assert.equal(s.action,"BUY");assert.equal(s.rank,1);assert.equal(s.authority,"DOT_5");assert.equal(s.execution_status,"BLOCKED_RESEARCH_PILOT");assert.ok(s.reasons.includes("RISK_UNVERIFIED:sellability"));assert.equal(s.expires_at,t(899));
 const report=buildPaperDecisionReport(f);assert.equal(report.status,"INSUFFICIENT_DATA");assert.deepEqual(report.buy_recommendations,[]);assert.equal(report.research_signals.signals[0].action,"BUY");
});
test("no signal when only ranked; no implicit HOLD or SELL",()=>{const f=fixture();f.result.results[0].thesis="TOP10_RANK=1\nfixture";assert.equal(buildExplicitPaperSignals(f).status,"NO_EXPLICIT_SIGNAL");assert.deepEqual(buildExplicitPaperSignals(f).signals,[]);});
test("BUY with adverse risk, conflict, failed or missing predecessor and no independent source fails closed",()=>{
 for(const change of [f=>f.predecessors[3].result.results[0].risk.sellability="ADVERSE",f=>f.predecessors[1].result.results[0].assessment="CONFLICT",f=>f.predecessors[2].result.results[0].status="FAILED",f=>f.predecessors[0].result.results=[],f=>f.result.results[0].research=[],f=>f.result.results[0].assessment="AUDIT_MISMATCH",f=>f.job.candidates[0].pool_address=null,f=>f.job.open_asset_ids=[id]]){const f=fixture();change(f);assert.equal(buildExplicitPaperSignals(f).signals.length,0);}
});
test("SELL must be explicit, must refer to an open reviewed position, and is not an exit fill",()=>{
 const f=fixture();f.result.results[0].thesis="PAPER_SIGNAL=SELL\nfixture exit rationale";assert.equal(buildExplicitPaperSignals(f).signals.length,0);f.job.open_asset_ids=[id,id2];f.predecessors[3].result.results[0].risk.sellability="ADVERSE";f.predecessors[3].result.results[0].assessment="RISK_REJECTED";const x=buildExplicitPaperSignals(f);assert.equal(x.signals[0].action,"SELL");assert.equal(x.signals[0].execution_status,"BLOCKED_RESEARCH_PILOT");assert.deepEqual(x.unreviewed_open_asset_ids,[id2]);assert.equal(x.signals[0].rank,null);
 f.result.results[0].thesis+="\nTOP10_RANK=1";assert.equal(buildExplicitPaperSignals(f).signals.length,0);
});
test("signal expires after 15 min or earlier job deadline, never becomes fresh on a dashboard refresh",()=>{
 const f=fixture(),report=buildPaperDecisionReport(f);assert.equal(paperDecisionStatus({phase:"COMPLETE",cycle_id:cycle,paper_decision:report},now).research_signals.signals.length,1);const expired=paperDecisionStatus({phase:"COMPLETE",cycle_id:cycle,paper_decision:report},now+900000).research_signals;assert.equal(expired.status,"SIGNALS_EXPIRED");assert.deepEqual(expired.signals,[]);assert.equal(buildExplicitPaperSignals({...f,nowMs:now+900000}).signals.length,0);
 f.job.expires_at=t(30);assert.equal(buildExplicitPaperSignals(f).signals[0].expires_at,t(30));
});
test("duplicate ranks invalidate both signals; duplicate final asset or mismatched cycle invalidates input",()=>{
 const f=fixture();f.job.candidates.push({...f.job.candidates[0],asset_id:id2,contract_address:"MintB"});f.result.results.push({...f.result.results[0],asset_id:id2});for(const p of f.predecessors)p.result.results.push({...p.result.results[0],asset_id:id2});assert.equal(buildExplicitPaperSignals(f).signals.length,0);assert.equal(buildExplicitPaperSignals(f).issues.filter(x=>x.reason==="DUPLICATE_BUY_RANK").length,2);
 f.result.results[1].asset_id=id;assert.equal(buildExplicitPaperSignals(f).status,"INPUT_UNVERIFIED");f.result.results[1].asset_id=id2;f.predecessors[2].result.cycle_id="wrong";assert.equal(buildExplicitPaperSignals(f).status,"INPUT_UNVERIFIED");
});
test("future signal, nonpaper input, and expired stored signal never authorize execution",()=>{
 const f=fixture();f.result.generated_at=t(1);assert.equal(buildExplicitPaperSignals(f).status,"INPUT_UNVERIFIED");f.result.generated_at=t(-1);f.result.no_trade=false;assert.equal(buildExplicitPaperSignals(f).status,"INPUT_UNVERIFIED");
 assert.equal(currentExplicitSignals({signals:[{mode:"PAPER_ONLY",authority:"DOT_5",action:"BUY",generated_at:t(-1),expires_at:t(10),execution_status:"EXECUTABLE"}]},now).signals.length,0);
});
