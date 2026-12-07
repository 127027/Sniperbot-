const DAY_MS = 86_400_000;
const MAX_DATE_MS = 8_640_000_000_000_000;
const BPS = 10_000n;
const MAX_SAFE_INT = BigInt(Number.MAX_SAFE_INTEGER);
const RAW_QUANTITY = /^[1-9][0-9]{0,77}$/;
const BIGINT_BPS = /^(?:0|-?[1-9][0-9]{0,20})$/;
const identityFields = ['chain', 'mint', 'pool'];

export const EXIT_HYPOTHESES = Object.freeze({
  hardStopBps: -1500,
  trailArmBps: 2500,
  trailRetraceBps: 1200,
  maxHoldMs: 21 * DAY_MS,
  maxQuoteAgeMs: 60_000,
});

const epochMs = value => Number.isSafeInteger(value) && value >= 0 && value <= MAX_DATE_MS;
const identityPart = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && value === value.trim();
const quantity = value => typeof value === 'string' && RAW_QUANTITY.test(value);
const normBps = value => Number.isSafeInteger(value) || typeof value === 'string' && BIGINT_BPS.test(value) ?
  BigInt(value) : null;
const reportBps = value => value === null ? null : value <= MAX_SAFE_INT && value >= -MAX_SAFE_INT ?
  Number(value) : value.toString();

function quoteIssue(sell, position, now) {
  if (!sell || typeof sell !== 'object') return 'SELL_QUOTE_MISSING';
  if (!identityFields.every(field => sell[field] === position[field])) return 'SELL_IDENTITY_MISMATCH';
  if (sell.exactPool !== true) return 'SELL_POOL_UNVERIFIED';
  if (sell.quantityRaw !== position.quantityRaw) return 'SELL_QUANTITY_MISMATCH';
  if (!epochMs(sell.observedAt)) return 'SELL_TIME_INVALID';
  if (sell.observedAt > now) return 'SELL_QUOTE_IN_FUTURE';
  if (sell.observedAt < position.openedAt) return 'SELL_QUOTE_BEFORE_POSITION';
  if (now - sell.observedAt > EXIT_HYPOTHESES.maxQuoteAgeMs) return 'SELL_QUOTE_STALE';
  if (!Number.isSafeInteger(sell.netProceedsCents) || sell.netProceedsCents < 0) return 'SELL_NET_PROCEEDS_INVALID';
  return null;
}

/**
 * Pure modeled exit signals; observedAt is when the conservative, fee-included SELL quote was available.
 * Caller supplies a persisted high-water return from previously admitted exact-quantity quotes (0 initially).
 * An EXIT describes a modeled decision. The position stays open and no fill or ledger state is created.
 * Cents are safe integers. Basis points are reported as integers, or decimal strings beyond safe integer range.
 */
export function evaluateExit({now, position, sell} = {}) {
  const peak = normBps(position?.peakNetReturnBps);
  const base = {
    status: 'MONITOR_GAP', reason: null, quoteIssue: null, actionable: false,
    modeledReturnBps: null, nextPeakNetReturnBps: reportBps(peak), quoteAgeMs: null,
    positionState: 'OPEN', filled: false,
  };
  const unverified = {...base, positionState: 'UNVERIFIED', nextPeakNetReturnBps: null};
  if (!epochMs(now)) return {...unverified, reason: 'EVALUATION_TIME_INVALID'};
  if (!position || !identityFields.every(field => identityPart(position[field])) || !epochMs(position.openedAt) ||
      !Number.isSafeInteger(position.entryCents) || position.entryCents <= 0 || !quantity(position.quantityRaw) ||
      peak === null || peak < -BPS) {
    return {...unverified, reason: 'POSITION_INVALID'};
  }
  if (position.openedAt > now) return {...unverified, reason: 'POSITION_OPEN_IN_FUTURE'};

  const expired = now - position.openedAt >= EXIT_HYPOTHESES.maxHoldMs;
  const issue = quoteIssue(sell, position, now);
  if (issue) {
    return expired ? {...base, status: 'EXIT_UNQUOTED', reason: 'MAX_HOLD_EXPIRED', quoteIssue: issue} :
      {...base, reason: issue, quoteIssue: issue};
  }

  const cost = BigInt(position.entryCents);
  const returnNumerator = (BigInt(sell.netProceedsCents) - cost) * BPS;
  const bps = returnNumerator / cost;
  const nextPeak = bps > peak ? bps : peak;
  const {hardStopBps, trailArmBps, trailRetraceBps} = EXIT_HYPOTHESES;
  const stop = returnNumerator <= BigInt(hardStopBps) * cost;
  const trail = peak >= BigInt(trailArmBps) && returnNumerator <= (peak - BigInt(trailRetraceBps)) * cost;
  const reason = stop ? 'HARD_STOP' : trail ? 'TRAIL_RETRACE' : expired ? 'MAX_HOLD_EXPIRED' : 'THRESHOLDS_NOT_MET';
  const actionable = reason !== 'THRESHOLDS_NOT_MET';
  return {...base, status: actionable ? 'EXIT' : 'HOLD', reason, actionable,
    modeledReturnBps: reportBps(bps), nextPeakNetReturnBps: reportBps(nextPeak), quoteAgeMs: now - sell.observedAt};
}
