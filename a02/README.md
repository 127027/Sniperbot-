# Sniperbot A02 – Clean Core Release

This clean release contains the A02 chain-neutral core, its shared JSON Schema, configuration, offline tests and A02 documentation.

## Requirements

- Windows 10/11 with Windows PowerShell 5.1
- Node.js 22 or newer (the official Node.js installer includes npm)
- GitHub CLI authenticated to repository `127027/Sniperbot-` (one-time setup: `gh auth login`)
- No third-party Node.js runtime dependencies
- No market-provider API key is currently required for public market-data collection. Helius Solana token/holder checks use the existing `R32_HELIUS_API_KEY` environment variable when configured.

## Start the bot with one double-click

1. Extract the repository ZIP.
2. Open the `a02` directory.
3. Double-click **`START.bat`**.

The single starter checks Node.js/npm and GitHub authentication, runs the offline test suite, starts the Collector, Paper Engine and Dashboard in separate console windows, checks that the Dashboard answers on loopback, and opens it in the browser.

If a process from this exact A02 folder is already running, the starter detects it and does not start a duplicate. The internal PowerShell supervisor is `scripts/start-runtime.ps1`; it is not a second start file and should not be launched manually.

To stop the runtime, close the three process windows named Collector, Paper Engine and Dashboard. Run `START.bat` again to start any missing process without duplicating processes that are already running.

## Manual validation (optional)

Open PowerShell in this directory and run:

```powershell
node --version
npm test
```

## Important status

This release includes the A02 core, GitHub data-branch transport, separate collector and paper-engine runtime processes, DexScreener and GeckoTerminal public market-data adapters, a Helius Solana RPC adapter, and offline tests. It does **not** include a Dot-to-paper-action mapper, the autonomous Dot orchestrator, or live trade execution. The collector registers both public market-data providers and reports concrete availability, rate-limit, timeout and data-quality states rather than fabricating market data. The engine monitors candidate and Dot feeds and refreshes the published holdings snapshot, but deliberately creates no BUY/SELL decisions until the approved signal mapping is implemented and tested.

The local dashboard is available at `http://127.0.0.1:3030` and binds only to loopback. It has no login, external assets or telemetry. The collector registers DexScreener and GeckoTerminal. Helius uses the existing `R32_HELIUS_API_KEY` environment variable for Solana-only token/holder checks; without it, Solana token/holder capabilities are explicitly `NOT_CONFIGURED`, while public market-data collection continues. The engine reads the seven canonical data paths, checks Dot-feed validity/freshness, verifies Dot 4's holdings input hash, and republishes `portfolio/holdings.json` every 240 seconds so its `generated_at` snapshot timestamp remains inside the 300-second freshness limit. It does not create trades until Dot-to-paper-action mapping is approved and implemented.

## Safety

`PAPER_ONLY` is the only supported mode. No wallets, private keys, signing, live orders, payments or blockchain transactions are included.

See `docs/A02-INTERFACE-CONTRACT.md` and `docs/A02-ETAPPE-A-UEBERGABE.md` for the current interface and known limitations.

### Local opportunity screening (PAPER_ONLY)
Every collector pass writes `.a02-data/opportunities/screen.json` (whole available catalog) and `preview.json` (bounded source-separated evidence preview). Collector status includes `opportunity_screen` counts. A preview is NOT_DISPATCHED, not a Dot result or BUY. Missing/stale data remains in the refresh lane. Source count does not establish independent upstream sources. No extra API calls, event dispatch or trading is enabled by this step.

Targeted refresh: up to three selected assets are re-queried using the existing DexScreener/GeckoTerminal quota buckets. Exact chain + contract + pool is required. Results are stored in `.a02-data/opportunities/live-evidence.json` with separate provider outcomes. This local file is not a dispatched job, does not certify source independence and cannot authorize trades.

### Single Dot-1 event pilot (PAPER_ONLY)
After installing this revision, start the normal collector with START.bat. Once .a02-data/opportunities/live-evidence.json contains a fresh successful or partial refresh, run PILOT_DOT1.bat (existing GitHub CLI login 127027). The script creates and verifies one immutable v1 request, posts the PR #104 trigger, and checks the result automatically. State: .a02-data/coordination/dot1-pilot.json. Rerunning resumes that job; an uncertain POST is never blindly repeated. Use PILOT_DOT1.bat --next only after a terminal result and after reviewing it. No automatic Dot2 handoff or orders. Do not delete .a02-data. Old running collector processes must be stopped before updating code. No API key purchase required.

Pilot research capacity: pools below USD 1000 reserve value are retained in THIN_POOL_WATCH, not selected for expensive targeted research or v1 job creation. This provisional filter is not a trade or slippage guarantee. Local targeted refresh attempts are persisted in .a02-data/opportunities/refresh-rotation.json. Dashboard shows the local pilot separately from canonical feeds. Catalog identity is kept in local provenance; only EXTERNALLY_VERIFIED maps to v1 VERIFIED.

### Staged V2 pilot
PILOT_V2.bat is a separate explicit single-cycle runner for PRs #105 and #106. Do not start before the two new Work event tasks have been configured with their pinned V2 role prompts. Stops at unconnected Dot3, does not authorize trades. The v1 pilot remains unchanged. State .a02-data/coordination/research-v2-state.json. No continuous loop or automatic restart of terminal cycles.
