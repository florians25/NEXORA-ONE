-- Werkstatt und Wartung: Reparaturaufträge mit Voranschlag, Teilen, RMA und Übergabe; Wartungspläne nach Kalender oder Zählerstand.
-- Alle Tabellen sind intern. Kunden lesen und entscheiden nur über die Portal-Endpunkte mit fester Spaltenliste.

-- ── Grundeinstellungen und Stammdaten ──
CREATE TABLE repair_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  diagnosis_fee numeric(14,2) NOT NULL DEFAULT 0 CHECK (diagnosis_fee >= 0),
  -- Stundensatz der Werkstatt; NULL = noch nicht festgelegt, dann bleibt Arbeitszeit im Fakturavorrat gesperrt
  labor_rate numeric(14,4) CHECK (labor_rate >= 0),
  -- eigene Kosten je Stunde, nie für Kunden
  labor_cost_rate numeric(14,4) CHECK (labor_cost_rate >= 0),
  estimate_valid_days integer NOT NULL DEFAULT 14 CHECK (estimate_valid_days BETWEEN 1 AND 180),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id)
);
CREATE TABLE repair_fault_code (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  code text NOT NULL CHECK (length(trim(code)) BETWEEN 1 AND 20),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code)
);
-- Ersatzteil = lagergeführter Artikel mit passenden Modellen und Alternativen
CREATE TABLE spare_part (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  product_id uuid NOT NULL,
  category text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  -- Pfand auf das Altteil beim Hersteller
  deposit_amount numeric(14,2) CHECK (deposit_amount >= 0),
  return_required boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, product_id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id)
);
CREATE TABLE spare_part_model (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  spare_part_id uuid NOT NULL,
  manufacturer text NOT NULL CHECK (length(trim(manufacturer)) BETWEEN 1 AND 100),
  model text NOT NULL CHECK (length(trim(model)) BETWEEN 1 AND 100),
  -- Stückzahl je Gerät (Stückliste)
  quantity numeric(14,3) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, spare_part_id) REFERENCES spare_part (tenant_id, id)
);
CREATE UNIQUE INDEX spare_part_model_unique ON spare_part_model (tenant_id, spare_part_id, lower(trim(manufacturer)), lower(trim(model)));
CREATE INDEX spare_part_model_lookup ON spare_part_model (tenant_id, lower(trim(manufacturer)), lower(trim(model)));
CREATE TABLE spare_part_alternative (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  spare_part_id uuid NOT NULL,
  alternative_id uuid NOT NULL,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, spare_part_id, alternative_id),
  CHECK (spare_part_id <> alternative_id),
  FOREIGN KEY (tenant_id, spare_part_id) REFERENCES spare_part (tenant_id, id),
  FOREIGN KEY (tenant_id, alternative_id) REFERENCES spare_part (tenant_id, id)
);

-- ── Reparaturauftrag ──
CREATE TABLE repair_order (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  partner_id uuid NOT NULL,
  site_id uuid,
  contact_id uuid,
  task_id uuid,
  ci_id uuid,
  contract_id uuid,
  -- Wartung, aus der die Folgereparatur entstand
  service_order_id uuid,
  device_name text NOT NULL CHECK (length(trim(device_name)) BETWEEN 1 AND 200),
  manufacturer text NOT NULL DEFAULT '',
  model text NOT NULL DEFAULT '',
  serial_number text NOT NULL DEFAULT '',
  serial_missing_reason text NOT NULL DEFAULT '',
  -- abweichender Eigentümer, z. B. Leasinggeber
  owner_name text NOT NULL DEFAULT '',
  symptom text NOT NULL DEFAULT '',
  accessories text NOT NULL DEFAULT '',
  condition text NOT NULL DEFAULT '',
  backup_duty text CHECK (backup_duty IN ('customer', 'provider', 'not_needed')),
  access_duty text CHECK (access_duty IN ('not_needed', 'customer_present', 'on_request', 'vault')),
  -- Verweis auf den Passwort-Tresor, niemals das Geheimnis selbst
  vault_reference text NOT NULL DEFAULT '',
  internal_note text NOT NULL DEFAULT '',
  priority smallint NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 4),
  assignee_id uuid,
  storage_place text NOT NULL DEFAULT '',
  received_at timestamptz,
  desired_on date,
  promised_on date,
  status text NOT NULL DEFAULT 'registered' CHECK (status IN ('registered', 'received', 'diagnosis', 'waiting_approval', 'parts', 'in_repair', 'external', 'quality', 'ready', 'handed_over', 'closed', 'cancelled')),
  outcome text CHECK (outcome IN ('repaired', 'no_fault', 'not_repairable', 'declined')),
  fault_code_id uuid,
  diagnosis text NOT NULL DEFAULT '',
  work_summary text NOT NULL DEFAULT '',
  billing text NOT NULL DEFAULT 'effort' CHECK (billing IN ('effort', 'flat', 'warranty', 'contract', 'goodwill')),
  billing_reason text NOT NULL DEFAULT '',
  flat_price numeric(14,2) CHECK (flat_price >= 0),
  diagnosis_fee numeric(14,2) NOT NULL DEFAULT 0 CHECK (diagnosis_fee >= 0),
  -- Gebühr entfällt, wenn repariert wird
  fee_credited boolean NOT NULL DEFAULT true,
  -- vom Kunden vorab freigegebener Nettobetrag ohne Voranschlag
  budget_limit numeric(14,2) CHECK (budget_limit >= 0),
  -- zählt Abrechnungen nach Wiederöffnung
  billing_generation integer NOT NULL DEFAULT 0,
  released_by_name text NOT NULL DEFAULT '',
  released_at timestamptz,
  finished_at timestamptz,
  closed_at timestamptz,
  -- Gerätestatus vor der Annahme, um ihn wiederherzustellen
  ci_status_before text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, id),
  UNIQUE (tenant_id, number),
  CHECK (billing <> 'flat' OR flat_price IS NOT NULL),
  CHECK (billing <> 'contract' OR contract_id IS NOT NULL),
  CHECK (billing <> 'goodwill' OR length(trim(billing_reason)) > 0),
  CHECK ((outcome IS NOT NULL) = (status IN ('ready', 'handed_over', 'closed'))),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, site_id) REFERENCES site (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, contact_id) REFERENCES contact (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, ci_id) REFERENCES configuration_item (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, contract_id) REFERENCES contract (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, service_order_id) REFERENCES service_order (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, fault_code_id) REFERENCES repair_fault_code (tenant_id, id)
);
CREATE INDEX repair_order_status_idx ON repair_order (tenant_id, status, promised_on);
CREATE INDEX repair_order_partner_idx ON repair_order (tenant_id, partner_id, created_at DESC);
CREATE INDEX repair_order_ci_idx ON repair_order (tenant_id, ci_id) WHERE ci_id IS NOT NULL;
-- ein Gerät liegt nicht zweimal gleichzeitig in der Werkstatt
CREATE UNIQUE INDEX repair_order_active_ci ON repair_order (tenant_id, ci_id) WHERE status NOT IN ('handed_over', 'closed', 'cancelled');

CREATE FUNCTION guard_repair_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('closed', 'cancelled') THEN RAISE EXCEPTION 'repair is closed' USING ERRCODE = 'NX171'; END IF;
  -- Nach dem Abschluss der Arbeit ändern sich nur noch Status, Ausgabe und interne Angaben
  IF OLD.status IN ('ready', 'handed_over') AND NEW.status <> 'in_repair'
     AND (OLD.billing, OLD.flat_price, OLD.diagnosis_fee, OLD.fee_credited, OLD.budget_limit, OLD.contract_id, OLD.partner_id, OLD.ci_id, OLD.symptom, OLD.condition, OLD.accessories, OLD.diagnosis, OLD.work_summary, OLD.outcome, OLD.fault_code_id, OLD.serial_number)
       IS DISTINCT FROM (NEW.billing, NEW.flat_price, NEW.diagnosis_fee, NEW.fee_credited, NEW.budget_limit, NEW.contract_id, NEW.partner_id, NEW.ci_id, NEW.symptom, NEW.condition, NEW.accessories, NEW.diagnosis, NEW.work_summary, NEW.outcome, NEW.fault_code_id, NEW.serial_number)
  THEN RAISE EXCEPTION 'repair is settled' USING ERRCODE = 'NX171'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER repair_order_guard BEFORE UPDATE ON repair_order FOR EACH ROW EXECUTE FUNCTION guard_repair_order();

-- Lückenloser Verlauf; der Status wird zusätzlich zum Audit fachlich lesbar festgehalten
CREATE TABLE repair_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  order_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('status', 'estimate', 'decision', 'part', 'exchange', 'rma', 'loan', 'erasure', 'handover')),
  from_status text,
  to_status text,
  note text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (tenant_id, order_id) REFERENCES repair_order (tenant_id, id)
);
CREATE INDEX repair_event_order_idx ON repair_event (tenant_id, order_id, created_at);

CREATE TABLE repair_check (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  order_id uuid NOT NULL,
  phase text NOT NULL DEFAULT 'diagnosis' CHECK (phase IN ('diagnosis', 'quality')),
  position integer NOT NULL DEFAULT 0,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 300),
  required boolean NOT NULL DEFAULT true,
  unit text NOT NULL DEFAULT '',
  min_value numeric(14,3),
  max_value numeric(14,3),
  measured numeric(14,3),
  result text NOT NULL DEFAULT 'open' CHECK (result IN ('open', 'passed', 'failed', 'not_applicable')),
  note text NOT NULL DEFAULT '',
  done_by_name text NOT NULL DEFAULT '',
  done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (min_value IS NULL OR max_value IS NULL OR min_value <= max_value),
  CHECK ((result = 'open') = (done_at IS NULL)),
  FOREIGN KEY (tenant_id, order_id) REFERENCES repair_order (tenant_id, id)
);
CREATE INDEX repair_check_order_idx ON repair_check (tenant_id, order_id, position);

CREATE TABLE repair_labor (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  order_id uuid NOT NULL,
  user_id uuid NOT NULL,
  kind text NOT NULL DEFAULT 'repair' CHECK (kind IN ('diagnosis', 'repair', 'quality')),
  description text NOT NULL DEFAULT '',
  work_on date NOT NULL,
  minutes integer NOT NULL CHECK (minutes BETWEEN 1 AND 1440),
  -- beim Erfassen festgehalten; spätere Preisänderungen wirken nicht zurück
  hourly_rate numeric(14,4) CHECK (hourly_rate >= 0),
  cost_rate numeric(14,4) CHECK (cost_rate >= 0),
  -- bereits über die Zeiterfassung abgerechnete Zeit; hier nur zur Auswertung
  time_entry_id uuid,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, time_entry_id),
  FOREIGN KEY (tenant_id, partner_id, order_id) REFERENCES repair_order (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, user_id, time_entry_id) REFERENCES time_entry (tenant_id, user_id, id)
);
CREATE INDEX repair_labor_order_idx ON repair_labor (tenant_id, order_id);

-- Geplantes Teil. Reserviert, entnommen und zurückgegeben ergibt sich allein aus dem Bestandsjournal.
CREATE TABLE repair_part (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  order_id uuid NOT NULL,
  product_id uuid NOT NULL,
  name text NOT NULL,
  unit text NOT NULL,
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit_price numeric(14,4) NOT NULL CHECK (unit_price >= 0),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, order_id, id),
  -- ein Artikel steht je Auftrag einmal; Reservierungen gelten je Auftrag und Artikel
  UNIQUE (tenant_id, order_id, product_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES repair_order (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id)
);
CREATE INDEX repair_part_product_idx ON repair_part (tenant_id, product_id);

CREATE TABLE repair_old_part (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  order_id uuid NOT NULL,
  part_id uuid,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  serial_number text NOT NULL DEFAULT '',
  condition text NOT NULL DEFAULT '',
  -- enthält Kundendaten: Entsorgung nur nach freigegebener Löschung
  has_data boolean NOT NULL DEFAULT false,
  disposition text NOT NULL CHECK (disposition IN ('customer', 'supplier', 'dispose', 'keep')),
  return_due_on date,
  deposit_amount numeric(14,2) CHECK (deposit_amount >= 0),
  settled_at timestamptz,
  settled_by_name text NOT NULL DEFAULT '',
  settled_note text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, order_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES repair_order (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id, part_id) REFERENCES repair_part (tenant_id, order_id, id)
);
CREATE INDEX repair_old_part_order_idx ON repair_old_part (tenant_id, order_id);

CREATE TABLE repair_rma (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  order_id uuid NOT NULL,
  supplier_id uuid NOT NULL,
  -- Vorgangsnummer des Herstellers; kommt oft erst mit der Genehmigung
  rma_number text NOT NULL DEFAULT '',
  item_name text NOT NULL CHECK (length(trim(item_name)) BETWEEN 1 AND 200),
  serial_number text NOT NULL DEFAULT '',
  reason text NOT NULL CHECK (length(trim(reason)) > 0),
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'shipped', 'at_supplier', 'returning', 'received', 'closed', 'rejected', 'cancelled')),
  -- Ersatz kommt vor der Rücksendung
  advance boolean NOT NULL DEFAULT false,
  return_due_on date,
  carrier text NOT NULL DEFAULT '',
  tracking_number text NOT NULL DEFAULT '',
  shipped_on date,
  expected_on date,
  received_on date,
  reaction text CHECK (reaction IN ('repaired', 'replaced', 'credited', 'rejected', 'quoted')),
  replacement_serial text NOT NULL DEFAULT '',
  -- Gutschrift des Lieferanten; Garantieersatz ist kein Umsatz
  credit_invoice_id uuid,
  cost_bearer text CHECK (cost_bearer IN ('supplier', 'own', 'customer')),
  cost_amount numeric(14,2) CHECK (cost_amount >= 0),
  cost_note text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (status <> 'closed' OR (reaction IS NOT NULL AND cost_bearer IS NOT NULL)),
  CHECK (reaction <> 'credited' OR status <> 'closed' OR credit_invoice_id IS NOT NULL),
  FOREIGN KEY (tenant_id, order_id) REFERENCES repair_order (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, credit_invoice_id) REFERENCES supplier_invoice (tenant_id, id)
);
CREATE INDEX repair_rma_order_idx ON repair_rma (tenant_id, order_id);

CREATE TABLE repair_charge (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  order_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('shipping', 'external', 'other')),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  charge_on date NOT NULL,
  amount numeric(14,2) NOT NULL CHECK (amount >= 0),
  cost_amount numeric(14,2) CHECK (cost_amount >= 0),
  supplier_id uuid,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, order_id) REFERENCES repair_order (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES business_partner (tenant_id, id)
);
CREATE INDEX repair_charge_order_idx ON repair_charge (tenant_id, order_id);

-- Leihgerät: ein eigenes, serienpflichtiges Exemplar; Ausgabe und Rückgabe sind Umlagerungen im Bestandsjournal
CREATE TABLE repair_loan (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  order_id uuid NOT NULL,
  serial_id uuid NOT NULL,
  condition_out text NOT NULL DEFAULT '',
  accessories text NOT NULL DEFAULT '',
  issued_on date NOT NULL,
  due_on date NOT NULL,
  returned_on date,
  condition_in text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (due_on >= issued_on),
  FOREIGN KEY (tenant_id, order_id) REFERENCES repair_order (tenant_id, id),
  FOREIGN KEY (tenant_id, serial_id) REFERENCES stock_serial (tenant_id, id)
);
CREATE UNIQUE INDEX repair_loan_active ON repair_loan (tenant_id, serial_id) WHERE returned_on IS NULL;
CREATE INDEX repair_loan_order_idx ON repair_loan (tenant_id, order_id);

CREATE TABLE repair_exchange (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  order_id uuid NOT NULL,
  old_ci_id uuid NOT NULL,
  new_ci_id uuid NOT NULL,
  old_serial text NOT NULL,
  new_serial text NOT NULL CHECK (length(trim(new_serial)) > 0),
  reason text NOT NULL CHECK (length(trim(reason)) > 0),
  -- Zustimmung des Kunden zum Tausch
  consent_by text NOT NULL CHECK (length(trim(consent_by)) > 0),
  data_migrated boolean NOT NULL DEFAULT false,
  contracts_moved integer NOT NULL DEFAULT 0,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, order_id),
  FOREIGN KEY (tenant_id, partner_id, order_id) REFERENCES repair_order (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, old_ci_id) REFERENCES configuration_item (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, new_ci_id) REFERENCES configuration_item (tenant_id, partner_id, id)
);

-- ── Voranschlag: jede Fassung ist unveränderlich ──
CREATE TABLE repair_estimate (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  order_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  status text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'accepted', 'rejected', 'superseded')),
  note text NOT NULL DEFAULT '',
  valid_until date NOT NULL,
  net_total numeric(14,2) NOT NULL,
  tax_total numeric(14,2) NOT NULL,
  gross_total numeric(14,2) NOT NULL,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, order_id, revision),
  FOREIGN KEY (tenant_id, order_id) REFERENCES repair_order (tenant_id, id)
);
CREATE UNIQUE INDEX repair_estimate_open ON repair_estimate (tenant_id, order_id) WHERE status = 'sent';
CREATE FUNCTION guard_repair_estimate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR (to_jsonb(OLD) - 'status') IS DISTINCT FROM (to_jsonb(NEW) - 'status')
     OR NOT (OLD.status = 'sent' OR (OLD.status IN ('accepted', 'rejected') AND NEW.status = 'superseded'))
  THEN RAISE EXCEPTION 'estimate is immutable' USING ERRCODE = 'NX172'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER repair_estimate_guard BEFORE UPDATE OR DELETE ON repair_estimate FOR EACH ROW EXECUTE FUNCTION guard_repair_estimate();
CREATE TABLE repair_estimate_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  estimate_id uuid NOT NULL,
  position integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('labor', 'part', 'flat', 'charge')),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit text NOT NULL,
  unit_price numeric(14,4) NOT NULL CHECK (unit_price >= 0),
  net_amount numeric(14,2) NOT NULL,
  tax_class text NOT NULL DEFAULT 'standard' CHECK (tax_class IN ('standard', 'reduced', 'exempt')),
  UNIQUE (tenant_id, estimate_id, position),
  FOREIGN KEY (tenant_id, estimate_id) REFERENCES repair_estimate (tenant_id, id)
);
CREATE TABLE repair_estimate_decision (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  estimate_id uuid NOT NULL,
  decision text NOT NULL CHECK (decision IN ('accept', 'reject')),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  note text NOT NULL DEFAULT '',
  channel text NOT NULL CHECK (channel IN ('portal', 'onsite', 'phone', 'written')),
  -- Prüfsumme des PDF, das der Entscheidung zugrunde lag
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, estimate_id),
  FOREIGN KEY (tenant_id, estimate_id) REFERENCES repair_estimate (tenant_id, id)
);

-- ── Datenlöschung und Entsorgung: nie ohne protokollierte Freigabe ──
CREATE TABLE repair_erasure (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  order_id uuid NOT NULL,
  old_part_id uuid,
  action text NOT NULL CHECK (action IN ('erase', 'dispose', 'erase_dispose')),
  subject text NOT NULL CHECK (length(trim(subject)) BETWEEN 1 AND 300),
  method text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'rejected', 'done', 'withdrawn')),
  decided_by text NOT NULL DEFAULT '',
  decided_channel text CHECK (decided_channel IN ('portal', 'onsite', 'written')),
  decided_note text NOT NULL DEFAULT '',
  decided_at timestamptz,
  executed_by_name text NOT NULL DEFAULT '',
  executed_at timestamptz,
  executed_note text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (status NOT IN ('approved', 'rejected', 'done') OR (decided_at IS NOT NULL AND length(trim(decided_by)) > 0 AND decided_channel IS NOT NULL)),
  CHECK ((status = 'done') = (executed_at IS NOT NULL)),
  FOREIGN KEY (tenant_id, order_id) REFERENCES repair_order (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id, old_part_id) REFERENCES repair_old_part (tenant_id, order_id, id)
);
CREATE INDEX repair_erasure_order_idx ON repair_erasure (tenant_id, order_id);
CREATE FUNCTION guard_repair_erasure() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'requested' THEN RAISE EXCEPTION 'erasure starts as request' USING ERRCODE = 'NX173'; END IF;
    RETURN NEW;
  END IF;
  IF NOT ((OLD.status = 'requested' AND NEW.status IN ('approved', 'rejected', 'withdrawn')) OR (OLD.status = 'approved' AND NEW.status IN ('done', 'withdrawn')))
     OR (OLD.action, OLD.subject, OLD.order_id, OLD.old_part_id) IS DISTINCT FROM (NEW.action, NEW.subject, NEW.order_id, NEW.old_part_id)
     OR (OLD.status = 'approved' AND (OLD.decided_by, OLD.decided_channel, OLD.decided_note, OLD.decided_at) IS DISTINCT FROM (NEW.decided_by, NEW.decided_channel, NEW.decided_note, NEW.decided_at))
  THEN RAISE EXCEPTION 'erasure needs approval' USING ERRCODE = 'NX173'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER repair_erasure_guard BEFORE INSERT OR UPDATE ON repair_erasure FOR EACH ROW EXECUTE FUNCTION guard_repair_erasure();
-- Datenträger verlassen das Haus zur Entsorgung erst nach durchgeführter Löschung oder Vernichtung
CREATE FUNCTION guard_old_part() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.settled_at IS NOT NULL THEN RAISE EXCEPTION 'old part is settled' USING ERRCODE = 'NX171'; END IF;
  IF NEW.settled_at IS NOT NULL AND NEW.has_data AND NEW.disposition <> 'customer'
     AND NOT EXISTS (SELECT 1 FROM repair_erasure e WHERE e.tenant_id = NEW.tenant_id AND e.old_part_id = NEW.id AND e.status = 'done')
  THEN RAISE EXCEPTION 'erasure needs approval' USING ERRCODE = 'NX173'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER repair_old_part_guard BEFORE UPDATE ON repair_old_part FOR EACH ROW EXECUTE FUNCTION guard_old_part();

CREATE TABLE repair_handover (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  order_id uuid NOT NULL,
  way text NOT NULL CHECK (way IN ('pickup', 'delivery', 'shipping', 'disposed')),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  handed_over_at timestamptz NOT NULL,
  accessories text NOT NULL DEFAULT '',
  tracking_number text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  signature bytea,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, order_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES repair_order (tenant_id, id)
);

CREATE TABLE repair_file (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  order_id uuid NOT NULL,
  phase text NOT NULL DEFAULT 'work' CHECK (phase IN ('intake', 'work', 'handover')),
  customer_visible boolean NOT NULL DEFAULT false,
  file_name text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL,
  sha256 text NOT NULL,
  storage text NOT NULL CHECK (storage IN ('local', 's3')),
  storage_key text NOT NULL,
  scan_status text NOT NULL CHECK (scan_status IN ('unscanned', 'pending', 'clean', 'infected')),
  scan_detail text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, order_id, sha256),
  FOREIGN KEY (tenant_id, order_id) REFERENCES repair_order (tenant_id, id)
);

-- ── Wartung: der vorhandene Plan erhält Gerät, Vertrag, Zählerstand und Eskalation ──
ALTER TABLE maintenance_plan
  ADD COLUMN ci_id uuid,
  ADD COLUMN contract_id uuid,
  ADD COLUMN trigger_kind text NOT NULL DEFAULT 'calendar' CHECK (trigger_kind IN ('calendar', 'meter')),
  ADD COLUMN meter_unit text NOT NULL DEFAULT '',
  ADD COLUMN meter_interval numeric(14,3) CHECK (meter_interval > 0),
  ADD COLUMN next_meter numeric(14,3) CHECK (next_meter >= 0),
  ADD COLUMN priority smallint NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 4),
  -- der Hintergrunddienst erzeugt fällige Aufträge selbst
  ADD COLUMN automatic boolean NOT NULL DEFAULT false,
  ADD COLUMN escalation_days integer NOT NULL DEFAULT 3 CHECK (escalation_days BETWEEN 0 AND 90),
  ADD CHECK (trigger_kind = 'calendar' OR (ci_id IS NOT NULL AND meter_interval IS NOT NULL AND length(trim(meter_unit)) > 0)),
  ADD FOREIGN KEY (tenant_id, partner_id, ci_id) REFERENCES configuration_item (tenant_id, partner_id, id),
  ADD FOREIGN KEY (tenant_id, partner_id, contract_id) REFERENCES contract (tenant_id, partner_id, id);
CREATE INDEX maintenance_plan_ci_idx ON maintenance_plan (tenant_id, ci_id) WHERE ci_id IS NOT NULL;
CREATE TABLE maintenance_plan_part (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  plan_id uuid NOT NULL,
  product_id uuid NOT NULL,
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, plan_id, product_id),
  FOREIGN KEY (tenant_id, plan_id) REFERENCES maintenance_plan (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id)
);
CREATE TABLE asset_meter_reading (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  ci_id uuid NOT NULL,
  unit text NOT NULL CHECK (length(trim(unit)) BETWEEN 1 AND 20),
  value numeric(14,3) NOT NULL CHECK (value >= 0),
  read_at timestamptz NOT NULL DEFAULT now(),
  -- Zählertausch: der Stand darf zurückspringen, aber nur mit Begründung
  reset boolean NOT NULL DEFAULT false,
  note text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, ci_id, unit, read_at),
  CHECK (NOT reset OR length(trim(note)) > 0),
  FOREIGN KEY (tenant_id, partner_id, ci_id) REFERENCES configuration_item (tenant_id, partner_id, id)
);
CREATE FUNCTION check_meter_reading() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE last record;
BEGIN
  PERFORM 1 FROM configuration_item WHERE tenant_id = NEW.tenant_id AND id = NEW.ci_id FOR UPDATE;
  SELECT value, read_at INTO last FROM asset_meter_reading WHERE tenant_id = NEW.tenant_id AND ci_id = NEW.ci_id AND unit = NEW.unit ORDER BY read_at DESC LIMIT 1;
  IF FOUND AND (NEW.read_at < last.read_at OR (NEW.value < last.value AND NOT NEW.reset)) THEN RAISE EXCEPTION 'meter runs backwards' USING ERRCODE = 'NX174'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER asset_meter_reading_check BEFORE INSERT ON asset_meter_reading FOR EACH ROW EXECUTE FUNCTION check_meter_reading();

-- Verschieben, Auslassen und Eskalieren mit Begründung; nie änderbar
CREATE TABLE maintenance_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  plan_id uuid NOT NULL,
  service_order_id uuid,
  kind text NOT NULL CHECK (kind IN ('generated', 'postponed', 'skipped', 'escalated')),
  due_on date NOT NULL,
  new_due_on date,
  meter_value numeric(14,3),
  reason text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind NOT IN ('postponed', 'skipped') OR length(trim(reason)) > 0),
  CHECK ((kind = 'postponed') = (new_due_on IS NOT NULL)),
  FOREIGN KEY (tenant_id, plan_id) REFERENCES maintenance_plan (tenant_id, id),
  FOREIGN KEY (tenant_id, service_order_id) REFERENCES service_order (tenant_id, id)
);
CREATE INDEX maintenance_event_plan_idx ON maintenance_event (tenant_id, plan_id, created_at);
CREATE UNIQUE INDEX maintenance_event_once ON maintenance_event (tenant_id, service_order_id, kind) WHERE kind IN ('generated', 'escalated');
CREATE TABLE maintenance_protocol (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  service_order_id uuid NOT NULL,
  plan_id uuid,
  ci_id uuid,
  result text NOT NULL CHECK (result IN ('ok', 'defects', 'failed')),
  summary text NOT NULL CHECK (length(trim(summary)) > 0),
  -- Checkliste und Messwerte, wie sie beim Abschluss vorlagen
  checks jsonb NOT NULL,
  measurements jsonb NOT NULL DEFAULT '[]',
  repair_order_id uuid,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, service_order_id),
  FOREIGN KEY (tenant_id, partner_id, service_order_id) REFERENCES service_order (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, plan_id) REFERENCES maintenance_plan (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, ci_id) REFERENCES configuration_item (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, repair_order_id) REFERENCES repair_order (tenant_id, partner_id, id)
);

-- Festgeschriebene PDF: Annahme, Voranschlag, Reparaturbericht, Wartungsprotokoll
CREATE TABLE repair_paper (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  kind text NOT NULL CHECK (kind IN ('intake', 'estimate', 'report', 'maintenance')),
  document_id uuid NOT NULL,
  order_id uuid,
  protocol_id uuid,
  revision integer NOT NULL CHECK (revision > 0),
  number text NOT NULL,
  file bytea NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, kind, document_id, revision),
  CHECK ((order_id IS NULL) <> (protocol_id IS NULL)),
  FOREIGN KEY (tenant_id, order_id) REFERENCES repair_order (tenant_id, id),
  FOREIGN KEY (tenant_id, protocol_id) REFERENCES maintenance_protocol (tenant_id, id)
);

-- ── Anbindung an Bestand, Einkauf und Geräteakte ──
ALTER TABLE stock_reservation ADD COLUMN repair_order_id uuid, ADD FOREIGN KEY (tenant_id, repair_order_id) REFERENCES repair_order (tenant_id, id);
ALTER TABLE stock_reservation DROP CONSTRAINT stock_reservation_check1, ADD CONSTRAINT stock_reservation_demand CHECK (num_nonnulls(sales_item_id, service_order_id, repair_order_id) = 1);
CREATE INDEX stock_reservation_repair_idx ON stock_reservation (tenant_id, repair_order_id) WHERE repair_order_id IS NOT NULL;
ALTER TABLE purchase_request ADD COLUMN repair_order_id uuid, ADD FOREIGN KEY (tenant_id, repair_order_id) REFERENCES repair_order (tenant_id, id);
ALTER TABLE purchase_request DROP CONSTRAINT purchase_request_source_check,
  ADD CONSTRAINT purchase_request_source_check CHECK (source IN ('manual', 'minimum_stock', 'sales_order', 'service_order', 'repair'));
CREATE INDEX purchase_request_repair_idx ON purchase_request (tenant_id, repair_order_id) WHERE repair_order_id IS NOT NULL;
ALTER TABLE ci_relation DROP CONSTRAINT ci_relation_kind_check, ADD CONSTRAINT ci_relation_kind_check CHECK (kind IN ('depends_on', 'runs_on', 'connected_to', 'replaces'));

-- Material nur, solange an der Reparatur gearbeitet wird
CREATE FUNCTION check_movement_repair() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s text;
BEGIN
  SELECT status INTO s FROM repair_order WHERE tenant_id = NEW.tenant_id AND id = NEW.document_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown repair' USING ERRCODE = 'foreign_key_violation'; END IF;
  IF s IN ('closed', 'cancelled') OR (NEW.kind NOT IN ('transfer', 'release') AND s IN ('ready', 'handed_over'))
  THEN RAISE EXCEPTION 'repair is settled' USING ERRCODE = 'NX171'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_movement_repair BEFORE INSERT ON stock_movement FOR EACH ROW WHEN (NEW.document_type = 'repair') EXECUTE FUNCTION check_movement_repair();
CREATE INDEX stock_movement_repair_idx ON stock_movement (tenant_id, document_id) WHERE document_type = 'repair';

-- Prüfungen, Zeiten, Kosten und Teile ändern sich nur vor dem Abschluss
CREATE FUNCTION guard_repair_content() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s text; r record;
BEGIN
  IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
  SELECT status INTO s FROM repair_order WHERE tenant_id = r.tenant_id AND id = r.order_id FOR SHARE;
  IF s IN ('ready', 'handed_over', 'closed', 'cancelled') THEN RAISE EXCEPTION 'repair is settled' USING ERRCODE = 'NX171'; END IF;
  RETURN r;
END $$;

CREATE OR REPLACE VIEW stock_movement_list WITH (security_invoker = true) AS
  SELECT m.id, m.seq, m.tenant_id, m.kind, m.product_id, p.number AS product_number, p.name AS product_name, m.quantity, m.unit,
         m.from_location_id, f.code AS from_code, m.from_state, m.to_location_id, t.code AS to_code, m.to_state, m.serial_id, s.number AS serial_number, b.number AS batch_number,
         m.partner_id, k.name AS partner_name, m.unit_cost, m.cost_basis, m.document_type, m.document_id, m.reason, m.reverses_id,
         coalesce(d.number, r.number, l.number, c.number, so.number, sd.number, ro.number, '') AS document_number,
         EXISTS (SELECT 1 FROM stock_movement x WHERE x.tenant_id = m.tenant_id AND x.reverses_id = m.id) AS reversed, m.created_by_name, m.created_at
  FROM stock_movement m JOIN product p ON p.id = m.product_id LEFT JOIN stock_location f ON f.id = m.from_location_id LEFT JOIN stock_location t ON t.id = m.to_location_id
  LEFT JOIN stock_serial s ON s.id = m.serial_id LEFT JOIN stock_batch b ON b.id = m.batch_id LEFT JOIN business_partner k ON k.id = m.partner_id
  LEFT JOIN stock_document d ON m.document_type = 'stock_document' AND d.id = m.document_id LEFT JOIN goods_receipt r ON m.document_type = 'goods_receipt' AND r.id = m.document_id
  LEFT JOIN delivery l ON m.document_type = 'delivery' AND l.id = m.document_id LEFT JOIN stock_count c ON m.document_type = 'stock_count' AND c.id = m.document_id
  LEFT JOIN service_order so ON m.document_type = 'service_order' AND so.id = m.document_id LEFT JOIN sales_document sd ON m.document_type = 'order' AND sd.id = m.document_id
  LEFT JOIN repair_order ro ON m.document_type = 'repair' AND ro.id = m.document_id;
CREATE OR REPLACE VIEW purchase_request_list WITH (security_invoker = true) AS
  SELECT r.id, r.tenant_id, r.version, r.product_id, p.number AS product_number, r.name, r.quantity, r.unit, r.needed_on, r.supplier_id, b.name AS supplier_name, r.source, r.sales_item_id, r.service_order_id,
         coalesce(d.number, s.number, ro.number, '') AS reference, d.id AS sales_document_id, r.note, r.status, i.order_id, h.number AS order_number, r.created_by_name, r.created_at, r.repair_order_id
  FROM purchase_request r LEFT JOIN product p ON p.id = r.product_id LEFT JOIN business_partner b ON b.id = r.supplier_id
  LEFT JOIN sales_item k ON k.id = r.sales_item_id LEFT JOIN sales_document d ON d.id = k.document_id LEFT JOIN service_order s ON s.id = r.service_order_id LEFT JOIN repair_order ro ON ro.id = r.repair_order_id
  LEFT JOIN purchase_order_item i ON i.id = r.order_item_id LEFT JOIN purchase_order h ON h.id = i.order_id;

-- ── Sichten für Listen ──
-- Menge je Teil: geplant, reserviert, entnommen (abzüglich Rückgaben und Stornos), bestellt
CREATE VIEW repair_part_state WITH (security_invoker = true) AS
  SELECT p.id, p.tenant_id, p.version, p.order_id, p.product_id, a.number AS product_number, a.tracking, p.name, p.unit, p.quantity, p.unit_price,
         coalesce((SELECT sum(r.open_quantity) FROM stock_reservation r WHERE r.tenant_id = p.tenant_id AND r.repair_order_id = p.order_id AND r.product_id = p.product_id), 0)::numeric(14,3) AS reserved,
         coalesce((SELECT sum(CASE WHEN m.kind = 'issue_return' THEN -m.quantity ELSE m.quantity END) FROM stock_movement m
           WHERE m.tenant_id = p.tenant_id AND m.document_type = 'repair' AND m.document_id = p.order_id AND m.document_item_id = p.id AND m.kind IN ('issue_service', 'issue_warranty', 'issue_return')), 0)::numeric(14,3) AS issued,
         coalesce((SELECT sum(q.quantity) FROM purchase_request q WHERE q.tenant_id = p.tenant_id AND q.repair_order_id = p.order_id AND q.product_id = p.product_id AND q.status <> 'cancelled'
           -- vollständig geliefert ist kein offener Bedarf mehr
           AND NOT EXISTS (SELECT 1 FROM purchase_order_item_progress g WHERE g.id = q.order_item_id AND g.open <= 0)), 0)::numeric(14,3) AS requested
  FROM repair_part p JOIN product a ON a.id = p.product_id;
CREATE VIEW repair_list WITH (security_invoker = true) AS
  SELECT o.id, o.tenant_id, o.number, o.partner_id, b.name AS partner_name, o.ci_id, o.device_name, o.manufacturer, o.model, o.serial_number, o.symptom, o.status, o.outcome, o.billing, o.priority, o.assignee_id,
         u.display_name AS assignee_name, o.fault_code_id, f.code AS fault_code, o.received_at, o.desired_on, o.promised_on, o.finished_at, o.created_at, o.updated_at,
         o.status NOT IN ('ready', 'handed_over', 'closed', 'cancelled') AND coalesce(o.promised_on < (now() AT TIME ZONE 'Europe/Berlin')::date, false) AS overdue,
         o.status NOT IN ('ready', 'handed_over', 'closed', 'cancelled') AND EXISTS (SELECT 1 FROM repair_part_state p WHERE p.order_id = o.id AND p.issued + p.reserved < p.quantity) AS parts_missing
  FROM repair_order o JOIN business_partner b ON b.id = o.partner_id LEFT JOIN app_user u ON u.id = o.assignee_id LEFT JOIN repair_fault_code f ON f.id = o.fault_code_id;
CREATE VIEW spare_part_list WITH (security_invoker = true) AS
  SELECT s.id, s.tenant_id, s.version, s.product_id, p.number, p.name, p.manufacturer, p.manufacturer_number, p.unit, p.sales_price, s.category, s.note, s.deposit_amount, s.return_required, s.active,
         coalesce((SELECT sum(x.quantity) FROM stock_balance x WHERE x.product_id = p.id AND x.owner_id IS NULL AND x.state = 'available'), 0)::numeric(14,3) AS available,
         coalesce((SELECT string_agg(m.manufacturer || ' ' || m.model, ', ' ORDER BY m.manufacturer, m.model) FROM spare_part_model m WHERE m.spare_part_id = s.id), '') AS models,
         (SELECT count(*)::int FROM spare_part_alternative a WHERE a.spare_part_id = s.id) AS alternatives
  FROM spare_part s JOIN product p ON p.id = s.product_id;
CREATE VIEW maintenance_list WITH (security_invoker = true) AS
  SELECT o.id, o.tenant_id, o.version, o.number, o.plan_id, o.partner_id, b.name AS partner_name, o.title, o.status, o.priority, o.plan_day, o.due_on, p.ci_id, i.name AS ci_name, p.escalation_days,
         o.status NOT IN ('completed', 'closed', 'cancelled') AND coalesce(o.due_on < (now() AT TIME ZONE 'Europe/Berlin')::date, false) AS overdue,
         EXISTS (SELECT 1 FROM maintenance_protocol m WHERE m.service_order_id = o.id) AS has_protocol, EXISTS (SELECT 1 FROM maintenance_event e WHERE e.service_order_id = o.id AND e.kind = 'escalated') AS escalated
  FROM service_order o JOIN maintenance_plan p ON p.id = o.plan_id JOIN business_partner b ON b.id = o.partner_id LEFT JOIN configuration_item i ON i.id = p.ci_id;

-- ── Audit, Versionen, Zeilenrechte ──
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['repair_settings','repair_fault_code','spare_part','spare_part_model','spare_part_alternative','repair_order','repair_check','repair_labor','repair_part','repair_old_part','repair_rma',
    'repair_charge','repair_loan','repair_erasure','maintenance_plan_part'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['repair_settings','repair_fault_code','spare_part','spare_part_model','spare_part_alternative','repair_order','repair_event','repair_check','repair_labor','repair_part','repair_old_part','repair_rma',
    'repair_charge','repair_loan','repair_exchange','repair_estimate','repair_estimate_item','repair_estimate_decision','repair_erasure','maintenance_plan_part','asset_meter_reading','maintenance_event','maintenance_protocol'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['repair_settings','repair_fault_code','spare_part','spare_part_model','spare_part_alternative','repair_order','repair_event','repair_check','repair_labor','repair_part','repair_old_part','repair_rma',
    'repair_charge','repair_loan','repair_exchange','repair_estimate','repair_estimate_item','repair_estimate_decision','repair_erasure','repair_handover','repair_file','repair_paper',
    'maintenance_plan_part','asset_meter_reading','maintenance_event','maintenance_protocol'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['repair_event','repair_estimate_item','repair_estimate_decision','repair_exchange','repair_handover','repair_paper','asset_meter_reading','maintenance_event','maintenance_protocol'] LOOP
    EXECUTE format('CREATE TRIGGER %I_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t, t);
    EXECUTE format('CREATE TRIGGER %I_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_change()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['repair_order','repair_event','repair_labor','repair_part','repair_old_part','repair_rma','repair_charge','repair_loan','repair_exchange','repair_estimate','repair_estimate_decision','repair_erasure',
    'repair_handover','repair_file','repair_paper','asset_meter_reading','maintenance_event','maintenance_protocol'] LOOP
    EXECUTE format('CREATE TRIGGER %I_stamp BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION stamp_creator()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['repair_check','repair_labor','repair_part','repair_charge'] LOOP
    EXECUTE format('CREATE TRIGGER %I_content BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION guard_repair_content()', t, t);
  END LOOP;
END $$;
CREATE TRIGGER repair_handover_audit AFTER INSERT ON repair_handover FOR EACH ROW EXECUTE FUNCTION audit_row('signature');
CREATE TRIGGER repair_paper_audit AFTER INSERT ON repair_paper FOR EACH ROW EXECUTE FUNCTION audit_row('file');
CREATE TRIGGER repair_file_audit AFTER INSERT OR UPDATE OR DELETE ON repair_file FOR EACH ROW EXECUTE FUNCTION audit_row('storage_key');

GRANT SELECT, INSERT, UPDATE ON repair_settings, repair_fault_code, spare_part, repair_order, repair_old_part, repair_rma, repair_loan, repair_erasure TO nexora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON spare_part_model, spare_part_alternative, repair_check, repair_labor, repair_part, repair_charge, maintenance_plan_part TO nexora_app;
GRANT SELECT, INSERT ON repair_event, repair_exchange, repair_estimate, repair_estimate_item, repair_estimate_decision, repair_handover, repair_file, repair_paper, asset_meter_reading, maintenance_event, maintenance_protocol TO nexora_app;
GRANT UPDATE (status) ON repair_estimate TO nexora_app;
GRANT UPDATE (scan_status, scan_detail, customer_visible) ON repair_file TO nexora_app;
GRANT SELECT ON repair_part_state, repair_list, spare_part_list, maintenance_list TO nexora_app;

-- ── Hintergrunddienst: fällige Wartungen und Eskalation ──
CREATE FUNCTION schedule_repair_jobs() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO job (tenant_id, kind, key, max_attempts)
    SELECT DISTINCT tenant_id, 'maintenance.run', 'maintenance.run', 3 FROM maintenance_plan WHERE active
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0
    WHERE job.status IN ('done', 'failed', 'discarded') AND job.finished_at < now() - interval '1 hour';
END $$;
REVOKE EXECUTE ON FUNCTION schedule_repair_jobs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION schedule_repair_jobs() TO nexora_app;

UPDATE role SET permissions = permissions || CASE
    WHEN key = 'owner' THEN '{repair.read,repair.write,repair.release,repair.accept}'::text[]
    WHEN key IN ('service_desk', 'technician', 'dispatcher') THEN '{repair.read,repair.write,repair.release}'
    WHEN key IN ('sales', 'purchasing', 'accounting', 'auditor') THEN '{repair.read}'
    WHEN key IN ('customer_admin', 'customer_approver') THEN '{repair.read,repair.accept}'
    WHEN key IN ('customer_contact', 'customer_orderer') THEN '{repair.read}'
    ELSE '{}' END;

-- ── Grundeinstellungen je Mandant; auch beim Anlegen neuer Mandanten aufgerufen ──
CREATE FUNCTION provision_repair(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES (p_tenant, 'repair', 'RA-', 100001, 999999);
  INSERT INTO repair_settings (tenant_id) VALUES (p_tenant);
  INSERT INTO repair_fault_code (tenant_id, code, name) VALUES
    (p_tenant, 'STROM', 'Keine oder instabile Stromversorgung'), (p_tenant, 'DISPLAY', 'Anzeige defekt oder gestört'), (p_tenant, 'SPEICHER', 'Datenträger defekt'), (p_tenant, 'THERMIK', 'Überhitzung oder Lüfter'),
    (p_tenant, 'MECHANIK', 'Mechanischer Schaden'), (p_tenant, 'FLUESSIG', 'Flüssigkeitsschaden'), (p_tenant, 'SOFTWARE', 'Software oder Konfiguration'), (p_tenant, 'SONSTIG', 'Sonstiger Fehler');
$$;
REVOKE EXECUTE ON FUNCTION provision_repair(uuid) FROM PUBLIC;
SELECT provision_repair(id) FROM tenant;
