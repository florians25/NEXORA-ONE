-- Registrierkasse nach § 146a AO: Kassen, Kassentage, Belege mit Positionen und Zahlungen, Signaturen der TSE.
-- Jeder Vorgang wird einzeln und unveränderbar aufgezeichnet (§ 146 Abs. 1 und 4 AO). Berichtigt wird nur durch Folgebelege.

CREATE TABLE cash_register (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  code text NOT NULL CHECK (code ~ '^[A-Z0-9-]{1,10}$'),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  -- Seriennummer des Aufzeichnungssystems; steht auf jedem Beleg und in der Meldung ans Finanzamt
  serial_number text NOT NULL CHECK (serial_number ~ '^[A-Za-z0-9-]{8,70}$'),
  -- training = Übung: kein Umsatz, kein Lagerabgang, jeder Beleg gekennzeichnet
  mode text NOT NULL DEFAULT 'training' CHECK (mode IN ('training', 'live')),
  active boolean NOT NULL DEFAULT true,
  receipt_footer text NOT NULL DEFAULT '' CHECK (length(receipt_footer) <= 500),
  live_since timestamptz,
  live_by_name text NOT NULL DEFAULT '',
  -- Tag der Meldung nach § 146a Abs. 4 AO; trägt der Betrieb selbst ein
  reported_on date,
  -- Zugang zur TSE: '' = keine angebunden
  tse_provider text NOT NULL DEFAULT '' CHECK (tse_provider IN ('', 'fiskaly')),
  tse_environment text NOT NULL DEFAULT '' CHECK (tse_environment IN ('', 'TEST', 'LIVE')),
  tse_ready boolean NOT NULL DEFAULT false,
  tse_id uuid,
  tse_client_id uuid,
  tse_key text NOT NULL DEFAULT '',
  tse_secret text NOT NULL DEFAULT '',
  tse_admin text NOT NULL DEFAULT '',
  -- öffentliche Angaben der TSE für Beleg und Kassenexport
  tse_info jsonb NOT NULL DEFAULT '{}',
  last_receipt integer NOT NULL DEFAULT 0,
  last_shift integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  UNIQUE (serial_number),
  CHECK (mode = 'training' OR (tse_ready AND tse_environment = 'LIVE' AND live_since IS NOT NULL)),
  CHECK (NOT tse_ready OR (tse_provider <> '' AND tse_id IS NOT NULL AND tse_client_id IS NOT NULL))
);

-- Ein Kassentag reicht vom Öffnen bis zum Abschluss (Z-Bon); seine Nummer läuft je Kasse lückenlos
CREATE TABLE cash_shift (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  register_id uuid NOT NULL,
  number integer NOT NULL CHECK (number > 0),
  training boolean NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT now(),
  opened_by_name text NOT NULL,
  opening_amount numeric(14,2) NOT NULL CHECK (opening_amount >= 0),
  closed_at timestamptz,
  closed_by_name text NOT NULL DEFAULT '',
  expected_amount numeric(14,2),
  counted_amount numeric(14,2) CHECK (counted_amount >= 0),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  -- Stammdaten zum Abschluss, damit spätere Änderungen den Export nicht verändern
  master jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, register_id, number),
  CHECK ((closed_at IS NULL) = (counted_amount IS NULL) AND (closed_at IS NULL) = (expected_amount IS NULL) AND (closed_at IS NULL) = (master IS NULL)),
  FOREIGN KEY (tenant_id, register_id) REFERENCES cash_register (tenant_id, id)
);
CREATE UNIQUE INDEX cash_shift_open_idx ON cash_shift (tenant_id, register_id) WHERE closed_at IS NULL;

CREATE TABLE cash_receipt (
  -- vergibt das Gerät: dieselbe Kennung bucht nie zweimal und ist zugleich die Vorgangskennung bei der TSE
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant,
  register_id uuid NOT NULL,
  shift_id uuid NOT NULL,
  number integer CHECK (number > 0),
  kind text NOT NULL CHECK (kind IN ('sale', 'invoice_payment', 'void', 'opening', 'deposit', 'withdrawal', 'difference')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'finished', 'aborted')),
  training boolean NOT NULL,
  request_hash text NOT NULL DEFAULT '',
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  operator_id uuid REFERENCES app_user,
  operator_name text NOT NULL,
  gross numeric(14,2) NOT NULL DEFAULT 0,
  -- bar gegeben und zurück; die Zahlung selbst steht in cash_receipt_payment
  tendered numeric(14,2),
  partner_id uuid,
  partner_name text NOT NULL DEFAULT '',
  invoice_id uuid,
  invoice_number text NOT NULL DEFAULT '',
  reverses_id uuid,
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  -- none = keine TSE angebunden (nur im Übungsmodus), pending = Signatur steht aus, signed, failed = TSE ausgefallen
  tse_state text NOT NULL DEFAULT 'none' CHECK (tse_state IN ('none', 'pending', 'signed', 'failed')),
  tse_revision integer NOT NULL DEFAULT 0,
  tse_number bigint,
  tse_started_at timestamptz,
  tse_finished_at timestamptz,
  tse_counter bigint,
  tse_signature text NOT NULL DEFAULT '',
  tse_qr text NOT NULL DEFAULT '',
  tse_error text NOT NULL DEFAULT '' CHECK (length(tse_error) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, register_id, number),
  -- ein Beleg wird höchstens einmal storniert
  UNIQUE (tenant_id, reverses_id),
  CHECK ((status = 'open') = (number IS NULL) AND (status = 'open') = (finished_at IS NULL)),
  CHECK ((kind = 'void') = (reverses_id IS NOT NULL)),
  CHECK (tse_state <> 'signed' OR (tse_signature <> '' AND tse_number IS NOT NULL AND tse_finished_at IS NOT NULL)),
  -- ohne TSE nur zur Übung
  CHECK (training OR tse_state <> 'none'),
  FOREIGN KEY (tenant_id, register_id) REFERENCES cash_register (tenant_id, id),
  FOREIGN KEY (tenant_id, shift_id) REFERENCES cash_shift (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES invoice (tenant_id, id),
  FOREIGN KEY (tenant_id, reverses_id) REFERENCES cash_receipt (tenant_id, id)
);
CREATE INDEX cash_receipt_shift_idx ON cash_receipt (tenant_id, shift_id, number);
CREATE INDEX cash_receipt_partner_idx ON cash_receipt (tenant_id, partner_id) WHERE partner_id IS NOT NULL;
CREATE INDEX cash_receipt_invoice_idx ON cash_receipt (tenant_id, invoice_id) WHERE invoice_id IS NOT NULL;

CREATE TABLE cash_receipt_line (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  receipt_id uuid NOT NULL,
  position smallint NOT NULL CHECK (position > 0),
  -- Geschäftsvorfall in der Schreibweise der DSFinV-K (GV_TYP)
  business_case text NOT NULL CHECK (business_case IN ('Anfangsbestand', 'Umsatz', 'Forderungsaufloesung', 'Privateinlage', 'Privatentnahme', 'Geldtransit', 'DifferenzSollIst', 'Auszahlung')),
  product_id uuid,
  article text NOT NULL DEFAULT '',
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 255),
  quantity numeric(14,3) NOT NULL,
  unit text NOT NULL DEFAULT '',
  -- Preis je Einheit einschließlich Umsatzsteuer nach Rabatt
  unit_gross numeric(16,5) NOT NULL,
  net numeric(14,2) NOT NULL,
  tax numeric(14,2) NOT NULL,
  gross numeric(14,2) NOT NULL,
  tax_rate numeric(5,2) NOT NULL,
  -- Steuerschlüssel der DSFinV-K: 1 = 19 %, 2 = 7 %, 5 = nicht steuerbar, 6 = steuerfrei
  tax_key smallint NOT NULL CHECK (tax_key IN (1, 2, 5, 6)),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, receipt_id, position),
  CHECK (gross = net + tax),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES cash_receipt (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id)
);

CREATE TABLE cash_receipt_payment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  receipt_id uuid NOT NULL,
  -- card = Zahlung am eigenständigen Kartengerät; Kartendaten werden nirgends erfasst
  method text NOT NULL CHECK (method IN ('cash', 'card')),
  amount numeric(14,2) NOT NULL CHECK (amount <> 0),
  payment_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, receipt_id, method),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES cash_receipt (tenant_id, id),
  FOREIGN KEY (tenant_id, payment_id) REFERENCES payment (tenant_id, id)
);

-- ── Unveränderbarkeit ──
CREATE FUNCTION guard_cash_register() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.serial_number <> OLD.serial_number OR NEW.code <> OLD.code OR NEW.last_receipt < OLD.last_receipt OR NEW.last_shift < OLD.last_shift
     OR (OLD.live_since IS NOT NULL AND (NEW.live_since IS DISTINCT FROM OLD.live_since OR NEW.mode <> 'live' OR NEW.tse_id IS DISTINCT FROM OLD.tse_id OR NEW.tse_client_id IS DISTINCT FROM OLD.tse_client_id)) THEN
    RAISE EXCEPTION 'cash register identity is fixed' USING ERRCODE = 'NX153';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cash_register_guard BEFORE UPDATE ON cash_register FOR EACH ROW EXECUTE FUNCTION guard_cash_register();

CREATE FUNCTION guard_cash_shift() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.closed_at IS NOT NULL OR (NEW.register_id, NEW.number, NEW.training, NEW.opened_at, NEW.opened_by_name, NEW.opening_amount) IS DISTINCT FROM (OLD.register_id, OLD.number, OLD.training, OLD.opened_at, OLD.opened_by_name, OLD.opening_amount) THEN
    RAISE EXCEPTION 'closed shifts are final' USING ERRCODE = 'NX153';
  END IF;
  IF NEW.closed_at IS NOT NULL AND EXISTS (SELECT 1 FROM cash_receipt WHERE tenant_id = NEW.tenant_id AND shift_id = NEW.id AND (status = 'open' OR tse_state = 'pending')) THEN
    RAISE EXCEPTION 'open receipts in shift' USING ERRCODE = 'NX154';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cash_shift_guard BEFORE UPDATE ON cash_shift FOR EACH ROW EXECUTE FUNCTION guard_cash_shift();

-- Nach dem Abschluss eines Belegs darf nur noch die ausstehende Signatur dazukommen
CREATE FUNCTION guard_cash_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE o jsonb; n jsonb; tse text[] := ARRAY['tse_state', 'tse_revision', 'tse_number', 'tse_started_at', 'tse_finished_at', 'tse_counter', 'tse_signature', 'tse_qr', 'tse_error'];
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM cash_shift s WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.shift_id AND s.register_id = NEW.register_id AND s.training = NEW.training AND s.closed_at IS NULL) THEN
      RAISE EXCEPTION 'shift is not open' USING ERRCODE = 'NX155';
    END IF;
    RETURN NEW;
  END IF;
  o := to_jsonb(OLD) - tse; n := to_jsonb(NEW) - tse;
  IF OLD.status <> 'open' AND (o <> n OR OLD.tse_state <> 'pending') THEN RAISE EXCEPTION 'finished receipts are final' USING ERRCODE = 'NX153'; END IF;
  IF (NEW.register_id, NEW.shift_id, NEW.training, NEW.started_at, NEW.kind) IS DISTINCT FROM (OLD.register_id, OLD.shift_id, OLD.training, OLD.started_at, OLD.kind) THEN RAISE EXCEPTION 'receipt origin is fixed' USING ERRCODE = 'NX153'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cash_receipt_guard BEFORE INSERT OR UPDATE ON cash_receipt FOR EACH ROW EXECUTE FUNCTION guard_cash_receipt();

CREATE FUNCTION guard_cash_part() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cash_receipt r WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.receipt_id AND r.status = 'open') THEN RAISE EXCEPTION 'finished receipts are final' USING ERRCODE = 'NX153'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cash_receipt_line_guard BEFORE INSERT ON cash_receipt_line FOR EACH ROW EXECUTE FUNCTION guard_cash_part();
CREATE TRIGGER cash_receipt_payment_guard BEFORE INSERT ON cash_receipt_payment FOR EACH ROW EXECUTE FUNCTION guard_cash_part();

-- Positionen, Zahlungen und Endbetrag gehen am Ende der Transaktion immer auf
CREATE FUNCTION check_cash_receipt() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r cash_receipt; v_lines numeric; v_paid numeric;
BEGIN
  SELECT * INTO r FROM cash_receipt WHERE id = NEW.id;
  IF r.status <> 'finished' THEN RETURN NULL; END IF;
  SELECT coalesce(sum(gross), 0) INTO v_lines FROM cash_receipt_line WHERE receipt_id = r.id;
  SELECT coalesce(sum(amount), 0) INTO v_paid FROM cash_receipt_payment WHERE receipt_id = r.id;
  IF v_lines <> r.gross OR v_paid <> r.gross THEN RAISE EXCEPTION 'receipt does not balance' USING ERRCODE = 'NX156'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER cash_receipt_balance AFTER INSERT OR UPDATE ON cash_receipt DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_cash_receipt();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cash_register', 'cash_shift', 'cash_receipt', 'cash_receipt_line', 'cash_receipt_payment'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row(%s)', t || '_audit', t, CASE t WHEN 'cash_register' THEN '''tse_key'', ''tse_secret'', ''tse_admin''' ELSE '' END);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['cash_register', 'cash_shift'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t || '_touch', t);
  END LOOP;
END $$;
-- Kein Löschen, Positionen und Zahlungen auch ohne Änderung
GRANT SELECT, INSERT, UPDATE ON cash_register, cash_shift, cash_receipt TO nexora_app;
GRANT SELECT, INSERT ON cash_receipt_line, cash_receipt_payment TO nexora_app;

-- ── Anschluss an Rechnung, Zahlung und Journal ──
ALTER TABLE invoice DROP CONSTRAINT invoice_payment_method_check,
  ADD CONSTRAINT invoice_payment_method_check CHECK (payment_method IN ('transfer', 'direct_debit', 'card', 'cash'));
-- Bar gibt es nur an der Kasse: Die Schnittstelle für Entwürfe bietet es nicht an.
ALTER TABLE payment ADD COLUMN cash_receipt_id uuid, ADD COLUMN money text NOT NULL DEFAULT 'bank' CHECK (money IN ('bank', 'cash', 'card')),
  ADD CHECK ((money = 'bank') = (cash_receipt_id IS NULL)),
  ADD FOREIGN KEY (tenant_id, cash_receipt_id) REFERENCES cash_receipt (tenant_id, id);
ALTER TABLE journal_entry DROP CONSTRAINT journal_entry_source_type_check,
  ADD CONSTRAINT journal_entry_source_type_check CHECK (source_type IN ('invoice', 'supplier_invoice', 'payment', 'manual', 'reversal', 'depreciation', 'bank', 'cash'));

UPDATE role SET permissions = permissions || '{cash.sell}'::text[] WHERE key IN ('owner', 'service_desk', 'sales', 'accounting') AND NOT 'cash.sell' = ANY(permissions);
UPDATE role SET permissions = permissions || '{cash.manage}'::text[] WHERE key IN ('owner', 'accounting') AND NOT 'cash.manage' = ANY(permissions);
