# Sniperbot A02 – 5×2-Testpaket / PAPER_ONLY

Das Paket startet standardmäßig das neue 5×2-Protokoll. Die fünf Dots prüfen unabhängig voneinander jeweils bis zu zwei vom Laptop zugewiesene Coins. Der Laptop berücksichtigt zuerst offene simulierte Positionen und danach frische Kandidaten mit mindestens +50 % in der letzten Stunde. Kauf- und Verkaufseinschätzungen erscheinen in der 5×2-Ansicht im Dashboard. Eine Empfehlung ist weder eine Buchung im Papierkonto noch eine echte Order.

## Windows-Start
1. Den alten Bot kontrolliert beenden. Seinen Ordner als Rückfalloption behalten. Beide Versionen nicht gleichzeitig starten.
2. ZIP in einen neuen Ordner entpacken. Für einen sauberen Test leer starten. Wer die bisherige lokale Historie und das Papierportfolio erhalten will, kann den vollständigen alten `.a02-data`-Ordner nach dem Beenden kopieren; niemals Tokens oder lokale Daten zu GitHub hochladen. Die neue Paketkonfiguration nicht mit der alten überschreiben.
3. `START.bat` doppelklicken. Voraussetzungen: Windows 10/11, PowerShell 5.1, Node.js ≥22 mit npm und GitHub CLI mit bestehendem Login als Repository-Inhaber `127027` (alternativ ein autorisierter `A02_GITHUB_TOKEN` desselben Accounts).
4. Im Dashboard unter http://127.0.0.1:3030/ den 5×2-Bereich prüfen. Wenn keine geeigneten Coins vorliegen, bleiben Plätze frei. Zum Beenden `STOP.cmd` oder Strg+C verwenden.

## Testumfang
Der Windows-Build prüft die entpackte ZIP über den normalen Einstieg `START.bat` im Offline-Modus. Kein GitHub-Schreibzugriff oder Prozess für den Dauerbetrieb wird dabei gestartet. Der echte Durchlauf ist erst nachgewiesen, wenn vom Laptop geschriebene Aufträge von den Dots beantwortet werden und der Laptop ihre Antworten verifiziert im Dashboard anzeigt.
