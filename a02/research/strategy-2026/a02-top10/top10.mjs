import {evaluateEntry} from './entry-signals.mjs';
import {evaluateExit} from './exit-signals.mjs';

export const TOP10_POLICY = Object.freeze({
  startingCashCents: 50_000,
  stakeCents: 5_000,
  maxPositions: 10,
  maxEntriesPerHour: 10,
  entryFeeReserveCents: 10,
});

const MAX_ROWS = 100_000;
const MAX_FX_AGE_MS = 7 * 86_400_000;
const ALLOWED_MODES = new Set(['OBSERVATION', 'SCENARIO']);
const positiveInt = value => Number.isSafeInteger(value) && value > 0;
const nonnegativeInt = value => Number.isSafeInteger(value) && value >= 0;
const address = value => typeof value === 'string' && value.length > 0 && value.length <= 128 && !/\s/.test(value);
const keyOf = ({chain, mint}) => JSON.stringify([chain, mint]);
const poolKeyOf = ({chain, mint, pool}) => JSON.stringify([chain, mint, pool]);
const exactIdentity = value => address(value?.chain) && address(value?.mint) && address(value?.pool) && value.mint !== value.pool;
const priority = {ENTRY_ELIGIBLE: 2, WATCH: 1, BLOCK: 0};

function quoteBudget(now, fx) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fx?.rateDate ?? '') || !Number.isFinite(fx?.usdPerEur) ||
      fx.usdPerEur <= 0 || fx.usdPerEur > 10) return null;
  const rateTime = Date.parse(`${fx.rateDate}T00:00:00.000Z`);
  if (!Number.isFinite(rateTime) || new Date(rateTime).toISOString().slice(0, 10) !== fx.rateDate ||
      rateTime > now || now - rateTime > MAX_FX_AGE_MS) return null;
  const spendEur = (TOP10_POLICY.stakeCents - TOP10_POLICY.entryFeeReserveCents) / 100;
  const amount = Math.floor(spendEur * fx.usdPerEur * 1_000_000);
  return positiveInt(amount) ? String(amount) : null;
}

function portfolioCapacity(portfolio) {
  const {cashCents, openPositions, entriesLastHour} = portfolio ?? {};
  if (!nonnegativeInt(cashCents) || !nonnegativeInt(entriesLastHour) || !Array.isArray(openPositions) ||
      openPositions.length > TOP10_POLICY.maxPositions || openPositions.some(row => !exactIdentity(row))) {
    throw new Error('PORTFOLIO_INPUT_INVALID');
  }
  const openAssets = new Set(openPositions.map(keyOf));
  if (openAssets.size !== openPositions.length) throw new Error('DUPLICATE_OPEN_ASSET');
  const limits = {
    cash: Math.floor(cashCents / TOP10_POLICY.stakeCents),
    positions: TOP10_POLICY.maxPositions - openPositions.length,
    hourly: Math.max(0, TOP10_POLICY.maxEntriesPerHour - entriesLastHour),
  };
  return {openAssets, limits, slots: Math.min(limits.cash, limits.positions, limits.hourly)};
}

function rankOrder(left, right) {
  return priority[right.action] - priority[left.action] || (right.score ?? -1) - (left.score ?? -1) ||
    Number(left.pool > right.pool) - Number(left.pool < right.pool) ||
    Number(left.assetKey > right.assetKey) - Number(left.assetKey < right.assetKey);
}

function verifiedWindow(market, now) {
  if (!market) return null;
  const {observedAt, receivedAt, previousObservedAt, previousReceivedAt, sourceId} = market;
  if (![observedAt, receivedAt, previousObservedAt, previousReceivedAt].every(positiveInt) || !address(sourceId)) {
    return 'MARKET_WINDOW_RECEIPTS_MISSING';
  }
  const windowDistance = observedAt - previousObservedAt;
  if (receivedAt < observedAt || receivedAt > now || previousReceivedAt < previousObservedAt ||
      previousReceivedAt > observedAt || windowDistance < 300_000 || windowDistance > 420_000) {
    return 'MARKET_WINDOWS_NOT_DISJOINT_OR_NOT_AVAILABLE';
  }
  return null;
}

/** Evaluate one time slice of trusted collector input. All results are advisory. */
export function evaluateTopTen({now, inputKind, candidates, portfolio, fx = null, exitQuotes = []} = {}) {
  if (!positiveInt(now) || now > 8.64e15 || !ALLOWED_MODES.has(inputKind) ||
      !Array.isArray(candidates) || candidates.length > MAX_ROWS || !Array.isArray(exitQuotes) || exitQuotes.length > MAX_ROWS) {
    throw new Error('STRATEGY_INPUT_INVALID');
  }
  const {openAssets, limits, slots} = portfolioCapacity(portfolio);
  const requestedUsdcRaw = quoteBudget(now, fx);

  const quoteByPool = new Map();
  const ambiguousExits = new Set();
  for (const quote of exitQuotes) {
    if (!exactIdentity(quote)) continue;
    const key = poolKeyOf(quote);
    if (quoteByPool.has(key)) ambiguousExits.add(key);
    quoteByPool.set(key, quote);
  }
  const exits = portfolio.openPositions.map(position => {
    const key = poolKeyOf(position);
    const sell = ambiguousExits.has(key) ? null : quoteByPool.get(key);
    const exit = evaluateExit({now, position, sell});
    if (ambiguousExits.has(key) && exit.quoteIssue === 'SELL_QUOTE_MISSING') exit.quoteIssue = 'DUPLICATE_SELL_QUOTES';
    return {chain: position.chain, mint: position.mint, pool: position.pool, ...exit};
  });

  const entryAssessments = candidates.map(candidate => {
    const windowIssue = verifiedWindow(candidate?.market, now);
    const market = windowIssue ? null : candidate?.market;
    const assessment = evaluateEntry({now, candidate: {...candidate, market, requestedUsdcRaw}});
    const classification = candidate?.classification;
    if (windowIssue) assessment.reasons.push(windowIssue);
    if (classification !== 'MEME') assessment.reasons.push(classification === 'OTHER' ? 'OUTSIDE_MEME_SCOPE' : 'CLASSIFICATION_UNVERIFIED');
    if (assessment.action === 'ENTRY_ELIGIBLE' && classification !== 'MEME') assessment.action = 'WATCH';
    return {
      ...assessment, assetKey: exactIdentity(candidate) ? keyOf(candidate) : null,
      poolKey: exactIdentity(candidate) ? poolKeyOf(candidate) : null,
    };
  });
  const poolCounts = new Map();
  const adverseAssets = new Set();
  for (const row of entryAssessments) {
    if (row.poolKey) poolCounts.set(row.poolKey, (poolCounts.get(row.poolKey) ?? 0) + 1);
    if (row.assetKey && row.reasons.includes('RISK_BLOCKED')) adverseAssets.add(row.assetKey);
  }

  const bestByAsset = new Map();
  const excluded = [];
  for (const assessment of entryAssessments) {
    const {assetKey, poolKey, ...row} = assessment;
    const reasons = [...row.reasons];
    if (!assetKey) reasons.push('IDENTITY_INVALID');
    if (poolCounts.get(poolKey) > 1) reasons.push('DUPLICATE_POOL_INPUT');
    if (adverseAssets.has(assetKey) && !reasons.includes('RISK_BLOCKED')) reasons.push('ASSET_RISK_BLOCKED');
    if (openAssets.has(assetKey)) reasons.push('ALREADY_OPEN');
    if (row.action === 'BLOCK' || !row.marketQualified || reasons.includes('OUTSIDE_MEME_SCOPE') || reasons.length > row.reasons.length) {
      excluded.push({...row, reasons});
      continue;
    }
    const current = bestByAsset.get(assetKey);
    const value = {...row, assetKey};
    if (!current || rankOrder(value, current) < 0) bestByAsset.set(assetKey, value);
  }

  const signals = [];
  const rankings = [...bestByAsset.values()].sort(rankOrder);
  const top10 = rankings.slice(0, TOP10_POLICY.maxPositions).map(({assetKey, ...row}, index) => {
    const rank = index + 1;
    const signal = row.action === 'ENTRY_ELIGIBLE' && row.score != null && signals.length < slots;
    if (signal) signals.push({rank, chain: row.chain, mint: row.mint, pool: row.pool, stakeCents: TOP10_POLICY.stakeCents});
    const decision = signal ? 'ENTRY_SIGNAL' : row.action === 'ENTRY_ELIGIBLE' ? 'PORTFOLIO_LIMIT' : 'WATCH';
    return {...row, rank, decision};
  });

  return {
    schema: 'a02.top10-review.v1', mode: 'PAPER_ONLY', no_trade: true, inputKind,
    evaluatedAt: new Date(now).toISOString(), candidateCount: candidates.length,
    requestedUsdcRaw, top10, signals, exits, excluded,
    rankedAssetCount: rankings.length, slots, limits, paperBookings: 0,
  };
}
