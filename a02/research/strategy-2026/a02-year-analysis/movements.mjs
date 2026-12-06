// Causal screening of recorded USD samples. The output has no execution authority.
export const MAX_MOVEMENT_MS = 86_400_000;

const identityFields = ['chain_id', 'contract_address', 'pool_address', 'source_id'];
const measurementFields = ['liquidity_usd', 'volume_usd', 'volume_5m_usd', 'volume_1h_usd', 'volume_24h_usd',
  'volume_interval_ms', 'buys_5m', 'sells_5m'];
const utc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const asIso = ms => new Date(ms).toISOString();
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

function parseUtc(value) {
  if (typeof value !== 'string' || !utc.test(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && asIso(ms).slice(0, 19) === value.slice(0, 19) ? ms : NaN;
}

function bounds({start, end}) {
  const from = start === undefined ? -Infinity : parseUtc(start);
  const to = end === undefined ? Infinity : parseUtc(end);
  if (Number.isNaN(from) || Number.isNaN(to) || from > to) throw Error('MOVEMENT_WINDOW_INVALID');
  return {from, to};
}

function snapshot(point, observed, received) {
  const result = {observed_at: asIso(observed), received_at: asIso(received), price_usd: point.price_usd};
  for (const key of measurementFields) {
    if (Number.isFinite(point[key]) && point[key] >= 0) result[key] = point[key];
  }
  for (const key of ['price_basis', 'source_url']) {
    if (nonempty(point[key])) result[key] = point[key];
  }
  return result;
}

function conflicting(a, b) {
  return a.price_usd !== b.price_usd || measurementFields.some(key =>
    a[key] !== undefined && b[key] !== undefined && a[key] !== b[key]);
}

function percent(current, anchor) {
  const result = (current / anchor - 1) * 100;
  return Number.isFinite(result) ? result : null;
}

function inspectGroup({identity, rows}, window) {
  rows.sort((a, b) => a.received - b.received || a.observed - b.observed);
  const episodes = [], seen = new Map(), quarantined = new Set();
  let minimum = [], front = 0, latestObserved = -Infinity, active = null, rearmBelow = null;

  function resetBaseline() {
    minimum = [];
    front = 0;
  }

  function close(reason, at, observation, censored) {
    const {anchor, first, peak} = active;
    if (first.received >= window.from && first.received <= window.to) {
      episodes.push({...identity, anchor: anchor.point, first_double: first.point, peak: peak.point,
        end: {at: asIso(at), reason, censored, observation},
        growth_pct: percent(peak.point.price_usd, anchor.point.price_usd),
        first_double_growth_pct: percent(first.point.price_usd, anchor.point.price_usd),
        duration_ms: first.observed - anchor.observed, peak_duration_ms: peak.observed - anchor.observed,
        visible_delay_ms: first.received - anchor.received, threshold_observation_delay_ms: first.received - first.observed,
        window_limit_at: asIso(anchor.observed + MAX_MOVEMENT_MS), scope: 'OBSERVED_USD_MOVEMENT_ONLY'});
    }
    active = null;
    resetBaseline();
  }

  function quarantine(row) {
    if (quarantined.has(row.observed)) return;
    quarantined.add(row.observed);
    if (latestObserved - row.observed > MAX_MOVEMENT_MS) return;
    if (active) {
      rearmBelow = active.threshold;
      close('CONFLICTING_TIMESTAMP', row.received, null, true);
    } else resetBaseline();
    latestObserved = Math.max(latestObserved, row.observed);
  }

  for (let i = 0; i < rows.length;) {
    const row = rows[i++];
    let conflict = false;
    // At a shared receipt time every duplicate on this timestamp is already visible.
    while (i < rows.length && rows[i].received === row.received && rows[i].observed === row.observed) {
      if (conflicting(row.point, rows[i].point)) conflict = true;
      i++;
    }
    const previous = seen.get(row.observed);
    if (conflict || previous && conflicting(previous, row.point)) quarantine(row);
    if (quarantined.has(row.observed) || row.observed <= latestObserved) continue;
    seen.set(row.observed, row.point);
    latestObserved = row.observed;

    const price = row.point.price_usd;
    if (active) {
      if (row.observed - active.anchor.observed > MAX_MOVEMENT_MS) {
        rearmBelow = active.threshold;
        close('ANCHOR_WINDOW_EXPIRED', row.received, row.point, false);
      } else if (price < active.threshold) {
        close('BELOW_DOUBLE', row.received, row.point, false);
      } else {
        if (price > active.peak.point.price_usd) active.peak = row;
        continue;
      }
    }
    // A continuous above-threshold plateau after elapsed time is the same rise.
    if (rearmBelow !== null && price >= rearmBelow) continue;
    rearmBelow = null;

    while (front < minimum.length && row.observed - minimum[front].observed > MAX_MOVEMENT_MS) front++;
    const anchor = minimum[front];
    if (anchor && price >= anchor.point.price_usd * 2) {
      active = {anchor, first: row, peak: row, threshold: anchor.point.price_usd * 2};
      resetBaseline();
      continue;
    }
    while (minimum.length > front && minimum.at(-1).point.price_usd > price) minimum.pop();
    minimum.push(row);
    if (front > 1024 && front * 2 > minimum.length) {
      minimum = minimum.slice(front);
      front = 0;
    }
  }
  if (active) {
    const explicitCutoff = Number.isFinite(window.to);
    close(explicitCutoff ? 'WINDOW_END' : 'DATA_END', explicitCutoff ? window.to : rows.at(-1).received, null, true);
  }
  return episodes;
}

/**
 * Detect doubling episodes within exact chain/mint/pool/provider series.
 * The report interval includes first-double receipt endpoints. Earlier visible rows are warm-up.
 * Out-of-order observations and conflicting repeats are never retroactively applied.
 * The 24-hour price window uses observation timestamps. Evidence becomes eligible at receipt.
 */
export function detectMovements(points, options = {}) {
  if (!Array.isArray(points)) throw Error('MOVEMENT_INPUT_INVALID');
  const window = bounds(options), groups = new Map();
  for (const point of points) {
    if (!point || !identityFields.every(key => nonempty(point[key])) ||
        !Number.isFinite(point.price_usd) || point.price_usd <= 0) continue;
    const observed = parseUtc(point.observed_at), received = parseUtc(point.received_at);
    if (!Number.isFinite(observed) || !Number.isFinite(received) || observed > received || received > window.to) continue;
    const tuple = identityFields.map(key => point[key]);
    const key = JSON.stringify(tuple);
    if (!groups.has(key)) groups.set(key, {identity: Object.fromEntries(identityFields.map((field, i) => [field, tuple[i]])), rows: []});
    groups.get(key).rows.push({observed, received, point: snapshot(point, observed, received)});
  }
  return [...groups.values()].flatMap(group => inspectGroup(group, window)).sort((a, b) =>
    a.first_double.received_at.localeCompare(b.first_double.received_at) ||
    identityFields.reduce((order, key) => order || a[key].localeCompare(b[key]), 0));
}
