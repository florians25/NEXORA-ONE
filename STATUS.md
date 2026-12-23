# Projektstatus

Stand: 23.12.2026 · Phase 1 (Fundament) umgesetzt · noch kein Produktiveinsatz

## Fertig und geprüft

- Datenbank mit Mandanten- und Kundentrennung (Row Level Security), unveränderbares Änderungsprotokoll über Trigger
- Anmeldung, TOTP mit Wiederherstellungscodes, Einladungen, Sitzungen, zehn Rollen
- Geschäftspartner mit Standorten, Ansprechpartnern, Nummernkreisen, Dublettenhinweis, Historie
- OpenUI5-Oberfläche: Startseite, Suche, Favoriten, Benutzer, Firmendaten, Protokoll, Profil; Deutsch/Englisch, Hell/Dunkel, Smartphone
- Container-Betrieb mit TLS-Proxy, Betreiber-Konsole, verschlüsseltes Backup und Restore

## Testnachweis (23.12.2026, Entwicklungsumgebung)

| Prüfung | Ergebnis |
|---|---|
| `npm test` (Fachlogik und API gegen PostgreSQL 16) | 63 von 63 bestanden |
| `npm run test:e2e` (Chromium, inkl. axe WCAG 2.2 AA hell und dunkel) | 9 von 9 bestanden |
| `lint`, `lint:ui5`, `typecheck` | ohne Befund |
| `npm audit --omit=dev` | ohne Befund; moderate Befunde nur in Build-Werkzeugen |
| Docker-Image bauen, Compose-Stack mit PostgreSQL 17 starten | erfolgreich; Build in der Sandbox über ein Basis-Image mit deren Proxy-Zertifikat |
| Mandant anlegen, Einmal-Link, Anmeldung im Browser über HTTPS | erfolgreich mit lokalem Zertifikat |
| Notfallübung: Backup, Restore in neuen Stack, Anmeldung | erfolgreich; nicht leeres Ziel wird abgelehnt |

Der axe-Befund `label-content-name-mismatch` ist auf den Kacheln der Startseite ausgenommen (Begründung im Test).

## Noch nicht geprüft

- GitHub-Actions-Workflow (läuft erst bei Pull Request oder auf `main`)
- echtes TLS-Zertifikat mit öffentlicher Domain, Betrieb auf einem realen Server
- Zwei-Faktor-Einrichtung, Passwortwechsel und Firmendaten **im Browser** (serverseitig getestet)
- Safari, Firefox, Screenreader, Lastverhalten

## Offen in Phase 1

Benannte Ansichten, wählbare Spalten, CSV-Import und -Export, eigene Rollen in der Oberfläche, Passkeys, Microsoft Entra ID. Eingeplant in Phase 2, siehe [Backlog](docs/10-backlog.md).

Nicht begonnen: Tickets, Portal, CMDB, Field Service und iOS-App, ERP, Verträge, Rechnungen, Finanzen, Projekte, KI (Phasen 2 bis 6).

## Blockiert

| Thema | Benötigt |
|---|---|
| Steuerlogik, echte Rechnungen | Rechtsform, Besteuerungsart, § 19-Status und schriftliche Freigabe der Steuerberatung |
| E-Mail und Microsoft Entra ID live | Testpostfach bzw. App-Registrierung |
| iOS-App | macOS mit Xcode, Apple-Entwicklerkonto |
| Produktivbetrieb | EU-Server, Domain, AV-Vertrag |

## Nächste Schritte

1. Ticket-Kern mit Incident und Service Request, danach SLA-Uhr
2. Dateianhänge, Kundenportal, E-Mail-to-Ticket
3. CMDB und CSV-Import
