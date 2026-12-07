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

import {readFile} from "node:fs/promises";
import {ResearchGitHubTransportV2} from "../src/adapters/research-github-v2.mjs";
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
test("all five V3 prompt drafts compile, call their own mailbox and ignore V2 commands",async()=>{
 for(const [i,role] of ROLES.entries()){
  const p=(await readFile(new URL("../prompts/"+role+"-poll-v3-draft.md",import.meta.url),"utf8")).replace(/\r\n/g,"\n"),extract=k=>p.split("<!-- V3_"+k+"_BEGIN -->\n")[1].split("\n<!-- V3_"+k+"_END -->")[0].split("\`\`\`js\n")[1].split("\n\`\`\`")[0];
  const code=extract("INPUT"),pub=extract("PUBLISH");
  assert.doesNotThrow(()=>new AsyncFunction("tools","text","runId","receipt","items","discoveries","limitations",pub));
  let calls=0,out;
  const tools={mcp__GitHub__fetch:async({url})=>{calls++;assert.ok(url.endsWith("/issues/"+(105+i)+"/comments?per_page=100&page=1"));return {result:{content:JSON.stringify([{body:"A02_POLL_V2 "+role+" "+id(3)+" "+hash+" "+hash,user:{login:"127027",type:"User"},id:123}])}};},mcp__GitHub__fetch_file:async()=>assert.fail("no active V3 request")};
  await new AsyncFunction("tools","text",code)(tools,x=>{out=x;});assert.equal(calls,1);assert.equal(out.status,"NO_PENDING_JOB");
 }
});
test("real transport protocol selector refuses mixed V2/V3 mailbox commands without writes",async()=>{
 let calls=0;
 const t=new ResearchGitHubTransportV2({role:"dot-2",prNumber:106,token:"fixture",dispatchMode:"POLL",protocol:"V3",fetchImpl:async()=>{calls++;return {ok:true,json:async()=>[]};}});
 assert.equal(await t.findComment(eventCommandV3("dot-2",id(3),hash,hash)),null);assert.equal(calls,1);
 await assert.rejects(t.findComment("A02_POLL_V2 dot-2 "+id(3)+" "+hash+" "+hash),/EVENT_COMMAND_INVALID/);assert.equal(calls,1);
 assert.throws(()=>new ResearchGitHubTransportV2({role:"dot-2",prNumber:106,token:"fixture",protocol:"V3"}),/RESEARCH_PROTOCOL_INVALID/);
});

import {writeJsonAtomic,readJson,ShardedIndex,DiscoveryJournal} from "../src/storage/index.mjs";
import {ingestDiscoveryReceipts} from "../src/runtime/discovery-inbox.mjs";
test("partial aggregation never waits for all roles, retains exact receipt and expires old research",()=>temp(async dataDir=>{
 let i=10,tick=now;const channels={"dot-3":channel("dot-3")},c=new ParallelResearchCoordinator({dataDir,channels,clock:()=>tick,uuidFactory:()=>id(i++)});
 const batch=await c.prepare(initial());await c.tickRole(batch.cycle_id,"dot-3");
 const a=await c.aggregate(batch.cycle_id);assert.equal(a.roles[2].phase,"COMPLETE");assert.equal(a.fresh_role_count,1);assert.equal(a.assets[0].fresh_role_count,1);assert.equal(a.assets[0].research_status,"PARTIAL_RESEARCH");assert.equal(a.trade_status,"BLOCKED_INTEGRATION_SHADOW");
 tick+=900001;assert.equal((await c.aggregate(batch.cycle_id)).fresh_role_count,0);
 const file=path.join(dataDir,"coordination","parallel-v3",batch.cycle_id,"dot-3.json"),s=await readJson(file);s.accepted_receipt.result_file.content+=" ";await writeJsonAtomic(file,s);
 const invalid=await c.aggregate(batch.cycle_id);assert.equal(invalid.roles[2].phase,"UNAVAILABLE");assert.equal(invalid.assets[0].findings.length,0);
}));
test("V3 discovery imports through durable shared Collector inbox, never supplies market data",()=>temp(async dataDir=>{
 let i=10;const tr=channel("dot-2"),read=tr.result.bind(tr);
 tr.result=async()=>{const f=await read(),x=JSON.parse(f.content);x.discoveries=[{asset_id:chain+":MintB",chain_id:chain,contract_address:"MintB",pool_address:"PoolB",thesis:"fixture lead",research:[{source_kind:"CHATGPT_RESEARCH",url:"https://example.test/lead",retrieved_at:t(0),observed_at:null,status:"SUPPORTED",finding:"fixture"}]}];x.self_report.discovery_count=1;x.self_report.research_attempts=1;return file(JSON.parse(tr.request.content),"result",JSON.stringify(x));};
 tr.readReference=async()=>tr.result();
 const c=new ParallelResearchCoordinator({dataDir,channels:{"dot-2":tr},clock:()=>now,uuidFactory:()=>id(i++)});const batch=await c.prepare(initial());assert.equal((await c.tickRole(batch.cycle_id,"dot-2")).phase,"COMPLETE");
 const candidates=new Map(),index=new ShardedIndex(path.join(dataDir,"index")),journal=new DiscoveryJournal(path.join(dataDir,"journal","discovery.jsonl"));
 const x=await ingestDiscoveryReceipts({dataDir,candidates,index,journal,now:t(0)});assert.equal(x.new_candidates,1);assert.equal(candidates.get(chain+":MintB").current_market,null);
 assert.equal((await c.tickRole(batch.cycle_id,"dot-2")).phase,"COMPLETE");assert.equal((await ingestDiscoveryReceipts({dataDir,candidates,index,journal,now:t(0)})).new_candidates,0);
}));

import {ParallelResearchRuntime,readParallelStatus} from "../src/runtime/parallel-research-runtime.mjs";
import {selectWorkers} from "../src/runtime/supervisor.mjs";
test("supervisor selects exactly one coordinator, V2 default and gated V3 shadow alternative",()=>{
 const a=selectWorkers({runtime:{}}),b=selectWorkers({mode:"PAPER_ONLY",runtime:{research_protocol:"V3",integration_stage:"SHADOW_ONLY"}});
 assert.equal(a.length,b.length);assert.equal(b.filter(w=>w.id==="coordinator").length,1);assert.equal(b.find(w=>w.id==="coordinator").script,"scripts/research-v3-pilot.mjs");assert.equal(a.find(w=>w.id==="coordinator").script,"scripts/research-v2-pilot.mjs");assert.throws(()=>selectWorkers({mode:"PAPER_ONLY",runtime:{research_protocol:"V3"}}),/CONFIG_INVALID/);
});
test("parallel runtime persists and resumes active batch, UI exposes partial results and V2 remains inactive",()=>temp(async dataDir=>{
 let i=10,builds=0,tick=now;const tr=channel("dot-3"),c=new ParallelResearchCoordinator({dataDir,channels:{"dot-3":tr},clock:()=>tick,uuidFactory:()=>id(i++)}),opts={dataDir,coordinator:c,clock:()=>tick,buildInitial:async()=>{builds++;return initial();}};
 const x=await new ParallelResearchRuntime(opts).tick();assert.equal(x.status,"OBSERVING");assert.equal(x.fresh_role_count,1);assert.equal(x.roles[2].phase,"COMPLETE");assert.equal(builds,1);
 const y=await new ParallelResearchRuntime(opts).tick();assert.equal(y.cycle_id,x.cycle_id);assert.equal(builds,1);assert.equal(tr.posts,1);
 assert.equal((await readParallelStatus(dataDir,"V2",tick)).status,"NOT_ACTIVATED");assert.equal((await readParallelStatus(dataDir,"V3",tick)).fresh_role_count,1);assert.equal((await readParallelStatus(dataDir,"V3",tick+180001)).status,"STALE");
}));
