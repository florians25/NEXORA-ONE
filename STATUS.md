# Projektstatus

Stand: 23.12.2026 · Phase 1 fertig, Phase 2 (ITSM) bis auf die unten genannten Punkte umgesetzt, Teile der Phase 3 vorgezogen · noch kein Produktiveinsatz

## Fertig und geprüft

- **Fundament:** Mandanten- und Kundentrennung in der Datenbank, unveränderbares Änderungsprotokoll, Anmeldung mit TOTP, zehn Rollen, Geschäftspartner, CSV-Import und -Export
- **Tickets:** Störungen und Anfragen, Statuswechsel, Fristen nach Geschäftszeit mit Feiertagen, Genehmigung, interne Notizen, Dateien
- **Arbeitsplätze:** Startseite je Rolle mit Kennzahlen, Ticket-Board und geteilte Ansicht, gespeicherte Ansichten, Mehrfachaktionen, Kundenakte
- **Kommunikation:** E-Mail zu Ticket und zurück, Vorlagen, Benachrichtigungen, Eskalation; Versand ist ab Werk gesperrt → [Modul](docs/module/kommunikation.md)
- **Geräte (CMDB)** mit Beziehungen und Auswirkungsanalyse
- **Wissen und Servicekatalog** mit Freigabe, Versionen, geführten Formularen und Erfüllungsaufgaben → [Modul](docs/module/wissen-und-katalog.md)
- **Serviceaufträge:** Disposition mit Konfliktprüfung, Mein Tag, Timer, Zeitfreigabe, Leistungsnachweis als PDF, Wartungspläne → [Modul](docs/module/serviceauftraege.md)
- **Docker:** `./nexora install`, `./nexora update` mit Sicherung und Rückweg, tägliche Sicherung, Selbsttest → [Anleitung](docs/installation.md)

## Testnachweis (23.12.2026, Entwicklungsumgebung)

| Prüfung | Ergebnis |
|---|---|
| `npm test` (Fachlogik und API gegen PostgreSQL 16) | 205 bestanden, 3 übersprungen (S3-Speicher braucht `TEST_S3_*`) |
| `npm run test:e2e` (Chromium, inkl. axe WCAG 2.2 AA hell und dunkel) | 45 von 45 in einem Durchlauf |
| `lint`, `lint:ui5`, `typecheck` | ohne Befund |
| `npm audit --omit=dev` | ohne Befund |
| `infra/test/e2e-install.sh` (Docker, PostgreSQL 17) | 47 Prüfungen bestanden: Installation, Update, fehlgeschlagenes Update, Rückkehr, Sicherung, Umzug |

Der Installationstest lief in der Sandbox über ein Basis-Image mit deren Proxy-Zertifikat.

Ausnahmen der axe-Prüfung sind im Test begründet: Kacheln der Startseite, Zeitleiste des Einsatzkalenders. Umgebrochene Tabellenspalten auf schmalen Breiten meldet axe als Abweichung von OpenUI5, siehe [Oberfläche](docs/module/oberflaeche.md).

Ein Test zu Servicevereinbarungen fiel einmal aus, weil „Weitere freie Tage“ leer gespeichert war. Das Feld übernimmt Eingaben jetzt sofort; danach trat der Fehler nicht mehr auf. Die Ursache ist nicht abschließend belegt.

## Noch nicht geprüft

- echtes Postfach (Microsoft 365, Google, Provider); getestet nur gegen lokale Testserver
- öffentliches TLS-Zertifikat, realer Server, arm64, GitHub-Actions-Workflows, fertige Abbilder aus der Registry
- S3-Speicher und ClamAV im Dauerbetrieb
- Zwei-Faktor-Einrichtung, Passwortwechsel und Firmendaten **im Browser** (serverseitig getestet)
- Safari, Firefox, Screenreader, Lastverhalten

## Offen

- **Phase 2:** eigene Portal-App (Kunden nutzen dieselbe Oberfläche mit eingeschränkten Rechten), Pflicht zum zweiten Faktor, Passkeys, Microsoft Entra ID, OAuth 2 für Postfächer, eigene Rollen, Warteschlangen, Schlagworte, Unter-Tickets, einstellbare Prioritätsmatrix, automatisches Schließen, Lizenzen
- **Phase 3:** iOS-App, Offline-Betrieb, Terminbenachrichtigung, Fotos, Stundensätze, Prüfung des Arbeitszeitrechts
- **Phasen 4 bis 6:** ERP, Verträge, Rechnungen, Finanzen, Projekte, Problem und Change, KI: nicht begonnen

Reihenfolge: [Backlog](docs/10-backlog.md).

## Blockiert

| Thema | Benötigt |
|---|---|
| Steuerlogik, echte Rechnungen | Rechtsform, Besteuerungsart, § 19-Status und schriftliche Freigabe der Steuerberatung |
| E-Mail und Microsoft Entra ID live | Testpostfach bzw. App-Registrierung |
| iOS-App | macOS mit Xcode, Apple-Entwicklerkonto |
| Produktivbetrieb | EU-Server, Domain, AV-Vertrag |

## Nächste Schritte

1. Eigene Portal-App
2. Pflicht zum zweiten Faktor, Passkeys, Entra ID
3. Ticket-Ausbau und Terminbenachrichtigungen
