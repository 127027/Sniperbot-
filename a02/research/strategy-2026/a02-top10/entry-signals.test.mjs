import assert from "node:assert/strict";
import { test } from "node:test";
import { probeExactRoundTrip } from "../a02-pumpswap-pilot/quote-probe.mjs";
import { ENTRY_POLICY, evaluateEntry } from "./entry-signals.mjs";

const NOW = Date.parse("2026-12-05T05:30:00.000Z");
const SOLANA = "solana:mainnet-beta";
const MINT = "8qaUqpEvLPLL7Yy8Qrh9U3Bm2XfQgaHRRSc3iDe7pump";
const POOL = "HDdRBMyVg8BXH8Zwz3EYLhsBfssS3RDncM16xa16bypB";
const OTHER_POOL = "Ebe72hdJDr7ucMMQ4zouygSHYPGAXea4KC7YxDZiAVH6";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const WSOL = "So11111111111111111111111111111111111111112";
const STAKE = "50000000";
const identity = { chain: SOLANA, mint: MINT, pool: POOL };

function candidate(roundTrip, overrides = {}) {
  return {
    ...identity,
    name: " P=NIS ",
    requestedUsdcRaw: STAKE,
    market: {
      observedAt: NOW - 10_000,
      liquidityUsd: 82_000,
      volume5mUsd: 28_000,
      buys5m: 21,
      sells5m: 9,
      buysPrev5m: 13,
      sellsPrev5m: 10,
      change5mPct: 7,
      change1hPct: 15,
    },
    risk: { ...identity, observedAt: NOW - 8_000, status: "PASS" },
    roundTrip,
    ...overrides,
  };
}

function leg(ammKey, inputMint, outputMint, inAmount, outAmount) {
  return { percent: 100, bps: 10_000, swapInfo: { ammKey, inputMint, outputMint, inAmount, outAmount } };
}

async function roundTrip({ started = NOW - 4_000, returned = "49500000", bridge = false, expires } = {}) {
  let time = started;
  const result = await probeExactRoundTrip({ mint: MINT, pool: POOL, amountRaw: STAKE }, {
    clock: () => time,
    delay: async ms => { time += ms; },
    fetchImpl: async requested => {
      time += 150;
      const { searchParams } = new URL(requested);
      const inputMint = searchParams.get("inputMint");
      const outputMint = searchParams.get("outputMint");
      const inAmount = searchParams.get("amount");
      const buy = inputMint === USDC;
      const otherAmountThreshold = buy ? "1000000000" : returned;
      const outAmount = buy ? "1010000000" : "50000000";
      const intermediate = "450000000";
      const routePlan = !bridge ? [leg(POOL, inputMint, outputMint, inAmount, outAmount)] :
        buy ? [
          leg(OTHER_POOL, USDC, WSOL, inAmount, intermediate),
          leg(POOL, WSOL, MINT, intermediate, outAmount),
        ] : [
          leg(POOL, MINT, WSOL, inAmount, intermediate),
          leg(OTHER_POOL, WSOL, USDC, intermediate, outAmount),
        ];
      return {
        ok: true,
        json: async () => ({
          inputMint, outputMint, inAmount, outAmount, otherAmountThreshold, routePlan,
          swapMode: "ExactIn", transaction: null,
          ...(expires ? { expireAt: new Date(expires).toISOString() } : {}),
        }),
      };
    },
  });
  assert.equal(result.status, "EXACT_ROUND_TRIP_QUOTED");
  return result;
}

function assess(row, now = NOW) {
  return evaluateEntry({ candidate: row, now });
}

test("a fresh early signal and the actual Phase 4 schema pass for direct and exact bridged routes", async () => {
  for (const bridge of [false, true]) {
    const result = assess(candidate(await roundTrip({ bridge })));
    assert.deepEqual(result, {
      ...identity, name: "P=NIS", score: 59, marketQualified: true, action: "ENTRY_ELIGIBLE", reasons: [],
    });
  }
});

test("the verified young pool window still requires fresh exact risk and both quotes", async () => {
  const row = candidate(await roundTrip());
  const {change1hPct, ...market} = row.market;
  const earlyPool = {
    mint: MINT,
    pool: POOL,
    createSignature: "5".repeat(64),
    createSlot: 1,
    createReceivedAt: NOW - 720_000,
    createParsedAt: NOW - 719_000,
    baselineObservedAt: NOW - 690_000,
    baselineReceivedAt: NOW - 689_000,
    changeFromBaselinePct: 35,
  };
  const early = {...market, sourceId: "dexscreener", previousObservedAt: NOW - 370_000, previousReceivedAt: NOW - 369_000, earlyPool};
  assert.equal(assess({...row, market: early}).action, "ENTRY_ELIGIBLE");
  assert.equal(assess({...row, market: early, risk: null}).action, "WATCH");
  assert.equal(assess({...row, market: early, roundTrip: null}).action, "WATCH");
  assert.ok(assess({...row, market: {...early, change1hPct}}).reasons.includes("EARLY_POOL_WINDOW_INVALID"));
  for (const override of [
    {pool: OTHER_POOL},
    {mint: OTHER_POOL},
    {createSignature: "unknown"},
    {baselineReceivedAt: NOW},
    {createReceivedAt: NOW - 3_900_000},
  ]) {
    const result = assess({...row, market: {...early, earlyPool: {...earlyPool, ...override}}});
    assert.equal(result.marketQualified, false);
    assert.ok(result.reasons.includes("EARLY_POOL_WINDOW_INVALID"));
  }
  for (const distance of [300_000, 420_000]) {
    const previousObservedAt = early.observedAt - distance;
    const result = assess({...row, market: {...early, previousObservedAt, previousReceivedAt: previousObservedAt + 1}});
    assert.equal(result.action, "ENTRY_ELIGIBLE");
  }
  for (const distance of [299_999, 420_001]) {
    const previousObservedAt = early.observedAt - distance;
    const result = assess({...row, market: {...early, previousObservedAt, previousReceivedAt: previousObservedAt + 1}});
    assert.ok(result.reasons.includes("EARLY_POOL_WINDOW_INVALID"));
  }
  const tooLate = assess({...row, market: {...early, earlyPool: {...earlyPool, changeFromBaselinePct: 151}}});
  assert.equal(tooLate.action, "WATCH");
  assert.ok(tooLate.reasons.includes("PRICE_ALREADY_EXTENDED"));
});

test("scores a weak or late market without permitting entry and requires a distinct prior window", async () => {
  const row = candidate(await roundTrip());
  const weak = assess({ ...row, market: { ...row.market, change5mPct: 0, buysPrev5m: 0, sellsPrev5m: 0 } });
  assert.equal(weak.action, "WATCH");
  assert.equal(typeof weak.score, "number");
  assert.equal(weak.marketQualified, false);
  assert.deepEqual(weak.reasons, ["PRIOR_WINDOW_TOO_THIN", "ACTIVITY_NOT_ACCELERATING", "PRICE_MOMENTUM_BELOW_MINIMUM"]);
  const late = assess({ ...row, market: { ...row.market, change5mPct: 100 } });
  assert.equal(late.action, "WATCH");
  assert.equal(late.marketQualified, false);
  assert.deepEqual(late.reasons, ["PRICE_ALREADY_EXTENDED"]);
});

test("missing, stale, future and malformed market inputs never receive a fabricated score", async () => {
  const row = candidate(await roundTrip());
  for (const [market, reason] of [
    [undefined, "MARKET_EVIDENCE_MISSING"],
    [{ ...row.market, observedAt: NOW - ENTRY_POLICY.marketMaxAgeMs - 1 }, "MARKET_STALE"],
    [{ ...row.market, observedAt: NOW + 1 }, "MARKET_FROM_FUTURE"],
    [{ ...row.market, buysPrev5m: undefined }, "MARKET_FIELDS_INVALID"],
    [{ ...row.market, sells5m: 0.3 }, "MARKET_FIELDS_INVALID"],
    [{ ...row.market, volume5mUsd: Infinity }, "MARKET_FIELDS_INVALID"],
    [{ ...row.market, buys5m: Number.MAX_SAFE_INTEGER }, "MARKET_FIELDS_INVALID"],
  ]) {
    const result = assess({ ...row, market });
    assert.equal(result.action, "WATCH");
    assert.equal(result.score, null);
    assert.equal(result.marketQualified, false);
    assert.deepEqual(result.reasons, [reason]);
  }
});

test("blocks adverse, exact upstream risk ahead of missing market evidence", async () => {
  const row = candidate(await roundTrip());
  assert.deepEqual(
    assess({ ...row, market: undefined, risk: { ...row.risk, status: "BLOCK" } }),
    {
      ...identity, name: "P=NIS", score: null, marketQualified: false, action: "BLOCK",
      reasons: ["RISK_BLOCKED", "MARKET_EVIDENCE_MISSING"],
    },
  );
  assert.deepEqual(
    assess({ ...row, risk: { ...row.risk, status: "PASS", pool: OTHER_POOL } }).reasons,
    ["RISK_IDENTITY_MISMATCH"],
  );
});

test("unknown, future and stale risk stay in WATCH and cannot be replaced by strong market data", async () => {
  const row = candidate(await roundTrip());
  for (const [risk, reason] of [
    [undefined, "RISK_EVIDENCE_MISSING"],
    [{ ...row.risk, status: "UNKNOWN" }, "RISK_UNKNOWN"],
    [{ ...row.risk, observedAt: NOW + 1 }, "RISK_FROM_FUTURE"],
    [{ ...row.risk, observedAt: 0 }, "RISK_TIME_INVALID"],
    [{ ...row.risk, observedAt: NOW - ENTRY_POLICY.riskMaxAgeMs - 1 }, "RISK_STALE"],
  ]) {
    const result = assess({ ...row, risk });
    assert.equal(result.action, "WATCH");
    assert.equal(result.marketQualified, true);
    assert.deepEqual(result.reasons, [reason]);
  }
});

test("only the independently requested paper amount is eligible", async () => {
  const proof = await roundTrip();
  for (const [amount, action, reason] of [
    [undefined, "WATCH", "REQUESTED_AMOUNT_MISSING"],
    ["050000000", "BLOCK", "REQUESTED_AMOUNT_INVALID"],
    ["18446744073709551616", "BLOCK", "REQUESTED_AMOUNT_INVALID"],
    ["50000001", "BLOCK", "QUOTE_AMOUNT_MISMATCH"],
  ]) {
    const result = assess(candidate(proof, { requestedUsdcRaw: amount }));
    assert.equal(result.action, action);
    assert.deepEqual(result.reasons, [reason]);
  }
  const result = assess(candidate({ status: "BUY_BLOCKED" }));
  assert.equal(result.action, "WATCH");
  assert.deepEqual(result.reasons, ["EXACT_ROUND_TRIP_UNAVAILABLE"]);
});

test("rejects altered quote identity, route, quote source, reverse amount and execution fields", async () => {
  const proof = await roundTrip({ bridge: true });
  for (const [change, reason] of [
    [quote => { quote.pool = OTHER_POOL; }, "QUOTE_IDENTITY_MISMATCH"],
    [quote => { quote.buy.pool_address = OTHER_POOL; }, "QUOTE_IDENTITY_MISMATCH"],
    [quote => { quote.sell.route_pools.reverse(); }, "QUOTE_PROOF_INVALID"],
    [quote => { quote.buy.source += "&taker=wallet"; }, "QUOTE_PROOF_INVALID"],
    [quote => { quote.sell.in_raw = "999999999"; }, "QUOTE_PROOF_INVALID"],
    [quote => { quote.reverse_token_raw = "999999999"; }, "QUOTE_PROOF_INVALID"],
    [quote => { quote.quoted_minimum_delta_usdc_raw = "0"; }, "QUOTE_PROOF_INVALID"],
    [quote => { quote.buy.transaction = "serialized"; }, "QUOTE_PROOF_INVALID"],
  ]) {
    const altered = structuredClone(proof);
    change(altered);
    const result = assess(candidate(altered));
    assert.equal(result.action, "BLOCK");
    assert.deepEqual(result.reasons, [reason]);
  }
});

test("recomputes quote age and expiry at the decision time and rejects hindsight", async () => {
  for (const [proof, reason] of [
    [await roundTrip({ started: NOW - 60_151 }), "QUOTE_STALE"],
    [await roundTrip({ started: NOW + 1 }), "QUOTE_FROM_FUTURE"],
    [await roundTrip({ expires: NOW }), "QUOTE_EXPIRED"],
  ]) {
    const result = assess(candidate(proof));
    assert.equal(result.action, "WATCH");
    assert.deepEqual(result.reasons, [reason]);
  }
  const reversed = await roundTrip();
  reversed.sell.requested_at = reversed.buy.requested_at;
  assert.deepEqual(assess(candidate(reversed)).reasons, ["QUOTE_TIME_INVALID"]);
  const impossibleDate = await roundTrip();
  impossibleDate.started_at = "2026-11-31T12:00:00.000Z";
  assert.deepEqual(assess(candidate(impossibleDate)).reasons, ["QUOTE_TIME_INVALID"]);
  const boundary = await roundTrip({ started: NOW - 60_150 });
  assert.equal(assess(candidate(boundary)).action, "ENTRY_ELIGIBLE");
});

test("computes quoted worst-case round-trip loss with integer bps boundaries", async () => {
  assert.equal(assess(candidate(await roundTrip({ returned: "48500000" }))).action, "ENTRY_ELIGIBLE");
  const result = assess(candidate(await roundTrip({ returned: "48499999" })));
  assert.equal(result.action, "WATCH");
  assert.deepEqual(result.reasons, ["QUOTED_ROUND_TRIP_LOSS_ABOVE_LIMIT"]);
});

test("refuses unsupported or malformed identity and an invalid decision clock", async () => {
  const row = candidate(await roundTrip());
  assert.deepEqual(assess({ ...row, chain: "solana" }).reasons, ["UNSUPPORTED_MARKET_IDENTITY"]);
  assert.deepEqual(assess({ ...row, pool: MINT }).reasons, ["CANDIDATE_IDENTITY_INVALID"]);
  assert.deepEqual(evaluateEntry(null).reasons, ["DECISION_TIME_INVALID"]);
});
