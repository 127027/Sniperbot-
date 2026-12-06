import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PaperQuoteEvidence } from "../src/adapters/paper-quote-evidence.mjs";
import { LocalPaperRuntime, readPaperState } from "../src/runtime/local-paper-runtime.mjs";
import { LocalStrategyRuntime, publishStrategyStatus } from "../src/runtime/local-strategy-runtime.mjs";
import { StrategyPaperProof } from "../src/runtime/strategy-paper-proof.mjs";

const CHAIN = "solana:mainnet-beta";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SPL = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const MINT = "A".repeat(43);
const POOL = "B".repeat(43);
const WRONG_POOL = "C".repeat(43);
const START = Date.parse("2026-12-05T19:55:05.000Z");
const iso = ms => new Date(ms).toISOString();
const IDENTITY = { chain_id: CHAIN, contract_address: MINT, pool_address: POOL, asset_id: `${CHAIN}:${MINT}` };
const QUANTITY = "990000";

test("a sustained status file sharing failure does not interrupt future paper reports", async () => {
  const file = "strategy-paper.json", errors = [], reports = [];
  let blocked = true;
  const options = {
    async writeStatus(target, value) {
      assert.equal(target, file);
      if (blocked) throw Object.assign(new Error("locked by another process"), { code: "EPERM" });
      reports.push(value);
    },
    onError: code => errors.push(code),
  };
  assert.equal(await publishStrategyStatus(file, { status: "MONITORING" }, options), false);
  assert.equal(await publishStrategyStatus(file, { status: "ERROR" }, options), false);
  assert.deepEqual(errors, ["EPERM", "EPERM"]);
  blocked = false;
  assert.equal(await publishStrategyStatus(file, { status: "MONITORING" }, options), true);
  assert.deepEqual(reports, [{ status: "MONITORING" }]);
});

function candidate({ classification = "MEME" } = {}) {
  const observedAt = START - 1000;
  return {
    chain: CHAIN, mint: MINT, pool: POOL, classification,
    market: {
      sourceId: "dexscreener", observedAt, receivedAt: observedAt + 100,
      previousObservedAt: observedAt - 330_000, previousReceivedAt: observedAt - 329_900,
      hourObservedAt: observedAt - 3_900_000, hourReceivedAt: observedAt - 3_899_900,
      liquidityUsd: 70_000, volume5mUsd: 30_000, buys5m: 40, sells5m: 12, buysPrev5m: 18, sellsPrev5m: 8,
      change5mPct: 12, change1hPct: 37,
    },
  };
}

async function setup(t, { wrongPool = false, mintAuthority = null, incompleteHolders = false } = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "a02-local-strategy-runtime-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  let time = START;
  let minimumSell = "49500000";
  let rejectSellPool = false;
  const clock = () => time;
  const calls = [];
  const solanaAdapter = {
    async getClassicMintProof(address) {
      assert.equal(address, MINT);
      calls.push({ kind: "mint" });
      time += 15;
      return {
        status: "VERIFIED_CLASSIC_SPL", owner: SPL, mint_authority: mintAuthority, freeze_authority: null,
        supply_raw: "1000000", decimals: 6, checked_at: iso(time),
      };
    },
    async getHolders(address) {
      assert.equal(address, MINT);
      calls.push({ kind: "holders" });
      time += 25;
      return {
        status: "SUPPORTED", coverage_contract: "HELIUS_EMPTY_PAGE_RECONCILED_V1", coverage_status: "COMPLETE",
        coverage_complete: !incompleteHolders, pagination_end_observed: true, supply_reconciled: true,
        risk_input_status: "AVAILABLE", data_fields: { concentration: "SUPPORTED" },
        missing_owner_count: 0, missing_amount_count: 0, missing_address_count: 0,
        duplicate_account_count: 0, conflicting_account_count: 0, coverage_reasons: [],
        accounted_supply_raw: "1000000", max_owner_share_observed_pct: 10, top_10_owner_share_observed_pct: 50,
        checked_at: iso(time),
      };
    },
  };
  const fetchImpl = async (target, options) => {
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    const url = new URL(target);
    if (url.origin === "https://api.frankfurter.dev") {
      assert.equal(url.pathname, "/v1/latest");
      calls.push({ kind: "fx" });
      time += 5;
      return { ok: true, json: async () => ({ base: "EUR", rates: { USD: 1 }, date: iso(time).slice(0, 10) }) };
    }

    assert.equal(url.origin, "https://api.jup.ag");
    assert.equal(url.pathname, "/swap/v2/order");
    assert.equal(url.searchParams.get("swapMode"), "ExactIn");
    assert.equal(url.searchParams.has("taker"), false);
    assert.equal(Object.hasOwn(options.headers, "x-api-key"), false);
    const inputMint = url.searchParams.get("inputMint");
    const outputMint = url.searchParams.get("outputMint");
    const inAmount = url.searchParams.get("amount");
    const isBuy = inputMint === USDC;
    assert.deepEqual([inputMint, outputMint], isBuy ? [USDC, MINT] : [MINT, USDC]);
    calls.push({ kind: isBuy ? "quote-buy" : "quote-sell", amount: inAmount });
    time += 17;
    const outAmount = isBuy ? "1000000" : minimumSell;
    const otherAmountThreshold = isBuy ? QUANTITY : minimumSell;
    return {
      ok: true,
      json: async () => ({
        inputMint, outputMint, inAmount, outAmount, otherAmountThreshold, swapMode: "ExactIn", transaction: null,
        routePlan: [{ percent: 100, bps: 10_000, swapInfo: {
          ammKey: wrongPool || !isBuy && rejectSellPool ? WRONG_POOL : POOL, inputMint, outputMint, inAmount, outAmount,
        } }],
      }),
    };
  };

  const evidence = new PaperQuoteEvidence({ solanaAdapter, fetchImpl, clock, jupiterKey: null,
    delay: async ms => { time += ms; } });
  const bridge = new StrategyPaperProof({ evidence, clock });
  const runtime = options => new LocalStrategyRuntime({ dataDir, proofAdapter: bridge, clock, ...options });
  return {
    dataDir, evidence, bridge, runtime, clock, calls,
    advance: ms => { time += ms; },
    setMinimumSell: raw => { minimumSell = raw; },
    rejectSellPool: () => { rejectSellPool = true; },
  };
}

function report(action, now, authority = "DOT_5") {
  const isLocal = authority === "LOCAL_STRATEGY";
  const run = isLocal ? `local-strategy-submitted-to-dot-${action}` : `dot5-verified-${action}`;
  const signal = {
    ...IDENTITY, action, rank: action === "BUY" ? 1 : null, mode: "PAPER_ONLY", no_trade: true,
    authority, status: isLocal ? "CONDITIONAL_LOCAL_STRATEGY_SIGNAL" : "CONDITIONAL_RESEARCH_SIGNAL",
    execution_status: isLocal ? "PAPER_SIMULATION_ONLY" : "BLOCKED_RESEARCH_PILOT",
    run_id: run, cycle_id: run, signal_id: `${run}:${IDENTITY.asset_id}:${action}`,
    generated_at: iso(now), expires_at: iso(now + 60_000),
  };
  return {
    schema_version: "a02.paper-decision-report.v1", mode: "PAPER_ONLY", no_trade: true,
    cycle_id: run, status: "REPORT_READY", research_signals: { signals: [signal] },
  };
}

test("books exactly €50 and later records a quote-backed hard stop without replaying the arrival after restart", async t => {
  const fixture = await setup(t);
  const row = candidate();
  const input = { candidates: [row], diagnostics: { available: 1 }, advisories: { source: "offline fixture" } };
  const buy = await fixture.runtime().runOnce(input);
  assert.equal(buy.mode, "PAPER_ONLY");
  assert.equal(buy.no_trade, true);
  assert.equal(buy.status, "PAPER_FILLS");
  assert.equal(buy.buys, 1);
  assert.equal(buy.sells, 0);
  assert.equal(buy.cash_cents, 45_000);
  assert.equal(buy.strategy_open_positions, 1);
  assert.deepEqual(buy.diagnostics, input.diagnostics);
  assert.deepEqual(buy.advisories, input.advisories);
  assert.deepEqual(fixture.calls.map(call => call.kind), ["mint", "holders", "fx", "quote-buy", "quote-sell"]);
  assert.equal(fixture.calls[3].amount, "49900000");
  assert.equal(fixture.calls[4].amount, QUANTITY);
  const bought = await readPaperState(fixture.dataDir);
  assert.equal(bought.ledger.positions[0].entry_authority, "LOCAL_STRATEGY");
  assert.equal(bought.ledger.positions[0].entry_cost_cents, 5000);
  assert.equal(bought.ledger.positions[0].quantity_raw, QUANTITY);
  assert.equal(bought.ledger.events[0].execution_model, "EUR_QUOTED_PAPER_NOT_EXECUTED");
  assert.equal(bought.attempts[0].proof.buy.status, "QUOTED_NOT_EXECUTED");

  fixture.advance(25_000);
  fixture.setMinimumSell("41000000");
  const sold = await fixture.runtime().runOnce(input);
  assert.equal(sold.buys, 0);
  assert.equal(sold.sells, 1);
  assert.equal(sold.receipts[0].reason, "HARD_STOP");
  assert.equal(sold.cash_cents, 49_090);
  assert.equal(sold.strategy_open_positions, 0);
  const state = await readPaperState(fixture.dataDir);
  assert.equal(state.ledger.realized_pnl_cents, -910);
  assert.deepEqual(state.ledger.events.map(event => [event.action, event.authority]),
    [["BUY", "LOCAL_STRATEGY"], ["SELL", "LOCAL_STRATEGY"]]);
  assert.deepEqual(fixture.calls.slice(5), [{ kind: "fx" }, { kind: "quote-sell", amount: QUANTITY }]);

  const replayed = await fixture.runtime().runOnce(input);
  assert.equal(replayed.checked, 0);
  assert.equal(replayed.buys, 0);
  assert.equal(replayed.sells, 0);
  assert.equal(fixture.calls.length, 7);
  assert.deepEqual(await readPaperState(fixture.dataDir), state);
});

test("weak proofs result in zero simulated positions and a durable no-duplicate receipt", async t => {
  for (const [options, blocked, calls] of [
    [{ wrongPool: true }, "EXACT_POOL_QUOTE_UNAVAILABLE", ["mint", "holders", "fx", "quote-buy"]],
    [{ mintAuthority: MINT }, "CLASSIC_SPL_AUTHORITY_PROOF_REQUIRED", ["mint"]],
    [{ incompleteHolders: true }, "FULL_HOLDER_PROOF_OR_CONCENTRATION_LIMIT", ["mint", "holders"]],
  ]) {
    const fixture = await setup(t, options);
    const input = { candidates: [candidate()] };
    const rejected = await fixture.runtime().runOnce(input);
    assert.equal(rejected.status, "CHECKED");
    assert.equal(rejected.receipts[0].status, "BLOCKED");
    assert.equal(rejected.receipts[0].reason, blocked);
    assert.equal(rejected.cash_cents, 50_000);
    assert.equal(rejected.open_positions, 0);
    assert.deepEqual(fixture.calls.map(call => call.kind), calls);
    const original = await readPaperState(fixture.dataDir);
    assert.deepEqual(original.attempts, []);
    assert.deepEqual(original.ledger.events, []);
    assert.equal(original.strategy_checks.length, 1);
    const replay = await fixture.runtime().runOnce(input);
    assert.equal(replay.checked, 0);
    assert.deepEqual(fixture.calls.map(call => call.kind), calls);
    assert.deepEqual(await readPaperState(fixture.dataDir), original);
  }
});

test("unclassified markets stay on watch without any risk or quote requests", async t => {
  const fixture = await setup(t);
  const output = await fixture.runtime().runOnce({ candidates: [candidate({ classification: "UNKNOWN" })] });
  assert.equal(output.top10[0].decision, "WATCH");
  assert.equal(output.shortlisted_memes, 0);
  assert.equal(output.checked, 0);
  assert.deepEqual(fixture.calls, []);
});

test("an expired position with a wrong-pool exit quote stays open and exposes both failure causes", async t => {
  const fixture = await setup(t);
  assert.equal((await fixture.runtime().runOnce({candidates: [candidate()]})).buys, 1);
  fixture.advance(21 * 86_400_000 + 1000);
  fixture.rejectSellPool();
  const rejected = await fixture.runtime().runOnce({candidates: []});
  assert.equal(rejected.receipts[0].status, "EXIT_UNQUOTED");
  assert.equal(rejected.receipts[0].reason, "EXACT_POOL_QUOTE_UNAVAILABLE");
  assert.equal(rejected.receipts[0].exit_reason, "MAX_HOLD_EXPIRED");
  assert.equal(rejected.sells, 0);
  assert.equal(rejected.open_positions, 1);
  assert.equal((await readPaperState(fixture.dataDir)).ledger.events.length, 1);
});

test("separates LOCAL and DOT_5 signal authority and open-position ownership on the shared ledger", async t => {
  const local = await setup(t);
  const dotRuntime = new LocalPaperRuntime({ dataDir: local.dataDir, evidence: local.evidence, clock: local.clock });
  assert.equal((await dotRuntime.processVerifiedReport(report("BUY", local.clock(), "LOCAL_STRATEGY"))).buy_count, 0);
  assert.deepEqual((await readPaperState(local.dataDir)).ledger.events, []);
  const dotBuy = report("BUY", local.clock()).research_signals.signals[0];
  const providerCalls = local.calls.length;
  await assert.rejects(local.bridge.collect({ signal: dotBuy }), { code: "LOCAL_STRATEGY_SIGNAL_INVALID" });
  assert.equal(local.calls.length, providerCalls);

  const localBuy = await local.runtime().runOnce({ candidates: [candidate()] });
  assert.equal(localBuy.buys, 1);
  const rejectedDotSell = await dotRuntime.processVerifiedReport(report("SELL", local.clock()));
  assert.equal(rejectedDotSell.sell_count, 0);
  assert.equal((await readPaperState(local.dataDir)).ledger.positions[0].entry_authority, "LOCAL_STRATEGY");

  const dot = await setup(t);
  const original = new LocalPaperRuntime({ dataDir: dot.dataDir, evidence: dot.evidence, clock: dot.clock });
  assert.equal((await original.processVerifiedReport(report("BUY", dot.clock()))).buy_count, 1);
  const dotPosition = (await readPaperState(dot.dataDir)).ledger.positions[0];
  const before = dot.calls.length;
  const localScan = await dot.runtime().runOnce({ candidates: [] });
  assert.equal(localScan.open_positions, 1);
  assert.equal(localScan.strategy_open_positions, 0);
  assert.equal(localScan.checked, 0);
  assert.equal(dot.calls.length, before);
  assert.deepEqual((await readPaperState(dot.dataDir)).ledger.positions, [dotPosition]);
  assert.equal((await original.processVerifiedReport(report("SELL", dot.clock()))).sell_count, 1);
});
