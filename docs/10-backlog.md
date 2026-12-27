# Priorisiertes Backlog

Nur Offenes, Reihenfolge = Priorität; Erledigtes steht in [STATUS](../STATUS.md), seine Nummern bleiben frei. Belege und Größen stehen im [Abgleich mit dem Masterprompt](13-abgleich-masterprompt.md), kleinere Lücken in den [Moduldokumenten](module/). IDs verweisen auf den [Anforderungskatalog](01-anforderungen.md).

## Vor dem ersten produktiven Einsatz

| Nr. | Aufgabe | Fertig, wenn |
|---|---|---|
| 1 | Bauleistungen nach § 13b klären (N-01) | Entscheidung der Steuerberatung liegt vor; bis dahin legt das System gekennzeichnete Positionen zur Entscheidung vor |
| 2 | Release-Workflow in Betrieb nehmen (Q-01); er veröffentlicht Abbilder und braucht deshalb eine Freigabe | Abbilder für amd64 und arm64 liegen in der Registry und lassen sich installieren |
| 3 | Echtes Postfach anbinden (S-02) | Empfang, Versand und ein Rückläufer mit einem Testkonto bei Microsoft 365 oder Google geprüft; Angaben der Anbieter im Volltext gegengelesen |
| 4 | Zweiter Sicherungsort und Meldewege (Q-02) | beim gewählten Anbieter eingerichtet, Rücksicherung von dort einmal geübt |
| 5 | Personendaten im Änderungsprotokoll (D-01) | fachlich geklärt, ob und wie lange alte Werte im unveränderlichen Protokoll bleiben dürfen |

## Danach

| Nr. | Aufgabe | Fertig, wenn |
|---|---|---|
| 6 | USt-IdNr.-Abfrage am echten Dienst des BZSt prüfen (N-01); gegen Ersatzserver umgesetzt | Ergebnis mit Zeitpunkt und Nachweis am Partner; Ausfall des Dienstes blockiert nicht still |
| 7 | Datenübernahme mit echten Dateien eines Altsystems prüfen (C-04) | Probelauf und Import mit einem echten Export |
| 11 | Kamerascan im Web auf echten Telefonen prüfen, auch in Safari (gebaut und mit nachgestellter Kamera getestet) | Etikett mit Android und iPhone im Browser gelesen |
| 12 | Adapter an echten Systemen prüfen: Alertmanager, Grafana oder Uptime Kuma, Geräteabgleich mit Microsoft 365 (X-01, R-01); gebaut und gegen Ersatzserver getestet | mindestens ein Adapter gegen ein echtes System geprüft |
| 13 | Laufzeit bei 100 gleichzeitigen Benutzern und großem Dokumentenbestand (Q-02) | Grenzwerte des Lasttests auch mit 100 Benutzern eingehalten |
| 15 | Telefonanlage: Schnittstelle steht (Anruf erkennen, verpasste Anrufe, Wählen); an der eigenen Anlage einrichten und prüfen (S-02) | gegen eine echte Anlage geprüft |
| 16 | Profitcenter, Bestandsbewertung, EÜR oder Jahresabschluss, amtliche Voranmeldung (N-04) | erst nach Klärung von Rechtsform und Verfahren |
| 17 | Belegscan auf einem echten iPhone prüfen (App, Einreichen und Buchen ✅, Kamera im Simulator nicht prüfbar) | Papierbon auf dem Gerät gescannt, im Schnellbuchen gebucht |
| 18 | Controlling: Abrechnungsvorschau je Vertrag bündeln. Sie rechnet mit sieben Abfragen je Vertrag und sperrt ihn auch bei reiner Anzeige (N-04) | Cockpit und Prognose lesen ohne Sperre; Grenzwerte des Lasttests gesenkt |

## Nur mit Hilfe von außen

- App auf echten Geräten und TestFlight: Apple-Entwicklerkonto (F-02)
- Freigabe durch Steuerberatung, Rechtsprüfung für Verbraucher, Datenschutz und Arbeitsrecht
- Probeimport bei DATEV und einer Bank, echtes Entra-Verzeichnis, echtes Überwachungssystem
- Externer Sicherheitstest, manuelle Prüfung mit Vorleseprogramm, Fachabnahme

## Entscheidungen, die beim Inhaber liegen

| Frage | Nötig für | Vorläufige Annahme |
|---|---|---|
| Rechtsform, Bilanzierung oder EÜR, Soll- oder Ist-Besteuerung, § 19? | echte Rechnungen, N-04 | keine; Festschreiben bleibt ohne Freigabe gesperrt |
| Hosting-Anbieter und Domain | Produktivbetrieb | EU-Server mit Docker |
| Postfach: Microsoft 365 oder IMAP/SMTP | S-02 | IMAP/SMTP umgesetzt |
| SLA-Stufen und Geschäftszeiten | Livegang | Mo–Fr 8–17 Uhr, einstellbar |
| Kontenrahmen SKR03 oder SKR04 | Buchführung | einstellbar |
| Aufbewahrungs- und Löschfristen ohne gesetzliche Vorgabe | D-01 | keine Löschung |
| Bewertung des Lagerbestands | N-04 | nicht umgesetzt |
| Apple-Entwicklerkonto | App | keines vorhanden |
