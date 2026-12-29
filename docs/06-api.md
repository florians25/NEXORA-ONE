# API-Verträge

Maschinenlesbar in `packages/contracts`: `metadata.xml` (OData-CSDL) und `openapi.json` (REST). Beide werden mit `npm run contracts` aus dem Code erzeugt; ein Test verhindert Abweichungen.

| Schnittstelle | Pfad | Zweck |
|---|---|---|
| OData V4 | `/odata/v4/` | Fachdaten lesen, filtern und bearbeiten: Stammdaten, Tickets, Geräte, Aufträge, Vertrieb, Verträge, Lager, Rechnungen, Reparaturen, Projekte, Protokoll |
| REST | `/api/v1/` | Anmeldung, Befehle wie Statuswechsel, Buchungen, Läufe und Freigaben, Auswertungen, Dateien, Import und Export |
| Kundenportal | `/api/v1/portal/` | eigene Endpunkte, nur mit Kundenzugang; getrennt betrieben gilt die [Freigabeliste](adr/0009-kundenportal-als-eigener-dienst.md) |
| Kasse | `/api/v1/cash/` | Rechte `cash.sell` und `cash.manage`; getrennt betrieben gilt die [Freigabeliste](adr/0010-kasse-mit-cloud-tse.md) |
| App | `/api/v1/mobile/`, `/oauth/` | Datenauszug, Vorgänge mit UUID, Mitteilungen; Anmeldung mit PKCE, siehe [iOS](module/ios.md) |
| Meldungseingang | siehe [ITSM](module/itsm.md) | signierte Meldungen aus Überwachungssystemen |
| Betrieb | `/healthz`, `/readyz` | Prozess lebt / Datenbank ist erreichbar und migriert |

## Regeln für Clients

- **Sitzung:** Cookie aus `POST /api/v1/auth/login`. Fehlt der zweite Faktor, antwortet der Server mit 401 und Code `MFA_REQUIRED`.
- **CSRF:** Token mit `X-CSRF-Token: Fetch` per GET holen und bei jedem Schreibzugriff mitsenden.
- **Ändern und Löschen:** `If-Match` mit dem ETag. Fehlt er: 428. Veraltet: 412. `If-Match: *` überschreibt ausdrücklich.
- **Statuswechsel:** `GET …/transitions` nennt die erlaubten Ziele, `POST …/status` führt sie mit `If-Match` aus. Das Statusfeld ist in OData nicht schreibbar.
- **Wiederholbare Befehle:** Timer, Lagerbuchungen und App-Vorgänge tragen eine vom Client erzeugte UUID. Dieselbe UUID wirkt einmal; mit anderem Inhalt wird sie abgelehnt.
- **Heikle Aktionen:** verlangen eine frische Bestätigung der Person, siehe [Sicherheit](module/sicherheit.md).
- **App-Zugriff:** Bearer-Token statt Cookie, dann ohne CSRF-Token.
- **Paging:** höchstens 200 Einträge je Seite, danach `@odata.nextLink` folgen.
- **Dezimalwerte:** mit `Accept: application/json;IEEE754Compatible=true` exakt als Zeichenkette. REST liefert Geldbeträge immer als Zeichenkette.
- **Fehler:** `error.code` ist stabil, `error.message` folgt `Accept-Language` (de, en), `error.details[].target` nennt das Feld.
- **Umfang von OData:** siehe [ADR 0002](adr/0002-odata.md). Nicht Unterstütztes ergibt 501, nie ein stillschweigend falsches Ergebnis.
