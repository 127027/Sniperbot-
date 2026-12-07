# Integration acceptance — A02 (PAPER_ONLY)

The [shared strategy plan](https://chatgpt.com/share/6b1422ab-fc9c-83eb-ab2f-a8b48f6859d0) calls for continuous Windows market monitoring, five independent research roles, local simulated execution and a daily comparison with independently observed winners. PRs #111 and #112 provided the shared integration baseline. The Windows configuration uses `PAPER_ONLY`, with walletless quotes and an EUR simulation ledger.

## Progress accounting

Ten equally weighted engineering milestones, each credited only after tests for its specific scope. This is a checklist completion percentage, not profit, market coverage, or production readiness.

| Milestone | Acceptance |
|---|---|
| 1 Shared source baseline | Merge exact #111 and #112 trees, verify hashes and Linux/Windows CI. |
| 2 Local market preview | Normal supervisor starts independent read-only Codex ranking using causal provider/pool windows; local UI endpoint exposes missing evidence and expiry. |
| 3 Market coverage and event capture | Continuous supported event streams and provider quotas, deduplication, reconnect/backfill, measured latency and coverage. |
| 4 Parallel research | Independent role requests/results; pinned identities and expiry; one failed role does not prevent other roles; update five active prompts only after contract tests and rollout. |
| 5 Verified classification and risk | Authenticated address-specific classification, fresh local risk evidence, no invented PASS. |
| 6 Quote evidence | Reconcile exact-route and exact-quantity Codex and previous runtime quote models, FX, cost assumptions and stale quote rejection. |
| 7 Unified paper-entry authority | One persisted EUR ledger, no bypass via old Dot signal, 500 EUR/50 EUR/max 10; actual strategy entry rules. |
| 8 Continuous exit and valuation | Fresh quantity-bound quotes, stop/trailing/max hold, persisted peak and no double fills or false exits. |
| 9 End-to-end UI/reporting and packaging | Real current status for every worker/entry/exit/block; tested single START; release candidate only after prior milestones. |
| 10 Validation and live acceptance | Historical evaluation without lookahead, explicit coverage limitations, measured autonomous paper buy then sell and 24h reliability. |

## Local PAPER_ONLY operation

The normal Windows start uses `PAPER_LOCAL` and the existing V2 research channels. One local strategy worker owns the EUR ledger under `.a02-data`. Local entries require a currently classified Solana mint, causal observations from the same provider and pool, a verified Classic SPL risk check, and current exact-pool buy and reverse quotes. The workflow uses 500 EUR starting cash, 50 EUR per position and a limit of 10 open positions. The ledger records simulated buys, sells and realized profit or loss.

The local sampler reads exact-pool market prices for up to 24 Solana mints per batch. It uses recent PumpSwap receipts and a small collector watch list available before GitHub publication. Each group can use slots the other group leaves free. The sampler records observations in `.a02-data/strategy/pool-observations` and the dashboard shows the measured interval and omissions.

Mature pools use the 5–7 and 60–70 minute comparison windows. A pool with a verified PumpSwap creation receipt can also qualify during its first hour. This path requires the 5–7 minute comparison and an observed baseline recorded within five minutes of the receipt. The growth check then uses that baseline. A receipt proves pool creation. Meme classification comes from exact Solana mint matches in the bounded CoinGecko category reference. The scope of the providers, available classification and exact-pool quotes limit live coverage.


## Pool-event integration (partial milestone 3)
The supervisor starts bounded PumpSwap program-log sessions, with a connection rate limit, capped transaction fallback, bounded durable lead queue, collector intake and independent UI status. Only tracking identities for supported WSOL/USDC pairs are imported; no price, classification or risk pass is inferred. Reconnect gaps, capped queues and unknown coverage are explicit. Backfill, multi-DEX coverage and measured autonomous live latency are still missing. Milestone 3 remains open.


The collector measures the local catalog by chain and its accepted observations by provider, chain and reported DEX. A provider identifies the venue using its own pool record. Missing DEX information has a separate bucket. The age columns intersect the local catalog with usable exact-pool observations. The five-minute count includes the 90-second count. Provider tracking counts use the mints actually requested in that round. Global coverage remains unknown without an independent denominator.

The local dashboard reads `.a02-data/status/market-coverage.json`. Compact summaries go to the UTC-day journal under `.a02-data/coverage` before the collector attempts GitHub publication. The collector log records the separate publication outcome, including any successful ref-conflict recovery.

## Parallel V3 protocol (partial milestone 4)

The supervisor supports a single V3 coordinator alongside the `PAPER_LOCAL` strategy or the `SHADOW_ONLY` preview. The normal Windows configuration selects V2. V3 uses separate request and result paths and sends five independent role requests from one immutable input. It tracks each role independently and checks its pinned request, result bytes and GitHub comment. The confirmed roles and their findings appear in the research section of the dashboard. Dot 2 and Dot 3 can submit address-bound discovery leads. The local strategy makes booking decisions from its own market, risk and executable quote evidence.

A V3 cutover requires the live Dot task configuration to be read back and matched to all five reviewed prompt hashes, the V2 cycle state to be drained, and one selected research protocol in the Windows configuration. The V3 activation record represents that operator verification. The live acceptance still requires five recorded roles and proof that a missing research result leaves the local market and paper processes functioning. The continuous 24-hour market and booking comparison remains part of the live acceptance.

## Paper execution test

The bounded test command uses the same candidate reader and decision path as the local paper worker. It starts with a separate EUR test ledger and requires the same strategy gates, verified Classic SPL mint and holder proof, and walletless exact-pool quotes. A WSOL bridge is accepted if all funds use the exact token pool and the legs join without a split. Quote gaps keep positions open, including after the maximum holding period.

```sh
node scripts/strategy-paper-test.mjs --source-data COLLECTOR_DIR --run CHECK_ID --cycles 1
```

The run report and ledger are stored under `.a02-paper-test/CHECK_ID/`. Repeating a run keeps its ledger and rechecks eligibility. Use `--classification-file` with a current locally verified cache or `--refresh-classification` for the capped public reference. The target directory is separate from the source directory. The offline fixtures exercise BUY, SELL, exact-quote rejection, persisted position ownership and restart deduplication. Live acceptance requires a naturally qualifying market candidate and a later quote-backed exit.
