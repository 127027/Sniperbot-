A02 – PumpSwap-Livetest in einer separaten Testkopie

Voraussetzung ist Node.js 24 mit Zugriff auf die öffentlichen HTTPS- und
WebSocket-Schnittstellen von Solana, Jupiter und Frankfurter. Der Test
benötigt weder eine Installation von A02 noch Zugangsdaten.

Tests offline ausführen

  node --test pumpswap-events.test.mjs stream.test.mjs quote-probe.test.mjs

Öffentlichen Test ausführen

  node pilot.mjs LIVE.json 65 NIS

Der letzte Parameter wählt P=NIS oder JESUS als Referenz für das zusätzliche
Pool-Abonnement. Das Programm prüft das erste verifizierte relevante Ereignis
beider Abonnements. Wenn kein solches Ereignis ankommt, prüft es die Referenz
separat und kennzeichnet das Ergebnis als statische Diagnose. Die Zieldatei
muss neu sein. Die Dauer ist auf 10 bis 120 Sekunden begrenzt. Die Beobachtung
endet auch nach 10.000 Meldungen. Pro Lauf gibt es höchstens drei zusätzliche
Solana-Transaktionsabfragen und zwei Kursabfragen bei Jupiter.

Der Test prüft die Identität des PumpSwap-Pools, einen Kaufkurs und bei
bestätigter Kaufroute einen Rückverkaufskurs für denselben Pool. Ist der
EUR/USD-Referenzkurs verfügbar, verwendet er ein Modellbudget von 50 EUR
inklusive 0,10 EUR Gebührenreserve. Andernfalls markiert er die Diagnose als
50 USDC ohne EUR-Bezug. Der Bericht hält die Empfangszeit, Prüfzeit und den
konkreten Blockiergrund fest. Die Zeit ab dem On-chain-Ereignis ist eine
Schätzung aus einem Zeitstempel mit Sekundengenauigkeit.

Der Test liest öffentliche Daten. Er prüft keine Risikofreigabe, bucht keine
Paper-Positionen und sendet weder Kauf- noch Verkaufsaufträge. Er ist separat
vom Windows-Bot und den Dots ausführbar.
