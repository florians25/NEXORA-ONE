# Priorisiertes Backlog

Nur Offenes, Reihenfolge = Priorität. Belege und Größen stehen im [Abgleich mit dem Masterprompt](13-abgleich-masterprompt.md), kleinere Lücken in den [Moduldokumenten](module/). IDs verweisen auf den [Anforderungskatalog](01-anforderungen.md).

## Vor dem ersten produktiven Einsatz

| Nr. | Aufgabe | Fertig, wenn |
|---|---|---|
| 1 | SLA des Vertrags anwenden (S-01) | ein Ticket eines Kunden mit Vertrags-SLA erhält deren Fristen; Vorrang ist dokumentiert und getestet |
| 2 | Bauleistungen nach § 13b klären (N-01) | Entscheidung der Steuerberatung liegt vor; bis dahin meldet das System solche Fälle zur Prüfung |
| 3 | E-Rechnungsprüfung in Docker (N-02) | eine Installation mit `./nexora` prüft Belege mit KoSIT und veraPDF |
| 4 | Zahlungseingang lädt Vertragsguthaben (B-02) | die Zuordnung einer Zahlung erzeugt genau eine Buchung am Vertragskonto, die Rücknahme die Gegenbuchung |
| 5 | Installation mit allen Modulen prüfen (Q-01) | `infra/test/e2e-install.sh` und die CI-Workflows laufen grün |
| 6 | Alarmierung und Auslagerung der Sicherung (Q-02) | Ausfall, Fehler und fehlende Sicherung lösen eine Nachricht aus; Sicherungen liegen automatisch an einem zweiten Ort |
| 7 | Durchgehender Test vom Portal-Ticket bis zur Rechnung | ein Test deckt den ganzen Weg samt App-Vorgängen ab |
| 8 | Termine, Voranschläge und Fertigmeldungen mitteilen (F-01, R-01) | Kunde und Team erhalten Mitteilung und E-Mail nach ihren Einstellungen |
| 9 | Echtes Postfach (S-02) | OAuth 2 für Microsoft 365 und Google; Rückläufer erscheinen am Vorgang |
| 10 | Löschfristen (D-01) | Mails und Protokollwerte folgen einer festgelegten Frist; nach einem Restore werden Löschungen wiederholt |

## Danach

| Nr. | Aufgabe | Fertig, wenn |
|---|---|---|
| 11 | Suche und Favoriten für alle Objekte (U-01) | Aufträge, Belege, Geräte, Artikel, Verträge und Projekte sind auffindbar, je nach Recht |
| 12 | USt-IdNr. abfragen (N-01) | Ergebnis mit Zeitpunkt und Nachweis am Partner; Ausfall des Dienstes blockiert nicht still |
| 13 | Altdaten übernehmen (C-04) | Probelauf und Import für offene Posten, Verträge und Bestände |
| 14 | Arbeitszeit getrennt erfassen (F-01) | Kommen, Gehen, Pausen und Hinweise auf Verstöße, getrennt von der Abrechnung |
| 15 | Geschäftspartner zusammenführen (C-02) | Belege bleiben unverändert und beiden Nummern zuordenbar |
| 16 | Eigene Betriebsmittel, Leasing, Lebenszyklus (X-02) | Geräte ohne Kunde möglich, Eigentumsart und weitere Status |
| 17 | Lieferantenanfrage, Angebotsvergleich, Bestellung per E-Mail, Abrufbestellung (E-02) | Anfrage an mehrere Lieferanten führt zur Bestellung |
| 18 | Reparatur und Kommissionierung in der App, Kamerascan im Web (F-02, R-01) | offline erfasst, Konflikte sichtbar |
| 19 | Adapter für RMM, Monitoring, Microsoft 365; zustandsbasierte Wartung (X-01, R-01) | mindestens ein Adapter gegen ein echtes System geprüft |
| 20 | Lasttest, Tracing, Kennzahlen (Q-02) | Grenzwerte dokumentiert |
| 21 | OLA, konfigurierbare Statusmodelle, Projekte in Abläufen, PDF-Vorlagen, OCR, öffentliche Statusseite | je Punkt eigene Freigabe |
| 22 | UStVA-Vorbereitung, Anlagen, Profitcenter, Bestandsbewertung (N-04) | erst nach Klärung von Rechtsform und Verfahren |

## Nur mit Hilfe von außen

- Bau und Test der App: macOS, Xcode, Apple-Entwicklerkonto (F-02)
- Freigabe durch Steuerberatung, Rechtsprüfung für Verbraucher, Datenschutz und Arbeitsrecht
- Probeimport bei DATEV und einer Bank, echtes Entra-Verzeichnis, echtes Überwachungssystem
- Externer Sicherheitstest, manuelle Prüfung mit Vorleseprogramm, Fachabnahme

## Entscheidungen, die beim Inhaber liegen

| Frage | Nötig für | Vorläufige Annahme |
|---|---|---|
| Rechtsform, Bilanzierung oder EÜR, Soll- oder Ist-Besteuerung, § 19? | echte Rechnungen, 22 | keine; Festschreiben bleibt ohne Freigabe gesperrt |
| Hosting-Anbieter und Domain | Produktivbetrieb | EU-Server mit Docker |
| Postfach: Microsoft 365 oder IMAP/SMTP | 9 | IMAP/SMTP umgesetzt |
| SLA-Stufen und Geschäftszeiten | Livegang | Mo–Fr 8–17 Uhr, einstellbar |
| Kontenrahmen SKR03 oder SKR04 | Buchführung | einstellbar |
| Aufbewahrungs- und Löschfristen ohne gesetzliche Vorgabe | 10 | keine Löschung |
| Bewertung des Lagerbestands | 22 | nicht umgesetzt |
| Apple-Entwicklerkonto | App | keines vorhanden |
