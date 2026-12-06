import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {ParallelResearchCoordinator} from "../src/runtime/parallel-research-coordinator.mjs";
import {ROLES,buildParallelJobs,jobPathV3,eventCommandV3,parseEventV3,validateResearchJobV3,validateResearchResultV3,blobShaV2} from "../src/contracts/research-v3.mjs";
import {validateResearchJobV2,validateResearchResultV2,parseEventV2} from "../src/contracts/research-v2.mjs";
const now=Date.parse("2026-12-06T13:00:00Z"),t=x=>new Date(now+x).toISOString(),hash="a".repeat(40),id=n=>"22222222-2222-4222-8222-"+String(n).padStart(12,"0"),chain="solana:mainnet-beta";
const point={chain_id:chain,contract_address:"MintA",source_id:"dexscreener",pool_address:"PoolA",observed_at:t(-1000),received_at:t(-900),price_usd:1};
const initial=()=>({schema_version:"a02.research.job.v2",mode:"PAPER_ONLY",purpose:"RESEARCH_PILOT",no_trade:true,dispatch_mode:"POLL",dot_id:"dot-1",run_id:id(1),cycle_id:id(2),created_at:t(0),expires_at:t(5400000),catalog:{commit:hash,blob:hash,total_candidates:1},predecessors:[],candidates:[{asset_id:chain+":MintA",chain_id:chain,contract_address:"MintA",identity_status:"TECHNICALLY_VERIFIED",origin:"LAPTOP",pool_address:"PoolA",source_series:[{provider_id:"dexscreener",source_kind:"LAPTOP_PROVIDER",points:[point]}],missing_fields:["EXTERNAL_IDENTITY_UNCONFIRMED"]}],open_asset_ids:[]});
function file(q,kind,text){return {path:jobPathV3(q.dot_id,q.run_id,kind),commit:hash,blob:blobShaV2(text),content:text};}
function result(q,req,comment){
 const assessments=["EARLY_MOMENTUM","INSUFFICIENT_EVIDENCE","NO_KNOWN_CATALYST","EVIDENCE_INCOMPLETE","INSUFFICIENT_EVIDENCE"];
 const r={schema_version:"a02.research.result.v3",mode:"PAPER_ONLY",purpose:"RESEARCH_PILOT",no_trade:true,dot_id:q.dot_id,run_id:q.run_id,cycle_id:q.cycle_id,input_commit:req.commit,input_blob:req.blob,source_comment_id:comment,generated_at:t(0),run_status:"PARTIAL",results:q.candidates.map(c=>({asset_id:c.asset_id,assessment:assessments[ROLES.indexOf(q.dot_id)],status:"PARTIAL",thesis:"synthetic fixture only",missing_fields:["RESEARCH_MISSING"],research:[],risk:q.dot_id==="dot-4"?{holder_coverage:"UNKNOWN",sellability:"UNKNOWN",contract_rights:"UNKNOWN",executable_quote:"UNKNOWN"}:null})),discoveries:[],self_report:{input_count:1,processed_count:1,local_evidence_count:1,research_attempts:0,research_supported_assets:0,discovery_count:0,coverage_scope:"BATCH_ONLY",global_market_coverage:"UNKNOWN",limitations:["fixture"]}};
 return r;
}
function channel(role,{broken=false,lost=false,malformed=false}={}){
 let request,comment=null,posts=0,reads=0,failReady=broken;
 const number=100+ROLES.indexOf(role);
 return {protocol:"V3",role,dispatchMode:"POLL",get posts(){return posts;},get reads(){return reads;},get request(){return request;},heal(){failReady=false;},
  async assertReady(){if(failReady)throw Error("GITHUB_ACTOR_MISMATCH");},async verifyCatalogReference(ref){assert.equal(ref.commit,hash);},
  async publishRequest(run,text){const q=JSON.parse(text);assert.equal(q.dot_id,role);request=file(q,"request",text);return request;},
  async verifyRequest(run,commit,blob,txt){assert.equal(request.blob,blob);assert.equal(request.content,txt);return request;},
  async findComment(cmd){assert.equal(parseEventV3(cmd).dot_id,role);return comment;},
  async postComment(cmd){posts++;comment={id:number};if(lost)throw Error("GITHUB_NETWORK_OR_TIMEOUT");return comment;},
  async verifyComment(n,cmd){assert.equal(n,number);assert.equal(parseEventV3(cmd).dot_id,role);return comment;},
  async result(){reads++;const q=JSON.parse(request.content);const r=result(q,request,number);if(malformed)r.cycle_id=id(99);return file(q,"result",JSON.stringify(r));},
  async readReference(ref,kind){const f=await this.result();assert.equal(ref.blob,f.blob);assert.equal(kind,"result");return f;}
 };
}
async function temp(fn){const dir=await mkdtemp(path.join(os.tmpdir(),"a02-v3-"));try{await fn(dir);}finally{await rm(dir,{recursive:true,force:true});}}
test("V3 requests have independent IDs and zero predecessors; V2 validators and mailbox reject V3",()=>{
 let i=10;const q=initial(),jobs=buildParallelJobs(q,{uuid:()=>id(i++)});
 assert.equal(Object.keys(jobs).length,5);
 for(const role of ROLES){const j=jobs[role];assert.deepEqual(j.predecessors,[]);assert.ok(validateResearchJobV3(j).valid);assert.equal(validateResearchJobV2(j).valid,false);const cmd=eventCommandV3(role,j.run_id,hash,hash);assert.equal(parseEventV2(cmd),null);assert.equal(parseEventV3(cmd).dot_id,role);assert.equal(parseEventV3(cmd+" "),null);const f=file(j,"request",JSON.stringify(j)),r=result(j,f,123),rc={input_commit:f.commit,input_blob:f.blob,source_comment_id:123};assert.equal(validateResearchResultV3(j,r,rc,now).valid,true);assert.equal(validateResearchResultV2(j,r,rc,now).valid,false);}
});
test("failed role, rejected receipt and uncertain post do not block other roles; restart deduplicates dispatch",()=>temp(async dataDir=>{
 let i=10,tick=now;const channels=Object.fromEntries(ROLES.map(r=>[r,channel(r,{broken:r==="dot-1",lost:r==="dot-2",malformed:r==="dot-4"})]));
 const opts={dataDir,channels,clock:()=>tick,uuidFactory:()=>id(i++)},c=new ParallelResearchCoordinator(opts),q=initial();
 const batch=await c.prepare(q),first=await c.tick(batch.cycle_id);
 const map=new Map(first.roles.map(x=>[x.dot_id,x]));
 assert.equal(map.get("dot-1").reason,"GITHUB_ACTOR_MISMATCH");assert.equal(map.get("dot-2").phase,"POST_INTENT");assert.equal(map.get("dot-3").phase,"COMPLETE");assert.equal(map.get("dot-4").phase,"REJECTED");assert.equal(map.get("dot-5").phase,"COMPLETE");
 assert.equal(first.all_terminal,false);assert.equal(first.trade_status,"BLOCKED_INTEGRATION_SHADOW");
 const restarted=new ParallelResearchCoordinator(opts);assert.deepEqual(await restarted.prepare(q),batch);const recovered=await restarted.tickRole(batch.cycle_id,"dot-2");assert.equal(recovered.phase,"COMPLETE");assert.equal(channels["dot-2"].posts,1);
 channels["dot-1"].heal();const final=await restarted.tick(batch.cycle_id);assert.equal(final.all_terminal,true);assert.equal(final.roles[0].phase,"COMPLETE");assert.equal(channels["dot-3"].posts,1);assert.equal(channels["dot-5"].posts,1);
 await assert.rejects(restarted.prepare({...q,catalog:{...q.catalog,total_candidates:2}}),/V3_CYCLE_CONFLICT/);
}));
test("one role can progress while another is still pending, and an expired role never dispatches",()=>temp(async dataDir=>{
 let i=10,tick=now;const channels={"dot-3":channel("dot-3")},c=new ParallelResearchCoordinator({dataDir,channels,clock:()=>tick,uuidFactory:()=>id(i++)});
 const batch=await c.prepare(initial());assert.equal((await c.tickRole(batch.cycle_id,"dot-3")).phase,"COMPLETE");
 tick+=5400000;const end=await c.tick(batch.cycle_id);assert.equal(end.all_terminal,true);assert.equal(end.roles[0].phase,"EXPIRED");assert.equal(end.roles[2].phase,"COMPLETE");assert.equal(channels["dot-3"].posts,1);
}));
