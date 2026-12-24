# Projektstatus

Stand: 24.12.2026 · Fundament, ITSM, Kundenportal, Vertrieb, Einkauf und Lager, Verträge, Finanzen, Projekte, Sicherheit, Werkstatt, Dokumente und Controlling umgesetzt · Abläufe mit KI-Hilfe und iOS-App in Arbeit · noch kein Produktiveinsatz

## Fertig und geprüft

- **Fundament:** Mandanten- und Kundentrennung in der Datenbank, unveränderbares Änderungsprotokoll, Anmeldung mit TOTP, zehn Rollen, Geschäftspartner, CSV-Import und -Export
- **Tickets:** Störungen und Anfragen, Statuswechsel, Fristen nach Geschäftszeit mit Feiertagen, Genehmigung, interne Notizen, Dateien
- **Arbeitsplätze:** Startseite je Rolle mit Kennzahlen, Ticket-Board und geteilte Ansicht, gespeicherte Ansichten, Mehrfachaktionen, Kundenakte
- **Kommunikation:** E-Mail zu Ticket und zurück, Vorlagen, Benachrichtigungen, Eskalation; Versand ist ab Werk gesperrt → [Modul](docs/module/kommunikation.md)
- **Geräte (CMDB)** mit Beziehungen und Auswirkungsanalyse
- **Wissen und Servicekatalog** mit Freigabe, Versionen, geführten Formularen und Erfüllungsaufgaben → [Modul](docs/module/wissen-und-katalog.md)
- **Serviceaufträge:** Disposition mit Konfliktprüfung, Mein Tag, Timer, Zeitfreigabe, Leistungsnachweis als PDF, Wartungspläne → [Modul](docs/module/serviceauftraege.md)
- **ITSM-Ausbau:** Probleme, Changes mit Genehmigung, größere Störungen, Warteschlangen mit Regeln, Schlagworte, Unter-Tickets, Statusseite, Bewertung, Lizenzen, Abläufe von Garantien und Zertifikaten, signierter Eingang für Überwachungssysteme → [Modul](docs/module/itsm.md)
- **Kundenportal:** eigene Oberfläche unter `/portal/` mit Anliegen, Leistungen, Terminen, Angeboten, Lieferungen, Rechnungen, Verträgen, Geräten, Statusseite und Benutzerverwaltung → [Modul](docs/module/kundenportal.md)
- **Vertrieb:** Leads, Verkaufschancen, Artikel und Preislisten, Angebote mit Optionen und Annahme im Portal, Kundenaufträge → [Modul](docs/module/vertrieb.md)
- **Einkauf und Lager:** Bestellungen, Wareneingang, Seriennummern, Lieferungen mit Übergabe, Rücknahme, Inventur, Eingangsrechnungen → [Modul](docs/module/einkauf-und-lager.md)
- **Verträge:** Kontingente, Abrechnungsläufe, Preisanpassung, Kündigung, Kostenaufteilung → [Modul](docs/module/vertraege.md)
- **Finanzen:** Rechnungen, E-Rechnung (Erzeugung mit KoSIT geprüft), Zahlungen, Mahnungen, offene Posten, Exporte → [Modul](docs/module/finanzen.md)
- **Projekte:** Aufgaben, Meilensteine, Auslastung, Budget, Zeiten, Abnahme im Portal → [Modul](docs/module/projekte.md)
- **Sicherheit und Anmeldung:** Passkeys, Pflicht zum zweiten Faktor mit Übergangsfrist, erneute Bestätigung vor heiklen Aktionen, eigene Rollen, Sitzungen und Geräte, Firmenanmeldung (OpenID Connect), Anmeldedienst für die App, Funktionsschalter, Sicherheitsprotokoll → [Modul](docs/module/sicherheit.md)
- **Werkstatt und Wartung:** Annahme, Diagnose, Voranschlag mit Entscheidung im Portal, Teile, Herstellervorgänge, Rückgabe, Wartungspläne nach Kalender oder Zählerstand → [Modul](docs/module/werkstatt-und-wartung.md)
- **Dokumente und Datenschutz:** Ablage mit Fassungen und Prüfsummen, Aufbewahrung, Löschläufe, Prüfexport, Auskunft und Löschung zu Personen → [Modul](docs/module/dokumente.md)
- **Controlling:** Kennzahlen mit Rückweg zum Beleg, Planung, Cashflow-Vorschau, wiederkehrender Umsatz, Berichte mit Zeitplan → [Modul](docs/module/controlling.md)
- **Belegfluss** über alle Belegarten als Karte mit gleichwertiger Tabelle
- **Docker:** `./nexora install`, `./nexora update` mit Sicherung und Rückweg, tägliche Sicherung, Selbsttest → [Anleitung](docs/installation.md)

## Testnachweis (24.12.2026, Entwicklungsumgebung)

| Prüfung | Ergebnis |
|---|---|
| `npm test` (Fachlogik und API gegen PostgreSQL 16) | 679 bestanden, 3 übersprungen (S3-Speicher braucht `TEST_S3_*`) |
| `npm run test:e2e` (Chromium, inkl. axe WCAG 2.2 AA hell und dunkel) | 141 bestanden; zwei davon erst nach Korrektur des Testablaufs in einem zweiten Lauf |
| `lint`, `lint:ui5`, `typecheck` | ohne Befund |
| `infra/test/e2e-install.sh` (Docker, PostgreSQL 17) | am 23.12. 47 Prüfungen bestanden, **seither nicht wiederholt** (Portal, ERP-Module): Installation, Update, fehlgeschlagenes Update, Rückkehr, Sicherung, Umzug |

Der Installationstest lief in der Sandbox über ein Basis-Image mit deren Proxy-Zertifikat.

Ausnahmen der axe-Prüfung sind im Test begründet: Kacheln der Startseite, Zeitleiste des Einsatzkalenders. Umgebrochene Tabellenspalten auf schmalen Breiten meldet axe als Abweichung von OpenUI5, siehe [Oberfläche](docs/module/oberflaeche.md).

Ein Test zu Servicevereinbarungen fiel einmal aus, weil „Weitere freie Tage“ leer gespeichert war. Das Feld übernimmt Eingaben jetzt sofort; danach trat der Fehler nicht mehr auf. Die Ursache ist nicht abschließend belegt.

## Noch nicht geprüft

- Docker-Abbild mit Kundenportal und den neuen Modulen
- Import in DATEV und bei einer Bank; es besteht keine Verbindung zu DATEV, ELSTER oder einer Bank
- echtes Überwachungssystem am Meldungseingang
- echtes Postfach (Microsoft 365, Google, Provider); getestet nur gegen lokale Testserver
- öffentliches TLS-Zertifikat, realer Server, arm64, GitHub-Actions-Workflows, fertige Abbilder aus der Registry
- Firmenanmeldung mit echtem Microsoft-Entra-Verzeichnis (getestet nur gegen einen lokalen Anbieter), Passkeys auf echten Geräten (getestet mit nachgebildetem Schlüssel)
- S3-Speicher und ClamAV im Dauerbetrieb
- Passwortwechsel, Firmendaten und Klickweg der Firmenanmeldung **im Browser** (serverseitig getestet)
- Safari, Firefox, Screenreader, Lastverhalten
- iOS-App: Kern unter Linux gebaut und getestet, **Oberfläche nicht kompiliert**, nicht signiert, auf keinem Gerät; Mitteilungen nicht mit Apple ([Einzelheiten](docs/module/ios.md))

## Offen

- **In Arbeit:** Abläufe mit eigenen Feldern und KI-Hilfe, iOS-App (Oberfläche noch nie in Xcode gebaut)
- **Danach:** Verknüpfungen zwischen den Modulen, Optimierung und Erweiterung
- **Lücken je Modul:** im Abschnitt „Offen“ oder „Was fehlt“ der jeweiligen Moduldokumentation

Reihenfolge: [Backlog](docs/10-backlog.md).

## Blockiert

| Thema | Benötigt |
|---|---|
| Annahme von Angeboten im Portal, Verbraucherregeln | Rechtliche Prüfung der Texte |
| Steuerlogik, echte Rechnungen | Rechtsform, Besteuerungsart, § 19-Status und schriftliche Freigabe der Steuerberatung |
| E-Mail und Microsoft Entra ID live | Testpostfach bzw. App-Registrierung |
| iOS-App | macOS mit Xcode, Apple-Entwicklerkonto |
| Produktivbetrieb | EU-Server, Domain, AV-Vertrag |

## Nächste Schritte

1. Module aus „In Arbeit“ zusammenführen
2. Docker-Installationstest mit allen Modulen
3. Optimierung und Erweiterung
