import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { ENTRY_POLICY, evaluateEntry } from "../a02-top10/entry-signals.mjs";

const SOLANA = "solana:mainnet-beta";
const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/u;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;
const MINUTE = 60_000;
const PRIOR = Object.freeze({ min: 5 * MINUTE, max: 7 * MINUTE });
const HOUR = Object.freeze({ min: 60 * MINUTE, max: 70 * MINUTE });
const AS_OF_BASIS = "REQUEST_STARTED_AT";
const EXTERNAL_ENTRY_REASONS = new Set(["RISK_EVIDENCE_MISSING", "REQUESTED_AMOUNT_MISSING"]);

function parseUtc(value) {
  if (typeof value !== "string" || !ISO_UTC.test(value)) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? parsed : null;
}

function validPrice(value) {
  return Number.isFinite(value) && value > 0;
}

function validTradeCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function fingerprint(row) {
  return JSON.stringify([
    row.price_usd, row.liquidity_usd, row.volume_5m_usd, row.volume_1h_usd,
    row.market_cap_usd, row.buys_5m, row.sells_5m, row.observation_time_basis,
  ]);
}

function upperBound(sortedTimes, target) {
  let low = 0;
  let high = sortedTimes.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (sortedTimes[middle] <= target) low = middle + 1;
    else high = middle;
  }
  return low;
}

function nearestAnchor(current, times, seen, range, needsTradeCounts) {
  let evidenceIssue = "MISSING_AS_OF";
  for (let index = upperBound(times, current.observedMs - range.min) - 1;
       index >= 0 && times[index] >= current.observedMs - range.max; index -= 1) {
    const state = seen.get(times[index]);
    if (!state) continue;
    const anchor = state.first;
    if (state.conflicted) {
      evidenceIssue = "CONFLICT_AS_OF";
    } else if (anchor.receivedMs > current.observedMs) {
      if (evidenceIssue === "MISSING_AS_OF") evidenceIssue = "LATE_FOR_OBSERVATION";
    } else if (anchor.observation_time_basis !== AS_OF_BASIS || !validPrice(anchor.price_usd) ||
               (needsTradeCounts && ![anchor.buys_5m, anchor.sells_5m].every(validTradeCount))) {
      if (evidenceIssue === "MISSING_AS_OF") evidenceIssue = "FIELDS_OR_TIME_BASIS_INVALID";
    } else {
      return { anchor, evidenceIssue: null };
    }
  }
  return { anchor: null, evidenceIssue };
}

function pointReference(point) {
  return {
    point_hash: point.point_hash,
    observed_at: point.observed_at,
    received_at: point.received_at,
    price_usd: point.price_usd,
    liquidity_usd: point.liquidity_usd,
    observation_time_basis: point.observation_time_basis,
    origin: point.origin,
  };
}

function assessObservation(current, times, seen) {
  if (current.observation_time_basis !== AS_OF_BASIS) return { reasons: ["CURRENT_TIME_BASIS_UNKNOWN"] };
  if (!validPrice(current.price_usd)) return { reasons: ["CURRENT_PRICE_INVALID"] };

  const prior = nearestAnchor(current, times, seen, PRIOR, true);
  const hour = nearestAnchor(current, times, seen, HOUR, false);
  const reasons = [];
  if (!prior.anchor) reasons.push(`PRIOR_5M_ANCHOR_${prior.evidenceIssue}`);
  if (!hour.anchor) reasons.push(`HOUR_ANCHOR_${hour.evidenceIssue}`);
  if (reasons.length) return { reasons };

  const chain = current.chain_id, mint = current.contract_address, pool = current.pool_address;
  const market = {
    observedAt: current.observedMs,
    liquidityUsd: current.liquidity_usd,
    volume5mUsd: current.volume_5m_usd,
    buys5m: current.buys_5m,
    sells5m: current.sells_5m,
    buysPrev5m: prior.anchor.buys_5m,
    sellsPrev5m: prior.anchor.sells_5m,
    change5mPct: (current.price_usd / prior.anchor.price_usd - 1) * 100,
    change1hPct: (current.price_usd / hour.anchor.price_usd - 1) * 100,
  };
  const result = evaluateEntry({ now: current.receivedMs, candidate: { chain, mint, pool, market } });
  if (!result.marketQualified) {
    return {
      level: result.score === null ? "ANCHORS_MATCHED" : "MARKET_SCORED",
      reasons: result.reasons.filter(reason => !EXTERNAL_ENTRY_REASONS.has(reason)),
    };
  }
  return {
    level: "MARKET_QUALIFIED",
    reasons: [],
    qualified: {
      chain, mint, pool, source_id: current.source_id, ...pointReference(current),
      score: result.score,
      evidence: "SAME_PROVIDER_SNAPSHOT_MOMENTUM_ONLY",
      market: { ...market, receivedAt: current.receivedMs, sourceId: current.source_id,
        previousObservedAt: prior.anchor.observedMs, previousReceivedAt: prior.anchor.receivedMs },
      previous_5m_anchor: pointReference(prior.anchor),
      hour_anchor: pointReference(hour.anchor),
    },
  };
}

function dayCounts() {
  return {
    archived_rows: 0,
    duplicate_deliveries: 0,
    conflicting_deliveries: 0,
    invalid_rows: 0,
    unique_observation_times: 0,
    screened_observations: 0,
    both_anchors_available: 0,
    market_scored_observations: 0,
    market_qualified_observations: 0,
    exactSeries: new Set(),
    qualifiedSeries: new Set(),
    qualifiedPools: new Set(),
    qualifiedMints: new Set(),
    reasons: new Map(),
  };
}

function countReasons(counter, reasons) {
  for (const reason of reasons) counter.reasons.set(reason, (counter.reasons.get(reason) ?? 0) + 1);
}

function countAssessment(counter, assessment, exactSeriesKey, poolKey, mint) {
  counter.screened_observations += 1;
  countReasons(counter, assessment.reasons);
  if (!assessment.level) return;
  counter.both_anchors_available += 1;
  if (assessment.level === "ANCHORS_MATCHED") return;
  counter.market_scored_observations += 1;
  if (!assessment.qualified) return;
  counter.market_qualified_observations += 1;
  counter.qualifiedSeries.add(exactSeriesKey);
  counter.qualifiedPools.add(poolKey);
  counter.qualifiedMints.add(mint);
}

function summarizeCounter(counter) {
  const { exactSeries, qualifiedSeries, qualifiedPools, qualifiedMints, reasons, ...counts } = counter;
  return {
    ...counts,
    exact_series_observed: exactSeries.size,
    qualified_exact_series: qualifiedSeries.size,
    qualified_pools: qualifiedPools.size,
    qualified_mints: qualifiedMints.size,
    diagnostic_reason_counts: Object.fromEntries([...reasons].sort(([left], [right]) => left.localeCompare(right))),
  };
}

function screenSeries(rows, startMs, report) {
  const identity = rows[0];
  const seriesKey = JSON.stringify([identity.chain_id, identity.contract_address, identity.pool_address, identity.source_id]);
  const poolKey = JSON.stringify([identity.chain_id, identity.pool_address]);
  const validIdentity = BASE58_ADDRESS.test(identity.contract_address) &&
    BASE58_ADDRESS.test(identity.pool_address) && identity.contract_address !== identity.pool_address &&
    typeof identity.source_id === "string" && identity.source_id.length > 0;

  const points = [];
  for (const row of rows) {
    const observedMs = parseUtc(row.observed_at);
    const receivedMs = parseUtc(row.received_at);
    const reportDay = receivedMs !== null && receivedMs >= startMs ? row.received_at.slice(0, 10) : null;
    const counters = reportDay === null ? [] : report.counters(reportDay);
    for (const counter of counters) {
      counter.archived_rows += 1;
      if (validIdentity) counter.exactSeries.add(seriesKey);
    }
    if (!validIdentity || observedMs === null || receivedMs === null || receivedMs < observedMs) {
      for (const counter of counters) {
        counter.invalid_rows += 1;
        countReasons(counter, ["CURRENT_IDENTITY_OR_TIME_INVALID"]);
      }
      continue;
    }
    points.push({ ...row, observedMs, receivedMs, counters });
  }

  const times = [...new Set(points.map(point => point.observedMs))].sort((a, b) => a - b);
  const seen = new Map();
  let latestObserved = -Infinity;
  for (let index = 0; index < points.length;) {
    const receivedMs = points[index].receivedMs;
    const firstAtThisReceipt = [];
    // At a single receipt time all simultaneous deliveries are available together.
    while (index < points.length && points[index].receivedMs === receivedMs) {
      const current = points[index++];
      const signature = fingerprint(current);
      const previous = seen.get(current.observedMs);
      if (!previous) {
        seen.set(current.observedMs, { first: current, signature, conflicted: false });
        firstAtThisReceipt.push(current);
        for (const counter of current.counters) counter.unique_observation_times += 1;
      } else if (previous.signature === signature) {
        for (const counter of current.counters) counter.duplicate_deliveries += 1;
      } else {
        previous.conflicted = true;
        for (const counter of current.counters) {
          counter.conflicting_deliveries += 1;
          countReasons(counter, ["CONFLICTING_SAME_OBSERVATION"]);
        }
      }
    }

    for (const current of firstAtThisReceipt) {
      const latestBefore = latestObserved;
      latestObserved = Math.max(latestObserved, current.observedMs);
      if (current.counters.length === 0) continue;
      let assessment;
      if (seen.get(current.observedMs).conflicted) {
        assessment = { reasons: ["CURRENT_CONFLICT_AS_OF"] };
      } else if (current.observedMs < latestBefore) {
        assessment = { reasons: ["CURRENT_OUT_OF_ORDER"] };
      } else {
        assessment = assessObservation(current, times, seen);
      }
      for (const counter of current.counters) {
        countAssessment(counter, assessment, seriesKey, poolKey, identity.contract_address);
      }
      if (assessment.qualified) report.qualified.push(assessment.qualified);
    }
  }
}

function compareQualified(left, right) {
  return left.received_at.localeCompare(right.received_at) || left.observed_at.localeCompare(right.observed_at) ||
    left.mint.localeCompare(right.mint) || left.pool.localeCompare(right.pool) ||
    left.source_id.localeCompare(right.source_id) || left.point_hash.localeCompare(right.point_hash);
}

export function screenArchiveDatabase(db, { startUtc, endUtc } = {}) {
  const bounds = db.prepare(`SELECT min(received_at) AS first, max(received_at) AS last
    FROM market_points WHERE chain_id=?`).get(SOLANA);
  const start = startUtc ?? bounds.first;
  const end = endUtc ?? bounds.last;
  const startMs = parseUtc(start);
  const endMs = parseUtc(end);
  if ((start !== null || end !== null) && (startMs === null || endMs === null || startMs > endMs)) {
    throw new Error("Provide a valid ascending start and end in UTC with milliseconds");
  }
  const qualified = [];
  const totals = dayCounts();
  const days = new Map();
  const report = { qualified, counters: day => {
    if (!days.has(day)) days.set(day, dayCounts());
    return [totals, days.get(day)];
  }};

  if (startMs !== null && endMs !== null) {
    const warmup = new Date(startMs - HOUR.max).toISOString();
    const points = db.prepare(`SELECT point_hash, chain_id, contract_address, pool_address, source_id,
      observed_at, received_at, price_usd, liquidity_usd, volume_5m_usd, volume_1h_usd, market_cap_usd,
      buys_5m, sells_5m, observation_time_basis, origin FROM market_points
      WHERE chain_id=? AND received_at>=? AND received_at<=?
      ORDER BY chain_id, contract_address, pool_address, source_id, received_at, observed_at, point_hash`)
      .iterate(SOLANA, warmup, end);
    let activeKey = null;
    let rows = [];
    for (const point of points) {
      const key = JSON.stringify([point.chain_id, point.contract_address, point.pool_address, point.source_id]);
      if (key !== activeKey && rows.length) {
        screenSeries(rows, startMs, report);
        rows = [];
      }
      activeKey = key;
      rows.push(point);
    }
    if (rows.length) screenSeries(rows, startMs, report);
  }

  qualified.sort(compareQualified);
  return {
    schema: "a02.phase6.archive-market.v1",
    mode: "PAPER_ONLY",
    scope: "ALL_ARCHIVED_SOLANA_DEX_OBSERVATIONS_NO_AS_OF_MEME_CLASSIFICATION",
    timezone: "UTC",
    requested_received_window: { start_at: start, end_at_inclusive: end },
    archive_solana_received_bounds: { first_at: bounds.first, last_at: bounds.last },
    methodology: {
      decision_clock: "First archive receipt of each exact observation; receipt-day UTC counts.",
      exact_key: ["chain_id", "contract_address", "pool_address", "source_id"],
      prior_observation_distance_minutes: [5, 7],
      hour_observation_distance_minutes: [60, 70],
      anchor_availability: "Nearest valid observation within range and received by the current request start.",
      conflicts: "Conflicting values for one observation time invalidate it from first conflicting receipt onward. Earlier outcomes remain as originally knowable.",
      coverage_limit: "Request-start timestamps and provider aggregate fields do not establish the underlying transaction time, upstream cache age, or trade-by-trade window completeness.",
      classification_and_execution: "Market gates only. No as-of meme classification, holder risk PASS, execution quotes, simulated holdings, or trades inferred.",
      market_policy: ENTRY_POLICY,
    },
    totals: summarizeCounter(totals),
    daily: [...days].sort(([left], [right]) => left.localeCompare(right))
      .map(([date_utc, counter]) => ({ date_utc, ...summarizeCounter(counter) })),
    qualified_observations: qualified,
  };
}

export function screenArchive(file, options) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return screenArchiveDatabase(db, options);
  } finally {
    db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [file, startUtc, endUtc, ...extra] = process.argv.slice(2);
  if (!file || extra.length || Boolean(startUtc) !== Boolean(endUtc)) {
    console.error("Usage: node archive-market.mjs <read-only-archive.sqlite> [startUtc endUtc]");
    process.exitCode = 1;
  } else {
    try {
      console.log(JSON.stringify(screenArchive(file, { startUtc, endUtc }), null, 2));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
