/**
 * Entscheidung je Tabelle, was beim Zusammenführen zweier Geschäftspartner mit ihren Zeilen geschieht.
 * partner-merge.test.ts vergleicht die Liste mit dem Datenbankkatalog: eine neue Tabelle mit Partnerbezug fällt dort auf.
 *
 * Zeilen, die über Fremdschlüssel zusammenhängen, bleiben immer zusammen: Hängt ein Ticket an einem festgeschriebenen
 * Leistungsnachweis, bleibt auch das Ticket. Bleibt dadurch etwas Laufendes zurück (`open`), lehnt der Server ab.
 */
export interface MergeRule {
  /** Spalten, die auf den Geschäftspartner zeigen */
  refs: readonly string[];
  /** `x`: Zeilen, die unverändert bleiben, weil sie festgeschrieben sind; true = alle */
  fixed?: string | true;
  /** `x`: noch nicht erledigt; darf nicht beim stillgelegten Partner zurückbleiben */
  open?: string;
  /** Weitere Spalten eines eindeutigen Schlüssels: gibt es die Angabe beim Ziel schon, gilt die des Ziels */
  unique?: readonly string[];
  /** Für Kundenzugänge sichtbar (Bedingung über `x`); zählt in der Vorschau zu den Auswirkungen auf Zugänge */
  portal?: string | true;
}

const P = ["partner_id"] as const, S = ["supplier_id"] as const;
/** Teil eines Vorgangs, der mit ihm geht oder bleibt */
const PART: MergeRule = { refs: P };
const EVIDENCE: MergeRule = { refs: P, fixed: true };
const orderDone = "x.status IN ('completed', 'closed', 'cancelled')";

export const MERGE_RULES: Readonly<Record<string, MergeRule>> = {
  // Kundenakte
  site: { refs: P, portal: true },
  contact: { refs: P, portal: true },
  partner_segment: { refs: P, unique: ["segment_id"] },
  partner_sales: { refs: P, unique: [] },
  partner_finance: { refs: P, unique: [] },
  vat_check: EVIDENCE,
  partner_bank_account: { refs: P, unique: ["iban"] },
  opportunity: { refs: P, open: "x.closed_at IS NULL" },
  sales_lead: { refs: P, fixed: "x.status = 'converted'" },
  crm_activity: PART,

  // Tickets samt Verlauf
  task: { refs: P, open: "x.status NOT IN ('closed', 'rejected', 'cancelled')", portal: true },
  incident: PART, service_request: PART, task_message: PART, attachment: PART, sla_clock: PART, ola_clock: PART, task_ci: PART, task_material: PART, task_article: PART, task_tag: PART, task_step: PART,
  assignment_log: PART, ticket_rating: PART, ticket_schedule: PART, ai_request: PART, mail_outbound: PART, mail_inbound: PART,
  // Bestellungen aus dem Servicekatalog sind mit Preis und Antworten festgeschrieben
  catalog_order: EVIDENCE, fulfillment_task: PART,
  assignment_rule: PART,
  service_call: PART, follow_up: PART, task_watcher: PART, task_contact: PART, task_presence: PART, task_approval: PART, task_external: PART, task_outbox: PART, task_escalation: PART, task_pin: PART,

  // Geräte und Lizenzen
  configuration_item: { refs: P, open: "x.present", portal: true },
  ci_relation: PART, asset_meter_reading: PART, serial_asset: PART, license: { refs: P, open: "x.active" }, license_assignment: PART,
  // Inventar: Verlauf und Protokolle folgen dem Gerät, ihr Inhalt samt PDF bleibt; eine laufende Inventur wird zuerst beendet
  ci_lifecycle: PART, ci_holder: PART, ci_protocol: PART, ci_protocol_item: PART,
  ci_count: { refs: P, fixed: "x.status = 'open'", open: "x.status = 'open'" }, ci_count_item: PART,
  event_source: PART, event_alert: PART, device_source: PART, device_link: PART,
  maintenance_window: PART, maintenance_plan: { refs: P, open: "x.active" }, maintenance_protocol: EVIDENCE,
  monitor: PART, status_component: PART, status_event_scope: { refs: P, unique: ["event_id", "component_id"], portal: true },
  // Zeilen des Partnerimports belegen, woraus dieser Partner entstand; Zeilen des Geräteimports folgen dem Gerät
  import_row: { refs: P, fixed: "x.ci_id IS NULL" },

  // Wissen und Katalog: wem etwas freigegeben ist
  kb_audience: { refs: P, unique: ["article_id"], portal: true }, kb_feedback: PART,
  catalog_audience: { refs: P, unique: ["service_id"], portal: true },

  // Serviceaufträge und Zeiten
  service_order: { refs: P, fixed: orderDone, open: `NOT (${orderDone})`, portal: true },
  service_order_note: PART, service_order_ci: PART, service_order_item: PART, service_order_position: PART, service_order_qualification: PART, appointment: PART, appointment_technician: PART,
  service_report: EVIDENCE, service_report_confirmation: EVIDENCE, time_entry: PART, time_sheet: EVIDENCE, time_sheet_line: PART,

  // Werkstatt
  repair_order: {
    refs: P, portal: true, open: "x.status NOT IN ('closed', 'cancelled')",
    fixed: "x.status IN ('ready', 'handed_over', 'closed', 'cancelled') OR EXISTS (SELECT 1 FROM repair_paper e WHERE e.order_id = x.id) OR EXISTS (SELECT 1 FROM repair_estimate e WHERE e.order_id = x.id)",
  },
  repair_labor: PART, repair_exchange: EVIDENCE,
  repair_charge: { refs: S, fixed: "EXISTS (SELECT 1 FROM repair_order e WHERE e.id = x.order_id AND e.status IN ('ready', 'handed_over', 'closed', 'cancelled'))" },
  repair_rma: { refs: S, fixed: "x.status IN ('closed', 'rejected', 'cancelled')", open: "x.status NOT IN ('closed', 'rejected', 'cancelled')" },

  // Projekte
  project: { refs: P, portal: "x.portal_visible", open: "x.status IN ('draft', 'active', 'on_hold')", fixed: "x.status IN ('completed', 'cancelled') OR EXISTS (SELECT 1 FROM project_acceptance e WHERE e.project_id = x.id)" },
  project_billing: PART, project_link: PART,

  // Angebote und Aufträge: ihr Kunde steht ab dem Anlegen fest (NX101)
  sales_document: { refs: P, fixed: true, open: "x.status IN ('draft', 'sent', 'open')", portal: "x.kind = 'order' OR x.status <> 'draft'" },
  // Den Lieferanten einer Position löst der Einkauf beim Bestellen auf den führenden auf
  sales_item: { refs: ["partner_id", "supplier_id"], fixed: true }, sales_file: EVIDENCE, sales_transfer: EVIDENCE, quote_decision: EVIDENCE,
  product_price: { refs: P, unique: ["product_id", "price_list_id", "min_quantity", "valid_from"] },
  hourly_rate: { refs: P, unique: ["activity_type_id", "contract_id", "qualification_id", "valid_from"] },
  position_price: { refs: P, unique: ["kind", "contract_id", "valid_from"] },

  // Verträge
  contract: { refs: P, fixed: "x.status <> 'draft'", open: "x.status IN ('draft', 'active', 'paused', 'terminated')", portal: "x.status <> 'draft'" },
  contract_account: PART, contract_booking: PART, contract_ci: PART, contract_coverage: PART, contract_pause: PART,
  contract_item: { refs: ["partner_id", "supplier_id"] },
  contract_item_version: EVIDENCE, contract_version: EVIDENCE, contract_entry: EVIDENCE,
  billing_run: { refs: P, fixed: true, open: "x.status IN ('preview', 'approved', 'running')" }, billing_run_line: EVIDENCE,
  service_settlement: PART,
  cost_allocation_line: { refs: P, fixed: "EXISTS (SELECT 1 FROM cost_allocation e WHERE e.id = x.allocation_id AND e.status <> 'draft')" },

  // Rechnungen und Buchhaltung
  billable_item: { refs: P, fixed: "x.status IN ('drafted', 'invoiced')", open: "x.status IN ('open', 'blocked', 'drafted')" },
  invoice: { refs: P, fixed: true, open: "x.status = 'draft'", portal: "x.status = 'issued'" }, invoice_item: EVIDENCE,
  open_item: { refs: P, fixed: true, open: "x.open_amount <> 0" },
  payment: { refs: P, fixed: true, open: "x.kind <> 'clearing' AND x.allocated_amount <> x.amount" },
  payment_run_item: { refs: P, fixed: true, open: "EXISTS (SELECT 1 FROM payment_run e WHERE e.id = x.run_id AND e.status = 'draft')" },
  dunning_notice: { refs: P, fixed: true, open: "EXISTS (SELECT 1 FROM dunning_run e WHERE e.id = x.run_id AND e.status = 'proposed')" },
  journal_line: EVIDENCE, posting_template_line: PART,
  cash_receipt: EVIDENCE, cash_slip: EVIDENCE,
  // Ein Lastschriftmandat hat der Kunde für genau diese Angaben erteilt
  sepa_mandate: { refs: P, fixed: true, open: "x.status = 'active'" },

  // Einkauf und Lager
  product_supplier: { refs: S, unique: ["product_id"] },
  supplier_inquiry_supplier: { refs: S, fixed: "EXISTS (SELECT 1 FROM supplier_inquiry q WHERE q.id = x.inquiry_id AND q.status IN ('ordered', 'cancelled'))", open: "EXISTS (SELECT 1 FROM supplier_inquiry q WHERE q.id = x.inquiry_id AND q.status IN ('draft', 'open'))", unique: ["inquiry_id"] },
  supply_mail: { refs: S, fixed: true }, supply_reply: { refs: S, fixed: true },
  ctl_recurring_cost: { refs: S },
  purchase_agreement: { refs: S, fixed: "x.status <> 'draft'", open: "x.status IN ('draft', 'active')" },
  purchase_order: { refs: ["supplier_id", "ship_partner_id"], fixed: "x.status <> 'draft'", open: "x.status IN ('draft', 'approval', 'approved', 'ordered')" },
  purchase_request: { refs: S, fixed: "x.status <> 'open'", open: "x.status = 'open'" },
  supplier_invoice: { refs: S, fixed: "x.status IN ('approved', 'rejected', 'cancelled')", open: "x.status IN ('received', 'review')", unique: ["supplier_number"] },
  einvoice_inbound: { refs: S, fixed: "x.status <> 'new'", open: "x.status = 'new'" },
  stock_reservation: PART,
  delivery: { refs: P, fixed: "x.status IN ('posted', 'cancelled')", open: "x.status IN ('draft', 'picked')", portal: "x.status = 'posted'" },
  delivery_item: PART, delivery_item_serial: PART, delivery_handover: EVIDENCE,
  // hängt an Lieferung oder Bestellung, deren Partner feststeht; eine laufende wird zuerst abgeschlossen
  claim: { refs: P, fixed: true, open: "x.status NOT IN ('done', 'cancelled')" },
  // folgen dem Kundenauftrag, dessen Kunde feststeht
  delivery_closure: EVIDENCE, delivery_rule: EVIDENCE,
  // Der Bestand folgt den Buchungen; Eigentum des Kunden im Lager wird zuerst zurückgegeben
  stock_movement: { refs: ["partner_id", "owner_id"], fixed: true },
  stock_balance: { refs: ["owner_id"], fixed: true, open: "x.quantity <> 0" },
  stock_serial: { refs: ["partner_id", "owner_id"], fixed: true, open: "x.owner_id IS NOT NULL AND x.location_id IS NOT NULL" },
  stock_count_item: { refs: ["owner_id"], fixed: true, open: "EXISTS (SELECT 1 FROM stock_count e WHERE e.id = x.count_id AND e.status = 'open')" },

  // Dokumente und Datenschutz: nach Freigabe oder Verknüpfung steht der Kunde fest (NX205)
  doc_record: { refs: P, portal: "x.visibility = 'customer'", fixed: "x.released_at IS NOT NULL OR EXISTS (SELECT 1 FROM doc_link e WHERE e.document_id = x.id)" },
  doc_hold: { refs: P, fixed: true, open: "x.released_at IS NULL" },
  doc_consent: EVIDENCE,
  erasure_replay: { refs: ["person_partner_id"], fixed: true },
  doc_request: { refs: ["person_partner_id"], fixed: true, open: "x.status = 'open'" },
};

/** Partnerbezüge mit eigenem Weg; ebenfalls Teil der geprüften Liste. */
export const MERGE_SPECIAL: Readonly<Record<string, readonly string[]>> = {
  membership: P, // Kundenzugänge: Entscheidung je Zugang, siehe merge.ts
  audit_event: P, // Protokoll bleibt unverändert
  business_partner: ["merged_into_id"], // früher Zusammengeführtes zeigt weiter auf den aufgegebenen Partner und von dort auf das Ziel
  partner_merge: ["source_id", "target_id"],
  partner_distinct: ["first_id", "second_id"],
};

/** Verweise ohne Fremdschlüssel: Kennung in diesen Spalten verbindet Zeilen ebenso. */
export const LOOSE_LINKS: Readonly<Record<string, readonly string[]>> = { billable_item: ["source_id", "reference_id"], invoice: ["reference_id"], service_settlement: ["source_id"] };
