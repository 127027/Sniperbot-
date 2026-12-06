import assert from 'node:assert/strict';
import test from 'node:test';
import {PaperQuoteEvidence} from '../src/adapters/paper-quote-evidence.mjs';
import {StrategyPaperProof} from '../src/runtime/strategy-paper-proof.mjs';
import {evaluateTopTen} from '../research/strategy-2026/a02-top10/top10.mjs';
import {evaluateExit} from '../research/strategy-2026/a02-top10/exit-signals.mjs';

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const WSOL = 'So11111111111111111111111111111111111111112';
const MINT = 'A'.repeat(43), POOL = 'B'.repeat(43), CHAIN = 'solana:mainnet-beta';
const BRIDGE = 'C'.repeat(43);
const start = Date.parse('2026-12-05T19:55:05.042Z');
const iso = ms => new Date(ms).toISOString();
const identity = {asset_id: `${CHAIN}:${MINT}`, chain_id: CHAIN, contract_address: MINT, pool_address: POOL};

function signal(action = 'BUY', overrides = {}) {
  const run = 'local-strategy-offline-proof-1';
  return {...identity, action, rank: action === 'BUY' ? 1 : null,
    run_id: run, cycle_id: 'strategy-offline-cycle', signal_id: `${run}:${identity.asset_id}:${action}`,
    mode: 'PAPER_ONLY', authority: 'LOCAL_STRATEGY', no_trade: true,
    status: 'CONDITIONAL_LOCAL_STRATEGY_SIGNAL', execution_status: 'PAPER_SIMULATION_ONLY',
    generated_at: iso(start), expires_at: iso(start + 90_000), ...overrides};
}

function fixture({authority = null, coverage = true, changeQuote, netSell = '53000000', bridgeRoute = false,
  allowWsolBridge = false} = {}) {
  let time = start;
  const calls = [];
  const clock = () => time;
  const solanaAdapter = {
    async getClassicMintProof(mint) {
      assert.equal(mint, MINT);
      calls.push({type: 'mint'});
      time += 15;
      return {status: 'VERIFIED_CLASSIC_SPL', owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
        mint_authority: authority, freeze_authority: null, supply_raw: '1000000', decimals: 6, checked_at: iso(time)};
    },
    async getHolders(mint) {
      assert.equal(mint, MINT);
      calls.push({type: 'holders'});
      time += 25;
      return {status: 'SUPPORTED', coverage_contract: 'HELIUS_EMPTY_PAGE_RECONCILED_V1', coverage_status: 'COMPLETE',
        coverage_complete: coverage, pagination_end_observed: true, supply_reconciled: true, risk_input_status: 'AVAILABLE',
        data_fields: {concentration: 'SUPPORTED'}, missing_owner_count: 0, missing_amount_count: 0, missing_address_count: 0,
        duplicate_account_count: 0, conflicting_account_count: 0, coverage_reasons: [], accounted_supply_raw: '1000000',
        max_owner_share_observed_pct: 10, top_10_owner_share_observed_pct: 50, checked_at: iso(time)};
    },
  };
  const fetchImpl = async (target, options) => {
    const url = new URL(target);
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.equal(url.searchParams.has('taker'), false);
    const fx = url.hostname === 'api.frankfurter.dev';
    calls.push({type: fx ? 'fx' : 'quote', requested: time, url});
    time += fx ? 5 : 10;
    return {ok: true, json: async () => {
      time += fx ? 1 : 7;
      if (fx) return {base: 'EUR', rates: {USD: 1.0801}, date: '2026-12-05'};
      const inputMint = url.searchParams.get('inputMint'), outputMint = url.searchParams.get('outputMint');
      const inAmount = url.searchParams.get('amount'), isBuy = inputMint === USDC;
      const outAmount = isBuy ? '1000000' : netSell, otherAmountThreshold = isBuy ? '990000' : netSell;
      const step = (ammKey, from, to, input, output) => ({percent: 100, bps: 10_000,
        swapInfo: {ammKey, inputMint: from, outputMint: to, inAmount: input, outAmount: output}});
      const routePlan = bridgeRoute ? [step(isBuy ? BRIDGE : POOL, inputMint, WSOL, inAmount, '1200000'),
        step(isBuy ? POOL : BRIDGE, WSOL, outputMint, '1200000', outAmount)] :
        [step(POOL, inputMint, outputMint, inAmount, outAmount)];
      const body = {inputMint, outputMint, inAmount, outAmount, otherAmountThreshold, swapMode: 'ExactIn',
        routePlan};
      changeQuote?.(body, isBuy);
      return body;
    }};
  };
  const evidence = new PaperQuoteEvidence({solanaAdapter, fetchImpl, clock, jupiterKey: null, allowWsolBridge,
    delay: async ms => { time += ms; }});
  return {bridge: new StrategyPaperProof({evidence, clock}), evidence, clock, calls};
}

test('one verified provider collection yields Phase 5 BUY and matching EUR ledger proof', async () => {
  const {bridge, clock, calls} = fixture();
  const collected = await bridge.collect({signal: signal()});
  assert.deepEqual(calls.map(call => call.type), ['mint', 'holders', 'fx', 'quote', 'quote']);
  assert.equal(collected.quote.scope, 'CLASSIC_SPL_EXACT_POOL_QUOTE_ONLY');
  assert.equal(collected.phase5Risk.status, 'PASS');
  assert.equal(collected.phase5Risk.observedAt, start + 15);
  assert.equal(collected.phase5Risk.receivedAt, start + 40);
  assert.equal(collected.phase5Sell, null);
  assert.equal(collected.roundTrip.buy.requested_at, iso(calls[3].requested));
  assert.equal(collected.roundTrip.buy.received_at, iso(calls[3].requested + 17));
  assert.equal(collected.roundTrip.sell.requested_at, iso(calls[4].requested));
  assert.equal(collected.roundTrip.sell.received_at, iso(calls[4].requested + 17));
  assert.equal(collected.roundTrip.elapsed_ms, 2234);
  assert.equal(collected.roundTrip.buy.min_out_raw, collected.quote.quantity_raw);
  assert.equal(calls[4].url.searchParams.get('amount'), '990000');
  assert.deepEqual(collected.roundTrip.sell.route_pools, [POOL]);

  const market = {sourceId: 'offline-collector', observedAt: start - 1000, receivedAt: start - 900,
    previousObservedAt: start - 301_000, previousReceivedAt: start - 300_900,
    liquidityUsd: 70_000, volume5mUsd: 30_000, buys5m: 40, sells5m: 12, buysPrev5m: 18, sellsPrev5m: 8,
    change5mPct: 12, change1hPct: 37};
  const review = evaluateTopTen({now: clock(), inputKind: 'OBSERVATION', fx: collected.fx,
    portfolio: {cashCents: 50_000, openPositions: [], entriesLastHour: 0}, candidates: [
      {chain: CHAIN, mint: MINT, pool: POOL, market, classification: 'MEME', roundTrip: collected.roundTrip, risk: collected.phase5Risk},
    ]});
  assert.equal(review.signals.length, 1);
  assert.equal(review.top10[0].decision, 'ENTRY_SIGNAL');
  assert.equal(review.paperBookings, 0);
});

test('fresh SELL proof binds the full local position and supports a pure Phase 5 exit decision', async () => {
  const {bridge, clock, calls} = fixture({netSell: '41000000'});
  const position = {...identity, entry_authority: 'LOCAL_STRATEGY', quantity_raw: '990000'};
  const collected = await bridge.collect({signal: signal('SELL'), position});
  assert.deepEqual(calls.map(call => call.type), ['fx', 'quote']);
  assert.equal(calls[1].url.searchParams.get('amount'), position.quantity_raw);
  assert.equal(collected.roundTrip, null);
  assert.equal(collected.risk, null);
  assert.equal(collected.phase5Risk, null);
  assert.equal(collected.phase5Sell.observedAt, Date.parse(collected.quote.retrieved_at));
  assert.equal(collected.phase5Sell.netProceedsCents, collected.quote.net_exit_cents);
  const decision = evaluateExit({now: clock(), position: {chain: CHAIN, mint: MINT, pool: POOL, quantityRaw: position.quantity_raw,
    openedAt: start - 1000, entryCents: 5000, peakNetReturnBps: 0}, sell: collected.phase5Sell});
  assert.equal(decision.reason, 'HARD_STOP');
  assert.equal(decision.filled, false);
});

test('wrong authority, wrong position and future or expired intents make no provider calls', async () => {
  const {bridge, calls} = fixture();
  for (const overrides of [{authority: 'DOT_5'}, {mode: 'LIVE'}, {no_trade: false},
    {generated_at: iso(start + 1)}, {expires_at: iso(start)}, {expires_at: iso(start + 90_001)}]) {
    await assert.rejects(bridge.collect({signal: signal('BUY', overrides)}), {code: 'LOCAL_STRATEGY_SIGNAL_INVALID'});
  }
  await assert.rejects(bridge.collect({signal: signal('SELL'), position: {...identity, pool_address: MINT, quantity_raw: '990000'}}),
    {code: 'LOCAL_STRATEGY_EXACT_POSITION_REQUIRED'});
  await assert.rejects(bridge.collect({signal: signal('SELL'), position: {...identity, entry_authority: 'DOT_5', quantity_raw: '990000'}}),
    {code: 'LOCAL_STRATEGY_EXACT_POSITION_REQUIRED'});
  assert.deepEqual(calls, []);
});

test('active mint authority and incomplete holder supply proof remain blocked before quotes', async () => {
  const active = fixture({authority: MINT});
  await assert.rejects(active.bridge.collect({signal: signal()}), {code: 'CLASSIC_SPL_AUTHORITY_PROOF_REQUIRED'});
  assert.deepEqual(active.calls.map(call => call.type), ['mint']);
  const incomplete = fixture({coverage: false});
  await assert.rejects(incomplete.bridge.collect({signal: signal()}), {code: 'FULL_HOLDER_PROOF_OR_CONCENTRATION_LIMIT'});
  assert.deepEqual(incomplete.calls.map(call => call.type), ['mint', 'holders']);
});

test('an alternate pool, split direct route, executable payload and expired quote are rejected', async () => {
  const cases = [
    [body => { body.routePlan[0].swapInfo.ammKey = 'C'.repeat(43); }, 'EXACT_POOL_QUOTE_UNAVAILABLE'],
    [body => { body.routePlan = [null]; }, 'EXACT_POOL_QUOTE_UNAVAILABLE'],
    [body => { body.routePlan[0].bps = 5000; }, 'EXACT_POOL_QUOTE_UNAVAILABLE'],
    [body => { body.taker = 'wallet-field'; }, 'EXACT_POOL_QUOTE_UNAVAILABLE'],
    [body => { body.swapTransaction = 'execution-field'; }, 'EXACT_POOL_QUOTE_UNAVAILABLE'],
    [body => { body.expireAt = iso(start); }, 'QUOTE_EXPIRED'],
  ];
  for (const [changeQuote, code] of cases) {
    const {bridge, calls} = fixture({changeQuote});
    await assert.rejects(bridge.collect({signal: signal()}), {code});
    assert.equal(calls.filter(call => call.type === 'quote').length, 1);
  }
});

test('trusted proof is collected before an independently checked strict Phase 5 cost ceiling', async () => {
  const {bridge} = fixture({netSell: '51000000'});
  const result = await bridge.collect({signal: signal()});
  assert.ok(BigInt(result.roundTrip.quoted_minimum_delta_usdc_raw) < 0n);
  const now = Date.parse(result.roundTrip.finished_at);
  const assessed = evaluateTopTen({now, inputKind: 'OBSERVATION', fx: result.fx,
    portfolio: {cashCents: 50_000, entriesLastHour: 0, openPositions: []}, candidates: [
      {chain: CHAIN, mint: MINT, pool: POOL, classification: 'MEME', roundTrip: result.roundTrip, risk: result.phase5Risk},
    ]});
  assert.equal(assessed.signals.length, 0);
  assert.ok(assessed.excluded[0].reasons.includes('QUOTED_ROUND_TRIP_LOSS_ABOVE_LIMIT'));
});

test('opted-in strategy supports the same unsplit exact WSOL-bridged BUY and SELL quantities', async () => {
  const {bridge, clock, calls} = fixture({bridgeRoute: true, allowWsolBridge: true});
  const result = await bridge.collect({signal: signal()});
  assert.deepEqual(calls.map(call => call.type), ['mint', 'holders', 'fx', 'quote', 'quote']);
  assert.equal(result.roundTrip.buy.route_type, 'WSOL_BRIDGE_EXACT_POOL');
  assert.deepEqual(result.roundTrip.buy.route_pools, [BRIDGE, POOL]);
  assert.deepEqual(result.roundTrip.sell.route_pools, [POOL, BRIDGE]);
  assert.equal(calls[4].url.searchParams.get('amount'), result.roundTrip.buy.min_out_raw);
  const market = {sourceId: 'offline-collector', observedAt: start - 1000, receivedAt: start - 900,
    previousObservedAt: start - 301_000, previousReceivedAt: start - 300_900,
    liquidityUsd: 70_000, volume5mUsd: 30_000, buys5m: 40, sells5m: 12, buysPrev5m: 18, sellsPrev5m: 8,
    change5mPct: 12, change1hPct: 37};
  const review = evaluateTopTen({now: clock(), inputKind: 'OBSERVATION', fx: result.fx,
    portfolio: {cashCents: 50_000, openPositions: [], entriesLastHour: 0}, candidates: [
      {chain: CHAIN, mint: MINT, pool: POOL, market, classification: 'MEME', roundTrip: result.roundTrip, risk: result.phase5Risk},
    ]});
  assert.equal(review.signals[0].pool, POOL);

  const exit = fixture({bridgeRoute: true, allowWsolBridge: true});
  const sell = await exit.bridge.collect({signal: signal('SELL'),
    position: {...identity, entry_authority: 'LOCAL_STRATEGY', quantity_raw: '990000'}});
  assert.deepEqual(exit.calls.map(call => call.type), ['fx', 'quote']);
  assert.deepEqual(sell.proof.sell.route_pools, [POOL, BRIDGE]);
  assert.equal(sell.phase5Sell.quantityRaw, '990000');
});

test('legacy direct-only behavior is preserved even if an instance enables the strategy bridge', async () => {
  const legacy = fixture({bridgeRoute: true});
  await assert.rejects(legacy.bridge.collect({signal: signal()}), {code: 'EXACT_POOL_QUOTE_UNAVAILABLE'});
  const opted = fixture({bridgeRoute: true, allowWsolBridge: true});
  await assert.rejects(opted.evidence.collect({...signal(), authority: 'DOT_5'}), {code: 'EXACT_POOL_QUOTE_UNAVAILABLE'});
  assert.equal(opted.calls.filter(call => call.type === 'quote').length, 1);
});

test('strategy bridge rejects partial, mismatched and repeated legs and the wrong token-side pool', async () => {
  const invalidRoutes = [
    steps => { steps[0].percent = 95; },
    steps => { delete steps[1].percent; delete steps[1].bps; },
    steps => { steps[1].swapInfo.inAmount = '1200001'; },
    steps => { steps[0].swapInfo.ammKey = POOL; },
    steps => { steps[0].swapInfo.ammKey = POOL; steps[1].swapInfo.ammKey = BRIDGE; },
    steps => { steps[1].swapInfo.inputMint = USDC; },
    steps => { steps.push(steps[0]); },
  ];
  for (const change of invalidRoutes) {
    const {bridge, calls} = fixture({bridgeRoute: true, allowWsolBridge: true, changeQuote: body => change(body.routePlan)});
    await assert.rejects(bridge.collect({signal: signal()}), {code: 'EXACT_POOL_QUOTE_UNAVAILABLE'});
    assert.equal(calls.filter(call => call.type === 'quote').length, 1);
  }
  const invalidSell = fixture({bridgeRoute: true, allowWsolBridge: true, changeQuote: (body, isBuy) => {
    if (!isBuy) [body.routePlan[0].swapInfo.ammKey, body.routePlan[1].swapInfo.ammKey] = [BRIDGE, POOL];
  }});
  await assert.rejects(invalidSell.bridge.collect({signal: signal()}), {code: 'EXACT_POOL_QUOTE_UNAVAILABLE'});
  assert.equal(invalidSell.calls.filter(call => call.type === 'quote').length, 2);
});
