# API-Verträge

Maschinenlesbar in `packages/contracts`: `metadata.xml` (OData-CSDL) und `openapi.json` (REST). Beide werden aus dem Code erzeugt; ein Test verhindert Abweichungen.

| Schnittstelle | Pfad | Zweck |
|---|---|---|
| OData V4 | `/odata/v4/` | Fachdaten zum Lesen, Filtern und Bearbeiten: Partner, Tickets, Geräte, Serviceaufträge, Stammdaten, Protokoll |
| REST | `/api/v1/` | Anmeldung, Konten, Suche, Startseite; Befehle wie Statuswechsel, Terminplanung, Timer; Dateien, Wissen, Katalog, Import und Export |
| Betrieb | `/healthz`, `/readyz` | Prozess lebt / Datenbank ist erreichbar und migriert |

## Regeln für Clients

- **Sitzung:** Cookie aus `POST /api/v1/auth/login`. Fehlt der zweite Faktor, antwortet der Server mit 401 und Code `MFA_REQUIRED`.
- **CSRF:** Token mit `X-CSRF-Token: Fetch` per GET holen und bei jedem Schreibzugriff mitsenden.
- **Ändern und Löschen:** `If-Match` mit dem ETag. Fehlt er: 428. Veraltet: 412. `If-Match: *` überschreibt ausdrücklich.
- **Statuswechsel:** `GET …/transitions` nennt die erlaubten Ziele, `POST …/status` führt sie mit `If-Match` aus. Das Statusfeld ist in OData nicht schreibbar.
- **Wiederholbare Befehle:** Timer und Zeitnachträge tragen eine vom Gerät erzeugte UUID; dieselbe UUID wirkt einmal.
- **Paging:** höchstens 200 Einträge je Seite, danach `@odata.nextLink` folgen.
- **Dezimalwerte:** mit `Accept: application/json;IEEE754Compatible=true` exakt als Zeichenkette.
- **Fehler:** `error.code` ist stabil, `error.message` folgt `Accept-Language` (de, en), `error.details[].target` nennt das Feld.
- **Umfang von OData:** siehe [ADR 0002](adr/0002-odata.md). Nicht Unterstütztes ergibt 501, nie ein stillschweigend falsches Ergebnis.
