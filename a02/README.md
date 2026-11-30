# Sniperbot A02 – Etappe A

Independent chain-neutral PAPER_ONLY core, isolated from legacy runner/, r32/ and r40/ code.

Requirements: Node.js 22+, no third-party runtime dependencies, offline tests only. No wallets, keys, signing, orders, payments or blockchain transactions.

Run from this directory: node --test tests/*.test.mjs

Code branch: a02-core. Dot data branch: r32-data.
Canonical A02 data paths on r32-data: catalog/candidates.json, portfolio/holdings.json, signals/dot-1.json through dot-4.json, reports/dot-5-scorecard.json.
Legacy r32/* remains unchanged and is not the A02 contract.

See docs/A02-INTERFACE-CONTRACT.md and docs/A02-ETAPPE-A-UEBERGABE.md.
