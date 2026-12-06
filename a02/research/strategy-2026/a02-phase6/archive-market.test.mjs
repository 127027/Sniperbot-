import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { screenArchiveDatabase } from "./archive-market.mjs";

const SOLANA = "solana:mainnet-beta";
const MINT = "8qaUqpEvLPLL7Yy8Qrh9U3Bm2XfQgaHRRSc3iDe7pump";
const POOL = "HDdRBMyVg8BXH8Zwz3EYLhsBfssS3RDncM16xa16bypB";
const OTHER_POOL = "Ebe72hdJDr7ucMMQ4zouygSHYPGAXea4KC7YxDZiAVH6";
const SOURCE = "dexscreener";
const iso = time => `2026-12-05T${time}Z`;

function row(point_hash, observed, received, overrides = {}) {
  return {
    point_hash,
    chain_id: SOLANA, contract_address: MINT, pool_address: POOL, source_id: SOURCE,
    observed_at: iso(observed), received_at: iso(received),
    price_usd: 100, liquidity_usd: 55_000, volume_5m_usd: 28_000, volume_1h_usd: 99_000,
    market_cap_usd: null, buys_5m: 12, sells_5m: 10,
    observation_time_basis: "REQUEST_STARTED_AT", origin: "COLLECTOR_JOURNAL",
    ...overrides,
  };
}

const hour = row("hour", "01:00:00.000", "01:00:00.500");
const prior = row("prior", "01:59:00.000", "01:59:00.500");
const current = row("current", "02:05:00.000", "02:05:01.000", {
  price_usd: 108, buys_5m: 21, sells_5m: 9,
});

function screen(rows, options) {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE market_points (
      point_hash TEXT PRIMARY KEY, chain_id TEXT, contract_address TEXT, pool_address TEXT,
      source_id TEXT, observed_at TEXT, received_at TEXT, price_usd REAL, liquidity_usd REAL,
      volume_5m_usd REAL, volume_1h_usd REAL, market_cap_usd REAL, buys_5m REAL, sells_5m REAL,
      observation_time_basis TEXT, origin TEXT
    )`);
    const insert = db.prepare(`INSERT INTO market_points VALUES (${Array(16).fill("?").join(",")})`);
    for (const point of rows) insert.run(...Object.values(point));
    return screenArchiveDatabase(db, options);
  } finally {
    db.close();
  }
}

test("chooses the nearest causal exact prior/hour anchors and preserves source-bound references", () => {
  const closerFive = row("near-5m", "02:00:00.000", "02:00:01.000");
  const closerHour = row("near-hour", "01:05:00.000", "01:05:01.000");
  const report = screen([current, hour, closerHour, prior, closerFive]);
  assert.equal(report.mode, "PAPER_ONLY");
  assert.equal(report.totals.archived_rows, 5);
  assert.equal(report.totals.market_qualified_observations, 1);
  assert.equal(report.totals.qualified_mints, 1);
  const [detail] = report.qualified_observations;
  assert.equal(detail.source_id, SOURCE);
  assert.equal(detail.point_hash, "current");
  assert.equal(detail.received_at, current.received_at);
  assert.equal(detail.previous_5m_anchor.point_hash, "near-5m");
  assert.equal(detail.hour_anchor.point_hash, "near-hour");
  assert.deepEqual(report.daily.map(day => [day.date_utc, day.market_qualified_observations]),
    [["2026-12-05", 1]]);
});

test("uses a farther in-range anchor when the nearest has a known conflict", () => {
  const closer = row("closer", "02:00:00.000", "02:00:00.500");
  const changed = { ...closer, point_hash: "conflict", price_usd: 101, received_at: iso("02:01:00.000") };
  const report = screen([hour, prior, closer, changed, current]);
  assert.equal(report.totals.conflicting_deliveries, 1);
  assert.equal(report.qualified_observations[0].previous_5m_anchor.point_hash, "prior");
});

test("a later correction cannot rewrite a completed past market decision", () => {
  const correction = { ...prior, point_hash: "correction", price_usd: 180, received_at: iso("02:05:05.000") };
  const endUtc = current.received_at;
  const before = screen([hour, prior, current, correction], { startUtc: hour.received_at, endUtc });
  const after = screen([hour, prior, current, correction]);
  assert.equal(before.totals.conflicting_deliveries, 0);
  assert.equal(after.totals.conflicting_deliveries, 1);
  assert.deepEqual(before.qualified_observations, after.qualified_observations);
});

test("labels arrivals after observation as late and rejects mixing provider or pool histories", () => {
  const late = { ...prior, received_at: iso("02:05:00.500") };
  const byOtherProvider = { ...prior, point_hash: "provider", source_id: "geckoterminal" };
  const byOtherPool = { ...prior, point_hash: "pool", pool_address: OTHER_POOL };
  const report = screen([hour, late, byOtherProvider, byOtherPool, current]);
  assert.equal(report.totals.diagnostic_reason_counts.PRIOR_5M_ANCHOR_LATE_FOR_OBSERVATION, 1);
  assert.equal(report.totals.market_qualified_observations, 0);

  const future = { ...late, received_at: iso("02:05:05.000") };
  const later = screen([hour, future, byOtherProvider, byOtherPool, current], {
    startUtc: current.received_at, endUtc: current.received_at,
  });
  assert.equal(later.totals.diagnostic_reason_counts.PRIOR_5M_ANCHOR_MISSING_AS_OF, 1);
  assert.equal(later.totals.diagnostic_reason_counts.PRIOR_5M_ANCHOR_LATE_FOR_OBSERVATION, undefined);
});

test("does not multiply retransmissions or double-count simultaneous conflicts as signals", () => {
  const duplicate = { ...current, point_hash: "retransmit", received_at: iso("02:05:03.000") };
  const duplicated = screen([hour, prior, current, duplicate]);
  assert.equal(duplicated.totals.archived_rows, 4);
  assert.equal(duplicated.totals.duplicate_deliveries, 1);
  assert.equal(duplicated.totals.unique_observation_times, 3);
  assert.equal(duplicated.totals.market_qualified_observations, 1);

  const simultaneous = { ...current, point_hash: "different", price_usd: 106 };
  const conflicted = screen([hour, prior, current, simultaneous]);
  assert.equal(conflicted.totals.conflicting_deliveries, 1);
  assert.equal(conflicted.totals.diagnostic_reason_counts.CURRENT_CONFLICT_AS_OF, 1);
  assert.equal(conflicted.totals.market_qualified_observations, 0);
});

test("rejects stale market fields and permits warmup observations without counting them", () => {
  const stale = { ...current, received_at: iso("02:06:30.001") };
  const report = screen([hour, prior, stale], {
    startUtc: current.observed_at, endUtc: stale.received_at,
  });
  assert.equal(report.totals.archived_rows, 1);
  assert.equal(report.totals.both_anchors_available, 1);
  assert.equal(report.totals.market_scored_observations, 0);
  assert.equal(report.totals.diagnostic_reason_counts.MARKET_STALE, 1);
  assert.equal(report.qualified_observations.length, 0);
});
