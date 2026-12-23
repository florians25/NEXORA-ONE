# Datenmodell

## Umgesetzt (Migration 0001)

```mermaid
erDiagram
  tenant ||--o{ business_partner : hat
  tenant ||--o{ membership : hat
  tenant ||--o{ role : hat
  tenant ||--o{ number_range : hat
  tenant ||--o{ payment_term : hat
  tenant ||--o{ audit_event : protokolliert
  payment_term |o--o{ business_partner : gilt_fuer
  business_partner ||--o{ site : hat
  business_partner ||--o{ contact : hat
  site |o--o{ contact : sitzt_an
  app_user ||--o{ membership : gehoert_zu
  business_partner |o--o{ membership : externer_Zugang
  membership ||--o{ membership_role : hat
  role ||--o{ membership_role : in
  app_user ||--o{ app_session : hat
  app_user ||--o{ auth_token : Einmal_Link
  app_user ||--o{ recovery_code : hat
  app_user ||--o{ user_object : merkt
```

- Ein Benutzerkonto gilt global und kann mehreren Mandanten angehören. `membership.partner_id` macht die Mitgliedschaft extern und bindet sie dauerhaft an genau einen Kunden.
- Geschäftspartner werden archiviert, nicht gelöscht. Standorte und Kontakte sind löschbar, solange nichts auf sie verweist.
- Nummernkreise: Partner `GP-100001` ff., Kunden 10001–69999, Lieferanten 70001–99999 (übliche Personenkonten-Aufteilung; mit der Steuerberatung bestätigen).

## Phase 2 und Serviceaufträge (Migrationen 0002 bis 0008)

```mermaid
erDiagram
  business_partner ||--o{ task : meldet
  sla_policy |o--o{ business_partner : gilt_fuer
  task ||--o| incident : ist
  task ||--o| service_request : ist
  task ||--o{ task_message : hat
  task ||--o{ sla_clock : misst
  task ||--o{ attachment : hat
  task ||--o{ task_article : verweist
  business_partner ||--o{ configuration_item : besitzt
  configuration_item ||--o{ ci_relation : haengt_ab_von
  task ||--o{ task_ci : betrifft
  kb_article ||--o{ kb_version : Versionen
  kb_article ||--o| kb_publication : veroeffentlicht
  catalog_service ||--o{ catalog_order : bestellt
  catalog_order ||--|| task : fuehrt_zu
  catalog_order ||--o{ fulfillment_task : Aufgaben
  task |o--o{ service_order : erzeugt
  maintenance_plan |o--o{ service_order : erzeugt
  service_order ||--o{ service_order_item : Checkliste
  service_order ||--o{ service_order_position : Positionen
  service_order ||--o{ appointment : Termine
  appointment ||--o{ appointment_technician : Team
  service_order |o--o{ time_entry : enthaelt
  time_entry ||--o{ time_segment : Rohzeit
  service_order ||--o{ service_report : Nachweis
  service_report ||--o| service_report_confirmation : bestaetigt
```

Weitere Tabellen: Postausgang und -eingang (`mail_*`), `job`, `notification`, `escalation_*`, `saved_view`, `user_preference`, `import_*`. Einzelheiten je Modul unter [module](module/).

## Zielmodell der nächsten Phasen (Entwurf, nicht umgesetzt)

```mermaid
erDiagram
  service_order ||--o{ stock_movement : verbraucht
  business_partner ||--o{ contract : hat
  contract ||--o{ contract_version : Versionen
  contract ||--o{ contract_ledger_entry : Guthabenjournal
  sales_document ||--o{ sales_item : hat
  document_flow }o--|| sales_document : verknuepft
  sales_document ||--o| invoice : fakturiert
  invoice ||--o{ open_item : begruendet
```
