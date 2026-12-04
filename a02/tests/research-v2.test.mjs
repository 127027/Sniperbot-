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
 const r={schema_version:"a02.research.result.v2",mode:q.mode,purpose:q.purpose,no_trade:true,dot_id:q.dot_id,run_id:q.run_id,cycle_id:q.cycle_id,...eventReceipt,generated_at:t(s),run_status:"PARTIAL",results:q.candidates.map(c=>({asset_id:c.asset_id,assessment,status:"PARTIAL",thesis:"synthetic market evidence",missing_fields:["EXTERNAL_SOURCE_MISSING"],research:[{...evidence("UNAVAILABLE",s-1),source_kind:q.dispatch_mode==="POLL"?"CHATGPT_RESEARCH":"WORK_RESEARCH"}],risk:q.dot_id==="dot-4"?{holder_coverage:"UNKNOWN",sellability:"UNKNOWN",contract_rights:"UNKNOWN",executable_quote:"UNKNOWN"}:null})),discoveries,self_report:{input_count:q.candidates.length,processed_count:q.candidates.length,local_evidence_count:q.candidates.filter(c=>c.source_series.length).length,research_attempts:q.candidates.length+discoveries.reduce((n,d)=>n+d.research.length,0),research_supported_assets:0,discovery_count:discoveries.length,coverage_scope:"BATCH_ONLY",global_market_coverage:"UNKNOWN",limitations:["offline fixture"]}};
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

import {ResearchCoordinatorV2} from "../src/runtime/research-coordinator-v2.mjs";
import {ResearchGitHubTransportV2} from "../src/adapters/research-github-v2.mjs";
import {mkdtemp,rm} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {readJson} from "../src/storage/index.mjs";
async function cycleFixture(fn){
 const dir=await mkdtemp(path.join(os.tmpdir(),"a02-v2-"));
 try{await fn(dir);}finally{await rm(dir,{recursive:true,force:true});}
}
function fakeV2(role){
 return {role,posts:0,files:new Map(),comment:null,output:null,async assertReady(){},async assertAncestor(){},async verifyCatalogReference(ref){return ref;},
 async publishRequest(runId,content){const q=JSON.parse(content),f={path:jobPathV2(role,runId),commit:hash,blob:blobShaV2(content),content};this.files.set(f.path,f);this.q=q;return f;},
 async verifyRequest(runId,commit,blob,content){const f=this.files.get(jobPathV2(role,runId));assert.equal(f.commit,commit);assert.equal(f.blob,blob);assert.equal(f.content,content);return f;},
 async readReference(ref,kind){const f=this.files.get(ref.path);assert.equal(ref.blob,f.blob);assert.equal(ref.commit,f.commit);return f;},
 async findComment(){return this.comment;},async postComment(body){this.posts++;this.comment={id:123,body};return this.comment;},
 async verifyComment(id,body){assert.equal(id,this.comment.id);assert.equal(body,this.comment.body);return this.comment;},
 async result(){return this.output;},
 finish(s,assessment,seconds,discoveries=[]){
  const f=result(s.job,{assessment,s:seconds,discoveries});
  f.r.input_blob=s.request_ref.blob;f.r.input_commit=s.request_ref.commit;
  this.output=file(f.r,"result");this.files.set(this.output.path,this.output);return this.output;
 }};
}
test("durable V2 coordinator completes five ordered research roles, no orders",()=>cycleFixture(async dir=>{
 let ms=now,n=1;const channels=Object.fromEntries(ROLES.map(r=>[r,fakeV2(r)]));
 const c=new ResearchCoordinatorV2({dataDir:dir,channels,clock:()=>ms,uuid:()=>run(++n)});
 let s=await c.tick({initialJob:job()});
 const states=["EARLY_MOMENTUM","DISCOVERY_LEAD","CATALYST_LEAD","EVIDENCE_INCOMPLETE","AUDIT_MATCH"];
 for(let i=0;i<5;i++){
  const tr=channels[ROLES[i]];assert.equal(s.phase,"WAITING");assert.equal(s.job.dot_id,ROLES[i]);assert.equal(s.job.cycle_id,cycle);
  const sec=i*60+20;ms=now+sec*1000;tr.finish(s,states[i],sec);
  s=await c.tick();
  if(i<4){assert.equal(s.phase,"PREPARED");assert.equal(s.completed.length,i+1);ms+=1000;s=await c.tick();}
 }
 assert.equal(s.phase,"COMPLETE");assert.equal(s.completed.length,4);assert.equal(s.final_receipt.result_ref.dot_id,"dot-5");
 assert.equal(s.trade_status,"BLOCKED_RESEARCH_PILOT");assert.ok(Object.values(channels).every(t=>t.posts===1));
 assert.equal((await c.tick()).phase,"COMPLETE");
}));
test("partial Dot1 result persists and stops at unconfigured Dot2; resume without repost",()=>cycleFixture(async dir=>{
 let ms=now;const tr=fakeV2("dot-1"),channels={"dot-1":tr},opts={dataDir:dir,channels,clock:()=>ms,uuid:()=>run(2)};
 const c=new ResearchCoordinatorV2(opts);let s=await c.tick({initialJob:job()});ms+=20000;tr.finish(s,"EARLY_MOMENTUM",20);
 s=await c.tick();assert.equal(s.phase,"ROLE_NOT_CONNECTED");assert.equal(s.job.dot_id,"dot-2");assert.equal(s.completed.length,1);
 assert.equal((await new ResearchCoordinatorV2(opts).tick()).phase,"ROLE_NOT_CONNECTED");assert.equal(tr.posts,1);
 channels["dot-2"]=fakeV2("dot-2");s=await new ResearchCoordinatorV2(opts).tick();assert.equal(s.phase,"WAITING");assert.equal(channels["dot-2"].posts,1);assert.equal(tr.posts,1);
}));
test("lost POST response recovered from durable intent, never blindly repeated",()=>cycleFixture(async dir=>{
 let ms=now;const tr=fakeV2("dot-1");tr.postComment=async function(body){this.posts++;this.comment={id:123,body};throw Error("lost");};
 const opts={dataDir:dir,channels:{"dot-1":tr},clock:()=>ms};
 const c=new ResearchCoordinatorV2(opts);await assert.rejects(c.tick({initialJob:job()}));
 assert.equal((await readJson(c.statePath)).phase,"POST_INTENT");
 const resumed=new ResearchCoordinatorV2(opts);assert.equal((await resumed.tick()).phase,"WAITING");assert.equal(tr.posts,1);
}));
test("uncertain POST absent on server expires without duplicate",()=>cycleFixture(async dir=>{
 let ms=now;const tr=fakeV2("dot-1");tr.postComment=async function(){this.posts++;throw Error("unknown");};
 const c=new ResearchCoordinatorV2({dataDir:dir,channels:{"dot-1":tr},clock:()=>ms});
 await assert.rejects(c.tick({initialJob:job()}));assert.equal((await c.tick()).reason,"POST_OUTCOME_UNCERTAIN_NO_REPOST");ms+=901000;assert.equal((await c.tick()).phase,"EXPIRED");assert.equal(tr.posts,1);
}));
test("corrupt predecessor blocks next dispatch",()=>cycleFixture(async dir=>{
 let ms=now;const a=fakeV2("dot-1"),b=fakeV2("dot-2"),c=new ResearchCoordinatorV2({dataDir:dir,channels:{"dot-1":a,"dot-2":b},clock:()=>ms,uuid:()=>run(2)});
 const s=await c.tick({initialJob:job()});ms+=20000;a.finish(s,"EARLY_MOMENTUM",20);
 const next=await c.tick();assert.equal(next.phase,"PREPARED");
 const r=a.files.get(next.completed[0].result_ref.path);r.content+=" ";
 await assert.rejects(c.tick(),/PREDECESSOR_BINDING_INVALID/);assert.equal(b.posts,0);
}));
test("V2 transport checks ancestry and restricts event to configured role",async()=>{
 const root="https://api.github.com/repos/127027/Sniperbot-",desc="b".repeat(40),calls=[];
 const response=data=>({ok:true,status:200,json:async()=>data});
 const transport=new ResearchGitHubTransportV2({token:"fixture",role:"dot-2",prNumber:123,fetchImpl:async(url)=>{calls.push(url);if(url.includes("/compare/"))return response({status:"ahead",merge_base_commit:{sha:hash}});if(url.includes("/comments?"))return response([]);throw Error("unexpected");}});
 await transport.assertAncestor(hash,desc);assert.ok(calls[0].includes(hash+"..."+desc));
 const command=eventCommandV2("dot-2",run(2),hash,hash);assert.equal(await transport.findComment(command),null);assert.ok(calls[1].includes("/issues/123/comments?"));
 await assert.rejects(transport.findComment(eventCommandV2("dot-1",run(1),hash,hash)),/EVENT_COMMAND_INVALID/);
 const divergent=new ResearchGitHubTransportV2({token:"fixture",role:"dot-2",prNumber:123,fetchImpl:async()=>response({status:"diverged",merge_base_commit:{sha:hash}})});
 await assert.rejects(divergent.assertAncestor(hash,desc),/COMMIT_NOT_DATA_ANCESTOR/);
 assert.throws(()=>new ResearchGitHubTransportV2({token:"fixture",role:"dot-2"}),/V2_CHANNEL_REQUIRED/);
});

import {ResearchEnricherV2} from "../src/runtime/research-enrichment-v2.mjs";
test("enrichment prioritizes newly discovered assets, preserves identity and TTL, does not invent evidence",async()=>{
 const q2=next(result(job()),2,40).job;
 const d={asset_id:chain+":MintB",chain_id:chain,contract_address:"MintB",pool_address:null,thesis:"fixture discovery",research:[evidence("SUPPORTED",50)]};
 const q3=next(result(q2,{assessment:"DISCOVERY_LEAD",discoveries:[d],s:60}),3,70).job;
 const fake={maxTargets:1,async resolveAndRefresh(targets){assert.equal(targets[0].asset_id,d.asset_id);const p={...point("dexscreener",71),contract_address:"MintB",pool_address:"PoolB",source_url:"https://example.test/quote"};return {mode:"PAPER_ONLY",no_trade:true,candidates:[{...targets[0],pool_address:"PoolB",attempts:[{status:"OBSERVED",provider_id:"dexscreener",request_url:p.source_url,observation:p}]}]};}};
 const e=await new ResearchEnricherV2({refresher:fake,clock:()=>now+73000}).enrich(q3);
 assert.equal(e.job.created_at,t(73));assert.equal(e.job.expires_at,q3.expires_at);assert.equal(e.job.candidates[1].identity_status,"UNCONFIRMED");assert.equal(e.job.candidates[1].pool_address,"PoolB");assert.equal(e.job.candidates[1].source_series.length,1);assert.ok(!e.job.candidates[1].missing_fields.includes("LOCAL_MARKET_EVIDENCE_REQUIRED"));assert.ok(e.job.candidates[1].missing_fields.includes("POOL_PROVIDER_RESOLVED_NOT_ONCHAIN"));
 assert.deepEqual(e.report.updated,[d.asset_id]);
});

test("next cycle archives expired disconnected state and cannot reset an active run",()=>cycleFixture(async dir=>{
 let ms=now;const tr=fakeV2("dot-1"),c=new ResearchCoordinatorV2({dataDir:dir,channels:{"dot-1":tr},clock:()=>ms,uuid:()=>run(2)});
 const first=await c.tick({initialJob:job()}),secondJob={...job(),run_id:run(3),cycle_id:"33333333-3333-4333-8333-333333333333"};
 await assert.rejects(c.tick({initialJob:secondJob,nextCycle:true}),/PREVIOUS_CYCLE_NOT_TERMINAL/);
 ms+=20000;tr.finish(first,"EARLY_MOMENTUM",20);
 const s=await c.tick();assert.equal(s.phase,"ROLE_NOT_CONNECTED");
 ms=Date.parse(s.job.expires_at)+1;secondJob.created_at=new Date(ms).toISOString();secondJob.expires_at=new Date(ms+900000).toISOString();
 tr.comment=null;tr.output=null;
 const n=await c.tick({initialJob:secondJob,nextCycle:true});assert.equal(n.phase,"WAITING");assert.equal(n.cycle_id,secondJob.cycle_id);
 const old=await readJson(path.join(dir,"coordination","v2-archive",cycle+".json"));assert.equal(old.cycle_id,cycle);assert.equal(old.completed.length,1);assert.equal(tr.posts,2);
}));

import {LocalRiskEvidenceV2,summarizeHolderEvidence} from "../src/runtime/local-risk-v2.mjs";
const completeH={status:"SUPPORTED",coverage_contract:"HELIUS_EMPTY_PAGE_RECONCILED_V1",coverage_status:"COMPLETE",coverage_complete:true,pagination_end_observed:true,supply_reconciled:true,risk_input_status:"AVAILABLE",data_fields:{concentration:"SUPPORTED"},missing_owner_count:0,missing_amount_count:0,missing_address_count:0,duplicate_account_count:0,conflicting_account_count:0,coverage_reasons:[],accounted_supply_raw:"1000000",max_owner_share_observed_pct:25,top_10_owner_share_observed_pct:70,checked_at:t(100)};
const dot4Job=()=>{const q2=next(result(job()),2,40).job,q3=next(result(q2,{assessment:"NO_NEW_EVIDENCE",s:60}),3,70).job;return next(result(q3,{assessment:"NO_KNOWN_CATALYST",s:90}),4,100).job;};
test("local risk never exports concentration on incomplete, inconsistent or stale holder coverage",()=>{
 assert.equal(summarizeHolderEvidence(completeH,now+101000).coverage,"COMPLETE");
 for(const bad of [{...completeH,pagination_end_observed:false},{...completeH,supply_reconciled:false},{...completeH,duplicate_account_count:1},{...completeH,top_10_owner_share_observed_pct:10},{...completeH,checked_at:t(-500)}]){
  const h=summarizeHolderEvidence(bad,now+101000);assert.notEqual(h.coverage,"COMPLETE");assert.equal(h.max_owner_pct,null);assert.equal(h.top10_owner_pct,null);
 }
});
test("local risk binds exact requested asset; authority omission stays unknown; unsupported chain has no proof",async()=>{
 const q=dot4Job();q.candidates.push({asset_id:"eip155:8453:0x"+"1".repeat(40),chain_id:"eip155:8453",contract_address:"0x"+"1".repeat(40),identity_status:"UNCONFIRMED",origin:"DOT2_DISCOVERY",pool_address:null,source_series:[],missing_fields:["LOCAL_MARKET_EVIDENCE_REQUIRED"]});
 const calls=[],adapter={async getTokenInfo(m){calls.push(m);return {status:"SUPPORTED",checked_at:t(100),mint_authority:"Authority"};},async getHolders(m){calls.push(m);return completeH;}};
 const local_risk=await new LocalRiskEvidenceV2({solanaAdapter:adapter,clock:()=>now+101000}).collect(q);
 assert.deepEqual(calls,["MintA","MintA"]);const sol=local_risk.items.find(x=>x.provider==="helius-solana"),evm=local_risk.items.find(x=>!x.provider);
 assert.equal(sol.holder.coverage,"COMPLETE");assert.equal(sol.freeze_authority,"UNKNOWN");assert.equal(sol.mint_authority,"PRESENT_REPORTED");assert.equal(evm.holder.coverage,"UNAVAILABLE");assert.equal(evm.sellability,"UNKNOWN");
 q.created_at=t(101);q.local_risk=local_risk;assert.equal(validateResearchJobV2(q).valid,true);
 sol.holder.coverage="PARTIAL";assert.equal(validateResearchJobV2(q).valid,false);
});
test("risk result cannot relabel unknown data as complete or adverse as nonrejection",()=>{
 const f=result(dot4Job(),{assessment:"EVIDENCE_INCOMPLETE",s:120});
 assert.equal(validateResearchResultV2(f.q,f.r,f.eventReceipt,now+121000).valid,true);
 f.r.results[0].assessment="REVIEW_REQUIRED";assert.equal(validateResearchResultV2(f.q,f.r,f.eventReceipt,now+121000).valid,false);
 f.r.results[0].risk.contract_rights="ADVERSE";assert.equal(validateResearchResultV2(f.q,f.r,f.eventReceipt,now+121000).valid,false);
 f.r.results[0].assessment="RISK_REJECTED";assert.equal(validateResearchResultV2(f.q,f.r,f.eventReceipt,now+121000).valid,true);
});

 test("three-role pilot verifies Dot3 readback and stops before Dot4 dispatch",()=>cycleFixture(async dir=>{
 let ms=now,n=1;const channels=Object.fromEntries(ROLES.slice(0,3).map(r=>[r,fakeV2(r)]));
 const c=new ResearchCoordinatorV2({dataDir:dir,channels,clock:()=>ms,uuid:()=>run(++n)});
 let s=await c.tick({initialJob:job()});
 const states=["EARLY_MOMENTUM","DISCOVERY_LEAD","CATALYST_LEAD"];
 for(let i=0;i<3;i++){
  assert.equal(s.phase,"WAITING");assert.equal(s.job.dot_id,ROLES[i]);
  const sec=i*60+20;ms=now+sec*1000;channels[ROLES[i]].finish(s,states[i],sec);s=await c.tick();
  if(i<2){assert.equal(s.phase,"PREPARED");ms+=1000;s=await c.tick();}
 }
 assert.equal(s.phase,"ROLE_NOT_CONNECTED");assert.equal(s.job.dot_id,"dot-4");assert.deepEqual(s.completed.map(x=>x.result_ref.dot_id),ROLES.slice(0,3));
 assert.equal(s.trade_status,"BLOCKED_RESEARCH_PILOT");assert.equal(s.request_ref,undefined);assert.equal(s.comment_id,undefined);
 assert.equal((await c.tick()).phase,"ROLE_NOT_CONNECTED");assert.ok(Object.values(channels).every(t=>t.posts===1));
}));

test("poll mode isolates its commands, evidence tags, TTL and persisted state",()=>cycleFixture(async dir=>{
 let ms=now,n=1;const channels=Object.fromEntries(ROLES.map(r=>[r,fakeV2(r)]));
 const c=new ResearchCoordinatorV2({dataDir:dir,channels,clock:()=>ms,uuid:()=>run(++n),dispatchMode:"POLL"});
 const legacy=new ResearchCoordinatorV2({dataDir:dir,channels});assert.notEqual(c.statePath,legacy.statePath);
 const q=buildInitialResearchJobV2({...initialFixture(),dispatchMode:"POLL"}).job;
 assert.equal(q.dispatch_mode,"POLL");assert.equal(Date.parse(q.expires_at)-Date.parse(q.created_at),5400000);
 const old={...q};delete old.dispatch_mode;assert.equal(validateResearchJobV2(old).valid,false);
 const sample=result(q);assert.equal(validateResearchResultV2(q,sample.r,sample.eventReceipt,now+40000).valid,true);
 sample.r.results[0].research[0].source_kind="WORK_RESEARCH";assert.equal(validateResearchResultV2(q,sample.r,sample.eventReceipt,now+40000).valid,false);
 let s=await c.tick({initialJob:q});
 const states=["EARLY_MOMENTUM","DISCOVERY_LEAD","CATALYST_LEAD","EVIDENCE_INCOMPLETE","AUDIT_MATCH"];
 for(let i=0;i<5;i++){
  const tr=channels[ROLES[i]];assert.equal(s.phase,"WAITING");assert.equal(parseEventV2(tr.comment.body).dispatch_mode,"POLL");assert.equal(s.job.dot_id,ROLES[i]);
  const sec=i*60+20;ms=now+sec*1000;tr.finish(s,states[i],sec);s=await c.tick();
  if(i<4){assert.equal(s.phase,"PREPARED");assert.equal(s.job.dispatch_mode,"POLL");assert.equal(Date.parse(s.job.expires_at)-Date.parse(s.job.created_at),5400000);ms+=1000;s=await c.tick();}
 }
 assert.equal(s.phase,"COMPLETE");assert.equal(s.completed.length,4);assert.equal(s.final_receipt.result_ref.dot_id,"dot-5");assert.equal(s.trade_status,"BLOCKED_RESEARCH_PILOT");
 assert.ok(Object.values(channels).every(t=>t.posts===1));assert.equal(await readJson(legacy.statePath,null),null);
}));
test("poll transport cannot post a legacy Work command and vice versa",async()=>{
 const fetchImpl=async()=>{throw Error("network must not be used");};
 const p=new ResearchGitHubTransportV2({role:"dot-1",prNumber:105,token:"fixture",dispatchMode:"POLL",fetchImpl});
 const w=new ResearchGitHubTransportV2({role:"dot-1",prNumber:105,token:"fixture",fetchImpl});
 await assert.rejects(p.postComment(eventCommandV2("dot-1",run(1),hash,hash)),/EVENT_COMMAND_INVALID/);
 await assert.rejects(w.postComment(eventCommandV2("dot-1",run(1),hash,hash,"POLL")),/EVENT_COMMAND_INVALID/);
});

test("V2 initial job pins the real sharded manifest blob, not a synthetic flat catalog hash",async()=>{
 const {partitionCatalog,expandCatalogFile,catalogBlob}=await import("../src/adapters/catalog-shards.mjs");
 const o=initialFixture();
 const c={...JSON.parse(o.catalogFile.content),generated_at:new Date(o.nowMs).toISOString()};
 const plan=partitionCatalog(c),file=await expandCatalogFile({commit:o.catalogFile.commit,blob:catalogBlob(plan.manifestContent),content:plan.manifestContent},{load:async part=>plan.parts.find(x=>x.blob===part.blob).content});
 const built=buildInitialResearchJobV2({...o,catalogFile:file});
 assert.equal(built.job.catalog.blob,file.blob);assert.equal(built.job.catalog.total_candidates,c.candidates.length);
});

test("risk quota prioritizes a fresh matching pool over alphabetical stale discovery",async()=>{
 const q=dot4Job(),good=q.candidates[0];
 good.source_series=good.source_series.map(s=>({...s,points:s.points.map(p=>({...p,observed_at:t(0),received_at:t(0),liquidity_usd:50000}))}));
 q.candidates.unshift({asset_id:"solana:mainnet-beta:AAA",chain_id:"solana:mainnet-beta",contract_address:"AAA",identity_status:"UNCONFIRMED",origin:"DOT2_DISCOVERY",pool_address:null,source_series:[],missing_fields:["LOCAL_MARKET_EVIDENCE_REQUIRED"]});
 const calls=[],adapter={async getTokenInfo(m){calls.push(m);return {status:"UNAVAILABLE"};},async getHolders(m){calls.push(m);return {status:"UNAVAILABLE"};}};
 await new LocalRiskEvidenceV2({solanaAdapter:adapter,maxChecks:1,clock:()=>now+1000}).collect(q);
 assert.deepEqual(calls,["MintA","MintA"]);
});

test("live discovery admission rejects unqualified chain aliases but preserves historical receipts",()=>{
 const q=next(result(job()),2,40).job;
 const make=chain_id=>{const address=chain_id.startsWith("eip155:")?"0x000000000000000000000000000000000000000b":"MintB";return result(q,{assessment:"DISCOVERY_LEAD",discoveries:[{asset_id:chain_id+":"+address,chain_id,contract_address:address,pool_address:null,thesis:"fixture identity",research:[evidence("SUPPORTED",50)]}],s:60});};
 for(const alias of ["solana","base","bsc","ethereum","eip155:base","eip155:08453","eip155:0"]){
  const f=make(alias);
  assert.equal(validateResearchResultV2(q,f.r,f.eventReceipt,now+61000).valid,true);
  const strict=validateResearchResultV2(q,f.r,f.eventReceipt,now+61000,{requireCanonicalDiscovery:true});
  assert.equal(strict.valid,false);assert.ok(strict.errors.includes("DISCOVERY_CHAIN_ID_NONCANONICAL"));
 }
 for(const canonical of ["solana:mainnet-beta","eip155:8453","eip155:4663","sui:mainnet","future-chain:mainnet"]){
  const f=make(canonical);
  assert.deepEqual(validateResearchResultV2(q,f.r,f.eventReceipt,now+61000,{requireCanonicalDiscovery:true}),{valid:true,errors:[]});
 }
});
test("coordinator rejects new discovery with alias rather than dispatching a bad next job",()=>cycleFixture(async dir=>{
 let ms=now,n=1;const channels=Object.fromEntries(ROLES.map(r=>[r,fakeV2(r)]));
 const c=new ResearchCoordinatorV2({dataDir:dir,channels,clock:()=>ms,uuid:()=>run(++n)});
 let s=await c.tick({initialJob:job()});ms=now+20000;channels["dot-1"].finish(s,"EARLY_MOMENTUM",20);
 s=await c.tick();ms=now+21000;s=await c.tick();assert.equal(s.job.dot_id,"dot-2");
 ms=now+40000;channels["dot-2"].finish(s,"DISCOVERY_LEAD",40,[{asset_id:"solana:MintB",chain_id:"solana",contract_address:"MintB",pool_address:null,thesis:"fixture alias",research:[evidence("SUPPORTED",35)]}]);
 s=await c.tick();assert.equal(s.phase,"REJECTED");assert.ok(s.errors.includes("DISCOVERY_CHAIN_ID_NONCANONICAL"));assert.equal(channels["dot-3"].posts,0);assert.equal(s.trade_status,"BLOCKED_RESEARCH_PILOT");
}));

test("poll coordinator persists every accepted discovery before creating next role job",()=>cycleFixture(async dir=>{
 let ms=now,n=1;const channels=Object.fromEntries(ROLES.map(r=>[r,fakeV2(r)]));
 const c=new ResearchCoordinatorV2({dataDir:dir,channels,clock:()=>ms,uuid:()=>run(++n),dispatchMode:"POLL"});
 let s=await c.tick({initialJob:{...job(),dispatch_mode:"POLL",expires_at:t(5400)}});ms=now+20000;channels["dot-1"].finish(s,"EARLY_MOMENTUM",20);
 s=await c.tick();ms=now+21000;s=await c.tick();const id=s.job.run_id;
 ms=now+40000;channels["dot-2"].finish(s,"DISCOVERY_LEAD",40,[{asset_id:chain+":MintB",chain_id:chain,contract_address:"MintB",pool_address:null,thesis:"fixture discovery",research:[{...evidence("SUPPORTED",35),source_kind:"CHATGPT_RESEARCH"}]}]);
 s=await c.tick();assert.equal(s.phase,"PREPARED");assert.equal(s.job.dot_id,"dot-3");
 const rec=await readJson(path.join(dir,"research-discovery","inbox",id+".json"));assert.equal(rec.accepted_at,t(40));assert.equal(JSON.parse(rec.result_file.content).discoveries[0].asset_id,chain+":MintB");assert.equal(rec.no_trade,true);
}));

test("initial builder includes retained local targeted observations without mixing pools or future information",()=>{
 const f=initialFixture(),id=f.evidence.candidates[0].asset_id;
 const cat=JSON.parse(f.catalogFile.content);cat.candidates[0].market_history=cat.candidates[0].market_history.filter(p=>p.observed_at===t(-180));f.catalogFile=pinned(cat);
 const local=[point("dexscreener",-90),point("geckoterminal",-90),{...point("dexscreener",-80),pool_address:"OtherPool"},{...point("dexscreener",-5),received_at:t(1)}];
 const b=buildInitialResearchJobV2({...f,localTargetedHistory:new Map([[id,local]])});
 assert.equal(b.job.candidates[0].source_series.length,2);
 assert.ok(b.job.candidates[0].source_series.every(s=>s.points.length===3&&s.points.every(p=>p.pool_address==="PoolA"&&Date.parse(p.received_at)<=now)));
});

test("a conflicting retained timestamp cannot overwrite pinned observation",()=>{
 const f=initialFixture(),id=f.evidence.candidates[0].asset_id;
 const local=[{...point("dexscreener",-90),price_usd:999}];
 const b=buildInitialResearchJobV2({...f,localTargetedHistory:new Map([[id,local]])});
 const c=b.job.candidates[0],p=c.source_series.find(s=>s.provider_id==="dexscreener").points.find(p=>p.observed_at===t(-90));
 assert.equal(p.price_usd,1);assert.ok(c.missing_fields.includes("LOCAL_HISTORY_CONFLICT:dexscreener"));
});

 test("poll dispatch fails closed on laptop catalog verification before creating request",()=>cycleFixture(async dir=>{
 const tr=fakeV2("dot-1");tr.verifyCatalogReference=async()=>{throw Error("CATALOG_REFERENCE_COUNT_MISMATCH");};
 const c=new ResearchCoordinatorV2({dataDir:dir,channels:{"dot-1":tr},clock:()=>now,dispatchMode:"POLL"});
 const q=buildInitialResearchJobV2({...initialFixture(),dispatchMode:"POLL"}).job;
 await assert.rejects(c.tick({initialJob:q}),/CATALOG_REFERENCE_COUNT_MISMATCH/);
 assert.equal(tr.posts,0);assert.equal(tr.files.size,0);
 }));

import {prepareInitialResearchJob,selectInitialRecoveryTargets} from "../src/runtime/initial-evidence-recovery.mjs";
function recoveryScreen(f){const c=f.evidence.candidates[0];return {schema_version:"a02.opportunity-screen.v1",mode:"PAPER_ONLY",no_trade:true,generated_at:t(-5),rows:[{asset_id:c.asset_id,chain_id:c.chain_id,contract_address:c.contract_address,pool_address:c.pool_address,lane:"DEMAND_LEAD",score:90,latest_observed_at:t(-5)}]};}
test("stale initial evidence can be recovered with one bounded fresh provider refresh, never timestamp rewriting",async()=>{
 const f=initialFixture(),screen=recoveryScreen(f),original=structuredClone(f.evidence);f.evidence.generated_at=t(-121);let calls=0,stages=[];
 const result=await prepareInitialResearchJob({input:f,loadScreen:async()=>screen,refresher:{async refresh(targets){calls++;assert.equal(targets.length,1);assert.equal(targets[0].asset_id:f.evidence.candidates[0].asset_id);assert.equal(targets[0].pool_address,"PoolA");return original;}},clock:()=>now,onStage:async x=>stages.push(x)});
 assert.equal(calls,1);assert.equal(result.job.candidates.length,1);assert.deepEqual(stages,["REFRESH_INITIAL_EVIDENCE","VALIDATE_REFRESHED_DOT1_INPUT"]);assert.equal(f.evidence.generated_at,t(-121));
});
test("no recovery for stale holdings or unpinned and old targets; old quotes remain rejected",async()=>{
 const f=initialFixture(),screen=recoveryScreen(f);f.evidence.generated_at=t(-121);
 let calls=0;const refresher={async refresh(){calls++;return f.evidence;}};
 await assert.rejects(prepareInitialResearchJob({input:f,loadScreen:async()=>({...screen,generated_at:t(-301)}),refresher,clock:()=>now}),/NO_PINNED_RECOVERY_TARGETS/);
 await assert.rejects(prepareInitialResearchJob({input:f,loadScreen:async()=>({...screen,rows:screen.rows.map(x=>({...x,asset_id:"solana:mainnet-beta:Unknown"}))}),refresher,clock:()=>now}),/NO_PINNED_RECOVERY_TARGETS/);
 assert.equal(calls,0);
 await assert.rejects(prepareInitialResearchJob({input:f,loadScreen:async()=>screen,refresher,clock:()=>now}),/LOCAL_EVIDENCE_STALE_OR_INVALID/);assert.equal(calls,1);
 const stale={...f,holdingsFile:pinned({mode:"PAPER_ONLY",schema_version:"1.0.0",generated_at:t(-301),positions:[]})};
 await assert.rejects(prepareInitialResearchJob({input:stale,loadScreen:async()=>screen,refresher,clock:()=>now}),/HOLDINGS_STALE/);assert.equal(calls,1);
 const fresh=initialFixture();await prepareInitialResearchJob({input:fresh,loadScreen:async()=>screen,refresher,clock:()=>now});assert.equal(calls,1);
});
