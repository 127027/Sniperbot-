# A02 Runtime – Etappe D

## Process separation

A02 runs the market collector and paper engine as separate Node.js processes:

- \`npm run collector\` – provider polling, discovery journal, market history, sharded index and candidate-catalog publication.
- \`npm run engine\` – candidate/Dot-feed monitoring, holdings freshness, and the PAPER_ONLY execution boundary.

Both use the same GitHub transport and local \`.a02-data/\` directory. GitHub writes are serialized through a shared local file lock. The collector may write only \`catalog/candidates.json\`; the engine may write only \`portfolio/holdings.json\`. Dot feeds and the scorecard remain Dot-owned.

## Collector behavior

The provider registry is an extension point. No production provider is registered in Etappe D. With an empty registry, the collector reports \`NOT_CONFIGURED\`, writes a local status report and does not fabricate candidates or overwrite the remote catalog.

A registered provider must expose \`providerId\`, \`getHealth()\` returning \`{status:"AVAILABLE"}\`, and \`getMarketSnapshots()\`. Every accepted snapshot requires a canonical chain ID, contract address, observed UTC timestamp and positive USD price. The collector records its actual receive timestamp, appends market history, records discovery events, restores immutable first-discovery timestamps from the remote catalog, updates the 256-shard index and publishes only after verified readback.

Chain identity/holder capabilities remain unavailable unless a matching Chain adapter is registered. Market discovery does not imply identity or risk verification.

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
