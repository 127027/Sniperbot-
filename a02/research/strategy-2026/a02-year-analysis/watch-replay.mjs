import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {detectMovements, MAX_MOVEMENT_MS} from './movements.mjs';

export const WATCH_RULE = Object.freeze({minLiquidity: 10_000, minVolume5m: 10_000, minTrades5m: 100});
const START = '2025-12-31T23:00:00.000Z';
const END = '2026-12-05T14:42:44.000Z';
const identityFields = ['chain_id', 'contract_address', 'pool_address', 'source_id'];
const metrics = ['price_usd', 'liquidity_usd', 'volume_5m_usd', 'buys_5m', 'sells_5m'];
const utc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

function parseUtc(value) {
  if (typeof value !== 'string' || !utc.test(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === value.slice(0, 19) ? ms : NaN;
}

export function classifyWatch(point) {
  const missing = metrics.filter(field => {
    const value = point?.[field];
    if (field === 'buys_5m' || field === 'sells_5m') return !Number.isSafeInteger(value) || value < 0;
    return !Number.isFinite(value) || value < 0 || (field === 'price_usd' && value === 0);
  });
  if (missing.length) return {status: 'EVIDENCE_MISSING', missing};
  const {liquidity_usd, volume_5m_usd, buys_5m, sells_5m} = point;
  const qualifies = liquidity_usd >= WATCH_RULE.minLiquidity && volume_5m_usd >= WATCH_RULE.minVolume5m &&
    buys_5m + sells_5m >= WATCH_RULE.minTrades5m && buys_5m > sells_5m;
  return {status: qualifies ? 'WATCH' : 'NO_TRIGGER', missing};
}

function partition(batch, exclusions, cutoff) {
  const groups = new Map();
  for (const point of batch) {
    const tuple = identityFields.map(field => point?.[field]);
    const observed = parseUtc(point?.observed_at), received = parseUtc(point?.received_at);
    if (tuple.some(value => typeof value !== 'string' || !value.trim() || value.trim() !== value) ||
        !Number.isFinite(observed) || !Number.isFinite(received) || observed > received) {
      exclusions.invalid_identity_or_time++;
      continue;
    }
    if (received > cutoff) {
      exclusions.after_cutoff++;
      continue;
    }
    const key = JSON.stringify(tuple);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({point, observed, received});
  }
  return groups;
}

function conflict(first, second) {
  return metrics.some(field => Number.isFinite(first[field]) && Number.isFinite(second[field]) &&
    first[field] !== second[field]);
}

function causalRows(rows, exclusions) {
  rows.sort((a, b) => a.received - b.received || a.observed - b.observed);
  const visible = [], known = new Map();
  let latest = -Infinity;
  for (let index = 0; index < rows.length;) {
    let row = rows[index++];
    const duplicates = [row];
    while (index < rows.length && rows[index].received === row.received && rows[index].observed === row.observed) {
      duplicates.push(rows[index++]);
    }
    // Compare every available value, even if the first record omits that field.
    const shared = {};
    let inconsistent = false;
    for (const duplicate of duplicates) {
      if (conflict(shared, duplicate.point)) inconsistent = true;
      for (const field of metrics) if (Number.isFinite(duplicate.point[field])) shared[field] = duplicate.point[field];
    }
    const earlier = known.get(row.observed);
    if (inconsistent || (earlier && conflict(earlier, shared))) {
      exclusions.conflicting_timestamp++;
      latest = Math.max(latest, row.observed);
      continue;
    }
    if (row.observed <= latest) {
      exclusions.nonadvancing_observation++;
      continue;
    }
    exclusions.nonconflicting_same_receipt_duplicates += duplicates.length - 1;
    // A same-receipt complete snapshot may qualify. Never assemble metrics across snapshots.
    let decision = classifyWatch(row.point);
    for (const duplicate of duplicates.slice(1)) {
      const candidate = classifyWatch(duplicate.point);
      if (candidate.missing.length < decision.missing.length) {
        row = duplicate;
        decision = candidate;
      }
    }
    visible.push({...row, decision});
    known.set(row.observed, shared);
    latest = row.observed;
  }
  return visible;
}

function firstAfter(rows, key, time) {
  let lower = 0, upper = rows.length;
  while (lower < upper) {
    const middle = Math.floor((lower + upper) / 2);
    if (rows[middle][key] <= time) lower = middle + 1;
    else upper = middle;
  }
  return lower;
}

function describeTimes(details, key) {
  const values = details.flatMap(detail => detail[key] === null ? [] : [detail[key]]).sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  if (!values.length) return {count: 0, min: null, median: null, max: null};
  const median = values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
  return {count: values.length, min: values[0], median, max: values.at(-1)};
}

function inspectEpisode(episode, rows, matched, report, from) {
  const anchorReceipt = parseUtc(episode.anchor.received_at), anchorObserved = parseUtc(episode.anchor.observed_at);
  const doubleReceipt = parseUtc(episode.first_double.received_at);
  let valid = 0, missing = 0, firstWatch = null;
  for (let index = firstAfter(rows, 'received', anchorReceipt); index < rows.length; index++) {
    const row = rows[index];
    if (row.received >= doubleReceipt) break;
    if (row.observed <= anchorObserved) continue;
    if (row.decision.status === 'EVIDENCE_MISSING') {
      missing++;
      continue;
    }
    valid++;
    if (row.decision.status === 'WATCH') {
      firstWatch ??= row;
      matched.add(row);
    }
  }
  const status = firstWatch ? 'EARLY_WATCH' : valid ? 'MISSED_WITH_EVALUABLE_OPPORTUNITY' :
    missing ? 'MISSING_REQUIRED_EVIDENCE' : 'NO_INTERVENING_SAMPLE';
  const counts = report.doubling_episodes;
  counts.total++;
  counts[status]++;
  if (episode.end.censored) counts.censored_after_threshold++;
  if (firstWatch?.received < from) counts.first_watch_in_warmup++;
  const firstPoint = firstWatch?.point;
  report.episode_details.push({
    ...Object.fromEntries(identityFields.map(field => [field, episode[field]])),
    anchor: episode.anchor, first_double: episode.first_double, episode_end: episode.end,
    status, evaluable_pre_threshold_samples: valid, missing_evidence_pre_threshold_samples: missing,
    first_early_watch: firstPoint ? {
      observed_at: firstPoint.observed_at, received_at: firstPoint.received_at,
      ...Object.fromEntries(metrics.map(field => [field, firstPoint[field]])),
    } : null,
    pre_stage_ms: firstWatch ? firstWatch.received - anchorReceipt : null,
    lead_time_ms: firstWatch ? doubleReceipt - firstWatch.received : null,
  });
}

function analyzeUniverse(rows, episodes, matched, report, from) {
  const universe = report.watch_universe;
  const priceRows = rows.filter(row => row.point.price_usd > 0 && Number.isFinite(row.point.price_usd));
  const lastPrice = priceRows.at(-1);
  const episodeTimes = episodes.map(episode => ({first: parseUtc(episode.first_double.received_at), end: parseUtc(episode.end.at)}));
  let episodeIndex = 0, seen = false, evaluable = false, watched = false;
  for (const row of rows) {
    if (row.received < from) continue;
    seen = true;
    universe.observations++;
    if (row.decision.status === 'EVIDENCE_MISSING') {
      universe.missing_required_evidence++;
      for (const field of row.decision.missing) universe.missing_by_field[field]++;
      continue;
    }
    evaluable = true;
    universe.evaluable++;
    if (row.decision.status === 'NO_TRIGGER') continue;
    watched = true;
    universe.watch_attempts++;
    while (episodeIndex < episodeTimes.length && episodeTimes[episodeIndex].end < row.received) episodeIndex++;
    const episode = episodeTimes[episodeIndex];
    if (matched.has(row)) {
      universe.early_for_detected_double++;
    } else if (episode && (episode.first === row.received ||
        (episode.first < row.received && row.received < episode.end))) {
      universe.at_or_after_known_double++;
    } else {
      const deadline = row.observed + MAX_MOVEMENT_MS;
      const next = priceRows[firstAfter(priceRows, 'received', row.received)];
      if (lastPrice?.observed >= deadline && next?.observed <= deadline) {
        universe.no_associated_double_with_sampled_followup++;
      } else {
        universe.incomplete_followup++;
      }
    }
  }
  if (seen) universe.series_with_observations++;
  if (evaluable) universe.series_with_evaluable_evidence++;
  if (watched) universe.series_with_watch++;
}

/** exactSeries is an iterable of arrays. Each exact identity belongs to one batch. */
export function replayWatch(exactSeries, {start = START, end = END} = {}) {
  const from = parseUtc(start), to = parseUtc(end);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) throw Error('WATCH_REPLAY_WINDOW_INVALID');
  const report = {
    scope: 'OBSERVED_PAPER_ONLY_WATCH_REPLAY',
    window: {start, end}, rule: WATCH_RULE,
    methodology: {
      identity_fields: identityFields,
      timestamp_order: 'Evidence visible at receipt. Both anchor observation and anchor receipt must precede WATCH; first-double receipt must follow WATCH.',
      watch_attempt_unit: 'One qualifying, causally admitted observation. Repeated qualifying observations are counted individually.',
      warmup: 'Earlier receipts can support a doubling episode and are outside the in-window WATCH attempt denominator.',
      sampled_followup: 'The exact series has a price sample within 24 hours of WATCH observation and a sample at or beyond 24 hours, both received after WATCH and by cutoff. Gaps and unobserved moves remain possible.',
      outcome_scope: 'Observed episode association. Incomplete follow-up and cases covering the sampled 24-hour boundary are counted separately.',
      amounts: 'USD market observations. PAPER_ONLY diagnostic, zero order or fill accounting.',
    },
    exclusions: {invalid_identity_or_time: 0, after_cutoff: 0, conflicting_timestamp: 0,
      nonadvancing_observation: 0, nonconflicting_same_receipt_duplicates: 0},
    doubling_episodes: {total: 0, EARLY_WATCH: 0, MISSED_WITH_EVALUABLE_OPPORTUNITY: 0,
      MISSING_REQUIRED_EVIDENCE: 0, NO_INTERVENING_SAMPLE: 0, censored_after_threshold: 0, first_watch_in_warmup: 0},
    watch_universe: {series_with_observations: 0, series_with_evaluable_evidence: 0, series_with_watch: 0,
      observations: 0, missing_required_evidence: 0, evaluable: 0, watch_attempts: 0,
      early_for_detected_double: 0, at_or_after_known_double: 0, no_associated_double_with_sampled_followup: 0,
      incomplete_followup: 0, missing_by_field: Object.fromEntries(metrics.map(field => [field, 0]))},
    episode_details: [],
  };
  const processed = new Set();
  for (const batch of exactSeries) {
    for (const [exactKey, raw] of partition(batch, report.exclusions, to)) {
      if (processed.has(exactKey)) throw Error('WATCH_REPLAY_SPLIT_EXACT_SERIES');
      processed.add(exactKey);
      const rows = causalRows(raw, report.exclusions);
      const episodes = detectMovements(raw.map(row => row.point), {start, end});
      const matched = new Set();
      for (const episode of episodes) inspectEpisode(episode, rows, matched, report, from);
      analyzeUniverse(rows, episodes, matched, report, from);
    }
  }
  report.episode_details.sort((a, b) => a.first_double.received_at.localeCompare(b.first_double.received_at) ||
    identityFields.reduce((order, field) => order || a[field].localeCompare(b[field]), 0));
  report.early_watch_timing_ms = {
    pre_stage: describeTimes(report.episode_details, 'pre_stage_ms'),
    lead_time: describeTimes(report.episode_details, 'lead_time_ms'),
  };
  return report;
}

async function main() {
  const [file = fileURLToPath(new URL('./archive-20261205.sqlite', import.meta.url)), end = END] = process.argv.slice(2);
  if (!Number.isFinite(parseUtc(end)) || new Date(end).toISOString() !== end) throw Error('WATCH_REPLAY_CUTOFF_INVALID');
  const [{DatabaseSync}, {iterateExactSeries}] = await Promise.all([import('node:sqlite'), import('./archive.mjs')]);
  const db = new DatabaseSync(file, {readOnly: true});
  try {
    process.stdout.write(`${JSON.stringify(replayWatch(iterateExactSeries(db, START, end), {end}))}\n`);
  } finally {
    db.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
