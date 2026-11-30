# A02 Runtime – Etappe D

## Process separation

A02 runs the market collector and paper engine as separate Node.js processes:

- \`npm run collector\` – provider polling, discovery journal, market history, sharded index and candidate-catalog publication.
- \`npm run engine\` – candidate/Dot-feed monitoring, holdings freshness, and the PAPER_ONLY execution boundary.

Both use the same GitHub transport and local \`.a02-data/\` directory. GitHub writes are serialized through a shared local file lock. The collector may write only \`catalog/candidates.json\`; the engine may write only \`portfolio/holdings.json\`. Dot feeds and the scorecard remain Dot-owned.

## Collector behavior

The provider registry is an extension point. No production provider is registered in Etappe D. With an empty registry, the collector reports \`NOT_CONFIGURED\`, writes a local status report and does not fabricate candidates or overwrite the remote catalog.

A registered provider must expose \`providerId\`, \`getHealth()\` returning \`{status:"AVAILABLE"}\`, and \`getMarketSnapshots()\`. Every accepted snapshot requires a canonical chain ID, contract address, observed UTC timestamp and positive USD price. The collector records its actual receive timestamp, appends market history, records discovery events, restores immutable first-discovery timestamps from the remote catalog, updates the 256-shard index and publishes only after verified readback.

Helius is registered only for `solana:mainnet-beta` and reads the existing `R32_HELIUS_API_KEY` environment variable. It uses read-only `getSlot`, `getTokenSupply`, `getAsset` and Helius `getTokenAccounts` calls. Holder pagination is capped and explicitly marked PARTIAL when the configured page limit is reached. Helius is not a multi-chain provider. Market discovery does not imply identity or risk verification. Other chains remain UNAVAILABLE/NOT_CONFIGURED for chain-specific checks until their own adapter is implemented.

## Paper engine behavior

The engine reads the candidate catalog, holdings and all four Dot feeds. It validates feed envelopes, expiry and Dot 4's holdings input hash. Missing or invalid feeds are reported individually and are never treated as successful.

The holdings JSON Schema requires \`generated_at\`; A02 defines it as the actual UTC snapshot-creation time, not the commit time. The engine republishes unchanged virtual positions every 240 seconds. The configured maximum age is 300 seconds. After a heartbeat publication, it re-reads Dot 4 and re-checks its holdings input hash; a feed based on the previous snapshot is marked HOLDINGS_INPUT_MISMATCH until Dot 4 publishes against the new snapshot.

Etappe D intentionally has no Dot-to-paper-action mapper. Until Etappe F defines and tests that mapping against the unchanged Dot prompts, the engine reports \`decision_mapping_status: NOT_CONFIGURED\` and creates zero BUY/SELL decisions. It does not invent a feed field, quantity, entry price or exit rule.

## Local configuration

Runtime defaults in \`config/defaults.json\`:

- Collector interval: 60 seconds
- Engine interval: 60 seconds
- Holdings publish interval: 240 seconds
- Holdings maximum age: 300 seconds
- Local state directory: \`.a02-data/\`

Local files are excluded from Git. No database, Docker, external runtime package, wallet, signing or live transaction code is used.

## Start

Run \`START_RUNTIME.bat\` from the A02 directory. It obtains \`A02_GITHUB_TOKEN\` from the existing GitHub CLI session if the variable is not already set, then opens two separate console processes.

The dashboard binds only to `127.0.0.1:3030`, serves a local HTML page and read-only JSON endpoints, and reads the canonical GitHub data paths plus local runtime status. It has no login, external assets, CORS allowance or telemetry.

This starts runtime shells, not a production market-data/trading system. Production providers and signal mapping remain later acceptance gates.

## Etappe F provider integration

- DexScreener discovery uses the latest token-profile endpoint and batched token-pair lookups (maximum 30 addresses per request).
- GeckoTerminal discovery uses the global new-pools endpoint, page 1, with base-token and network relationships included.
- DexScreener supplies m5 buy/sell transaction counts but not distinct trader counts in this API response.
- GeckoTerminal supplies m5 buys/sells and separate distinct buyers/sellers counts. The union of unique buyer and seller addresses is not returned by those aggregate fields and remains `DATENFELD_FEHLT`.
- Neither current-snapshot API provides an exact per-snapshot source observation timestamp. A02 records the request-start timestamp as `observed_at`, the response receipt timestamp as `received_at`, and `data_quality.observation_time_basis=REQUEST_STARTED_AT`.
- Market history is created by A02's own polling snapshots (at least three, target five); it is not misrepresented as provider-supplied historical OHLCV.
- Helius is Solana-only. It reads `R32_HELIUS_API_KEY`; no key is printed or stored. Holder scans are bounded to configured pages, with partial coverage explicitly reported.
- Run `npm run probe:providers` on Windows for live read-only connectivity checks. Offline CI fixtures do not count as a live provider acceptance test.

## Holder coverage correction

The Helius adapter requires an explicit empty page, reconciliation of unique account balances with a recent supply sample, and no duplicates or missing fields. Incomplete results have no numeric concentration fields and cannot satisfy the holders capability. The collector strips legacy and stale Solana concentration values on catalog assembly. This is a conservative evidence rule, not a guarantee of an atomic chain snapshot or full risk assessment. See A02-P0-P1-HOLDER-COVERAGE.md.
