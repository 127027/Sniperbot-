# One Start – Bereinigung und Betrieb

Baseline 1df1789b99c38b5e85654a996e4970dc3d4a7822. Der alte START startete nur drei Prozesse, der separate RUN_POLL_24H startete den vierten. Dieser Umbau vereinigt die laufenden Komponenten im Supervisor, nicht in einer monolithischen Datei. Eine GUI bleibt auf localhost:3030. Die Windows-Startdatei bleibt START.bat, keine native EXE erforderlich.

## Bereinigt
- PILOT_DOT1.bat, PILOT_DOT3.bat, PILOT_POLL.bat, PILOT_V2.bat, RUN_POLL_24H.bat entfernt.
- Inaktive V1/Work-Event-Prompts und zwei historische Task-Dumps aus dem aktuellen Paket entfernt. Git-Historie unverändert, aktive fünf poll-v2-Prompts bleiben byteidentisch.
- Legacy-Diagnosemodule/-tests und technische Dokumentation bleiben erhalten; ältere Dokumente sind historische Entwicklungsstände, nicht Startanweisungen.

## Grenzen
Graceful IPC-Stop, danach erzwungener Stop nur eigener Child-Prozesse nach 45s; Neustart erst nach Exit. Fortschrittstimeouts: Collector 15min, Engine 10min, Koordinator 15min, Dashboard 2min. Diese vorläufigen Werte sind nicht aus einem 24h-Benchmark kalibriert. Netzwerkfehler innerhalb der vorhandenen Retry-Schleifen bleiben sichtbare Fehler; ein Neustart behebt keinen fehlenden Token, keine externe API-Blockade, keine ausgeschöpften Quoten und keine ausbleibende Dot-Antwort. Die Supervisor-Sperre verhindert doppelte One-Start-Instanzen. Windows-Prozessscan blockiert bekannte alte Prozesse, beendet sie aber nicht automatisch. Bei hartem Fenster-/OS-Abbruch kann eine alte Instanz bis zum nächsten kontrollierten Beenden verbleiben. Keine Daten-/Secret-Löschung und keine Änderung der Handelsfreigabe.
