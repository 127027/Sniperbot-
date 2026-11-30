# Sniperbot A02 – Clean Core Release

This clean release contains only the A02 chain-neutral core, its shared JSON Schema, configuration, offline tests and A02 documentation.

## Requirements

- Windows 10/11
- Node.js 22 or newer (the official Node.js installer includes npm)
- No third-party runtime dependencies
- No market-provider API key is currently required; GitHub data-branch access requires the existing GitHub CLI token. No wallet, signing or blockchain transaction capability is included.

## Validate the A02 core on Windows

1. Extract the repository ZIP.
2. Open the `a02` directory.
3. Double-click `START.bat`.

The script checks the Node.js version and runs the offline test suite with `npm test`.

## Command-line alternative

Open PowerShell in this directory and run:

```powershell
node --version
npm test
```

## Important status

This release includes the A02 core, GitHub data-branch transport, separate collector and paper-engine runtime processes, and offline tests. It does **not** yet include production market-data providers, a Dot-to-paper-action mapper or the dashboard. The collector therefore reports `NOT_CONFIGURED` until a provider is registered. The engine monitors candidate and Dot feeds and refreshes the published holdings snapshot, but deliberately creates no BUY/SELL decisions until the approved signal mapping is implemented and tested. `START.bat` validates the core; `START_RUNTIME.bat` starts the two separate runtime processes.

## Start the separate runtime processes

1. Ensure GitHub CLI is authenticated to repository `127027/Sniperbot-`.
2. Run `START_RUNTIME.bat` from the A02 directory.
3. Three console windows open: Collector, Paper Engine and Dashboard.

The batch file obtains the GitHub token from `gh auth token` when `A02_GITHUB_TOKEN` is not already set. It never prints the token. Local runtime state is stored in `.a02-data/` and is excluded from Git.

The local dashboard is available at `http://127.0.0.1:3030` and binds only to loopback. It has no login, external assets or telemetry. The collector currently has no production provider registered and reports `NOT_CONFIGURED`; it does not invent market data. The engine reads the seven canonical data paths, checks Dot-feed validity/freshness, verifies Dot 4's holdings input hash, and republishes `portfolio/holdings.json` every 240 seconds so its `generated_at` snapshot timestamp remains inside the 300-second freshness limit. It does not create trades until Dot-to-paper-action mapping is approved and implemented.

## Safety

`PAPER_ONLY` is the only supported mode. No wallets, private keys, signing, live orders, payments or blockchain transactions are included.

See `docs/A02-INTERFACE-CONTRACT.md` and `docs/A02-ETAPPE-A-UEBERGABE.md` for the current interface and known limitations.
