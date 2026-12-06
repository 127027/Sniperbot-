import assert from 'node:assert/strict';
import test from 'node:test';
import {COST_MODEL_POLICY, DEFAULT_COST_SCENARIOS, evaluateHistoricalEvidence, modelCostSensitivity} from './execution-audit.mjs';

const now = Date.parse('2026-12-05T19:55:05.042Z');
const iso = ms => new Date(ms).toISOString();
const identity = {chain: 'solana:mainnet-beta', mint: 'A'.repeat(43), pool: 'B'.repeat(43)};
const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const fx = {rateDate: '2026-12-04', usdPerEur: 1.0801, receivedAt: now - 86_400_000};
const portfolio = {cashCents: 50_000, entriesLastHour: 0, openPositions: []};

function quoteSide({direction, input, output, paid, received, startedAt, receivedAt}) {
  return {
    status: 'EXACT_POOL_QUOTED', reason: null, side: direction, pool_address: identity.pool,
    input_mint: input, output_mint: output, in_raw: paid, min_out_raw: received, out_raw: received,
    source: `https://api.jup.ag/swap/v2/order?${new URLSearchParams({inputMint: input, outputMint: output,
      amount: paid, slippageBps: '100', swapMode: 'ExactIn'})}`,
    route_type: 'DIRECT_EXACT_POOL', route_pools: [identity.pool],
    requested_at: iso(startedAt), received_at: iso(receivedAt), latency_ms: receivedAt - startedAt, expires_at: null,
  };
}

function fixture() {
  const amount = '53896990', returned = '53000000', reverse = '990000';
  const buy = quoteSide({direction: 'BUY', input: usdc, output: identity.mint, paid: amount, received: reverse,
    startedAt: now - 2400, receivedAt: now - 2300});
  const sell = quoteSide({direction: 'SELL', input: identity.mint, output: usdc, paid: reverse, received: returned,
    startedAt: now - 200, receivedAt: now - 100});
  return {
    ...identity, name: 'SYNTHETIC_OFFLINE', classification: 'MEME',
    market: {observedAt: now - 1000, receivedAt: now - 900, previousObservedAt: now - 301_000,
      previousReceivedAt: now - 300_900, sourceId: 'offline-fixture', liquidityUsd: 70_000,
      volume5mUsd: 30_000, buys5m: 40, sells5m: 12, buysPrev5m: 18, sellsPrev5m: 8, change5mPct: 12, change1hPct: 37},
    risk: {...identity, observedAt: now - 800, receivedAt: now - 700, status: 'PASS'},
    roundTrip: {scope: 'WALLETLESS_QUOTE_ONLY', status: 'EXACT_ROUND_TRIP_QUOTED', reason: null,
      mint: identity.mint, pool: identity.pool, requested_usdc_raw: amount, quoted_minimum_return_usdc_raw: returned,
      quoted_minimum_delta_usdc_raw: '-896990', reverse_token_raw: reverse, request_count: 2,
      started_at: buy.requested_at, finished_at: sell.received_at, elapsed_ms: 2300, buy, sell},
    quoteArchive: {kind: 'CONTEMPORANEOUS_ARCHIVE', recordedAt: now - 50, sourceId: 'offline-fixture', recordId: 'fixture-row-1'},
  };
}

function audit(candidate, overrides = {}) {
  return evaluateHistoricalEvidence({now, candidate, portfolio, fx, ...overrides});
}

function assertNoFill(result) {
  assert.equal(result.noTrade, true);
  assert.equal(result.simulatedFills, 0);
  assert.equal(result.paperBookings, 0);
  assert.equal(result.realizedPnlCents, null);
}

test('a complete contemporaneous fixture yields entry-time quote estimates only', () => {
  const result = audit(fixture());
  assert.equal(result.status, 'QUOTE_ESTIMATE_ONLY');
  assert.equal(result.phase5.decision, 'ENTRY_SIGNAL');
  assert.equal(result.quoteEstimate.scope, 'ENTRY_INSTANT_ROUND_TRIP_QUOTE');
  assert.equal(result.quoteEstimate.requestedUsdcRaw, '53896990');
  assert.equal(result.quoteEstimate.quotedMinimumReturnUsdcRaw, '53000000');
  assert.equal(result.quoteEstimate.reverseTokenRaw, '990000');
  assertNoFill(result);
});

test('market-only history reports absent historical risk, quote and FX without manufacturing fills', () => {
  const result = audit({...fixture(), risk: null, roundTrip: null, quoteArchive: null}, {fx: null});
  assert.equal(result.status, 'BLOCKED');
  assert.equal(result.phase5.marketQualified, true);
  assert.equal(result.phase5.decision, 'WATCH');
  assert.ok(result.reasons.includes('HISTORICAL_RISK_MISSING'));
  assert.ok(result.reasons.includes('HISTORICAL_QUOTE_MISSING'));
  assert.ok(result.reasons.includes('HISTORICAL_FX_MISSING'));
  assert.equal(result.quoteEstimate, null);
  assertNoFill(result);
});

test('later-received risk, archive quotes and FX cannot be reused at the historical decision', () => {
  const candidate = fixture();
  candidate.risk.receivedAt = now + 1;
  candidate.risk.status = 'RUG';
  candidate.quoteArchive.recordedAt = now + 1;
  const result = audit(candidate, {fx: {...fx, receivedAt: now + 1}});
  assert.equal(result.status, 'BLOCKED');
  assert.equal(result.quoteEstimate, null);
  assert.ok(result.reasons.includes('HISTORICAL_RISK_NOT_AVAILABLE_AT_DECISION'));
  assert.ok(!result.reasons.includes('HISTORICAL_RISK_ADVERSE'));
  assert.ok(result.reasons.includes('HISTORICAL_QUOTE_NOT_AVAILABLE_AT_DECISION'));
  assert.ok(result.reasons.includes('HISTORICAL_FX_NOT_AVAILABLE_AT_DECISION'));
  assert.equal(result.phase5.observedBuyStatus, null);
});

test('known historical rug and adverse risk are blocked even with qualifying market and quote records', () => {
  for (const [riskFields, issue] of [[{status: 'BLOCK'}, 'HISTORICAL_RISK_ADVERSE'],
    [{status: 'RUG'}, 'HISTORICAL_RISK_ADVERSE'], [{status: 'ADVERSE'}, 'HISTORICAL_RISK_ADVERSE'],
    [{rug: true}, 'HISTORICAL_RISK_ADVERSE'], [{adverse: true}, 'HISTORICAL_RISK_ADVERSE'],
    [{status: 'UNKNOWN'}, 'HISTORICAL_RISK_UNKNOWN'], [{pool: 'other'}, 'HISTORICAL_RISK_IDENTITY_MISMATCH']]) {
    const candidate = fixture();
    candidate.risk = {...candidate.risk, ...riskFields};
    const result = audit(candidate);
    assert.equal(result.status, 'BLOCKED');
    assert.ok(result.reasons.includes(issue));
    assert.equal(result.quoteEstimate, null);
    assertNoFill(result);
  }
});

test('built-after, unarchived, malformed and wrong-pool quotes cannot qualify', () => {
  const postdated = fixture();
  postdated.quoteArchive.recordedAt = now - 200;
  assert.ok(audit(postdated).reasons.includes('HISTORICAL_QUOTE_TIMING_MISSING_OR_INVALID'));

  const unarchived = {...fixture(), quoteArchive: null};
  assert.equal(audit(unarchived).status, 'UNAVAILABLE');
  assert.ok(audit(unarchived).reasons.includes('HISTORICAL_QUOTE_PROVENANCE_MISSING'));

  const malformed = fixture();
  malformed.roundTrip.buy.route_pools = ['C'.repeat(43)];
  assert.equal(audit(malformed).status, 'BLOCKED');
  assert.ok(audit(malformed).reasons.includes('QUOTE_PROOF_INVALID'));

  const wrongPool = fixture();
  wrongPool.roundTrip.status = 'BUY_BLOCKED';
  wrongPool.roundTrip.buy.status = 'WRONG_POOL';
  wrongPool.roundTrip.sell = null;
  const rejected = audit(wrongPool);
  assert.equal(rejected.status, 'BLOCKED');
  assert.ok(rejected.reasons.includes('HISTORICAL_EXACT_POOL_ROUTE_REJECTED'));
  assert.equal(rejected.phase5.observedBuyStatus, 'WRONG_POOL');
  assert.equal(rejected.quoteEstimate, null);
  assertNoFill(rejected);
});

test('an otherwise valid quote stays unqualified under Phase 5 portfolio capacity', () => {
  const result = audit(fixture(), {portfolio: {...portfolio, entriesLastHour: 10}});
  assert.equal(result.status, 'BLOCKED');
  assert.ok(result.reasons.includes('PORTFOLIO_LIMIT'));
  assert.equal(result.quoteEstimate, null);
  assertNoFill(result);
});

function mark(observedAt, priceUsd, overrides = {}) {
  return {...identity, sourceId: 'offline-feed', observedAt, receivedAt: observedAt + 10,
    decisionAt: observedAt + 10, priceUsd, liquidityUsd: 30_000, ...overrides};
}

const entry = mark(now - 300_000, 0.00025);
const exit = mark(now - 1000, 0.0005);
const cost = (overrides = {}) => modelCostSensitivity({now, entry, exit, ...overrides});

test('market-sample arithmetic charges both sides and floors cents in the separate model', () => {
  const result = cost();
  assert.equal(result.status, 'MODEL_ONLY');
  assert.equal(result.stakeCents, 5000);
  assert.equal(result.exitQuoteStatus, 'UNVERIFIED_BY_MARKET_SAMPLES');
  assert.deepEqual(result.fxAssumption, {kind: 'CONSTANT_MODEL_RATE', usdPerEur: 1});
  assert.deepEqual(result.scenarios.map(row => row.modeledNetProceedsCents), [9920, 9772, 8977]);
  assert.deepEqual(result.scenarios.map(row => row.modeledDeltaCents), [4920, 4772, 3977]);
  assertNoFill(result);
  const custom = cost({scenarios: [{name: 'SENSITIVITY', buySlippageBps: 1000, sellSlippageBps: 1000,
    entryFeeCents: 100, exitFeeCents: 100}]});
  assert.equal(custom.scenarios[0].modeledGrossProceedsCents, 8018);
  assert.equal(custom.scenarios[0].modeledNetProceedsCents, 7918);
});

test('exit mark and liquidity gaps stay unresolved, even with an observable entry price', () => {
  for (const [overrides, reason] of [[{exit: null}, 'EXIT_SAMPLE_MISSING'],
    [{exit: {...exit, priceUsd: null}}, 'EXIT_PRICE_MISSING_OR_INVALID'],
    [{exit: {...exit, liquidityUsd: null}}, 'EXIT_LIQUIDITY_MISSING_OR_INVALID'],
    [{entry: {...entry, liquidityUsd: null}}, 'ENTRY_LIQUIDITY_MISSING_OR_INVALID']]) {
    const result = cost(overrides);
    assert.equal(result.status, 'UNAVAILABLE');
    assert.equal(result.reason, reason);
    assert.deepEqual(result.scenarios, []);
    assertNoFill(result);
  }
});

test('the model rejects mixed providers, pools, future receipts, old marks and identical time samples', () => {
  const cases = [
    [{...exit, sourceId: 'other'}, 'EXACT_SERIES_MISMATCH'], [{...exit, pool: 'other'}, 'EXACT_SERIES_MISMATCH'],
    [{...exit, receivedAt: exit.decisionAt + 1}, 'EXIT_SAMPLE_NOT_AVAILABLE_AT_DECISION'],
    [{...exit, decisionAt: now + 1}, 'EXIT_SAMPLE_NOT_AVAILABLE_AT_DECISION'],
    [{...exit, observedAt: exit.decisionAt - COST_MODEL_POLICY.maxSampleAgeMs - 1}, 'EXIT_SAMPLE_STALE_AT_DECISION'],
    [entry, 'SAMPLES_OUT_OF_ORDER'],
  ];
  for (const [mark, reason] of cases) assert.equal(cost({exit: mark}).reason, reason);
  assert.equal(cost({exit: {...exit, receivedAt: now, decisionAt: now}}).status, 'MODEL_ONLY');
});

test('observational bounds include the 21-day, 50 EUR and liquidity caps', () => {
  const expiredEntry = mark(exit.observedAt - COST_MODEL_POLICY.maxHoldMs - COST_MODEL_POLICY.maxExitMarkDelayMs, entry.priceUsd);
  assert.equal(cost({entry: expiredEntry}).status, 'MODEL_ONLY');
  assert.equal(cost({entry: mark(expiredEntry.observedAt - 1, entry.priceUsd)}).reason, 'MODEL_HOLD_LIMIT_EXCEEDED');
  assert.equal(cost({stakeCents: 5001}).reason, 'MODEL_INPUT_INVALID');
  assert.equal(cost({entry: {...entry, liquidityUsd: 24_999.99}}).reason, 'ENTRY_LIQUIDITY_BELOW_MINIMUM');
  const capEntry = {...entry, priceUsd: 0.1, liquidityUsd: 25_000};
  const capExit = {...exit, priceUsd: 0.5, liquidityUsd: 25_000};
  assert.equal(cost({entry: capEntry, exit: capExit}).status, 'MODEL_ONLY');
  assert.equal(cost({entry: capEntry, exit: {...capExit, priceUsd: 0.50001}}).reason, 'EXIT_NOTIONAL_ABOVE_LIQUIDITY_CAP');
  assert.equal(cost({entry: capEntry, exit: capExit, usdPerEur: 1.08}).reason, 'EXIT_NOTIONAL_ABOVE_LIQUIDITY_CAP');
});

test('tiny scientific-notation marks and valid severe losses remain explicitly hypothetical', () => {
  const result = cost({entry: {...entry, priceUsd: 1e-8}, exit: {...exit, priceUsd: 1e-12},
    scenarios: [DEFAULT_COST_SCENARIOS[1]]});
  assert.equal(result.status, 'MODEL_ONLY');
  assert.equal(result.scenarios[0].modeledGrossProceedsCents, 0);
  assert.equal(result.scenarios[0].modeledNetProceedsCents, 0);
  assert.equal(result.scenarios[0].modeledDeltaCents, -5000);
  assertNoFill(result);
  const bad = {...DEFAULT_COST_SCENARIOS[0], sellSlippageBps: 10_000};
  assert.equal(cost({scenarios: [bad]}).reason, 'MODEL_SCENARIOS_INVALID');
});
