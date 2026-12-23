# Architektur

```mermaid
flowchart LR
  B[Browser<br/>OpenUI5] -->|HTTPS| P[Caddy<br/>TLS]
  I[iOS-App<br/>Phase 3] -.-> P
  P --> A[API · Fastify<br/>OData V4 + REST<br/>liefert auch die Oberfläche]
  A -->|Rolle nexora_app<br/>Row Level Security| D[(PostgreSQL 17)]
  M[Migration und<br/>Betreiber-Konsole] -->|Rolle nexora_owner| D
  A -.->|Phase 2| O[(S3-Objektspeicher)]
```

Gestrichelt = geplant. Begründungen stehen in den [ADRs](adr/).

## Weg einer Anfrage

1. `modules/auth.ts` prüft Herkunft, Sitzung, CSRF-Token und Routenrecht. Ohne `public` ist jede Route gesperrt.
2. OData-Anfragen prüft `odata/service.ts` gegen das Modell: Entitätsrecht, Feldrecht, Datentyp, ETag.
3. `prepare` im Modell ergänzt Werte und wendet die Regeln aus `packages/domain` an.
4. `db.asPrincipal` öffnet eine Transaktion mit Mandant, Benutzer und ggf. Kunde. PostgreSQL filtert jede Zeile.
5. Trigger schreiben Version, Änderungszeit und Audit-Eintrag in derselben Transaktion.

## Module und Produktnamen

| Name | Inhalt | Phase |
|---|---|---|
| Nexora Admin | Mandanten, Benutzer, Audit | 1 |
| Nexora Service | ITSM und Tickets | 2 |
| Nexora Assets | CMDB und Lizenzen | 2 |
| Nexora Connect | Kundenportal | 2 |
| Nexora Field | iOS-Techniker-App | 3 |
| Nexora Maintenance | Reparatur und Wartung | 3–5 |
| Nexora ERP | Vertrieb, Einkauf, Lager | 4 |
| Nexora Billing | Verträge, Abos, Guthaben | 4 |
| Nexora Finance | Rechnungen und Zahlungen | 4 |
| Nexora Analytics | Reporting und Controlling | 5 |

## Leitlinien für kommende Module

- **Belege** erhalten einen gemeinsamen Belegkopf mit eindeutiger ID und eine Tabelle `document_flow` (Vorgänger, Nachfolger, Position, Menge). Offene Mengen werden daraus berechnet, nicht gespeichert.
- **Journale** für Lager, Guthaben und Finanzen sind append-only; Salden sind Summen. Korrekturen sind Gegenbuchungen. Idempotenzschlüssel sind eindeutige Datenbank-Constraints.
- **Tickets** teilen eine Task-Basis (Nummer, Status, Zuständigkeit), fachliche Daten liegen in eigenen Tabellen.
- **Statuswechsel** laufen über benannte OData-Actions, nicht über freies Ändern des Statusfelds.
