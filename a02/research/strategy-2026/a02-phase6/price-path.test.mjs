import assert from 'node:assert/strict';
import test from 'node:test';
import {EXIT_HYPOTHESES} from '../a02-top10/exit-signals.mjs';
import {runPricePath} from './price-path.mjs';

const start = Date.parse('2026-12-01T10:00:00.000Z');
const identity = {chain: 'solana:mainnet-beta', mint: 'synthetic-mint', pool: 'synthetic-pool', sourceId: 'synthetic-source'};
const scenario = {name: 'SYNTHETIC_ZERO_COST', buySlippageBps: 0, sellSlippageBps: 0, entryFeeCents: 0, exitFeeCents: 0};
const lead = overrides => ({...identity, at: start, score: 55, ...overrides});
const point = (ms, priceUsd, overrides) => ({...identity, observedAt: start + ms, receivedAt: start + ms,
  priceUsd, liquidityUsd: 50_000, ...overrides});
const run = (samplePoints, cutoff = start + 300_000, candidates = [lead()]) =>
  runPricePath({candidates, samplePoints, cutoff, scenario});

test('a modeled stop uses the strictly next same-provider observation and reports the loss', () => {
  const result = run([point(1000, 1), point(2000, 0.8), point(2500, 2, {sourceId: 'other'}), point(3000, 0.75)]);
  assert.equal(result.entryMarks, 1);
  assert.equal(result.exitMarks, 1);
  assert.equal(result.lossExitMarks, 1);
  assert.equal(result.cashCents, 48_750);
  assert.equal(result.closedMarkDeltaCents, -1250);
  assert.equal(result.markEvents[1].reason, 'HARD_STOP');
  assert.equal(result.exitAttempts[0].status, 'EXIT_MARK_FOUND');
  assert.equal(result.openPositions.length, 0);
  assert.equal(result.verifiedFills, 0);
  assert.equal(result.paperBookings, 0);
});

test('a trailing decision with insufficient next liquidity remains open after the next-mark window', () => {
  const result = run([point(1000, 1), point(2000, 1.5), point(3000, 1.3), point(4000, 1.2, {liquidityUsd: 500})]);
  assert.equal(result.cashCents, 45_000);
  assert.equal(result.exitMarks, 0);
  assert.equal(result.gaps.POSITION_MARK_UNUSABLE, 1);
  assert.equal(result.gaps.EXIT_MARK_WINDOW_ELAPSED, 1);
  assert.equal(result.openPositions[0].exitStatus, 'OPEN_AFTER_EXIT_MARK_GAP');
  assert.equal(result.exitAttempts[0].reason, 'TRAIL_RETRACE');
});

test('conflicting, earlier-observed, future, or illiquid entry marks do not consume cash', () => {
  const result = run([point(1000, 1), point(1000, 2), point(2000, 1, {liquidityUsd: null}),
    point(3000, 1, {observedAt: start - 1000}), point(400_000, 1)]);
  assert.equal(result.entryMarks, 0);
  assert.equal(result.cashCents, 50_000);
  assert.equal(result.gaps.ENTRY_MARK_WINDOW_ELAPSED, 1);
});

test('no more than ten high-priority assets consume the hypothetical portfolio budget', () => {
  const candidates = Array.from({length: 12}, (_, id) => lead({mint: `mint-${id}`, pool: `pool-${id}`, score: id}));
  const points = candidates.map(({mint, pool}) => point(1000, 1, {mint, pool}));
  const result = run(points, start + 1001, [...candidates].reverse());
  assert.equal(result.entryMarks, 10);
  assert.equal(result.cashCents, 0);
  assert.equal(result.gaps.SIGNAL_CAPACITY, 2);
  assert.ok(result.openPositions.every(row => !['mint-0', 'mint-1'].includes(row.mint)));
});

test('the 21-day clock creates a new request for a follow-up mark even on quiet data', () => {
  const expiry = 1000 + EXIT_HYPOTHESES.maxHoldMs;
  const exit = run([point(1000, 1), point(expiry, 1), point(expiry + 1000, 1.25)], start + expiry + 2000);
  assert.equal(exit.exitMarks, 1);
  assert.equal(exit.markEvents[1].reason, 'MAX_HOLD_EXPIRED');
  assert.equal(exit.markEvents[1].at, new Date(start + expiry + 1000).toISOString());
  const unquoted = run([point(1000, 1)], start + expiry + 120_001);
  assert.equal(unquoted.exitMarks, 0);
  assert.equal(unquoted.exitAttempts[0].status, 'EXIT_MARK_WINDOW_ELAPSED');
  assert.equal(unquoted.openPositions[0].elapsedExitWindows, 1);
});
