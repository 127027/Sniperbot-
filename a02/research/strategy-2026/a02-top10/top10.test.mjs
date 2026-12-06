import assert from 'node:assert/strict';
import test from 'node:test';
import {evaluateTopTen, TOP10_POLICY} from './top10.mjs';

const now = Date.parse('2026-12-05T19:55:05.042Z');
const chain = 'solana:mainnet-beta';
const usdc = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const fx = {rateDate: '2026-12-04', usdPerEur: 1.0801};
const amount = '53896990';
const returnAmount = '53000000';
const ids = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const iso = value => new Date(value).toISOString();

function quoteSide({direction, pool, input, output, paid, received, startedAt, receivedAt}) {
  return {
    status: 'EXACT_POOL_QUOTED', reason: null, side: direction, pool_address: pool,
    input_mint: input, output_mint: output, in_raw: paid, min_out_raw: received, out_raw: received,
    source: `https://api.jup.ag/swap/v2/order?${new URLSearchParams({inputMint: input, outputMint: output, amount: paid, slippageBps: '100', swapMode: 'ExactIn'})}`,
    route_type: 'DIRECT_EXACT_POOL', route_pools: [pool],
    requested_at: iso(startedAt), received_at: iso(receivedAt), latency_ms: receivedAt - startedAt, expires_at: null,
  };
}

function candidate(index, liquidityUsd = 70_000) {
  const mint = ids[index].repeat(43), pool = ids[index + 19].repeat(43);
  const buy = quoteSide({direction: 'BUY', pool, input: usdc, output: mint, paid: amount, received: '990000', startedAt: now - 2400, receivedAt: now - 2300});
  const sell = quoteSide({direction: 'SELL', pool, input: mint, output: usdc, paid: '990000', received: returnAmount, startedAt: now - 100, receivedAt: now});
  return {
    chain, mint, pool, name: `SYNTHETIC_${index}`, classification: 'MEME',
    market: {observedAt: now - 1000, receivedAt: now - 900, previousObservedAt: now - 301_000,
      previousReceivedAt: now - 300_900, sourceId: 'offline-fixture', liquidityUsd,
      volume5mUsd: 30_000, buys5m: 40, sells5m: 12, buysPrev5m: 18, sellsPrev5m: 8, change5mPct: 12, change1hPct: 37},
    risk: {chain, mint, pool, observedAt: now - 200, status: 'PASS'},
    roundTrip: {scope: 'WALLETLESS_QUOTE_ONLY', status: 'EXACT_ROUND_TRIP_QUOTED', reason: null,
      mint, pool, requested_usdc_raw: amount, quoted_minimum_return_usdc_raw: returnAmount,
      quoted_minimum_delta_usdc_raw: '-896990', reverse_token_raw: '990000', request_count: 2,
      started_at: buy.requested_at, finished_at: sell.received_at, elapsed_ms: 2400, buy, sell},
  };
}

function position(index) {
  const {mint, pool} = candidate(index);
  return {chain, mint, pool, openedAt: now - 3600_000, entryCents: 5000, peakNetReturnBps: 0, quantityRaw: '990000'};
}

function evaluate(candidates, overrides = {}) {
  return evaluateTopTen({now, inputKind: 'SCENARIO', candidates, fx,
    portfolio: {cashCents: TOP10_POLICY.startingCashCents, entriesLastHour: 0, openPositions: []}, ...overrides});
}

test('ranks viable assets deterministically, caps the list and proposes at most ten simulated entries', () => {
  const candidates = Array.from({length: 12}, (_, index) => candidate(index, 50_000 + 4000 * index));
  const result = evaluate(candidates);
  assert.deepEqual(evaluate([...candidates].reverse()).top10, result.top10);
  assert.equal(result.rankedAssetCount, 12);
  assert.equal(result.top10.length, 10);
  assert.equal(result.top10[0].name, 'SYNTHETIC_11');
  assert.equal(result.signals.length, 10);
  assert.ok(result.signals.every(row => row.stakeCents === 5000));
  assert.equal(result.requestedUsdcRaw, amount);
  assert.equal(result.mode, 'PAPER_ONLY');
  assert.equal(result.paperBookings, 0);
});

test('leaves a short watch list for missing proof and suppresses weak or overheated rows', () => {
  const noQuote = {...candidate(0), roundTrip: null};
  const noClassification = {...candidate(1), classification: null};
  const hot = candidate(2);
  hot.market.change5mPct = 100;
  const noPoint = {...candidate(3), market: null};
  const result = evaluate([noQuote, noClassification, hot, noPoint]);
  assert.equal(result.top10.length, 2);
  assert.equal(result.signals.length, 0);
  assert.ok(result.top10.every(row => row.decision === 'WATCH'));
  assert.ok(result.excluded.some(row => row.reasons.includes('PRICE_ALREADY_EXTENDED')));
  assert.ok(result.excluded.some(row => row.reasons.includes('MARKET_EVIDENCE_MISSING')));
});

test('chooses a single pool per token and treats duplicate or adverse inputs conservatively', () => {
  const admissible = candidate(0);
  const alternative = {...admissible, pool: candidate(1).pool, risk: null, roundTrip: null};
  assert.deepEqual(evaluate([alternative, admissible]).top10.map(row => row.pool), [admissible.pool]);
  const blocked = {...alternative, risk: {chain, mint: alternative.mint, pool: alternative.pool, observedAt: now, status: 'BLOCK'}};
  assert.equal(evaluate([admissible, blocked]).top10.length, 0);
  assert.ok(evaluate([admissible, blocked]).excluded.some(row => row.reasons.includes('ASSET_RISK_BLOCKED')));
  assert.ok(evaluate([admissible, admissible]).excluded.every(row => row.reasons.includes('DUPLICATE_POOL_INPUT')));
});

test('enforces capital, hourly and positions independently without reusing prospective exit proceeds', () => {
  const open = position(0);
  const portfolio = {cashCents: 9999, entriesLastHour: 8, openPositions: [open]};
  const exactSell = {...open, exactPool: true, observedAt: now, netProceedsCents: 3800};
  const result = evaluate([candidate(0), candidate(1), candidate(2)], {portfolio, exitQuotes: [exactSell]});
  assert.equal(result.slots, 1);
  assert.equal(result.signals.length, 1);
  assert.equal(result.exits[0].status, 'EXIT');
  assert.equal(result.exits[0].filled, false);
  assert.ok(result.excluded.some(row => row.reasons.includes('ALREADY_OPEN')));
  const full = {cashCents: 50_000, entriesLastHour: 0, openPositions: Array.from({length: 10}, (_, index) => position(index))};
  assert.equal(evaluate([candidate(11)], {portfolio: full}).signals.length, 0);
  assert.equal(evaluate([candidate(11)], {portfolio: {...full, openPositions: [], entriesLastHour: 10}}).signals.length, 0);
});

test('reduces unsupported FX and future or overlapping market receipts to non-entry outcomes', () => {
  const row = candidate(0);
  assert.equal(evaluate([row], {fx: {...fx, rateDate: '2026-12-06'}}).signals.length, 0);
  row.market.previousObservedAt = row.market.observedAt - 299_000;
  assert.equal(evaluate([row]).top10.length, 0);
  assert.ok(evaluate([row]).excluded[0].reasons.includes('MARKET_WINDOWS_NOT_DISJOINT_OR_NOT_AVAILABLE'));
  row.market.previousObservedAt = row.market.observedAt - 300_000;
  row.market.receivedAt = now + 1;
  assert.equal(evaluate([row]).signals.length, 0);
});

test('does not select an arbitrary sell quote when two arrive for the same pool', () => {
  const open = position(0);
  const sell = {...open, exactPool: true, observedAt: now, netProceedsCents: 3800};
  const portfolio = {cashCents: 0, entriesLastHour: 0, openPositions: [open]};
  const result = evaluate([], {portfolio, exitQuotes: [sell, {...sell, netProceedsCents: 5800}]});
  assert.equal(result.exits[0].status, 'MONITOR_GAP');
  assert.equal(result.exits[0].quoteIssue, 'DUPLICATE_SELL_QUOTES');
  assert.equal(result.exits[0].positionState, 'OPEN');
});
