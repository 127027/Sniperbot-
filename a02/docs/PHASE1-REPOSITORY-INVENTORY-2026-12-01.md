# Phase 1 – Bestandsaufnahme und Übernahmematrix
Stand: 2026-12-01
Repository: `127027/Sniperbot-`
Branch: `a02-clean`
Untersuchter HEAD: `5dab87756d37917b3405b87b3aaa2f75707c1e2d`
Betriebsgrenze: PAPER_ONLY

## 1. Ergebnis in Kürze

Der Branch enthält einen funktionsfähigen A02-Grundkern für Marktdatensammlung, GitHub-Datentransport, lokale Laufzeitprozesse, Dashboard, Feed-Envelope-Prüfung und Paper-Portfolio-Überwachung. Er enthält **keinen Anthropic-API-Client, keinen Python-Orchestrator, keine Dot-Ausführungsimplementierung und keine ereignisgesteuerte Dot-Zustandsmaschine**.

Der bestehende Collector und die Paper Engine sind zwei getrennte, zeitgesteuerte Node.js-Prozesse. Der Collector sammelt über DexScreener und GeckoTerminal, nutzt Helius ausschließlich für Solana-Chain-Evidenz und publiziert den Kandidatenkatalog. Die Engine liest Katalog, Holdings und Dot-Feeds, überwacht deren Status und aktualisiert Holdings. Der Code dokumentiert ausdrücklich, dass keine BUY-/SELL-Entscheidungen erzeugt werden, solange das Signal-Mapping nicht implementiert und freigegeben ist.

Daher ist die neue Zielarchitektur **nicht durch bloßes Aktivieren der fünf Dots erreichbar**. Es ist eine neue Orchestrator- und Dot-Ausführungsschicht erforderlich. Eine Claude-/Anthropic-API-Anbindung gehört ausdrücklich nicht zur Zielarchitektur. Bestehende Provider-, Speicher-, Vertrags-, GitHub- und Paper-Engine-Komponenten können teilweise übernommen werden.

## 2. Reproduzierbare Repository-Evidenz

- GitHub-Repository: `127027/Sniperbot-`
- Branch: `a02-clean`
- HEAD: `5dab87756d37917b3405b87b3aaa2f75707c1e2d`
- Branch-Tree: 63 Dateien (Blob-Einträge) zum untersuchten HEAD.
- `a02/package.json`: Node.js >=22, `npm test`, Collector, Engine, Dashboard und Provider-Probe.
- `a02/package-lock.json`: keine installierten Runtime-Abhängigkeiten; nur das Root-Paket.
- Im untersuchten Branch-Tree sind keine Python-Dateien, kein Anthropic-SDK/Client, keine Anthropic-Konfiguration und keine Dot-Rollenprompt-Dateien enthalten.

Wichtige gelesene Dateien und Blob-SHAs:

| Datei | Blob SHA | Befund |
|---|---|---|
| `a02/README.md` | `5364413217eacd3cf1a0b417311b05a31751858b` | Clean-Core-Umfang und explizite Grenzen |
| `a02/package.json` | `632ce88e3dc153f5f6f67da4bc0464a8e11d0ca0` | Node-Skripte, keine API-Dependencies |
| `a02/config/defaults.json` | `b7e1d3fdc0661d27ba6489ee9c243f17ea7e9baf` | PAPER_ONLY, kanonische Datenpfade, Polling-Intervalle |
| `a02/docs/A02-INTERFACE-CONTRACT.md` | `ab0b280a06dc8727372bbc5b2a235ba60ded118a` | Envelope, Pfade, Rechte, Zeit-/Datenregeln |
| `a02/docs/A02-RUNTIME.md` | `17be7605e29bab1ef76a241415fce69d5618508b` | Collector/Engine-Trennung und bekannte Grenzen |
| `a02/docs/A02-PROVIDERS.md` | `08e3bcfcef0c4265d1ebd83dae49084ec8966d95` | Provider-Felder und Abdeckung |
| `a02/docs/GITHUB-DATA-TRANSPORT.md` | `d5ea8f0be76a49485b70603b0b6ed4c780e18e05` | GitHub-Transportbeschreibung |
| `a02/src/runtime/index.mjs` | `a560638b91760b4bbb5f25fd2332aeaa3526dfe5` | MarketCollector und PaperEngine |
| `a02/src/runtime/collector-process.mjs` | `8aa4872682c23aae6c933a2c00009024880c122e` | Provider-Registrierung und 60s-Polling |
| `a02/src/runtime/engine-process.mjs` | `57d4d5edd1d05f57f158a8acef90cbc5735bb7b7` | Paper-Engine-Prozess und 60s-Polling |
| `a02/src/adapters/github-data-transport.mjs` | `97670bf1e1f674f2e3408d422caaad55a57e9556` | GitHub-Allowlist, Branchbindung, Readback |
| `a02/src/contracts/index.mjs` | `250e2f138ce4a6ea18ab0f5181fc7c44388650bf` | manuelle Feed-/Candidate-Validierung |
| `a02/src/adapters/helius-solana-adapter.mjs` | `684ef1013fb2c7f6cf7b662fed6b4152f1192b1a` | Solana-only Holder-/Token-Evidenz |
| `a02/tests/runtime.test.mjs` | `ce13d9355bd5b2e35d266cbed14c8a46efb105ab` | Runtime-Fixturetests |
| `a02/tests/schema-contract.test.mjs` | `90e849e169af3fb35cc02528dcbda63a49d616d6` | Schema-Bundle und Envelope-Tests |

## 3. Übernahmematrix

| Komponente | Nachgewiesener Ist-Zustand | Entscheidung für neue Architektur |
|---|---|---|
| DexScreener-Adapter | Implementiert; latest token profiles plus token-pair lookups; eindeutige Käufer-/Verkäuferdaten fehlen | ÜBERNEHMEN, Abdeckung und Datenlücken explizit weiterführen |
| GeckoTerminal-Adapter | Implementiert; globale new-pools Seite 1 plus getrackte Token-Pool-Lookups | ÜBERNEHMEN, Pagination/Discovery-Abdeckung später verbessern |
| Helius-Adapter | Implementiert, Solana-only; Holder-Abdeckung wird konservativ PARTIAL, wenn kein explizites leeres Ende und Supply-Abgleich vorliegen | ÜBERNEHMEN, Fail-closed-Regel erhalten; nicht als Multi-Chain-Lösung ausgeben |
| Chain-Mapping/Registry | Implementiert, Mapping begrenzt | ÜBERNEHMEN und schrittweise um belegte Chains erweitern |
| Provider-HTTP/Rate-Limiter | Implementiert mit Timeout/Fehler- und Quota-Behandlung | ÜBERNEHMEN |
| Discovery-Journal | Implementiert lokal, first_discovered_at unveränderlich | ÜBERNEHMEN; mit Zyklus-/Event-IDs abstimmen |
| Market-History-Store | Implementiert lokal, JSONL und Zeitreihen | ÜBERNEHMEN |
| Sharded Index/WAL | Implementiert | ÜBERNEHMEN; Zielhardware-Lasttests fehlen laut Doku |
| GitHubDataTransport | Implementiert für Repository `127027/Sniperbot-`, Branch `r32-data`; Allowlist mit sieben kanonischen Datenpfaden; lokale Writes nur Katalog und Holdings; Readback und SHA-256 | ÜBERNEHMEN und erweitern: Dot-Feeds werden künftig ausschließlich vom Laptop-Orchestrator veröffentlicht; idempotente RUN_ID-Operationen und Zyklusstatus ergänzen |
| Feed-Envelope-Validator | Manuelle Validierung in `src/contracts/index.mjs`; akzeptiert dot-1 bis dot-4; prüft Envelope-Zeitfenster und Pflichtfelder | ÜBERNEHMEN, aber um echte JSON-Schema-Ausführung und strikte Rollenvalidierung erweitern |
| Gemeinsames JSON-Schema | Draft 2020-12-Bundle in `a02/schemas/a02.schema.json`; zehn gemeinsame Definitionen laut Tests | ÜBERNEHMEN als Basisschema; fünf Rollenschemas per Referenz ergänzen |
| Collector-Prozess | Node-Prozess, Provider werden registriert; Polling standardmäßig 60 Sekunden | ÜBERNEHMEN als Rohdaten-Sammeldienst; Schnittstelle zum Orchestrator ergänzen |
| Paper Engine | Liest Katalog/Holdings/Dot-Feeds; überwacht Frische und Dot-4-Holdings-Hash; erzeugt keine Handelsentscheidungen | ÜBERNEHMEN; Notausstiege und Paper-Entscheidungsmapping separat spezifizieren und testen |
| Dashboard | Lokaler Dashboard-Server/Ansicht, Statusanzeige | ÜBERNEHMEN und um Zyklus-/Dot-Status erweitern |
| Windows-Start | `START_RUNTIME.bat` startet Collector, Paper Engine und Dashboard in getrennten Fenstern | ANPASSEN: Supervisor/Orchestrator und Wiederanlauf hinzufügen; Dienst-/Autostart-Abnahme fehlt |
| Claude-/Anthropic-API-Client | Nicht Teil der Zielarchitektur; Claude dient ausschließlich als externer Prüfer/Berater in einem separaten Chat | NICHT IMPLEMENTIEREN |
| Dot-Orchestrator/Zustandsmaschine | Im Branch nicht vorhanden; kein Aufruf- oder Übergabeablauf | NEU BAUEN |
| Dot-A02-Prompts im Repository | Nicht enthalten | Aus freigegebenen Originalprompts übernehmen und versionieren; keine Rekonstruktion aus R32 |
| Rollen-JSON-Schemas | Im Branch nicht als fünf Rollenschemas vorhanden | NEU BAUEN, nach Prompt-Feldabgleich |
| Zyklusstatus/Recovery | Keine Dot-Zustandsmaschine oder persisted orchestrator checkpoint vorhanden | NEU BAUEN |
| Claude-API-Kostenbudget/Tokenmetering | Nicht relevant, da keine Claude-API im Bot eingesetzt wird | ENTFÄLLT |
| Benachrichtigung BLOCKED | Nicht als Orchestratorfunktion vorhanden | NEU BAUEN oder vorhandenen Connector nach Prüfung nutzen |

## 4. Ablauf- und Reihenfolgeentscheidung

### Empfehlung: DOT 2 DISCOVERY vor DOT 1 MARKT – vorbehaltlich Prompt-Abgleich

Fachliche Begründung:
- Discovery erzeugt/erweitert den Kandidatenbestand und liefert neue Token-/Pool-Identitäten.
- Die Marktanalyse kann diese Kandidaten anschließend mit Marktmetriken, Historie, Volumen und Käuferaktivität bewerten.
- Ein Discovery-Ergebnis kann daher die Abdeckung von Dot 1 verbessern.
- Der aktuelle A02-Interface-Contract beschreibt bisher einen stündlichen Dot-1-Startslot und die alten Pfade/Abhängigkeiten. Er bestätigt nicht abschließend, dass die finalen Dot-2- und Dot-1-Prompts ohne gegenseitige Eingaben auskommen.

Vor endgültiger Festlegung müssen die Original-A02-Prompts beider Rollen gegen die Input-Anforderungen abgeglichen werden. Wenn Dot 2 laut Originalprompt zwingend einen Dot-1-Feed benötigt, darf die Reihenfolge nicht stillschweigend geändert werden. In diesem Fall ist die Abhängigkeit durch einen initialen Discovery-Pass oder eine getrennte Kandidatenbasis sauber zu lösen.

Vorgeschlagene sequenzielle Pipeline, falls der Prompt-Abgleich sie bestätigt:

1. Collector erzeugt den Rohdaten-/Kandidaten-Snapshot.
2. Dot 2 entdeckt und ergänzt Kandidaten.
3. Laptop validiert, committet und liest Dot 2 unabhängig zurück.
4. Dot 1 erhält den verifizierten Kandidatenbestand plus Marktzeitreihen.
5. Laptop validiert, committet und liest Dot 1 zurück.
6. Dot 3 erhält Dot 1 und Dot 2.
7. Dot 4 erhält Dot 1–3 plus frischen, hashgebundenen Holdings-Snapshot.
8. Dot 5 prüft alle vier Dots, Commit-/Blob-/Readback-Belege und Historie.
9. Zyklusabschluss; danach beginnt ein neuer Zyklus.

## 5. Architekturblocker und Risiken

1. **Keine externe Claude-Laufzeit:** Claude ist nur Prüfer/Berater in einem separaten Chat. Der Bot soll nicht Claude/Anthropic aufrufen.
2. **Kein Orchestrator:** Es gibt keinen persistenten Zustandsautomaten, der Aufrufe, Retries, Commit, Readback und Resume steuert.
3. **Dot-Feeds sind derzeit Dot-eigene Dateien:** Der Transport erlaubt aktuell nur Collector/Engine-Schreibpfade. Für das neue Sicherheitsmodell muss der Laptop-Orchestrator die vier Dot-Feeds und die Scorecard übernehmen und die Pfad-Allowlist kontrolliert erweitern.
4. **Rollenverträge unvollständig:** Der gemeinsame Feed-Envelope existiert; exakte Rollenresultate sind laut Interface Contract nicht abschließend festgelegt.
5. **Prompts fehlen im Code-Branch:** Original-A02-Prompts müssen als freigegebene, versionierte Inputs bereitgestellt werden.
6. **Handelsmapping fehlt:** README und Runtime-Doku bestätigen, dass keine BUY-/SELL-Entscheidungen erzeugt werden. Der neue Zyklus darf nicht als handelsfähig bezeichnet werden, bevor Mapping und Tests existieren.
7. **Providerabdeckung begrenzt:** DexScreener Latest Profiles ist nicht global vollständig; GeckoTerminal liest Seite 1; eindeutige gemeinsame Käuferadressen fehlen; Helius deckt nur Solana ab.
8. **Dot-4 Holdings-Hash:** Der strikte aktuelle Hash kann durch den Holdings-Heartbeat ungültig werden. Das muss über einen unveränderlichen Snapshot pro Zyklus gelöst werden, nicht durch Abschalten der Hashprüfung.
9. **Windows-Dauerbetrieb:** Die Batch-Datei startet Prozesse in Konsolenfenstern. Autostart als Dienst, Crash-Recovery und Energiespar-/Netzwerkwiederanlauf sind nicht abgenommen.
10. **ChatGPT-/Dot-Ausführungskanal:** Die technische Schnittstelle, über die der Laptop die freigegebenen Dots zuverlässig anstößt und deren Ergebnisse erhält, muss spezifiziert werden. Keine Claude-/Anthropic-API einbauen.

## 6. Was Phase 1 nicht behauptet

- Es wurde kein Test auf dem Betreiber-Laptop ausgeführt.
- Es wurde kein Live-Provider-Test ausgeführt.
- Es wurde kein ChatGPT-/Dot-Lauf ausgeführt.
- Es wurde kein Dot gestartet.
- Es wurde kein Datenbranch beschrieben.
- Der PAPER_ONLY-Kreislauf ist noch nicht produktiv.
- Dokumentierte frühere CI-/Live-Ergebnisse sind historische Nachweise und kein neuer Test dieses HEADs.

## 7. Nächster Bauabschnitt

**Phase 2 – Orchestrator-Grundlage und Dot-Schnittstellenvertrag**, in dieser Reihenfolge:
1. Original-A02-Prompts und Rolleninputs vollständig sichern/versionieren.
2. Basisschema plus fünf Rollen-JSON-Schemas festlegen.
3. Persistente Zustandsmaschine mit CYCLE_ID/RUN_ID, Locking, Idempotenz, Retry, Budgetzähler und Recovery bauen.
4. Den vorgesehenen ChatGPT-/Dot-Ausführungskanal technisch festlegen und integrieren; keine Claude-/Anthropic-API verwenden.
5. GitHub-Transport so erweitern, dass nur der Laptop-Orchestrator Dot-Feeds veröffentlichen darf; Dots erhalten keine GitHub-Credentials.
6. Erst danach einen einzelnen PAPER_ONLY-Dot-Test durchführen.

Phase 1 ist eine Repository-Bestandsaufnahme. Sie ist keine Laufzeit- oder Produktionsabnahme.


## 8. Verbindliche Architekturkorrektur durch den Betreiber (01.12.2026)

Die ursprüngliche Formulierung zur Anthropic-API war eine Fehlannahme und wird hiermit ausdrücklich aufgehoben.

**Rollenverteilung:**
- Claude/„Cloud“ arbeitet ausschließlich in einem separaten Chat als unabhängiger Prüfer und Berater. Claude gibt Hinweise und Verbesserungsvorschläge.
- Die eigentliche Bot-Entwicklung und Umsetzung erfolgt in diesem Projekt mit ChatGPT.
- Der Bot soll zur Laufzeit ausschließlich mit ChatGPT und den fünf Dots arbeiten.
- Claude/Anthropic darf weder als Laufzeitdienst noch als API-Abhängigkeit in den Bot eingebaut werden.
- Die fünf Dots bleiben getrennte Fachrollen. Ihre freigegebenen Rollenprompts und ihre tatsächlichen Ein-/Ausgabeverträge sind maßgeblich.

**Auswirkung auf die Übernahmematrix und Phase 2:**
1. Alle Anthropic-/Claude-API-Arbeiten, Claude-Tokenmetering und Claude-Rate-Limit-Planung entfallen.
2. Phase 2 baut den persistenten Orchestrator, die Dotschnittstellen, die Feed-/Ergebnisvalidierung, GitHub-Readback, Wiederanlauf und PAPER_ONLY-Steuerung.
3. Vor der Implementierung wird technisch nachgewiesen, wie ChatGPT und die Dots vom Laptop aus aufgerufen werden und wie Ergebnisse zuverlässig zurückkommen. Es wird keine nicht vorhandene API oder Chat-Automatisierung unterstellt.
4. Claude kann außerhalb des Bot-Laufzeitpfads Architekturprüfungen und Code-Reviews liefern. Seine Empfehlungen werden erst nach Prüfung und Freigabe in den Code übernommen.

Diese Korrektur hat Vorrang vor allen widersprechenden Aussagen in den Abschnitten 1 bis 7 dieses Dokuments.
