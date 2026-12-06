const SOLANA = "solana:mainnet-beta";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const WSOL = "So11111111111111111111111111111111111111112";
const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/u;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/u;
const RAW = /^[1-9][0-9]{0,19}$/u;
const MAX_U64 = (1n << 64n) - 1n;
const MAX_DATE_MS = 8_640_000_000_000_000;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

// Paper-research hypotheses only. These thresholds have no fitted success rate.
export const ENTRY_POLICY = Object.freeze({
  marketMaxAgeMs: 90_000,
  riskMaxAgeMs: 300_000,
  quoteMaxAgeMs: 60_000,
  minLiquidityUsd: 25_000,
  minVolume5mUsd: 10_000,
  minTrades5m: 20,
  minPreviousTradeCount: 10,
  minBuyShare: 0.6,
  minActivityRatio: 1.25,
  minChange5mPct: 3,
  maxChange5mPct: 30,
  maxChange1hPct: 150,
  earlyPoolMaxAgeMs: 3_600_000,
  earlyPoolBaselineMaxAgeMs: 300_000,
  maxChangeFromEarlyPoolBaselinePct: 150,
  maxQuotedRoundTripLossBps: 300,
});

const address = value => typeof value === "string" && ADDRESS.test(value);
const rawAmount = value => typeof value === "string" && RAW.test(value) && BigInt(value) <= MAX_U64;
const timestamp = value => Number.isSafeInteger(value) && value > 0 && value <= MAX_DATE_MS;
const nonnegative = value => Number.isFinite(value) && value >= 0;
const count = value => Number.isSafeInteger(value) && value >= 0;

function quoteTimestamp(value) {
  if (typeof value !== "string" || !ISO_UTC.test(value)) return null;
  const parsed = Date.parse(value);
  return timestamp(parsed) && new Date(parsed).toISOString() === value ? parsed : null;
}

function hasIdentity(record, candidate) {
  return record.chain === candidate.chain && record.mint === candidate.mint && record.pool === candidate.pool;
}

function riskReason(risk, candidate, now) {
  if (!risk || typeof risk !== "object") return "RISK_EVIDENCE_MISSING";
  if (!hasIdentity(risk, candidate)) return "RISK_IDENTITY_MISMATCH";
  if (risk.status === "BLOCK") return "RISK_BLOCKED";
  if (risk.status !== "PASS") return "RISK_UNKNOWN";
  if (!timestamp(risk.observedAt)) return "RISK_TIME_INVALID";
  if (risk.observedAt > now) return "RISK_FROM_FUTURE";
  return now - risk.observedAt > ENTRY_POLICY.riskMaxAgeMs ? "RISK_STALE" : null;
}

function validEarlyPoolWindow(market, candidate) {
  const {earlyPool, previousObservedAt, previousReceivedAt, observedAt} = market;
  const {mint, pool, createSignature, createSlot, createReceivedAt, createParsedAt, baselineObservedAt, baselineReceivedAt} = earlyPool ?? {};
  return market.sourceId === "dexscreener" && mint === candidate.mint && pool === candidate.pool &&
    typeof createSignature === "string" && SIGNATURE.test(createSignature) && Number.isSafeInteger(createSlot) && createSlot > 0 &&
    [createReceivedAt, createParsedAt, baselineObservedAt, baselineReceivedAt, previousObservedAt, previousReceivedAt].every(timestamp) &&
    createReceivedAt <= createParsedAt && createParsedAt <= baselineObservedAt &&
    baselineObservedAt <= baselineReceivedAt && baselineObservedAt <= previousObservedAt &&
    baselineReceivedAt <= observedAt && previousObservedAt <= previousReceivedAt && previousReceivedAt <= observedAt &&
    baselineObservedAt - createReceivedAt <= ENTRY_POLICY.earlyPoolBaselineMaxAgeMs &&
    observedAt - previousObservedAt >= 300_000 && observedAt - previousObservedAt <= 420_000 &&
    observedAt - createReceivedAt < ENTRY_POLICY.earlyPoolMaxAgeMs;
}

function marketAssessment(market, candidate, now) {
  if (!market || typeof market !== "object") return { score: null, reasons: ["MARKET_EVIDENCE_MISSING"] };
  if (!timestamp(market.observedAt)) return { score: null, reasons: ["MARKET_TIME_INVALID"] };
  if (market.observedAt > now) return { score: null, reasons: ["MARKET_FROM_FUTURE"] };
  if (now - market.observedAt > ENTRY_POLICY.marketMaxAgeMs) {
    return { score: null, reasons: ["MARKET_STALE"] };
  }

  const {
    liquidityUsd, volume5mUsd, buys5m, sells5m, buysPrev5m, sellsPrev5m, change5mPct, change1hPct,
  } = market;
  const early = market.earlyPool !== undefined;
  if (early && (change1hPct !== undefined || !validEarlyPoolWindow(market, candidate))) {
    return { score: null, reasons: ["EARLY_POOL_WINDOW_INVALID"] };
  }
  const longChange = early ? market.earlyPool.changeFromBaselinePct : change1hPct;
  if (!nonnegative(liquidityUsd) || !nonnegative(volume5mUsd) ||
      ![buys5m, sells5m, buysPrev5m, sellsPrev5m].every(count) ||
      ![change5mPct, longChange].every(change => Number.isFinite(change) && change >= -100)) {
    return { score: null, reasons: ["MARKET_FIELDS_INVALID"] };
  }
  const currentTrades = buys5m + sells5m;
  const previousTrades = buysPrev5m + sellsPrev5m;
  if (!count(currentTrades) || !count(previousTrades)) return { score: null, reasons: ["MARKET_FIELDS_INVALID"] };
  const buyShare = currentTrades > 0 ? buys5m / currentTrades : 0;
  const activityRatio = previousTrades > 0 ? currentTrades / previousTrades : 0;
  const policy = ENTRY_POLICY;
  const reasons = [];
  if (liquidityUsd < policy.minLiquidityUsd) reasons.push("LIQUIDITY_BELOW_MINIMUM");
  if (volume5mUsd < policy.minVolume5mUsd) reasons.push("VOLUME_BELOW_MINIMUM");
  if (currentTrades < policy.minTrades5m) reasons.push("TRADE_COUNT_BELOW_MINIMUM");
  if (previousTrades < policy.minPreviousTradeCount) reasons.push("PRIOR_WINDOW_TOO_THIN");
  if (buyShare < policy.minBuyShare) reasons.push("BUY_SHARE_BELOW_MINIMUM");
  if (activityRatio < policy.minActivityRatio) reasons.push("ACTIVITY_NOT_ACCELERATING");
  if (change5mPct < policy.minChange5mPct) reasons.push("PRICE_MOMENTUM_BELOW_MINIMUM");
  const maxLongChange = early ? policy.maxChangeFromEarlyPoolBaselinePct : policy.maxChange1hPct;
  if (change5mPct > policy.maxChange5mPct || longChange > maxLongChange) {
    reasons.push("PRICE_ALREADY_EXTENDED");
  }

  // A bounded market-ranking score. Quote or risk status cannot increase it.
  const unit = value => Math.max(0, Math.min(1, value));
  const score = Math.round(
    25 * unit(liquidityUsd / 100_000) +
    20 * unit(volume5mUsd / 50_000) +
    25 * unit((buyShare - 0.5) / 0.3) +
    20 * unit(activityRatio - 1) +
    10 * unit(change5mPct / 15)
  );
  return { score, reasons };
}

function exactRoute(side, pool) {
  const route = side.route_pools;
  if (!Array.isArray(route) || !route.every(address)) return false;
  if (side.route_type === "DIRECT_EXACT_POOL") return route.length === 1 && route[0] === pool;
  const tokenLeg = side.side === "BUY" ? 1 : 0;
  return side.route_type === "WSOL_BRIDGE_EXACT_POOL" &&
    route.length === 2 && route[0] !== route[1] && route[tokenLeg] === pool;
}

function expectedQuoteSource(source, input, output, amount) {
  if (typeof source !== "string" || source.length > 512) return false;
  const url = URL.parse(source);
  return url?.origin === "https://api.jup.ag" && url.pathname === "/swap/v2/order" &&
    !url.username && !url.password && !url.hash && url.searchParams.size === 5 &&
    url.searchParams.get("inputMint") === input && url.searchParams.get("outputMint") === output &&
    url.searchParams.get("amount") === amount && url.searchParams.get("swapMode") === "ExactIn" &&
    url.searchParams.get("slippageBps") === "100";
}

function sideMatches(side, { direction, input, output, amount, pool }) {
  return side?.status === "EXACT_POOL_QUOTED" && side.reason === null && side.side === direction &&
    side.input_mint === input && side.output_mint === output && side.in_raw === amount &&
    side.pool_address === pool && rawAmount(side.out_raw) && rawAmount(side.min_out_raw) &&
    BigInt(side.min_out_raw) <= BigInt(side.out_raw) && exactRoute(side, pool) &&
    expectedQuoteSource(side.source, input, output, amount) && !hasExecutionPayload(side);
}

function hasExecutionPayload(record) {
  return Boolean(record.transaction || record.swapTransaction || record.taker ||
    record.wallet || record.userPublicKey || record.signature);
}

function quoteTimingReason(roundTrip, now) {
  const { buy, sell } = roundTrip;
  const started = quoteTimestamp(roundTrip.started_at);
  const ended = quoteTimestamp(roundTrip.finished_at);
  const buyRequested = quoteTimestamp(buy.requested_at);
  const buyReceived = quoteTimestamp(buy.received_at);
  const sellRequested = quoteTimestamp(sell.requested_at);
  const sellReceived = quoteTimestamp(sell.received_at);
  const sequence = [started, buyRequested, buyReceived, sellRequested, sellReceived, ended];
  if (sequence.some(time => time === null)) return "QUOTE_TIME_INVALID";
  if (sequence.some(time => time > now)) return "QUOTE_FROM_FUTURE";
  if (started !== buyRequested || buyRequested > buyReceived || buyReceived > sellRequested ||
      sellRequested > sellReceived || sellReceived > ended ||
      buy.latency_ms !== buyReceived - buyRequested || sell.latency_ms !== sellReceived - sellRequested ||
      roundTrip.elapsed_ms !== ended - started) return "QUOTE_TIME_INVALID";

  for (const side of [buy, sell]) {
    if (side.expires_at === null) continue;
    const expires = quoteTimestamp(side.expires_at);
    if (expires === null) return "QUOTE_TIME_INVALID";
    if (expires <= now) return "QUOTE_EXPIRED";
  }
  return now - buyReceived > ENTRY_POLICY.quoteMaxAgeMs ||
    now - sellReceived > ENTRY_POLICY.quoteMaxAgeMs ? "QUOTE_STALE" : null;
}

function quoteReason(roundTrip, candidate, now) {
  const amount = candidate.requestedUsdcRaw;
  if (amount === null || amount === undefined) return "REQUESTED_AMOUNT_MISSING";
  if (!rawAmount(amount)) return "REQUESTED_AMOUNT_INVALID";
  if (roundTrip?.status !== "EXACT_ROUND_TRIP_QUOTED") return "EXACT_ROUND_TRIP_UNAVAILABLE";
  if (roundTrip.mint !== candidate.mint || roundTrip.pool !== candidate.pool ||
      roundTrip.buy?.pool_address !== candidate.pool || roundTrip.sell?.pool_address !== candidate.pool) {
    return "QUOTE_IDENTITY_MISMATCH";
  }
  if (roundTrip.requested_usdc_raw !== amount || roundTrip.buy.in_raw !== amount) return "QUOTE_AMOUNT_MISMATCH";
  const reverse = roundTrip.reverse_token_raw;
  const minimum = roundTrip.quoted_minimum_return_usdc_raw;
  if (roundTrip.scope !== "WALLETLESS_QUOTE_ONLY" || roundTrip.reason !== null || roundTrip.request_count !== 2 ||
      hasExecutionPayload(roundTrip) ||
      !rawAmount(reverse) || !rawAmount(minimum) || roundTrip.buy.min_out_raw !== reverse ||
      roundTrip.sell.in_raw !== reverse || roundTrip.sell.min_out_raw !== minimum ||
      roundTrip.quoted_minimum_delta_usdc_raw !== (BigInt(minimum) - BigInt(amount)).toString() ||
      !sideMatches(roundTrip.buy, {
        direction: "BUY", input: USDC, output: candidate.mint, amount, pool: candidate.pool,
      }) ||
      !sideMatches(roundTrip.sell, {
        direction: "SELL", input: candidate.mint, output: USDC, amount: reverse, pool: candidate.pool,
      })) return "QUOTE_PROOF_INVALID";

  const timing = quoteTimingReason(roundTrip, now);
  if (timing) return timing;
  const quotedLoss = BigInt(amount) - BigInt(minimum);
  if (quotedLoss * 10_000n > BigInt(amount) * BigInt(ENTRY_POLICY.maxQuotedRoundTripLossBps)) {
    return "QUOTED_ROUND_TRIP_LOSS_ABOVE_LIMIT";
  }
  return null;
}

const BLOCKING_REASONS = new Set([
  "RISK_BLOCKED", "RISK_IDENTITY_MISMATCH", "REQUESTED_AMOUNT_INVALID",
  "QUOTE_IDENTITY_MISMATCH", "QUOTE_AMOUNT_MISMATCH", "QUOTE_PROOF_INVALID",
]);

/**
 * Evaluate a candidate as of the supplied UTC millisecond epoch using only supplied evidence.
 * The upstream risk status and quote report remain assertions from their respective producers.
 */
export function evaluateEntry(input) {
  const { now, candidate } = input ?? {};
  const identity = {
    chain: typeof candidate?.chain === "string" ? candidate.chain : null,
    mint: typeof candidate?.mint === "string" ? candidate.mint : null,
    pool: typeof candidate?.pool === "string" ? candidate.pool : null,
    name: typeof candidate?.name === "string" && candidate.name.trim() ? candidate.name.trim() : null,
  };
  const invalid = { ...identity, score: null, marketQualified: false, action: "BLOCK" };
  if (!timestamp(now)) return { ...invalid, reasons: ["DECISION_TIME_INVALID"] };
  if (!address(identity.mint) || !address(identity.pool) || identity.mint === identity.pool) {
    return { ...invalid, reasons: ["CANDIDATE_IDENTITY_INVALID"] };
  }
  if (identity.chain !== SOLANA || identity.mint === USDC || identity.mint === WSOL) {
    return { ...invalid, reasons: ["UNSUPPORTED_MARKET_IDENTITY"] };
  }

  const market = marketAssessment(candidate.market, candidate, now);
  const risk = riskReason(candidate.risk, candidate, now);
  const quote = quoteReason(candidate.roundTrip, candidate, now);
  const reasons = [risk, ...market.reasons, quote].filter(Boolean);
  const action = reasons.some(reason => BLOCKING_REASONS.has(reason)) ? "BLOCK" :
    reasons.length ? "WATCH" : "ENTRY_ELIGIBLE";
  return { ...identity, score: market.score, marketQualified: market.reasons.length === 0, action, reasons,
    ...(candidate.market?.earlyPool ? {marketWindow: "EARLY_PUMPSWAP"} : {}) };
}
