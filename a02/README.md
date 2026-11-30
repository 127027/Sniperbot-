# Sniperbot A02 – Clean Core Release

This clean release contains only the A02 chain-neutral core, its shared JSON Schema, configuration, offline tests and A02 documentation.

## Requirements

- Windows 10/11
- Node.js 22 or newer (the official Node.js installer includes npm)
- No third-party runtime dependencies
- No API keys, wallet, signing or blockchain transaction capability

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

This release is the A02 core/library and offline test package. It does **not** yet contain an autonomous runtime, market-data collector, production Chain/Provider adapters, dashboard, GitHub data-branch transport or live/paper execution loop. `START.bat` validates the core; it does not start an autonomous trading bot.

## Safety

`PAPER_ONLY` is the only supported mode. No wallets, private keys, signing, live orders, payments or blockchain transactions are included.

See `docs/A02-INTERFACE-CONTRACT.md` and `docs/A02-ETAPPE-A-UEBERGABE.md` for the current interface and known limitations.
