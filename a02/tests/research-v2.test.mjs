import test from "node:test";
import assert from "node:assert/strict";
import {ROLES,jobPathV2,eventCommandV2,parseEventV2,blobShaV2,validateResearchJobV2,validateResearchResultV2,buildNextResearchJobV2} from "../src/contracts/research-v2.mjs";
const now=Date.parse("2026-12-01T20:00:00.000Z"),t=s=>new Date(now+s*1000).toISOString(),hash="a".repeat(40),cycle="11111111-1111-4111-8111-111111111111",run=n=>"22222222-2222-4222-8222-"+String(n).padStart(12,"0"),chain="solana:mainnet-beta";
const point=(provider,s)=>({chain_id:chain,contract_address:"MintA",source_id:provider,pool_address:"PoolA",observed_at:t(s),received_at:t(s+1),price_usd:1,liquidity_usd:20000,buys_5m:20,sells_5m:5});
const candidate={asset_id:chain+":MintA",chain_id:chain,contract_address:"MintA",identity_status:"TECHNICALLY_VERIFIED",origin:"LAPTOP",pool_address:"PoolA",source_series:["dexscreener","geckoterminal"].map(provider_id=>({provider_id,source_kind:"LAPTOP_PROVIDER",points:[point(provider_id,-180),point(provider_id,-90),point(provider_id,-10)]})),missing_fields:["EXTERNAL_IDENTITY_UNCONFIRMED"]};
const job=()=>({schema_version:"a02.research.job.v2",mode:"PAPER_ONLY",purpose:"RESEARCH_PILOT",no_trade:true,dot_id:"dot-1",run_id:run(1),cycle_id:cycle,created_at:t(0),expires_at:t(900),catalog:{commit:hash,blob:hash,total_candidates:1539},predecessors:[],candidates:[structuredClone(candidate)],open_asset_ids:[]});
const file=(q,kind)=>{const content=JSON.stringify(q)+"\n";return {path:jobPathV2(q.dot_id,q.run_id,kind),commit:hash,blob:blobShaV2(content),content};};
const evidence=(status="UNAVAILABLE",s=20)=>({source_kind:"WORK_RESEARCH",url:status==="SUPPORTED"?"https://example.test/evidence":null,retrieved_at:t(s),observed_at:null,status,finding:"fixture source"});
function result(q,{assessment="EARLY_MOMENTUM",discoveries=[],s=30}={}){
 const requestFile=file(q,"request"),eventReceipt={input_commit:requestFile.commit,input_blob:requestFile.blob,source_comment_id:123};
 const r={schema_version:"a02.research.result.v2",mode:q.mode,purpose:q.purpose,no_trade:true,dot_id:q.dot_id,run_id:q.run_id,cycle_id:q.cycle_id,...eventReceipt,generated_at:t(s),run_status:"PARTIAL",results:q.candidates.map(c=>({asset_id:c.asset_id,assessment,status:"PARTIAL",thesis:"synthetic market evidence",missing_fields:["EXTERNAL_SOURCE_MISSING"],research:[evidence("UNAVAILABLE",s-1)],risk:q.dot_id==="dot-4"?{holder_coverage:"UNKNOWN",sellability:"UNKNOWN",contract_rights:"UNKNOWN",executable_quote:"UNKNOWN"}:null})),discoveries,self_report:{input_count:q.candidates.length,processed_count:q.candidates.length,local_evidence_count:q.candidates.filter(c=>c.source_series.length).length,research_attempts:q.candidates.length+discoveries.reduce((n,d)=>n+d.research.length,0),research_supported_assets:0,discovery_count:discoveries.length,coverage_scope:"BATCH_ONLY",global_market_coverage:"UNKNOWN",limitations:["offline fixture"]}};
 return {q,r,requestFile,resultFile:file(r,"result"),eventReceipt};
}
const next=(f,n,s)=>buildNextResearchJobV2({...f,nextRunId:run(n),createdAt:t(s),expiresAt:t(s+900)});
test("strict v2 event paths cannot match v1 or inject arbitrary paths",()=>{
 const b=eventCommandV2("dot-2",run(2),hash,hash);
 assert.equal(parseEventV2(b).dot_id,"dot-2");assert.equal(parseEventV2(b.replace("A02_RUN_V2","A02_RUN")),null);assert.equal(parseEventV2(b+" "),null);
 assert.throws(()=>jobPathV2("../dot-2",run(2)));assert.throws(()=>jobPathV2("dot-2","../foo"));
});
test("real catalog identity retained, multiple same-pool provider series and no hindsight",()=>{
 const q=job();assert.deepEqual(validateResearchJobV2(q),{valid:true,errors:[]});
 q.candidates[0].source_series[1].points[0].pool_address="OtherPool";assert.ok(!validateResearchJobV2(q).valid);
 const bad=job();bad.candidates[0].source_series[0].points[2].received_at=t(1);assert.ok(!validateResearchJobV2(bad).valid);
 const old=job();old.candidates[0].identity_status="VERIFIED";assert.ok(!validateResearchJobV2(old).valid);
});
test("local lead survives unavailable research without becoming complete or trade",()=>{
 const f=result(job());assert.deepEqual(validateResearchResultV2(f.q,f.r,f.eventReceipt,now+40000),{valid:true,errors:[]});
 f.r.results[0].status="COMPLETE";assert.ok(!validateResearchResultV2(f.q,f.r,f.eventReceipt,now+40000).valid);
 f.r.results[0].status="PARTIAL";f.r.results[0].market_advisory="BUY";assert.ok(!validateResearchResultV2(f.q,f.r,f.eventReceipt,now+40000).valid);
});
test("immutable verified-byte handoff retains cycle and source data",()=>{
 const f=result(job()),b=next(f,2,40);
 assert.equal(b.job.dot_id,"dot-2");assert.equal(b.job.cycle_id,cycle);assert.equal(b.job.predecessors[0].blob,f.resultFile.blob);assert.deepEqual(b.job.candidates,f.q.candidates);assert.equal(b.trade_status,"BLOCKED_RESEARCH_PILOT");
 assert.throws(()=>next({...f,resultFile:{...f.resultFile,content:f.resultFile.content+" "}},2,40),/BYTES/);
 assert.throws(()=>next(f,2,901),/RESULT_TIME_INVALID/);
 assert.throws(()=>next({...f,eventReceipt:{...f.eventReceipt,source_comment_id:999}},2,40),/INPUT_RECEIPT_INVALID/);
});
test("Dot2 can add genuinely separate discovered assets for local enrichment; no invented quote",()=>{
 const f=result(job()),q=next(f,2,40).job;
 const d={asset_id:chain+":MintB",chain_id:chain,contract_address:"MintB",pool_address:"PoolB",thesis:"fixture discovery",research:[evidence("SUPPORTED",50)]};
 const out=result(q,{assessment:"DISCOVERY_LEAD",discoveries:[d],s:60});
 const b=next(out,3,70);assert.equal(b.job.candidates.length,2);const added=b.job.candidates[1];assert.equal(added.origin,"DOT2_DISCOVERY");assert.deepEqual(added.source_series,[]);assert.ok(added.missing_fields.includes("LOCAL_MARKET_EVIDENCE_REQUIRED"));assert.equal(added.identity_status,"UNCONFIRMED");assert.equal(b.job.predecessors.length,2);
});
test("wrong role, false risk pass, forged predecessor and incomplete coverage rejected",()=>{
 const f=result(job());f.r.discoveries.push({});assert.ok(!validateResearchResultV2(f.q,f.r,f.eventReceipt,now+40000).valid);
 const a=result(job()),q2=next(a,2,40).job,q3=next(result(q2,{assessment:"NO_NEW_EVIDENCE",s:60}),3,70).job,q4=next(result(q3,{assessment:"NO_KNOWN_CATALYST",s:90}),4,100).job;
 const r4=result(q4,{assessment:"EVIDENCE_INCOMPLETE",s:120});
 assert.equal(validateResearchResultV2(q4,r4.r,r4.eventReceipt,now+121000).valid,true);
 r4.r.results[0].risk.holder_coverage="PASS";assert.ok(!validateResearchResultV2(q4,r4.r,r4.eventReceipt,now+121000).valid);
 q4.predecessors[1].dot_id="dot-1";assert.ok(!validateResearchJobV2(q4).valid);
});

import {buildInitialResearchJobV2} from "../src/runtime/research-input-v2.mjs";
const pinned=data=>{const content=JSON.stringify(data);return{content,commit:hash,blob:blobShaV2(content)};};
function initialFixture(){
 const c=structuredClone(candidate),catalogFile=pinned({mode:"PAPER_ONLY",schema_version:"1.0.0",candidates:[{asset_id:c.asset_id,chain_id:chain,contract_address:"MintA",identity_status:"TECHNICALLY_VERIFIED",market_history:c.source_series.flatMap(s=>s.points.slice(0,2))}]}),holdingsFile=pinned({mode:"PAPER_ONLY",schema_version:"1.0.0",generated_at:t(-30),positions:[]});
 const e={schema_version:"a02.targeted-market-evidence.v1",mode:"PAPER_ONLY",no_trade:true,dispatch_status:"NOT_DISPATCHED",status:"SUCCESS",generated_at:t(-5),candidates:[{asset_id:c.asset_id,chain_id:chain,contract_address:"MintA",pool_address:"PoolA",attempts:c.source_series.map(s=>({provider_id:s.provider_id,status:"OBSERVED",request_url:"https://example.test/quote",observation:{...s.points.at(-1),source_url:"https://example.test/quote"}}))}]};
 return {catalogFile,holdingsFile,evidence:e,nowMs:now,runId:run(1),cycleId:cycle};
}
test("initial builder retains both real provider series and canonical identity",()=>{
 const f=initialFixture(),b=buildInitialResearchJobV2(f);
 assert.equal(b.job.candidates[0].identity_status,"TECHNICALLY_VERIFIED");assert.equal(b.job.candidates[0].source_series.length,2);
 assert.ok(b.job.candidates[0].source_series.every(s=>s.points.length===3&&s.points.every(p=>p.source_id===s.provider_id&&p.pool_address==="PoolA")));
 assert.ok(b.job.candidates[0].missing_fields.includes("SOURCE_INDEPENDENCE_UNVERIFIED"));
});
test("initial builder separates missing provider evidence and rejects stale or thin pools",()=>{
 const f=initialFixture();f.evidence.candidates[0].attempts[1].status="UNAVAILABLE";
 const b=buildInitialResearchJobV2(f);assert.equal(b.job.candidates[0].source_series.length,1);assert.ok(b.job.candidates[0].missing_fields.includes("SECOND_LOCAL_PROVIDER_MISSING"));
 assert.throws(()=>buildInitialResearchJobV2({...f,nowMs:now+121000}),/LOCAL_EVIDENCE_STALE/);
 f.evidence.candidates[0].attempts[0].observation.liquidity_usd=9;
 assert.throws(()=>buildInitialResearchJobV2(f),/NO_FRESH_MATCHED/);
});
test("malformed missing-fields does not crash validator",()=>{
 const q=job();q.candidates[0].source_series=[];q.candidates[0].missing_fields=null;assert.equal(validateResearchJobV2(q).valid,false);
 const f=result(job());f.r.results[0].status="COMPLETE";f.r.results[0].missing_fields=null;f.r.results[0].research=[evidence("SUPPORTED")];assert.equal(validateResearchResultV2(f.q,f.r,f.eventReceipt,now+40000).valid,false);
});
