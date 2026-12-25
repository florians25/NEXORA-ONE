-- Ausbau der Buchführung: Kontenplan mit Auswertungszeilen, Kontierung von Eingangsrechnungen,
-- Buchungsvorlagen, Anlagevermögen, Abschluss-Prüfliste und Nachweis abgegebener Voranmeldungen.

-- ── Kontenplan ──
ALTER TABLE ledger_account DROP CONSTRAINT ledger_account_type_check;
ALTER TABLE ledger_account
  ADD CONSTRAINT ledger_account_type_check CHECK (type IN ('asset', 'liability', 'equity', 'revenue', 'expense')),
  -- Zeile in Ergebnisrechnung oder Vermögensübersicht; leer = Vorgabe nach Kontenart
  ADD COLUMN report_group text NOT NULL DEFAULT '' CHECK (report_group ~ '^[a-z_]{0,40}$'),
  ADD COLUMN note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  ADD COLUMN cost_center_required boolean NOT NULL DEFAULT false,
  -- Vorschlag beim Buchen
  ADD COLUMN tax_key text NOT NULL DEFAULT '' CHECK (tax_key IN ('', 'input_19', 'input_7', 'output_19', 'output_7'));
UPDATE ledger_account SET report_group = CASE role
    WHEN 'bank' THEN 'cash' WHEN 'transit' THEN 'clearing' WHEN 'receivable' THEN 'receivables' WHEN 'payable' THEN 'payables' WHEN 'advance' THEN 'advances'
    WHEN 'input_19' THEN 'tax_receivable' WHEN 'input_7' THEN 'tax_receivable' WHEN 'purchase' THEN 'unassigned' WHEN 'purchase_discount' THEN 'material' WHEN 'bank_fee' THEN 'interest' WHEN 'bad_debt' THEN 'other_cost'
    ELSE CASE WHEN role LIKE 'tax_%' THEN 'tax_payable' WHEN role LIKE 'revenue_%' OR role LIKE 'discount_%' THEN 'revenue' ELSE '' END END
  WHERE role <> '';

-- ── Journal: neue Herkunft und Angaben ──
ALTER TABLE journal_entry DROP CONSTRAINT journal_entry_source_type_check;
ALTER TABLE journal_entry
  ADD CONSTRAINT journal_entry_source_type_check CHECK (source_type IN ('invoice', 'supplier_invoice', 'payment', 'manual', 'reversal', 'depreciation')),
  ADD COLUMN document_date date,
  ADD COLUMN note text NOT NULL DEFAULT '' CHECK (length(note) <= 1000);
ALTER TABLE journal_line ADD COLUMN tax_key text NOT NULL DEFAULT '' CHECK (tax_key IN ('', 'input_19', 'input_7', 'output_19', 'output_7'));

-- ── Kontierung von Eingangsrechnungen ──
ALTER TABLE product_group ADD COLUMN expense_account_id uuid, ADD FOREIGN KEY (tenant_id, expense_account_id) REFERENCES ledger_account (tenant_id, id);
ALTER TABLE partner_finance ADD COLUMN expense_account_id uuid, ADD FOREIGN KEY (tenant_id, expense_account_id) REFERENCES ledger_account (tenant_id, id);
-- Eigene Tabelle: Die Rechnungsposition steht nach der Freigabe fest, die Kontierung nicht
CREATE TABLE supplier_invoice_account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  invoice_item_id uuid NOT NULL,
  account_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, invoice_item_id),
  FOREIGN KEY (tenant_id, invoice_item_id) REFERENCES supplier_invoice_item (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, account_id) REFERENCES ledger_account (tenant_id, id)
);

-- ── Buchungsvorlagen, auch wiederkehrend ──
CREATE TABLE posting_template (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  text text NOT NULL CHECK (length(trim(text)) BETWEEN 1 AND 200),
  document text NOT NULL DEFAULT '' CHECK (length(document) <= 100),
  -- Monate zwischen zwei Buchungen; leer = nur Vorlage
  interval_months smallint CHECK (interval_months IN (1, 3, 6, 12)),
  start_on date,
  ends_on date,
  -- bereits gebuchte Termine; der nächste folgt aus start_on, damit der 31. nicht verrutscht
  runs integer NOT NULL DEFAULT 0 CHECK (runs >= 0),
  active boolean NOT NULL DEFAULT true,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  CHECK ((interval_months IS NULL) = (start_on IS NULL)),
  CHECK (ends_on IS NULL OR ends_on >= start_on)
);
CREATE TABLE posting_template_line (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  template_id uuid NOT NULL,
  position smallint NOT NULL,
  account_id uuid NOT NULL,
  partner_id uuid,
  cost_center_id uuid,
  tax_key text NOT NULL DEFAULT '' CHECK (tax_key IN ('', 'input_19', 'input_7', 'output_19', 'output_7')),
  debit numeric(14,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit numeric(14,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, template_id, position),
  -- Vorlagen dürfen Beträge offen lassen, aber nie beide Seiten füllen
  CHECK (debit = 0 OR credit = 0),
  FOREIGN KEY (tenant_id, template_id) REFERENCES posting_template (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, account_id) REFERENCES ledger_account (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, cost_center_id) REFERENCES cost_center (tenant_id, id)
);

-- ── Anlagevermögen ──
CREATE TABLE fixed_asset (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  serial_number text NOT NULL DEFAULT '' CHECK (length(serial_number) <= 100),
  location text NOT NULL DEFAULT '' CHECK (length(location) <= 200),
  purchased_on date NOT NULL,
  in_service_on date NOT NULL,
  cost numeric(14,2) NOT NULL CHECK (cost > 0),
  -- Wert, der am Ende stehen bleibt, z. B. ein Erinnerungswert
  residual numeric(14,2) NOT NULL DEFAULT 0 CHECK (residual >= 0),
  method text NOT NULL CHECK (method IN ('linear', 'immediate', 'none')),
  months integer NOT NULL DEFAULT 0 CHECK (months BETWEEN 0 AND 600),
  asset_account_id uuid,
  expense_account_id uuid,
  cost_center_id uuid,
  -- Rechnungsposition, aus der die Anlage entstand
  invoice_item_id uuid,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disposed')),
  disposed_on date,
  disposal_reason text NOT NULL DEFAULT '' CHECK (length(disposal_reason) <= 500),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK (residual < cost),
  CHECK ((method = 'linear') = (months > 0)),
  CHECK (in_service_on >= purchased_on),
  CHECK ((status = 'disposed') = (disposed_on IS NOT NULL)),
  CHECK (disposed_on >= purchased_on),
  FOREIGN KEY (tenant_id, asset_account_id) REFERENCES ledger_account (tenant_id, id),
  FOREIGN KEY (tenant_id, expense_account_id) REFERENCES ledger_account (tenant_id, id),
  FOREIGN KEY (tenant_id, cost_center_id) REFERENCES cost_center (tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_item_id) REFERENCES supplier_invoice_item (tenant_id, id)
);
CREATE UNIQUE INDEX fixed_asset_item_idx ON fixed_asset (tenant_id, invoice_item_id) WHERE invoice_item_id IS NOT NULL;
CREATE TABLE depreciation_run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  kind text NOT NULL CHECK (kind IN ('monthly', 'disposal')),
  -- letzter abgeschriebener Monat (erster Tag)
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  total numeric(14,2) NOT NULL,
  -- leer, solange keine doppelte Buchführung läuft
  entry_id uuid,
  created_by_name text NOT NULL,
  reversed_at timestamptz,
  reversed_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, entry_id) REFERENCES journal_entry (tenant_id, id)
);
CREATE UNIQUE INDEX depreciation_run_month_idx ON depreciation_run (tenant_id, month) WHERE kind = 'monthly' AND reversed_at IS NULL;
CREATE TABLE depreciation_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  run_id uuid NOT NULL,
  asset_id uuid NOT NULL,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  -- Restbuchwert danach
  book_value numeric(14,2) NOT NULL CHECK (book_value >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, run_id, asset_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES depreciation_run (tenant_id, id),
  FOREIGN KEY (tenant_id, asset_id) REFERENCES fixed_asset (tenant_id, id)
);
CREATE INDEX depreciation_item_asset_idx ON depreciation_item (tenant_id, asset_id);

-- Grundlagen der Abschreibung stehen fest, sobald abgeschrieben wurde; ein Abgang ist endgültig
CREATE FUNCTION guard_fixed_asset() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'disposed' THEN RAISE EXCEPTION 'asset is disposed' USING ERRCODE = 'NX127'; END IF;
  IF (NEW.purchased_on, NEW.in_service_on, NEW.cost, NEW.residual, NEW.method, NEW.months, NEW.asset_account_id) IS DISTINCT FROM (OLD.purchased_on, OLD.in_service_on, OLD.cost, OLD.residual, OLD.method, OLD.months, OLD.asset_account_id)
     AND EXISTS (SELECT 1 FROM depreciation_item i JOIN depreciation_run r ON r.id = i.run_id AND r.reversed_at IS NULL WHERE i.asset_id = OLD.id) THEN
    RAISE EXCEPTION 'asset is depreciated' USING ERRCODE = 'NX128';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fixed_asset_guard BEFORE UPDATE ON fixed_asset FOR EACH ROW EXECUTE FUNCTION guard_fixed_asset();

-- ── Umsatzsteuer: Nachweis dessen, was außerhalb der Anwendung abgegeben wurde ──
CREATE TABLE vat_return (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  period_from date NOT NULL CHECK (extract(day FROM period_from) = 1),
  period_to date NOT NULL CHECK (period_to > period_from),
  submitted_on date NOT NULL,
  -- Übertragungsnachweis, den die abgebende Stelle erhalten hat
  reference text NOT NULL DEFAULT '' CHECK (length(reference) <= 200),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  payable numeric(14,2) NOT NULL,
  figures jsonb NOT NULL,
  created_by_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX vat_return_period_idx ON vat_return (tenant_id, period_from, created_at);

ALTER TABLE posting_period ADD COLUMN close_note text NOT NULL DEFAULT '' CHECK (length(close_note) <= 1000);

-- ── Schutz ──
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['supplier_invoice_account','posting_template','fixed_asset','depreciation_run'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['depreciation_item','vat_return'] LOOP
    EXECUTE format('CREATE TRIGGER %I_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t, t);
    EXECUTE format('CREATE TRIGGER %I_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_change()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['supplier_invoice_account','posting_template','posting_template_line','fixed_asset','depreciation_run','depreciation_item','vat_return'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON supplier_invoice_account, posting_template TO nexora_app;
GRANT SELECT, INSERT, DELETE, UPDATE (partner_id) ON posting_template_line TO nexora_app;
GRANT SELECT, INSERT, UPDATE ON fixed_asset TO nexora_app;
GRANT SELECT, INSERT ON depreciation_run, depreciation_item, vat_return TO nexora_app;
GRANT UPDATE (reversed_at, reversed_by_name) ON depreciation_run TO nexora_app;

CREATE FUNCTION provision_accounting(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES (p_tenant, 'fixed_asset', 'ANL-', 1001, 999999);
$$;
REVOKE EXECUTE ON FUNCTION provision_accounting(uuid) FROM PUBLIC;
SELECT provision_accounting(id) FROM tenant;
