-- Gemeinsames ERP-Fundament: Artikel, Verkaufsbelege, Belegfluss, Fakturavorrat, Eingangsrechnungen.
-- Fachliche Regeln und Oberflächen liegen in den Modulen, die darauf aufbauen.

-- ── Stammdaten ──
CREATE TABLE cost_center (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  code text NOT NULL CHECK (code ~ '^[A-Za-z0-9._-]{1,20}$'),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code)
);

CREATE TABLE product_group (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);

-- Beschreibt einen Produkttyp; einzelne Exemplare (Serien) und genutzte Geräte (CMDB) sind getrennt
CREATE TABLE product (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('service', 'goods', 'license', 'bundle')),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  -- erscheint auf Belegen
  description text NOT NULL DEFAULT '',
  internal_note text NOT NULL DEFAULT '',
  group_id uuid,
  unit text NOT NULL DEFAULT 'Stück' CHECK (length(trim(unit)) BETWEEN 1 AND 20),
  -- Einheit nach UN/ECE Rec. 20 für E-Rechnungen, z. B. C62 Stück, HUR Stunde, MON Monat
  unit_code text NOT NULL DEFAULT 'C62' CHECK (unit_code ~ '^[A-Z0-9]{2,3}$'),
  -- steuerliche Einordnung der Leistung; die Behandlung im Einzelfall entscheidet die Steuerermittlung
  tax_class text NOT NULL DEFAULT 'standard' CHECK (tax_class IN ('standard', 'reduced', 'exempt')),
  sales_price numeric(14,4) NOT NULL DEFAULT 0 CHECK (sales_price >= 0),
  purchase_price numeric(14,4) CHECK (purchase_price >= 0),
  manufacturer text NOT NULL DEFAULT '',
  manufacturer_number text NOT NULL DEFAULT '',
  gtin text CHECK (gtin ~ '^[0-9]{8,14}$'),
  stocked boolean NOT NULL DEFAULT false,
  tracking text NOT NULL DEFAULT 'none' CHECK (tracking IN ('none', 'serial', 'batch')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  UNIQUE (tenant_id, gtin),
  CHECK (kind = 'goods' OR NOT stocked),
  CHECK (stocked OR tracking = 'none'),
  FOREIGN KEY (tenant_id, group_id) REFERENCES product_group (tenant_id, id)
);
CREATE INDEX product_name_idx ON product USING gin (lower(name) gin_trgm_ops);
CREATE INDEX product_group_idx ON product (tenant_id, group_id);

-- ── Verkaufsbelege: Angebot und Kundenauftrag ──
CREATE TABLE sales_document (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  kind text NOT NULL CHECK (kind IN ('quote', 'order')),
  number text NOT NULL,
  -- Angebotsfassungen teilen Nummer und Ursprung; nur eine ist gültig
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  root_id uuid,
  partner_id uuid NOT NULL,
  contact_id uuid,
  -- Leistungs- oder Lieferort; NULL = Hauptstandort des Kunden
  site_id uuid,
  status text NOT NULL,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  intro text NOT NULL DEFAULT '',
  closing text NOT NULL DEFAULT '',
  internal_note text NOT NULL DEFAULT '',
  customer_reference text NOT NULL DEFAULT '',
  document_date date NOT NULL,
  valid_until date,
  delivery_date date,
  payment_term_id uuid,
  owner_id uuid,
  currency char(3) NOT NULL DEFAULT 'EUR',
  discount_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
  net_total numeric(14,2) NOT NULL DEFAULT 0,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, id),
  UNIQUE (tenant_id, kind, number, revision),
  CHECK (CASE kind WHEN 'quote' THEN status IN ('draft', 'sent', 'accepted', 'rejected', 'expired', 'superseded')
                   ELSE status IN ('open', 'completed', 'cancelled') END),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, contact_id) REFERENCES contact (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, site_id) REFERENCES site (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, payment_term_id) REFERENCES payment_term (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, partner_id, root_id) REFERENCES sales_document (tenant_id, partner_id, id)
);
CREATE INDEX sales_document_partner_idx ON sales_document (tenant_id, partner_id, kind);
CREATE INDEX sales_document_status_idx ON sales_document (tenant_id, kind, status, document_date);
CREATE UNIQUE INDEX sales_document_one_accepted ON sales_document (tenant_id, number) WHERE kind = 'quote' AND status = 'accepted';

CREATE TABLE sales_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  document_id uuid NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  kind text NOT NULL DEFAULT 'item' CHECK (kind IN ('item', 'text')),
  product_id uuid,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  quantity numeric(14,3) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit text NOT NULL DEFAULT 'Stück' CHECK (length(trim(unit)) BETWEEN 1 AND 20),
  unit_code text NOT NULL DEFAULT 'C62' CHECK (unit_code ~ '^[A-Z0-9]{2,3}$'),
  unit_price numeric(14,4) NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
  discount_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
  -- Menge × Preis − Positionsrabatt, kaufmännisch gerundet; Belegrabatt wirkt erst auf die Summe
  net_amount numeric(14,2) NOT NULL DEFAULT 0,
  tax_class text NOT NULL DEFAULT 'standard' CHECK (tax_class IN ('standard', 'reduced', 'exempt')),
  -- kalkulierte eigene Kosten je Einheit, nie für Kunden
  unit_cost numeric(14,4) CHECK (unit_cost >= 0),
  optional boolean NOT NULL DEFAULT false,
  -- vom Kunden bei der Annahme gewählt
  selected boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, document_id) REFERENCES sales_document (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id)
);
CREATE INDEX sales_item_document_idx ON sales_item (tenant_id, partner_id, document_id, position);
CREATE INDEX sales_item_product_idx ON sales_item (tenant_id, product_id);

-- ── Belegfluss: Vorgänger → Nachfolger, auf Positionsebene mit Menge ──
-- Typen: quote, order, ticket, service_order, delivery, purchase_order, goods_receipt, supplier_invoice, invoice, contract, repair, project …
CREATE TABLE document_flow (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  from_type text NOT NULL CHECK (from_type ~ '^[a-z_]{3,40}$'),
  from_id uuid NOT NULL,
  from_item_id uuid,
  to_type text NOT NULL CHECK (to_type ~ '^[a-z_]{3,40}$'),
  to_id uuid NOT NULL,
  to_item_id uuid,
  quantity numeric(14,3),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (tenant_id, from_type, from_id, from_item_id, to_type, to_id, to_item_id),
  CHECK (from_id <> to_id)
);
CREATE INDEX document_flow_to_idx ON document_flow (tenant_id, to_type, to_id);

-- ── Fakturavorrat: jede abrechenbare Leistung genau einmal ──
-- source_type/source_id/source_key ist der Idempotenzschlüssel: eine wiederholte Übergabe erzeugt keine zweite Zeile.
CREATE TABLE billable_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  source_type text NOT NULL CHECK (source_type ~ '^[a-z_]{3,40}$'),
  source_id uuid NOT NULL,
  source_key text NOT NULL DEFAULT '' CHECK (length(source_key) <= 200),
  -- Klammer für gemeinsame Abrechnung, z. B. Serviceauftrag, Kundenauftrag oder Vertrag
  reference_type text NOT NULL DEFAULT '' CHECK (reference_type = '' OR reference_type ~ '^[a-z_]{3,40}$'),
  reference_id uuid,
  reference_label text NOT NULL DEFAULT '',
  product_id uuid,
  cost_center_id uuid,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  service_from date NOT NULL,
  service_to date NOT NULL,
  quantity numeric(14,3) NOT NULL CHECK (quantity <> 0),
  unit text NOT NULL CHECK (length(trim(unit)) BETWEEN 1 AND 20),
  unit_code text NOT NULL DEFAULT 'C62' CHECK (unit_code ~ '^[A-Z0-9]{2,3}$'),
  unit_price numeric(14,4) NOT NULL,
  discount_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
  -- negativ nur für Nachberechnung zugunsten des Kunden
  net_amount numeric(14,2) NOT NULL,
  tax_class text NOT NULL DEFAULT 'standard' CHECK (tax_class IN ('standard', 'reduced', 'exempt')),
  -- eigene Kosten gesamt, nie für Kunden
  cost_amount numeric(14,2),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'blocked', 'drafted', 'invoiced', 'cancelled')),
  block_reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, id),
  UNIQUE (tenant_id, source_type, source_id, source_key),
  CHECK (service_to >= service_from),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
  FOREIGN KEY (tenant_id, cost_center_id) REFERENCES cost_center (tenant_id, id)
);
CREATE INDEX billable_item_open_idx ON billable_item (tenant_id, partner_id, service_to) WHERE status IN ('open', 'blocked', 'drafted');
CREATE INDEX billable_item_reference_idx ON billable_item (tenant_id, reference_type, reference_id);
CREATE INDEX billable_item_product_idx ON billable_item (tenant_id, product_id);

-- ── Eingangsrechnungen; der Vorgang ist weder Kundenrechnung noch Lagerbewegung ──
CREATE TABLE supplier_invoice (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  kind text NOT NULL DEFAULT 'invoice' CHECK (kind IN ('invoice', 'credit_note')),
  supplier_id uuid NOT NULL,
  supplier_number text NOT NULL CHECK (length(trim(supplier_number)) BETWEEN 1 AND 100),
  invoice_date date NOT NULL,
  received_on date NOT NULL,
  due_on date,
  service_from date,
  service_to date,
  currency char(3) NOT NULL DEFAULT 'EUR',
  net_total numeric(14,2) NOT NULL DEFAULT 0,
  tax_total numeric(14,2) NOT NULL DEFAULT 0,
  gross_total numeric(14,2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'review', 'approved', 'rejected', 'cancelled')),
  status_note text NOT NULL DEFAULT '',
  -- Herkunft: manual, upload, email, e_invoice
  channel text NOT NULL DEFAULT 'manual' CHECK (channel IN ('manual', 'upload', 'email', 'e_invoice')),
  corrects_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK (service_to >= service_from),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, corrects_id) REFERENCES supplier_invoice (tenant_id, id)
);
-- Dieselbe Rechnung eines Lieferanten nur einmal, unabhängig von Schreibweise und Leerzeichen
CREATE UNIQUE INDEX supplier_invoice_duplicate_idx ON supplier_invoice (tenant_id, supplier_id, lower(regexp_replace(supplier_number, '\s', '', 'g')))
  WHERE status NOT IN ('rejected', 'cancelled');
CREATE INDEX supplier_invoice_status_idx ON supplier_invoice (tenant_id, status, due_on);

CREATE TABLE supplier_invoice_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  invoice_id uuid NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  product_id uuid,
  cost_center_id uuid,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  quantity numeric(14,3) NOT NULL DEFAULT 1 CHECK (quantity <> 0),
  unit text NOT NULL DEFAULT 'Stück',
  unit_price numeric(14,4) NOT NULL DEFAULT 0,
  net_amount numeric(14,2) NOT NULL,
  tax_rate numeric(5,2) NOT NULL DEFAULT 19 CHECK (tax_rate BETWEEN 0 AND 100),
  service_from date,
  service_to date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, invoice_id, position),
  CHECK (service_to >= service_from),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES supplier_invoice (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
  FOREIGN KEY (tenant_id, cost_center_id) REFERENCES cost_center (tenant_id, id)
);
CREATE INDEX supplier_invoice_item_product_idx ON supplier_invoice_item (tenant_id, product_id);

-- ── Schutz: alle Tabellen intern; Module öffnen Kunden gezielt eigene Sichten ──
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cost_center','product_group','product','sales_document','sales_item','billable_item','supplier_invoice','supplier_invoice_item'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['cost_center','product_group','product','sales_document','sales_item','document_flow','billable_item','supplier_invoice','supplier_invoice_item'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON cost_center, product_group, product, sales_document, billable_item, supplier_invoice TO nexora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON sales_item, supplier_invoice_item TO nexora_app;
GRANT SELECT, INSERT ON document_flow TO nexora_app;

-- ── Grundeinstellungen je Mandant; auch beim Anlegen neuer Mandanten aufgerufen ──
CREATE FUNCTION provision_erp(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES
    (p_tenant, 'product', 'ART-', 100001, 999999), (p_tenant, 'quote', 'AN-', 100001, 999999),
    (p_tenant, 'sales_order', 'KA-', 100001, 999999), (p_tenant, 'supplier_invoice', 'ER-', 100001, 999999);
$$;
REVOKE EXECUTE ON FUNCTION provision_erp(uuid) FROM PUBLIC;
SELECT provision_erp(id) FROM tenant;

-- Neue Rechte für bestehende Standardrollen, entspricht packages/domain/src/permissions.ts
UPDATE role SET permissions = permissions || CASE key
    WHEN 'owner' THEN '{product.read,product.write,sales.read,sales.internal,sales.write,sales.accept,purchase.read,purchase.write,purchase.approve,stock.read,stock.write,contract.read,contract.internal,contract.write,billing.run,invoice.read,invoice.internal,invoice.write,invoice.issue,finance.read,finance.write,problem.read,problem.write,change.read,change.write,change.approve}'::text[]
    WHEN 'service_desk' THEN '{product.read,sales.read,stock.read,stock.write,contract.read,problem.read,problem.write,change.read,change.write}'
    WHEN 'technician' THEN '{product.read,stock.read,stock.write,contract.read,problem.read,problem.write,change.read,change.write}'
    WHEN 'dispatcher' THEN '{product.read,sales.read,stock.read,stock.write,contract.read,problem.read,change.read,change.write}'
    WHEN 'sales' THEN '{product.read,product.write,sales.read,sales.internal,sales.write,stock.read,contract.read,contract.internal,contract.write,invoice.read,invoice.internal}'
    WHEN 'purchasing' THEN '{product.read,product.write,sales.read,purchase.read,purchase.write,stock.read,stock.write,contract.read}'
    WHEN 'accounting' THEN '{product.read,sales.read,sales.internal,purchase.read,purchase.write,purchase.approve,stock.read,contract.read,contract.internal,billing.run,invoice.read,invoice.internal,invoice.write,invoice.issue,finance.read,finance.write}'
    WHEN 'auditor' THEN '{product.read,sales.read,sales.internal,purchase.read,stock.read,contract.read,contract.internal,invoice.read,invoice.internal,finance.read,problem.read,change.read}'
    WHEN 'customer_admin' THEN '{sales.read,sales.accept,contract.read,invoice.read}'
    ELSE '{}'::text[] END;

-- Kundenrollen für das Portal: Besteller, Freigeber, Rechnungsleser
INSERT INTO role (tenant_id, key, external, permissions)
  SELECT t.id, r.key, true, r.permissions FROM tenant t CROSS JOIN (VALUES
    ('customer_orderer', '{partner.read,ticket.read,ticket.create,ci.read,knowledge.read,catalog.read,catalog.order,order.read}'::text[]),
    ('customer_approver', '{partner.read,ticket.read,ticket.create,ticket.approve,ci.read,knowledge.read,catalog.read,catalog.order,order.read,order.confirm,sales.read,sales.accept,contract.read}'),
    ('customer_billing', '{partner.read,knowledge.read,sales.read,contract.read,invoice.read}')) r(key, permissions);
