# F3 and independent offline development

Branch a02-clean. No writes to r32-data, no changes to Dot prompts, no active runtime. Baseline 66/66 CI.

- 6def751023701c0e73e41d4012a10b1cbab4532d, CI 46530444154: 72/72 tests. Common feed and scorecard inspection, owner/time/status separation, current holdings hash and age. All feeds actionable=false. Scorecard content match is not independent commit proof.
- 035eec8de06ecd749ecfb83da74ee675fa788373, CI 46530836298: 76/76 tests. Bounded follow-up polling and rotation after discovery, isolated provider failures, tracking metadata. New endpoints live validation pending.
- 4829a23023517ac0cd13b2d121c61b429fcd49d8 and 368d393ae5e403a832e09f9b1fe0f2187755d75e: schema fields, per-request timestamps, point validation, tracking integration test. 
- This revision: point-in-time replay core and tests. Acceptance evidence must come from CI for the actual revision.

## F3 role coverage (semantic review, not live acceptance)
Dot 1 needs transactions, separate unique buyer/seller counts, history and evidence. Transactions computed only from explicit counts. Unique address union missing.
Dot 2 needs early discovery, immutable discovery timestamp, continued monitoring and minimum 3 / target 5 observations. Bounded tracking added; global discovery and coverage not proven.
Dot 3 needs event/news narratives with provenance; no exact role-result JSON mapping or live publication verified.
Dot 4 requires current holdings and complete risk evidence. Hard holder gate exists. Current hash invalidates on heartbeat; resolution requires a validated historical snapshot binding and position-change rules, not bypassing the hash. EVM risk adapters and sellability absent.
Dot 5 scorecard structural and content consistency checks exist; independent GitHub history verification and actual Dot execution/watchdog remain open. Dot 5 never trades.
Exact role result nesting is undefined in shared contract. No guesses from R32. F3 not complete. No live paper order flow wired.

## Replay
Pure offline module src/core/paper-replay.mjs. Explicit USD synthetic policy required; not a production budget or EUR/USD conversion. Requires normalized test-harness intents, explicit source and pool, as-of quote availability, max open positions, hourly entry limit, available cash, explicit fees/slippage; duplicate decision protection; sells not subject to entry gates. No network, no wallet, no transport, no runtime wiring. Prices are simulated as-of quotes, not guaranteed executable fills; liquidity, price impact, exit routing and calibrated fees require further evidence. Fixture results are not a historical strategy backtest. Actual A02 catalog and portfolio read at aa201b3a1ab0a05291c0bc044693e2932c37a64a are both empty. Real historical replay needs genuine received-at data and role decisions. Do not infer performance from these tests.

## Pending live
Corrected USDC probe (expected PARTIAL with 3 full pages), new chain mappings and new tracking endpoint on Windows. No runtime started. F4 remains open.
