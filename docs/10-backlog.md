# Priorisiertes Backlog

Nur Offenes, Reihenfolge = Priorität. Belege und Größen stehen im [Abgleich mit dem Masterprompt](13-abgleich-masterprompt.md), kleinere Lücken in den [Moduldokumenten](module/). IDs verweisen auf den [Anforderungskatalog](01-anforderungen.md).

## Vor dem ersten produktiven Einsatz

| Nr. | Aufgabe | Fertig, wenn |
|---|---|---|
| 1 | Bauleistungen nach § 13b klären (N-01) | Entscheidung der Steuerberatung liegt vor; bis dahin legt das System gekennzeichnete Positionen zur Entscheidung vor |
| 2 | CI-Workflows in Betrieb nehmen (Q-01) | alle GitHub-Workflows laufen grün |
| 3 | Echtes Postfach anbinden (S-02) | Empfang, Versand und ein Rückläufer mit einem Testkonto bei Microsoft 365 oder Google geprüft; Angaben der Anbieter im Volltext gegengelesen |
| 4 | Zweiter Sicherungsort und Meldewege (Q-02) | beim gewählten Anbieter eingerichtet, Rücksicherung von dort einmal geübt |
| 5 | Personendaten im Änderungsprotokoll (D-01) | fachlich geklärt, ob und wie lange alte Werte im unveränderlichen Protokoll bleiben dürfen |

## Danach

| Nr. | Aufgabe | Fertig, wenn |
|---|---|---|
| 6 | USt-IdNr. abfragen (N-01) ✅ gegen Ersatzserver; am echten Dienst des BZSt prüfen | Ergebnis mit Zeitpunkt und Nachweis am Partner; Ausfall des Dienstes blockiert nicht still |
| 7 | ✅ Altdaten übernehmen (C-04): offene Posten, Verträge, Bestände; mit echten Dateien eines Altsystems ungeprüft | Probelauf und Import; `takeover.test.ts`, `import.spec.ts` |
| 8 | Arbeitszeit getrennt erfassen (F-01) ✅; Saldoübertrag und halbe Abwesenheitstage offen | Kommen, Gehen, Pausen und Hinweise auf Verstöße, getrennt von der Abrechnung |
| 9 | Eigene Betriebsmittel (X-02) ✅ | Geräte ohne Kunde möglich |
| 10 | ✅ Abrufbestellung (E-02): Rahmenvereinbarung mit Abrufen; Versand per E-Mail ist umgesetzt | Rahmenmenge wird durch Abrufe verringert; `supply.test.ts`, `supply.spec.ts` |
| 11 | Kamerascan im Web (F-02, R-01); Reparatur, Inventur, Lager und Kommissionierung sind in der App umgesetzt, auch ohne Verbindung | offline erfasst, Konflikte sichtbar |
| 12 | Adapter für RMM, Monitoring, Microsoft 365; zustandsbasierte Wartung (X-01, R-01) | mindestens ein Adapter gegen ein echtes System geprüft |
| 13 | Lasttest, Tracing, Kennzahlen (Q-02) | Grenzwerte dokumentiert |
| 14 | OLA, konfigurierbare Statusmodelle, PDF-Vorlagen, Texterkennung außerhalb der Belege, öffentliche Statusseite | je Punkt eigene Freigabe |
| 15 | Telefonanlage anbinden: Anruf erkennen und aus der Anwendung wählen (S-02) | gegen eine echte Anlage geprüft |
| 16 | Profitcenter, Bestandsbewertung, EÜR oder Jahresabschluss, amtliche Voranmeldung (N-04) | erst nach Klärung von Rechtsform und Verfahren |
| 17 | Belegscan auf einem echten iPhone prüfen (App, Einreichen und Buchen ✅, Kamera im Simulator nicht prüfbar); Zuschneiden im Web; Erstattung von Auslagen ✅ | Papierbon auf dem Gerät gescannt, im Schnellbuchen gebucht |
| 18 | Controlling: Laufzeit mit großem Datensatz, Kostenprognose, Plan-Umlagen, Artikelbezug an Zeiten (N-04) | je Punkt eigene Freigabe |
| 19 | Liefermeldung durch Lieferanten per Link (E-02) ✅; Sammellieferung über mehrere Kundenaufträge ✅ | Eine Anlieferung entsteht aus der Meldung eines Lieferanten |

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
