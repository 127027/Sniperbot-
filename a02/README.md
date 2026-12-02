# Sniperbot A02 – One Start / PAPER_ONLY

## Start

Windows 10/11, PowerShell 5.1, Node.js >=22 mit npm, GitHub-CLI mit bestehendem Login (oder A02_GITHUB_TOKEN). Helius optional über R32_HELIUS_API_KEY. Keine neuen kostenpflichtigen Dienste.

1. Alte A02-Instanz vollständig beenden. Auch alte Pilotfenster schließen. Alte Installation noch nicht löschen.
2. ZIP in einen neuen Ordner entpacken. Den vollständigen alten **.a02-data**-Ordner aus dem alten a02-Verzeichnis in das neue a02-Verzeichnis kopieren, während alle alten Prozesse beendet sind. Lokale Daten, Konfiguration/Secrets sichern; keine Datenordner oder Tokens zu GitHub hochladen. Standardkonfiguration der neuen Version behalten; eigene notwendige Einstellungen gezielt übernehmen.
3. Im neuen a02-Ordner ausschließlich **START.bat** doppelklicken. Kein weiterer Pilotstart. Bei fehlendem Poll-Zustand nicht NEU eingeben, wenn es sich um ein Upgrade handelt. Erst den bisherigen Zustand wiederherstellen.
4. Ein Konsolenfenster überwacht Collector, Paper Engine, Poll-Koordinator und Dashboard. Ein Browserfenster öffnet http://127.0.0.1:3030/. Ctrl+C zum Beenden; warten, bis der Supervisor und alle vier Prozesse beendet sind.

Beim ersten Start oder Änderung der installierten Dateien läuft npm test; danach verwendet der Starter den zu dieser Code-/Node-Version passenden lokalen PASS-Stempel. Tests nicht umgehen. Der Supervisor startet die vier Prozesse mit IPC, überwacht tatsächlichen Schleifenfortschritt, startet ausgefallene Prozesse nach Backoff neu und fordert bei Fortschritts-Timeout zunächst kontrolliertes Beenden an. Erst nach bestätigtem Exit erfolgt ein Neustart. Keine Doppelstarts: Windows-Mutex, Prüfung vorhandener A02-Node-Prozesse und lokaler exklusiver Port 3031. Logs unter .a02-data/logs, je Prozess zwei rotierende Dateien, bekannte Zugangsdaten ausgeblendet. Dashboard liest lokalen Supervisor-Status ohne zusätzliche GitHub-Abfrage; Prozess- und Datenzustand bleiben getrennt. Standby-Schutz während des aktiven Startfensters, keine Änderung der Windows-Energieeinstellungen; Deckel-/manueller Standby bleibt möglich.

## Was bleibt absichtlich unverändert

- Codebranch und r32-data bleiben getrennt. Historie, Portfolio, WAL, Zustand, Locks und Secrets werden nicht gelöscht.
- Die fünf vorhandenen normalen ChatGPT-Poll-Aufgaben müssen aktiv bleiben. Der Koordinator läuft kontinuierlich mit --run --poll --continuous; keine zusätzlichen Aufgaben, keine Work-Webhooks, keine direkte ChatGPT-Startschnittstelle.
- Unveränderliche Aufträge und Ergebnisse, strikte Hash-/Zeit-/Risiko-Gates; kein blindes Repost bei unklarer Kommentar-Publikation.
- PAPER_ONLY / RESEARCH_PILOT / no_trade=true. Ein vollständiger Research-Zyklus ist keine Paper-BUY-Freigabe. Positive Risiko-/Quote-Freigabe und EUR-Ledger fehlen. Keine erzwungenen Käufe.
- API-Quoten bleiben unverändert. Kein Versprechen stündlich vollständiger Zyklen.
- Historische Pilotmodule und Diagnosetests bleiben intern erhalten, um bestehende Schnittstellen zu prüfen. Alte .bat-Einstiege und nicht mehr aktive Event-Prompts befinden sich in Git-Historie, nicht in diesem Startpaket.

## Diagnose

Im zentralen Dashboard: 24/7 Systemüberwachung, Research-Kette, Paper-Entscheidungsstatus, Portfolio, Provider, Kandidaten und Journal. Ein lebender Prozess ist nicht automatisch ein erfolgreicher Datenabruf. Bei RETRY_CHECK/ERROR den Fehler im Dashboard und in .a02-data/logs prüfen. Bleibt die Datenversorgung aus, keine Handelsfreigabe. Für manuelle Offline-Prüfung: npm test. Für die Abnahme sind ein echter Windows-Start, kontrollierter Ausfall/Wiederanlauf und ein vollständiger autonomer Zyklus erforderlich. Erst danach alte lokale Installation löschen, sofern alle Daten/Secrets gesichert und übernommen sind.
