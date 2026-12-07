import test from "node:test";
import assert from "node:assert/strict";
import {planPaperCoinReviews as plan} from "../src/experimental/paper-coin-review.mjs";
const now=Date.parse("2026-12-07T20:00:00.000Z"), iso=n=>new Date(now+n).toISOString();
const base58=n=>"123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"[n];
const id=(n,p=n)=>({chain_id:"solana:mainnet-beta",contract_address:base58(n).repeat(32),
  asset_id:"solana:mainnet-beta:"+base58(n).repeat(32),pool_address:base58(p+10).repeat(32)});
const coin=(n,score=n,p=n)=>{const a=id(n,p);return {...a,classification:"MEME",potential_score:score,
  baseline:{...a,price_usd:2,provider:"fixture",observed_at:iso(-3_600_000)},
  latest:{...a,price_usd:3,provider:"fixture",observed_at:iso(0)}};};
const run=(candidates=[],positions=[])=>plan({cycle_id:"fixture",as_of:iso(0),candidates,positions});
const rows=r=>r.jobs.flatMap(j=>j.tasks);
test("ranks by potential, assigns up to ten unique tokens and two per Dot",()=>{
  const r=run(Array.from({length:12},(_,i)=>coin(i)));
  assert.equal(r.entry_slots,10); assert.equal(r.drops.CAPACITY,2);
  assert.deepEqual(r.jobs.map(j=>j.tasks.length),[2,2,2,2,2]);
  assert.deepEqual(rows(r).map(x=>x.potential_score).sort((a,b)=>b-a),[11,10,9,8,7,6,5,4,3,2]);
  assert.equal(new Set(rows(r).map(x=>x.asset_id)).size,10);
  assert.ok(r.jobs.every(j=>j.mode==="PAPER_ONLY"&&j.no_trade));
});
test("prioritizes existing positions independently of recent growth and leaves unused slots empty",()=>{
  const r=run([coin(1),coin(2)],[id(1)]);
  assert.deepEqual(rows(r).map(x=>x.intent),["POSITION_REVIEW","ENTRY_REVIEW"]);
  assert.deepEqual(rows(r)[0].expected,["HOLD","SELL","INSUFFICIENT_EVIDENCE"]);
  assert.equal(r.empty_slots,8); assert.equal(r.drops.ALREADY_OPEN,1);
});
test("50 percent qualifies; below threshold, stale, future, mismatched pool/provider, and missing rank do not",()=>{
  const [cut,under,stale,future,pool,provider,rank]=Array.from({length:7},(_,i)=>coin(i+1));
  under.latest.price_usd=2.999; stale.latest.observed_at=iso(-123000); future.latest.observed_at=iso(1);
  pool.baseline.pool_address="other"; provider.baseline.provider="other"; delete rank.potential_score;
  const r=run([cut,under,stale,future,pool,provider,rank]);
  assert.equal(r.entry_slots,1); assert.equal(rows(r)[0].move_percent,50);
  assert.equal(r.drops.NO_VALID_50_PERCENT_HOUR_MOVE,5); assert.equal(r.drops.POTENTIAL_SCORE_MISSING_OR_INVALID,1);
});
test("same-named token on another chain is distinct but alternate pools on one chain cannot occupy two slots",()=>{
  const a=coin(1,20,1), b=coin(1,30,2), c=coin(3,10,3);
  const evm={chain_id:"eip155:56",contract_address:"0x"+"1".repeat(40),pool_address:"0x"+"2".repeat(40),asset_id:"eip155:56:0x"+"1".repeat(40)};
  Object.assign(c,evm); Object.assign(c.baseline,evm); Object.assign(c.latest,evm);
  assert.equal(run([a,b,c]).entry_slots,2);
  assert.equal(run([a,b,c]).drops.DUPLICATE_ASSET,1);
  assert.equal(rows(run([a,b,c])).find(x=>x.asset_id===a.asset_id).pool_address,b.pool_address);
  assert.deepEqual(run([a,b,c]),run([c,b,a]));
});
test("ten open positions block all entries, invalid and duplicate positions fail closed",()=>{
  const positions=Array.from({length:10},(_,i)=>id(i));
  assert.equal(run([coin(12)],positions).entry_slots,0);
  assert.throws(()=>run([],[id(1),id(1)]),/INVALID_PAPER_COIN_REVIEW_INPUT/);
  assert.throws(()=>run([],[...positions,id(11)]),/INVALID_PAPER_COIN_REVIEW_INPUT/);
});
test("result stays an advisory and rejects missing evidence, duplicate or wrong identity, and stale BUY",async()=>{
  const {validatePaperCoinReviewResult:validate}=await import("../src/experimental/paper-coin-review.mjs");
  const job=run([coin(1)]).jobs[0];
  const d={...id(1),decision:"BUY",reason:"Fixture rationale",evidence:{url:"https://example.com/fixture",observed_at:iso(0)}};
  const result={mode:"PAPER_ONLY",no_trade:true,cycle_id:"fixture",dot_id:"dot-1",decisions:[d]};
  assert.equal(validate(job,result,iso(45_000)).valid,true);
  assert.deepEqual(validate(job,result,iso(121_000)).errors,["BUY_EVIDENCE_STALE"]);
  assert.deepEqual(validate(job,{...result,decisions:[{...d,evidence:null}]},iso(0)).errors,["EVIDENCE_UNVERIFIED"]);
  assert.equal(validate(job,{...result,decisions:[{...d,pool_address:id(2).pool_address}]},iso(0)).valid,false);
  assert.equal(validate(job,{...result,decisions:[{...d,decision:"INSUFFICIENT_EVIDENCE",evidence:null}]},iso(0)).valid,true);
  assert.equal(validate(job,{...result,decisions:[d,d]},iso(0)).valid,false);
});
