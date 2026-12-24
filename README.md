# Nexora One

Enterprise Service & Business Management für kleine IT-Dienstleister: ITSM, PSA, CRM, ERP, Field Service und Kundenportal in einer Anwendung.

**Stand: Phase 2 (ITSM) mit Teilen der Phase 3.** Was läuft und was fehlt, steht in [STATUS.md](STATUS.md). Der Name ist ein Arbeitstitel.

## Was heute benutzbar ist

- Anmeldung mit Zwei-Faktor-Option, Einladung per Einmal-Link, Sitzungsverwaltung, zehn Rollen
- Geschäftspartner (Kunden, Lieferanten, Interessenten) mit Standorten, Ansprechpartnern, Nummernkreisen, Dublettenhinweis und Änderungshistorie
- Tickets mit Fristen nach Geschäftszeit, Board, Kundenantworten, internen Notizen, Dateien und Genehmigung
- E-Mail zu Ticket und zurück, Benachrichtigungen, Eskalation; ab Werk ist der Versand gesperrt
- Geräte (CMDB) mit Beziehungen und Auswirkungsanalyse, Wissensdatenbank, Servicekatalog mit geführten Formularen
- Serviceaufträge mit Einsatzplanung, Timer, Zeitfreigabe und Leistungsnachweis als PDF
- Startseite je Rolle, gespeicherte Ansichten, globale Suche, Favoriten, Hell-/Dunkeldarstellung, Deutsch und Englisch
- strikte Trennung von Mandanten und von Kunden innerhalb eines Mandanten, durchgesetzt in PostgreSQL

## Mit Docker installieren

```bash
git clone https://github.com/florians25/NEXORA-ONE.git nexora && cd nexora
```

```bash
./nexora install
```

Updates samt Sicherung und Migration holt `./nexora update`. Alles Weitere steht in der [Installationsanleitung](docs/installation.md).

## Lokal entwickeln

Voraussetzungen: Node.js ab 22.18 (empfohlen 24 LTS) und PostgreSQL 16 oder 17.

```bash
npm ci
```

```bash
psql -h 127.0.0.1 -U postgres -v owner_password=owner -v app_password=app -f infra/db-roles.sql
```

```bash
sed "s#^APP_ENCRYPTION_KEY=.*#APP_ENCRYPTION_KEY=$(openssl rand -base64 32)#" .env.example > .env
```

```bash
npm run db:migrate && npm run db:seed
```

```bash
npm run build
```

```bash
npm start -w @nexora/api
```

Danach <http://localhost:3000> öffnen. Demozugänge (erfundene Daten, Passwort jeweils `Demo-Zugang-2026!`):

| Konto | Rolle |
|---|---|
| inhaber@nordlicht.example | Inhaber |
| technik@nordlicht.example | Technik: Tickets, Geräte, Aufträge und Zeiten; Partner nur lesend, ohne interne Partnerangaben |
| buchhaltung@nordlicht.example | Buchhaltung |
| mara@lindental.example | Kundenbenutzerin, sieht nur das eigene Unternehmen |
| inhaber@suedwind.example | Inhaber eines anderen Mandanten |

Demodaten sind mit `NODE_ENV=production` gesperrt.

**Oberfläche entwickeln:** `PUBLIC_URL=http://localhost:8080` in `.env` setzen, dann `npm run dev:api` und `npm run dev:web` starten.
Der erste `npm run build` übersetzt auch OpenUI5 und dauert über eine Minute; danach genügt `npm run build:app -w @nexora/web` (wenige Sekunden).

## Prüfen

| Befehl | Inhalt |
|---|---|
| `npm run lint`, `npm run lint:ui5`, `npm run typecheck` | statische Prüfungen |
| `npm test` | Fachlogik und API gegen echtes PostgreSQL; `TEST_ADMIN_DATABASE_URL` zeigt auf einen Administratorzugang |
| `npm run test:e2e` | Browser-Tests inkl. Barrierefreiheit; braucht laufende API und Demodaten |
| `npm run contracts` | erzeugt `packages/contracts` neu |

## Aufbau

| Pfad | Inhalt |
|---|---|
| `apps/api` | Node.js-API: OData V4, REST, Anmeldung, Migrationen, Betreiber-Konsole |
| `apps/web` | OpenUI5-Anwendung (TypeScript, XML Views) |
| `packages/domain` | Rechtekatalog und fachliche Prüfregeln |
| `packages/contracts` | erzeugte Verträge: OData-CSDL und OpenAPI |
| `infra` | Docker Compose, TLS-Proxy, Datenbankrollen, Backup und Restore |
| `docs` | Anforderungen, Architektur, Compliance, Betrieb |

`apps/portal` ist das Kundenportal. `apps/ios` enthält die App für den Außendienst; ihre Oberfläche ist noch nie in Xcode gebaut worden (siehe [docs/module/ios.md](docs/module/ios.md)). Betrieb: [docs/12-betrieb.md](docs/12-betrieb.md).
