# A02 – Arbeitsprotokoll Etappe F1/F2

Stand: 30.11.2026  
Branch: `a02-clean`  
Aktueller HEAD: `5c7b1059f911339af7a31148fa092eeb3ed01c00`  
Betriebsmodus: `PAPER_ONLY`

## 1. Abnahmeübersicht

| Bereich | Implementierung | Offline-CI | Live-/Windows-Test |
|---|---|---|---|
| DexScreener | IMPLEMENTIERT | PASS | NOT_TESTED |
| GeckoTerminal | IMPLEMENTIERT | PASS | NOT_TESTED |
| Helius Solana | IMPLEMENTIERT | PASS | NOT_TESTED |
| Collector-Integration | IMPLEMENTIERT | PASS | NOT_TESTED |
| Provider-Status im Dashboard | IMPLEMENTIERT | PASS | NOT_TESTED |

Letzter GitHub-Actions-Lauf: [Run 46514057684](https://github.com/127027/Sniperbot-/actions/runs/46514057684)  
Ergebnis: **53 Tests, 53 PASS, 0 FAIL**.  
Der Lauf gehört exakt zum aktuellen HEAD `5c7b1059f911339af7a31148fa092eeb3ed01c00`.

Wichtig: Die 53 Tests verwenden Offline-Fixtures und Mock-Antworten. Sie beweisen die Verarbeitung und Fehlerbehandlung, aber keinen Live-Zugriff auf die externen APIs. Die Live-Abnahme auf dem Windows-Laptop steht noch aus.

## 2. Geänderte Komponenten

### Neue Adapter und Hilfsfunktionen

- `src/adapters/provider-http.mjs` – gemeinsamer HTTP-/JSON-Client mit Timeout und Fehlerklassifikation.
- `src/adapters/source-rate-limiter.mjs` – persistenter, pro Quelle geteilter Rolling-Window-Zähler mit Dateisperre.
- `src/adapters/chain-mapping.mjs` – explizite Zuordnung bekannter DexScreener-/GeckoTerminal-Netzwerkkennungen zu A02-Chain-IDs.
- `src/adapters/dexscreener-provider.mjs` – öffentlicher Marktdatenprovider.
- `src/adapters/geckoterminal-provider.mjs` – öffentlicher Multi-Chain-Poolprovider.
- `src/adapters/helius-solana-adapter.mjs` – Solana-spezifischer RPC-/DAS-Adapter.

### Geänderte Laufzeit- und Vertragsdateien

- `src/runtime/collector-process.mjs` – registriert DexScreener, GeckoTerminal und den Helius-Solana-Adapter.
- `src/runtime/index.mjs` – verarbeitet Provider-Berichte, Datenfeldlücken, Chain-Evidenz, Quotas und technische Identitätsbestätigung.
- `config/defaults.json` – Helius-Umgebungsvariablenname, Seitenlimits und Analysebudget.
- `schemas/a02.schema.json` – optionale Felder `unique_buyers_5m`, `unique_sellers_5m` und `data_quality`.
- `dashboard/index.html` – Providerstatus, Datenfeldlücken, Quota-Rest und Käufer-/Verkäuferkennzahlen.
- `package.json` – Befehl `npm run probe:providers`.
- `scripts/probe-providers.mjs` – Live-Probe ohne GitHub-Datenbranch-Schreibzugriff.
- `docs/A02-PROVIDERS.md`, `docs/A02-RUNTIME.md`, `docs/A02-INTERFACE-CONTRACT.md`, `README.md` – Dokumentation aktualisiert.

### Neue Tests

- `tests/provider-http.test.mjs`
- `tests/dexscreener-provider.test.mjs`
- `tests/geckoterminal-provider.test.mjs`
- `tests/helius-solana-adapter.test.mjs`

Bestehende Runtime-Tests wurden um Provider-Datenqualität, Chain-Evidenz, technische Identitätsbestätigung und Quota-Ausgabe erweitert.

## 3. DexScreener

Implementierte Endpunkte:

- `GET /token-profiles/latest/v1`
- `GET /tokens/v1/{chainId}/{tokenAddresses}`

Der zweite Endpunkt unterstützt laut API-Vertrag bis zu 30 Token-Adressen pro Anfrage. A02 fragt deshalb in Batches von maximal 30 Adressen ab.

Übernommene Datenfelder, soweit die Antwort sie liefert:

- USD-Kurs
- Liquidität in USD
- Volumen 5m und 1h
- Kauftransaktionen 5m
- Verkaufstransaktionen 5m
- Market Cap, sofern vorhanden

**Datenlücke:** Die verwendeten DexScreener-Antworten enthalten keine eindeutigen Käufer-/Verkäuferzahlen. Diese Werte werden nicht geschätzt. `unique_buyers_5m`, `unique_sellers_5m` und `unique_addresses_5m` werden als `DATENFELD_FEHLT` ausgewiesen.

**Abdeckungsgrenze:** Der Adapter verwendet den Latest-Token-Profiles-Feed. Das ist keine Garantie für eine vollständige Liste aller neu erstellten Tokens weltweit. Unbekannte oder nicht zugeordnete Chains werden übersprungen und im Providerbericht ausgewiesen.

Konservative A02-Grenzen:

- Profile: 55 Anfragen/Minute
- Token-Lookups: 250 Anfragen/Minute

Die offiziellen DexScreener-Dokumente nennen 60/min für Token-Profile und 300/min für Token-/Pair-Lookups. A02 bleibt darunter.

Quelle: [DexScreener API Reference](https://docs.dexscreener.com/api/reference)

## 4. GeckoTerminal

Implementierter Endpunkt:

- `GET /api/v2/networks/new_pools?page=1&include=base_token,quote_token,network,dex`

Übernommene Datenfelder, soweit die Antwort sie liefert:

- Base-Token-USD-Kurs
- Reserve/Liquidität in USD
- Volumen 5m und 1h
- Kauf- und Verkaufstransaktionen 5m
- getrennte Käufer- und Verkäuferzahlen 5m
- Market Cap, sofern vorhanden

GeckoTerminal liefert getrennte Aggregate für Käufer und Verkäufer. Daraus kann die gemeinsame Vereinigungsmenge eindeutiger Adressen nicht berechnet werden: Eine Adresse kann sowohl kaufen als auch verkaufen. Deshalb bleibt `unique_addresses_5m` `DATENFELD_FEHLT`.

**Abdeckungsgrenze:** A02 liest derzeit nur Seite 1 des globalen New-Pools-Endpunkts. Das ist keine vollständige globale Poolabdeckung.

Konservative A02-Grenze: 8 Anfragen/Minute. Die öffentliche GeckoTerminal-Dokumentation nennt ungefähr 10 Anfragen/Minute und weist auf etwa einminütiges Caching hin.

Quelle: [GeckoTerminal API V2 Docs](https://api.geckoterminal.com/docs/index.html)

## 5. Helius – ausschließlich Solana

Chain-ID: `solana:mainnet-beta`  
Umgebungsvariable: `R32_HELIUS_API_KEY`

Der Adapter liest den vorhandenen Variablennamen. Der Schlüssel wird weder in Dateien geschrieben noch in Logs ausgegeben.

Read-only-Methoden:

- `getSlot` – RPC-Erreichbarkeit und Slot.
- `getTokenSupply` – Supply und Decimals.
- `getAsset` – DAS-Metadaten.
- `getTokenAccounts` – Token-Accounts und Owner-Adressen.

Die Helius-Dokumentation beschreibt `getTokenAccounts` mit maximal 1.000 Accounts pro Anfrage und paginierter Abfrage. A02 verwendet standardmäßig maximal drei Seiten. Damit werden höchstens 3.000 Token-Accounts pro Analyse abgerufen.

**Wichtig:** Erreicht die Abfrage die Seitenbegrenzung, lautet der Status `PARTIAL`; die Holder-Fähigkeit wird `STALE`. Es wird keine vollständige Holder-Verteilung behauptet. Die beobachteten Owner-Anteile werden ausdrücklich als Werte der tatsächlich zurückgegebenen Seiten bezeichnet, nicht als globale Top-Holder-Rangliste.

Zusätzliche interne Verbrauchsbegrenzung:

- maximal 12 Token-/Holder-Analysen pro Stunde über den gemeinsamen Dateizähler
- maximal 60 Helius-RPC/DAS-Anfragen pro Minute über den gemeinsamen Dateizähler

Das Stundenlimit ist eine konservative A02-Betriebsgrenze, keine Behauptung über das Kontingent des Helius-Tarifs. Es kann in `config/defaults.json` angepasst werden, wenn der Betreiber seinen Tarif und sein Kontingent geprüft hat.

Helius ist **kein Multi-Chain-Provider**. Für EVM-Chains ist ein eigener Chain-Adapter erforderlich.

Quellen:
- [Helius: Token Holders mit getTokenAccounts](https://www.helius.dev/blog/how-to-get-token-holders-on-solana)
- [Helius: getAsset / DAS](https://www.helius.dev/blog/how-to-fetch-newly-minted-tokens-with-helius)

## 6. Zeit- und Datenqualitätsregeln

Die aktuellen Provider-Endpunkte liefern keinen exakten Quellzeitstempel für jeden einzelnen Snapshot. A02 kennzeichnet daher:

- `observed_at`: Zeitpunkt, an dem A02 die Anfrage gestartet hat.
- `received_at`: Zeitpunkt, an dem A02 die Antwort erhalten hat.
- `data_quality.observation_time_basis`: `REQUEST_STARTED_AT`.

Die Provider-Antwort wird nicht als historische OHLCV-Zeitreihe ausgegeben. A02 baut die eigene Zeitreihe durch wiederholte Polling-Messungen auf. Drei Messpunkte sind das Minimum, fünf das Ziel.

Semantik:

- `buys_5m` / `sells_5m`: Anzahl Transaktionen, nicht Anzahl Käufer.
- `unique_buyers_5m` / `unique_sellers_5m`: getrennte eindeutige Traderzahlen, wenn der Provider sie explizit liefert.
- `unique_addresses_5m`: wird nicht durch Addition von Käufern und Verkäufern erfunden.
- Fehlende Felder: `DATENFELD_FEHLT`.

Wenn Helius `getTokenSupply` erfolgreich bestätigt, kann die Identität auf `TECHNICALLY_VERIFIED` gesetzt werden. Das bedeutet nicht, dass die externe Mehrquellenbestätigung oder die vollständige Risikoprüfung abgeschlossen ist.

## 7. Collector- und Dashboard-Verhalten

- Der Collector registriert DexScreener und GeckoTerminal.
- Ein fehlender Provider-Registry-Eintrag ergibt `UNAVAILABLE`, nicht einen vorgetäuschten erfolgreichen Lauf.
- Providerfehler werden als `UNAVAILABLE`, `RATE_LIMITED`, `TIMEOUT` oder `INVALID_RESPONSE` ausgewiesen.
- `NOT_CONFIGURED` bleibt für tatsächlich nicht konfigurierte Chain-Fähigkeiten zulässig, beispielsweise Helius ohne API-Key. Es ist nicht der Gesamtstatus des Collectors, solange öffentliche Marktprovider registriert sind.
- Providerberichte enthalten Discovery-Scope, Datenfelder, Fehler und Quota-Rest.
- Der Collector-Status enthält `source_quotas`; das Dashboard zeigt Providerstatus, fehlende Felder und Quota-Rest.
- Chain-Prüfungen sind auf einen Kandidaten je Collector-Lauf und eine Aktualisierung nach 900 Sekunden begrenzt. Das Helius-Stundenbudget gilt zusätzlich.

## 8. Live-Probe auf Windows

Die Live-Probe ist implementiert, wurde aber noch nicht auf dem Betreiber-Laptop ausgeführt.

Im Ordner `a02`:

```powershell
npm test
npm run probe:providers
```

Erwartetes Offline-CI-Ergebnis für den aktuellen Commit: 53/53 PASS.

Für eine zusätzliche Helius-Token-/Holder-Probe kann lokal eine Mint-Adresse gesetzt werden:

```powershell
$env:A02_HELIUS_PROBE_MINT = "<Solana-Mint-Adresse>"
npm run probe:providers
```

Der vorhandene `R32_HELIUS_API_KEY` muss im Prozess verfügbar sein. Der Schlüssel darf nicht in ChatGPT, Logs oder GitHub-Dateien eingefügt werden.

Die Probe führt nur Lesezugriffe aus und schreibt nicht in `r32-data`.

## 9. Verbleibende Blocker

| Punkt | Status | Konsequenz |
|---|---|---|
| Live-Probe DexScreener auf Windows | NOT_TESTED | tatsächlicher API-Zugriff noch bestätigen |
| Live-Probe GeckoTerminal auf Windows | NOT_TESTED | tatsächlicher API-Zugriff noch bestätigen |
| Live-Probe Helius mit Betreiber-Key | NOT_TESTED | getSlot und Token-/Holder-Funktionen live bestätigen |
| Dot-Kompatibilität F3 | BLOCKED | Feld-für-Feld-Abgleich und Readback noch durchführen |
| PAPER_ONLY-Produktivtest F4 | NOT_TESTED | erst nach F3 |
| Gemeinsame eindeutige Käufer-/Verkäuferadressen | DATENFELD_FEHLT | zusätzlicher Transaktions-/Trade-Datenprovider nötig |
| Vollständige globale Discovery-Abdeckung | NOT_TESTED | Dex-Profile und Gecko-Seite 1 sind nicht vollständig |
| EVM-Holder-/Identitätsadapter | BLOCKED | Noch kein EVM-Chain-Adapter implementiert; Helius deckt nur Solana ab |
| Vollständige Holder-Zählung bei großen Tokens | PARTIAL bei Seitenlimit | mehr als 3.000 Accounts werden nicht vollständig ausgewertet |

## 10. Unveränderte Grenzen und Branches

- `PAPER_ONLY` bleibt aktiv.
- Keine Wallets, keine Signaturen, keine Blockchain-Transaktionen.
- Keine BUY-/SELL-Ausführung.
- Keine Änderung der fünf Dot-Prompts.
- Kein Schreibzugriff auf `r32-data` durch diese Etappe.
- `r32-data` HEAD blieb bei `aa201b3a1ab0a05291c0bc044693e2932c37a64a`.
- Der Code wurde ausschließlich in `a02-clean` weiterentwickelt.
- Kein Token wurde in Code, Konfiguration oder Dokumentation gespeichert.

**Übergabehinweis:** Die Implementierung und Offline-Abnahme von F1/F2 sind erfolgt. Die Live-Probe auf Windows, der Dot-Kompatibilitätsnachweis F3 und der PAPER_ONLY-Produktivtest F4 sind ausdrücklich noch offen.


## P0-Nachtrag: CLI-Hotfix

Der Windows-ReferenceError wurde behoben. Historischer Regressionstest rot, danach 56/56 CI-PASS. Vollständige Belege und echte Offline-Ausgaben: [A02-P0-PROBE-HOTFIX.md](A02-P0-PROBE-HOTFIX.md). Live-Abnahme weiterhin NOT_TESTED.

## P0/P1 follow-up – live provider probe

Operator Windows test: 56/56 PASS; DexScreener and GeckoTerminal returned live snapshots, Helius getSlot/getTokenSupply/getAsset/getTokenAccounts responded. Old USDC scan incorrectly marked one full 1,000-row page COMPLETE; this is a failed holder-coverage acceptance, not a successful risk assessment. Correction and source-backed mapping are documented in [A02-P0-P1-HOLDER-COVERAGE.md](A02-P0-P1-HOLDER-COVERAGE.md). Corrected live probe pending.
