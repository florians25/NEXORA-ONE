-- Rechnungen und Finanzen: Steuerzeiträume, Freigabe-Tor, Ausgangsrechnungen mit Siegelkette, E-Rechnung, offene Posten, Zahlungen, Bank, SEPA, Mahnwesen, Buchführung.
-- Alle Tabellen sind intern. Kunden erhalten festgeschriebene Belege nur über REST mit fester Spaltenliste.
-- SQLSTATE: NX120 festgeschrieben, NX121 keine Freigabe, NX122 nur Inhaber, NX123 Zuordnung nicht möglich, NX124 Buchung nicht ausgeglichen, NX125 Periode geschlossen, NX126 Beleg bereits verwendet

-- ── Dateien: Belege, Originale und Zahlungsdateien; nie geändert ──
CREATE TABLE finance_file (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  mime text NOT NULL,
  content bytea NOT NULL,
  size integer NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (size = octet_length(content) AND sha256 = encode(sha256(content), 'hex'))
);

-- ── Grundeinstellungen ──
CREATE TABLE bank_account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  holder text NOT NULL CHECK (length(trim(holder)) BETWEEN 1 AND 140),
  iban text NOT NULL CHECK (iban ~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{10,30}$'),
  bic text NOT NULL DEFAULT '',
  bank_name text NOT NULL DEFAULT '',
  is_default boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, iban)
);
CREATE UNIQUE INDEX bank_account_default_idx ON bank_account (tenant_id) WHERE is_default;

CREATE TABLE finance_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES tenant,
  contact_name text NOT NULL DEFAULT '',
  contact_phone text NOT NULL DEFAULT '',
  contact_email text NOT NULL DEFAULT '',
  -- Registergericht, Registernummer, Geschäftsführung
  legal_footer text NOT NULL DEFAULT '',
  invoice_intro text NOT NULL DEFAULT '',
  invoice_closing text NOT NULL DEFAULT '',
  default_format text NOT NULL DEFAULT 'zugferd' CHECK (default_format IN ('pdf', 'zugferd', 'xrechnung')),
  -- Hinweis nach § 286 Abs. 3 BGB auf Rechnungen an Verbraucher
  default_notice boolean NOT NULL DEFAULT true,
  creditor_id text NOT NULL DEFAULT '',
  dunning_interest boolean NOT NULL DEFAULT false,
  -- Vorjahresumsatz, solange er nicht vollständig aus Belegen hervorgeht
  prior_turnover numeric(14,2),
  ledger_chart text CHECK (ledger_chart IN ('SKR03', 'SKR04')),
  ledger_from date,
  consultant_number text NOT NULL DEFAULT '' CHECK (consultant_number ~ '^[0-9]{0,7}$'),
  client_number text NOT NULL DEFAULT '' CHECK (client_number ~ '^[0-9]{0,5}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK ((ledger_chart IS NULL) = (ledger_from IS NULL))
);

CREATE TABLE tax_period (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  valid_from date NOT NULL,
  scheme text NOT NULL CHECK (scheme IN ('regular', 'small_business')),
  -- accrual: vereinbarte Entgelte (Soll), cash: vereinnahmte Entgelte (Ist)
  accounting text NOT NULL CHECK (accounting IN ('accrual', 'cash')),
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, valid_from)
);

-- Dokumentierte Freigabe der Steuerberatung; ohne sie gibt es nur Entwürfe und Testbelege
CREATE TABLE finance_release (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  advisor_name text NOT NULL CHECK (length(trim(advisor_name)) BETWEEN 3 AND 200),
  approved_on date NOT NULL,
  scope text NOT NULL CHECK (length(trim(scope)) BETWEEN 10 AND 4000),
  scheme text NOT NULL CHECK (scheme IN ('regular', 'small_business')),
  accounting text NOT NULL CHECK (accounting IN ('accrual', 'cash')),
  treatments text[] NOT NULL CHECK (cardinality(treatments) > 0),
  rules_version text NOT NULL,
  entered_by uuid NOT NULL,
  entered_by_name text NOT NULL,
  revoked_at timestamptz,
  revoked_by_name text NOT NULL DEFAULT '',
  revoke_reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (approved_on <= (created_at AT TIME ZONE 'Europe/Berlin')::date),
  CHECK (revoked_at IS NULL OR length(trim(revoke_reason)) > 0),
  FOREIGN KEY (tenant_id, entered_by) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX finance_release_user_idx ON finance_release (tenant_id, entered_by);
CREATE UNIQUE INDEX finance_release_active_idx ON finance_release (tenant_id) WHERE revoked_at IS NULL;

CREATE FUNCTION guard_finance_release() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF current_partner() IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM membership m JOIN membership_role x ON x.membership_id = m.id JOIN role r ON r.id = x.role_id
    WHERE m.tenant_id = NEW.tenant_id AND m.user_id = current_actor() AND m.active AND r.key = 'owner') THEN
    RAISE EXCEPTION 'only an owner may record the release' USING ERRCODE = 'NX122';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.entered_by IS DISTINCT FROM current_actor() THEN RAISE EXCEPTION 'foreign author' USING ERRCODE = 'NX122'; END IF;
  -- Nur der Widerruf darf nachgetragen werden, genau einmal
  ELSIF OLD.revoked_at IS NOT NULL OR (to_jsonb(NEW) - '{revoked_at,revoked_by_name,revoke_reason}'::text[]) <> (to_jsonb(OLD) - '{revoked_at,revoked_by_name,revoke_reason}'::text[]) THEN
    RAISE EXCEPTION 'release is immutable' USING ERRCODE = 'NX120';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER finance_release_guard BEFORE INSERT OR UPDATE ON finance_release FOR EACH ROW EXECUTE FUNCTION guard_finance_release();

-- ── Finanzangaben zum Geschäftspartner ──
CREATE TABLE partner_finance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  -- NULL = aus der Art des Partners abgeleitet (Firma = Unternehmer)
  business boolean,
  -- Prüfergebnis gilt nur für genau diese USt-IdNr.
  vat_checked_id text NOT NULL DEFAULT '',
  vat_status text NOT NULL DEFAULT 'unchecked' CHECK (vat_status IN ('unchecked', 'confirmed', 'invalid')),
  vat_checked_on date,
  vat_note text NOT NULL DEFAULT '',
  -- Nachweis der Unternehmereigenschaft bzw. der Beförderung
  evidence text NOT NULL DEFAULT '',
  invoice_format text CHECK (invoice_format IN ('pdf', 'zugferd', 'xrechnung')),
  invoice_email text NOT NULL DEFAULT '',
  dunning_blocked boolean NOT NULL DEFAULT false,
  dunning_note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id),
  CHECK (vat_status = 'unchecked' OR (vat_checked_id <> '' AND vat_checked_on IS NOT NULL)),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id)
);

CREATE TABLE partner_bank_account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  holder text NOT NULL CHECK (length(trim(holder)) BETWEEN 1 AND 140),
  iban text NOT NULL CHECK (iban ~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{10,30}$'),
  bic text NOT NULL DEFAULT '',
  -- Herkunft der Angabe, z. B. Rückruf unter bekannter Nummer
  verified_note text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, iban),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id)
);

CREATE TABLE sepa_mandate (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  reference text NOT NULL CHECK (reference ~ '^[A-Za-z0-9+?/\-:().,'']{1,35}$'),
  scheme text NOT NULL DEFAULT 'CORE' CHECK (scheme IN ('CORE', 'B2B')),
  signed_on date NOT NULL,
  holder text NOT NULL CHECK (length(trim(holder)) BETWEEN 1 AND 140),
  iban text NOT NULL CHECK (iban ~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{10,30}$'),
  bic text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  last_used_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, id),
  UNIQUE (tenant_id, reference),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id)
);

-- ── Ausgangsrechnungen ──
CREATE TABLE invoice (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  -- Erst beim Festschreiben vergeben; so entsteht keine Lücke durch verworfene Entwürfe
  number text,
  kind text NOT NULL DEFAULT 'invoice' CHECK (kind IN ('invoice', 'advance', 'partial', 'final', 'correction', 'cancellation')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'test')),
  partner_id uuid NOT NULL,
  title text NOT NULL DEFAULT '',
  -- NULL im Entwurf = Tag des Festschreibens
  invoice_date date,
  service_from date,
  service_to date,
  -- Klammer aus dem Fakturavorrat bzw. gemeinsamer Vorgang von Abschlägen und Schlussrechnung
  reference_type text NOT NULL DEFAULT '',
  reference_id uuid,
  reference_label text NOT NULL DEFAULT '',
  order_reference text NOT NULL DEFAULT '',
  buyer_reference text NOT NULL DEFAULT '',
  format text NOT NULL DEFAULT 'zugferd' CHECK (format IN ('pdf', 'zugferd', 'xrechnung')),
  ship_to_country char(2),
  net_days integer NOT NULL DEFAULT 14 CHECK (net_days BETWEEN 0 AND 365),
  discount_days integer NOT NULL DEFAULT 0 CHECK (discount_days >= 0),
  terms_discount_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (terms_discount_percent >= 0 AND terms_discount_percent < 100),
  due_on date,
  discount_on date,
  discount_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
  payment_method text NOT NULL DEFAULT 'transfer' CHECK (payment_method IN ('transfer', 'direct_debit')),
  bank_account_id uuid,
  mandate_id uuid,
  intro_text text NOT NULL DEFAULT '',
  closing_text text NOT NULL DEFAULT '',
  internal_note text NOT NULL DEFAULT '',
  corrects_id uuid,
  correction_reason text NOT NULL DEFAULT '',
  test_of_id uuid,
  currency char(3) NOT NULL DEFAULT 'EUR' CHECK (currency = 'EUR'),
  line_total numeric(14,2) NOT NULL DEFAULT 0,
  discount_total numeric(14,2) NOT NULL DEFAULT 0,
  net_total numeric(14,2) NOT NULL DEFAULT 0,
  tax_total numeric(14,2) NOT NULL DEFAULT 0,
  gross_total numeric(14,2) NOT NULL DEFAULT 0,
  -- Hinweis nach § 286 Abs. 3 BGB steht auf dem Beleg
  default_notice boolean NOT NULL DEFAULT false,
  accounting text CHECK (accounting IN ('accrual', 'cash')),
  seller jsonb,
  buyer jsonb,
  pdf_file_id uuid,
  xml_file_id uuid,
  issued_at timestamptz,
  issued_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, id),
  UNIQUE (tenant_id, number),
  CHECK (discount_days <= net_days),
  CHECK (service_to >= service_from),
  CHECK ((corrects_id IS NOT NULL) = (kind IN ('correction', 'cancellation'))),
  CHECK (status = 'draft' OR (number IS NOT NULL AND invoice_date IS NOT NULL AND pdf_file_id IS NOT NULL AND issued_at IS NOT NULL AND seller IS NOT NULL AND buyer IS NOT NULL)),
  CHECK (status <> 'draft' OR number IS NULL),
  CHECK ((test_of_id IS NOT NULL) = (status = 'test')),
  CHECK (gross_total = net_total + tax_total),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, corrects_id) REFERENCES invoice (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, mandate_id) REFERENCES sepa_mandate (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, bank_account_id) REFERENCES bank_account (tenant_id, id),
  FOREIGN KEY (tenant_id, pdf_file_id) REFERENCES finance_file (tenant_id, id),
  FOREIGN KEY (tenant_id, xml_file_id) REFERENCES finance_file (tenant_id, id)
);
CREATE INDEX invoice_partner_idx ON invoice (tenant_id, partner_id, invoice_date);
CREATE INDEX invoice_status_idx ON invoice (tenant_id, status, invoice_date);
CREATE INDEX invoice_corrects_idx ON invoice (tenant_id, partner_id, corrects_id);
CREATE INDEX invoice_reference_idx ON invoice (tenant_id, reference_type, reference_id);
-- Eine Rechnung wird höchstens einmal storniert
CREATE UNIQUE INDEX invoice_one_cancellation_idx ON invoice (tenant_id, corrects_id) WHERE kind = 'cancellation' AND status <> 'test';

CREATE TABLE invoice_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  invoice_id uuid NOT NULL,
  partner_id uuid NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  kind text NOT NULL DEFAULT 'item' CHECK (kind IN ('item', 'deduction')),
  billable_item_id uuid,
  product_id uuid,
  cost_center_id uuid,
  corrects_item_id uuid,
  deducts_invoice_id uuid,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  quantity numeric(14,3) NOT NULL CHECK (quantity <> 0),
  unit text NOT NULL CHECK (length(trim(unit)) BETWEEN 1 AND 20),
  unit_code text NOT NULL DEFAULT 'C62' CHECK (unit_code ~ '^[A-Z0-9]{2,3}$'),
  unit_price numeric(14,4) NOT NULL,
  discount_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
  net_amount numeric(14,2) NOT NULL,
  service_from date,
  service_to date,
  tax_class text NOT NULL DEFAULT 'standard' CHECK (tax_class IN ('standard', 'reduced', 'exempt')),
  supply text NOT NULL DEFAULT 'service' CHECK (supply IN ('service', 'electronic', 'onsite', 'goods', 'goods_13b')),
  -- Entscheidung samt Begründung; NULL = offen
  treatment text CHECK (treatment IN ('standard', 'reduced', 'small_business', 'reverse_charge_domestic', 'eu_service', 'eu_supply', 'third_country_service', 'export', 'exempt', 'not_taxable')),
  tax_category text CHECK (tax_category IN ('S', 'E', 'AE', 'K', 'G', 'O')),
  tax_rate numeric(5,2) CHECK (tax_rate BETWEEN 0 AND 100),
  tax_note text NOT NULL DEFAULT '',
  tax_rule text NOT NULL DEFAULT '',
  tax_rules_version text NOT NULL DEFAULT '',
  tax_manual boolean NOT NULL DEFAULT false,
  -- offen: Grund der Rückfrage; manuell: dokumentierte fachliche Begründung
  tax_reason text NOT NULL DEFAULT '',
  tax_decided_by_name text NOT NULL DEFAULT '',
  tax_decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, invoice_id, position) DEFERRABLE INITIALLY IMMEDIATE,
  CHECK (service_to >= service_from),
  CHECK ((treatment IS NULL) = (tax_category IS NULL) AND (treatment IS NULL) = (tax_rate IS NULL)),
  CHECK (NOT tax_manual OR (length(trim(tax_reason)) >= 10 AND tax_decided_at IS NOT NULL)),
  CHECK ((kind = 'deduction') = (deducts_invoice_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, partner_id, invoice_id) REFERENCES invoice (tenant_id, partner_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, partner_id, billable_item_id) REFERENCES billable_item (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, deducts_invoice_id) REFERENCES invoice (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, corrects_item_id) REFERENCES invoice_item (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
  FOREIGN KEY (tenant_id, cost_center_id) REFERENCES cost_center (tenant_id, id)
);
-- Eine Leistung kann in höchstens einer Rechnung stehen, auch bei gleichzeitigen Entwürfen
CREATE UNIQUE INDEX invoice_item_billable_idx ON invoice_item (tenant_id, billable_item_id) WHERE billable_item_id IS NOT NULL;
CREATE INDEX invoice_item_invoice_idx ON invoice_item (tenant_id, partner_id, invoice_id);
CREATE INDEX invoice_item_corrects_idx ON invoice_item (tenant_id, corrects_item_id);
CREATE INDEX invoice_item_deducts_idx ON invoice_item (tenant_id, partner_id, deducts_invoice_id);
CREATE INDEX invoice_item_product_idx ON invoice_item (tenant_id, product_id);

CREATE TABLE invoice_tax (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  invoice_id uuid NOT NULL,
  category text NOT NULL,
  rate numeric(5,2) NOT NULL,
  line_total numeric(14,2) NOT NULL,
  discount numeric(14,2) NOT NULL,
  base numeric(14,2) NOT NULL,
  tax numeric(14,2) NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, invoice_id, category, rate),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoice (tenant_id, id) ON DELETE CASCADE
);

-- Ein Abschlag wird in höchstens einer gültigen Schlussrechnung abgezogen; ein Storno der Schlussrechnung gibt ihn wieder frei
CREATE TABLE invoice_deduction (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  invoice_id uuid NOT NULL,
  advance_id uuid NOT NULL,
  released_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoice (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, advance_id) REFERENCES invoice (tenant_id, id)
);
CREATE UNIQUE INDEX invoice_deduction_active_idx ON invoice_deduction (tenant_id, advance_id) WHERE released_at IS NULL;
CREATE INDEX invoice_deduction_invoice_idx ON invoice_deduction (tenant_id, invoice_id);

-- Siegelkette: jeder festgeschriebene Beleg bindet Inhalt, Dateien und den Vorgänger
CREATE TABLE invoice_seal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  chain_no integer NOT NULL CHECK (chain_no > 0),
  invoice_id uuid NOT NULL,
  number text NOT NULL,
  -- kanonischer Inhalt als Text, genau so geprüft
  content text NOT NULL,
  content_sha256 text NOT NULL,
  pdf_sha256 text NOT NULL,
  xml_sha256 text NOT NULL DEFAULT '',
  previous_hash text NOT NULL,
  hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, chain_no),
  UNIQUE (tenant_id, invoice_id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoice (tenant_id, id)
);

CREATE FUNCTION guard_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r finance_release; t tax_period;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'issued invoice' USING ERRCODE = 'NX120'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status <> 'draft' THEN RAISE EXCEPTION 'issued invoice' USING ERRCODE = 'NX120'; END IF;
  IF TG_OP = 'UPDATE' AND NEW.partner_id <> OLD.partner_id THEN RAISE EXCEPTION 'partner is fixed' USING ERRCODE = 'check_violation'; END IF;
  -- Festgeschrieben wird nur ein vorhandener Entwurf, nie eine fertige Zeile
  IF TG_OP = 'INSERT' AND NEW.status = 'issued' THEN RAISE EXCEPTION 'issue drafts only' USING ERRCODE = 'NX120'; END IF;
  IF NEW.status = 'issued' THEN
    SELECT * INTO t FROM tax_period WHERE tenant_id = NEW.tenant_id AND valid_from <= NEW.invoice_date ORDER BY valid_from DESC LIMIT 1;
    SELECT * INTO r FROM finance_release WHERE tenant_id = NEW.tenant_id AND revoked_at IS NULL FOR SHARE;
    IF r.id IS NULL OR t.id IS NULL OR r.scheme <> t.scheme OR r.accounting <> t.accounting OR NEW.invoice_date < r.approved_on
       OR EXISTS (SELECT 1 FROM invoice_item i WHERE i.tenant_id = NEW.tenant_id AND i.invoice_id = NEW.id AND (i.treatment IS NULL OR i.treatment <> ALL (r.treatments))) THEN
      RAISE EXCEPTION 'release missing' USING ERRCODE = 'NX121';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice FOR EACH ROW EXECUTE FUNCTION guard_invoice();

-- Positionen und Steuerzeilen ändern sich nur im Entwurf; Testbelege entstehen vollständig in einer Transaktion
CREATE FUNCTION guard_invoice_part() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s record; v_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.invoice_id ELSE NEW.invoice_id END; v_tenant uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.tenant_id ELSE NEW.tenant_id END;
BEGIN
  SELECT status, created_at INTO s FROM invoice WHERE tenant_id = v_tenant AND id = v_id FOR SHARE;
  IF s.status = 'issued' OR (s.status = 'test' AND (TG_OP <> 'INSERT' OR s.created_at <> now())) THEN RAISE EXCEPTION 'issued invoice' USING ERRCODE = 'NX120'; END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER invoice_item_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_item FOR EACH ROW EXECUTE FUNCTION guard_invoice_part();
CREATE TRIGGER invoice_tax_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_tax FOR EACH ROW EXECUTE FUNCTION guard_invoice_part();
CREATE FUNCTION guard_invoice_deduction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.released_at IS NOT NULL OR (to_jsonb(NEW) - 'released_at') <> (to_jsonb(OLD) - 'released_at') THEN RAISE EXCEPTION 'deduction is fixed' USING ERRCODE = 'NX120'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invoice_deduction_guard BEFORE UPDATE ON invoice_deduction FOR EACH ROW EXECUTE FUNCTION guard_invoice_deduction();

-- ── E-Rechnung: Eingang und Prüfprotokolle ──
CREATE TABLE einvoice_inbound (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  channel text NOT NULL CHECK (channel IN ('upload', 'email')),
  mail_id uuid,
  file_id uuid NOT NULL,
  -- Kennwert des Originals: dieselbe Datei wird nur einmal abgelegt
  sha256 text NOT NULL,
  container text NOT NULL CHECK (container IN ('xml', 'pdf')),
  syntax text NOT NULL CHECK (syntax IN ('cii', 'ubl')),
  profile text NOT NULL DEFAULT '',
  number text NOT NULL DEFAULT '',
  invoice_date date,
  due_on date,
  seller_name text NOT NULL DEFAULT '',
  seller_vat_id text NOT NULL DEFAULT '',
  gross_total numeric(14,2) NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT '',
  content jsonb NOT NULL,
  issues jsonb NOT NULL DEFAULT '[]',
  supplier_id uuid,
  supplier_invoice_id uuid,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'accepted', 'rejected')),
  status_note text NOT NULL DEFAULT '',
  received_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, sha256),
  CHECK ((status = 'accepted') = (supplier_invoice_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, file_id) REFERENCES finance_file (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_invoice_id) REFERENCES supplier_invoice (tenant_id, id)
);
CREATE INDEX einvoice_inbound_status_idx ON einvoice_inbound (tenant_id, status, received_at DESC);

CREATE TABLE einvoice_check (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  invoice_id uuid,
  inbound_id uuid,
  target text NOT NULL CHECK (target IN ('xml', 'pdf')),
  tool text NOT NULL,
  tool_version text NOT NULL,
  rules_version text NOT NULL DEFAULT '',
  result text NOT NULL CHECK (result IN ('accepted', 'rejected', 'error')),
  messages jsonb NOT NULL DEFAULT '[]',
  file_sha256 text NOT NULL,
  report_file_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (num_nonnulls(invoice_id, inbound_id) = 1),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoice (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, inbound_id) REFERENCES einvoice_inbound (tenant_id, id),
  FOREIGN KEY (tenant_id, report_file_id) REFERENCES finance_file (tenant_id, id)
);
CREATE INDEX einvoice_check_invoice_idx ON einvoice_check (tenant_id, invoice_id);
CREATE INDEX einvoice_check_inbound_idx ON einvoice_check (tenant_id, inbound_id);

-- ── Offene Posten und Zahlungen ──
CREATE TABLE open_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  side text NOT NULL CHECK (side IN ('receivable', 'payable')),
  -- on_account: Guthaben aus Überzahlung; startet bei null und wird durch die Zuordnung negativ
  kind text NOT NULL DEFAULT 'document' CHECK (kind IN ('document', 'on_account')),
  partner_id uuid NOT NULL,
  invoice_id uuid,
  supplier_invoice_id uuid,
  number text NOT NULL,
  document_date date NOT NULL,
  due_on date NOT NULL,
  discount_on date,
  discount_percent numeric(5,2) NOT NULL DEFAULT 0,
  amount numeric(14,2) NOT NULL,
  -- nur durch Zuordnungen verändert
  open_amount numeric(14,2) NOT NULL,
  settled_at timestamptz,
  dunning_level smallint NOT NULL DEFAULT 0,
  first_dunned_on date,
  last_dunned_on date,
  dunning_blocked boolean NOT NULL DEFAULT false,
  dunning_note text NOT NULL DEFAULT '',
  payment_blocked boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, invoice_id),
  UNIQUE (tenant_id, supplier_invoice_id),
  CHECK (CASE kind WHEN 'on_account' THEN num_nonnulls(invoice_id, supplier_invoice_id) = 0 ELSE num_nonnulls(invoice_id, supplier_invoice_id) = 1 END),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, invoice_id) REFERENCES invoice (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, supplier_invoice_id) REFERENCES supplier_invoice (tenant_id, id)
);
CREATE INDEX open_item_open_idx ON open_item (tenant_id, side, due_on) WHERE open_amount <> 0;
CREATE INDEX open_item_partner_idx ON open_item (tenant_id, partner_id, invoice_id);

CREATE TABLE bank_statement (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  bank_account_id uuid NOT NULL,
  file_id uuid NOT NULL,
  format text NOT NULL CHECK (format IN ('camt.053', 'csv')),
  statement_id text NOT NULL DEFAULT '',
  opening_balance numeric(14,2),
  closing_balance numeric(14,2),
  entry_count integer NOT NULL,
  new_count integer NOT NULL,
  imported_by_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, bank_account_id) REFERENCES bank_account (tenant_id, id),
  FOREIGN KEY (tenant_id, file_id) REFERENCES finance_file (tenant_id, id)
);
CREATE INDEX bank_statement_account_idx ON bank_statement (tenant_id, bank_account_id, created_at DESC);

CREATE TABLE bank_transaction (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  bank_account_id uuid NOT NULL,
  statement_id uuid NOT NULL,
  -- Merkmale des Umsatzes; ein wiederholter Import erzeugt keine zweite Zeile
  fingerprint text NOT NULL,
  booked_on date NOT NULL,
  value_on date NOT NULL,
  amount numeric(14,2) NOT NULL,
  counterparty text NOT NULL DEFAULT '',
  iban text NOT NULL DEFAULT '',
  purpose text NOT NULL DEFAULT '',
  end_to_end_id text NOT NULL DEFAULT '',
  bank_reference text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'assigned', 'ignored')),
  status_note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, bank_account_id, fingerprint),
  FOREIGN KEY (tenant_id, bank_account_id) REFERENCES bank_account (tenant_id, id),
  FOREIGN KEY (tenant_id, statement_id) REFERENCES bank_statement (tenant_id, id)
);
CREATE INDEX bank_transaction_status_idx ON bank_transaction (tenant_id, status, booked_on DESC);
CREATE INDEX bank_transaction_statement_idx ON bank_transaction (tenant_id, statement_id);

CREATE TABLE payment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  -- clearing: Verrechnung ohne Geldfluss
  kind text NOT NULL CHECK (kind IN ('payment', 'refund', 'chargeback', 'clearing')),
  partner_id uuid,
  bank_account_id uuid,
  bank_transaction_id uuid,
  paid_on date NOT NULL,
  -- aus Sicht des eigenen Kontos: Eingang positiv, Ausgang negativ
  amount numeric(14,2) NOT NULL,
  allocated_amount numeric(14,2) NOT NULL DEFAULT 0,
  fee_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (fee_amount >= 0),
  reverses_id uuid,
  reference text NOT NULL DEFAULT '',
  created_by_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, bank_transaction_id),
  -- eine Zahlung wird höchstens einmal zurückgegeben
  UNIQUE (tenant_id, reverses_id),
  CHECK (CASE kind WHEN 'clearing' THEN amount = 0 ELSE amount <> 0 END),
  CHECK ((kind = 'chargeback') = (reverses_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, bank_account_id) REFERENCES bank_account (tenant_id, id),
  FOREIGN KEY (tenant_id, bank_transaction_id) REFERENCES bank_transaction (tenant_id, id),
  FOREIGN KEY (tenant_id, reverses_id) REFERENCES payment (tenant_id, id)
);
CREATE INDEX payment_partner_idx ON payment (tenant_id, partner_id, paid_on DESC);
CREATE INDEX payment_account_idx ON payment (tenant_id, bank_account_id);

CREATE TABLE payment_allocation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  payment_id uuid NOT NULL,
  open_item_id uuid NOT NULL,
  -- Minderung des offenen Betrags durch Geld, Skonto und Ausbuchung, jeweils mit dem Vorzeichen des Postens
  amount numeric(14,2) NOT NULL DEFAULT 0,
  discount numeric(14,2) NOT NULL DEFAULT 0,
  write_off numeric(14,2) NOT NULL DEFAULT 0,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (amount <> 0 OR discount <> 0 OR write_off <> 0),
  FOREIGN KEY (tenant_id, payment_id) REFERENCES payment (tenant_id, id),
  FOREIGN KEY (tenant_id, open_item_id) REFERENCES open_item (tenant_id, id)
);
CREATE INDEX payment_allocation_payment_idx ON payment_allocation (tenant_id, payment_id);
CREATE INDEX payment_allocation_item_idx ON payment_allocation (tenant_id, open_item_id);

-- Einzige Stelle, die offene Beträge ändert: sperrt Posten und Zahlung und lässt keinen Überhang zu
CREATE FUNCTION apply_allocation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE i open_item; p payment; v_open numeric; v_used numeric;
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM current_tenant() OR current_partner() IS NOT NULL THEN RAISE EXCEPTION 'tenant mismatch' USING ERRCODE = '42501'; END IF;
  SELECT * INTO i FROM open_item WHERE tenant_id = NEW.tenant_id AND id = NEW.open_item_id FOR UPDATE;
  SELECT * INTO p FROM payment WHERE tenant_id = NEW.tenant_id AND id = NEW.payment_id FOR UPDATE;
  v_open := i.open_amount - NEW.amount - NEW.discount - NEW.write_off;
  v_used := p.allocated_amount + CASE i.side WHEN 'receivable' THEN NEW.amount ELSE -NEW.amount END;
  IF i.id IS NULL OR p.id IS NULL
     OR NOT (CASE WHEN i.kind = 'on_account' THEN v_open <= 0 ELSE v_open BETWEEN least(i.amount, 0) AND greatest(i.amount, 0) END)
     -- Eine Verrechnung muss erst als Ganzes aufgehen, siehe check_clearing
     OR (p.kind <> 'clearing' AND NOT v_used BETWEEN least(p.amount, 0) AND greatest(p.amount, 0)) THEN
    RAISE EXCEPTION 'allocation exceeds open amount' USING ERRCODE = 'NX123';
  END IF;
  UPDATE open_item SET open_amount = v_open, settled_at = CASE WHEN v_open = 0 THEN now() END WHERE id = i.id;
  UPDATE payment SET allocated_amount = v_used WHERE id = p.id;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_allocation_apply BEFORE INSERT ON payment_allocation FOR EACH ROW EXECUTE FUNCTION apply_allocation();
CREATE FUNCTION check_clearing() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF (SELECT kind = 'clearing' AND allocated_amount <> 0 FROM payment WHERE id = NEW.payment_id) THEN RAISE EXCEPTION 'clearing must net to zero' USING ERRCODE = 'NX123'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER payment_allocation_clearing AFTER INSERT ON payment_allocation DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_clearing();

-- Freigegebene Eingangsrechnungen werden zu Kreditorenposten; die Freigabe selbst gehört dem Einkauf
CREATE FUNCTION sync_supplier_open_item() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_amount numeric := CASE NEW.kind WHEN 'credit_note' THEN -abs(NEW.gross_total) ELSE NEW.gross_total END; t record; i open_item;
BEGIN
  IF NEW.status = 'approved' AND (TG_OP = 'INSERT' OR OLD.status <> 'approved') THEN
    SELECT x.discount_days, x.discount_percent, x.net_days INTO t FROM business_partner b LEFT JOIN payment_term x ON x.tenant_id = b.tenant_id AND x.id = b.payment_term_id WHERE b.tenant_id = NEW.tenant_id AND b.id = NEW.supplier_id;
    INSERT INTO open_item (tenant_id, side, partner_id, supplier_invoice_id, number, document_date, due_on, discount_on, discount_percent, amount, open_amount)
      VALUES (NEW.tenant_id, 'payable', NEW.supplier_id, NEW.id, NEW.number, NEW.invoice_date, coalesce(NEW.due_on, NEW.invoice_date + coalesce(t.net_days, 0)),
              CASE WHEN t.discount_percent > 0 AND v_amount > 0 THEN NEW.invoice_date + t.discount_days END, CASE WHEN v_amount > 0 THEN coalesce(t.discount_percent, 0) ELSE 0 END, v_amount, v_amount)
      ON CONFLICT (tenant_id, supplier_invoice_id) DO UPDATE SET amount = excluded.amount, open_amount = excluded.open_amount, due_on = excluded.due_on, settled_at = NULL;
    INSERT INTO job (tenant_id, kind, key, ref_id) VALUES (NEW.tenant_id, 'finance.supplier_invoice', format('finance.supplier_invoice:%s:%s', NEW.id, NEW.version), NEW.id) ON CONFLICT DO NOTHING;
  ELSIF TG_OP = 'UPDATE' AND OLD.status = 'approved' THEN
    SELECT * INTO i FROM open_item WHERE tenant_id = NEW.tenant_id AND supplier_invoice_id = NEW.id FOR UPDATE;
    IF NEW.status = 'approved' AND (NEW.gross_total, NEW.supplier_id, NEW.kind) IS NOT DISTINCT FROM (OLD.gross_total, OLD.supplier_id, OLD.kind) THEN RETURN NULL; END IF;
    IF NEW.status = 'approved' OR i.open_amount <> i.amount OR EXISTS (SELECT 1 FROM payment_run_item x WHERE x.tenant_id = NEW.tenant_id AND x.open_item_id = i.id AND x.active) THEN
      RAISE EXCEPTION 'supplier invoice already in payment' USING ERRCODE = 'NX126';
    END IF;
    UPDATE open_item SET amount = 0, open_amount = 0, settled_at = now() WHERE id = i.id;
    INSERT INTO job (tenant_id, kind, key, ref_id) VALUES (NEW.tenant_id, 'finance.supplier_invoice', format('finance.supplier_invoice:%s:%s', NEW.id, NEW.version), NEW.id) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER supplier_invoice_open_item AFTER INSERT OR UPDATE ON supplier_invoice FOR EACH ROW EXECUTE FUNCTION sync_supplier_open_item();

-- ── Zahlläufe: SEPA-Dateien zum Einreichen bei der Bank ──
CREATE TABLE payment_run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('transfer', 'direct_debit')),
  scheme text CHECK (scheme IN ('CORE', 'B2B')),
  bank_account_id uuid NOT NULL,
  execution_on date NOT NULL,
  -- exported: Datei erzeugt; ob die Bank sie ausgeführt hat, zeigt erst der Kontoauszug
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'exported', 'cancelled')),
  total numeric(14,2) NOT NULL DEFAULT 0,
  item_count integer NOT NULL DEFAULT 0,
  file_id uuid,
  released_by_name text NOT NULL DEFAULT '',
  released_at timestamptz,
  status_note text NOT NULL DEFAULT '',
  created_by_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK ((kind = 'direct_debit') = (scheme IS NOT NULL)),
  CHECK (status <> 'exported' OR file_id IS NOT NULL),
  FOREIGN KEY (tenant_id, bank_account_id) REFERENCES bank_account (tenant_id, id),
  FOREIGN KEY (tenant_id, file_id) REFERENCES finance_file (tenant_id, id)
);
CREATE TABLE payment_run_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  run_id uuid NOT NULL,
  open_item_id uuid NOT NULL,
  partner_id uuid NOT NULL,
  mandate_id uuid,
  holder text NOT NULL,
  iban text NOT NULL,
  bic text NOT NULL DEFAULT '',
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  discount numeric(14,2) NOT NULL DEFAULT 0,
  end_to_end_id text NOT NULL,
  purpose text NOT NULL,
  sequence text CHECK (sequence IN ('FRST', 'RCUR', 'OOFF')),
  -- false nach Abbruch oder Ausgleich
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, end_to_end_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES payment_run (tenant_id, id),
  FOREIGN KEY (tenant_id, open_item_id) REFERENCES open_item (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, mandate_id) REFERENCES sepa_mandate (tenant_id, partner_id, id)
);
-- Ein Posten steht nie in zwei laufenden Zahlläufen
CREATE UNIQUE INDEX payment_run_item_active_idx ON payment_run_item (tenant_id, open_item_id) WHERE active;
CREATE INDEX payment_run_item_run_idx ON payment_run_item (tenant_id, run_id);
CREATE INDEX payment_run_item_partner_idx ON payment_run_item (tenant_id, partner_id, mandate_id);

-- ── Mahnwesen ──
CREATE TABLE base_rate (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  valid_from date NOT NULL CHECK (extract(day FROM valid_from) = 1 AND extract(month FROM valid_from) IN (1, 7)),
  rate numeric(5,2) NOT NULL CHECK (rate BETWEEN -5 AND 20),
  source text NOT NULL CHECK (length(trim(source)) BETWEEN 5 AND 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, valid_from)
);
CREATE TABLE dunning_level (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  level smallint NOT NULL CHECK (level BETWEEN 1 AND 5),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  days_after_due integer NOT NULL CHECK (days_after_due BETWEEN 1 AND 365),
  payment_days integer NOT NULL DEFAULT 7 CHECK (payment_days BETWEEN 0 AND 60),
  text text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, level)
);
CREATE TABLE dunning_run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  day date NOT NULL,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'released', 'discarded')),
  created_by_name text NOT NULL,
  released_by_name text NOT NULL DEFAULT '',
  released_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number)
);
CREATE UNIQUE INDEX dunning_run_one_open_idx ON dunning_run (tenant_id) WHERE status = 'proposed';
CREATE TABLE dunning_notice (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  run_id uuid NOT NULL,
  partner_id uuid NOT NULL,
  level smallint NOT NULL,
  consumer boolean NOT NULL,
  selected boolean NOT NULL DEFAULT true,
  open_total numeric(14,2) NOT NULL,
  interest_total numeric(14,2) NOT NULL DEFAULT 0,
  pay_until date NOT NULL,
  -- offene Hinweise, z. B. fehlender Basiszinssatz
  hints text[] NOT NULL DEFAULT '{}',
  file_id uuid,
  sent_to text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, run_id, partner_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES dunning_run (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, file_id) REFERENCES finance_file (tenant_id, id)
);
CREATE INDEX dunning_notice_partner_idx ON dunning_notice (tenant_id, partner_id);
CREATE TABLE dunning_notice_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  notice_id uuid NOT NULL,
  open_item_id uuid NOT NULL,
  level smallint NOT NULL,
  open_amount numeric(14,2) NOT NULL,
  days_overdue integer NOT NULL,
  interest_from date,
  interest numeric(14,2) NOT NULL DEFAULT 0,
  -- Zeiträume, Sätze und Beträge der Zinsrechnung zum Nachvollziehen
  interest_detail jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, notice_id, open_item_id),
  FOREIGN KEY (tenant_id, notice_id) REFERENCES dunning_notice (tenant_id, id),
  FOREIGN KEY (tenant_id, open_item_id) REFERENCES open_item (tenant_id, id)
);
CREATE INDEX dunning_notice_item_item_idx ON dunning_notice_item (tenant_id, open_item_id);

-- ── Optionale doppelte Buchführung ──
CREATE TABLE ledger_account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  -- fachliche Aufgabe im Buchungsschema; leer bei eigenen Konten
  role text NOT NULL DEFAULT '',
  number text NOT NULL CHECK (number ~ '^[0-9]{4,8}$'),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  type text NOT NULL CHECK (type IN ('asset', 'liability', 'revenue', 'expense')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number)
);
CREATE UNIQUE INDEX ledger_account_role_idx ON ledger_account (tenant_id, role) WHERE role <> '';
CREATE TABLE posting_period (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  -- erster Tag des Monats
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_by_name text NOT NULL DEFAULT '',
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, month)
);
CREATE TABLE journal_entry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  entry_no integer NOT NULL,
  posted_on date NOT NULL,
  source_type text NOT NULL CHECK (source_type IN ('invoice', 'supplier_invoice', 'payment', 'manual', 'reversal')),
  source_id uuid,
  -- Unterscheidet mehrere Buchungen desselben Vorgangs; verhindert doppeltes Buchen
  source_key text NOT NULL DEFAULT '',
  document text NOT NULL DEFAULT '',
  text text NOT NULL CHECK (length(trim(text)) BETWEEN 1 AND 200),
  reverses_id uuid,
  created_by_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, entry_no),
  UNIQUE (tenant_id, reverses_id),
  FOREIGN KEY (tenant_id, reverses_id) REFERENCES journal_entry (tenant_id, id)
);
CREATE UNIQUE INDEX journal_entry_source_idx ON journal_entry (tenant_id, source_type, source_id, source_key) WHERE source_id IS NOT NULL;
CREATE INDEX journal_entry_day_idx ON journal_entry (tenant_id, posted_on);
CREATE TABLE journal_line (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  entry_id uuid NOT NULL,
  position smallint NOT NULL,
  account_id uuid NOT NULL,
  partner_id uuid,
  cost_center_id uuid,
  debit numeric(14,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit numeric(14,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, entry_id, position),
  CHECK ((debit = 0) <> (credit = 0)),
  FOREIGN KEY (tenant_id, entry_id) REFERENCES journal_entry (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES ledger_account (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, cost_center_id) REFERENCES cost_center (tenant_id, id)
);
CREATE INDEX journal_line_account_idx ON journal_line (tenant_id, account_id);
CREATE INDEX journal_line_partner_idx ON journal_line (tenant_id, partner_id);

CREATE FUNCTION guard_journal_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Sperre gegen gleichzeitigen Abschluss des Monats
  INSERT INTO posting_period (tenant_id, month) VALUES (NEW.tenant_id, date_trunc('month', NEW.posted_on)::date) ON CONFLICT DO NOTHING;
  IF (SELECT status FROM posting_period WHERE tenant_id = NEW.tenant_id AND month = date_trunc('month', NEW.posted_on)::date FOR SHARE) = 'closed' THEN
    RAISE EXCEPTION 'period closed' USING ERRCODE = 'NX125';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER journal_entry_guard BEFORE INSERT ON journal_entry FOR EACH ROW EXECUTE FUNCTION guard_journal_entry();
CREATE FUNCTION check_journal_balance() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_entry uuid := CASE TG_TABLE_NAME WHEN 'journal_entry' THEN NEW.id ELSE (to_jsonb(NEW) ->> 'entry_id')::uuid END;
BEGIN
  IF (SELECT count(*) < 2 OR sum(debit) <> sum(credit) FROM journal_line WHERE tenant_id = NEW.tenant_id AND entry_id = v_entry) THEN
    RAISE EXCEPTION 'entry is not balanced' USING ERRCODE = 'NX124';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER journal_entry_balance AFTER INSERT ON journal_entry DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_journal_balance();
CREATE CONSTRAINT TRIGGER journal_line_balance AFTER INSERT ON journal_line DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_journal_balance();

-- ── Anhänge ausgehender E-Mails ──
CREATE TABLE mail_file (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  mail_id uuid NOT NULL,
  file_id uuid NOT NULL,
  invoice_id uuid,
  notice_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, mail_id, file_id),
  FOREIGN KEY (tenant_id, mail_id) REFERENCES mail_outbound (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, file_id) REFERENCES finance_file (tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoice (tenant_id, id),
  FOREIGN KEY (tenant_id, notice_id) REFERENCES dunning_notice (tenant_id, id)
);
CREATE INDEX mail_file_invoice_idx ON mail_file (tenant_id, invoice_id);
CREATE INDEX mail_file_notice_idx ON mail_file (tenant_id, notice_id);

-- ── Schutz ──
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bank_account','finance_settings','partner_finance','partner_bank_account','sepa_mandate','invoice','invoice_item','einvoice_inbound','open_item','bank_transaction','payment_run','dunning_level','dunning_run','dunning_notice','ledger_account','posting_period'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
  END LOOP;
  -- Nachträgliche Änderung ausgeschlossen, auch für die Eigentümerrolle
  FOREACH t IN ARRAY ARRAY['finance_file','invoice_seal','einvoice_check','bank_statement','payment_allocation','journal_entry','journal_line'] LOOP
    EXECUTE format('CREATE TRIGGER %I_immutable BEFORE UPDATE%s ON %I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t, CASE t WHEN 'einvoice_check' THEN '' ELSE ' OR DELETE' END, t);
    EXECUTE format('CREATE TRIGGER %I_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_change()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['finance_file','bank_account','finance_settings','tax_period','finance_release','partner_finance','partner_bank_account','sepa_mandate','invoice','invoice_item','invoice_tax','invoice_deduction','invoice_seal','einvoice_inbound','einvoice_check',
    'open_item','bank_statement','bank_transaction','payment','payment_allocation','payment_run','payment_run_item','base_rate','dunning_level','dunning_run','dunning_notice','dunning_notice_item','ledger_account','posting_period','journal_entry','journal_line','mail_file'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row(%s)', t, t,
      CASE t WHEN 'finance_file' THEN '''content''' WHEN 'invoice_seal' THEN '''content''' WHEN 'einvoice_inbound' THEN '''content''' WHEN 'einvoice_check' THEN '''messages''' ELSE '' END);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT ON finance_file, finance_release, invoice_seal, einvoice_check, bank_statement, payment, payment_allocation, base_rate, dunning_notice_item, journal_entry, journal_line, mail_file, payment_run_item TO nexora_app;
GRANT UPDATE (revoked_at, revoked_by_name, revoke_reason) ON finance_release TO nexora_app;
GRANT UPDATE (active) ON payment_run_item TO nexora_app;
GRANT SELECT, INSERT, UPDATE ON bank_account, partner_finance, partner_bank_account, sepa_mandate, einvoice_inbound, bank_transaction, payment_run, dunning_level, dunning_run, dunning_notice, ledger_account, posting_period TO nexora_app;
GRANT SELECT, UPDATE ON finance_settings TO nexora_app;
GRANT SELECT, INSERT, DELETE ON tax_period TO nexora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON invoice, invoice_item, invoice_tax TO nexora_app;
GRANT SELECT, INSERT ON invoice_deduction, open_item TO nexora_app;
GRANT UPDATE (released_at) ON invoice_deduction TO nexora_app;
-- offene Beträge ändert nur apply_allocation bzw. sync_supplier_open_item
GRANT UPDATE (dunning_level, first_dunned_on, last_dunned_on, dunning_blocked, dunning_note, payment_blocked, amount, open_amount, due_on, settled_at) ON open_item TO nexora_app;
GRANT INSERT ON job TO nexora_app;

-- Die Anwendung darf offene Beträge nicht am Zuordnungsweg vorbei setzen
CREATE FUNCTION guard_open_item() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.open_amount IS DISTINCT FROM OLD.open_amount AND pg_trigger_depth() < 2 THEN RAISE EXCEPTION 'open amount follows allocations' USING ERRCODE = 'NX123'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER open_item_guard BEFORE UPDATE ON open_item FOR EACH ROW EXECUTE FUNCTION guard_open_item();

-- ── Grundeinstellungen je Mandant ──
CREATE FUNCTION provision_finance(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES
    (p_tenant, 'invoice', 'RE-', 100001, 999999), (p_tenant, 'invoice_test', 'TEST-', 1, 999999), (p_tenant, 'dunning', 'MA-', 1001, 999999), (p_tenant, 'payment_run', 'ZL-', 1001, 999999), (p_tenant, 'journal', '', 1, 99999999);
  INSERT INTO finance_settings (tenant_id) VALUES (p_tenant);
  INSERT INTO dunning_level (tenant_id, level, name, days_after_due, payment_days, text) VALUES
    (p_tenant, 1, 'Zahlungserinnerung', 7, 7, 'Sicher haben Sie es nur übersehen: Die folgenden Rechnungen sind noch offen. Bitte überweisen Sie den Betrag.'),
    (p_tenant, 2, '1. Mahnung', 21, 7, 'Trotz unserer Erinnerung sind die folgenden Rechnungen noch offen. Bitte gleichen Sie den Betrag bis zum genannten Tag aus.'),
    (p_tenant, 3, '2. Mahnung', 35, 7, 'Die folgenden Rechnungen sind weiterhin offen. Bitte gleichen Sie den Betrag bis zum genannten Tag aus. Andernfalls prüfen wir weitere Schritte.');
  INSERT INTO base_rate (tenant_id, valid_from, rate, source) VALUES
    (p_tenant, '2025-01-01', 2.27, 'Deutsche Bundesbank, Basiszinssatz nach § 247 BGB (über Sekundärquelle geprüft)'),
    (p_tenant, '2025-07-01', 1.27, 'Deutsche Bundesbank, Bekanntgabe zum 1. Juli 2025'),
    (p_tenant, '2026-01-01', 1.27, 'Deutsche Bundesbank, Bekanntgabe zum 1. Januar 2026'),
    (p_tenant, '2026-07-01', 1.52, 'Deutsche Bundesbank, Bekanntgabe zum 1. Juli 2026');
$$;
REVOKE EXECUTE ON FUNCTION provision_finance(uuid) FROM PUBLIC;
SELECT provision_finance(id) FROM tenant;
