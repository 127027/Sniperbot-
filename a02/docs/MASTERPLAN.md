# Sniperbot A02 – einziger aktiver Masterplan
Stand: 2026-12-01, Bestandsaufnahme nach Transportreparatur.
Code-HEAD der Untersuchung: dcac48526127ac708c8a2c6018a0e8b6b030c13e
Daten-HEAD der Untersuchung: 4a00f88d01141fe37ebdfdb7b75c94d1a8c0be8f

## Ziel und Grenzen
Ein Windows-Laptop, ein START.bat, ein aktiver Codebranch (a02-clean), eine Datenschnittstelle (r32-data), fünf ChatGPT-Fachrollen. Frühzeitig Memecoin-Chancen erkennen, im Papierportfolio kaufen und wieder verkaufen; Ergebnisse nach Kosten messen. Kein garantierter Gewinn, keine erzwungene Kaufquote. PAPER_ONLY; keine Wallets, keine echten Orders, keine kostenpflichtige KI-API ohne gesonderte Freigabe. Claude ist ausschließlich externer Berater in einem anderen Chat, keine Laufzeitkomponente.

Dieses Dokument ist der aktive Arbeitsplan. Frühere R32/R50/A02-Planungsdokumente sind historische Referenzen; Sicherheitsregeln bleiben gültig. Widersprüche sind explizit aufzulösen, nicht stillschweigend zu übernehmen.

## Tatsächlicher Bestand
- 64 Dateien im Codebranch, insgesamt 302040 Bytes (11 Dokumente, 71385 Bytes). Der Clean Core ist klein; ein vollständiger Neubau wäre derzeit nicht begründet.
- GitHub CI für untersuchten Code-HEAD erfolgreich: https://github.com/127027/Sniperbot-/actions/runs/46702631234. Offline, keine Live-Abnahme.
- Betreiber meldete zuvor 84/84 Tests auf Windows und einen erfolgreichen Start der drei Prozesse, jedoch zunächst GITHUB_CONTENT_RESPONSE_INVALID. Der anschließende Blob-Fallback wurde in CI getestet.
- Remote-Katalog: 1940297 Bytes, 260 Kandidaten, generated_at 2026-12-01T17:30:44.334Z. Blob aec4dda1627f38293543bf62ec33e07773bf6214. Sieben Chain-IDs; 168 Solana, 50 eip155:143, 22 eip155:99901, je 9 eip155:56 und eip155:8453, je 1 eip155:5042 und ton:mainnet. Holder-Capability SUPPORTED bei 4/260; keine Kauf-Freigabe daraus ableitbar.
- Holdings: 0 Positionen, generated_at 2026-12-01T17:30:41.635Z, Blob 2fab9c6363c111c209e1f32d10be2e41bcf2fc35. Neue Remote-Daten belegen aktualisierte Dateien, nicht die lückenlose Laufzeit eines bestimmten Laptops.
- Kanonische Dot-Feeds signals/dot-1.json bis dot-4.json und reports/dot-5-scorecard.json fehlen im untersuchten Daten-HEAD. Historische r32/*-Pfade sind kein Ersatz.
- Alle fünf zugeordneten R32-A02-Aufgaben sind deaktiviert. Aufgabe ist nicht gleich tatsächlich laufender persönlicher Dot.
- Letzte verzeichnete Aufgabenläufe (UTC): Dot 1 30.11. 16:34; Dot 2 01.12. 14:14; Dot 3 14:33; Dot 4 14:59; Dot 5 15:10. Dies sind Laufzeitmetadaten, keine Erfolgsnachweise. Dot 1 hat trotz disabled einen next_run_time-Wert; nicht als aktive Ausführung interpretieren.
- Die fünf Aufgabenprompts umfassen 192415 Zeichen (Dot 1 35650, Dot 2 53530, Dot 3 34269, Dot 4 33793, Dot 5 35173). Sie enthalten alte Slots, Startblocker, mehrfach formulierte Regeln. Dot 1 verwendet im alten Nachtrag weiterhin Offset statt UTC-Z. Dot 2 liest Dot 1 optional aus derselben Runde. Dot 3 benötigt 1+2, Dot 4 benötigt 1–3, Dot 5 benötigt 1–4. Die bisherige Slotsteuerung ist nicht der gewünschte ereignisgesteuerte Ablauf.
- Runtime liest Feeds, aber action mapping NOT_CONFIGURED und decisions_created=0. Offline Paper-Replay existiert, ist nicht an die Runtime angebunden. GitHub-Transport erlaubt lokale Writes nur für Katalog/Holdings. Kein nachgewiesener externer Aufruf der fünf Dots. Keine nachgewiesenen autonomen Notausstiege.

## Aufräumen: Entscheidung
Bestehenden Clean Core behalten. Keine Löschung des Datenbranches, lokaler .a02-data, Secrets, Testfälle, Git-Historie oder alten Prompts. Keine zweite lokale Installation. Alte Branches/Tasks nicht für den aktuellen Betrieb verwenden. Historische Dokumentation nicht zur Laufzeit laden. Künftige aktive Dokumentation auf README, diesen Masterplan und einen verbindlichen Schnittstellenvertrag begrenzen; alte Dokumente erst nach Referenzprüfung archivieren. Keine zusätzlichen UI-Funktionen, Datenbanken, APIs oder Abstraktionen vor dem ersten echten Paper-Fill.
Die bestehenden Adapter, Identität, Holder-Fail-Closed, Transport, lokale Historie, Replay und Tests sind wertvoll. Unnötige Wiederholungen in Prompts auf einen gemeinsamen Vertrag und fünf kurze Rollenanweisungen reduzieren, jedoch keine fachlichen Sicherheitsregeln streichen. Vor Änderung die vollständigen Originale sichern. Alte Tasks bleiben pausiert bis zur Einzelabnahme.

## Zielablauf
Collector kontinuierlich; Laptop erzeugt UTC-Z cycle_id und eindeutige run_id. Dot 1 (Markt) startet auf frischen Collector-Daten; Dot 2 (Discovery) folgt und kann zusätzliche Kandidaten melden; Dot 3 (Ereignisse), Dot 4 (Risiko/virtuelle Signale), Dot 5 (Kontrolle) folgen nach validiertem Readback. Dot 1 vor Dot 2 gemäß letzter ausdrücklicher Betreiberbeschreibung; neue Dot-2/3-Kandidaten benötigen aktuelle Marktevidenz vor einer Freigabe, sonst im nächsten Zyklus erneut prüfen. Kein alter Feed, kein Erfolg durch leeren/fehlenden Pflichtnachweis. Ein nachweislich leerer gültiger Feed ist zulässig. Keine künstliche Wartezeit zwischen abgeschlossenen Dots, Ziel: mindestens stündliche Bewertung unter realen Plattformlimits. Offene Positionen separat und häufiger lokal überwachen; Exit niemals auf Dot 5 warten lassen. Nur BUY/SELL als Aktionen, keine erzwungene Transaktion.

## Priorisierte Abnahme (immer nur ein Baustein gleichzeitig)

| Nr | Arbeit | Ist/Problem | Abnahme |
|---|---|---|---|
| 1 | Bestandsaufnahme und Umfang einfrieren | Remote-Katalog/Portfolio aktualisiert; Dots fehlen; Code klein | Masterplan mit HEADs, keine Datenlöschung |
| 2 | Einen echten Start-/Rückkanal beweisen | Alle Tasks aus; Laptop kann keine Dots nachweislich starten | Ein isolierter Dot-1-Auftrag mit zufälliger Kennung, echter Verarbeitung und unabhängiger GitHub-Rücklese; keine produktiven Signale |
| 3 | Schnittstellen und Prompts vereinfachen | Mehrfachregeln, Uhrzeitkonflikt, Rollenpayload offen | Originale sichern; UTC-Z, identische IDs, JSON-Vertrag, begrenzte Quellen-/Kandidatenpakete, Negativtests; nur notwendige Pflichtfelder |
| 4 | Jeden Dot einzeln abnehmen | Keine fünf aktuellen Feeds | Dot 1 Markt, Dot 2 Discovery, Dot 3 Ereignisse, Dot 4 Risiko, Dot 5 Kontrolle; echte Inputs/Outputs/Quellen/Readback für jeden; unvollständige Holder-Evidenz niemals positives Urteil |
| 5 | Einen kompletten Zyklus ausführen | Keine Zustandsmaschine | Start -> valide Antwort -> Commit -> Readback -> nächster Dot, gleicher cycle_id, Wiederanlauf, Timeout, kein Duplikat; Fehler blockieren neue Käufe |
| 6 | Paper Engine anschließen | Offline-Replay vorhanden, Runtime ohne Mapping | Reale Marktquote, geprüfter aktueller Kandidat, Budgetgrenze, simulierte Kauf-/Verkaufsbuchung mit Gebühren, Slippage und Liquiditätsgrenzen; keine echten Orders |
| 7 | Historische Chancen und Verluste messen | Keine belastbare Gewinner-/Verlierer-Stichprobe für diese Abnahme | 24h, 1, 3 und 10 Monate soweit historische Daten verfügbar; Chain+Contract+Pool, Point-in-time, Einstiegs-/Exit-Kosten, verpasste Gewinner, False Positives, Rugs, Abdeckung und Datenlücken; getrennte Trainings-/Testfenster |
| 8 | Gesamtkreislauf im Dauerbetrieb | Nicht nachgewiesen | Mehrere aufeinanderfolgende vollständige Zyklen, mindestens 24h PAPER_ONLY, stündliche Auswertung, tatsächliche Paper-Fills wo qualifiziert, unabhängig getestete Notausstiege und Neustart |
| 9 | Weitere Optimierung erst nach Abnahme | Kein Nachweis eines belastbaren Vorteils | Netto-PnL, Drawdown, Trefferquote, Vorlaufzeit, Datenabdeckung, Latenz, Fehlalarme und Kosten; keine Echtgeldfreigabe in diesem Plan |

## Startkanal: zuerst Machbarkeit, dann Code
Die offizielle OpenAI-Dokumentation beschreibt eventbasierte Work-Aufgaben für unterstützte GitHub-Pull-Request-Aktivität, nicht beliebige Pushes: https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt
Sie beschreibt außerdem MCP Events für Work und Dots mit einer verbundenen Plugin-/Server-Schnittstelle und signierten Webhooks: https://developers.openai.com/plugins/build/mcp-events
Die Workspace Agents API ist eine weitere separate Funktion für veröffentlichte Workspace Agents, kein allgemeiner Aufruf der vorhandenen persönlichen Dots: https://developers.openai.com/workspace-agents/trigger-runs
Keiner dieser Wege ist auf dem Betreiberkonto für diesen Bot bisher nachgewiesen. Zuerst den einfachsten verfügbaren unterstützten Kanal mit einem einzelnen isolierten Auftrag testen. Kein künstliches 5-Dot-Programm bauen, bevor dieser Test Erfolg hat. Keine ungeschützten Laptop-Ports, keine Zugangsdaten in GitHub, keine bezahlte API voraussetzen. Falls nur zeitbasierte Aufgaben verfügbar sind, ehrlich als eingeschränkten Fallback ausweisen (keine garantierte sofortige Verkettung).

## Abschluss dieser Bestandsaufnahme
Nur dieser Masterplan wurde hinzugefügt. Keine Runtime-Änderung, keine Task-Aktivierung, kein Datenbranch-Schreibzugriff, kein neuer Windows-Test. Historische Marktstudie und echte Dot-Ausführung bleiben offen. Nächster Baustein ist ausschließlich der isolierte Start-/Rückkanaltest.

## Abnahmeversuch 2 – isolierter Dot-1-Rückkanal, 01.12.2026
- Diagnose-ID 9c34db2a-d801-4946-a6f9-c20a31e37088. Request auf r32-data: diagnostics/dot-1/9c34db2a-d801-4946-a6f9-c20a31e37088/request.json. Commit 3b516c06ce21b6a9ce3649b5278143b247c84a8e, Blob ea781468484bc7958ef70725e79844ebf6c5d74e, Rücklese identisch. Fünf echte archivierte Marktbeobachtungen eines Solana-Kandidaten aus dem oben dokumentierten Katalog. Keine aktuelle Handelsempfehlung.
- Bestehenden Dot-1-Task 6b0c95e9bb508191ab2940f19d52c562 einmalig aktiviert, ursprünglichen Prompt erhalten und eng begrenzten Diagnoseauftrag angehängt. Ehemaliger Zeitplan: stündlich :15 Europe/Berlin, deaktiviert. Neue einmalige Ausführung: 2026-12-01T18:23:49Z; Konfiguration zurückgelesen. Kein regelmäßiger Produktionslauf, Dot 2–5 unverändert.
- Erwarteter Rückkanal: diagnostics/dot-1/9c34db2a-d801-4946-a6f9-c20a31e37088/result.json. Prüfen: eindeutige Test-ID, identischer Request-Blob, Asset-ID, fünf Punkte, Preis 0.00003677 -> 0.0000042 USD, Veränderung -88.57764481914604 %, Datenlücken und keine Handelsaktion. Zusätzlich neuer unabhängiger Task-Laufnachweis und tatsächlicher GitHub-Commit/Blob/Readback. Kein selbst erzeugter Ersatz-Result.
- Event-Quellen-Abfrage erneut HTTP 404 (Action not found). Offizielle Dokumentation beschreibt Work/GitHub und MCP-Events, aber keine erfolgreiche Registrierung für diesen Task. Dieser einmalige Zeittrigger testet nur Task-Ausführung und Rückkanal, NICHT Laptop-Event-Trigger. Gesamtgate bleibt offen. Kein Runtime-Patch, keine neue ZIP, keine Änderung an produktiven Feeds.

## Abnahmeergebnis 2a – Dot-1-Rückkanal unabhängig bestätigt (01.12.2026)
- Einmaliger Task-Lauf ff4421b2-34d0-8332-b948-97221071ccda, scheduled_for 18:23:49Z, started_at 18:28:29.378518Z, completed_at 18:29:35.963987Z, recorded_status completed. Startverzögerung 280.379 Sekunden; tatsächliche Laufdauer 6.585 Sekunden. Task danach deaktiviert, next_run_time null. Keine laufende Produktionsautomatisierung.
- Ergebnisdatei diagnostics/dot-1/9c34db2a-d801-4946-a6f9-c20a31e37088/result.json auf r32-data unabhängig gelesen. Commit 3dc46637226f3cd867053eaf330f1320c0fa5d7a, Blob da291b27857ee48d7c2b8247c559c025f8cd51f5. Commit-Dateiliste enthält nur diese Ergebnisdatei.
- Request-Blob ea781468484bc7958ef70725e79844ebf6c5d74e, Test-ID, Asset-ID und sämtliche neun verglichenen Felder aller fünf Messpunkte identisch. PAPER_ONLY, no_trade=true. Vier Prozentberechnungen unabhängig aus Request verifiziert: Preis -88.57764481914604 %, Liquidität -72.81200695259496 %, Volumen 5m -99.80857298523067 %, Volumen 1h -99.25429413698954 %. Die Ergebnisdatei benennt historische Lücken und fehlende eindeutige Käuferadressen; keine aktuelle Handelsentscheidung.
- Isolierter zeitgesteuerter Task-Start, Datenverarbeitung und GitHub-Rückkanal PASS. Laptop-ausgelöster Event-Start und Rücklese durch die lokale Runtime weiterhin NOT_VERIFIED. Fachliche Live-Recherche, kanonischer Produktionsfeed, Dot-2–5-Abnahmen und Paper-Fills weiterhin offen. Zeitgesteuerter Test ist kein Nachweis der sofortigen Ereignisverkettung. Kein weiterer Task aktiviert, keine Runtime geändert. Nächster Baustein: unterstützten externen Startkanal und lokalen Empfang beweisen, ohne Produktionssignale.
