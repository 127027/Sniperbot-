import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {ROLES,blobShaV2} from "../src/contracts/research-v2.mjs";
import {coinReviewPath,parseCoinReviewCommand} from "../src/contracts/coin-review-v1.mjs";
import {CoinReviewCoordinator} from "../src/runtime/coin-review-coordinator.mjs";
import {selectWorkers} from "../src/runtime/supervisor.mjs";

const mint="9xQeWvG816bUx9EPfEzPzQ7P4ak1nvZq2bbZgffA3Lk",chain_id="solana:mainnet-beta";
const id={chain_id,contract_address:mint,pool_address:"1".repeat(32),asset_id:chain_id+":"+mint};
const now=Date.parse("2026-12-07T21:00:10.000Z"),iso=t=>new Date(t).toISOString();
const readPlan=async ({cycle_id})=>({mode:"PAPER_ONLY",no_trade:true,jobs:ROLES.map((dot_id,i)=>({cycle_id,dot_id,mode:"PAPER_ONLY",no_trade:true,tasks:i===0?[{...id,intent:"ENTRY_REVIEW",expected:["BUY","NO_BUY","INSUFFICIENT_EVIDENCE"],move_percent:50,potential_score:42,evidence:{provider:"dexscreener",baseline_at:iso(now-3580000),baseline_usd:1,latest_at:iso(now-4000),latest_usd:1.5}}]:[]}))});
function fixture(opt={}){
 let request,comment,result,attempts=0;
 const receipt=(role,runId,kind,content)=>({path:coinReviewPath(role,runId,kind),commit:(kind==="result"?"e":"a").repeat(40),blob:blobShaV2(content),content});
 return {
  role:"dot-1",protocol:"COIN_REVIEW_V1",
  async assertReady(){},
  async publishRequest(runId,content){request=receipt(this.role,runId,"request",content);return request;},
  async verifyRequest(r,c,b,content){assert.deepEqual([request.commit,request.blob,request.content],[c,b,content]);return request;},
  async findComment(){return comment??null;},
  async postComment(body){attempts++;const q=parseCoinReviewCommand(body);assert.equal(q.input_blob,request.blob);
   if(opt.uncertain)throw Error("LOST_REPLY");
   comment={id:123,created_at:iso(now+10000),body};return comment;},
  async verifyComment(i,body){assert.deepEqual([i,body],[comment.id,comment.body]);return comment;},
  async result(){return result??null;},
  async readReference(ref){assert.equal(ref.blob,result.blob);return result;},
  setResult(patch={}){
   const j=JSON.parse(request.content);
   result=receipt(this.role,j.run_id,"result",JSON.stringify({
    schema_version:"a02.paper.coin-review.result.v1",mode:"PAPER_ONLY",no_trade:true,
    run_id:j.run_id,cycle_id:j.cycle_id,dot_id:j.dot_id,input_commit:request.commit,input_blob:request.blob,
    source_comment_id:comment.id,generated_at:iso(now+10000),decisions:[{...id,decision:"BUY",reason:"Fixture evidence",evidence:{url:"https://example.test/fixture",observed_at:iso(now)}}],...patch
   }));
  },
  get attempts(){return attempts;}
 };
}
test("laptop dispatches and verifies one real contract-shaped fixture, other roles do not wait",async()=>{
 const dataDir=await mkdtemp(path.join(os.tmpdir(),"a02-coin-review-"));
 try{
  const ch=fixture(),clock=()=>now+10000;
  let c=new CoinReviewCoordinator({dataDir,channels:{"dot-1":ch},readPlan,clock});
  assert.equal((await c.tick()).dots[0].phase,"WAITING");
  ch.setResult();
  c=new CoinReviewCoordinator({dataDir,channels:{"dot-1":ch},readPlan,clock});
  const final=await c.tick();assert.equal(final.dots[0].phase,"COMPLETE");
  assert.equal(final.dots[0].decisions[0].decision,"BUY");
  assert.equal(final.execution,"ADVISORY_ONLY");
  assert.equal(ch.attempts,1);
 }finally{await rm(dataDir,{recursive:true,force:true});}
});
test("rejects mismatched results and never blindly posts after a lost response",async()=>{
 for(const uncertain of [false,true]){
  const dataDir=await mkdtemp(path.join(os.tmpdir(),"a02-coin-reject-"));
  try{
   const ch=fixture({uncertain}),clock=()=>now+10000;
   const c=new CoinReviewCoordinator({dataDir,channels:{"dot-1":ch},readPlan,clock});
   await c.tick();
   if(!uncertain)ch.setResult({input_blob:"0".repeat(40)});
   const row=(await c.tick()).dots[0];
   assert.equal(row.reason,uncertain?"POST_UNCERTAIN_NO_REPEAT":"RESULT_RECEIPT_INVALID");
   assert.equal(row.decisions.length,0); assert.equal(ch.attempts,1);
  }finally{await rm(dataDir,{recursive:true,force:true});}
 }
});
test("separate protocol requires explicit advisory-only supervisor mode",()=>{
 const mode="PAPER_ONLY", runtime={research_protocol:"COIN_REVIEW_V1",integration_stage:"SHADOW_ONLY"};
 assert.throws(()=>selectWorkers({mode,runtime}),/RESEARCH_PROTOCOL_CONFIG_INVALID/);
 const enabled={...runtime,coin_review_dispatch_approved:true};
 assert.equal(selectWorkers({mode,runtime:enabled}).find(x=>x.id==="coordinator").script,"src/runtime/coin-review-process.mjs");
 assert.throws(()=>selectWorkers({mode,runtime:{...enabled,integration_stage:"PAPER_LOCAL"}}),/RESEARCH_PROTOCOL_CONFIG_INVALID/);
});
