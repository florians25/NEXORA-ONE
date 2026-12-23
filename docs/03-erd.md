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

## Zielmodell der nächsten Phasen (Entwurf, nicht umgesetzt)

```mermaid
erDiagram
  business_partner ||--o{ task : meldet
  task ||--o| incident : ist
  task ||--o| service_request : ist
  task ||--o{ task_message : hat
  task ||--o{ sla_clock : misst
  business_partner ||--o{ configuration_item : besitzt
  configuration_item }o--o{ configuration_item : haengt_ab_von
  task ||--o{ service_order : erzeugt
  service_order ||--o{ time_entry : enthaelt
  service_order ||--o{ stock_movement : verbraucht
  business_partner ||--o{ contract : hat
  contract ||--o{ contract_version : Versionen
  contract ||--o{ contract_ledger_entry : Guthabenjournal
  sales_document ||--o{ sales_item : hat
  document_flow }o--|| sales_document : verknuepft
  sales_document ||--o| invoice : fakturiert
  invoice ||--o{ open_item : begruendet
```
