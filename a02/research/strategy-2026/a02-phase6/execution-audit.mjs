import {evaluateTopTen, TOP10_POLICY} from '../a02-top10/top10.mjs';
import {ENTRY_POLICY} from '../a02-top10/entry-signals.mjs';
import {EXIT_HYPOTHESES} from '../a02-top10/exit-signals.mjs';

const MAX_DATE_MS = 8_640_000_000_000_000;
const BPS = 10_000n;
const MAX_SAFE_INT = BigInt(Number.MAX_SAFE_INTEGER);
const IDENTITY_FIELDS = ['chain', 'mint', 'pool'];
const UTC_WITH_MILLISECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const MAX_FX_AGE_MS = 7 * 86_400_000;
const PHASE5_HARD_REASONS = new Set(['OUTSIDE_MEME_SCOPE', 'ALREADY_OPEN', 'QUOTED_ROUND_TRIP_LOSS_ABOVE_LIMIT']);

const epoch = value => Number.isSafeInteger(value) && value > 0 && value <= MAX_DATE_MS;
const label = value => typeof value === 'string' && value.length > 0 && value.length <= 128 && !/\s/.test(value);
const identity = row => IDENTITY_FIELDS.every(field => label(row?.[field])) && row.mint !== row.pool;
const sameIdentity = (left, right) => IDENTITY_FIELDS.every(field => left?.[field] === right?.[field]);
const priced = value => Number.isFinite(value) && value > 0;
const resultBoundary = Object.freeze({noTrade: true, paperBookings: 0, simulatedFills: 0, realizedPnlCents: null});

function parseUtc(value) {
  if (typeof value !== 'string' || !UTC_WITH_MILLISECONDS.test(value)) return null;
  const parsed = Date.parse(value);
  return epoch(parsed) && new Date(parsed).toISOString() === value ? parsed : null;
}

function auditRisk(risk, candidate, now) {
  if (!risk || typeof risk !== 'object') return 'HISTORICAL_RISK_MISSING';
  if (!sameIdentity(risk, candidate)) return 'HISTORICAL_RISK_IDENTITY_MISMATCH';
  if (!epoch(risk.observedAt) || !epoch(risk.receivedAt) || risk.receivedAt < risk.observedAt) return 'HISTORICAL_RISK_TIMING_MISSING_OR_INVALID';
  if (risk.receivedAt > now) return 'HISTORICAL_RISK_NOT_AVAILABLE_AT_DECISION';
  if (risk.status === 'BLOCK' || risk.status === 'RUG' || risk.status === 'ADVERSE' || risk.rug === true || risk.adverse === true) {
    return 'HISTORICAL_RISK_ADVERSE';
  }
  if (risk.status !== 'PASS' || (risk.rug !== undefined && risk.rug !== false) ||
      (risk.adverse !== undefined && risk.adverse !== false)) return 'HISTORICAL_RISK_UNKNOWN';
  return now - risk.observedAt > ENTRY_POLICY.riskMaxAgeMs ? 'HISTORICAL_RISK_STALE' : null;
}

function auditQuote(candidate, now) {
  const {roundTrip, quoteArchive} = candidate;
  if (!roundTrip || typeof roundTrip !== 'object') return 'HISTORICAL_QUOTE_MISSING';
  if (quoteArchive?.kind !== 'CONTEMPORANEOUS_ARCHIVE' || !label(quoteArchive.sourceId) || !label(quoteArchive.recordId)) {
    return 'HISTORICAL_QUOTE_PROVENANCE_MISSING';
  }
  if (roundTrip.mint !== candidate.mint || roundTrip.pool !== candidate.pool) return 'HISTORICAL_QUOTE_IDENTITY_MISMATCH';
  const finished = parseUtc(roundTrip.finished_at);
  if (!epoch(quoteArchive.recordedAt) || finished === null || quoteArchive.recordedAt < finished) {
    return 'HISTORICAL_QUOTE_TIMING_MISSING_OR_INVALID';
  }
  return quoteArchive.recordedAt > now ? 'HISTORICAL_QUOTE_NOT_AVAILABLE_AT_DECISION' : null;
}

function auditFx(fx, now) {
  if (!fx || typeof fx !== 'object') return 'HISTORICAL_FX_MISSING';
  const rateTime = typeof fx.rateDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(fx.rateDate) ?
    parseUtc(`${fx.rateDate}T00:00:00.000Z`) : null;
  if (rateTime === null || !epoch(fx.receivedAt) || fx.receivedAt < rateTime || !priced(fx.usdPerEur) || fx.usdPerEur > 10) {
    return 'HISTORICAL_FX_TIMING_OR_VALUE_INVALID';
  }
  if (fx.receivedAt > now) return 'HISTORICAL_FX_NOT_AVAILABLE_AT_DECISION';
  return now - rateTime > MAX_FX_AGE_MS ? 'HISTORICAL_FX_STALE' : null;
}

/** Review trusted archives as of a historical decision. Archive metadata binds availability, not authenticity. */
export function evaluateHistoricalEvidence({now, candidate, portfolio, fx = null} = {}) {
  const base = {schema: 'a02.historical-execution-audit.v1', ...resultBoundary, quoteEstimate: null, phase5: null};
  if (!epoch(now) || !identity(candidate)) {
    return {...base, status: 'BLOCKED', reasons: [!epoch(now) ? 'DECISION_TIME_INVALID' : 'CANDIDATE_IDENTITY_INVALID']};
  }

  const riskIssue = auditRisk(candidate.risk, candidate, now);
  const quoteIssue = auditQuote(candidate, now);
  const fxIssue = auditFx(fx, now);
  const reasons = [riskIssue, quoteIssue, fxIssue].filter(Boolean);
  const visibleCandidate = {...candidate, risk: riskIssue ? null : candidate.risk, roundTrip: quoteIssue ? null : candidate.roundTrip};
  let review;
  try {
    review = evaluateTopTen({now, inputKind: 'OBSERVATION', candidates: [visibleCandidate], portfolio, fx: fxIssue ? null : fx});
  } catch (error) {
    // Phase 5 has explicit paper portfolio input checks. Leave unexpected failures visible to the caller.
    if (!['PORTFOLIO_INPUT_INVALID', 'DUPLICATE_OPEN_ASSET'].includes(error?.message)) throw error;
    return {...base, status: 'BLOCKED', reasons: [...reasons, error.message]};
  }

  const row = review.top10[0] ?? review.excluded[0];
  const quote = visibleCandidate.roundTrip;
  const exactPoolRejected = [quote?.buy?.status, quote?.sell?.status].some(status => status === 'WRONG_POOL' || status === 'SPLIT_ROUTE');
  const phase5 = {action: row?.action ?? null, decision: row?.decision ?? null, score: row?.score ?? null,
    marketQualified: row?.marketQualified ?? false, slots: review.slots,
    reasons: row?.reasons ?? [], observedBuyStatus: quote?.buy?.status ?? null, observedSellStatus: quote?.sell?.status ?? null};
  if (!reasons.length && review.signals.length === 1) {
    return {...base, status: 'QUOTE_ESTIMATE_ONLY', reasons: [], phase5, quoteEstimate: {
      scope: 'ENTRY_INSTANT_ROUND_TRIP_QUOTE', requestedUsdcRaw: quote.requested_usdc_raw,
      reverseTokenRaw: quote.reverse_token_raw, quotedMinimumReturnUsdcRaw: quote.quoted_minimum_return_usdc_raw,
      sourceId: candidate.quoteArchive.sourceId, recordId: candidate.quoteArchive.recordId, recordedAt: candidate.quoteArchive.recordedAt,
    }};
  }

  if (exactPoolRejected) reasons.push('HISTORICAL_EXACT_POOL_ROUTE_REJECTED');
  if (phase5.decision === 'PORTFOLIO_LIMIT') reasons.push('PORTFOLIO_LIMIT');
  const blocked = riskIssue || quoteIssue === 'HISTORICAL_QUOTE_IDENTITY_MISMATCH' || exactPoolRejected ||
    phase5.action === 'BLOCK' || phase5.decision === 'PORTFOLIO_LIMIT' || phase5.reasons.some(reason => PHASE5_HARD_REASONS.has(reason));
  return {...base, status: blocked ? 'BLOCKED' : 'UNAVAILABLE', reasons: [...new Set([...reasons, ...phase5.reasons])], phase5};
}

export const COST_MODEL_POLICY = Object.freeze({
  maxStakeCents: TOP10_POLICY.stakeCents,
  minLiquidityUsd: ENTRY_POLICY.minLiquidityUsd,
  maxNotionalToLiquidityBps: 100,
  maxHoldMs: EXIT_HYPOTHESES.maxHoldMs,
  maxExitMarkDelayMs: 120_000,
  maxSampleAgeMs: ENTRY_POLICY.marketMaxAgeMs,
});

export const DEFAULT_COST_SCENARIOS = Object.freeze([
  Object.freeze({name: 'LOW_COST', buySlippageBps: 25, sellSlippageBps: 25, entryFeeCents: 10, exitFeeCents: 10}),
  Object.freeze({name: 'BASE_COST', buySlippageBps: 100, sellSlippageBps: 100, entryFeeCents: 10, exitFeeCents: 10}),
  Object.freeze({name: 'STRESS_COST', buySlippageBps: 500, sellSlippageBps: 500, entryFeeCents: 25, exitFeeCents: 25}),
]);

function sampleIssue(sample, now) {
  if (!sample || typeof sample !== 'object') return 'SAMPLE_MISSING';
  if (!identity(sample) || !label(sample.sourceId)) return 'SAMPLE_IDENTITY_INVALID';
  if (![sample.observedAt, sample.receivedAt, sample.decisionAt].every(epoch)) return 'SAMPLE_TIMES_MISSING_OR_INVALID';
  if (sample.observedAt > sample.receivedAt || sample.receivedAt > sample.decisionAt || sample.decisionAt > now) {
    return 'SAMPLE_NOT_AVAILABLE_AT_DECISION';
  }
  if (sample.decisionAt - sample.observedAt > COST_MODEL_POLICY.maxSampleAgeMs) return 'SAMPLE_STALE_AT_DECISION';
  if (!priced(sample.priceUsd)) return 'PRICE_MISSING_OR_INVALID';
  if (!Number.isFinite(sample.liquidityUsd) || sample.liquidityUsd < 0) return 'LIQUIDITY_MISSING_OR_INVALID';
  return sample.liquidityUsd < COST_MODEL_POLICY.minLiquidityUsd ? 'LIQUIDITY_BELOW_MINIMUM' : null;
}

// Convert the finite positive decimal as supplied to an integer ratio. Floor only at modeled cents.
function decimalRatio(value) {
  const [coefficient, exponent = '0'] = String(value).split('e');
  const [integer, fractional = ''] = coefficient.split('.');
  const digits = BigInt(integer + fractional);
  const scale = fractional.length - Number(exponent);
  return scale < 0 ? [digits * 10n ** BigInt(-scale), 1n] : [digits, 10n ** BigInt(scale)];
}

function aboveLiquidityCap(notionalNumerator, notionalDenominator, usdPerEur, liquidityUsd) {
  const [fxNumerator, fxDenominator] = usdPerEur;
  const [liquidityNumerator, liquidityDenominator] = decimalRatio(liquidityUsd);
  return notionalNumerator * fxNumerator * liquidityDenominator * BPS >
    notionalDenominator * fxDenominator * liquidityNumerator * 100n * BigInt(COST_MODEL_POLICY.maxNotionalToLiquidityBps);
}

function validScenario(scenario, stakeCents) {
  if (!label(scenario?.name)) return false;
  const {buySlippageBps, sellSlippageBps, entryFeeCents, exitFeeCents} = scenario;
  return [buySlippageBps, sellSlippageBps].every(bps => Number.isSafeInteger(bps) && bps >= 0 && bps < 10_000) &&
    Number.isSafeInteger(entryFeeCents) && entryFeeCents >= 0 && entryFeeCents < stakeCents &&
    Number.isSafeInteger(exitFeeCents) && exitFeeCents >= 0 && exitFeeCents <= stakeCents;
}

function estimateCosts(scenario, stakeCents, ratioNumerator, ratioDenominator) {
  const {buySlippageBps, sellSlippageBps, entryFeeCents, exitFeeCents} = scenario;
  const visibleCosts = {name: scenario.name, buySlippageBps, sellSlippageBps, entryFeeCents, exitFeeCents};
  const gross = BigInt(stakeCents - entryFeeCents) * ratioNumerator * (BPS - BigInt(sellSlippageBps)) /
    (ratioDenominator * (BPS + BigInt(buySlippageBps)));
  const net = gross > BigInt(exitFeeCents) ? gross - BigInt(exitFeeCents) : 0n;
  const delta = net - BigInt(stakeCents);
  const modeledReturnBps = delta * BPS / BigInt(stakeCents);
  if (gross > MAX_SAFE_INT || modeledReturnBps > MAX_SAFE_INT) {
    return {...visibleCosts, status: 'BLOCKED', reason: 'MODELED_CENTS_OR_RETURN_OUT_OF_BOUNDS'};
  }
  return {...visibleCosts, status: 'MODEL_ONLY', modeledGrossProceedsCents: Number(gross),
    modeledNetProceedsCents: Number(net), modeledDeltaCents: Number(delta), modeledReturnBps: Number(modeledReturnBps)};
}

/** Fixed scenario arithmetic on identified samples. Liquidity is a screen; prices cannot establish an exit quote. */
export function modelCostSensitivity({now, entry, exit, stakeCents = COST_MODEL_POLICY.maxStakeCents,
  scenarios = DEFAULT_COST_SCENARIOS, usdPerEur = 1} = {}) {
  const base = {schema: 'a02.historical-cost-sensitivity.v1', ...resultBoundary,
    entryQuoteStatus: 'UNVERIFIED_BY_MARKET_SAMPLES', exitQuoteStatus: 'UNVERIFIED_BY_MARKET_SAMPLES',
    stakeCents, fxAssumption: {kind: 'CONSTANT_MODEL_RATE', usdPerEur}, policy: COST_MODEL_POLICY, scenarios: []};
  const stop = (status, reason) => ({...base, status, reason});
  if (!epoch(now) || !Number.isSafeInteger(stakeCents) || stakeCents <= 0 || stakeCents > COST_MODEL_POLICY.maxStakeCents ||
      !priced(usdPerEur) || usdPerEur > 10) return stop('BLOCKED', 'MODEL_INPUT_INVALID');
  if (!Array.isArray(scenarios) || !scenarios.length || scenarios.length > 12 ||
      !scenarios.every(scenario => validScenario(scenario, stakeCents)) || new Set(scenarios.map(row => row.name)).size !== scenarios.length) {
    return stop('BLOCKED', 'MODEL_SCENARIOS_INVALID');
  }

  for (const [side, sample] of [['ENTRY', entry], ['EXIT', exit]]) {
    const issue = sampleIssue(sample, now);
    if (issue) return stop(issue.includes('MISSING') ? 'UNAVAILABLE' : 'BLOCKED', `${side}_${issue}`);
  }
  if (!sameIdentity(entry, exit) || entry.sourceId !== exit.sourceId) return stop('BLOCKED', 'EXACT_SERIES_MISMATCH');
  if (entry.decisionAt >= exit.decisionAt || entry.observedAt >= exit.observedAt || entry.receivedAt >= exit.receivedAt) {
    return stop('BLOCKED', 'SAMPLES_OUT_OF_ORDER');
  }
  if (exit.decisionAt - entry.decisionAt > COST_MODEL_POLICY.maxHoldMs + COST_MODEL_POLICY.maxExitMarkDelayMs) {
    return stop('BLOCKED', 'MODEL_HOLD_LIMIT_EXCEEDED');
  }

  const [entryValue, entryScale] = decimalRatio(entry.priceUsd);
  const [exitValue, exitScale] = decimalRatio(exit.priceUsd);
  const ratioNumerator = exitValue * entryScale;
  const ratioDenominator = entryValue * exitScale;
  const rate = decimalRatio(usdPerEur);
  if (aboveLiquidityCap(BigInt(stakeCents), 1n, rate, entry.liquidityUsd)) return stop('BLOCKED', 'ENTRY_NOTIONAL_ABOVE_LIQUIDITY_CAP');
  if (aboveLiquidityCap(BigInt(stakeCents) * ratioNumerator, ratioDenominator, rate, exit.liquidityUsd)) {
    return stop('BLOCKED', 'EXIT_NOTIONAL_ABOVE_LIQUIDITY_CAP');
  }
  const estimates = scenarios.map(scenario => estimateCosts(scenario, stakeCents, ratioNumerator, ratioDenominator));
  const modelAvailable = estimates.some(scenario => scenario.status === 'MODEL_ONLY');
  return {...base, status: modelAvailable ? 'MODEL_ONLY' : 'BLOCKED', reason: modelAvailable ? null : 'NO_VALID_COST_ESTIMATE',
    sampleSeries: Object.fromEntries([...IDENTITY_FIELDS, 'sourceId'].map(field => [field, entry[field]])),
    entryDecisionAt: entry.decisionAt, exitDecisionAt: exit.decisionAt, scenarios: estimates};
}
