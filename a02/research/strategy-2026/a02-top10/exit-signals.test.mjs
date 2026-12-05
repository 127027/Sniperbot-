import assert from 'node:assert/strict';
import test from 'node:test';
import {evaluateExit, EXIT_HYPOTHESES} from './exit-signals.mjs';

const now = Date.parse('2026-12-05T19:24:56.000Z');
const identity = {chain: 'solana:mainnet-beta', mint: 'fixture-mint', pool: 'fixture-pool', quantityRaw: '990000'};
const position = {...identity, openedAt: now - 86_400_000, entryCents: 5000, peakNetReturnBps: 0};
const sell = {...identity, observedAt: now - 100, netProceedsCents: 5000, exactPool: true};

function decide(proceeds, changes = {}) {
  return evaluateExit({now, position: {...position, ...changes}, sell: {...sell, netProceedsCents: proceeds}});
}

test('a volume-independent exact fee-included quote meets the hard stop at exactly -15%', () => {
  assert.equal(decide(4251).status, 'HOLD');
  const stopped = decide(4250);
  assert.equal(stopped.status, 'EXIT');
  assert.equal(stopped.reason, 'HARD_STOP');
  assert.equal(stopped.modeledReturnBps, -1500);
  assert.equal(stopped.quoteAgeMs, 100);
  assert.equal(stopped.actionable, true);
  assert.equal(stopped.filled, false);
  assert.equal(stopped.positionState, 'OPEN');
  assert.equal(decide(0).modeledReturnBps, -10_000);
});

test('trail arms at a prior +25% and retraces 12 percentage points from the high-water mark', () => {
  const newPeak = decide(6250, {peakNetReturnBps: 2499});
  assert.equal(newPeak.status, 'HOLD');
  assert.equal(newPeak.nextPeakNetReturnBps, 2500);
  assert.equal(decide(5650, {peakNetReturnBps: 2499}).status, 'HOLD');
  assert.equal(decide(5651, {peakNetReturnBps: 2500}).status, 'HOLD');
  const trailed = decide(5650, {peakNetReturnBps: newPeak.nextPeakNetReturnBps});
  assert.equal(trailed.status, 'EXIT');
  assert.equal(trailed.reason, 'TRAIL_RETRACE');
  assert.equal(trailed.modeledReturnBps, 1300);
  assert.equal(trailed.nextPeakNetReturnBps, 2500);
  assert.equal(decide(4200, {peakNetReturnBps: 4000}).reason, 'HARD_STOP');
});

test('exact basis-point cross-multiplication keeps reporting rounding out of exit decisions', () => {
  const above = decide(11_302, {entryCents: 10_001, peakNetReturnBps: 2500});
  assert.equal(above.modeledReturnBps, 1300);
  assert.equal(above.status, 'HOLD');
  const below = decide(11_301, {entryCents: 10_001, peakNetReturnBps: 2500});
  assert.equal(below.reason, 'TRAIL_RETRACE');
  assert.equal(below.modeledReturnBps, 1299);
});

test('with a valid quote exact expiry can signal exit, a millisecond before it remains HOLD', () => {
  const {maxHoldMs} = EXIT_HYPOTHESES;
  const almostExpired = {...position, openedAt: now - maxHoldMs + 1};
  assert.equal(evaluateExit({now, position: almostExpired, sell}).status, 'HOLD');
  const expired = {...position, openedAt: now - maxHoldMs};
  const verdict = evaluateExit({now, position: expired, sell});
  assert.equal(verdict.status, 'EXIT');
  assert.equal(verdict.reason, 'MAX_HOLD_EXPIRED');
  assert.equal(verdict.filled, false);
  assert.equal(verdict.positionState, 'OPEN');
});

test('expiry without a valid matching quote is unquoted and preserves the open position', () => {
  const expired = {...position, openedAt: now - EXIT_HYPOTHESES.maxHoldMs, peakNetReturnBps: 6000};
  for (const [invalidSell, why] of [[undefined, 'SELL_QUOTE_MISSING'], [{...sell, pool: 'another-pool'}, 'SELL_IDENTITY_MISMATCH']]) {
    const verdict = evaluateExit({now, position: expired, sell: invalidSell});
    assert.equal(verdict.status, 'EXIT_UNQUOTED');
    assert.equal(verdict.reason, 'MAX_HOLD_EXPIRED');
    assert.equal(verdict.quoteIssue, why);
    assert.equal(verdict.modeledReturnBps, null);
    assert.equal(verdict.actionable, false);
    assert.equal(verdict.nextPeakNetReturnBps, 6000);
    assert.equal(verdict.filled, false);
    assert.equal(verdict.positionState, 'OPEN');
  }
});

test('freshness has inclusive age boundary and fails closed on unknown or future quote time', () => {
  const {maxQuoteAgeMs} = EXIT_HYPOTHESES;
  assert.equal(evaluateExit({now, position, sell: {...sell, observedAt: now - maxQuoteAgeMs}}).status, 'HOLD');
  for (const [observedAt, reason] of [[now - maxQuoteAgeMs - 1, 'SELL_QUOTE_STALE'],
    [now + 1, 'SELL_QUOTE_IN_FUTURE'], [null, 'SELL_TIME_INVALID'], [undefined, 'SELL_TIME_INVALID']]) {
    const verdict = evaluateExit({now, position, sell: {...sell, observedAt}});
    assert.equal(verdict.status, 'MONITOR_GAP');
    assert.equal(verdict.quoteIssue, reason);
    assert.equal(verdict.modeledReturnBps, null);
    assert.equal(verdict.actionable, false);
  }
  const prior = evaluateExit({now, position: {...position, openedAt: now - 90}, sell});
  assert.equal(prior.reason, 'SELL_QUOTE_BEFORE_POSITION');
});

test('only strict chain, mint, pool, quantity, and conservative net proceeds can trigger an exit', () => {
  const changes = [
    [{chain: 'another-chain'}, 'SELL_IDENTITY_MISMATCH'], [{mint: 'another-mint'}, 'SELL_IDENTITY_MISMATCH'],
    [{pool: 'another-pool'}, 'SELL_IDENTITY_MISMATCH'], [{quantityRaw: '980000'}, 'SELL_QUANTITY_MISMATCH'],
    [{quantityRaw: 990000}, 'SELL_QUANTITY_MISMATCH'], [{exactPool: 'true'}, 'SELL_POOL_UNVERIFIED'],
    [{exactPool: false}, 'SELL_POOL_UNVERIFIED'], [{netProceedsCents: -1}, 'SELL_NET_PROCEEDS_INVALID'],
    [{netProceedsCents: 0.1}, 'SELL_NET_PROCEEDS_INVALID'], [{netProceedsCents: '0'}, 'SELL_NET_PROCEEDS_INVALID'],
    [{netProceedsCents: undefined}, 'SELL_NET_PROCEEDS_INVALID'],
  ];
  for (const [overrides, reason] of changes) {
    const verdict = evaluateExit({now, position, sell: {...sell, netProceedsCents: 0, ...overrides}});
    assert.equal(verdict.status, 'MONITOR_GAP', JSON.stringify(overrides));
    assert.equal(verdict.quoteIssue, reason);
    assert.equal(verdict.filled, false);
  }
});

test('invalid local position or evaluation clock does not yield actionable signals or new peaks', () => {
  assert.equal(evaluateExit({now: NaN, position, sell}).reason, 'EVALUATION_TIME_INVALID');
  assert.equal(evaluateExit({now, position: {...position, openedAt: now + 1}, sell}).reason, 'POSITION_OPEN_IN_FUTURE');
  for (const invalidPosition of [null, {...position, entryCents: 0}, {...position, entryCents: Number.MAX_SAFE_INTEGER + 1},
    {...position, quantityRaw: '0990000'}, {...position, peakNetReturnBps: -10_001}, {...position, peakNetReturnBps: null}]) {
    const verdict = evaluateExit({now, position: invalidPosition, sell});
    assert.equal(verdict.status, 'MONITOR_GAP');
    assert.equal(verdict.reason, 'POSITION_INVALID');
    assert.equal(verdict.nextPeakNetReturnBps, null);
    assert.equal(verdict.positionState, 'UNVERIFIED');
  }
});

test('an extreme safe-cent result keeps exact basis-point arithmetic and can be evaluated after persistence', () => {
  const proceeds = Number.MAX_SAFE_INTEGER;
  const raised = decide(proceeds, {entryCents: 1});
  assert.equal(raised.modeledReturnBps, ((BigInt(proceeds) - 1n) * 10_000n).toString());
  assert.equal(raised.nextPeakNetReturnBps, raised.modeledReturnBps);
  const previous = {...position, entryCents: 1, peakNetReturnBps: JSON.parse(JSON.stringify(raised.nextPeakNetReturnBps))};
  const same = evaluateExit({now, position: previous, sell: {...sell, netProceedsCents: proceeds}});
  assert.equal(same.status, 'HOLD');
  const retraced = evaluateExit({now, position: previous, sell: {...sell, netProceedsCents: proceeds - 1}});
  assert.equal(retraced.reason, 'TRAIL_RETRACE');
});
