import assert from 'node:assert/strict';
import test from 'node:test';
import {probeExactRoundTrip} from './quote-probe.mjs';

const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const WSOL = 'So11111111111111111111111111111111111111112';
const MINT = '8qaUqpEvLPLL7Yy8Qrh9U3Bm2XfQgaHRRSc3iDe7pump';
const POOL = 'HDdRBMyVg8BXH8Zwz3EYLhsBfssS3RDncM16xa16bypB';
const BRIDGE = 'B'.repeat(43);
const OTHER = 'C'.repeat(43);
const START = Date.parse('2026-12-05T19:24:56.000Z');
const input = {mint: MINT, pool: POOL, amountRaw: '55000000'};

function transport(payloads, {networkMs = [20, 30], delayMs = 2200} = {}) {
  let time = START;
  const calls = [];
  const pauses = [];
  return {
    calls,
    pauses,
    options: {
      clock: () => time,
      delay: async ms => { pauses.push(ms); time += delayMs; },
      fetchImpl: async (target, options) => {
        const index = calls.length;
        const url = new URL(target);
        calls.push({url, options});
        time += networkMs[index] ?? 0;
        const reply = payloads[index];
        if (reply instanceof Error) throw reply;
        if (typeof reply === 'number') return {ok: false, status: reply};
        return {ok: true, json: async () => reply(url.searchParams)};
      },
    },
  };
}

function leg(ammKey, inputMint, outputMint, inAmount, outAmount, weight = {percent: 100, bps: 10_000}) {
  return {swapInfo: {ammKey, inputMint, outputMint, inAmount, outAmount}, ...weight};
}

function quote(query, {bridge = false, tokenPool = POOL, changes = {}} = {}) {
  const inputMint = query.get('inputMint');
  const outputMint = query.get('outputMint');
  const inAmount = query.get('amount');
  const buy = inputMint === USDC;
  const outAmount = buy ? '1000000' : '51000000';
  const otherAmountThreshold = buy ? '990000' : '50490000';
  const bridgeRaw = '90000';
  let routePlan;
  if (!bridge) routePlan = [leg(tokenPool, inputMint, outputMint, inAmount, outAmount)];
  else if (buy) routePlan = [leg(BRIDGE, USDC, WSOL, inAmount, bridgeRaw), leg(tokenPool, WSOL, MINT, bridgeRaw, outAmount)];
  else routePlan = [leg(tokenPool, MINT, WSOL, inAmount, bridgeRaw), leg(BRIDGE, WSOL, USDC, bridgeRaw, outAmount)];
  return {inputMint, outputMint, inAmount, outAmount, otherAmountThreshold, swapMode: 'ExactIn',
    routePlan, taker: null, transaction: null, requestId: 'offline-fixture', ...changes};
}

test('quotes both exact WSOL-bridged sides walletlessly and sizes the reverse by the minimum BUY output', async () => {
  const bridgeQuote = query => quote(query, {bridge: true});
  const {calls, pauses, options} = transport([bridgeQuote, bridgeQuote]);
  const result = await probeExactRoundTrip(input, options);
  assert.equal(result.status, 'EXACT_ROUND_TRIP_QUOTED');
  assert.equal(result.scope, 'WALLETLESS_QUOTE_ONLY');
  assert.equal(result.request_count, 2);
  assert.equal(result.requested_usdc_raw, '55000000');
  assert.equal(result.reverse_token_raw, '990000');
  assert.equal(result.quoted_minimum_return_usdc_raw, '50490000');
  assert.equal(result.quoted_minimum_delta_usdc_raw, '-4510000');
  assert.equal(result.buy.route_type, 'WSOL_BRIDGE_EXACT_POOL');
  assert.deepEqual(result.buy.route_pools, [BRIDGE, POOL]);
  assert.deepEqual(result.sell.route_pools, [POOL, BRIDGE]);
  assert.equal(result.buy.latency_ms, 20);
  assert.equal(result.sell.latency_ms, 30);
  assert.equal(result.buy.quote_age_ms, 2230);
  assert.equal(result.sell.quote_age_ms, 0);
  assert.equal(result.elapsed_ms, 2250);
  assert.deepEqual(pauses, [2200]);
  assert.equal(calls[0].url.searchParams.get('amount'), '55000000');
  assert.equal(calls[1].url.searchParams.get('amount'), '990000');
  assert.equal(calls[1].url.searchParams.get('inputMint'), MINT);
  assert.equal(calls[1].url.searchParams.get('outputMint'), USDC);
  for (const {url, options: request} of calls) {
    assert.equal(url.origin + url.pathname, 'https://api.jup.ag/swap/v2/order');
    assert.deepEqual([...url.searchParams.keys()].sort(), ['amount', 'inputMint', 'outputMint', 'slippageBps', 'swapMode']);
    assert.equal(url.searchParams.get('swapMode'), 'ExactIn');
    assert.equal(request.method, 'GET');
    assert.equal(request.redirect, 'error');
    assert.deepEqual(request.headers, {accept: 'application/json'});
    assert.equal(request.body, undefined);
  }
});

test('accepts a legacy direct exact route with absent allocation fields', async () => {
  const direct = query => {
    const output = quote(query);
    output.routePlan = output.routePlan.map(step => ({swapInfo: step.swapInfo}));
    return output;
  };
  const {options} = transport([direct, direct]);
  const result = await probeExactRoundTrip(input, options);
  assert.equal(result.status, 'EXACT_ROUND_TRIP_QUOTED');
  assert.equal(result.buy.route_type, 'DIRECT_EXACT_POOL');
  assert.deepEqual(result.sell.route_pools, [POOL]);
});

test('distinguishes known split weights, the wrong targeted pool and unavailable quote responses', async () => {
  const split = query => {
    const output = quote(query, {bridge: true});
    output.routePlan[0].bps = 5000;
    return output;
  };
  const wrong = query => quote(query, {bridge: true, tokenPool: OTHER});
  const missing = query => quote(query, {changes: {routePlan: []}});
  for (const [fixture, sideStatus] of [[split, 'SPLIT_ROUTE'], [wrong, 'WRONG_POOL'], [missing, 'QUOTE_UNAVAILABLE']]) {
    const {calls, options} = transport([fixture]);
    const result = await probeExactRoundTrip(input, options);
    assert.equal(result.status, 'BUY_BLOCKED');
    assert.equal(result.buy.status, sideStatus);
    assert.equal(result.sell, null);
    assert.equal(result.quoted_minimum_return_usdc_raw, null);
    assert.equal(calls.length, 1);
  }
});

test('rejects a WSOL bridge with a broken amount chain, reused pool or absent full-leg weight', async () => {
  const changes = [
    steps => { steps[1].swapInfo.inAmount = '90001'; },
    steps => { steps[0].swapInfo.ammKey = POOL; },
    steps => { delete steps[1].percent; delete steps[1].bps; },
    steps => { steps[0].swapInfo.outputMint = OTHER; steps[1].swapInfo.inputMint = OTHER; },
  ];
  for (const change of changes) {
    const {options} = transport([query => {
      const output = quote(query, {bridge: true});
      change(output.routePlan);
      return output;
    }]);
    const result = await probeExactRoundTrip(input, options);
    assert.equal(result.status, 'BUY_BLOCKED');
    assert.equal(result.buy.status, 'QUOTE_UNAVAILABLE');
  }
});

test('SELL must prove the token leg uses the target pool; auxiliary WSOL leg cannot substitute', async () => {
  const buy = query => quote(query, {bridge: true});
  const sell = query => {
    const output = quote(query, {bridge: true, tokenPool: OTHER});
    output.routePlan[1].swapInfo.ammKey = POOL;
    return output;
  };
  const {options} = transport([buy, sell]);
  const result = await probeExactRoundTrip(input, options);
  assert.equal(result.status, 'SELL_BLOCKED');
  assert.equal(result.sell.status, 'WRONG_POOL');
  assert.equal(result.request_count, 2);
  assert.equal(result.quoted_minimum_return_usdc_raw, null);
});

test('rejects a mismatched exact-in amount, invalid minimum or executable response before reverse request', async () => {
  const malformed = [{inAmount: '55000001'}, {otherAmountThreshold: '1000001'}, {otherAmountThreshold: '0'},
    {swapMode: 'ExactOut'}, {transaction: 'untrusted-transaction-field'}, {taker: 'untrusted-wallet-field'}];
  for (const changes of malformed) {
    const {options} = transport([query => quote(query, {changes})]);
    const result = await probeExactRoundTrip(input, options);
    assert.equal(result.status, 'BUY_BLOCKED');
    assert.equal(result.buy.status, 'QUOTE_UNAVAILABLE');
    assert.equal(result.request_count, 1);
  }
});

test('provider auth, rate limits and connection timeouts remain unavailable without retry or credentials', async () => {
  for (const [reply, reason] of [[401, 'HTTP_401'], [403, 'HTTP_403'], [429, 'HTTP_429'],
    [Object.assign(Error('redacted'), {name: 'TimeoutError'}), 'HTTP_TIMEOUT']]) {
    const {options} = transport([reply]);
    const result = await probeExactRoundTrip(input, options);
    assert.equal(result.status, 'BUY_BLOCKED');
    assert.equal(result.buy.status, 'QUOTE_UNAVAILABLE');
    assert.equal(result.reason, reason);
    assert.equal(result.request_count, 1);
  }
});

test('an expired or over-age BUY quote cannot be counted as paired quoted evidence', async () => {
  const expires = when => query => quote(query, {changes: {expireAt: new Date(START + when).toISOString()}});
  const already = await probeExactRoundTrip(input, transport([expires(20)]).options);
  assert.equal(already.buy.status, 'QUOTE_EXPIRED');
  assert.equal(already.request_count, 1);

  const before = await probeExactRoundTrip(input, transport([expires(2200)]).options);
  assert.equal(before.status, 'BUY_BLOCKED');
  assert.equal(before.reason, 'QUOTE_EXPIRED_AFTER_RECEIPT');
  assert.equal(before.request_count, 1);

  const during = await probeExactRoundTrip(input, transport([expires(2249), query => quote(query)]).options);
  assert.equal(during.status, 'BUY_BLOCKED');
  assert.equal(during.request_count, 2);
  assert.equal(during.quoted_minimum_return_usdc_raw, null);

  const tooOld = await probeExactRoundTrip(input, transport([query => quote(query)], {delayMs: 60_001}).options);
  assert.equal(tooOld.reason, 'QUOTE_AGE_LIMIT_EXCEEDED');
  assert.equal(tooOld.buy.quote_age_ms, 60_001);
  assert.equal(tooOld.request_count, 1);
});

test('malformed targets and noncanonical or nonpositive raw amounts make no request', async () => {
  const {calls, options} = transport([]);
  for (const overrides of [{mint: WSOL}, {mint: USDC}, {mint: 'bad'}, {pool: MINT}, {pool: 'bad'},
    {amountRaw: 55_000_000}, {amountRaw: '0'}, {amountRaw: '055'}, {amountRaw: '1.0'}, {amountRaw: '1e6'}]) {
    const result = await probeExactRoundTrip({...input, ...overrides}, options);
    assert.equal(result.status, 'INVALID_INPUT');
    assert.equal(result.request_count, 0);
  }
  assert.deepEqual(calls, []);
});
