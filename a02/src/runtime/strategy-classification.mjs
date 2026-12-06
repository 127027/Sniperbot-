import {readJson, writeJsonAtomic} from "../storage/index.mjs";

const BASE = "https://api.coingecko.com/api/v3";
const categoryUrl = (category, order, page) =>
  `${BASE}/coins/markets?vs_currency=usd&category=${category}&order=${order}&per_page=250&page=${page}&sparkline=false`;
const CATEGORY_URL = categoryUrl("meme-token", "market_cap_desc", 1);
const CATEGORY_SOURCES = new Map([
  [CATEGORY_URL, "meme-token"],
  [categoryUrl("solana-meme-coins", "market_cap_desc", 1), "solana-meme-coins"],
  [categoryUrl("solana-meme-coins", "market_cap_desc", 2), "solana-meme-coins"],
  [categoryUrl("solana-meme-coins", "market_cap_asc", 1), "solana-meme-coins"],
]);
const PLATFORM_URL = `${BASE}/coins/list?include_platform=true`;
const LEGACY_SCHEMA = "a02.coingecko-current-meme-reference.v1";
const SCHEMA = "a02.coingecko-current-meme-reference.v2";
const CLASSIFICATION = "CURRENT_ONLY_COINGECKO_MEME_TOKEN";
const SOLANA = "solana:mainnet-beta";
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/u;
const HOUR_MS = 60 * 60_000;
const HARD_AGE_MS = 24 * HOUR_MS;
const RETRY_MS = 15 * 60_000;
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
  const legacy = evidence?.schema_version === LEGACY_SCHEMA;
  if ((!legacy && evidence?.schema_version !== SCHEMA) || evidence.classification !== CLASSIFICATION ||
      evidence.category !== "meme-token" || !Array.isArray(evidence.sources) || evidence.sources.length < 2 ||
      evidence.sources.length > CATEGORY_SOURCES.size + 1 || !Array.isArray(evidence.entries) ||
      evidence.entries.length === 0 || evidence.entries.length > (evidence.sources.length - 1) * CATEGORY_SIZE) return false;
  const categories = evidence.sources.slice(0, -1), platforms = evidence.sources.at(-1);
  const categoryUrls = new Set(categories.map(source => source?.url));
  if (legacy && (categories.length !== 1 || !categoryUrls.has(CATEGORY_URL))) return false;
  return categoryUrls.size === categories.length && validReceipt(platforms, PLATFORM_URL, now) &&
    categories.every(category => CATEGORY_SOURCES.has(category?.url) && validReceipt(category, category.url, now) &&
      utc(category.fetched_at) <= utc(platforms.requested_at) &&
      utc(platforms.fetched_at) - utc(category.requested_at) <= 2 * HTTP_TIMEOUT_MS) &&
    platforms.fetched_at === evidence.fetched_at &&
    evidence.entries.every(entry => entry?.chain_id === SOLANA && isMint(entry.mint) &&
      typeof entry.name === "string" && name(entry.name) === entry.name && (legacy || categoryUrls.has(entry.category_url))) &&
    new Set(evidence.entries.map(entry => entry.mint)).size === evidence.entries.length;
}

export function strategyMemeClassifications(evidence, now) {
  if (!usable(evidence, now)) return new Map();
  return new Map(evidence.entries.map(entry => {
    const url = evidence.schema_version === LEGACY_SCHEMA ? CATEGORY_URL : entry.category_url;
    return [entry.mint, {
      classification: "MEME_VERIFIED", name: entry.name, source: `coingecko:${CATEGORY_SOURCES.get(url)}`,
      source_url: url, source_received_at: evidence.fetched_at,
    }];
  }));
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

function joinSolana(categories, platformRows) {
  const identities = new Map();
  for (const {names, source} of categories) {
    for (const [id, label] of names) {
      const previous = identities.get(id);
      if (!identities.has(id)) identities.set(id, label ? {name: label, url: source.url} : null);
      else if (previous?.name !== label) identities.set(id, null);
    }
  }
  const matchedIds = new Map();
  for (const row of platformRows) {
    const identity = identities.get(row?.id);
    if (!identity) continue;
    const mint = row.platforms?.solana;
    const match = name(row.name) === identity.name && isMint(mint);
    matchedIds.set(row.id, matchedIds.has(row.id) || !match ? null : mint);
  }

  const byMint = new Map();
  for (const [id, mint] of matchedIds) {
    if (!mint) continue;
    const {name, url} = identities.get(id);
    byMint.set(mint, byMint.has(mint) ? null : {chain_id: SOLANA, mint, name, category_url: url});
  }
  return [...byMint.values()].filter(Boolean);
}

async function refreshEvidence(fetchImpl, clock) {
  const pages = await Promise.all([...CATEGORY_SOURCES.keys()].map(async url => {
    const response = await fetchRows({fetchImpl, clock, url, maxBytes: 2 * 1024 ** 2, maxRows: CATEGORY_SIZE}).catch(() => null);
    const names = response && categoryNames(response.rows);
    return names && [...names.values()].some(Boolean) ? {names, source: response.source} : null;
  }));
  const categories = pages.filter(Boolean);
  if (!categories.length) return null;
  const platforms = await fetchRows({fetchImpl, clock, url: PLATFORM_URL, maxBytes: 16 * 1024 ** 2, maxRows: 50_000});
  if (!platforms) return null;
  const evidence = {
    schema_version: SCHEMA, classification: CLASSIFICATION, category: "meme-token",
    fetched_at: platforms.source.fetched_at, sources: [...categories.map(page => page.source), platforms.source],
    scope: "Current CoinGecko categories: global meme first page, Solana meme first two descending and first ascending market-cap pages when available. Exact current Solana mint mappings only. Historical membership and coverage are unverified.",
    entries: joinSolana(categories, platforms.rows),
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
    if (!next) {
      const now = clock();
      if (!usable(evidence, now) || evidence.schema_version === LEGACY_SCHEMA) nextAttemptAt = now + RETRY_MS;
      return;
    }
    evidence = next;
    if (cachePath) await writeJsonAtomic(cachePath, next).catch(() => {});
  }

  return async function readClassification({refresh = true} = {}) {
    readingCache ??= loadCache();
    await readingCache;
    const now = clock();
    const firstReceipt = evidence ? Math.min(...evidence.sources.map(source => utc(source.fetched_at))) : 0;
    if (refresh && now >= nextAttemptAt &&
        (!evidence || evidence.schema_version === LEGACY_SCHEMA || now - firstReceipt >= refreshEveryMs)) {
      nextAttemptAt = now + refreshEveryMs;
      refreshing ??= update().finally(() => { refreshing = null; });
    }
    if (refresh && refreshing) await refreshing;
    return usable(evidence, clock()) ? structuredClone(evidence) : null;
  };
}
