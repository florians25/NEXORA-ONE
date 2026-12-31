# Nexora One

Enterprise Service & Business Management für kleine IT-Dienstleister: ITSM, PSA, CRM, ERP, Field Service und Kundenportal in einer Anwendung.

**Stand: Entwicklungsfassung, noch kein Produktiveinsatz.** Die Module sind umgesetzt und automatisch getestet. Rechnungen lassen sich ohne weitere Freigabe festschreiben; die Steuerregeln hat keine Steuerberatung für das Projekt geprüft, die Verantwortung liegt beim Betreiber. Was geprüft ist und was nicht, steht in [STATUS.md](STATUS.md), was zum Zielbild fehlt, im [Abgleich](docs/13-abgleich-masterprompt.md). Der Name ist ein Arbeitstitel.

## Was enthalten ist

- **Service:** Tickets mit Fristen, E-Mail zu Ticket, Probleme, Changes, größere Störungen, Statusseite, Wissen, Servicekatalog, Geräte und Lizenzen
- **Einsatz:** Aufträge, Disposition, Zeiten, Leistungsnachweis, Projekte, Werkstatt und Wartung
- **Vertrieb und Verträge:** Leads, Chancen, Angebote, Kundenaufträge, Verträge mit Kontingenten und Abrechnungsläufen
- **Einkauf und Lager:** Bestellungen, Wareneingang, Seriennummern, Lieferungen, Reklamationen, Inventur, Eingangsrechnungen
- **Finanzen:** Rechnungen, E-Rechnung, Zahlungen, Mahnwesen, Buchführung, DATEV-Export, Controlling
- **Dokumente und Datenschutz:** Aufbewahrung, Prüfexport, Auskunft und Löschung
- **Kundenportal** unter `/portal/` mit fünf Kundenrollen
- **Kasse** unter `/kasse/` mit Bon, Kassenabschluss und Anbindung einer Cloud-TSE (noch nie mit echter TSE gelaufen) → [Modul](docs/module/kasse.md)
- **DOS-Programm**: das System in Blau-Weiß, nur mit der Tastatur, als Windows-EXE (unter Windows bis zur Anmeldung geprüft) → [Modul](docs/module/terminal.md)
- **Verwaltung:** Passkeys, Zwei-Faktor-Pflicht, Firmenanmeldung, eigene Rollen, automatische Abläufe, eigene Felder, KI-Hilfe (ab Werk aus)
- Trennung von Mandanten und Kunden in PostgreSQL, Deutsch und Englisch, Hell und Dunkel

Beschreibung je Modul: [docs/module](docs/module/). Es bestehen keine geprüften Verbindungen zu Bank, DATEV, ELSTER, Microsoft 365 oder Apple.

## Mit Docker installieren

```bash
git clone https://github.com/florians25/NEXORA-ONE.git nexora && cd nexora
```

```bash
./nexora install
```

Auf Debian und Ubuntu richtet ein Befehl alles samt Docker und Installationsassistent ein: `sudo bash -c "$(curl -fsSL https://raw.githubusercontent.com/florians25/nexora-one/HEAD/install.sh)"`. Updates samt Sicherung, Migration und Wartungsseite holt `./nexora update`. Alles Weitere steht in der [Installationsanleitung](docs/installation.md).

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
| technik@nordlicht.example | Technik |
| vertrieb@nordlicht.example | Vertrieb |
| buchhaltung@nordlicht.example | Buchhaltung |
| mara@lindental.example | Kunden-Admin im Portal |
| jonas@lindental.example, rechnung@lindental.example | Ansprechpartner und Rechnungsleser desselben Kunden |
| h.voss@voss-partner.example | Zugang eines anderen Kunden im Portal |
| inhaber@suedwind.example | Inhaber eines anderen Mandanten |

Demodaten sind mit `NODE_ENV=production` gesperrt.

**Oberfläche entwickeln:** `PUBLIC_URL=http://localhost:8080` in `.env` setzen, dann `npm run dev:api` und `npm run dev:web` starten.
Der erste `npm run build` übersetzt auch OpenUI5 und dauert über eine Minute; danach genügt `npm run build:app -w @nexora/web` oder `npm run build -w @nexora/portal` (wenige Sekunden).

Die Carbon-Pakete melden beim Installieren Nutzungsdaten an IBM. Abschalten vor `npm ci`:

```bash
export IBM_TELEMETRY_DISABLED=true
```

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
| `apps/web` | Anwendung für das Team: OpenUI5, TypeScript, XML Views |
| `apps/portal` | Kundenportal: React mit IBM Carbon ([ADR 0008](docs/adr/0008-carbon-im-kundenportal.md)) |
| `apps/pos` | Kasse: React mit IBM Carbon ([ADR 0010](docs/adr/0010-kasse-mit-cloud-tse.md)) |
| `apps/terminal` | DOS-Programm für die Konsole ([ADR 0011](docs/adr/0011-dos-programm.md)) |
| `apps/ios` | App für iPhone und iPad: Swift mit eigener Oberfläche ([ADR 0012](docs/adr/0012-eigene-oberflaeche-ios.md)) |
| `packages/ui` | gemeinsame Bausteine beider Oberflächen |
| `packages/domain` | Rechtekatalog und fachliche Prüfregeln |
| `packages/contracts` | erzeugte Verträge: OData-CSDL und OpenAPI |
| `infra` | Docker Compose, TLS-Proxy, Datenbankrollen, Backup und Restore |
| `docs` | Anforderungen, Architektur, Compliance, Betrieb, Module |

`apps/ios` enthält die App für den Außendienst; sie läuft im Simulator, noch nicht auf einem Gerät (siehe [docs/module/ios.md](docs/module/ios.md)). Betrieb: [docs/12-betrieb.md](docs/12-betrieb.md).
