# Datenmodell

Alle Tabellen nach Bereichen, Stand Migration `0023`. Eine Nummer `0022` gibt es nicht. Fachtabellen tragen `tenant_id`, Row Level Security, zusammengesetzte Fremdschlüssel und Audit-Trigger; `isolation.test.ts` prüft das für jede Tabelle mit Mandantenbezug. Die Diagramme zeigen nur die tragenden Beziehungen, Einzelheiten stehen in den [Moduldokumenten](module/).

## Überblick

```mermaid
flowchart LR
  L[Lead und Chance] --> Q[Angebot] --> K[Kundenauftrag]
  T[Ticket] --> O[Serviceauftrag]
  K --> O
  K --> P[Projekt]
  K --> LI[Lieferung]
  T --> R[Reparatur]
  RV[Rahmenvereinbarung] -->|Abruf| B
  LF[Lieferantenanfrage] --> B[Bestellung] --> W[Wareneingang] --> LA[Lagerbewegung]
  LA --> LI
  LI --> G[Kundengerät]
  O --> F[Fakturavorrat]
  P --> F
  LI --> F
  R --> F
  V[Vertrag] --> F
  F --> RE[Rechnung] --> OP[Offener Posten] --> Z[Zahlung]
  RE --> J[Journal]
```

## Stammdaten und Zugang (0001, 0016)

```mermaid
erDiagram
  tenant ||--o{ business_partner : hat
  business_partner ||--o{ site : hat
  business_partner ||--o{ contact : hat
  app_user ||--o{ membership : gehoert_zu
  tenant ||--o{ membership : hat
  business_partner |o--o{ membership : externer_Zugang
  membership ||--o{ membership_role : hat
  role ||--o{ membership_role : in
  app_user ||--o{ app_session : hat
  app_user ||--o{ passkey : hat
```

- Stammdaten: `tenant`, `number_range`, `payment_term`, `business_partner`, `site`, `contact`, `user_shortcut` (Favoriten und Verlauf; ohne Fremdschlüssel auf den Datensatz, weil er je Art in einer anderen Tabelle steht), `audit_event`
- Zugang: `app_user`, `membership`, `role`, `membership_role`, `app_session`, `auth_token`, `recovery_code`, `login_failure`
- Betrieb (0030): `worker_pulse` (ohne Mandant), `system_alert`, `data_retention`, `data_retention_run`, `erasure_replay`
- Sicherheit: `security_policy`, `mfa_role`, `tenant_feature`, `sso_provider`, `sso_domain`, `sso_flow`, `user_identity`, `passkey`, `auth_challenge`, `known_device`, `app_grant`, `app_refresh`, `oauth_request`

Ein Benutzerkonto gilt global. `membership.partner_id` macht die Mitgliedschaft extern und bindet sie dauerhaft an genau einen Kunden. Geschäftspartner werden archiviert, nicht gelöscht.

## Service und Geräte (0002, 0003, 0006, 0014)

```mermaid
erDiagram
  business_partner ||--o{ task : meldet
  task ||--o| incident : ist
  task ||--o| service_request : ist
  task ||--o{ task_message : hat
  task ||--o{ sla_clock : misst
  sla_policy ||--o{ sla_clock : bestimmt
  task ||--o{ task_ci : betrifft
  configuration_item ||--o{ task_ci : in
  configuration_item ||--o{ ci_relation : haengt_ab_von
  catalog_service ||--o{ catalog_order : bestellt
  catalog_order ||--|| task : fuehrt_zu
  kb_article ||--o{ kb_version : Fassungen
```

- Tickets: `task`, `incident`, `service_request`, `ticket_category`, `task_message`, `sla_policy`, `sla_clock`, `ticket_queue`, `ticket_queue_member`, `ticket_state` (0066), `ola_clock` (0062), `ticket_tag`, `task_tag`, `task_relation`, `task_step`, `step_template`, `reply_template`, `assignment_rule`, `assignment_log`, `ticket_rating`
- Probleme, Changes, Störungen: `itsm_settings`, `problem`, `change_template`, `change_request`, `maintenance_window`, `major_incident`, `itsm_link`, `itsm_journal`, `status_component`, `status_event`, `status_event_scope`, `status_event_update`, `status_subscription`, `status_group`, `status_template`, `status_subscriber` (0095); öffentliche Statusseite: Adresse als Prüfsumme in `itsm_settings` (0061)
- Geräte und Lizenzen: `configuration_item` (ohne Kunde = eigenes Gerät, 0055), `ci_relation`, `task_ci`, `ci_template`, `license`, `license_assignment`, `event_source`, `event_alert`, `event_delivery`, Geräteabgleich: `device_source`, `device_link` (0068), Telefonanlage: `telephony_source`, `telephony_extension`, `live_call` (nur laufende Gespräche)
- Wissen und Katalog: `kb_category`, `kb_article`, `kb_version`, `kb_publication`, `kb_audience`, `kb_feedback`, `task_article`, `catalog_category`, `catalog_service`, `catalog_audience`, `catalog_order`, `fulfillment_task`

## Kommunikation, Import, Oberfläche (0004, 0005, 0008, 0023)

- `job` (mit `trace`: Vorgangskennung des Auslösers, 0063), `mail_settings`, `mail_oauth`, `mail_oauth_token`, `mail_cursor`, `mail_template`, `mail_outbound`, `mail_inbound`, `mail_undeliverable`, `notice_settings`, `appointment_notice`, `ci_reminder`, `notification`, `notification_preference`, `escalation_step`, `escalation_event`, `attachment`
- `import_run`, `import_row`, `import_withdrawal`, `saved_view`, `user_preference`
- App: `mobile_operation`, `push_device`

## Einsatz, Zeiten und Projekte (0007, 0018)

```mermaid
erDiagram
  task |o--o{ service_order : erzeugt
  maintenance_plan |o--o{ service_order : erzeugt
  service_order ||--o{ service_order_position : Positionen
  service_order ||--o{ appointment : Termine
  appointment ||--o{ appointment_technician : Team
  service_order |o--o{ time_entry : enthaelt
  time_entry ||--o{ time_segment : Rohzeit
  service_order ||--o{ service_report : Nachweis
  project ||--o{ project_item : Plan
  project |o--o{ time_entry : enthaelt
  project ||--o{ project_billing : Raten
```

- Aufträge: `service_order`, `service_order_item`, `service_order_ci`, `service_order_qualification`, `service_order_position`, `checklist_template`, `maintenance_plan`, `appointment`, `appointment_technician`, `service_report`, `service_report_confirmation`
- Briefpapier: `paper_text` (0065, eigene Texte je Belegart), `letterhead` (0035), höchstens eine Zeile je Mandant
- Personal und Zeiten: `qualification`, `user_qualification`, `work_schedule`, `absence`, `activity_type`, `time_settings`, `time_entry`, `time_segment`, `time_operation`; `activity_type` und `time_entry` verweisen seit 0059 auf `product` (beim Erfassen gestempelt)
- Arbeitszeit (0053): `worktime_shift` (geltender Stand), `worktime_stamp` (Rohstempel), `worktime_correction`, `worktime_month_event`, `worktime_person`, `worktime_payout` (0058), `worktime_reduction` (0085), `worktime_rule` (Grenzwerte mit Gültigkeit und Quelle); ohne Bezug zu `time_entry`
- Projekte: `project`, `project_member`, `project_item`, `project_dependency`, `project_link`, `internal_rate`, `project_budget`, `project_cost`, `project_commitment`, `project_risk`, `project_issue`, `project_change`, `project_acceptance`, `project_report`, `project_billing`

## Vertrieb und gemeinsame Belege (0009, 0010)

```mermaid
erDiagram
  sales_lead |o--o| opportunity : wird_zu
  opportunity |o--o{ sales_document : fuehrt_zu
  sales_document ||--o{ sales_item : Positionen
  sales_document ||--o{ quote_decision : Entscheidung
  sales_item ||--o{ sales_transfer : uebergeben
  sales_transfer |o--o| billable_item : in_den_Vorrat
  product ||--o{ sales_item : verkauft
  product ||--o{ product_price : kostet
```

- Gemeinsam: `cost_center`, `product_group`, `product`, `sales_document`, `sales_item`, `document_flow`, `billable_item`, `supplier_invoice`, `supplier_invoice_item`; Sicht `sales_item_progress` (0015)
- Vertrieb: `product_component`, `product_import`, `price_list`, `product_price`, `customer_segment`, `partner_segment`, `partner_sales`, `pipeline_stage`, `opportunity`, `sales_lead`, `crm_activity`, `sales_file`, `quote_decision`, `sales_transfer`

## Einkauf und Lager (0011)

```mermaid
erDiagram
  purchase_request }o--o| purchase_order : deckt
  purchase_order ||--o{ purchase_order_item : Positionen
  purchase_order ||--o{ goods_receipt : geliefert
  goods_receipt ||--o{ goods_receipt_item : Positionen
  stock_location ||--o{ stock_movement : von_nach
  stock_serial |o--o{ stock_movement : bewegt
  sales_document ||--o{ delivery : beliefert
  delivery ||--o{ delivery_item : Positionen
  stock_serial ||--o{ serial_asset : wird
  configuration_item ||--o{ serial_asset : ist
```

- Einkauf: `supply_mail`, `supply_reply` (0086, Antworten der Lieferanten, unveränderlich), `supply_reply_file` (0086), `supply_settings`, `product_supplier`, `product_supplier_price`, `product_planning`, `purchase_request`, `purchase_order`, `purchase_order_item`, `goods_receipt`, `goods_receipt_item`, `supplier_link` (0054), `supplier_invoice_file`, `supply_pdf`, `supply_operation`
- Lager: `stock_location`, `stock_batch`, `stock_serial`, `stock_movement`, `stock_balance`, `stock_document`, `stock_reservation`, `stock_count`, `stock_count_item`, `serial_asset`
- Lieferung: `delivery`, `delivery_item`, `delivery_item_serial`, `delivery_handover`
- Reklamation: `claim`, `claim_item`, `claim_item_serial`, `claim_event` (0102, Verlauf unveränderlich)

## Verträge (0013)

```mermaid
erDiagram
  business_partner ||--o{ contract : hat
  contract ||--o{ contract_item : Positionen
  contract_item ||--o{ contract_item_version : Stichtage
  contract ||--o{ contract_account : Kontingente
  contract_account ||--o{ contract_entry : Journal
  contract ||--o{ contract_coverage : deckt
  billing_run ||--o{ billing_run_line : Zeilen
  contract ||--o{ billing_run_line : abgerechnet
  supplier_invoice_item ||--o{ cost_allocation : aufgeteilt
  cost_allocation ||--o{ cost_allocation_line : Ziele
```

`contract`, `contract_version`, `contract_pause`, `contract_item`, `contract_item_version`, `contract_ci`, `contract_coverage`, `contract_account`, `contract_entry`, `contract_booking`, `billing_run`, `billing_run_line`, `hourly_rate`, `surcharge_rule`, `position_price`, `service_settlement`, `cost_allocation`, `cost_allocation_line`

## Finanzen (0012)

```mermaid
erDiagram
  invoice ||--o{ invoice_item : Positionen
  billable_item |o--o{ invoice_item : berechnet
  invoice ||--o{ invoice_tax : Steuer
  invoice ||--o| invoice_seal : Siegel
  invoice ||--o| open_item : begruendet
  supplier_invoice ||--o| open_item : begruendet
  payment ||--o{ payment_allocation : verteilt
  open_item ||--o{ payment_allocation : gleicht_aus
  bank_statement ||--o{ bank_transaction : Umsaetze
  journal_entry ||--o{ journal_line : Zeilen
```

- Einstellungen: `finance_settings`, `tax_period`, `finance_release`, `bank_account`, `base_rate`, `dunning_level`, `partner_finance`, `partner_bank_account`, `sepa_mandate`
- Rechnung und E-Rechnung: `invoice`, `invoice_item`, `invoice_tax`, `invoice_deduction`, `invoice_seal`, `finance_file`, `einvoice_inbound`, `einvoice_check`, `mail_file`
- Zahlung und Mahnung: `open_item`, `bank_statement`, `bank_transaction`, `payment`, `payment_allocation`, `payment_run`, `payment_run_item`, `dunning_run`, `dunning_notice`, `dunning_notice_item`
- Buchführung: `ledger_account`, `posting_period`, `journal_entry`, `journal_line`, `receipt`, `receipt_entry`, `expense_refund`, `expense_refund_item` (0056)
- Prüfnachweise: `vat_check` (0052)

## Kasse (0100)

`cash_register` → `cash_shift` (Kassentag) → `cash_receipt` → `cash_receipt_line` und `cash_receipt_payment`. Ein Beleg nennt Rechnung (`invoice`), Kunde und bei Storno den aufgehobenen Beleg; `payment.cash_receipt_id` führt zurück. Belege und abgeschlossene Kassentage sind unveränderlich.

## Werkstatt und Wartung (0017)

```mermaid
erDiagram
  configuration_item |o--o{ repair_order : wird_repariert
  repair_order ||--o{ repair_estimate : Voranschlag
  repair_estimate ||--o| repair_estimate_decision : Entscheidung
  repair_estimate ||--o{ estimate_overrun : "Mehraufwand"
  repair_order ||--o{ repair_part : Teile
  repair_order ||--o{ repair_check : Pruefung
  repair_order ||--o{ repair_rma : Hersteller
  repair_order ||--o{ repair_handover : Rueckgabe
  maintenance_plan ||--o{ maintenance_event : Verlauf
  service_order ||--o| maintenance_protocol : Protokoll
```

- Reparatur: `repair_settings`, `repair_fault_code`, `repair_order`, `repair_event`, `repair_check`, `repair_labor`, `repair_part`, `repair_old_part`, `repair_charge`, `repair_estimate`, `repair_estimate_item`, `repair_estimate_decision`, `estimate_overrun` (Voranschlag der Werkstatt oder des Vertriebs), `repair_rma`, `repair_loan`, `repair_exchange`, `repair_erasure`, `repair_handover`, `repair_file`, `repair_paper`
- Ersatzteile und Wartung: `spare_part`, `spare_part_model`, `spare_part_alternative`, `maintenance_plan_part`, `maintenance_plan_qualification` (0062), `asset_meter_reading`, `maintenance_event`, `maintenance_protocol`

## Abläufe, Dokumente, Controlling (0019, 0020, 0021)

- Abläufe: `workflow`, `workflow_version`, `workflow_run`, `workflow_run_step`, `workflow_endpoint`, `workflow_delivery`, `approval_policy`, `approval_stage`, `approval_request`, `approval_request_stage`, `approval_decision`, `approval_delegate`, `staff_manager`
- Eigene Felder und KI: `custom_field`, `custom_field_version`, `custom_value`, `ai_settings`, `ai_request`
- Dokumente: `doc_class`, `doc_retention_rule`, `doc_record`, `doc_version`, `doc_history`, `doc_link`, `doc_index`, `doc_hold`, `doc_deletion_run`, `doc_deletion_item`, `doc_chain_state`, `doc_seal`, `doc_integrity_run`, `doc_export`
- Datenschutz: `doc_processor`, `doc_processing`, `doc_processing_processor`, `doc_paper`, `doc_request`, `doc_incident`, `doc_case_event`, `doc_consent`
- Controlling: `ctl_settings`, `ctl_recurring_cost`, `ctl_plan`, `ctl_plan_value`, `ctl_report`, `ctl_report_schedule`, `ctl_report_recipient`, `ctl_report_file`; `ctl_recurring_cost` nennt seit 0059 Kostenart, Vorsteuer und Lieferant (`business_partner`); Kennzahlen rechnet die Sicht `ctl_fact` aus den Belegen, sie speichert nichts
