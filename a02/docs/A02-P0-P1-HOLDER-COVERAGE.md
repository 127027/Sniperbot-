# P0/P1 – Holder coverage and verified chain mapping

Date: 2026-11-30. Branch a02-clean. PAPER_ONLY.

## Operator evidence
Windows 56/56 PASS. Probe at 21:38:45 UTC: DexScreener 21 snapshots PARTIAL (elysium, missing price); GeckoTerminal 16 snapshots PARTIAL (monad, arc); Helius slot 475916139, supply and metadata for USDC succeeded, first getTokenAccounts response 1000 accounts / 980 owners / pages_read 1 / coverage_complete true. The raw RPC response was not captured; total=1000 is a synthetic reproduction of the proven defective condition, not a recorded raw response.

## Red before green
Unmodified adapter plus regression: e826d43914a971e8f3ec4edb0c93171475c72e55. CI https://github.com/127027/Sniperbot-/actions/runs/46519423631: 57 tests, 56 pass, 1 fail. Actual log: "false COMPLETE on full first page", "true !== false".
Fix: 2be56e2a5c0f602827c9b0b5c40533f76964c88e. CI https://github.com/127027/Sniperbot-/actions/runs/46519768232: 62 tests, 62 pass, 0 fail; both offline CLI steps PASS.
Additional hardening and P1 tests in the subsequent commit.

## P0 contract
Helius documentation: https://www.helius.dev/blog/how-to-get-token-holders-on-solana
A02 ends successfully only on a valid empty page. The total field is not used as global coverage proof; a short nonempty page also requires another request. Up to 3 pages of 1000 remain unchanged. Deduplicate by account address; conflicting or duplicate rows, missing address/owner/amount, page errors and supply mismatch all block COMPLETE. Zero balance accounts do not count as positive-balance owners. Supply reuse is limited to 60 seconds. A full account sum and empty page are conservative checks, not an atomic snapshot guarantee.
PARTIAL -> risk_input_status UNAVAILABLE, concentration UNVERWERTBAR, no numeric concentration, holders capability UNAVAILABLE. Only COMPLETE with the new coverage contract, supported evidence, fresh timestamp and valid metrics may retain numerical concentration in the Solana catalog. Old and stale rows are sanitized on catalog assembly; no remote data is rewritten by this code change. F3/F4 not started.
The counts on PARTIAL refer only to valid unique account rows and positive-balance owners observed; rows_received and missing/duplicate counts are separate.

## P1 sources (mainnet only; exact observed provider slugs)
- DexScreener elysium -> eip155:99901 (Kinetiq Hyperliquid L2, HYPE gas): https://elysiums.net/docs/what-is-elysium/ ; independent ID verification https://thegraph.com/docs/en/supported-networks/elysium/ ; provider shows Elysium/HYPE pools https://dexscreener.com/elysium/0xbfca81d9543fd00ae208ad1a3bc81c8039f8381806173a33372689a2aa280ca2 . The older Vulcan Forged Elysium 1339 is not this network; see https://docs.bitquery.io/docs/blockchain/elysium/elysium-chain-id-api/ .
- GeckoTerminal monad -> eip155:143 (mainnet): https://github.com/monad-developers ; provider API-ID monad https://www.geckoterminal.com/monad/pools . Testnet 10143 is not mapped.
- GeckoTerminal arc -> eip155:5042 (Circle mainnet): https://github.com/circlefin/skills/blob/master/plugins/circle/skills/use-arc/SKILL.md (current repository readback) ; Circle launch https://www.circle.com/pressroom/circle-launches-arc-mainnet-an-economic-operating-system-for-the-internet ; provider API-ID arc https://www.geckoterminal.com/arc/pools . Testnet 5042002 is not mapped.
Direct GeckoTerminal network API requests from the research environment were unavailable; provider UI API-ID and operator live response are the evidence for provider support. Fresh live mapping acceptance remains pending; no EVM chain-specific risk adapters are added.

## Live acceptance pending
Use the latest pinned code on Windows. Set A02_HELIUS_PROBE_MINT to EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v, clear R32_PROBE_OFFLINE, run npm test then npm run probe:providers. Expected if all 3 pages are nonempty: PARTIAL, coverage_complete false, risk_input_status UNAVAILABLE, concentration UNVERWERTBAR, no numerical concentration, holders capability UNAVAILABLE. A real network failure is reported separately. Do not start START_RUNTIME.bat. No credentials in logs, no dot changes, no r32-data write, no wallet or transaction execution.
