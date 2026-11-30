# A02 P0 Hotfix – Skript-Regression

Datum: 30.11.2026
Branch: a02-clean; Modus PAPER_ONLY.
Basis: 67dec454174d36cc92c53f5b02f78eb886a4c0da.
Historischer Negativtest: 5c7b1059f911339af7a31148fa092eeb3ed01c00.
Identischer fehlerhafter Skript-Blob: 36054c3479d1af8b0e58c1561918c3e0f7438a28.

## Befund und Korrektur

Die Probe deklarierte limiter, übergab bei Helius jedoch rateLimiter als nicht deklarierte Variable. Jetzt wird SourceRateLimiter wie im Collector einmal unter dem Namen rateLimiter erzeugt und an alle drei Provider übergeben.

Vollständiger Bestand a02/scripts/*.mjs:

| Datei | Befund | Korrigiert | Ausführung |
|---|---|---|---|
| probe-providers.mjs | ReferenceError und fehlende Offline-Ausführung | JA | Offline-CI PASS |
| check-github-data-transport.mjs | Kein gleichartiger Variablenfehler; kein isolierter Offline-Modus | JA (Offline-Modus) | Offline-CI PASS |

Syntaxprüfung und echte CLI-Ausführung in Kindprozessen. Die drei neuen Tests prüfen die Skriptliste und beide CLIs. Der Offline-Test sperrt globalThis.fetch; die CLIs erhalten eine eigene strikt begrenzte Fixture-Transportfunktion. Fixtures können niemals auf echte APIs zurückfallen. Der Live-Pfad verwendet keine Fixtures. Offline nutzt die Provider-Probe ein temporäres Verzeichnis und löscht es im finally-Block. Offline verwendet künstliche Zugangsdaten, keine Betreiber-Geheimnisse.

## Rot vor Grün

Testcommit: 0b9b682798d64d05d3259eb841462f451efcdaab
CI: https://github.com/127027/Sniperbot-/actions/runs/46517028315
Historischer Commit wurde als separates Worktree ausgecheckt. Der neue Test schlug erwartungsgemäß fehl. Der damalige Gesamt-CI-Lauf war rot (54/56).

```text
grep -F "ReferenceError: rateLimiter is not defined" "$RUNNER_TEMP/a02-red.log"
not ok 1 - provider CLI executes all three providers offline
    ReferenceError: rateLimiter is not defined
# tests 1
# pass 0
# fail 1
    ReferenceError: rateLimiter is not defined
not ok 48 - provider CLI executes all three providers offline
    ReferenceError: rateLimiter is not defined
not ok 49 - GitHub transport CLI reads all seven fixture paths without real network
# tests 56
# pass 54
# fail 2
```

Fixcommit: 9406007732444b8f4cab38ef6982617fce59cd3d
CI: https://github.com/127027/Sniperbot-/actions/runs/46517194822
CI-Status: SUCCESS; 56/56 PASS.
Beide CLI-Aufrufe zusätzlich als eigenständige CI-Schritte erfolgreich.

```text
ok 48 - provider CLI executes all three providers offline
ok 49 - GitHub transport CLI reads all seven fixture paths without real network
# tests 56
# pass 56
# fail 0
```

## Tatsächliche Offline-Ausgabe – Provider-Probe

Nur synthetische Fixtures, keine Markt- oder Blockchain-Evidenz.

```json
{
  "mode": "OFFLINE_FIXTURE_PROVIDER_PROBE",
  "network_access": "DISABLED",
  "generated_at": "2026-11-30T21:29:07.291Z",
  "providers": [
    {
      "provider_id": "dexscreener",
      "health": {
        "status": "AVAILABLE",
        "source_id": "dexscreener",
        "authentication": "PUBLIC",
        "network_probe": "ON_FIRST_REQUEST"
      },
      "status": "AVAILABLE",
      "snapshots_received": 1,
      "report": {
        "provider_id": "dexscreener",
        "status": "AVAILABLE",
        "discovery_scope": "latest_token_profiles_only",
        "profiles_received": 1,
        "profiles_used": 1,
        "pairs_received": 1,
        "snapshots_created": 1,
        "unmapped_chain_ids": [],
        "missing_price_count": 0,
        "issues": [],
        "quota": [
          {
            "source_id": "dexscreener:profiles",
            "limit": 55,
            "used": 1,
            "remaining": 54,
            "window_ms": 60000,
            "reset_at": "2026-11-30T21:30:07.292Z"
          },
          {
            "source_id": "dexscreener:tokens",
            "limit": 250,
            "used": 1,
            "remaining": 249,
            "window_ms": 60000,
            "reset_at": "2026-11-30T21:30:07.313Z"
          }
        ],
        "data_fields": {
          "price_usd": "SUPPORTED",
          "liquidity_usd": "SUPPORTED_IF_RETURNED",
          "volume_5m_usd": "SUPPORTED_IF_RETURNED",
          "buys_5m": "SUPPORTED_IF_RETURNED",
          "sells_5m": "SUPPORTED_IF_RETURNED",
          "unique_buyers_5m": "DATENFELD_FEHLT",
          "unique_sellers_5m": "DATENFELD_FEHLT",
          "unique_addresses_5m": "DATENFELD_FEHLT",
          "observation_time_basis": "REQUEST_STARTED_AT"
        }
      }
    },
    {
      "provider_id": "geckoterminal",
      "health": {
        "status": "AVAILABLE",
        "source_id": "geckoterminal",
        "authentication": "PUBLIC",
        "network_probe": "ON_FIRST_REQUEST"
      },
      "status": "AVAILABLE",
      "snapshots_received": 1,
      "report": {
        "provider_id": "geckoterminal",
        "status": "AVAILABLE",
        "discovery_scope": "global_new_pools_page_1",
        "pools_received": 1,
        "pools_used": 1,
        "snapshots_created": 1,
        "unmapped_network_ids": [],
        "missing_base_token_count": 0,
        "missing_price_count": 0,
        "issues": [],
        "quota": [
          {
            "source_id": "geckoterminal:public",
            "limit": 8,
            "used": 1,
            "remaining": 7,
            "window_ms": 60000,
            "reset_at": "2026-11-30T21:30:07.318Z"
          }
        ],
        "data_fields": {
          "price_usd": "SUPPORTED_IF_RETURNED",
          "liquidity_usd": "SUPPORTED_IF_RETURNED",
          "volume_5m_usd": "SUPPORTED_IF_RETURNED",
          "buys_5m": "SUPPORTED_IF_RETURNED",
          "sells_5m": "SUPPORTED_IF_RETURNED",
          "unique_buyers_5m": "SUPPORTED_IF_RETURNED",
          "unique_sellers_5m": "SUPPORTED_IF_RETURNED",
          "unique_addresses_5m": "DATENFELD_FEHLT",
          "observation_time_basis": "REQUEST_STARTED_AT"
        }
      }
    },
    {
      "provider_id": "helius-solana",
      "health": {
        "health": "AVAILABLE",
        "status": "AVAILABLE",
        "slot": 42,
        "checked_at": "2026-11-30T21:29:07.325Z"
      },
      "capabilities": {
        "token_info": "SUPPORTED",
        "holders": "SUPPORTED"
      },
      "token_info": {
        "status": "SUPPORTED",
        "checked_at": "2026-11-30T21:29:07.329Z",
        "decimals": 0,
        "supply_raw": "1000",
        "supply_ui": 1000,
        "name": "Fixture",
        "symbol": "FIX",
        "metadata_status": "SUPPORTED",
        "data_fields": {
          "supply": "SUPPORTED",
          "decimals": "SUPPORTED",
          "name": "SUPPORTED",
          "symbol": "SUPPORTED"
        }
      },
      "holders": {
        "status": "SUPPORTED",
        "checked_at": "2026-11-30T21:29:07.335Z",
        "token_account_count": 1,
        "unique_owner_count": 1,
        "pages_read": 1,
        "max_pages": 3,
        "coverage_complete": true,
        "coverage_status": "COMPLETE",
        "missing_owner_count": 0,
        "missing_amount_count": 0,
        "max_owner_share_observed_pct": 100,
        "top_10_owner_share_observed_pct": 100,
        "concentration_basis": "AGGREGATED_OWNERS_IN_RETURNED_TOKEN_ACCOUNTS",
        "data_fields": {
          "unique_owner_count": "SUPPORTED",
          "concentration": "SUPPORTED"
        }
      },
      "quota": [
        {
          "source_id": "helius:rpc",
          "limit": 60,
          "used": 1,
          "remaining": 59,
          "window_ms": 60000,
          "reset_at": "2026-11-30T21:30:07.323Z"
        },
        {
          "source_id": "helius:token-check",
          "limit": 12,
          "used": 1,
          "remaining": 11,
          "window_ms": 3600000,
          "reset_at": "2026-11-30T22:29:07.325Z"
        },
        {
          "source_id": "helius:rpc",
          "limit": 60,
          "used": 2,
          "remaining": 58,
          "window_ms": 60000,
          "reset_at": "2026-11-30T21:30:07.323Z"
        },
        {
          "source_id": "helius:rpc",
          "limit": 60,
          "used": 3,
          "remaining": 57,
          "window_ms": 60000,
          "reset_at": "2026-11-30T21:30:07.323Z"
        },
        {
          "source_id": "helius:rpc",
          "limit": 60,
          "used": 4,
          "remaining": 56,
          "window_ms": 60000,
          "reset_at": "2026-11-30T21:30:07.323Z"
        }
      ]
    }
  ]
}
```

## Tatsächliche Offline-Ausgabe – GitHub-Transport-Probe

Nur synthetische Fixtures. Die angezeigten SHAs und Dateizustände sind keine echten Repository-Befunde.

```json
{
  "repository": "127027/Sniperbot-",
  "branch": "r32-data",
  "branch_head": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "mode": "OFFLINE_FIXTURE_READ_ONLY",
  "network_access": "DISABLED",
  "files": [
    {
      "path": "catalog/candidates.json",
      "status": "PRESENT",
      "blob_sha": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "content_sha256": "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a"
    },
    {
      "path": "portfolio/holdings.json",
      "status": "PRESENT",
      "blob_sha": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "content_sha256": "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a"
    },
    {
      "path": "signals/dot-1.json",
      "status": "MISSING"
    },
    {
      "path": "signals/dot-2.json",
      "status": "MISSING"
    },
    {
      "path": "signals/dot-3.json",
      "status": "MISSING"
    },
    {
      "path": "signals/dot-4.json",
      "status": "MISSING"
    },
    {
      "path": "reports/dot-5-scorecard.json",
      "status": "MISSING"
    }
  ]
}
```

## Windows-Abnahme

Vom Repository-Stamm: git pull origin a02-clean. Im a02-Ordner:

```powershell
npm test
$env:R32_PROBE_OFFLINE = "1"
npm run probe:providers
node scripts/check-github-data-transport.mjs
Remove-Item Env:R32_PROBE_OFFLINE
npm run probe:providers
```

Offline-Schalter niemals beim Live-Nachweis gesetzt lassen. Live-API-Ergebnisse: NOT_TESTED. Helius Token-/Holder-Live-Test braucht eine lokal gesetzte A02_HELIUS_PROBE_MINT und den vorhandenen R32_HELIUS_API_KEY.

r32-data HEAD beim Readback: aa201b3a1ab0a05291c0bc044693e2932c37a64a. Kein Schreibzugriff auf r32-data, keine Dot-Prompt-Änderung, keine Token-Erneuerung, keine F3/F4-Arbeiten, keine Wallets oder BUY/SELL-Ausführung. PAPER_ONLY.
