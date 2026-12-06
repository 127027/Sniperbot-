import {readJson, writeJsonAtomic} from "../storage/index.mjs";

const BASE = "https://api.coingecko.com/api/v3";
const CATEGORY_URL = `${BASE}/coins/markets?vs_currency=usd&category=meme-token&order=market_cap_desc&per_page=250&page=1&sparkline=false`;
const PLATFORM_URL = `${BASE}/coins/list?include_platform=true`;
const SCHEMA = "a02.coingecko-current-meme-reference.v1";
const CLASSIFICATION = "CURRENT_ONLY_COINGECKO_MEME_TOKEN";
const SOLANA = "solana:mainnet-beta";
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/u;
const HOUR_MS = 60 * 60_000;
const HARD_AGE_MS = 24 * HOUR_MS;
const HTTP_TIMEOUT_MS = 8_000;
const CATEGORY_SIZE = 250;
const isMint = value => typeof value === "string" && MINT.test(value);
const coinId = value => typeof value === "string" && value.length <= 128 && /^[a-z0-9][a-z0-9_-]*$/u.test(value);
const name = value => typeof value === "string" && value.trim().length > 0 && value.trim().length <= 128 &&
  !/[\u0000-\u001f\u007f]/u.test(value) ? value.trim() : null;

function utc(value) {
  const parsed = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? parsed : NaN;
}

function validReceipt(source, url, now) {
  const requestedAt = utc(source?.requested_at);
  const receivedAt = utc(source?.fetched_at);
  return source?.url === url && requestedAt <= receivedAt && receivedAt - requestedAt <= HTTP_TIMEOUT_MS &&
    receivedAt <= now && now - receivedAt <= HARD_AGE_MS;
}

function usable(evidence, now) {
  if (evidence?.schema_version !== SCHEMA || evidence.classification !== CLASSIFICATION || evidence.category !== "meme-token" ||
      !Array.isArray(evidence.sources) || evidence.sources.length !== 2 || !Array.isArray(evidence.entries) ||
      evidence.entries.length === 0 || evidence.entries.length > CATEGORY_SIZE) return false;
  const [category, platforms] = evidence.sources;
  return validReceipt(category, CATEGORY_URL, now) && validReceipt(platforms, PLATFORM_URL, now) &&
    utc(category.fetched_at) <= utc(platforms.requested_at) &&
    utc(platforms.fetched_at) - utc(category.requested_at) <= 2 * HTTP_TIMEOUT_MS &&
    evidence.fetched_at === platforms.fetched_at &&
    evidence.entries.every(entry => entry?.chain_id === SOLANA && isMint(entry.mint) &&
      typeof entry.name === "string" && name(entry.name) === entry.name) &&
    new Set(evidence.entries.map(entry => entry.mint)).size === evidence.entries.length;
}

export function strategyMemeClassifications(evidence, now) {
  if (!usable(evidence, now)) return new Map();
  return new Map(evidence.entries.map(entry => [entry.mint, {
    classification: 'MEME_VERIFIED', name: entry.name, source: 'coingecko:meme-token',
    source_received_at: evidence.fetched_at,
  }]));
}

async function fetchRows({fetchImpl, clock, url, maxBytes, maxRows}) {
  const start = clock();
  const response = await fetchImpl(url, {
    method: "GET", credentials: "omit", redirect: "error", headers: {accept: "application/json"},
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  if (!response.ok || response.url !== url || response.redirected || !response.body ||
      Number(response.headers.get("content-length")) > maxBytes ||
      !/^application\/json(?:\s*;|$)/iu.test(response.headers.get("content-type") ?? "")) {
    await response.body?.cancel();
    return null;
  }

  let total = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    total += chunk.byteLength;
    if (total > maxBytes) return null;
    chunks.push(chunk);
  }
  const end = clock();
  if (end < start || end - start > HTTP_TIMEOUT_MS) return null;
  const rows = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > maxRows) return null;
  return {rows, source: {url, requested_at: new Date(start).toISOString(), fetched_at: new Date(end).toISOString()}};
}

function categoryNames(rows) {
  const result = new Map();
  for (const row of rows) {
    if (!coinId(row?.id)) return null;
    result.set(row.id, result.has(row.id) ? null : name(row.name));
  }
  return result;
}

function joinSolana(category, platformRows) {
  const matchedIds = new Map();
  for (const row of platformRows) {
    if (!category.get(row?.id)) continue;
    const mint = row.platforms?.solana;
    const match = name(row.name) === category.get(row.id) && isMint(mint);
    matchedIds.set(row.id, matchedIds.has(row.id) || !match ? null : mint);
  }

  const byMint = new Map();
  for (const [id, mint] of matchedIds) {
    if (!mint) continue;
    byMint.set(mint, byMint.has(mint) ? null : {chain_id: SOLANA, mint, name: category.get(id)});
  }
  return [...byMint.values()].filter(Boolean);
}

async function refreshEvidence(fetchImpl, clock) {
  const category = await fetchRows({fetchImpl, clock, url: CATEGORY_URL, maxBytes: 2 * 1024 ** 2, maxRows: CATEGORY_SIZE});
  const ids = category && categoryNames(category.rows);
  if (!ids || ![...ids.values()].some(Boolean)) return null;
  const platforms = await fetchRows({fetchImpl, clock, url: PLATFORM_URL, maxBytes: 16 * 1024 ** 2, maxRows: 50_000});
  if (!platforms) return null;
  const evidence = {
    schema_version: SCHEMA, classification: CLASSIFICATION, category: "meme-token",
    fetched_at: platforms.source.fetched_at, sources: [category.source, platforms.source],
    scope: "Current first page by CoinGecko market cap and exact Solana mint mappings. Historical membership and coverage are unverified.",
    entries: joinSolana(ids, platforms.rows),
  };
  return usable(evidence, clock()) ? evidence : null;
}

/** Local, optional classification cache. Unknown assets remain unclassified. */
export function createStrategyClassificationReader({cachePath = null, fetchImpl = globalThis.fetch,
  clock = Date.now, refreshEveryMs = 4 * HOUR_MS} = {}) {
  if ((cachePath !== null && (typeof cachePath !== "string" || !cachePath.trim())) ||
      !Number.isSafeInteger(refreshEveryMs) || refreshEveryMs < 2 * HOUR_MS || refreshEveryMs > 6 * HOUR_MS) {
    throw new Error("STRATEGY_CLASSIFICATION_CONFIG_INVALID");
  }
  let evidence = null;
  let readingCache = null;
  let refreshing = null;
  let nextAttemptAt = 0;

  async function loadCache() {
    if (!cachePath) return;
    const saved = await readJson(cachePath, null).catch(() => null);
    if (usable(saved, clock())) evidence = saved;
  }

  async function update() {
    const next = await refreshEvidence(fetchImpl, clock).catch(() => null);
    if (!next) return;
    evidence = next;
    if (cachePath) await writeJsonAtomic(cachePath, next).catch(() => {});
  }

  return async function readClassification({refresh = true} = {}) {
    readingCache ??= loadCache();
    await readingCache;
    const now = clock();
    if (refresh && now >= nextAttemptAt && (!evidence || now - utc(evidence.sources[0].fetched_at) >= refreshEveryMs)) {
      nextAttemptAt = now + refreshEveryMs;
      refreshing ??= update().finally(() => { refreshing = null; });
    }
    if (refresh && refreshing) await refreshing;
    return usable(evidence, clock()) ? structuredClone(evidence) : null;
  };
}
