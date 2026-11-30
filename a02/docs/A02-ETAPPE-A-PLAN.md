# A02 Etappe A Plan

## Scope

Build only chain-neutral core logic, storage primitives, JSON Schemas and offline tests. No Dot execution, live provider calls, dashboard, Windows startup scripts or real transactions.

## Implementation sequence

1. Confirm repository, branch and actual tree.
2. Keep r32-data as the existing Dot data branch; create a02-core from main for A02 code.
3. Isolate A02 under a02/ because legacy runner/, r32/ and r40/ already exist.
4. Implement canonical identity, UTC time validation, capability states and chain readiness.
5. Implement candidate creation/merge and timestamped market history.
6. Implement immutable discovery journal and file-backed market history.
7. Implement atomic JSON writes, JSONL append, lock file and 256-shard index with WAL replay/rebuild.
8. Implement a chain adapter registry; test Solana and EVM-shaped fake adapters without changing core.
9. Define shared JSON Schemas and validate feed envelope/candidate identity.
10. Implement PAPER_ONLY decision objects with no network/order side effects.
11. Run offline tests in GitHub Actions on Node.js 22.
12. Update handoff with commit, workflow and exact test summary.

## Acceptance

- Offline tests pass on Node.js 22.
- A second chain adapter registers without changing registry/core.
- Ticker/symbol cannot act as identity.
- EVM address normalization is case-insensitive; Solana base58 remains case-sensitive.
- Missing, stale, unavailable and unconfigured required capabilities block readiness.
- first_discovered_at never changes after initial discovery.
- Index WAL replays an interrupted update; rebuild reproduces the index.
- History is append-only and as-of evaluation excludes future points.
- Dot feed requires run_id and cycle_id.
- Run/content/publication statuses remain separate.
- Signal expiry cannot exceed 90 minutes.
- PAPER_ONLY is enforced; no live order or signing capability exists.
- No third-party runtime dependency is introduced.

## Explicit non-goals

No production chain/provider adapter, no actual market polling, no Dot prompt changes, no r32-data writes, no migration of old R32 queue data, no production performance claims.
