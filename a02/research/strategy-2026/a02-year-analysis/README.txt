A02 · Historische Marktanalyse 2026

Die Werkzeuge lesen vorhandene Beobachtungen und erstellen eine eigene SQLite-Datei sowie einen JSON-Bericht. Sie führen keinen Handel aus und ändern keine Windows-Dienste, GitHub-Dateien oder ChatGPT-Aufgaben.

1. Lokale Daten importieren und Preisbewegungen auswerten. Node.js 24 genügt.

   node year-report.mjs <A02_DATA_DIR> <SQLITE_DATEI> <LOKALER_BERICHT.json> 2026-12-05T14:42:44.000Z

2. Optionale öffentliche Stichproben zusammenfassen. Die Parquet-Quelldateien stammen aus den unten verlinkten Download-Angeboten. Für diesen Schritt sind Python 3.11 oder neuer, PyArrow, pandas und NumPy erforderlich.

   python bitquery-sample.py <STICHPROBEN_ORDNER> --out <STICHPROBE.json>

3. Die Beobachtungsregel mit derselben SQLite-Datei nachspielen. Der Zeitpunkt entspricht dem Stichtag aus Schritt 1.

   node watch-replay.mjs <SQLITE_DATEI> <UTC_STICHTAG> > <WATCH_REPLAY.json>

4. Die Befunde zu einem Bericht zusammenführen. `--coingecko` akzeptiert eine aktuelle Chain-/Contract-Referenz und `--pool-sample` eine einzelne historische Poolstichprobe. Diese Quellen bleiben getrennt von den lokalen Zählungen.

   node combine-evidence.mjs <LOKALER_BERICHT.json> <STICHPROBE.json> <SQLITE_DATEI> <JAHRESBERICHT.json> --watch <WATCH_REPLAY.json>

5. Offline-Tests ausführen.

   node --test archive.test.mjs movements.test.mjs watch-replay.test.mjs

Preisvergleiche bleiben an Chain, Contract, Pool und Provider gebunden. Kursanstiege über mehrere überlappende Reihen desselben Contracts werden für die Statistik zusammengefasst. Die Zeitwerte in den lokalen Beobachtungen stammen aus Provider-Abrufen. Die Bitquery-Tagesstichprobe benutzt UTC und einen Preisindex auf Token-Ebene.

Die täglichen lokalen Werte sind null, wenn für einen Tag lokale Daten fehlen. Die Statistik beantwortet Fragen zum beobachteten Ausschnitt. Die Zahl der handelbaren Memecoins pro Jahr bleibt offen, solange eine breitere Historie, eine Token-Klassifizierung und zeitlich passende Ausführungsquotes fehlen.

Datenquellen für die optionalen Stichproben
https://bitquery.io/datastore/datasets/all-tokens-ohlcv
https://www.bitquery.io/datastore/datasets/solana-dex-all
