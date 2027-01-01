-- Fachmarkt: Gutscheine, Kaufzettel vom Verkäuferplatz, Abholscheine, Anzahlungen und das Zählprotokoll am Kassenabschluss.

CREATE OR REPLACE FUNCTION number_range_plan() RETURNS TABLE (object text, old_prefix text, first_value bigint, last_value bigint) LANGUAGE sql IMMUTABLE AS $$
  VALUES
    ('product', 'ART-', 412001, 499999), ('partner', 'GP-', 200001, 299999),
    -- Service
    ('incident', 'INC-', 8000001, 8099999), ('request', 'REQ-', 8100001, 8199999), ('problem', 'PRB-', 8200001, 8299999), ('change', 'CHG-', 8300001, 8399999), ('material', 'MAT-', 8400001, 8499999), ('major', 'MI-', 1400001, 1499999),
    ('service_order', 'SA-', 1500001, 1599999), ('repair', 'RA-', 7000001, 7099999), ('kb', 'KB-', 1700001, 1799999), ('claim', 'REK-', 1800001, 1899999),
    -- Vertrieb
    ('sales_order', 'KA-', 2000001, 2099999), ('opportunity', 'CH-', 2100001, 2199999), ('estimate', 'KV-', 2300001, 2399999), ('billing_run', 'AL-', 2700001, 2799999), ('project', 'PR-', 2800001, 2899999),
    ('lead', 'LE-', 2900001, 2999999), ('cash_slip', 'KZ-', 2400001, 2499999), ('cash_pickup', 'AB-', 2500001, 2599999), ('quote', 'AN-', 3000001, 3099999), ('delivery', 'LS-', 3500001, 3599999), ('contract', 'VT-', 9000001, 9099999),
    -- Finanzen
    ('invoice', 'RE-', 4100001, 4199999), ('invoice_credit', 'KO-', 5100001, 5199999), ('dunning', 'MA-', 3200001, 3299999), ('receipt', 'BL-', 3300001, 3399999), ('supplier_invoice', 'ER-', 3400001, 3499999),
    ('fixed_asset', 'ANL-', 3600001, 3699999), ('payment_run', 'ZL-', 3800001, 3899999),
    -- Einkauf und Lager
    ('purchase_agreement', 'RV-', 4200001, 4299999), ('inbound_delivery', 'AL-', 4300001, 4399999), ('goods_receipt', 'WE-', 4400001, 4499999), ('purchase_order', 'BE-', 4500001, 4599999),
    ('stock_count', 'IN-', 4600001, 4699999), ('stock_document', 'LB-', 4700001, 4799999), ('supplier_inquiry', 'AF-', 4800001, 4899999),
    -- Geräte
    ('ci', 'CI-', 5000001, 5099999), ('ci_protocol', 'UP-', 5200001, 5299999), ('license', 'LIZ-', 5300001, 5399999), ('ci_count', 'IV-', 5400001, 5499999),
    -- Dokumente und Datenschutz
    ('document', 'DOK-', 6000001, 6099999), ('doc_deletion', 'LL-', 6100001, 6199999), ('doc_request', 'DSA-', 6200001, 6299999), ('doc_incident', 'DSV-', 6300001, 6399999)
$$;

INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) SELECT t.id, x.object, x.prefix, 1, 999999 FROM tenant t CROSS JOIN (VALUES ('cash_slip', 'KZ-'), ('cash_pickup', 'AB-')) x(object, prefix);

-- ── Gutscheine ──
-- Nur Mehrzweckgutscheine (§ 3 Abs. 15 UStG): Steuer entsteht erst beim Einlösen, der Verkauf ist nicht steuerbar.
CREATE TABLE cash_voucher (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  -- steht als Strichcode auf dem Gutschein; zufällig, weil er Geld wert ist
  code text NOT NULL CHECK (code ~ '^98\d{14}$'),
  -- im Übungsbetrieb ausgegeben und nur dort einlösbar
  training boolean NOT NULL,
  -- sale = verkauft, refund = statt Geld bei einer Rückgabe
  origin text NOT NULL CHECK (origin IN ('sale', 'refund')),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  -- führt allein der Trigger der Buchungen
  balance numeric(14,2) NOT NULL DEFAULT 0 CHECK (balance >= 0 AND balance <= amount),
  receipt_id uuid NOT NULL,
  expires_on date NOT NULL,
  blocked boolean NOT NULL DEFAULT false,
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES cash_receipt (tenant_id, id)
);
CREATE INDEX cash_voucher_receipt_idx ON cash_voucher (tenant_id, receipt_id);

CREATE TABLE cash_voucher_entry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  voucher_id uuid NOT NULL,
  receipt_id uuid NOT NULL,
  -- positiv = ausgegeben oder zurückgebucht, negativ = eingelöst oder zurückgenommen
  amount numeric(14,2) NOT NULL CHECK (amount <> 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, voucher_id, receipt_id),
  FOREIGN KEY (tenant_id, voucher_id) REFERENCES cash_voucher (tenant_id, id),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES cash_receipt (tenant_id, id)
);
CREATE INDEX cash_voucher_entry_receipt_idx ON cash_voucher_entry (tenant_id, receipt_id);

CREATE FUNCTION apply_voucher_entry() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v cash_voucher; v_training boolean;
BEGIN
  SELECT * INTO v FROM cash_voucher WHERE tenant_id = NEW.tenant_id AND id = NEW.voucher_id FOR UPDATE;
  SELECT training INTO v_training FROM cash_receipt WHERE tenant_id = NEW.tenant_id AND id = NEW.receipt_id AND status = 'open';
  IF v.id IS NULL OR v_training IS DISTINCT FROM v.training THEN RAISE EXCEPTION 'voucher and receipt do not match' USING ERRCODE = 'NX156'; END IF;
  IF v.balance + NEW.amount < 0 OR v.balance + NEW.amount > v.amount THEN RAISE EXCEPTION 'voucher balance exceeded' USING ERRCODE = 'NX157'; END IF;
  UPDATE cash_voucher SET balance = balance + NEW.amount WHERE id = v.id;
  RETURN NEW;
END $$;
CREATE TRIGGER cash_voucher_entry_apply BEFORE INSERT ON cash_voucher_entry FOR EACH ROW EXECUTE FUNCTION apply_voucher_entry();
CREATE TRIGGER cash_voucher_entry_immutable BEFORE UPDATE OR DELETE ON cash_voucher_entry FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER cash_voucher_entry_no_truncate BEFORE TRUNCATE ON cash_voucher_entry FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- ── Kaufzettel: am Verkäuferplatz erfasst, an der Kasse bezahlt ──
CREATE TABLE cash_slip (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paid', 'cancelled')),
  partner_id uuid,
  -- ohne Kundenkonto: Name für den Aufruf
  customer_name text NOT NULL DEFAULT '' CHECK (length(customer_name) <= 200),
  -- Ware gibt die Warenausgabe gegen den Abholschein heraus
  pickup boolean NOT NULL DEFAULT false,
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  discount_percent numeric(5,2) CHECK (discount_percent > 0 AND discount_percent <= 100),
  discount_gross numeric(14,2) CHECK (discount_gross > 0),
  -- Betrag bei der Erfassung, wie er auf dem Zettel steht
  gross numeric(14,2) NOT NULL CHECK (gross >= 0),
  receipt_id uuid,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK ((status = 'paid') = (receipt_id IS NOT NULL)),
  CHECK (discount_percent IS NULL OR discount_gross IS NULL),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES cash_receipt (tenant_id, id)
);
CREATE INDEX cash_slip_open_idx ON cash_slip (tenant_id, created_at) WHERE status = 'open';
CREATE INDEX cash_slip_receipt_idx ON cash_slip (tenant_id, receipt_id) WHERE receipt_id IS NOT NULL;

CREATE TABLE cash_slip_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  slip_id uuid NOT NULL,
  position smallint NOT NULL CHECK (position > 0),
  product_id uuid,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  -- Text oder Preis weichen vom Artikel ab; bei freien Positionen immer
  own_name boolean NOT NULL DEFAULT false,
  own_price boolean NOT NULL DEFAULT false,
  quantity numeric(12,3) NOT NULL CHECK (quantity > 0),
  unit text NOT NULL DEFAULT '' CHECK (length(unit) <= 20),
  -- Preis je Einheit mit Steuer
  unit_gross numeric(14,2) NOT NULL CHECK (unit_gross >= 0),
  -- Betrag der Position nach Nachlass, wie gedruckt
  gross numeric(14,2) NOT NULL,
  tax_class text CHECK (tax_class IN ('standard', 'reduced')),
  discount_percent numeric(5,2) CHECK (discount_percent > 0 AND discount_percent <= 100),
  discount_gross numeric(14,2) CHECK (discount_gross > 0),
  serials text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, slip_id, position),
  CHECK ((product_id IS NULL) = (tax_class IS NOT NULL)),
  CHECK (discount_percent IS NULL OR discount_gross IS NULL),
  FOREIGN KEY (tenant_id, slip_id) REFERENCES cash_slip (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id)
);

-- Bezahlte und verworfene Zettel bleiben, wie sie sind
CREATE FUNCTION guard_cash_slip() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'open' THEN RAISE EXCEPTION 'slip is settled' USING ERRCODE = 'NX158'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cash_slip_guard BEFORE UPDATE ON cash_slip FOR EACH ROW EXECUTE FUNCTION guard_cash_slip();
CREATE FUNCTION guard_cash_slip_item() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r cash_slip_item := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cash_slip s WHERE s.tenant_id = r.tenant_id AND s.id = r.slip_id AND s.status = 'open') THEN RAISE EXCEPTION 'slip is settled' USING ERRCODE = 'NX158'; END IF;
  RETURN r;
END $$;
CREATE TRIGGER cash_slip_item_guard BEFORE INSERT OR DELETE ON cash_slip_item FOR EACH ROW EXECUTE FUNCTION guard_cash_slip_item();

-- ── Abholschein: bezahlt, aber noch nicht herausgegeben ──
CREATE TABLE cash_pickup (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  receipt_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
  customer_name text NOT NULL DEFAULT '' CHECK (length(customer_name) <= 200),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  collected_by text NOT NULL DEFAULT '' CHECK (length(collected_by) <= 200),
  done_at timestamptz,
  done_by_name text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  UNIQUE (tenant_id, receipt_id),
  CHECK ((status = 'done') = (done_at IS NOT NULL)),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES cash_receipt (tenant_id, id)
);
CREATE INDEX cash_pickup_open_idx ON cash_pickup (tenant_id, created_at) WHERE status = 'open';
CREATE FUNCTION guard_cash_pickup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'open' OR NEW.receipt_id <> OLD.receipt_id THEN RAISE EXCEPTION 'pickup is settled' USING ERRCODE = 'NX158'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cash_pickup_guard BEFORE UPDATE ON cash_pickup FOR EACH ROW EXECUTE FUNCTION guard_cash_pickup();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cash_voucher', 'cash_voucher_entry', 'cash_slip', 'cash_slip_item', 'cash_pickup'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row(%s)', t || '_audit', t, CASE t WHEN 'cash_voucher' THEN '''code''' ELSE '' END);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['cash_voucher', 'cash_slip', 'cash_pickup'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t || '_touch', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['cash_slip', 'cash_pickup'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION stamp_creator()', t || '_stamp', t);
  END LOOP;
END $$;
-- Guthaben und Betrag ändert allein der Trigger
GRANT SELECT, INSERT ON cash_voucher, cash_voucher_entry TO nexora_app;
GRANT UPDATE (blocked, note, updated_at, version) ON cash_voucher TO nexora_app;
GRANT SELECT, INSERT, UPDATE ON cash_slip, cash_pickup TO nexora_app;
GRANT SELECT, INSERT, DELETE ON cash_slip_item TO nexora_app;

-- ── Beleg ──
-- Bezeichnungen nach DSFinV-K: Gutscheine, Anzahlung und ihre Verrechnung
ALTER TABLE cash_receipt_line DROP CONSTRAINT cash_receipt_line_business_case_check,
  ADD CONSTRAINT cash_receipt_line_business_case_check CHECK (business_case IN ('Anfangsbestand', 'Umsatz', 'Forderungsaufloesung', 'Privateinlage', 'Privatentnahme', 'Geldtransit', 'DifferenzSollIst', 'Auszahlung',
    'MehrzweckgutscheinKauf', 'MehrzweckgutscheinEinloesung', 'Anzahlungseinstellung', 'Anzahlungsaufloesung')),
  ADD COLUMN voucher_id uuid,
  ADD FOREIGN KEY (tenant_id, voucher_id) REFERENCES cash_voucher (tenant_id, id),
  ADD CHECK ((voucher_id IS NOT NULL) = (business_case IN ('MehrzweckgutscheinKauf', 'MehrzweckgutscheinEinloesung')));

-- Eine Rückgabe darf statt Geld einen Gutschein ausgeben; diese Zeile nennt keine verkaufte Position
CREATE OR REPLACE FUNCTION guard_cash_return() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_sale uuid; v_sold numeric; v_back numeric;
BEGIN
  SELECT returns_id INTO v_sale FROM cash_receipt WHERE tenant_id = NEW.tenant_id AND id = NEW.receipt_id;
  IF v_sale IS NOT NULL AND NEW.business_case = 'MehrzweckgutscheinKauf' AND NEW.returns_position IS NULL THEN RETURN NEW; END IF;
  IF (v_sale IS NULL) <> (NEW.returns_position IS NULL) THEN RAISE EXCEPTION 'return line without sale' USING ERRCODE = 'NX156'; END IF;
  IF v_sale IS NULL THEN RETURN NEW; END IF;
  SELECT l.quantity INTO v_sold FROM cash_receipt_line l JOIN cash_receipt r ON r.id = l.receipt_id
    WHERE l.tenant_id = NEW.tenant_id AND l.receipt_id = v_sale AND l.position = NEW.returns_position AND r.kind = 'sale' AND r.status = 'finished';
  SELECT coalesce(-sum(l.quantity), 0) INTO v_back FROM cash_receipt_line l JOIN cash_receipt r ON r.id = l.receipt_id
    WHERE l.tenant_id = NEW.tenant_id AND r.returns_id = v_sale AND l.returns_position = NEW.returns_position;
  IF v_sold IS NULL OR NEW.quantity >= 0 OR v_back - NEW.quantity > v_sold THEN RAISE EXCEPTION 'more returned than sold' USING ERRCODE = 'NX156'; END IF;
  RETURN NEW;
END $$;

-- voucher = mit Gutschein bezahlt: Forderung gegen die Verbindlichkeit aus dem Gutschein, ohne Geldfluss
ALTER TABLE payment DROP CONSTRAINT payment_money_check, ADD CONSTRAINT payment_money_check CHECK (money IN ('bank', 'cash', 'card', 'voucher'));

-- Zählprotokoll: Stück je Münze und Schein in Cent, etwa {"5000": 3}
ALTER TABLE cash_shift ADD COLUMN denominations jsonb CHECK (denominations IS NULL OR jsonb_typeof(denominations) = 'object');

-- ── Wofür ein Artikel gedacht ist: Kasse, Dienstleistung (Angebot, Auftrag, Ticket, Reparatur) oder beides ──
ALTER TABLE product ADD COLUMN for_shop boolean NOT NULL DEFAULT true, ADD COLUMN for_service boolean NOT NULL DEFAULT true, ADD CONSTRAINT product_usage CHECK (for_shop OR for_service);
CREATE OR REPLACE VIEW product_list WITH (security_invoker = true) AS
  SELECT p.id, p.tenant_id, p.version, p.number, p.kind, CASE p.kind WHEN 'goods' THEN p.material_type ELSE p.kind END AS type, p.name, p.manufacturer, p.manufacturer_number, p.gtin, p.group_id, g.name AS group_name, p.unit, p.tax_class, p.sales_price, p.purchase_price,
         CASE WHEN p.sales_price > 0 AND p.purchase_price IS NOT NULL THEN round((p.sales_price - p.purchase_price) * 100 / p.sales_price, 1) END AS margin_percent,
         round(p.sales_price * 60 / p.planned_minutes, 2) AS hourly_price, p.planned_minutes, p.stocked, p.active, m.supplier_id AS main_supplier_id, m.name AS main_supplier, coalesce(n.suppliers, 0) AS suppliers,
         p.kind = 'goods' AND coalesce(n.suppliers, 0) = 0 AS no_supplier, p.kind <> 'bundle' AND p.purchase_price IS NULL AS no_purchase_price, p.sales_price = 0 AS no_sales_price, p.created_at, p.updated_at, p.for_shop, p.for_service
  FROM product p LEFT JOIN product_group g ON g.id = p.group_id
  LEFT JOIN LATERAL (SELECT s.supplier_id, b.name FROM product_supplier s JOIN business_partner b ON b.id = s.supplier_id WHERE s.product_id = p.id AND NOT s.blocked ORDER BY s.preferred DESC, s.price LIMIT 1) m ON true
  LEFT JOIN LATERAL (SELECT count(*)::int AS suppliers FROM product_supplier s WHERE s.product_id = p.id) n ON true;
