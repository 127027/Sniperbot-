import test from "node:test";
import assert from "node:assert/strict";
import {
  makeAssetId,normalizeContractAddress,assetShard,inspectClock,evaluateTradeReadiness,
  createCandidate,mergeCandidate,evaluateTrend,findFirstThresholdEvent,calculateLeadSeconds,
  createPaperDecision
} from "../src/core/index.mjs";

const p=(at,price)=>({chain_id:"solana:mainnet-beta",contract_address:"MintA",observed_at:at,received_at:at,source_id:"dex-a",price_usd:price});

test("identity uses chain plus full address; EVM normalizes case, Solana preserves base58",()=>{
  assert.equal(makeAssetId("solana:mainnet-beta","AbC"),"solana:mainnet-beta:AbC");
  assert.equal(normalizeContractAddress("eip155:8453","0xABCD"),"0xabcd");
  assert.notEqual(makeAssetId("solana:mainnet-beta","AbC"),makeAssetId("eip155:1","AbC"));
  assert.equal(assetShard("solana:mainnet-beta:AbC").length,2);
});

test("clock skew is explicit and future timestamps are not accepted as fresh",()=>{
  assert.equal(inspectClock("2026-11-30T10:00:02.000Z",Date.parse("2026-11-30T10:00:00.000Z"),1000).status,"FUTURE");
});

test("missing or unavailable chain capability blocks readiness",()=>{
  const r=evaluateTradeReadiness({chainHealth:"DEGRADED",capabilities:{holders:"UNAVAILABLE"},requiredCapabilities:["holders","sellability"]});
  assert.equal(r.eligible,false);
  assert.ok(r.reasons.includes("CHAIN_NOT_AVAILABLE"));
  assert.ok(r.reasons.includes("CAPABILITY_UNAVAILABLE:holders"));
  assert.ok(r.reasons.includes("CAPABILITY_NOT_CONFIGURED:sellability"));
});

test("candidate merge never changes first_discovered_at",()=>{
  const first=createCandidate({chain_id:"solana:mainnet-beta",contract_address:"MintA",observed_at:"2026-11-30T10:00:00.000Z"});
  const later=createCandidate({chain_id:"solana:mainnet-beta",contract_address:"MintA",first_discovered_at:"2026-11-30T10:05:00.000Z",last_seen_at:"2026-11-30T10:05:00.000Z"});
  assert.equal(mergeCandidate(first,later).first_discovered_at,first.first_discovered_at);
});

test("trend requires three points and excludes observations after asOf",()=>{
  assert.equal(evaluateTrend([p("2026-11-30T10:00:00.000Z",1),p("2026-11-30T10:01:00.000Z",1.1)]).status,"INSUFFICIENT_HISTORY");
  const r=evaluateTrend([p("2026-11-30T10:00:00.000Z",1),p("2026-11-30T10:01:00.000Z",1.2),p("2026-11-30T10:02:00.000Z",1.4),p("2026-11-30T10:03:00.000Z",5)],{asOf:"2026-11-30T10:02:00.000Z"});
  assert.equal(r.point_count,3);assert.equal(r.change_pct,40);
});

test("threshold evaluation is deterministic and retrospective",()=>{
  const r=findFirstThresholdEvent([p("2026-11-30T10:00:00.000Z",1),p("2026-11-30T10:30:00.000Z",1.5),p("2026-11-30T11:00:00.000Z",2)]);
  assert.equal(r.status,"THRESHOLD_REACHED");
  assert.equal(r.reference_start_at,"2026-11-30T10:00:00.000Z");
  assert.equal(r.threshold_reached_at,"2026-11-30T11:00:00.000Z");
  assert.equal(calculateLeadSeconds(r.threshold_reached_at,"2026-11-30T10:15:00.000Z"),2700);
});

test("paper decision refuses live mode and HOLD",()=>{
  const d=createPaperDecision({mode:"PAPER_ONLY",decision:"BUY",chain_id:"solana:mainnet-beta",contract_address:"MintA",decided_at:"2026-11-30T10:00:01.000Z"});
  assert.equal(d.mode,"PAPER_ONLY");assert.equal("signed_transaction" in d,false);
  assert.throws(()=>createPaperDecision({mode:"LIVE",decision:"BUY",decided_at:"2026-11-30T10:00:00.000Z"}));
  assert.throws(()=>createPaperDecision({mode:"PAPER_ONLY",decision:"HOLD",decided_at:"2026-11-30T10:00:00.000Z"}));
});

test("as-of trend excludes observations received after the decision",()=>{
 const points=[p("2026-11-30T10:00:00Z",1),p("2026-11-30T10:01:00Z",2),{...p("2026-11-30T10:02:00Z",100),received_at:"2026-11-30T10:04:00Z"}];
 const r=evaluateTrend(points,{asOf:"2026-11-30T10:03:00Z"});assert.equal(r.status,"INSUFFICIENT_HISTORY");assert.equal(r.point_count,2);
});
