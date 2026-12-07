# A02 Memecoin-Strategie 2026

Dieser Prüfstand dokumentiert die Schritte 1 bis 6 aus dem Projektplan. Die Auswertung arbeitet mit öffentlichen Marktbeobachtungen und Testdaten. Der Entscheidungsmodus ist `PAPER_ONLY`. [Projektplan](https://chatgpt.com/share/6b1422ab-fc9c-83eb-ab2f-a8b48f6859d0)

| Schritt | Material | Stand |
| --- | --- | --- |
| 1–3 Marktdaten, Statistik und Frühindikatoren | [Quellen und Reproduktion](a02-year-analysis/README.txt), [Jahresbericht](evidence/A02_2026_JAHRESANALYSE.json) | 166.151 Beobachtungen und 25.077 DEX-Assets an fünf teilweise erfassten Tagen. 1.234 Roh-Episoden mit Preisverdopplung innerhalb einer Reihe für denselben Pool und Anbieter. 220 Episoden hatten zuvor ein beobachtbares WATCH-Signal. |
| 4 Architektur und Live-Erkennung | [Pilot](a02-pumpswap-pilot/README.txt), [Livebericht](evidence/A02_PUMPSWAP_PILOT_LIVE.json) | Ein bestätigter neuer PumpSwap-Pool. 166 ms ab Empfang bis zur Quote-Entscheidung. Die Jupiter-Routenkennung stimmt nicht mit dem beobachteten Pool überein. Kein belegter Kauf- und Rückverkauf über denselben Pool. |
| 5 Top-10-Strategie | [Rangliste](a02-top10/top10.mjs), [Einstieg](a02-top10/entry-signals.mjs), [Ausstieg](a02-top10/exit-signals.mjs), [Auswertung des realen PumpSwap-Treffers](evidence/pumpswap-observation-result.json), [P=NIS-Archivbeispiel](evidence/archive-observation-input.json) | Reproduzierbare PAPER_ONLY-Signale mit nachvollziehbaren Ablehnungsgründen. Für den realen Treffer blieb die Rangliste mangels Markthistorie, Risiko- und Quote-Belegen leer. |
| 6 Historischer Test | [Prüfprotokoll und Reproduktion](a02-phase6/README.md), [Ergebnisse](evidence/phase6-backtest-report.json) | 136.087 Solana-Beobachtungen, 16 Marktfilter-Treffer, 0 vollständige historische Ausführungsbelege. Hypothetische Gebühren-, Slippage- und Ausstiegsszenarien mit dokumentierten Datenlücken. |

Die Jahresauswertung zählt im beobachteten DEX-Ausschnitt. Die Zahl aller handelbaren Memecoins und die Profitabilität der Strategie bleiben offen. Die Archivauswertung und die Liveprobe lassen sich unabhängig prüfen. [Solana-Transaktion des Live-Treffers](https://explorer.solana.com/tx/5za882G7dQhYWLWkGsUydgAr7ap5sFCro2eeofV6W7z9jFDVGnGLgiGtcjqpgxK8NC3uDjty1ZAC8nzUoaCKzi61) · [Jupiter-Quote-API](https://developers.jup.ag/docs/api-reference/swap/order)

## Prüfen

Die Befehle starten im Ordner `a02` des Repositorys. Node.js 24 ist die Referenzumgebung. Die Tests brauchen keine Netzwerkverbindung.

```sh
node --test tests/strategy-2026-review.test.mjs
node research/strategy-2026/a02-top10/replay-pumpswap.mjs research/strategy-2026/evidence/A02_PUMPSWAP_PILOT_LIVE.json
node research/strategy-2026/a02-top10/top10-cli.mjs research/strategy-2026/evidence/archive-observation-input.json
python research/strategy-2026/a02-top10/review-archive-thresholds.py
```

Der zweite Befehl muss `BUY_BLOCKED`, `DIRECT_ROUTE_POOL_MISMATCH`, null Einstiegssignale und null Buchungen ergeben. Der dritte Befehl nutzt drei archivierte Marktbeobachtungen desselben P=NIS-Pools. Der angenäherte Kursrückgang von 5,81 % zwischen den Fünf-Minuten-Ankern und ein Kaufanteil von 53,77 % reichen in dieser Aufnahme für keinen Einstieg. [Erwartetes Ergebnis](evidence/archive-observation-result.json)

Die Tests für den erfolgreichen Quote-, Ein- und Ausstiegspfad benutzen gekennzeichnete Testdaten.

Das separate Python-Skript prüft die Marktschwellen unabhängig mit 224 archivierten Beobachtungen für die Solana-Pools P=NIS und So Did Jesus. **Keine der 714 zulässigen Kombinationen aus aktuellem Wert und zwei früheren Referenzwerten erfüllte sämtliche Marktkriterien.** Mehrere Kombinationen können denselben aktuellen Wert verwenden. Dieser Befund gilt für die beiden erfassten Pools und die gespeicherten Zeitpunkte. Die Schwellen sind damit für eine Freigabe zur Früherkennung in diesen Fällen noch unbestätigt. [Auswertung der Marktschwellen](evidence/archive-thresholds-result.json)

## Entscheidungsregeln

- Der Windows-Collector soll aktuelle Marktbeobachtungen pro Chain, Contract und Pool liefern. Der Prüfstand verarbeitet einen solchen Satz pro Aufruf. Er prüft die Empfangszeit und fordert einen vorherigen Fünf-Minuten-Ausschnitt aus derselben Pool- und Anbieterreihe. Die Beobachtungsanker müssen zwischen fünf und sieben Minuten auseinanderliegen. Fehlende, veraltete oder erst später verfügbare Daten bleiben sichtbar.
- Die Liste enthält höchstens zehn Assets mit ausreichend frühem Momentum. Pro Contract erscheint höchstens ein Pool. Die Reihenfolge verwendet Liquidität, Volumen, Kaufanteil, Beschleunigung der Handelsaktivität und Preisbewegung. Der Score ist eine Rangzahl. Unzureichende oder bereits überhitzte Kandidaten erscheinen in den Diagnosen.
- Ein Einstiegssignal erfordert zusätzlich die aus dem Collector stammende Memecoin-Einordnung, ein aktuelles, identitätsgebundenes Risiko-`PASS`, eine passende EUR-Referenz und frische Kauf- und Rückverkaufsquotes für den exakten Pool und die geplante Menge. Das vorgelagerte System muss Risiko- und Kursbelege erheben und prüfen. Das Labor prüft die übergebenen Belegfelder und ihre Konsistenz.
- Das Modell verwendet 500 € Startkapital, 50 € je Position, maximal zehn offene Positionen und maximal zehn geplante Einstiege pro rollierender Stunde. Verfügbare Liquidität im modellierten Portfolio und bereits vermerkte Einstiege kommen vom Aufrufer. Ein vorgeschlagener Ausstieg schafft erst nach einer bestätigten Buchung neuen Platz.
- Der Ausstieg berücksichtigt −15 % Verlust, einen Rückgang um 12 Prozentpunkte nach einem Höchststand von mindestens +25 % und eine maximale Haltedauer von 21 Tagen. Die Regeln verwenden die modellierten Nettoerlöse einer frischen Kursquote für den exakten Pool und die ganze Menge. Fehlt bei Ablauf eine solche Quote, bleibt die Position offen und wird als `EXIT_UNQUOTED` gemeldet. Der Aufrufer kann den aktualisierten Höchststand im nächsten Aufruf wieder übergeben.

Die Momentum- und Ausstiegsschwellen sind bewusst offengelegte Testannahmen. Ein getestetes Signal ist eine Entscheidung des Modells. Die Module sind als Review-Labor ausführbar und aktuell separat vom laufenden Windows-Bot, seinem Ledger und den Dots. Ein kontinuierlicher Betrieb und die Eignung im Markt müssen anhand weiterer Belege geprüft werden.

## Eingabe für eine einzelne Auswertung

`node research/strategy-2026/a02-top10/top10-cli.mjs INPUT.json [OUTPUT.json]` erwartet `now` als UTC-Epoche in Millisekunden, `inputKind` als `OBSERVATION` oder `SCENARIO`, `candidates`, `portfolio`, optional `fx` und `exitQuotes`. Das Portfolio enthält `cashCents`, `entriesLastHour` und `openPositions`. Die FX-Eingabe hat `rateDate` als UTC-Kalendertag und `usdPerEur`. Der Modellbetrag reserviert 0,10 € der 50 € und verwendet USD als USDC-Referenz. Die Quotes bleiben mengen- und poolgebunden.

Ein Kandidat enthält `chain`, `mint`, `pool`, optional `name`, `classification`, `market`, `risk` und `roundTrip` aus dem Phase-4-Quotenmodul. Das unterstützte Einstiegsnetz ist `solana:mainnet-beta`. `classification` ist `MEME`, `OTHER` oder unbekannt. Markt-, Risiko- und Ausstiegsfelder sind in den jeweiligen Modulen und Testfällen dokumentiert. Eine offene Position enthält `chain`, `mint`, `pool`, `openedAt`, `entryCents`, `quantityRaw` und `peakNetReturnBps`. Eine Ausstiegsquote enthält dieselbe Identität und Menge sowie `observedAt`, `exactPool` und `netProceedsCents`.
