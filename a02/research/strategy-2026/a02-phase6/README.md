# Schritt 6 · Historischer Test im PAPER_ONLY-Modus

## Beobachteter Zeitraum

Das Marktarchiv enthält 166.151 Beobachtungen mehrerer Blockchains an fünf teilweise erfassten Tagen. Die hier geprüfte Einstiegsstrategie unterstützt Solana. Ihre 136.087 archivierten Empfangszeitpunkte reichen vom **1. Dezember 2026, 09:53:35 MEZ, bis 5. Dezember 2026, 20:23:35 MEZ**. Die Dateiberichte verwenden UTC. Das ist der erfasste Ausschnitt des Jahres. [Jahresanalyse und Abdeckung](../evidence/A02_2026_JAHRESANALYSE.json)

Der Test prüft Phase 5 mit unveränderten Marktschwellen. Eingang, Vergleichspunkt und Referenz bleiben an Chain, Contract, Pool und Anbieter gebunden. Die vergangenen Hinweise müssen bereits zum Anfragebeginn der aktuellen Messung empfangen worden sein. Das Archiv speichert den Anfragebeginn als Näherung für den Beobachtungszeitpunkt. Das tatsächliche Alter zwischengespeicherter Providerdaten bleibt unbekannt.

## Ergebnis

| Prüfung | Beobachtung |
| --- | ---: |
| Marktbeobachtungen gesichtet | 136.087 |
| Beide zeitlich passenden Vergleichspunkte vorhanden | 15.294 |
| Marktscore aus vollständigen Feldern berechenbar | 7.123 |
| Alle Phase-5-Marktschwellen erfüllt | 16 Beobachtungen in 7 Pools |
| Zeitgleiche Hin- und Rückquotes, Risiko- und Betragsnachweis vollständig | 0 von 16 |
| Belegte Ausführungen und Paper-Buchungen | 0 |

Die sieben Pools stammen aus dem beobachteten Solana-DEX-Universum. Eine damals verfügbare Memecoin-Klassifizierung ist für die Treffer nicht im Archiv belegt. Für P=NIS ergab dieser Ausschnitt keinen qualifizierenden Marktzeitpunkt nach den unveränderten Phase-5-Schwellen. [Marktscreening mit Zeitpunkt und Belegen je Treffer](../evidence/phase6-market-screen.json)

Der historische Datenbestand enthält Marktpreise und Liquidität. Historische Größenquotes, FX-Belege und zeitgleiche verifizierte Risikonachweise fehlen für die 16 Treffer. Der bei der Prüfung gelesene Windows-Paper-Ledger enthielt null Buchungen und null archivierte Quote-Versuche. Die frühere Liveprobe betraf einen separat bestätigten neuen Pool. Ihre Kaufquote wurde wegen abweichender Routenkennung blockiert. Historische Rendite und ausführbare Ausstiegspreise sind auf dieser Datenbasis offen. [Historischer Prüfbericht](../evidence/phase6-backtest-report.json) · [PumpSwap-Liveprobe](../evidence/A02_PUMPSWAP_PILOT_LIVE.json)

## Kostenmodell mit beobachteten Marktpreisen

Die zweite Rechnung unterstellt ein Modellportfolio mit 500 € Startkapital, 50 € je Position und höchstens zehn gleichzeitigen Positionen. Sie nutzt die 16 Marktfilter-Treffer und die danach zeitlich verfügbaren Preismarken desselben Pools und Anbieters. Sie versucht frühestens bei der nächsten gültigen Preismarke und höchstens 120 Sekunden nach dem jeweiligen Signal einen Modell-Ein- oder -Ausstieg zu bewerten. Die Ausstiegsregeln nutzen dieselben Schwellen wie Phase 5. Frische, Liquidität, Kursalter und die modellierte Ordergröße begrenzen, welche Preismarken einbezogen werden. Risiko- und Quote-Freigaben werden ausschließlich im getrennten historischen Belegtest ausgewertet.

| Szenario | Gebühr je Seite | Slippage je Seite | Einstieg/Ausstieg im Modell | Delta des geschlossenen Modellfalls | Offene Modellfälle |
| --- | ---: | ---: | ---: | ---: | ---: |
| Geringe Kosten | 0,10 € | 0,25 % | 4 / 1 | +39,93 € | 3 |
| Basiskosten | 0,10 € | 1 % | 4 / 1 | +38,59 € | 3 |
| Stresskosten | 0,25 € | 5 % | 4 / 1 | +31,36 € | 3 |

Die Beträge entsprechen einem einzelnen geschlossenen **Modellfall**. Die drei offenen Fälle binden im Modell 150 €. Deren Ausstiegserlös ist offen. Im Basisszenario verstrichen 23 modellierte Ausstiegsfenster ohne geeignete Folgemarke. Ausstiegsversuche können sich für dieselbe Position wiederholen. Die Anfangsannahmen, alle Preisentscheidungen und Zeitlücken stehen im Bericht. [Ausgangsdaten der Kostenrechnung](../evidence/phase6-price-marks.json) · [Szenarien und Einzelfälle](../evidence/phase6-backtest-report.json)

Die Offline-Tests spielen zusätzlich Verluste, niedrige Liquidität, bekannte nachteilige Risikobefunde, verspätete Daten und unquotierte Ausstiege durch. Das historische Marktarchiv enthält für die 16 Treffer keine unabhängig bestätigte Manipulations- oder Rug-Pull-Kennzeichnung. Die Testfälle messen das Verhalten unter bekannten Warnsignalen.

## Reproduzieren

Im Ordner `a02` starten. Die veröffentlichte Kostenrechnung und ihre Belegprüfung sind offline mit den JSON-Eingaben reproduzierbar.

```sh
node --test tests/strategy-2026-review.test.mjs
node research/strategy-2026/a02-phase6/report-phase6.mjs research/strategy-2026/evidence/phase6-market-screen.json research/strategy-2026/evidence/phase6-price-marks.json
```

Die beiden vorgelagerten Schritte benötigen das lokale SQLite-Marktarchiv. Das jeweilige Skript öffnet es im Lesemodus. Der vollständige Archivimport ist in der [Anleitung zur Jahresanalyse](../a02-year-analysis/README.txt) beschrieben.

```sh
node research/strategy-2026/a02-phase6/archive-market.mjs ARCHIV.sqlite > markt.json
node research/strategy-2026/a02-phase6/extract-price-marks.mjs ARCHIV.sqlite markt.json preismarken.json
node research/strategy-2026/a02-phase6/report-phase6.mjs markt.json preismarken.json pruefbericht.json
```
