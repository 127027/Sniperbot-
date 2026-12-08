# A02: 5 × 2 parallel hourly coin reviews (isolated PAPER_ONLY preview)

Not connected to the active V2/V3 runtime, GitHub mailboxes, or an account. No orders. Keep the existing tasks, timer and working tree intact until one laptop-originated test proves dispatch, actual worker start, pinned readback and laptop acceptance. Then pause old tasks reversibly and roll over, with rollback; do not make five paid Work tasks part of this test.

- Laptop continuously scans. Each hourly assignment prioritizes existing simulated positions, then picks up to ten total distinct tokens ranked by the laptop's independently supplied and explainable potential score. Fresh matching pool/provider measurements must prove at least +50% over an observed 55–60 minute interval within the last hour for a new entry. No assumed global coverage. Do not rank stale or unclassified entries or pad empty slots. Other providers or pools are different series, not interchangeable.
- The five roles are identical and numbered. Each receives up to two assigned tokens. They do not wait for each other. Record cycle, worker, immutable input, decision, source and observation time separately; each eligible job must be idempotent and recoverable. Job IDs and receipt pinning belong to the transport adapter, not this pure planner.
- Common prompt: “Use only assigned identities and the exact pool. For ENTRY_REVIEW return BUY, NO_BUY or INSUFFICIENT_EVIDENCE. For POSITION_REVIEW return HOLD, SELL or INSUFFICIENT_EVIDENCE. For each task explain the reason, give a verifiable source and say what evidence is missing. No orders, no wallets, and no quote without evidence. PAPER_ONLY; these are recommendations, not transaction instructions. Return one entry per assigned ID, never fill a missing slot with another asset.”
- Laptop alone can book simulated entries/exits, after fresh exact-pool executable price, reverse quote, risk and exposure checks. Missing/stale data, ambiguity or missing worker output must be visible and cannot authorize a paper entry. Recheck all simulated holdings including during hours with zero new candidates.
- Wire separation: old V2 is sequential and does not accept this advisory preview payload. Current V3 replicates one immutable batch to five different roles. Adapt a new isolated opt-in transport and dashboard before configuring a real worker; do not publish preview data into active V2/V3 paths. The current isolated planner is in src/experimental/paper-coin-review.mjs.

## Local input smoke test

Run this from the extracted A02 folder, naming the existing data folder explicitly:

```powershell
node scripts/paper-coin-review-preview.mjs --source-data ".a02-data"
```

This one-shot command reads the collector catalog, the verified Solana meme-reference cache, and the EUR paper ledger. It prints a plan with pool/provider evidence and coverage gaps. It does not create a post, dispatch a worker, change the ledger, or book a trade. Existing positions can still be assigned when the catalog is stale. Fresh same-pool samples that lack a verified category or a qualifying hour anchor do not create an entry. Potential is a transparent preview score based on bounded momentum, liquidity and recent volume; it is not a forecast.

## Isolated laptop-to-Dot accept-and-readback protocol

The experimental coordinator can publish small 1–2-coin assignments in
`coordination/coin-review-v1/dot-N/<run_id>/request.json` on the existing data
branch, then posts an `A02_REVIEW_V1` line to the corresponding GitHub PR
#105–109. Each numbered worker ignores old V2/V3 mailbox commands. Results are
read back and checked against the exact task, Git blob, canonical comment and
role before the loopback dashboard displays them. A missing result in one role
does not block the rest. The absence of eligible coins does not generate a
test signal. The position-only review is independent of new movers.

This is disabled in default config pending live acceptance. To select the
test manually in an isolated PAPER_ONLY installation set
`runtime.integration_stage` to `SHADOW_ONLY`,
`runtime.research_protocol` to `COIN_REVIEW_V1`, and
`runtime.coin_review_dispatch_approved` to `true`. Start through the existing
supervisor. Never start a second supervisor beside the old bot. Reuse user
secrets locally without copying them to GitHub. Results appear in 5×2 section
and on `/api/coin-review`; a BUY is only an advisory and cannot book a trade.
Activation requires a trusted real Windows assignment and corresponding
worker reply; synthetic fixture tests do not count as live acceptance.
