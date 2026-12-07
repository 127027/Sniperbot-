const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const WSOL = 'So11111111111111111111111111111111111111112';
const ENDPOINT = 'https://api.jup.ag/swap/v2/order';
const MAX_QUOTE_AGE_MS = 60_000;
const BETWEEN_REQUESTS_MS = 2200;
const HTTP_TIMEOUT_MS = 10_000;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const RAW = /^[1-9][0-9]{0,30}$/;

const address = value => typeof value === 'string' && SOLANA_ADDRESS.test(value);
const raw = value => typeof value === 'string' && RAW.test(value);
const iso = ms => new Date(ms).toISOString();
const defaultDelay = ms => new Promise(resolve => setTimeout(resolve, ms));
const has = value => value !== undefined && value !== null;

const routeUnavailable = reason => ({status: 'QUOTE_UNAVAILABLE', reason});

function exactRoute(plan, {input, output, amount, pool}, quotedOut) {
  if (!Array.isArray(plan) || !plan.length) return routeUnavailable('ROUTE_PLAN_MISSING');
  const isPartial = (value, whole) => typeof value === 'number' && value >= 0 && value < whole;
  if (plan.some(step => isPartial(step?.percent, 100) || isPartial(step?.bps, 10_000))) {
    return {status: 'SPLIT_ROUTE', reason: 'PARTIAL_ROUTE_WEIGHT'};
  }
  if (plan.length > 2) return routeUnavailable('UNSUPPORTED_ROUTE_LENGTH');

  const legs = [];
  for (const step of plan) {
    const info = step?.swapInfo, percent = step?.percent, bps = step?.bps;
    if (!address(info?.ammKey) || !raw(info.inAmount) || !raw(info.outAmount) ||
        (has(percent) && percent !== 100) || (has(bps) && bps !== 10_000) ||
        (plan.length === 2 && !has(percent) && !has(bps))) {
      return routeUnavailable('ROUTE_LEG_INVALID');
    }
    legs.push(info);
  }

  const [first, second] = legs;
  const last = legs.at(-1), pools = legs.map(leg => leg.ammKey);
  if (second && first.inputMint === second.inputMint && first.outputMint === second.outputMint) {
    return {status: 'SPLIT_ROUTE', reason: 'PARALLEL_ROUTE_LEGS', route_pools: pools};
  }
  if (first.inputMint !== input || first.inAmount !== amount || last.outputMint !== output ||
      BigInt(quotedOut) > BigInt(last.outAmount)) return routeUnavailable('ROUTE_AMOUNT_OR_MINT_MISMATCH');

  if (!second) {
    return first.ammKey === pool ? {status: 'EXACT_POOL_QUOTED', route_type: 'DIRECT_EXACT_POOL', route_pools: pools} :
      {status: 'WRONG_POOL', reason: 'DIRECT_ROUTE_POOL_MISMATCH', route_pools: pools};
  }

  if (input === WSOL || output === WSOL || first.ammKey === second.ammKey ||
      first.outputMint !== WSOL || second.inputMint !== WSOL || first.outAmount !== second.inAmount) {
    return routeUnavailable('WSOL_BRIDGE_IDENTITY_OR_AMOUNT_MISMATCH');
  }
  const tokenLeg = input === USDC ? second : first;
  if (tokenLeg.ammKey !== pool) return {status: 'WRONG_POOL', reason: 'TOKEN_LEG_POOL_MISMATCH', route_pools: pools};
  return {status: 'EXACT_POOL_QUOTED', route_type: 'WSOL_BRIDGE_EXACT_POOL', route_pools: pools};
}

function inspectQuote(quote, expected, receivedMs) {
  if (!quote || typeof quote !== 'object' || Array.isArray(quote)) return routeUnavailable('INVALID_RESPONSE');
  if (quote.error || quote.errorCode || quote.errorMessage) return routeUnavailable('PROVIDER_REPORTED_ERROR');
  if (quote.transaction || quote.swapTransaction || quote.taker || quote.wallet || quote.userPublicKey || quote.signature) {
    return routeUnavailable('EXECUTION_FIELDS_PRESENT');
  }
  if (quote.inputMint !== expected.input || quote.outputMint !== expected.output || quote.inAmount !== expected.amount ||
      (has(quote.swapMode) && quote.swapMode !== 'ExactIn') || !raw(quote.outAmount) || !raw(quote.otherAmountThreshold) ||
      BigInt(quote.otherAmountThreshold) > BigInt(quote.outAmount)) return routeUnavailable('QUOTE_AMOUNT_OR_MINT_MISMATCH');

  const route = exactRoute(quote.routePlan, expected, quote.outAmount);
  if (route.status !== 'EXACT_POOL_QUOTED') return route;
  const expiry = typeof quote.expireAt === 'string' ? Date.parse(quote.expireAt) : NaN;
  if (has(quote.expireAt) && !Number.isFinite(expiry)) return routeUnavailable('QUOTE_EXPIRY_INVALID');
  if (Number.isFinite(expiry) && expiry <= receivedMs) {
    return {status: 'QUOTE_EXPIRED', reason: 'QUOTE_EXPIRED_AT_RECEIPT', expires_at: iso(expiry)};
  }
  const quoteId = quote.quoteId ?? quote.requestId;
  return {...route, reason: null, out_raw: quote.outAmount, min_out_raw: quote.otherAmountThreshold,
    expires_at: Number.isFinite(expiry) ? iso(expiry) : null,
    quote_id: typeof quoteId === 'string' && quoteId.length <= 256 ? quoteId : null};
}

async function requestQuote(side, expected, fetchImpl, clock, startedMs) {
  const {input, output, amount, pool} = expected;
  const url = `${ENDPOINT}?${new URLSearchParams({inputMint: input, outputMint: output, amount,
    slippageBps: '100', swapMode: 'ExactIn'})}`;
  let response, decision;
  try {
    response = await fetchImpl(url, {method: 'GET', redirect: 'error', signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      headers: {accept: 'application/json'}});
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    decision = routeUnavailable(timedOut ? 'HTTP_TIMEOUT' : 'NETWORK_ERROR');
  }
  let payload;
  if (response?.ok) {
    try { payload = await response.json(); } catch { decision = routeUnavailable('INVALID_JSON'); }
  } else if (!decision) {
    decision = routeUnavailable(Number.isInteger(response?.status) ? `HTTP_${response.status}` : 'INVALID_HTTP_RESPONSE');
  }
  const receivedMs = clock();
  return {
    receivedMs,
    quote: {side, requested_at: iso(startedMs), received_at: iso(receivedMs),
      latency_ms: receivedMs >= startedMs ? receivedMs - startedMs : null,
      source: url, input_mint: input, output_mint: output, in_raw: amount, pool_address: pool,
      ...(decision ?? inspectQuote(payload, expected, receivedMs))},
  };
}

function staleQuote(result, now) {
  if (!result || result.quote.status !== 'EXACT_POOL_QUOTED') return null;
  if (now - result.receivedMs > MAX_QUOTE_AGE_MS) return 'QUOTE_AGE_LIMIT_EXCEEDED';
  if (result.quote.expires_at && Date.parse(result.quote.expires_at) <= now) return 'QUOTE_EXPIRED_AFTER_RECEIPT';
  return null;
}

/** Probe requested USDC raw units (six decimals), independently of any EUR conversion or ledger. */
export async function probeExactRoundTrip({mint, pool, amountRaw} = {}, {
  fetchImpl = globalThis.fetch, clock = Date.now, delay = defaultDelay,
} = {}) {
  const started = clock();
  let buy = null, sell = null;

  function finish(status, reason, now) {
    const quoteAge = result => result?.quote.status === 'EXACT_POOL_QUOTED' && now >= result.receivedMs ?
      now - result.receivedMs : null;
    const reportSide = result => result ? {...result.quote, quote_age_ms: quoteAge(result)} : null;
    const reversedTime = now < started || [buy, sell].some(result => result &&
      (now < result.receivedMs || result.quote.latency_ms === null));
    if (reversedTime) {
      status = 'PROBE_INTERRUPTED';
      reason = 'CLOCK_MOVED_BACKWARD';
    }
    const complete = status === 'EXACT_ROUND_TRIP_QUOTED';
    return {
      scope: 'WALLETLESS_QUOTE_ONLY', status, reason,
      mint: address(mint) ? mint : null, pool: address(pool) ? pool : null,
      requested_usdc_raw: raw(amountRaw) ? amountRaw : null,
      reverse_token_raw: buy?.quote.min_out_raw ?? null,
      quoted_minimum_return_usdc_raw: complete ? sell.quote.min_out_raw : null,
      quoted_minimum_delta_usdc_raw: complete ? (BigInt(sell.quote.min_out_raw) - BigInt(amountRaw)).toString() : null,
      request_count: Number(Boolean(buy)) + Number(Boolean(sell)),
      started_at: iso(started), finished_at: iso(now), elapsed_ms: reversedTime ? null : now - started,
      buy: reportSide(buy), sell: reportSide(sell),
    };
  }

  if (!address(mint) || !address(pool) || mint === pool || mint === USDC || mint === WSOL || !raw(amountRaw)) {
    return finish('INVALID_INPUT', 'INVALID_EXACT_POOL_IDENTITY_OR_RAW_AMOUNT', started);
  }
  buy = await requestQuote('BUY', {input: USDC, output: mint, pool, amount: amountRaw}, fetchImpl, clock, started);
  if (buy.quote.latency_ms === null) return finish('PROBE_INTERRUPTED', 'CLOCK_MOVED_BACKWARD', buy.receivedMs);
  if (buy.quote.status !== 'EXACT_POOL_QUOTED') return finish('BUY_BLOCKED', buy.quote.reason, buy.receivedMs);

  try { await delay(BETWEEN_REQUESTS_MS); } catch { return finish('PROBE_INTERRUPTED', 'DELAY_FAILED', clock()); }
  const reverseStart = clock();
  if (reverseStart < buy.receivedMs) return finish('PROBE_INTERRUPTED', 'CLOCK_MOVED_BACKWARD', reverseStart);
  const beforeReverse = staleQuote(buy, reverseStart);
  if (beforeReverse) return finish('BUY_BLOCKED', beforeReverse, reverseStart);

  sell = await requestQuote('SELL', {input: mint, output: USDC, pool, amount: buy.quote.min_out_raw}, fetchImpl, clock, reverseStart);
  const now = sell.receivedMs;
  if (sell.quote.status !== 'EXACT_POOL_QUOTED') return finish('SELL_BLOCKED', sell.quote.reason, now);
  const expiredBuy = staleQuote(buy, now);
  if (expiredBuy) return finish('BUY_BLOCKED', expiredBuy, now);
  return finish('EXACT_ROUND_TRIP_QUOTED', null, now);
}
