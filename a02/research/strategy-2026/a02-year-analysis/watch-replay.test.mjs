import assert from 'node:assert/strict';
import test from 'node:test';
import {classifyWatch, replayWatch} from './watch-replay.mjs';

const origin = Date.parse('2026-12-01T00:00:00.000Z');
const hour = 3600;
const stamp = seconds => new Date(origin + seconds * 1000).toISOString();
const complete = {liquidity_usd: 10_000, volume_5m_usd: 10_000, buys_5m: 51, sells_5m: 49};

function point(observed, price_usd, overrides = {}) {
  return {
    chain_id: 'solana', contract_address: 'asset-1', pool_address: 'pool-1', source_id: 'provider-1',
    observed_at: stamp(observed), received_at: stamp(observed), price_usd, ...complete, ...overrides,
  };
}

function run(rows, end = 48 * hour, start = 0) {
  return replayWatch([rows], {start: stamp(start), end: stamp(end)});
}

test('WATCH requires threshold-inclusive values, a positive price and a strict buy majority', () => {
  assert.deepEqual(classifyWatch(point(0, 0.001)), {status: 'WATCH', missing: []});
  assert.equal(classifyWatch(point(0, 1, {buys_5m: 50, sells_5m: 50})).status, 'NO_TRIGGER');
  assert.equal(classifyWatch(point(0, 1, {buys_5m: 51, sells_5m: 48})).status, 'NO_TRIGGER');
  assert.equal(classifyWatch(point(0, 1, {liquidity_usd: 9999})).status, 'NO_TRIGGER');
  assert.equal(classifyWatch(point(0, 1, {volume_5m_usd: 9999})).status, 'NO_TRIGGER');
  assert.deepEqual(classifyWatch(point(0, 0, {volume_5m_usd: null, volume_1h_usd: 1e6, sells_5m: 1.1})),
    {status: 'EVIDENCE_MISSING', missing: ['price_usd', 'volume_5m_usd', 'sells_5m']});
  assert.equal(classifyWatch(point(0, 1, {buys_5m: 0, sells_5m: 0})).status, 'NO_TRIGGER');
});

test('only strict receipts count: earliest qualifying point and lead time use their actual receipts', () => {
  const report = run([
    point(0, 1, {received_at: stamp(2)}), point(1, 1.2, {received_at: stamp(2)}),
    point(4, 1.5, {received_at: stamp(6)}), point(7, 1.9, {received_at: stamp(11)}),
    point(8, 2, {received_at: stamp(11)}), point(9, 2.2, {received_at: stamp(12)}),
  ]);
  const [detail] = report.episode_details;
  assert.equal(report.doubling_episodes.total, 1);
  assert.equal(detail.status, 'EARLY_WATCH');
  assert.equal(detail.first_early_watch.received_at, stamp(6));
  assert.equal(detail.evaluable_pre_threshold_samples, 1);
  assert.equal(detail.pre_stage_ms, 4000);
  assert.equal(detail.lead_time_ms, 5000);
  assert.deepEqual(report.early_watch_timing_ms.lead_time, {count: 1, min: 5000, median: 5000, max: 5000});
  assert.equal(report.watch_universe.early_for_detected_double, 1);
  assert.equal(report.watch_universe.at_or_after_known_double, 3);
});

test('counts evaluable misses separately from missing evidence and absent pre-threshold samples', () => {
  const report = run([
    point(0, 1), point(60, 2),
    point(0, 1, {pool_address: 'pool-2'}), point(30, 1.3, {pool_address: 'pool-2', volume_5m_usd: null}),
    point(60, 2, {pool_address: 'pool-2'}),
    point(0, 1, {pool_address: 'pool-3'}), point(30, 1.3, {pool_address: 'pool-3', volume_5m_usd: 0}),
    point(60, 2, {pool_address: 'pool-3'}),
  ]);
  assert.equal(report.doubling_episodes.EARLY_WATCH, 0);
  assert.equal(report.doubling_episodes.NO_INTERVENING_SAMPLE, 1);
  assert.equal(report.doubling_episodes.MISSING_REQUIRED_EVIDENCE, 1);
  assert.equal(report.doubling_episodes.MISSED_WITH_EVALUABLE_OPPORTUNITY, 1);
  assert.equal(report.watch_universe.missing_by_field.volume_5m_usd, 1);
  assert.equal(report.watch_universe.evaluable, 7);
});

test('exact providers, pools, mints and chains cannot provide another series with early evidence', () => {
  const report = run([
    point(0, 1), point(60, 2), point(30, 1.5, {source_id: 'provider-2'}),
    point(30, 1.5, {pool_address: 'pool-2'}), point(30, 1.5, {contract_address: 'asset-2'}),
    point(30, 1.5, {chain_id: 'other-chain'}),
  ]);
  assert.equal(report.watch_universe.series_with_watch, 5);
  assert.equal(report.watch_universe.watch_attempts, 6);
  assert.equal(report.watch_universe.early_for_detected_double, 0);
  assert.equal(report.doubling_episodes.NO_INTERVENING_SAMPLE, 1);
});

test('future and retrograde receipts cannot make a previously missed threshold an early hit', () => {
  const report = run([
    point(0, 1), point(60, 2), point(30, 1.5, {received_at: stamp(90)}),
    point(120, 2.5, {received_at: stamp(601)}),
  ], 600);
  assert.equal(report.doubling_episodes.NO_INTERVENING_SAMPLE, 1);
  assert.equal(report.exclusions.after_cutoff, 1);
  assert.equal(report.exclusions.nonadvancing_observation, 1);
  assert.equal(report.episode_details[0].first_early_watch, null);
});

test('same receipt conflicts do not qualify and complementary partial rows stay incomplete', () => {
  const report = run([
    point(0, 1), point(20, 1.3, {volume_5m_usd: null}), point(20, 1.3, {sells_5m: null}),
    point(40, 1.6), point(40, 1.6, {buys_5m: 62}), point(60, 2),
  ]);
  assert.equal(report.exclusions.conflicting_timestamp, 1);
  assert.equal(report.exclusions.nonconflicting_same_receipt_duplicates, 1);
  assert.equal(report.watch_universe.early_for_detected_double, 0);
  assert.equal(report.watch_universe.missing_required_evidence, 1);
});

test('a later contradiction remains excluded without retrospectively removing an observed WATCH', () => {
  const report = run([
    point(0, 1), point(10, 1.3, {received_at: stamp(11)}), point(20, 2),
    point(10, 1.6, {received_at: stamp(25)}),
  ]);
  assert.equal(report.exclusions.conflicting_timestamp, 1);
  assert.equal(report.doubling_episodes.EARLY_WATCH, 1);
  assert.equal(report.doubling_episodes.censored_after_threshold, 1);
  assert.equal(report.episode_details[0].first_early_watch.received_at, stamp(11));
});

test('a 24 hour label requires price follow-up observed by cutoff and within the attempt horizon', () => {
  const report = run([
    point(0, 1), point(hour, 1.1, {buys_5m: 20}), point(24 * hour, 1.2, {buys_5m: 20}),
    point(0, 1, {pool_address: 'pool-2'}), point(25 * hour, 1.1, {pool_address: 'pool-2', buys_5m: 20}),
    point(0, 1, {pool_address: 'pool-3'}), point(hour, 1.1, {pool_address: 'pool-3', buys_5m: 20}),
    point(24 * hour, 1.1, {pool_address: 'pool-3', buys_5m: 20, received_at: stamp(49 * hour)}),
  ]);
  assert.equal(report.watch_universe.watch_attempts, 3);
  assert.equal(report.watch_universe.no_associated_double_with_sampled_followup, 1);
  assert.equal(report.watch_universe.incomplete_followup, 2);
  assert.equal(report.doubling_episodes.total, 0);
});

test('samples available simultaneously with a delayed WATCH do not establish later follow-up', () => {
  const receipt = stamp(24 * hour);
  const report = run([
    point(0, 1, {received_at: receipt}), point(hour, 1.1, {received_at: receipt, buys_5m: 20}),
    point(24 * hour, 1.2, {received_at: receipt, buys_5m: 20}),
  ]);
  assert.equal(report.watch_universe.watch_attempts, 1);
  assert.equal(report.watch_universe.incomplete_followup, 1);
  assert.equal(report.watch_universe.no_associated_double_with_sampled_followup, 0);
});

test('warmup can provide causal context without entering the in-window WATCH denominator', () => {
  const report = run([point(10, 1), point(20, 1.5), point(40, 2)], 600, 30);
  assert.equal(report.doubling_episodes.EARLY_WATCH, 1);
  assert.equal(report.doubling_episodes.first_watch_in_warmup, 1);
  assert.equal(report.watch_universe.watch_attempts, 1);
  assert.equal(report.watch_universe.early_for_detected_double, 0);
  assert.equal(report.watch_universe.at_or_after_known_double, 1);
});
