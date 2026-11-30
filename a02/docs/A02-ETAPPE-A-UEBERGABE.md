# A02 Etappe A – Übergabe

Status: Code and test candidate committed to a02-core. GitHub Actions result must be read back before Etappe A is called PASS.

## Decisions

- Repository: 127027/Sniperbot-
- Default branch: main
- Dot data branch: r32-data, retained and not modified by Etappe A.
- A02 code branch: a02-core, based on main.
- A02 code isolated under a02/ to avoid collisions with legacy runner/, r32/ and r40/.
- A02 canonical data paths on r32-data are unprefixed: catalog/candidates.json, portfolio/holdings.json, signals/dot-1.json through dot-4.json, reports/dot-5-scorecard.json.
- Legacy r32/local/queue.json, r32/signals/* and r32/reports/* remain untouched and are not the A02 contract.

## Repository evidence

- main is the repository default branch.
- r32-data exists and contains r32/local/queue.json, r32/signals/dot-1.json through dot-4.json and r32/signals/scorecard.json.
- Root A02 paths catalog/, portfolio/, signals/ and reports/ were absent on r32-data at inspection.
- The latest fetched legacy queue contained 54 candidates and no per-candidate historical market points.
- A later read showed generated_at 2026-11-30T17:11:33.592Z and was not in the future at the time of that read. The earlier Dot-1 future-timestamp observation remains a historical discrepancy; its cause is not established.

## Contract v1.0.0

See A02-INTERFACE-CONTRACT.md.
- Canonical identity: chain_id + contract_address; asset_id is normalized combination.
- run_id is per Dot execution.
- cycle_id is planned UTC Dot-1 start for the shared hourly cycle.
- Feed run_status and feed_content_status are separate.
- Publication is independently verified through GitHub commit/blob/readback and SHA-256, not self-certified.
- History field: market_history; each point has observed_at, received_at, source_id and price_usd.
- first_discovered_at is immutable in the discovery journal.
- Role-specific Dot payloads remain extensible; exact prompt bodies are required before strict per-role schemas.
- Dot 1 cannot read holdings; Dot 2/3 denied by default pending explicit prompt permission; Dot 4/5 read-only.

## Market movement

- +100% within 120 minutes is a deterministic retrospective event.
- Reference start is the earliest chronological observed point that reaches 2x at a later point within 120 minutes.
- As-of calculations exclude future observations.
- Movement-beginning remains NOT_DEFINED. The proposed local-low/+20%/30-minute/max-10%-drawdown algorithm is not activated pending operator approval.

## Etappe A implementation

Core: identity, time, capabilities, candidate merge, market-history analysis, PAPER_ONLY decision.
Storage: atomic JSON, JSONL, lock, 256-shard index/WAL/rebuild, immutable discovery journal, market history.
Adapters: chain registry contract.
Contracts: shared Dot feed and candidate validators.
Schemas: one Draft 2020-12 bundle defining candidate, catalog, market point, Dot feed, scorecard, holdings, discovery event, chain capabilities, index manifest and paper decision.
Tests: core, storage, second adapter, schema/feed contract.
CI: .github/workflows/a02-core-tests.yml on Node.js 22.

## Known limitations

- Full current five A02 prompt bodies are not all available in this implementation context. The shared envelope is defined; strict role-specific schemas remain open.
- No production Chain or provider adapter is implemented.
- Current legacy queue has no historical market points; the new collector must create them.
- Index performance is unmeasured; 256-shard design is a hypothesis pending 1k/10k/50k/100k tests on target hardware.
- Movement-beginning is not approved.
- No local Windows acceptance test was performed.
- No live provider request, wallet, signature, order or transaction code was added.
- r32-data was not modified; A02 data-path initialization remains a separate integration step.

## Next step

Read back GitHub Actions for a02-core. If all offline tests pass, review the implementation and approve Etappe A. Etappe B can then add fake-provider/outage/recovery integration tests. Dot prompts remain unchanged.
