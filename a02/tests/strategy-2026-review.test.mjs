import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import '../research/strategy-2026/a02-year-analysis/archive.test.mjs';
import '../research/strategy-2026/a02-year-analysis/movements.test.mjs';
import '../research/strategy-2026/a02-year-analysis/watch-replay.test.mjs';
import '../research/strategy-2026/a02-pumpswap-pilot/pumpswap-events.test.mjs';
import '../research/strategy-2026/a02-pumpswap-pilot/quote-probe.test.mjs';
import '../research/strategy-2026/a02-pumpswap-pilot/stream.test.mjs';
import '../research/strategy-2026/a02-top10/entry-signals.test.mjs';
import '../research/strategy-2026/a02-top10/exit-signals.test.mjs';
import '../research/strategy-2026/a02-top10/top10.test.mjs';
import '../research/strategy-2026/a02-phase6/archive-market.test.mjs';
import '../research/strategy-2026/a02-phase6/execution-audit.test.mjs';
import '../research/strategy-2026/a02-phase6/price-path.test.mjs';

const research = path => new URL(`../research/strategy-2026/${path}`, import.meta.url);

test('Phase 5 reproduces the blocked result for the confirmed real PumpSwap pool without a booking', () => {
  const command = fileURLToPath(research('a02-top10/replay-pumpswap.mjs'));
  const pilot = fileURLToPath(research('evidence/A02_PUMPSWAP_PILOT_LIVE.json'));
  const expected = JSON.parse(readFileSync(research('evidence/pumpswap-observation-result.json'), 'utf8'));
  const actual = JSON.parse(execFileSync(process.execPath, [command, pilot], {encoding: 'utf8'}));
  assert.deepEqual(actual, expected);
  assert.equal(actual.evidence.quoteReason, 'DIRECT_ROUTE_POOL_MISMATCH');
  assert.equal(actual.strategy.signals.length, 0);
  assert.equal(actual.strategy.paperBookings, 0);
});

test('Phase 5 reproduces the archived exact-pool P=NIS market decision', () => {
  const command = fileURLToPath(research('a02-top10/top10-cli.mjs'));
  const sample = fileURLToPath(research('evidence/archive-observation-input.json'));
  const expected = JSON.parse(readFileSync(research('evidence/archive-observation-result.json'), 'utf8'));
  const actual = JSON.parse(execFileSync(process.execPath, [command, sample], {encoding: 'utf8'}));
  assert.deepEqual(actual, expected);
  assert.deepEqual(actual.signals, []);
  assert.ok(actual.excluded[0].reasons.includes('PRICE_MOMENTUM_BELOW_MINIMUM'));
  assert.ok(actual.excluded[0].reasons.includes('BUY_SHARE_BELOW_MINIMUM'));
});

test('Phase 6 reproduces the published historical result and keeps price estimates separate from execution proof', () => {
  const command = fileURLToPath(research('a02-phase6/report-phase6.mjs'));
  const market = fileURLToPath(research('evidence/phase6-market-screen.json'));
  const marks = fileURLToPath(research('evidence/phase6-price-marks.json'));
  const expected = JSON.parse(readFileSync(research('evidence/phase6-backtest-report.json'), 'utf8'));
  const actual = JSON.parse(execFileSync(process.execPath, [command, market, marks], {encoding: 'utf8'}));
  assert.deepEqual(actual, expected);
  assert.equal(actual.historicalExecutionEvidence.checkedObservations, 16);
  assert.equal(actual.historicalExecutionEvidence.quoteEstimates, 0);
  assert.equal(actual.historicalExecutionEvidence.realizedPnlCents, null);
  assert.equal(actual.historicalExecutionEvidence.paperBookings, 0);
  const standard = actual.priceMarkSensitivity.scenarios.find(scenario => scenario.scenario.name === 'BASE_COST');
  assert.equal(standard.exitMarks, 1);
  assert.equal(standard.openPositions.length, 3);
  assert.equal(standard.paperBookings, 0);
});
