# Sniperbot A02 – One Start / PAPER_ONLY

## Start

Windows 10/11, PowerShell 5.1, Node.js >=22 mit npm, GitHub-CLI mit bestehendem Login (oder A02_GITHUB_TOKEN). Helius optional über R32_HELIUS_API_KEY. Keine neuen kostenpflichtigen Dienste.

1. Alte A02-Instanz vollständig beenden. Auch alte Pilotfenster schließen. Alte Installation noch nicht löschen.
2. ZIP in einen neuen Ordner entpacken. Den vollständigen alten **.a02-data**-Ordner aus dem alten a02-Verzeichnis in das neue a02-Verzeichnis kopieren, während alle alten Prozesse beendet sind. Lokale Daten, Konfiguration/Secrets sichern; keine Datenordner oder Tokens zu GitHub hochladen. Standardkonfiguration der neuen Version behalten; eigene notwendige Einstellungen gezielt übernehmen.
3. Im neuen a02-Ordner ausschließlich **START.bat** doppelklicken. Kein weiterer Pilotstart. Bei fehlendem Poll-Zustand nicht NEU eingeben, wenn es sich um ein Upgrade handelt. Erst den bisherigen Zustand wiederherstellen.
4. Das Dashboard öffnet unter http://127.0.0.1:3030/. Zum kontrollierten Beenden **STOP.cmd** doppelklicken oder **Strg+C** im sichtbaren Startfenster drücken. Vor dem nächsten Start warten, bis der Supervisor und seine Prozesse beendet sind.

Beim ersten Start oder nach Änderungen prüft der Starter die installierte Version mit npm test. Der Supervisor überwacht den Fortschritt seiner sechs Prozesse und startet ausgefallene Prozesse nach einer Wartezeit neu. Windows-Mutex, Prozessprüfung und ein exklusiver lokaler Port verhindern Doppelstarts. Die Logs liegen in .a02-data/logs. Das Dashboard zeigt den lokalen Status auch bei einem langsamen GitHub-Abruf. Der Standby-Schutz gilt während der Laufzeit. Zuklappen oder manuell ausgelöster Standby kann den Betrieb unterbrechen.

## Was bleibt absichtlich unverändert

- Codebranch und r32-data bleiben getrennt. Historie, Portfolio, WAL, Zustand, Locks und Secrets werden nicht gelöscht.
- Die fünf vorhandenen normalen ChatGPT-Poll-Aufgaben müssen aktiv bleiben. Der Koordinator läuft kontinuierlich mit --run --poll --continuous; keine zusätzlichen Aufgaben, keine Work-Webhooks, keine direkte ChatGPT-Startschnittstelle.
- Unveränderliche Aufträge und Ergebnisse, strikte Hash-/Zeit-/Risiko-Gates; kein blindes Repost bei unklarer Kommentar-Publikation.
- Der V2-Research-Zyklus liefert Recherche. Die lokale Paper-Strategie entscheidet anhand von Markt-, Risiko- und Kursbelegen und führt das EUR-Papierkonto.
- API-Quoten bleiben unverändert. Kein Versprechen stündlich vollständiger Zyklen.
- Historische Pilotmodule und Diagnosetests bleiben intern erhalten, um bestehende Schnittstellen zu prüfen. Alte .bat-Einstiege und nicht mehr aktive Event-Prompts befinden sich in Git-Historie, nicht in diesem Startpaket.

## Diagnose

Im zentralen Dashboard: 24/7 Systemüberwachung, Research-Kette, Paper-Entscheidungsstatus, Portfolio, Provider, Kandidaten und Journal. Ein lebender Prozess ist nicht automatisch ein erfolgreicher Datenabruf. Bei RETRY_CHECK/ERROR den Fehler im Dashboard und in .a02-data/logs prüfen. Bleibt die Datenversorgung aus, keine Handelsfreigabe. Für manuelle Offline-Prüfung: npm test. Für die Abnahme sind ein echter Windows-Start, kontrollierter Ausfall/Wiederanlauf und ein vollständiger autonomer Zyklus erforderlich. Erst danach alte lokale Installation löschen, sofern alle Daten/Secrets gesichert und übernommen sind.
