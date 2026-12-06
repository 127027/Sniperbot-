import assert from "node:assert/strict";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {createStrategyClassificationReader, strategyMemeClassifications} from "../src/runtime/strategy-classification.mjs";

const START = Date.parse("2026-12-06T09:00:00.000Z");
const HOUR = 60 * 60_000;
const minted = letter => letter.repeat(44);
const markets = [
  {id: "known", name: "Exact"}, {id: "mismatch", name: "Market name"},
  {id: "ambiguous-a", name: "Ambiguous A"}, {id: "ambiguous-b", name: "Ambiguous B"},
  {id: "duplicated", name: "Duplicate"},
];
const platforms = [
  {id: "isolated", name: "Unclassified", platforms: {solana: minted("A")}},
  {id: "known", name: "Exact", platforms: {solana: minted("B"), ethereum: "0xabc"}},
  {id: "mismatch", name: "Platform name", platforms: {solana: minted("C")}},
  {id: "ambiguous-a", name: "Ambiguous A", platforms: {solana: minted("D")}},
  {id: "ambiguous-b", name: "Ambiguous B", platforms: {solana: minted("D")}},
  {id: "duplicated", name: "Duplicate", platforms: {solana: minted("E")}},
  {id: "duplicated", name: "Duplicate", platforms: {solana: minted("F")}},
  {id: "solana-high", name: "Solana High", platforms: {solana: minted("G")}},
  {id: "solana-next", name: "Solana Next", platforms: {solana: minted("H")}},
  {id: "solana-low", name: "Solana Low", platforms: {solana: minted("J")}},
  {id: "category-conflict", name: "A", platforms: {solana: minted("K")}},
];

function page(url) {
  const query = new URL(url).searchParams;
  if (query.get("category") === "meme-token") return markets;
  const known = markets[0];
  if (query.get("order") === "market_cap_asc") return [{id: "solana-low", name: "Solana Low"}, {id: "category-conflict", name: "B"}];
  if (query.get("page") === "2") return [{id: "solana-next", name: "Solana Next"}, known];
  return [{id: "solana-high", name: "Solana High"}, {id: "category-conflict", name: "A"}, known];
}

function response(url, body, {status = 200, contentType = "application/json"} = {}) {
  const result = new Response(JSON.stringify(body), {status, headers: {"content-type": contentType}});
  Object.defineProperty(result, "url", {value: url});
  return result;
}

function harness({fetchStep, cachePath} = {}) {
  let now = START;
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({url, options});
    now += 10;
    return fetchStep?.({url, index: calls.length - 1, advance: ms => { now += ms; }}) ??
      response(url, url.includes("/markets?") ? page(url) : platforms);
  };
  const read = createStrategyClassificationReader({clock: () => now, fetchImpl, cachePath});
  return {read, calls, advance: ms => { now += ms; }};
}

test("join uses four bounded category pages and only unambiguous exact Solana mints", async () => {
  const {read, calls} = harness();
  assert.equal(await read({refresh: false}), null);
  assert.equal(calls.length, 0);
  const [reference, concurrent] = await Promise.all([read(), read()]);
  assert.deepEqual(reference, concurrent);
  assert.equal(calls.length, 5);
  const urls = calls.map(({url}) => new URL(url));
  assert.ok(urls.every(url => url.origin === "https://api.coingecko.com"));
  const [global, high, next, low, platform] = urls;
  assert.ok([global, high, next, low].every(url =>
    url.pathname === "/api/v3/coins/markets" && url.searchParams.get("per_page") === "250"));
  assert.deepEqual([global, high, next, low].map(url => ["category", "order", "page"].map(key => url.searchParams.get(key))), [
    ["meme-token", "market_cap_desc", "1"],
    ["solana-meme-coins", "market_cap_desc", "1"],
    ["solana-meme-coins", "market_cap_desc", "2"],
    ["solana-meme-coins", "market_cap_asc", "1"],
  ]);
  assert.equal(platform.pathname, "/api/v3/coins/list");
  assert.equal(platform.searchParams.get("include_platform"), "true");
  assert.ok(calls.every(({options}) => options.method === "GET" && options.redirect === "error" &&
    options.credentials === "omit" && options.signal instanceof AbortSignal &&
    JSON.stringify(options.headers) === '{"accept":"application/json"}'));
  assert.deepEqual(reference.entries, [
    ["B", "Exact", global],
    ["G", "Solana High", high],
    ["H", "Solana Next", next],
    ["J", "Solana Low", low],
  ].map(([letter, name, url]) => ({chain_id: "solana:mainnet-beta", mint: minted(letter), name, category_url: url.href})));
  assert.equal(reference.schema_version, "a02.coingecko-current-meme-reference.v2");
  assert.equal(reference.classification, "CURRENT_ONLY_COINGECKO_MEME_TOKEN");
  assert.deepEqual(reference.sources.map(source => [Date.parse(source.requested_at), Date.parse(source.fetched_at)]),
    [[START, START + 40], [START + 10, START + 40], [START + 20, START + 40], [START + 30, START + 40], [START + 40, START + 50]]);
  assert.equal(Date.parse(reference.fetched_at), START + 50);
  const confirmed = strategyMemeClassifications(reference, START + 50);
  assert.equal(confirmed.get(minted("B")).source, "coingecko:meme-token");
  assert.equal(confirmed.get(minted("J")).source_url, low.href);
  assert.equal(confirmed.get(minted("J")).source, "coingecko:solana-meme-coins");
  assert.equal(confirmed.has(minted("K")), false);
  reference.entries[0].name = "Mutated";
  assert.equal((await read()).entries[0].name, "Exact");
});

test("optional disk cache keeps original receipts and stops serving after the oldest receipt reaches hard age", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "a02-classification-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const cachePath = path.join(dir, "classification.json");
  const writer = harness({cachePath});
  const original = await writer.read();
  const stored = await readFile(cachePath, "utf8");
  assert.deepEqual(JSON.parse(stored), original);

  const reopened = harness({cachePath, fetchStep: ({url}) => response(url, {}, {status: 429})});
  reopened.advance(HOUR);
  assert.deepEqual(await reopened.read(), original);
  assert.equal(reopened.calls.length, 0);
  reopened.advance(4 * HOUR);
  assert.deepEqual(await reopened.read(), original);
  assert.equal(reopened.calls.length, 4);
  reopened.advance(HOUR);
  assert.deepEqual(await reopened.read(), original);
  assert.equal(reopened.calls.length, 4);
  reopened.advance(18 * HOUR);
  assert.deepEqual(await reopened.read({refresh: false}), original);
  reopened.advance(41);
  assert.equal(await reopened.read({refresh: false}), null);
  assert.equal(await readFile(cachePath, "utf8"), stored);

  await writeFile(cachePath, "{");
  const corrupt = harness({cachePath});
  assert.equal(await corrupt.read({refresh: false}), null);
  assert.equal(corrupt.calls.length, 0);
});

test("late, redirected or malformed category responses stop before fetching platforms", async () => {
  const fixtures = [
    ({url}) => response(url, {}, {status: 403}),
    ({url}) => response(`${url}&unexpected=1`, markets),
    ({url}) => response(url, markets, {contentType: "text/html"}),
    ({url}) => response(url, [{unexpected: true}]),
    ({url, advance}) => { advance(8_001); return response(url, markets); },
  ];
  for (const fetchStep of fixtures) {
    const {read, calls} = harness({fetchStep});
    assert.equal(await read(), null);
    assert.equal(await read(), null);
    assert.equal(calls.length, 4);
  }
});

test("an unlinked platform response cannot produce a positive classification", async () => {
  const {read, calls} = harness({fetchStep: ({url}) => url.includes("/markets?") ?
    response(url, markets) : response(url, platforms.filter(row => row.id !== "known"))});
  assert.equal(await read(), null);
  assert.equal(calls.length, 5);
});

test("one unavailable category does not hide independently verified sources", async () => {
  const {read, calls} = harness({fetchStep: ({url}) => url.includes("order=market_cap_asc") ?
    response(url, {}, {status: 429}) : undefined});
  const partial = await read();
  assert.equal(calls.length, 5);
  assert.equal(partial.sources.length, 4);
  const confirmed = strategyMemeClassifications(partial, START + 50);
  assert.ok(confirmed.has(minted("B")));
  assert.ok(confirmed.has(minted("H")));
  assert.equal(confirmed.has(minted("J")), false);
  const unsigned = structuredClone(partial);
  unsigned.entries[0].category_url = "https://example.test/unverified";
  assert.equal(strategyMemeClassifications(unsigned, START + 50).size, 0);
});

test("legacy paper cache still classifies offline and refreshes on upgrade", async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "a02-legacy-classification-"));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const cachePath = path.join(dir, "classification.json");
  const current = await harness().read();
  const [global, platform] = [current.sources[0], current.sources.at(-1)];
  const {category_url, ...entry} = current.entries[0];
  assert.equal(category_url, global.url);
  const legacy = {...current, schema_version: "a02.coingecko-current-meme-reference.v1",
    sources: [global, platform], entries: [entry]};
  await writeFile(cachePath, JSON.stringify(legacy));
  const reader = harness({cachePath});
  reader.advance(60);
  assert.deepEqual(await reader.read({refresh: false}), legacy);
  const expanded = await reader.read();
  assert.equal(reader.calls.length, 5);
  assert.equal(expanded.entries.length, 4);
});

test("an anonymous quota failure uses a bounded retry for an empty cache", async () => {
  let throttled = true;
  const {read, calls, advance} = harness({fetchStep: ({url}) => throttled ?
    response(url, {}, {status: 429}) : undefined});
  assert.equal(await read(), null);
  assert.equal(calls.length, 4);
  throttled = false;
  advance(15 * 60_000 - 1);
  assert.equal(await read(), null);
  assert.equal(calls.length, 4);
  advance(1);
  assert.equal((await read()).entries.length, 4);
  assert.equal(calls.length, 9);
});
