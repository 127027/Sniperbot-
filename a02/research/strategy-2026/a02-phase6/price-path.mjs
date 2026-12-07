import {TOP10_POLICY} from '../a02-top10/top10.mjs';
import {EXIT_HYPOTHESES} from '../a02-top10/exit-signals.mjs';
import {ENTRY_POLICY} from '../a02-top10/entry-signals.mjs';
import {COST_MODEL_POLICY, modelCostSensitivity} from './execution-audit.mjs';

const MAX_NEXT_MARK_MS = COST_MODEL_POLICY.maxExitMarkDelayMs;
const HOUR_MS = 3_600_000;
const utc = value => new Date(value).toISOString();
const exactPart = value => typeof value === 'string' && value.length > 0 && !/\s/.test(value);
const series = row => JSON.stringify([row.chain, row.mint, row.pool, row.sourceId]);
const asset = row => JSON.stringify([row.chain, row.mint]);
const sortId = (left, right) => left > right ? 1 : left < right ? -1 : 0;
const evidence = row => [row.chain, row.mint, row.pool, row.sourceId].every(exactPart);
const amount = value => Number.isSafeInteger(value) && value >= 0;
const time = value => Number.isSafeInteger(value) && value > 0 && value <= 8.64e15;

/** Use only a newly observed, non-conflicting mark that was available by its receipt. */
function makeTimeline(candidates, samplePoints, cutoff) {
  const timeline = new Map();
  const knownSeries = new Set();
  function group(at) {
    if (!timeline.has(at)) timeline.set(at, {at, candidates: [], marks: new Map()});
    return timeline.get(at);
  }
  for (const candidate of candidates) {
    if (!evidence(candidate) || !time(candidate.at) || candidate.at > cutoff || !Number.isFinite(candidate.score)) continue;
    knownSeries.add(series(candidate));
    group(candidate.at).candidates.push(candidate);
  }
  const sortedMarks = samplePoints.filter(row => evidence(row) && knownSeries.has(series(row)) &&
    time(row.observedAt) && time(row.receivedAt) && row.observedAt <= row.receivedAt && row.receivedAt <= cutoff &&
    row.receivedAt - row.observedAt <= ENTRY_POLICY.marketMaxAgeMs && Number.isFinite(row.priceUsd) && row.priceUsd > 0)
    .sort((left, right) => left.receivedAt - right.receivedAt || right.observedAt - left.observedAt);
  const latest = new Map();
  for (const row of sortedMarks) {
    const key = series(row);
    const seen = latest.get(key);
    if (seen && seen.observedAt > row.observedAt) continue;
    if (seen?.observedAt === row.observedAt) {
      if (seen.receivedAt === row.receivedAt && (seen.priceUsd !== row.priceUsd || seen.liquidityUsd !== row.liquidityUsd)) {
        group(row.receivedAt).marks.set(key, null);
      }
      continue;
    }
    latest.set(key, row);
    if (!group(row.receivedAt).marks.has(key)) group(row.receivedAt).marks.set(key, row);
    const expires = row.receivedAt + EXIT_HYPOTHESES.maxHoldMs;
    if (expires <= cutoff) group(expires);
  }
  return [...timeline.values()].sort((left, right) => left.at - right.at);
}

function exitTrigger(position, proceeds) {
  const entry = TOP10_POLICY.stakeCents;
  const returnBps = (proceeds - entry) * 10_000 / entry;
  const peak = position.peakReturnBps;
  position.peakReturnBps = Math.max(peak, returnBps);
  if (returnBps <= EXIT_HYPOTHESES.hardStopBps) return 'HARD_STOP';
  if (peak >= EXIT_HYPOTHESES.trailArmBps && returnBps <= peak - EXIT_HYPOTHESES.trailRetraceBps) return 'TRAIL_RETRACE';
  return null;
}

function modeledProceeds(entry, mark, now, scenario) {
  const result = modelCostSensitivity({now, entry: {...entry, decisionAt: entry.receivedAt},
    exit: {...mark, decisionAt: mark.receivedAt}, stakeCents: TOP10_POLICY.stakeCents, scenarios: [scenario]});
  const proceeds = result.scenarios?.[0]?.modeledNetProceedsCents;
  return result.status === 'MODEL_ONLY' && amount(proceeds) ? proceeds : null;
}

/** Reprice market-qualified candidates under hypothetical costs. This never returns a verified fill. */
export function runPricePath({candidates, samplePoints, cutoff, scenario} = {}) {
  if (!Array.isArray(candidates) || !Array.isArray(samplePoints) || !time(cutoff) || !scenario) throw new Error('MARK_REPLAY_INPUT_INVALID');
  const timeline = makeTimeline(candidates, samplePoints, cutoff);
  const open = new Map();
  const pending = new Map();
  const markEvents = [];
  const exitAttempts = [];
  const gaps = {};
  const gap = reason => { gaps[reason] = (gaps[reason] ?? 0) + 1; };
  let entryTimes = [];
  let cash = TOP10_POLICY.startingCashCents;
  let closedMarkDeltaCents = 0;

  function capacity() {
    return Math.max(0, Math.min(Math.floor(cash / TOP10_POLICY.stakeCents), TOP10_POLICY.maxPositions - open.size,
      TOP10_POLICY.maxEntriesPerHour - entryTimes.length));
  }

  function recordExitAttempt(position, status, nextMarkAt = null) {
    const {at, reason} = position.exitIntent;
    const {chain, mint, pool, sourceId} = position.entry;
    exitAttempts.push({chain, mint, pool, sourceId, reason, status, at: utc(at),
      deadline: utc(at + MAX_NEXT_MARK_MS), nextMarkAt: nextMarkAt === null ? null : utc(nextMarkAt)});
  }

  for (const {at, marks, candidates: signals} of timeline) {
    entryTimes = entryTimes.filter(value => value > at - HOUR_MS);
    // Positions can only use follow-up marks from the same series. Pause on an evidence gap.
    for (const [id, position] of open) {
      if (position.exitIntent && at > position.exitIntent.at + MAX_NEXT_MARK_MS) {
        gap('EXIT_MARK_WINDOW_ELAPSED');
        recordExitAttempt(position, 'EXIT_MARK_WINDOW_ELAPSED');
        position.exitIntent = null;
        position.elapsedExitWindows++;
      }
      if (at >= position.expires && !position.expiryStarted) {
        if (position.exitIntent) recordExitAttempt(position, 'REPLACED_BY_MAX_HOLD');
        position.exitIntent = {reason: 'MAX_HOLD_EXPIRED', at: position.expires};
        position.expiryStarted = true;
      }
      if (position.expiryStarted && !position.exitIntent) continue;
      const mark = marks.get(position.series);
      if (!mark || mark.observedAt < (position.exitIntent?.at ?? position.entry.receivedAt) || at === position.exitIntent?.at) continue;
      const proceeds = modeledProceeds(position.entry, mark, at, scenario);
      if (proceeds === null) {
        gap('POSITION_MARK_UNUSABLE');
        continue;
      }
      if (position.exitIntent) {
        const delta = proceeds - TOP10_POLICY.stakeCents;
        if (!amount(cash + proceeds) || !Number.isSafeInteger(closedMarkDeltaCents + delta)) {
          gap('PORTFOLIO_VALUE_OVERFLOW');
          continue;
        }
        cash += proceeds;
        closedMarkDeltaCents += delta;
        recordExitAttempt(position, 'EXIT_MARK_FOUND', at);
        markEvents.push({kind: 'EXIT_MARK', chain: mark.chain, mint: mark.mint, pool: mark.pool, sourceId: mark.sourceId,
          signaledAt: utc(position.exitIntent.at), at: utc(at), reason: position.exitIntent.reason,
          proceedsCents: proceeds, deltaCents: delta, cashCents: cash});
        open.delete(id);
        continue;
      }
      const reason = exitTrigger(position, proceeds);
      if (reason) position.exitIntent = {reason, at};
    }

    for (const [id, intent] of pending) {
      if (at > intent.at + MAX_NEXT_MARK_MS) {
        gap('ENTRY_MARK_WINDOW_ELAPSED');
        pending.delete(id);
        continue;
      }
      const mark = marks.get(intent.series);
      if (!mark || mark.observedAt < intent.at) continue;
      if (!Number.isFinite(mark.liquidityUsd) || mark.liquidityUsd < ENTRY_POLICY.minLiquidityUsd) {
        gap('ENTRY_MARK_LIQUIDITY_UNVERIFIED');
        continue;
      }
      pending.delete(id);
      if (!capacity()) {
        gap('CAPACITY_AT_ENTRY_MARK');
        continue;
      }
      cash -= TOP10_POLICY.stakeCents;
      entryTimes.push(at);
      open.set(id, {series: intent.series, entry: mark, peakReturnBps: 0, exitIntent: null,
        expires: at + EXIT_HYPOTHESES.maxHoldMs, expiryStarted: false, elapsedExitWindows: 0});
      markEvents.push({kind: 'ENTRY_MARK', chain: mark.chain, mint: mark.mint, pool: mark.pool, sourceId: mark.sourceId,
        signaledAt: utc(intent.at), at: utc(at), stakeCents: TOP10_POLICY.stakeCents, cashCents: cash});
    }

    signals.sort((left, right) => right.score - left.score || sortId(series(left), series(right)));
    for (const signal of signals) {
      const id = asset(signal);
      if (open.has(id) || pending.has(id)) { gap('ASSET_ALREADY_OPEN_OR_PENDING'); continue; }
      if (pending.size >= capacity()) { gap('SIGNAL_CAPACITY'); continue; }
      pending.set(id, {series: series(signal), at});
    }
  }

  for (const intent of pending.values()) gap(intent.at + MAX_NEXT_MARK_MS <= cutoff ? 'ENTRY_MARK_WINDOW_ELAPSED' : 'ENTRY_PENDING_AT_CUTOFF');
  const openPositions = [...open.values()].map(position => {
    const {entry, exitIntent, elapsedExitWindows} = position;
    const elapsedLast = exitIntent && exitIntent.at + MAX_NEXT_MARK_MS <= cutoff;
    if (exitIntent) {
      const status = elapsedLast ? 'EXIT_MARK_WINDOW_ELAPSED' : 'EXIT_PENDING_AT_CUTOFF';
      gap(status);
      recordExitAttempt(position, status);
    }
    return {chain: entry.chain, mint: entry.mint, pool: entry.pool, sourceId: entry.sourceId,
      enteredAt: utc(entry.receivedAt), costCents: TOP10_POLICY.stakeCents,
      elapsedExitWindows: elapsedExitWindows + Number(Boolean(elapsedLast)),
      exitStatus: exitIntent && !elapsedLast ? 'EXIT_PENDING_AT_CUTOFF' :
        elapsedExitWindows > 0 || elapsedLast ? 'OPEN_AFTER_EXIT_MARK_GAP' : 'OPEN'};
  });
  const exits = markEvents.filter(row => row.kind === 'EXIT_MARK');
  return {
    schema: 'a02.price-path-proxy.v1', mode: 'PAPER_ONLY', scope: 'MARK_ONLY_COST_SCENARIO', scenario,
    startingCashCents: TOP10_POLICY.startingCashCents, stakeCents: TOP10_POLICY.stakeCents,
    maxPositions: TOP10_POLICY.maxPositions, maxEntriesPerHour: TOP10_POLICY.maxEntriesPerHour,
    maxNextMarkMs: MAX_NEXT_MARK_MS, cutoff: utc(cutoff), candidateSignalsInput: candidates.length,
    entryMarks: markEvents.length - exits.length, exitMarks: exits.length,
    lossExitMarks: exits.filter(row => row.deltaCents < 0).length,
    cashCents: cash, closedMarkDeltaCents, openPositions, gaps, markEvents, exitAttempts,
    verifiedFills: 0, paperBookings: 0,
  };
}
