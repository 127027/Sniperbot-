import {readFile, writeFile} from 'node:fs/promises';
import {TOP10_POLICY} from '../a02-top10/top10.mjs';
import {evaluateHistoricalEvidence, DEFAULT_COST_SCENARIOS, COST_MODEL_POLICY} from './execution-audit.mjs';
import {runPricePath} from './price-path.mjs';

const [marketFile, marksFile, outputFile] = process.argv.slice(2);
if (!marketFile || !marksFile) throw new Error('Usage: node report-phase6.mjs MARKET.json MARKS.json [OUTPUT.json]');
const [market, marks] = await Promise.all([marketFile, marksFile].map(async file => JSON.parse(await readFile(file, 'utf8'))));
const observations = market.qualified_observations;
const expectedCutoff = [market.archive_solana_received_bounds?.last_at, market.requested_received_window?.end_at_inclusive]
  .filter(value => typeof value === 'string').sort()[0];
if (market.mode !== 'PAPER_ONLY' || !Array.isArray(observations) || observations.length !== market.totals?.market_qualified_observations ||
    marks.schema !== 'a02.price-path-mark-input.v1' || !Array.isArray(marks.points) || marks.cutoff !== expectedCutoff ||
    !Number.isFinite(Date.parse(marks.cutoff))) throw new Error('HISTORICAL_INPUTS_INVALID');

const portfolio = {cashCents: TOP10_POLICY.startingCashCents, entriesLastHour: 0, openPositions: []};
const reasons = {};
const archivalChecks = observations.map(row => {
  const {chain, mint, pool, source_id, received_at, market} = row;
  const result = evaluateHistoricalEvidence({
    now: Date.parse(received_at), portfolio, candidate: {chain, mint, pool, market},
  });
  for (const reason of result.reasons) reasons[reason] = (reasons[reason] ?? 0) + 1;
  return {chain, mint, pool, sourceId: source_id, at: received_at, status: result.status, reasons: result.reasons};
});

const candidates = observations.map(row => ({chain: row.chain, mint: row.mint, pool: row.pool,
  sourceId: row.source_id, at: Date.parse(row.received_at), score: row.score}));
const pricePaths = DEFAULT_COST_SCENARIOS.map(scenario => runPricePath({candidates, samplePoints: marks.points,
  cutoff: Date.parse(marks.cutoff), scenario}));

const result = {
  schema: 'a02.historical-paper-validation.v1', mode: 'PAPER_ONLY', no_trade: true,
  scope: market.scope, startingCashCents: TOP10_POLICY.startingCashCents, stakeCents: TOP10_POLICY.stakeCents,
  maxPositions: TOP10_POLICY.maxPositions, observedCoverage: market.archive_solana_received_bounds,
  screened: market.totals, daily: market.daily,
  historicalExecutionEvidence: {
    source: 'MARKET_ONLY_ARCHIVE_INPUT', checkedObservations: archivalChecks.length,
    quoteEstimates: archivalChecks.filter(row => row.status === 'QUOTE_ESTIMATE_ONLY').length,
    verifiedFills: 0, paperBookings: 0, realizedPnlCents: null, reasonCounts: reasons, cases: archivalChecks,
  },
  priceMarkSensitivity: {
    mode: 'HYPOTHETICAL_MARKET_PRICE_SCENARIOS', source: marks.scope, markInputRows: marks.points.length,
    assumptions: {usdPerEurForLiquidityScreen: 1, costModelPolicy: COST_MODEL_POLICY,
      scope: 'Market-qualified DEX rows without as-of meme classification, risk approval or executable quotes'},
    scenarios: pricePaths,
  },
};

const json = `${JSON.stringify(result, null, 2)}\n`;
if (outputFile) await writeFile(outputFile, json, {encoding: 'utf8', flag: 'wx'});
else process.stdout.write(json);
