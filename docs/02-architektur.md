# Architektur

```mermaid
flowchart LR
  B[Browser<br/>Anwendung: OpenUI5<br/>Portal: React, Carbon] -->|HTTPS| P[Caddy<br/>TLS]
  I[iOS-App<br/>nur im Simulator] -.->|OAuth mit PKCE| P
  P --> A[API · Fastify<br/>OData V4 + REST<br/>Oberflächen, Hintergrundaufträge]
  A -->|Rolle nexora_app<br/>Row Level Security| D[(PostgreSQL 17)]
  M[Migration und<br/>Betreiber-Konsole] -->|Rolle nexora_owner| D
  A -->|Dateien| O[(Volume oder<br/>S3-Speicher)]
  A -->|IMAP und SMTP| E[Mailserver]
  A -.-> C[ClamAV]
  A -.-> S[Firmenanmeldung<br/>OpenID Connect]
  A -.-> V[KoSIT und veraPDF<br/>brauchen Java]
  A -.-> W[Webhooks, KI-Dienst,<br/>Apple-Mitteilungen]
```

Gestrichelt = optional oder noch nicht in echter Umgebung geprüft. Begründungen stehen in den [ADRs](adr/).

## Weg einer Anfrage

1. `modules/auth.ts` prüft Herkunft, Sitzung, CSRF-Token und Routenrecht. Ohne `public` ist jede Route gesperrt.
2. OData-Anfragen prüft `odata/service.ts` gegen das Modell: Entitätsrecht, Feldrecht, Datentyp, ETag.
3. Fachregeln stehen in `packages/domain` und gelten für OData, REST und App gleich.
4. `db.asPrincipal` öffnet eine Transaktion mit Mandant, Benutzer und ggf. Kunde. PostgreSQL filtert jede Zeile.
5. Trigger schreiben Version, Änderungszeit und Audit-Eintrag in derselben Transaktion.

## Module

Alle Module liegen in `apps/api/src/modules` und laufen in einem Prozess.

| Name | Inhalt | Beschreibung |
|---|---|---|
| Nexora Admin | Mandanten, Benutzer, Rollen, Anmeldung, Abläufe | [Sicherheit](module/sicherheit.md), [Abläufe](module/ablaeufe.md) |
| Nexora Service | Tickets, Probleme, Changes, Wissen, Katalog, Mail | [ITSM](module/itsm.md), [Wissen und Katalog](module/wissen-und-katalog.md), [Kommunikation](module/kommunikation.md) |
| Nexora Assets | CMDB und Lizenzen | [ITSM](module/itsm.md) |
| Nexora Connect | Kundenportal | [Portal](module/kundenportal.md) |
| Nexora Field | Aufträge, Disposition, Zeiten, Projekte, App | [Serviceaufträge](module/serviceauftraege.md), [Projekte](module/projekte.md), [Arbeitszeit](module/arbeitszeit.md), [iOS](module/ios.md) |
| Nexora Maintenance | Reparatur und Wartung | [Werkstatt](module/werkstatt-und-wartung.md) |
| Nexora ERP | Vertrieb, Einkauf, Lager | [Vertrieb](module/vertrieb.md), [Einkauf und Lager](module/einkauf-und-lager.md) |
| Nexora Billing | Verträge, Abos, Guthaben | [Verträge](module/vertraege.md) |
| Nexora Kasse | Verkauf im Laden mit TSE und Bon | [Kasse](module/kasse.md) |
| Nexora DOS | Tastaturprogramm für die Konsole, nutzt dieselbe Schnittstelle | [DOS-Programm](module/terminal.md) |
| Nexora Finance | Rechnungen, Zahlungen, Buchführung | [Finanzen](module/finanzen.md) |
| Nexora Analytics | Controlling und Berichte | [Controlling](module/controlling.md) |
| Dokumente | Ablage, Aufbewahrung, Datenschutz | [Dokumente](module/dokumente.md) |

Gemeinsame Bausteine der beiden Oberflächen liegen in `packages/ui`, siehe [Oberfläche](module/oberflaeche.md).

## Durchgehende Regeln

- **Belegfluss:** `document_flow` verbindet Vorgänger und Nachfolger mit Position und Menge. Jedes Modul meldet seine Belegarten in `document-flow.ts` an.
- **Fakturavorrat:** Jede abrechenbare Leistung liegt genau einmal in `billable_item`, eindeutig nach Quelle. Rechnungen entstehen nur daraus oder aus freien Positionen.
- **Journale** für Lager, Vertragsguthaben und Buchführung sind nur anfügbar. Korrekturen sind Gegenbuchungen.
- **Statuswechsel** laufen über REST-Befehle mit `If-Match`, nicht über freies Ändern des Statusfelds ([ADR 0007](adr/0007-befehle-und-hintergrund.md)).
- **Hintergrundarbeit** liegt als Zeile in `job` und entsteht in derselben Transaktion wie die Fachdaten. Mehrere Prozesse teilen sich die Arbeit über `SKIP LOCKED`.
- **App-Befehle** tragen eine UUID; `mobile_operation` sorgt dafür, dass jede einmal wirkt.
