# A02 Interface Contract v1.0.0

Status: Etappe-A contract. The five current Dot prompts specify semantic requirements but leave several exact JSON keys and nesting choices undefined. This shared contract fills that structural gap; no Dot prompt is edited.

## Repository and branches

- Repository: 127027/Sniperbot-
- Default code branch: main
- A02 code branch: a02-clean, the clean release branch derived from the verified A02 core
- Dot data branch: r32-data; Etappe C initialized catalog/candidates.json and portfolio/holdings.json. Dot-owned signal/scorecard paths remain absent until their first real publications.
- A02 data root on r32-data: repository root
- Legacy r32/* remains frozen and is not the A02 contract.

Canonical A02 data paths:
- catalog/candidates.json
- portfolio/holdings.json
- signals/dot-1.json
- signals/dot-2.json
- signals/dot-3.json
- signals/dot-4.json
- reports/dot-5-scorecard.json

## Identity and chain IDs

Canonical identity is chain_id plus contract_address. asset_id is their normalized concatenation. Ticker/symbol is never identity. EVM addresses normalize to lowercase; non-EVM addresses preserve case. Initial internal IDs: solana:mainnet-beta and eip155:<chain-number>. The EVM fixture eip155:8453 proves interface compatibility only, not production network support.

## Candidate catalog

The catalog envelope is schema_version, generated_at, mode and candidates. Candidate fields:
- chain_id
- contract_address
- asset_id
- first_discovered_at (immutable)
- last_seen_at
- identity_status
- chain_health
- capabilities
- current_market
- market_history
- sources

chain and address may appear as display aliases. chain_id and contract_address are canonical.

A market point requires chain_id, contract_address, observed_at, received_at, source_id and price_usd. Optional metrics include liquidity_usd, volume_5m_usd, volume_1h_usd, buys_5m, sells_5m, unique_buyers_5m, unique_sellers_5m and data_quality. Buys/sells are transaction counts; unique_buyers/unique_sellers are distinct trader counts only when the provider explicitly supplies them. A combined unique_addresses_5m count is not inferred by adding buyers and sellers because one address may occur in both sets. Missing optional metrics remain absent and are marked DATENFELD_FEHLT in data_quality; never estimate them. Current provider endpoints do not supply a source observation timestamp, so A02 records request-start as observed_at with observation_time_basis=REQUEST_STARTED_AT and actual response receipt as received_at. Three points are the minimum for a calculable trend; five are the target. Fewer points remain visible as INSUFFICIENT_HISTORY.

## Dot feed envelope

Required common fields:
- schema_version: 1.0.0
- run_id: unique ID for one Dot execution
- cycle_id: UTC timestamp of the planned Dot-1 start for the shared hourly cycle
- dot_id: dot-1 through dot-4
- run_status: SUCCESS, PARTIAL or FAILED
- feed_content_status: POPULATED, EMPTY or INVALID
- generated_at: UTC feed creation time
- observed_at: latest source observation represented
- expires_at: after generated_at and no later than 90 minutes later
- input_hashes: path and SHA-256 content hash; optional blob/commit metadata
- sources
- risks
- results
- self_report

Run status, feed-content status and publication status are separate dimensions. Publication is not self-certified inside the feed. Dot 5 independently checks the GitHub commit, blob, fetched content and SHA-256. Publication status in the scorecard is VERIFIED, FAILED, NOT_ATTEMPTED or UNKNOWN.

Role-specific fields are preserved. The base validator reports unknown fields rather than discarding them. Strict per-role schemas require exact final prompt bodies and are a later integration gate.

## Time and cycle

Planning timezone: Europe/Berlin. Stored timestamps: UTC.
- Dot 1 :15
- Dot 2 :30
- Dot 3 :45
- Dot 4 :00
- Dot 5 :05

cycle_id is the planned UTC start of Dot 1 for the hourly cycle. All four Dots copy the same cycle_id. run_id is unique per individual execution. Dot 5 groups only matching cycle_id values and verifies run_id independently.

## Publication proof

A successful write response alone is not proof. Publisher fetches the path again, compares exact content and SHA-256, and records commit SHA and blob SHA in its execution report. Dot 5 independently verifies those facts from GitHub history and the fetched blob. The feed does not self-embed its final commit SHA.

## Holdings access

portfolio/holdings.json is owned by the local paper engine and is published to the root of r32-data through the allowlisted GitHub transport so cloud Dots can read it.
- The laptop paper engine writes and publishes the file; no Dot may write it.
- generated_at is the UTC snapshot-creation timestamp, not the Git commit timestamp.
- The engine refreshes the snapshot every 240 seconds; Dot 4's maximum accepted snapshot age is 300 seconds.
- Dot 1: no holdings access.
- Dot 2: denied by default until the exact prompt explicitly grants access.
- Dot 3: denied by default until the exact prompt explicitly grants access.
- Dot 4: read-only for risk/exit context; it must verify the generated_at age and include the exact holdings content SHA-256 in input_hashes.
- Dot 5: read-only for consistency checks.
No Dot writes holdings.

## Discovery and history

Discovery events are append-only. first_discovered_at is assigned on the first DISCOVERED event and cannot be overwritten by later observations. Each market point retains observed_at and received_at. Historical evaluation uses only points at or before the requested as-of time.

The +100% / 120-minute event uses the earliest chronological observed price point for which a later point within 120 minutes is at least twice that price. It is retrospective evaluation only, never information available to the historical decision-maker. Movement-beginning remains NOT_DEFINED; the second lead-time metric is not calculable until the operator approves a deterministic definition.

## Capability and outage rules

Capability values: SUPPORTED, UNSUPPORTED, UNAVAILABLE, STALE, NOT_CONFIGURED. Chain health: AVAILABLE, DEGRADED, UNAVAILABLE. Any required capability other than SUPPORTED blocks eligibility. Whole-chain outage blocks dependent checks while other chains continue independently.

## Safety

PAPER_ONLY only. No wallets, private keys, signing, real orders, payment rails or blockchain transactions. No third-party runtime dependency. Node.js 22+ built-ins only.

## F3 common-envelope consumption

Engine and dashboard share the same read-only feed inspection. File ownership must match dot_id; time order, duplicate input paths, TTL, run status and content status are checked independently. FRESH is not a trade approval. All inspected feeds remain actionable=false until exact role-specific result mapping is agreed. Dot 4 must match the current holdings SHA-256 and use a snapshot no older than 300 seconds; the strict current-hash rule still invalidates earlier snapshots after heartbeat (unresolved compatibility gate). Dot 5 scorecard validation and current blob/hash/run/cycle comparison do not replace independent commit-history verification. CONTENT_MATCH_ONLY is not publication proof. No Dot-owned files are written.

Follow-up observations preserve pool_address where supplied and transactions_5m only when both buy/sell counts are known (their sum is transaction count, not distinct traders). observed_at is the individual HTTP request start; received_at is the actual response receipt. Tracking attempt timestamps are scheduler metadata, never market points. As-of evaluation excludes points not yet received at the evaluation time. Missing received_at is not replay evidence.
