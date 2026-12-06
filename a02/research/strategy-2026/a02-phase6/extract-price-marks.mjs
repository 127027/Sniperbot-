import {readFile, writeFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';

const [databaseFile, marketFile, outputFile] = process.argv.slice(2);
if (!databaseFile || !marketFile) throw new Error('Usage: node extract-price-marks.mjs ARCHIVE.sqlite MARKET.json [OUTPUT.json]');

const market = JSON.parse(await readFile(marketFile, 'utf8'));
const cutoff = market.archive_solana_received_bounds?.last_at;
const requestedEnd = market.requested_received_window?.end_at_inclusive;
const end = [cutoff, requestedEnd].filter(value => typeof value === 'string').sort()[0];
if (!Array.isArray(market.qualified_observations) || !Number.isFinite(Date.parse(end))) throw new Error('MARKET_REPORT_INVALID');

const series = new Map();
for (const row of market.qualified_observations) {
  const identity = [row.chain, row.mint, row.pool, row.source_id];
  const key = JSON.stringify(identity);
  const previous = series.get(key);
  if (!previous || row.received_at < previous.start) series.set(key, {identity, start: row.received_at});
}

const db = new DatabaseSync(databaseFile, {readOnly: true});
const points = [];
try {
  const query = db.prepare(`SELECT observed_at, received_at, price_usd, liquidity_usd
    FROM market_points
    WHERE chain_id = ? AND contract_address = ? AND pool_address = ? AND source_id = ?
      AND received_at > ? AND received_at <= ?
    ORDER BY received_at, observed_at, point_hash`);
  for (const {identity, start} of series.values()) {
    const [chain, mint, pool, sourceId] = identity;
    for (const row of query.all(...identity, start, end)) {
      points.push({chain, mint, pool, sourceId, observedAt: Date.parse(row.observed_at), receivedAt: Date.parse(row.received_at),
        priceUsd: row.price_usd, liquidityUsd: row.liquidity_usd});
    }
  }
} finally {
  db.close();
}

const result = {schema: 'a02.price-path-mark-input.v1', cutoff: end,
  scope: 'SAME_PROVIDER_PRICE_AND_LIQUIDITY_MARKS_AFTER_FIRST_QUALIFIED_RECEIPT', points};
const json = `${JSON.stringify(result, null, 2)}\n`;
if (outputFile) await writeFile(outputFile, json, {encoding: 'utf8', flag: 'wx'});
else process.stdout.write(json);
