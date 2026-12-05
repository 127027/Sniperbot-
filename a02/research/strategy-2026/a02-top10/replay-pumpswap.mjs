import {readFile, writeFile} from 'node:fs/promises';
import {evaluateTopTen, TOP10_POLICY} from './top10.mjs';

const [pilotFile, outputFile] = process.argv.slice(2);
if (!pilotFile) throw new Error('Usage: node replay-pumpswap.mjs PILOT_REPORT.json [OUTPUT.json]');

const report = JSON.parse(await readFile(pilotFile, 'utf8'));
const sample = report.quote;
if (report.schema !== 'a02.pumpswap-observation-pilot.v1' || report.mode !== 'PAPER_ONLY' ||
    report.no_trade !== true || report.paper_bookings !== 0 || !sample?.target || !sample?.quote) {
  throw new Error('PUMPSWAP_REPORT_INVALID');
}

const {mint, pool} = sample.target;
const stake = sample.stake;
const fx = stake?.status === 'EUR_REFERENCE' ? {rateDate: stake.rate_date, usdPerEur: stake.usd_per_eur} : null;
const strategy = evaluateTopTen({
  now: Date.parse(sample.quote_finished_at), inputKind: 'OBSERVATION', fx,
  candidates: [{chain: 'solana:mainnet-beta', mint, pool, market: null, risk: null, roundTrip: sample.quote}],
  portfolio: {cashCents: TOP10_POLICY.startingCashCents, entriesLastHour: 0, openPositions: []},
});

const result = {
  evidence: {
    scope: report.quote_scope,
    signature: sample.event?.signature ?? null,
    slot: sample.event?.slot ?? null,
    buyStatus: sample.quote.buy?.status ?? null,
    quoteStatus: sample.quote.status,
    quoteReason: sample.quote.reason,
    portfolioBasis: 'EMPTY_TEST_PORTFOLIO',
  },
  strategy,
};
const text = `${JSON.stringify(result, null, 2)}\n`;
if (outputFile) await writeFile(outputFile, text, {encoding: 'utf8', flag: 'wx'});
else process.stdout.write(text);
