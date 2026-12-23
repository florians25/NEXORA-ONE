-- Verträge, Abrechnungsläufe, Vertragskonten, Stundensätze, Vertragsdeckung und Fremdkosten.

-- Fachliche Fehlercodes der Trigger, in errors.ts übersetzt:
--   NX131 Guthaben reicht nicht, NX132 Kostenaufteilung stimmt nicht mit der Eingangsrechnung überein, NX133 Eintrag ist abgeschlossen,
--   NX134 Pausen überschneiden sich

-- ── Vertrag ──
CREATE TABLE contract (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  number text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('managed_services', 'support', 'maintenance', 'hosting', 'cloud_license', 'backup', 'device_rental', 'retainer', 'hour_quota', 'sla')),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  -- für den Kunden sichtbar
  description text NOT NULL DEFAULT '',
  internal_note text NOT NULL DEFAULT '',
  customer_reference text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused', 'terminated', 'ended', 'cancelled')),
  start_date date NOT NULL,
  -- fest vereinbartes Ende; NULL = Erstlaufzeit mit Verlängerung oder unbefristet
  end_date date,
  -- ab hier rechnet Nexora One ab, z. B. nach Übernahme aus einem Altsystem
  billing_from date NOT NULL,
  min_term_months integer NOT NULL DEFAULT 0 CHECK (min_term_months BETWEEN 0 AND 120),
  renewal_months integer NOT NULL DEFAULT 0 CHECK (renewal_months BETWEEN 0 AND 60),
  notice_count integer NOT NULL DEFAULT 1 CHECK (notice_count BETWEEN 0 AND 365),
  notice_unit text NOT NULL DEFAULT 'month' CHECK (notice_unit IN ('day', 'month')),
  notice_to text NOT NULL DEFAULT 'term_end' CHECK (notice_to IN ('term_end', 'month_end')),
  -- Kündigung: Zugang und wirksames Ende
  terminated_on date,
  termination_end date,
  terminated_by text CHECK (terminated_by IN ('customer', 'provider')),
  termination_reason text NOT NULL DEFAULT '',
  effective_end date GENERATED ALWAYS AS (coalesce(termination_end, end_date)) STORED,
  -- Partnerart beim Abschluss; steuert, welche Regeln nur für Unternehmen gelten
  consumer boolean NOT NULL DEFAULT false,
  consumer_confirmed_by text NOT NULL DEFAULT '',
  sla_policy_id uuid,
  owner_id uuid,
  -- Deckung nur für zugeordnete Geräte
  devices_only boolean NOT NULL DEFAULT false,
  currency char(3) NOT NULL DEFAULT 'EUR' CHECK (currency = 'EUR'),
  -- abgeleitet und bei jeder Änderung sowie täglich erneuert, damit Listen danach sortieren
  monthly_value numeric(14,2) NOT NULL DEFAULT 0,
  term_end date,
  notice_by date,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, id),
  UNIQUE (tenant_id, number),
  CHECK (end_date >= start_date),
  CHECK (billing_from >= start_date),
  CHECK (termination_end >= start_date),
  CHECK ((terminated_on IS NULL) = (termination_end IS NULL) AND (terminated_on IS NULL) = (terminated_by IS NULL)),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, sla_policy_id) REFERENCES sla_policy (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX contract_partner_idx ON contract (tenant_id, partner_id, status);
CREATE INDEX contract_status_idx ON contract (tenant_id, status, notice_by);

-- ── Vertragskonto: Geld- oder Zeitkontingent ──
CREATE TABLE contract_account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  -- money: Euro netto, time: Minuten
  unit text NOT NULL CHECK (unit IN ('money', 'time')),
  valid_from date NOT NULL,
  valid_to date,
  -- vereinbartes Budget, z. B. Jahresbetrag; Teilzahlungen ergeben die Differenz
  planned_amount numeric(14,2) CHECK (planned_amount > 0),
  -- wiederkehrende Gutschrift je Periode, z. B. 10 Stunden im Monat
  grant_amount numeric(14,2) CHECK (grant_amount > 0),
  grant_interval_months integer NOT NULL DEFAULT 1 CHECK (grant_interval_months BETWEEN 1 AND 60),
  -- Mehrverbrauch: berechnen, bis zur Grenze überziehen oder zur Klärung sperren. Die Leistung selbst wird nie gesperrt.
  overdraft_rule text NOT NULL DEFAULT 'bill' CHECK (overdraft_rule IN ('bill', 'allow', 'block')),
  overdraft_limit numeric(14,2) NOT NULL DEFAULT 0 CHECK (overdraft_limit >= 0),
  -- Preis je Stunde (Zeit) beim Ausgleich einer Überziehung
  overage_price numeric(14,4) CHECK (overage_price >= 0),
  -- Restguthaben beim Periodenwechsel
  rollover_rule text NOT NULL DEFAULT 'keep' CHECK (rollover_rule IN ('keep', 'limit', 'expire')),
  rollover_limit numeric(14,2) CHECK (rollover_limit >= 0),
  -- Fundstelle im Vertrag; ohne sie verfällt nichts
  rollover_clause text NOT NULL DEFAULT '',
  low_balance numeric(14,2) CHECK (low_balance >= 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, contract_id, id),
  CHECK (valid_to >= valid_from),
  CHECK (rollover_rule = 'keep' OR length(trim(rollover_clause)) > 0),
  CHECK (rollover_rule <> 'limit' OR rollover_limit IS NOT NULL),
  FOREIGN KEY (tenant_id, partner_id, contract_id) REFERENCES contract (tenant_id, partner_id, id)
);
CREATE INDEX contract_account_contract_idx ON contract_account (tenant_id, partner_id, contract_id);

-- Unveränderliches Journal. Guthaben = Summe amount, reserviert = Summe reserved, frei = Differenz.
CREATE TABLE contract_entry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  account_id uuid NOT NULL,
  type text NOT NULL CHECK (type IN ('opening', 'payment', 'grant', 'consumption', 'reserve', 'release', 'refund', 'reversal', 'correction', 'carryover', 'expiry', 'settlement')),
  amount numeric(14,2) NOT NULL DEFAULT 0,
  reserved numeric(14,2) NOT NULL DEFAULT 0,
  -- Stand nach der Buchung, vom Trigger unter Sperre berechnet
  balance_after numeric(14,2) NOT NULL DEFAULT 0,
  reserved_after numeric(14,2) NOT NULL DEFAULT 0,
  booked_on date NOT NULL,
  -- Leistungszeitraum, getrennt vom Buchungstag und vom Zahlungstag
  service_from date,
  service_to date,
  document_type text NOT NULL DEFAULT '' CHECK (document_type = '' OR document_type ~ '^[a-z_]{3,40}$'),
  document_id uuid,
  document_label text NOT NULL DEFAULT '',
  -- angewandte Buchungsregel, in docs/module/vertraege.md mit Quelle beschrieben
  rule text NOT NULL CHECK (rule ~ '^[a-z_]{3,40}$'),
  -- Rechenweg und bei Zahlungen Brutto und Steuer des Belegs
  detail jsonb NOT NULL DEFAULT '{}',
  note text NOT NULL DEFAULT '',
  origin_id uuid,
  -- Idempotenzschlüssel je Konto
  key text NOT NULL CHECK (length(key) BETWEEN 1 AND 200),
  approved_by_name text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, account_id, id),
  UNIQUE (tenant_id, account_id, key),
  CHECK (service_to >= service_from),
  CHECK ((type = 'reversal') <= (origin_id IS NOT NULL)),
  CHECK (CASE type
    WHEN 'reserve' THEN amount = 0 AND reserved > 0 WHEN 'release' THEN amount = 0 AND reserved < 0
    WHEN 'consumption' THEN amount < 0 AND reserved = 0 WHEN 'refund' THEN amount < 0 AND reserved = 0 WHEN 'expiry' THEN amount < 0 AND reserved = 0
    WHEN 'opening' THEN amount > 0 AND reserved = 0 WHEN 'payment' THEN amount > 0 AND reserved = 0 WHEN 'grant' THEN amount > 0 AND reserved = 0 WHEN 'settlement' THEN amount > 0 AND reserved = 0
    WHEN 'reversal' THEN amount <> 0 OR reserved <> 0 ELSE amount <> 0 AND reserved = 0 END),
  FOREIGN KEY (tenant_id, partner_id, contract_id, account_id) REFERENCES contract_account (tenant_id, partner_id, contract_id, id),
  FOREIGN KEY (tenant_id, account_id, origin_id) REFERENCES contract_entry (tenant_id, account_id, id)
);
CREATE INDEX contract_entry_account_idx ON contract_entry (tenant_id, account_id, seq);
CREATE INDEX contract_entry_document_idx ON contract_entry (tenant_id, document_type, document_id);
CREATE UNIQUE INDEX contract_entry_one_reversal ON contract_entry (tenant_id, origin_id) WHERE type = 'reversal';

-- Bucht unter Sperre des Kontos: gleichzeitige Verbräuche sehen einander, das Guthaben wird nie doppelt verwendet
CREATE FUNCTION post_contract_entry() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE a contract_account; o contract_entry; b numeric; r numeric;
BEGIN
  SELECT * INTO a FROM contract_account WHERE id = NEW.account_id AND tenant_id = NEW.tenant_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NEW; END IF; -- der Fremdschlüssel meldet den Fehler
  SELECT coalesce(sum(amount), 0), coalesce(sum(reserved), 0) INTO b, r FROM contract_entry WHERE tenant_id = NEW.tenant_id AND account_id = NEW.account_id;
  IF NEW.type = 'reversal' THEN
    SELECT * INTO o FROM contract_entry WHERE id = NEW.origin_id AND tenant_id = NEW.tenant_id;
    IF o.type = 'reversal' OR NEW.amount <> -o.amount OR NEW.reserved <> -o.reserved THEN RAISE EXCEPTION 'reversal must mirror its origin' USING ERRCODE = '23514'; END IF;
  END IF;
  NEW.balance_after := b + NEW.amount;
  NEW.reserved_after := r + NEW.reserved;
  IF NEW.reserved_after < 0 THEN RAISE EXCEPTION 'more released than reserved' USING ERRCODE = 'NX131'; END IF;
  -- Storno und Korrektur dürfen ins Minus führen, z. B. nach geplatzter Zahlung
  IF NEW.type NOT IN ('reversal', 'correction') AND (NEW.amount < 0 OR NEW.reserved > 0)
     AND NEW.balance_after - NEW.reserved_after < (CASE WHEN a.overdraft_rule = 'allow' AND NEW.type = 'consumption' THEN -a.overdraft_limit ELSE 0 END)
    THEN RAISE EXCEPTION 'balance exceeded' USING ERRCODE = 'NX131'; END IF;
  NEW.created_by_name := coalesce((SELECT display_name FROM app_user WHERE id = current_actor()), 'System');
  RETURN NEW;
END $$;
CREATE TRIGGER contract_entry_post BEFORE INSERT ON contract_entry FOR EACH ROW EXECUTE FUNCTION post_contract_entry();
CREATE TRIGGER contract_entry_immutable BEFORE UPDATE OR DELETE ON contract_entry FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER contract_entry_no_truncate BEFORE TRUNCATE ON contract_entry FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- Manuelle Buchung: beantragt mit Beleghinweis, erst die Freigabe schreibt ins Journal
CREATE TABLE contract_booking (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  account_id uuid NOT NULL,
  type text NOT NULL CHECK (type IN ('opening', 'payment', 'refund', 'correction')),
  amount numeric(14,2) NOT NULL CHECK (amount <> 0),
  gross_amount numeric(14,2),
  tax_amount numeric(14,2),
  booked_on date NOT NULL,
  document_label text NOT NULL CHECK (length(trim(document_label)) BETWEEN 1 AND 200),
  note text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  decision_note text NOT NULL DEFAULT '',
  decided_by_name text NOT NULL DEFAULT '',
  decided_at timestamptz,
  entry_id uuid,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (type = 'correction' OR (amount < 0) = (type = 'refund')),
  CHECK ((status = 'approved') = (entry_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, partner_id, contract_id, account_id) REFERENCES contract_account (tenant_id, partner_id, contract_id, id),
  FOREIGN KEY (tenant_id, entry_id) REFERENCES contract_entry (tenant_id, id)
);
CREATE INDEX contract_booking_account_idx ON contract_booking (tenant_id, partner_id, contract_id, account_id);
CREATE INDEX contract_booking_entry_idx ON contract_booking (tenant_id, entry_id);

-- ── Positionen mit Fassungen ──
CREATE TABLE contract_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  product_id uuid,
  cost_center_id uuid,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  unit text NOT NULL DEFAULT 'Stück' CHECK (length(trim(unit)) BETWEEN 1 AND 20),
  unit_code text NOT NULL DEFAULT 'C62' CHECK (unit_code ~ '^[A-Z0-9]{2,3}$'),
  tax_class text NOT NULL DEFAULT 'standard' CHECK (tax_class IN ('standard', 'reduced', 'exempt')),
  addon boolean NOT NULL DEFAULT false,
  valid_from date NOT NULL,
  valid_to date,
  interval_months integer NOT NULL DEFAULT 1 CHECK (interval_months BETWEEN 1 AND 60),
  timing text NOT NULL DEFAULT 'advance' CHECK (timing IN ('advance', 'arrears')),
  alignment text NOT NULL DEFAULT 'calendar' CHECK (alignment IN ('calendar', 'start')),
  proration text NOT NULL CHECK (proration IN ('daily', 'thirtieth', 'full', 'free')),
  -- agreed: vereinbarter Preis; cost_plus: zugeordnete, freigegebene Fremdkosten mit Aufschlag
  price_model text NOT NULL DEFAULT 'agreed' CHECK (price_model IN ('agreed', 'cost_plus')),
  markup_percent numeric(6,2) NOT NULL DEFAULT 0 CHECK (markup_percent BETWEEN 0 AND 1000),
  -- invoice: in den Fakturavorrat; account: vom Vertragskonto abbuchen
  settlement text NOT NULL DEFAULT 'invoice' CHECK (settlement IN ('invoice', 'account')),
  account_id uuid,
  -- erwartete Fremdkosten je Periode, nie für Kunden
  supplier_id uuid,
  planned_cost numeric(14,2) CHECK (planned_cost >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, contract_id, id),
  -- valid_to vor valid_from: Position entfällt vollständig
  CHECK ((settlement = 'account') = (account_id IS NOT NULL)),
  CHECK (price_model = 'agreed' OR timing = 'arrears'),
  FOREIGN KEY (tenant_id, partner_id, contract_id) REFERENCES contract (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, contract_id, account_id) REFERENCES contract_account (tenant_id, partner_id, contract_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
  FOREIGN KEY (tenant_id, cost_center_id) REFERENCES cost_center (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES business_partner (tenant_id, id)
);
CREATE INDEX contract_item_contract_idx ON contract_item (tenant_id, partner_id, contract_id, position);
CREATE INDEX contract_item_product_idx ON contract_item (tenant_id, product_id);
CREATE INDEX contract_item_supplier_idx ON contract_item (tenant_id, supplier_id);

-- Menge und Preis ab einem Stichtag. Nur Ergänzung: gleicher Stichtag, jüngere Fassung gilt.
CREATE TABLE contract_item_version (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  item_id uuid NOT NULL,
  valid_from date NOT NULL,
  quantity numeric(14,3) NOT NULL CHECK (quantity >= 0),
  min_quantity numeric(14,3) NOT NULL DEFAULT 0 CHECK (min_quantity >= 0),
  unit_price numeric(14,4) NOT NULL CHECK (unit_price >= 0),
  discount_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
  reason text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, contract_id, item_id) REFERENCES contract_item (tenant_id, partner_id, contract_id, id)
);
CREATE INDEX contract_item_version_idx ON contract_item_version (tenant_id, partner_id, contract_id, item_id, valid_from, seq);
CREATE TRIGGER contract_item_version_stamp BEFORE INSERT ON contract_item_version FOR EACH ROW EXECUTE FUNCTION stamp_creator();
-- Löschen nur im Entwurf; danach ist jede Fassung Teil der Vertragsgeschichte
CREATE FUNCTION guard_contract_part() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' AND (SELECT status FROM contract WHERE id = OLD.contract_id AND tenant_id = OLD.tenant_id) = 'draft' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'contract history is final' USING ERRCODE = 'NX133';
END $$;
CREATE TRIGGER contract_item_version_guard BEFORE UPDATE OR DELETE ON contract_item_version FOR EACH ROW EXECUTE FUNCTION guard_contract_part();
CREATE TRIGGER contract_item_guard BEFORE DELETE ON contract_item FOR EACH ROW EXECUTE FUNCTION guard_contract_part();

CREATE TABLE contract_pause (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  first_day date NOT NULL,
  last_day date,
  -- ohne Aussetzung laufen die Entgelte während der Pause weiter
  suspend_billing boolean NOT NULL DEFAULT true,
  reason text NOT NULL CHECK (length(trim(reason)) > 0),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (last_day >= first_day),
  FOREIGN KEY (tenant_id, partner_id, contract_id) REFERENCES contract (tenant_id, partner_id, id)
);
CREATE INDEX contract_pause_contract_idx ON contract_pause (tenant_id, partner_id, contract_id);
-- Pausen eines Vertrags überschneiden sich nicht; die Vertragszeile ordnet gleichzeitige Eingaben
CREATE FUNCTION guard_contract_pause() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM 1 FROM contract WHERE id = NEW.contract_id AND tenant_id = NEW.tenant_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM contract_pause WHERE tenant_id = NEW.tenant_id AND contract_id = NEW.contract_id AND id <> NEW.id
             AND daterange(first_day, last_day, '[]') && daterange(NEW.first_day, NEW.last_day, '[]'))
    THEN RAISE EXCEPTION 'pauses overlap' USING ERRCODE = 'NX134'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER contract_pause_guard BEFORE INSERT OR UPDATE ON contract_pause FOR EACH ROW EXECUTE FUNCTION guard_contract_pause();
CREATE TRIGGER contract_pause_stamp BEFORE INSERT ON contract_pause FOR EACH ROW EXECUTE FUNCTION stamp_creator();

-- Vertragsgeschichte: jede wirksame Änderung mit Stand aller Positionen
CREATE TABLE contract_version (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  number integer NOT NULL CHECK (number > 0),
  valid_from date NOT NULL,
  change text NOT NULL CHECK (change IN ('activation', 'item_changed', 'item_added', 'item_ended', 'terms', 'paused', 'resumed', 'terminated', 'termination_withdrawn')),
  summary text NOT NULL DEFAULT '',
  snapshot jsonb NOT NULL,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, contract_id, number),
  FOREIGN KEY (tenant_id, partner_id, contract_id) REFERENCES contract (tenant_id, partner_id, id)
);
CREATE INDEX contract_version_contract_idx ON contract_version (tenant_id, partner_id, contract_id);
CREATE TRIGGER contract_version_stamp BEFORE INSERT ON contract_version FOR EACH ROW EXECUTE FUNCTION stamp_creator();
CREATE TRIGGER contract_version_immutable BEFORE UPDATE OR DELETE ON contract_version FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER contract_version_no_truncate BEFORE TRUNCATE ON contract_version FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

CREATE TABLE contract_ci (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  ci_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, contract_id, ci_id),
  FOREIGN KEY (tenant_id, partner_id, contract_id) REFERENCES contract (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, ci_id) REFERENCES configuration_item (tenant_id, partner_id, id)
);
CREATE INDEX contract_ci_ci_idx ON contract_ci (tenant_id, partner_id, ci_id);

-- Welche Leistungen der Vertrag umfasst; activity_type_id NULL = alle übrigen Leistungsarten
CREATE TABLE contract_coverage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  activity_type_id uuid,
  mode text NOT NULL CHECK (mode IN ('included', 'quota', 'excluded')),
  account_id uuid,
  -- Zuschläge auch bei gedeckter Arbeitszeit berechnen
  charge_surcharges boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE NULLS NOT DISTINCT (tenant_id, contract_id, activity_type_id),
  CHECK ((mode = 'quota') = (account_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, partner_id, contract_id) REFERENCES contract (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, contract_id, account_id) REFERENCES contract_account (tenant_id, partner_id, contract_id, id),
  FOREIGN KEY (tenant_id, activity_type_id) REFERENCES activity_type (tenant_id, id)
);
CREATE INDEX contract_coverage_contract_idx ON contract_coverage (tenant_id, partner_id, contract_id);

-- ── Abrechnungslauf ──
CREATE TABLE billing_run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  -- alle Perioden, die bis zu diesem Tag fällig sind
  as_of date NOT NULL,
  partner_id uuid,
  contract_id uuid,
  status text NOT NULL DEFAULT 'preview' CHECK (status IN ('preview', 'approved', 'running', 'done', 'failed', 'cancelled')),
  line_count integer NOT NULL DEFAULT 0,
  invoice_total numeric(14,2) NOT NULL DEFAULT 0,
  account_total numeric(14,2) NOT NULL DEFAULT 0,
  approved_by_name text NOT NULL DEFAULT '',
  approved_at timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  message text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK (contract_id IS NULL OR partner_id IS NOT NULL),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, contract_id) REFERENCES contract (tenant_id, partner_id, id)
);
CREATE INDEX billing_run_status_idx ON billing_run (tenant_id, status, created_at DESC);
CREATE INDEX billing_run_contract_idx ON billing_run (tenant_id, partner_id, contract_id);
CREATE TRIGGER billing_run_stamp BEFORE INSERT ON billing_run FOR EACH ROW EXECUTE FUNCTION stamp_creator();

-- Protokoll und zugleich Nachweis, was je Position und Periode abgerechnet ist
CREATE TABLE billing_run_line (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  run_id uuid NOT NULL,
  partner_id uuid NOT NULL,
  contract_id uuid NOT NULL,
  item_id uuid,
  account_id uuid,
  kind text NOT NULL CHECK (kind IN ('regular', 'correction', 'grant', 'expiry')),
  period_key date NOT NULL,
  -- 1 = erste Berechnung der Periode, danach je Nachberechnung eins mehr
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  section_from date NOT NULL,
  section_to date NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  quantity numeric(14,3) NOT NULL DEFAULT 1,
  unit_price numeric(14,4) NOT NULL DEFAULT 0,
  discount_percent numeric(5,2) NOT NULL DEFAULT 0,
  amount numeric(14,2) NOT NULL,
  -- Teil, der nicht vom Guthaben gedeckt war
  excess_amount numeric(14,2) NOT NULL DEFAULT 0,
  settlement text NOT NULL CHECK (settlement IN ('invoice', 'account')),
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'done', 'skipped', 'failed')),
  message text NOT NULL DEFAULT '',
  billable_id uuid,
  entry_id uuid,
  -- später zurückgenommen, solange nicht berechnet; die Periode ist damit wieder offen
  withdrawn_at timestamptz,
  withdrawn_reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (section_to >= section_from),
  CHECK ((item_id IS NOT NULL) = (kind IN ('regular', 'correction'))),
  CHECK (item_id IS NOT NULL OR account_id IS NOT NULL),
  FOREIGN KEY (tenant_id, run_id) REFERENCES billing_run (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, contract_id) REFERENCES contract (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, contract_id, item_id) REFERENCES contract_item (tenant_id, partner_id, contract_id, id),
  FOREIGN KEY (tenant_id, partner_id, contract_id, account_id) REFERENCES contract_account (tenant_id, partner_id, contract_id, id),
  FOREIGN KEY (tenant_id, partner_id, billable_id) REFERENCES billable_item (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, entry_id) REFERENCES contract_entry (tenant_id, id)
);
CREATE INDEX billing_run_line_run_idx ON billing_run_line (tenant_id, run_id, contract_id);
CREATE INDEX billing_run_line_item_idx ON billing_run_line (tenant_id, partner_id, contract_id, item_id, period_key);
CREATE INDEX billing_run_line_billable_idx ON billing_run_line (tenant_id, billable_id);
CREATE INDEX billing_run_line_entry_idx ON billing_run_line (tenant_id, entry_id);
-- Schlüssel aus Position, Periode, Fassung und Abschnitt: dieselbe Leistung wird nie zweimal abgerechnet
CREATE UNIQUE INDEX billing_run_line_once ON billing_run_line (tenant_id, item_id, period_key, revision, section_from) WHERE status = 'done' AND item_id IS NOT NULL;
CREATE UNIQUE INDEX billing_run_line_account_once ON billing_run_line (tenant_id, account_id, kind, period_key) WHERE status = 'done' AND item_id IS NULL;
CREATE FUNCTION guard_billing_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Ein ausgeführter Eintrag bleibt, wie er ist; nur die Rücknahme wird ergänzt
  IF OLD.status = 'done' AND (OLD.withdrawn_at IS NOT NULL OR
     (to_jsonb(NEW) - ARRAY['withdrawn_at', 'withdrawn_reason', 'version', 'updated_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['withdrawn_at', 'withdrawn_reason', 'version', 'updated_at']))
    THEN RAISE EXCEPTION 'billing line is final' USING ERRCODE = 'NX133'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER billing_run_line_guard BEFORE UPDATE ON billing_run_line FOR EACH ROW EXECUTE FUNCTION guard_billing_line();

-- ── Preise für Arbeitszeit und Auftragspositionen ──
CREATE TABLE hourly_rate (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  price numeric(14,4) NOT NULL CHECK (price >= 0),
  activity_type_id uuid,
  partner_id uuid,
  contract_id uuid,
  qualification_id uuid,
  product_id uuid,
  valid_from date NOT NULL,
  valid_to date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE NULLS NOT DISTINCT (tenant_id, activity_type_id, partner_id, contract_id, qualification_id, valid_from),
  CHECK (valid_to >= valid_from),
  CHECK (contract_id IS NULL OR partner_id IS NOT NULL),
  FOREIGN KEY (tenant_id, activity_type_id) REFERENCES activity_type (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, contract_id) REFERENCES contract (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, qualification_id) REFERENCES qualification (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id)
);

CREATE TABLE surcharge_rule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  kind text NOT NULL CHECK (kind IN ('time', 'saturday', 'sunday', 'holiday')),
  percent numeric(6,2) NOT NULL CHECK (percent > 0 AND percent <= 500),
  from_time text CHECK (from_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  to_time text CHECK (to_time ~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$'),
  valid_from date NOT NULL,
  valid_to date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (valid_to >= valid_from),
  CHECK ((from_time IS NULL) = (to_time IS NULL)),
  CHECK (kind <> 'time' OR from_time IS NOT NULL),
  CHECK (from_time <> to_time)
);

CREATE TABLE position_price (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  kind text NOT NULL CHECK (kind IN ('mileage', 'expense', 'external')),
  partner_id uuid,
  contract_id uuid,
  -- unit: Preis je Einheit; cost: eigene Kosten mit Aufschlag; included: nicht berechnen
  mode text NOT NULL CHECK (mode IN ('unit', 'cost', 'included')),
  unit_price numeric(14,4) CHECK (unit_price >= 0),
  markup_percent numeric(6,2) NOT NULL DEFAULT 0 CHECK (markup_percent BETWEEN 0 AND 1000),
  valid_from date NOT NULL,
  valid_to date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE NULLS NOT DISTINCT (tenant_id, kind, partner_id, contract_id, valid_from),
  CHECK (valid_to >= valid_from),
  CHECK ((mode = 'unit') = (unit_price IS NOT NULL)),
  CHECK (contract_id IS NULL OR partner_id IS NOT NULL),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, contract_id) REFERENCES contract (tenant_id, partner_id, id)
);

-- ── Abrechnung von Zeiten und Auftragspositionen: Deckung, Rechenweg, Ergebnis ──
CREATE TABLE service_settlement (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  -- time_entry oder service_order_position
  source_type text NOT NULL CHECK (source_type IN ('time_entry', 'service_order_position')),
  source_id uuid NOT NULL,
  -- je erneuter Freigabe eins mehr; Teil des Idempotenzschlüssels im Fakturavorrat
  generation integer NOT NULL CHECK (generation > 0),
  day date NOT NULL,
  order_id uuid,
  task_id uuid,
  state text NOT NULL CHECK (state IN ('included', 'quota', 'over_quota', 'uncovered', 'not_billable')),
  contract_id uuid,
  account_id uuid,
  minutes integer NOT NULL DEFAULT 0,
  -- aus dem Kontingent, in dessen Einheit
  consumed numeric(14,2) NOT NULL DEFAULT 0,
  billed_amount numeric(14,2) NOT NULL DEFAULT 0,
  rate_id uuid,
  rate_price numeric(14,4),
  -- offen, weil kein Preis hinterlegt oder das Kontingent überschritten ist
  blocked boolean NOT NULL DEFAULT false,
  -- Rechenweg: gewählte Regel, Zeilen mit Zuschlägen
  detail jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'reversed')),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, source_type, source_id, generation),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, order_id) REFERENCES service_order (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, contract_id) REFERENCES contract (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, contract_id, account_id) REFERENCES contract_account (tenant_id, partner_id, contract_id, id),
  FOREIGN KEY (tenant_id, rate_id) REFERENCES hourly_rate (tenant_id, id)
);
CREATE UNIQUE INDEX service_settlement_active ON service_settlement (tenant_id, source_type, source_id) WHERE status = 'active';
CREATE INDEX service_settlement_order_idx ON service_settlement (tenant_id, partner_id, order_id);
CREATE INDEX service_settlement_task_idx ON service_settlement (tenant_id, partner_id, task_id);
CREATE INDEX service_settlement_contract_idx ON service_settlement (tenant_id, partner_id, contract_id, day);
CREATE TRIGGER service_settlement_stamp BEFORE INSERT ON service_settlement FOR EACH ROW EXECUTE FUNCTION stamp_creator();

-- ── Fremdkosten: Aufteilung einer Eingangsrechnungsposition ──
CREATE TABLE cost_allocation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  invoice_item_id uuid NOT NULL,
  method text NOT NULL CHECK (method IN ('quota', 'count', 'quantity', 'duration', 'manual')),
  -- vorzeichenrichtig: Gutschriften des Lieferanten sind negativ
  total numeric(14,2) NOT NULL CHECK (total <> 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'reversed')),
  -- Nachweis der Verteilungsregel
  basis text NOT NULL DEFAULT '',
  -- Vorlage aus einer früheren Rechnung und Begründung bei Abweichung
  template_id uuid,
  deviation_note text NOT NULL DEFAULT '',
  approved_by_name text NOT NULL DEFAULT '',
  approved_at timestamptz,
  reversed_by_name text NOT NULL DEFAULT '',
  reversed_at timestamptz,
  reversal_reason text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_item_id) REFERENCES supplier_invoice_item (tenant_id, id),
  FOREIGN KEY (tenant_id, template_id) REFERENCES cost_allocation (tenant_id, id)
);
CREATE INDEX cost_allocation_item_idx ON cost_allocation (tenant_id, invoice_item_id, status);
CREATE INDEX cost_allocation_template_idx ON cost_allocation (tenant_id, template_id);
CREATE TRIGGER cost_allocation_stamp BEFORE INSERT ON cost_allocation FOR EACH ROW EXECUTE FUNCTION stamp_creator();

CREATE TABLE cost_allocation_line (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  allocation_id uuid NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  -- mindestens ein Ziel; ohne Kunde sind es eigene Kosten auf einer Kostenstelle
  partner_id uuid,
  contract_id uuid,
  contract_item_id uuid,
  order_id uuid,
  ci_id uuid,
  cost_center_id uuid,
  weight numeric(14,4) NOT NULL DEFAULT 1 CHECK (weight >= 0),
  amount numeric(14,2) NOT NULL,
  service_from date NOT NULL,
  service_to date NOT NULL,
  -- darf bei Ist-Kosten-Positionen weiterberechnet werden
  rechargeable boolean NOT NULL DEFAULT false,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, allocation_id, position),
  CHECK (service_to >= service_from),
  CHECK (partner_id IS NOT NULL OR cost_center_id IS NOT NULL),
  CHECK (partner_id IS NOT NULL OR (contract_id IS NULL AND order_id IS NULL AND ci_id IS NULL)),
  CHECK (contract_item_id IS NULL OR contract_id IS NOT NULL),
  CHECK (NOT rechargeable OR contract_item_id IS NOT NULL),
  FOREIGN KEY (tenant_id, allocation_id) REFERENCES cost_allocation (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, contract_id) REFERENCES contract (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, contract_id, contract_item_id) REFERENCES contract_item (tenant_id, partner_id, contract_id, id),
  FOREIGN KEY (tenant_id, partner_id, order_id) REFERENCES service_order (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, ci_id) REFERENCES configuration_item (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, cost_center_id) REFERENCES cost_center (tenant_id, id)
);
CREATE INDEX cost_allocation_line_contract_idx ON cost_allocation_line (tenant_id, partner_id, contract_id, contract_item_id);
CREATE INDEX cost_allocation_line_order_idx ON cost_allocation_line (tenant_id, partner_id, order_id);
CREATE INDEX cost_allocation_line_ci_idx ON cost_allocation_line (tenant_id, partner_id, ci_id);

-- Betrag einer Eingangsposition mit Vorzeichen: Gutschriften mindern immer, gleich wie sie erfasst sind
CREATE FUNCTION supplier_item_cost(p_kind text, p_amount numeric) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_kind = 'credit_note' THEN -abs(p_amount) ELSE p_amount END $$;

CREATE FUNCTION guard_allocation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE available numeric; used numeric; parts numeric; invoice_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'allocation is final' USING ERRCODE = 'NX133'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status <> 'draft' AND (NOT (OLD.status = 'approved' AND NEW.status = 'reversed') OR
     (to_jsonb(NEW) - ARRAY['status', 'reversed_by_name', 'reversed_at', 'reversal_reason', 'version', 'updated_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'reversed_by_name', 'reversed_at', 'reversal_reason', 'version', 'updated_at']))
    THEN RAISE EXCEPTION 'allocation is final' USING ERRCODE = 'NX133'; END IF;
  IF NEW.status = 'approved' AND (TG_OP = 'INSERT' OR OLD.status <> 'approved') THEN
    -- Sperre der Rechnungsposition: gleichzeitige Freigaben warten aufeinander
    SELECT i.net_amount INTO available FROM supplier_invoice_item i WHERE i.id = NEW.invoice_item_id AND i.tenant_id = NEW.tenant_id FOR UPDATE;
    SELECT supplier_item_cost(s.kind, available), s.status INTO available, invoice_status FROM supplier_invoice s
      JOIN supplier_invoice_item i ON i.invoice_id = s.id AND i.tenant_id = s.tenant_id WHERE i.id = NEW.invoice_item_id AND i.tenant_id = NEW.tenant_id;
    SELECT coalesce(sum(total), 0) INTO used FROM cost_allocation WHERE tenant_id = NEW.tenant_id AND invoice_item_id = NEW.invoice_item_id AND status = 'approved' AND id <> NEW.id;
    SELECT coalesce(sum(amount), 0) INTO parts FROM cost_allocation_line WHERE tenant_id = NEW.tenant_id AND allocation_id = NEW.id;
    IF invoice_status <> 'approved' OR parts <> NEW.total OR sign(NEW.total) <> sign(available) OR abs(used + NEW.total) > abs(available)
      THEN RAISE EXCEPTION 'allocation does not match the invoice item' USING ERRCODE = 'NX132'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cost_allocation_guard BEFORE INSERT OR UPDATE OR DELETE ON cost_allocation FOR EACH ROW EXECUTE FUNCTION guard_allocation();
CREATE FUNCTION guard_allocation_line() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r cost_allocation_line;
BEGIN
  IF TG_OP = 'DELETE' THEN r := OLD; ELSE r := NEW; END IF;
  IF (SELECT status FROM cost_allocation WHERE id = r.allocation_id AND tenant_id = r.tenant_id FOR SHARE) <> 'draft' THEN RAISE EXCEPTION 'allocation is final' USING ERRCODE = 'NX133'; END IF;
  RETURN r;
END $$;
CREATE TRIGGER cost_allocation_line_guard BEFORE INSERT OR UPDATE OR DELETE ON cost_allocation_line FOR EACH ROW EXECUTE FUNCTION guard_allocation_line();

-- ── Versionen, Audit, Zeilenrechte ──
-- Alles intern. Kunden erhalten Verträge ausschließlich über /api/v1/portal/contracts mit fester Spaltenliste.
CREATE TRIGGER contract_stamp BEFORE INSERT ON contract FOR EACH ROW EXECUTE FUNCTION stamp_creator();
CREATE TRIGGER contract_booking_stamp BEFORE INSERT ON contract_booking FOR EACH ROW EXECUTE FUNCTION stamp_creator();
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['contract','contract_account','contract_booking','contract_item','contract_pause','contract_ci','contract_coverage','billing_run','billing_run_line','hourly_rate','surcharge_rule','position_price','service_settlement','cost_allocation','cost_allocation_line'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['contract','contract_account','contract_entry','contract_booking','contract_item','contract_item_version','contract_pause','contract_version','contract_ci','contract_coverage','billing_run','billing_run_line','hourly_rate','surcharge_rule','position_price','service_settlement','cost_allocation','cost_allocation_line'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON contract, contract_account, contract_booking, contract_pause, billing_run, billing_run_line, service_settlement, cost_allocation TO nexora_app;
GRANT SELECT, INSERT ON contract_entry, contract_version TO nexora_app;
GRANT SELECT, INSERT, DELETE ON contract_item_version TO nexora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON contract_item, contract_ci, contract_coverage, hourly_rate, surcharge_rule, position_price, cost_allocation_line TO nexora_app;
GRANT DELETE ON cost_allocation TO nexora_app;

-- ── Tägliche Überwachung: Laufzeiten, Guthaben, fehlende Lieferantenrechnungen ──
CREATE FUNCTION schedule_contract_jobs() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO job (tenant_id, kind, key, max_attempts)
    SELECT DISTINCT tenant_id, 'contract.watch', 'contract.watch', 3 FROM contract WHERE status IN ('active', 'paused', 'terminated')
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0
    WHERE job.status IN ('done', 'failed', 'discarded') AND job.finished_at < now() - interval '12 hours';
END $$;
REVOKE EXECUTE ON FUNCTION schedule_contract_jobs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION schedule_contract_jobs() TO nexora_app;

-- ── Grundeinstellungen je Mandant; auch beim Anlegen neuer Mandanten aufgerufen ──
CREATE FUNCTION provision_contracts(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES
    (p_tenant, 'contract', 'VT-', 100001, 999999), (p_tenant, 'billing_run', 'AL-', 100001, 999999);
$$;
REVOKE EXECUTE ON FUNCTION provision_contracts(uuid) FROM PUBLIC;
SELECT provision_contracts(id) FROM tenant;
