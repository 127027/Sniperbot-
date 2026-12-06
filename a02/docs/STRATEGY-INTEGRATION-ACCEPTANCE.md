# Integration acceptance — A02 (PAPER_ONLY)

Scope: approved architecture from PR #111 + PR #112; https://chatgpt.com/share/6b1422ab-fc9c-83eb-ab2f-a8b48f6859d0. The full shared-chat text was not independently recovered for this implementation; verify against the owner-approved checklist. No real money, wallet, signing or swap execution. No new paid APIs or Work webhooks.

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


## Parallel V3 protocol (partial milestone 4)
V3 has a separate command, paths, request/result schema versions and five independent zero-predecessor role requests from the same immutable input. The isolated coordinator persists each role separately, validates pinned result bytes and comment receipt, serializes only shared Git writes, and never blindly reposts uncertain comments. Five complete role-prompt drafts are present. They have not been activated. The normal Windows launcher still starts V2. V3 still needs an integrated runner, verified discovery/result aggregation and migration/cutover checks. Dot 5 is an independent input audit, not a five-result final authority. No V3 result authorizes a paper booking. Milestone 4 remains open.


V3 now has an alternative supervisor runner, persisted active batch, verified local result aggregation and discovery intake, and independent dashboard status. V2 remains default; cutover requires an explicit local operator attestation matching all five exact prompt hashes and drained legacy state. No activation attestation has been created. The five active prompts still use V2. A real migration and autonomous live evidence remain outstanding.

## Paper execution test

The bounded test command uses the same candidate reader and decision path as the local paper worker. It starts with a separate EUR test ledger and requires the same strategy gates, verified Classic SPL mint and holder proof, and walletless exact-pool quotes. A WSOL bridge is accepted if all funds use the exact token pool and the legs join without a split. Quote gaps keep positions open, including after the maximum holding period.

```sh
node scripts/strategy-paper-test.mjs --source-data COLLECTOR_DIR --run CHECK_ID --cycles 1
```

The run report and ledger are stored under `.a02-paper-test/CHECK_ID/`. Repeating a run keeps its ledger and rechecks eligibility. Use `--classification-file` with a current locally verified cache or `--refresh-classification` for the capped public reference. The target directory is separate from the source directory. The offline fixtures exercise BUY, SELL, exact-quote rejection, persisted position ownership and restart deduplication. Live acceptance requires a naturally qualifying market candidate and a later quote-backed exit.
