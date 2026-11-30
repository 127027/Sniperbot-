# A02 Provider Integration – F1/F2

Status: all three API connections and four Helius read methods were confirmed by the operator on 2026-11-30. Holder coverage validation failed in the old release; the corrected release requires a new live USDC probe.

## DexScreener (public market data)

- Discovery source: latest token profiles endpoint.
- Market lookup: token-pairs endpoint in batches of at most 30 addresses per chain.
- Fields mapped when present: USD price, liquidity, m5/h1 volume, m5 buy/sell transaction counts and market cap.
- This API response does not provide unique buyer/seller address counts. Those fields remain `DATENFELD_FEHLT`.
- Scope is latest token profiles, not an exhaustive global new-token feed.

## GeckoTerminal (public market data)

- Discovery source: global new-pools endpoint, page 1.
- Fields mapped when present: base-token USD price, reserve/liquidity, m5/h1 volume, m5 buys/sells and separate m5 buyers/sellers counts.
- The API's aggregate buyer and seller counts do not provide the union of distinct buyer+seller addresses. `unique_addresses_5m` remains `DATENFELD_FEHLT`.
- Public API documentation describes an approximate 10 calls/minute limit; A02 configures 8/minute conservatively.
- API responses are cached and do not provide an exact per-snapshot source observation timestamp. A02 records request-start as observed_at and marks the basis explicitly.

## Helius (Solana only)

- Chain adapter: `solana:mainnet-beta`; not a multi-chain provider.
- Environment variable: `R32_HELIUS_API_KEY`; the key is never written to files or logs.
- Read-only methods: `getSlot`, `getTokenSupply`, DAS `getAsset`, and Helius `getTokenAccounts`.
- A shared global budget allows at most 12 token/holder analyses per hour by default (configurable in `defaults.json`), separate from the per-minute request counter. This conservative ceiling protects monthly DAS credits until the operator confirms the Helius plan.
- Holder scan is bounded by `max_holder_pages` and `holder_page_size`. Only an explicit empty page, reconciled supply and clean account records permit COMPLETE. A page limit, duplicate account, missing fields, inconsistent supply or mid-scan failure yields PARTIAL and capability UNAVAILABLE.
- Owner-share metrics are calculated only from the owner balances returned by the queried pages, divided by token supply. They are named `max_owner_share_observed_pct` and `top_10_owner_share_observed_pct` because the API page order is not assumed to be a globally sorted holder ranking. If coverage is partial, numeric concentration fields are omitted, concentration is UNVERWERTBAR and risk_input_status is UNAVAILABLE. See A02-P0-P1-HOLDER-COVERAGE.md.

## Shared source rate accounting

A02 persists request timestamps and quota state under `.a02-data/rate-limits/`. All processes using the same data directory share each source's rolling-window counter. Conservative defaults:

- DexScreener profiles: 55/minute
- DexScreener token-pair lookups: 250/minute
- GeckoTerminal public API: 8/minute
- Helius RPC/DAS combined: 60/minute

The collector status includes quota used and remaining values where a request was made.

## Data quality contract

- `buys_5m` and `sells_5m` are transaction counts, not trader counts.
- `unique_buyers_5m` and `unique_sellers_5m` are distinct trader counts only where the provider explicitly supplies them.
- `unique_addresses_5m` is not inferred by adding buyer and seller counts.
- `observed_at` is the request-start timestamp for these current-snapshot APIs; `received_at` is when the response was received.
- A02 creates its own polling history; it does not claim that provider snapshots are historical OHLCV.
- Missing fields are marked `DATENFELD_FEHLT`; no estimate or fabricated value is permitted.

## Live acceptance

From the `a02` directory on Windows:

```powershell
# Only if the existing user-level variable is not already set:
$env:R32_HELIUS_API_KEY = "<set locally; never paste it into ChatGPT>"
# Optional: a Solana mint to test token/holder methods:
$env:A02_HELIUS_PROBE_MINT = "<Solana mint address>"
npm run probe:providers
```

The script performs read-only requests only. It never writes to GitHub data branches, signs, creates wallets or sends transactions. Do not paste the API key into ChatGPT or commit it to the repository.

## Candidate follow-up (bounded)

Discovery is not the entire monitoring universe. DexScreener also polls up to 60 existing mapped candidates per run using its existing 30-address batch endpoint. GeckoTerminal polls up to 3 additional existing mapped candidates via `/networks/{network}/tokens/{token_address}/pools`; only matching base-token identities are accepted. The oldest attempted candidate is selected first, with deterministic tie breaks; timestamps persist in candidate tracking metadata even on empty results. No price point is fabricated on failure. Both share the existing per-minute limits. These conservative defaults do not guarantee that a large catalog can be refreshed every minute. Provider docs: https://docs.dexscreener.com/api/reference and https://api.geckoterminal.com/docs/index.html . Live validation pending.
