import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {Dot1PilotCoordinator,buildDot1PilotJob} from "../src/runtime/dot1-pilot.mjs";
import {gitBlobSha} from "../src/adapters/dot1-github-transport.mjs";
import {writeJsonAtomic,readJson} from "../src/storage/index.mjs";
import {marketSummary} from "../src/contracts/dot1-job.mjs";
const now=Date.parse("2026-12-01T20:00:00.000Z"),t=s=>new Date(now+s*1000).toISOString(),commit="a".repeat(40);
const chain="solana:mainnet-beta",addr="MintA",asset=chain+":"+addr;
const point=(s,source="dexscreener",pool="PoolA")=>({chain_id:chain,contract_address:addr,pool_address:pool,source_id:source,source_url:"https://example.test/quote",observed_at:t(s),received_at:t(s+1),price_usd:1,liquidity_usd:10000,buys_5m:20,sells_5m:10,transactions_5m:30});
const file=(data)=>{const content=JSON.stringify(data);return{content,blob:gitBlobSha(content),commit};};
const catalogFile=file({mode:"PAPER_ONLY",schema_version:"1.0.0",candidates:[{asset_id:asset,chain_id:chain,contract_address:addr,identity_status:"UNCONFIRMED",market_history:[point(-180),point(-120),point(-60,"geckoterminal"),point(-30,"dexscreener","OtherPool")]}]});
const holdingsFile=file({mode:"PAPER_ONLY",schema_version:"1.0.0",generated_at:t(-30),positions:[]});
const evidence={schema_version:"a02.targeted-market-evidence.v1",mode:"PAPER_ONLY",no_trade:true,dispatch_status:"NOT_DISPATCHED",generated_at:t(-5),status:"PARTIAL",candidates:[{asset_id:asset,chain_id:chain,contract_address:addr,pool_address:"PoolA",attempts:[{status:"OBSERVED",provider_id:"dexscreener",request_url:"https://example.test/quote",observation:point(-10)}]}]};
function transport(){
 const f={posts:0,publishes:0,comment:null,resultFile:null,async assertReady(){},async catalog(){return catalogFile;},async holdings(){return holdingsFile;},async publishRequest(id,content){this.publishes++;this.request={commit,blob:gitBlobSha(content),content};return this.request;},async verifyRequest(id,c,b,text){assert.equal(b,gitBlobSha(text));},async findComment(){return this.comment;},async postComment(body){this.posts++;this.comment={id:123,body};return this.comment;},async verifyComment(id){assert.equal(id,123);},async result(){return this.resultFile;}};
 return f;
}
async function fixture(fn){
 const dir=await mkdtemp(path.join(os.tmpdir(),"a02-pilot-"));
 try{await writeJsonAtomic(path.join(dir,"opportunities","live-evidence.json"),evidence);await fn(dir);}finally{await rm(dir,{recursive:true,force:true});}
}
function outcome(s,{bad=false}={}){
 const q=s.job,c=q.candidates[0],p=c.market_history.at(-1),summary=marketSummary(c);
 const r={schema_version:"a02.dot1.result.v1",mode:"PAPER_ONLY",purpose:"PILOT_ONLY",no_trade:true,dot_id:"dot-1",run_id:q.run_id,cycle_id:q.cycle_id,input_commit:s.input_commit,input_blob:bad?"b".repeat(40):s.input_blob,source_comment_id:s.comment_id,generated_at:t(0),run_status:"PARTIAL",feed_content_status:"EMPTY",results:[{asset_id:c.asset_id,...summary,market_state:"EARLY_MOMENTUM",buyer_metrics:{buy_transactions_5m:p.buys_5m,unique_buyers_5m:null,possible_common_control:"UNKNOWN",independent_buyers:null,independence_evidence:null},missing_fields:["independent_buyers"],thesis:"synthetic test lead",risks:[],external_checks:[{provider_id:"fixture",source_family:"fixture",url:null,retrieved_at:t(0),observed_at:null,status:"UNAVAILABLE",evidence:"offline fixture"}],market_advisory:null}],self_report:{input_count:1,processed_count:1,external_attempts:1,externally_verified_count:0,advisory_count:0,coverage_scope:"BATCH_ONLY",global_market_coverage:"UNKNOWN",limitations:[]}};
 return file(r);
}
test("builds v1 pilot from pinned catalog and fresh exact-pool local quote, never mixes providers",()=>{
 const b=buildDot1PilotJob({catalogFile,holdingsFile,evidence,nowMs:now});
 assert.equal(b.job.candidates.length,1);assert.equal(b.job.candidates[0].market_history.length,3);assert.ok(b.job.candidates[0].market_history.every(p=>p.source_id==="dexscreener"&&p.pool_address==="PoolA"));
 assert.equal(b.job.candidates[0].market_history.at(-1).observed_at,t(-10));assert.equal(b.job.no_trade,true);
 assert.throws(()=>buildDot1PilotJob({catalogFile,holdingsFile,evidence,nowMs:now+121000}),/FRESH_LOCAL_EVIDENCE/);
 const wrong=structuredClone(evidence);wrong.candidates[0].attempts[0].observation.pool_address="Wrong";
 assert.throws(()=>buildDot1PilotJob({catalogFile,holdingsFile,evidence:wrong,nowMs:now}),/NO_FRESH_MATCHED/);
});
test("dispatches once, resumes same job and accepts partial as research not trade",()=>fixture(async dir=>{
 const tr=transport(),c=new Dot1PilotCoordinator({transport:tr,dataDir:dir,clock:()=>now});
 const s=await c.tick();assert.equal(s.phase,"WAITING");assert.equal(tr.posts,1);assert.equal(tr.publishes,1);
 const resumed=new Dot1PilotCoordinator({transport:tr,dataDir:dir,clock:()=>now});
 assert.equal((await resumed.tick()).job.run_id,s.job.run_id);assert.equal(tr.posts,1);
 tr.resultFile=outcome(s);const r=await resumed.tick();
 assert.equal(r.phase,"ACCEPTED_PARTIAL");assert.equal(r.trade_status,"BLOCKED_PILOT_ONLY");assert.equal(r.research_leads.length,1);
 assert.equal((await resumed.tick()).phase,"ACCEPTED_PARTIAL");assert.equal(tr.posts,1);
}));
test("lost POST response recovered by exact comment, never reposts",()=>fixture(async dir=>{
 const tr=transport();tr.postComment=async function(body){this.posts++;this.comment={id:123,body};throw Error("connection lost");};
 const c=new Dot1PilotCoordinator({transport:tr,dataDir:dir,clock:()=>now});
 await assert.rejects(c.tick());
 assert.equal((await readJson(c.statePath)).phase,"POST_INTENT");
 assert.equal((await c.tick()).phase,"WAITING");assert.equal(tr.posts,1);
}));
test("uncertain POST without comment is not sent again and expires",()=>fixture(async dir=>{
 const tr=transport();let ms=now;tr.postComment=async function(){this.posts++;throw Error("unknown outcome");};
 const c=new Dot1PilotCoordinator({transport:tr,dataDir:dir,clock:()=>ms});
 await assert.rejects(c.tick());assert.equal((await c.tick()).reason,"POST_OUTCOME_UNCERTAIN_NO_REPOST");assert.equal(tr.posts,1);
 ms+=901000;assert.equal((await c.tick()).phase,"EXPIRED");assert.equal(tr.posts,1);
}));
test("rejects mismatched result and does not advance",()=>fixture(async dir=>{
 const tr=transport(),c=new Dot1PilotCoordinator({transport:tr,dataDir:dir,clock:()=>now});
 const s=await c.tick();tr.resultFile=outcome(s,{bad:true});
 const r=await c.tick();assert.equal(r.phase,"REJECTED");assert.ok(r.errors.includes("INPUT_RECEIPT_INVALID"));assert.equal(tr.posts,1);
}));

test("real catalog identity enum maps conservatively to v1 and retains provenance",()=>{
 for(const [status,expected] of [["TECHNICALLY_VERIFIED","UNCONFIRMED"],["EXTERNALLY_VERIFIED","VERIFIED"],["UNCONFIRMED","UNCONFIRMED"],["VERIFIED","UNCONFIRMED"]]){
  const raw=JSON.parse(catalogFile.content);raw.candidates[0].identity_status=status;
  const b=buildDot1PilotJob({catalogFile:file(raw),holdingsFile,evidence,nowMs:now});
  assert.equal(b.job.candidates[0].identity_status,expected);assert.equal(b.provenance[0].catalog_identity_status,status==="VERIFIED"?"UNCONFIRMED":status);
 }
});
test("liquidity falls below research threshold after refresh; no pilot job",()=>{
 const e=structuredClone(evidence);e.candidates[0].attempts[0].observation.liquidity_usd=8.99;
 assert.throws(()=>buildDot1PilotJob({catalogFile,holdingsFile,evidence:e,nowMs:now}),/NO_FRESH_MATCHED/);
});
