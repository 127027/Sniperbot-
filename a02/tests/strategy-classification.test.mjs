import assert from "node:assert/strict";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {createStrategyClassificationReader} from "../src/runtime/strategy-classification.mjs";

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
];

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
      response(url, url.includes("/markets?") ? markets : platforms);
  };
  const read = createStrategyClassificationReader({clock: () => now, fetchImpl, cachePath});
  return {read, calls, advance: ms => { now += ms; }};
}

test("join uses two exact anonymous endpoint requests and only unambiguous exact Solana mints", async () => {
  const {read, calls} = harness();
  assert.equal(await read({refresh: false}), null);
  assert.equal(calls.length, 0);
  const [reference, concurrent] = await Promise.all([read(), read()]);
  assert.deepEqual(reference, concurrent);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(({url}) => new URL(url).pathname), ["/api/v3/coins/markets", "/api/v3/coins/list"]);
  const firstUrl = new URL(calls[0].url);
  assert.equal(firstUrl.origin, "https://api.coingecko.com");
  assert.equal(firstUrl.searchParams.get("category"), "meme-token");
  assert.equal(firstUrl.searchParams.get("per_page"), "250");
  assert.equal(firstUrl.searchParams.get("page"), "1");
  assert.equal(new URL(calls[1].url).searchParams.get("include_platform"), "true");
  assert.ok(calls.every(({options}) => options.method === "GET" && options.redirect === "error" &&
    options.credentials === "omit" && options.signal instanceof AbortSignal &&
    JSON.stringify(options.headers) === '{"accept":"application/json"}'));
  assert.deepEqual(reference.entries, [{chain_id: "solana:mainnet-beta", mint: minted("B"), name: "Exact"}]);
  assert.equal(reference.classification, "CURRENT_ONLY_COINGECKO_MEME_TOKEN");
  assert.deepEqual(reference.sources.map(source => [Date.parse(source.requested_at), Date.parse(source.fetched_at)]),
    [[START, START + 10], [START + 10, START + 20]]);
  assert.equal(Date.parse(reference.fetched_at), START + 20);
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
  assert.equal(reopened.calls.length, 1);
  reopened.advance(HOUR);
  assert.deepEqual(await reopened.read(), original);
  assert.equal(reopened.calls.length, 1);
  reopened.advance(18 * HOUR);
  assert.deepEqual(await reopened.read({refresh: false}), original);
  reopened.advance(11);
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
    assert.equal(calls.length, 1);
  }
});

test("an unlinked platform response cannot produce a positive classification", async () => {
  const {read, calls} = harness({fetchStep: ({url, index}) =>
    index === 0 ? response(url, markets) : response(url, platforms.filter(row => row.id !== "known"))});
  assert.equal(await read(), null);
  assert.equal(calls.length, 2);
});
