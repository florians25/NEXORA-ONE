# Projektstatus

Stand: 23.12.2026 · Phase 1 (Fundament) umgesetzt, Phase 2 (ITSM) in Arbeit · noch kein Produktiveinsatz

## Fertig und geprüft

- Datenbank mit Mandanten- und Kundentrennung (Row Level Security), unveränderbares Änderungsprotokoll über Trigger
- Anmeldung, TOTP mit Wiederherstellungscodes, Einladungen, Sitzungen, zehn Rollen
- Geschäftspartner mit Standorten, Ansprechpartnern, Nummernkreisen, Dublettenhinweis, Historie
- OpenUI5-Oberfläche: Startseite, Suche, Favoriten, Benutzer, Firmendaten, Protokoll, Profil; Deutsch/Englisch, Hell/Dunkel, Smartphone
- Container-Betrieb mit TLS-Proxy, Betreiber-Konsole, verschlüsseltes Backup und Restore

Aus Phase 2 bisher:

- Tickets (Störung und Anfrage): melden, zuweisen, Statuswechsel, Kundenantworten, interne Notizen, Lösung bestätigen, Genehmigung
- Fristen nach Geschäftszeit mit Feiertagen je Bundesland und Pausen; Servicevereinbarungen und Kategorien einstellbar
- Geräte (CMDB) mit Beziehungen und Auswirkungsanalyse
- CSV-Import mit Probelauf, Dublettenprüfung und Herkunftsnachweis sowie CSV-Export für Geschäftspartner

## Testnachweis (23.12.2026, Entwicklungsumgebung)

| Prüfung | Ergebnis |
|---|---|
| `npm test` (Fachlogik und API gegen PostgreSQL 16) | 111 von 111 bestanden |
| `npm run test:e2e` (Chromium, inkl. axe WCAG 2.2 AA hell und dunkel) | 17 von 17 bestanden, nicht in einem einzigen Lauf: unter Last fielen zwei Tests aus, nach Korrektur der Tests mehrfach grün |
| `lint`, `lint:ui5`, `typecheck` | ohne Befund |
| `npm audit --omit=dev` | ohne Befund; moderate Befunde nur in Build-Werkzeugen |
| Stand Phase 1: Docker-Image bauen, Compose-Stack mit PostgreSQL 17 starten | erfolgreich; Build in der Sandbox über ein Basis-Image mit deren Proxy-Zertifikat |
| Mandant anlegen, Einmal-Link, Anmeldung im Browser über HTTPS | erfolgreich mit lokalem Zertifikat |
| Notfallübung: Backup, Restore in neuen Stack, Anmeldung | erfolgreich; nicht leeres Ziel wird abgelehnt |

Der axe-Befund `label-content-name-mismatch` ist auf den Kacheln der Startseite ausgenommen (Begründung im Test).

## Noch nicht geprüft

- GitHub-Actions-Workflow (läuft erst bei Pull Request oder auf `main`)
- echtes TLS-Zertifikat mit öffentlicher Domain, Betrieb auf einem realen Server
- Zwei-Faktor-Einrichtung, Passwortwechsel und Firmendaten **im Browser** (serverseitig getestet)
- Safari, Firefox, Screenreader, Lastverhalten

## Offen in Phase 1

Benannte Ansichten, wählbare Spalten, eigene Rollen in der Oberfläche, Passkeys, Microsoft Entra ID. Eingeplant in Phase 2, siehe [Backlog](docs/10-backlog.md).

In Arbeit: Rollen-Arbeitsplätze, E-Mail mit Benachrichtigungen und Anhängen, Wissensdatenbank und Servicekatalog, Serviceaufträge mit Disposition und Zeiten, Installation und Updates per Docker.

Nicht begonnen: eigene Portal-App (Kunden nutzen bisher dieselbe Oberfläche mit eingeschränkten Rechten), iOS-App, ERP, Verträge, Rechnungen, Finanzen, Projekte, KI (Phasen 2 bis 6).

## Blockiert

| Thema | Benötigt |
|---|---|
| Steuerlogik, echte Rechnungen | Rechtsform, Besteuerungsart, § 19-Status und schriftliche Freigabe der Steuerberatung |
| E-Mail und Microsoft Entra ID live | Testpostfach bzw. App-Registrierung |
| iOS-App | macOS mit Xcode, Apple-Entwicklerkonto |
| Produktivbetrieb | EU-Server, Domain, AV-Vertrag |

## Nächste Schritte

1. Module in Arbeit zusammenführen und gemeinsam prüfen
2. Fachdokumente 01 bis 12 auf den Stand der Phase 2 bringen
3. Eigene Portal-App
