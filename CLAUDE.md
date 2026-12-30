# Projektregeln

Nexora One: modularer Monolith für kleine IT-Dienstleister. Vor der Arbeit STATUS.md lesen, danach aktualisieren.

## Verbindlich

- **Keine Attrappen.** Nichts als fertig oder angebunden darstellen, was nicht läuft und getestet ist. Ohne Zugangsdaten keine Live-Integration behaupten.
- **Mandantentrennung in der Datenbank.** Jede neue Tabelle: `tenant_id`, Row Level Security, zusammengesetzte Fremdschlüssel `(tenant_id, …)`, Audit-Trigger, Eintrag im Isolationstest. Fachzugriffe nur über `db.asPrincipal`; `db.asAuth` nur für Identität.
- **Geld** nur `numeric` in der Datenbank, String an der API-Grenze. Nie Float.
- **Zeitpunkte** `timestamptz` in UTC, fachliche Tage in Europe/Berlin.
- **Routen sind gesperrt**, außer `config.public` ist gesetzt. Rechte serverseitig prüfen; die Oberfläche blendet nur aus.
- **Interne Felder** erhalten in `modules/model.ts` ein `permission`. In OpenUI5 nie an unsichtbare Controls binden, sondern als Fragment nachladen (Bindungen lösen auch unsichtbar Anfragen aus).
- **Schreiben verlangt ETag** (`If-Match`), kein stilles Überschreiben.
- **Migrationen** sind nach dem Einspielen unveränderlich; immer neue Datei `NNNN_name.sql`.
- **Finale Belege und Audit** nie ändern oder löschen, sondern Folgebeleg.
- **Steuer und Recht:** Regeln brauchen Quelle, Gültigkeitsdatum und Test in docs/07-compliance-matrix.md. Eine eingetragene Freigabe der Steuerberatung verlangt die Anwendung nicht mehr (Weisung des Betreibers vom 30.12.2026); nie behaupten, die Regeln seien fachlich geprüft.
- **Oberflächen:** `apps/web` nur mit echten OpenUI5-Bibliotheken (kein `sap.ui.comp`, kein `sap.ushell`). `apps/portal` und `apps/pos` (Kasse) mit React und IBM Carbon, Farben und Abstände nur aus Carbon-Tokens ([ADR 0008](docs/adr/0008-carbon-im-kundenportal.md)). `packages/ui/.../{service,model}` nutzen beide, dort nichts aus `sap/` importieren. Texte immer in beiden i18n-Dateien.

## Technik

- API-TypeScript läuft direkt in Node (Type Stripping): keine Enums, keine Parameter-Properties, Importe mit `.ts`.
- Neuer API-Aufruf im Kundenportal: in `apps/api/src/portal/routes.ts` freigeben ([ADR 0009](docs/adr/0009-kundenportal-als-eigener-dienst.md)); in der Kasse: `apps/api/src/pos/routes.ts`.
- Neue OData-Entität: Tabelle migrieren → `modules/model.ts` → `npm run contracts` → Tests.
- Vor dem Commit: `npm run lint && npm run lint:ui5 && npm run typecheck && npm test`, bei UI-Änderungen auch `npm run test:e2e`.
- Definition of Done: Datenmodell, Migration, API, UI, Rechte, Validierung, Audit, Fehlerzustände, Tests, Doku.
