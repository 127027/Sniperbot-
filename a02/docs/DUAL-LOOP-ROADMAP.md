# A02 – Verbindliche Zielarchitektur und Entwicklungsjournal
Freigabe durch Nutzer: 02.12.2026. Fortsetzung der A02-Architektur, kein neues paralleles System. Das Dokument ergänzt EARLY-DETECTION-ACCEPTANCE.md; frühere Entscheidungen bleiben nachvollziehbar.
## Ziel
Memecoins vor großen Bewegungen identifizieren, begründete zeitnahe Paper-Ein- und Ausstiege ermöglichen, verpasste Gewinner und Fehlalarme messen. 500 EUR Testkapital, 50 EUR pro Position, höchstens zehn gleichzeitig; keine erzwungene Zahl an Empfehlungen. PAPER_ONLY, RESEARCH_PILOT, no_trade=true bis zur gesonderten Paper-Strategie-Abnahme. Kein Echtgeld, keine Wallets, keine On-Chain-Transaktionen, keine kostenpflichtige KI- oder Daten-API ohne gesonderte Freigabe.
## Zwei Kreisläufe, gemeinsamer Datenbestand
Schneller lokaler Kreislauf: Provider- und Blockchain-Daten -> lokale, zeitgebundene Früherkennung -> frische Risiko-/Liquiditäts-/Ausführbarkeitsprüfung -> spätere separate Paper-Entscheidung -> Positionsüberwachung/Notausstieg. Ziel Sekunden bis Minuten, noch kein SLA; tatsächliche Latenz und Quoten messen. Er darf nicht auf den sequenziellen Dot-Zyklus warten. Kein automatischer Kauf bei fehlender Sicherheit oder veraltetem Preis.
Research-Kreislauf: Dot 1 Markt, Dot 2 Discovery, Dot 3 Ereignisse, Dot 4 vertiefte Risiken, Dot 5 Kontrolle. Normale stündliche Tasks bleiben unverändert, Laptop allein koordiniert über GitHub-Postfächer. Readback, Authentizität, TTL, Vorgängerkette und Safety bleiben zwingend. PARTIAL ist kein Risikopass. Deterministische lokale Vorvalidierung perspektivisch vereinfachen, niemals bestehende Sicherheitsprüfungen einfach umgehen. Bereits vorhandene Resultate nie überschreiben.
GitHub: a02-clean Code, r32-data Betriebsdaten. Lokale .a02-data mit Historie, Index/WAL, Quoten und Koordination erhalten; kein paralleler Pilot, kein Neustart ohne Notwendigkeit. Gemeinsame eindeutige Chain/Contract/Pool-ID; keine nachträgliche Vermischung von Providerreihen.
## Offene Probleme und Maßnahmen
| Problem | Lösung / Abnahme |
|---|---|
| Tasks brechen Validierung ab | P2/P3 bereits aktiv; echte neue Aufträge mit Readback prüfen. Später mechanischer Vorprüfnachweis mit strengem Vertrag statt redundantem Text. |
| Sequenzielle Wartezeit und stale Daten | Lokale Bewertung unabhängig von Dots und GitHub-Publikation; unmittelbare frische Quote vor jeder späteren Entscheidung. Sekunden/Minuten-Ziel messen statt behaupten. |
| Wenige Messpunkte | Targeted-History und pool-/providergetrennte Bewertung; danach nachweisbare Wiederholungsmessung priorisierter Kandidaten bei reservierten Rotationsslots. |
| Discovery-Verluste | Geprüfte persistente Intake-Receipts (CI bestanden bei älteren Ständen); neue Windows-Abnahme, alte Funde ggf. separat verifizieren. |
| Zu geringe Abdeckung | Dynamische Priorität, Launch-/Discovery-Quellen und Quoten messen; keine Vollständigkeit behaupten. |
| Manipulation, Rug, Verkaufbarkeit | Chain-spezifische Evidenz, tatsächlich ausführbare Kauf-/Verkaufsquotes für Einsatzgröße, Gebühren, Slippage; fehlende Werte blockieren Einstieg. Notausstieg nicht durch neuen BUY-Gate blockieren. |
| BUY/SELL fehlen | Separate offline EUR-Paper-Strategie mit versionierten Regeln, reproduzierbarer Replay; erst nach Gate-Abnahme an lokales Monitoring binden. |
| Unbekannte Trefferquote | Zehn festgelegte historische Tage, vollständige Identitäten und zeitgebundene Daten, Gewinner/Nichtgewinner, keine Zukunftsdaten, Kosten und Ausfälle. |
| Verpasste Chancen | Dot 5 plus deterministischer Audit: bekannt?, erste Beobachtung?, Zeitpunkt und Ursache von Ablehnung, war Sicherheitsblock berechtigt?, Verbesserungen nur nach Retest. |
| Unbestätigte Software | Vollständige CI und Windows-Tests, keine Releasefreigabe ohne Nachweis. Alte lokale Daten/Secrets erhalten. |
## Reihenfolge
1. Zuverlässige Dots und Transport mit tatsächlichen Receipts; gleichzeitig lokale Früherkennung ohne Handelsfreigabe.
2. Schnelle lokale Beobachtung mit frischen Quellen und persistenten Zeitreihen; Priorität plus Fairness, keine Extra-API-Kosten ohne Prüfung.
3. Risikomanagement (einschließlich fehlender Chain-Adapter, Sellability, Ausführbarkeit).
4. Offline EUR-Paper-BUY/SELL mit Budget- und Exit-Regeln.
5. Historische Blindtests und vorab festgelegte Kennzahlen.
6. Verpasste Gewinner/Fehlalarme systematisch auswerten, Korrekturen versionieren und retesten.
7. Autonome 24h-Abnahme nach den acht verbindlichen Stufen.
## Umsetzungsschritt 1 – Local Market Shadow
Pro Collector-Pass vor der GitHub-Publikation lokale Beobachtung bewerten, noch kein separater schneller Worker. Kein zusätzlicher Provideraufruf. Bis zu zehn nach Research-Score sortierte Leads, vollständige Kandidaten-/Serienzähler und Ausschlussgründe. Nur tatsächlich vorliegende lokale Marktbeobachtungen derselben Chain/Contract/Pool/Quelle. Jüngster Punkt maximal 120s alt; mindestens drei eindeutige Punkte über mindestens 60s im 600s-Fenster. Provisorische, nicht kalibrierte Beobachtungsschwellen (1000 USD Mindestliquidität, Liquiditätsrückgang 20%, Preisfenster -10 bis unter +40%, steigende 5m-Aktivität) sind **keine Handels- oder Sicherheitsregeln**. Unabhängigkeit der Quellen unbekannt. Kein Trade, keine Ausführbarkeit oder Risk-PASS behaupten. Ausgabedatei opportunities/local-market-shadow.json; keine Datenbranch-Writes aus diesem Modul. Offline Unit-Test mit Node 22: sieben gezielte Fälle bestanden; vollständige Integration und Windows-Nachweis noch offen. Zu prüfen: tatsächliche Laufdauer bei mehreren Tausend Kandidaten, Report-Alter, Fehlerraten, Persistenz der Targeted-History auch im schnellen Kreislauf, kein Blockieren der Collector-Publikation, keine stale Report-Nutzung. Die nächsten Schwellenänderungen erfordern Vergleichsbacktests.
## Aktueller Befund
Vorheriger Dot-2-Auftrag 10a451ab-e348-4aed-a251-e5691b32f7f2 lief 17:06:12 UTC ab. Dot 2 meldete 17:11:31 UTC korrekt NO_PENDING_JOB (3 vorhandene Ergebnisse, 1 abgelaufen); P3-Katalogprüfung für einen offenen neuen Auftrag nicht belegt. Dot 3 meldete 17:19 UTC erneut NO_PENDING_JOB. Kein vollständiger erfolgreicher autonomer Zyklus daraus. Letzter beobachteter Katalog-Commit 17:02:37 UTC, Holdings-Update 17:19:53 UTC; Ursache der Kataloglücke nicht belegt. Neue CI-Workflows seit den jüngsten Änderungen noch nicht abrufbar. Laptop unverändert; keine Kaufempfehlungen durch Research freigegeben.
