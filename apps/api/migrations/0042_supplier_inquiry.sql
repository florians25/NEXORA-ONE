-- Lieferantenanfrage: dieselben Artikel bei mehreren Lieferanten anfragen, Angebote vergleichen und daraus bestellen.

CREATE TABLE supplier_inquiry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  -- draft: Positionen änderbar · open: angefragt, Angebote laufen ein · ordered: mindestens eine Position bestellt
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'ordered', 'cancelled')),
  due_on date,
  needed_on date,
  -- steht auf der Anfrage
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
  -- Begründung der Auswahl, nur intern
  award_note text NOT NULL DEFAULT '' CHECK (length(award_note) <= 2000),
  sent_at timestamptz,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number)
);
CREATE INDEX supplier_inquiry_status_idx ON supplier_inquiry (tenant_id, status, created_at DESC);

CREATE TABLE supplier_inquiry_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  inquiry_id uuid NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  product_id uuid,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit text NOT NULL DEFAULT 'Stück' CHECK (length(trim(unit)) BETWEEN 1 AND 20),
  -- Auftragsposition, für die angefragt wird
  sales_item_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, inquiry_id, id),
  FOREIGN KEY (tenant_id, inquiry_id) REFERENCES supplier_inquiry (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
  FOREIGN KEY (tenant_id, sales_item_id) REFERENCES sales_item (tenant_id, id)
);
CREATE INDEX supplier_inquiry_item_idx ON supplier_inquiry_item (tenant_id, inquiry_id, position);

-- Angefragter Lieferant mit seinem Angebot
CREATE TABLE supplier_inquiry_supplier (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  inquiry_id uuid NOT NULL,
  supplier_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'quoted', 'declined')),
  quote_number text NOT NULL DEFAULT '' CHECK (length(quote_number) <= 100),
  valid_until date,
  shipping_cost numeric(14,2) NOT NULL DEFAULT 0 CHECK (shipping_cost >= 0),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
  -- daraus entstandene Bestellung
  order_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, inquiry_id, id),
  UNIQUE (tenant_id, inquiry_id, supplier_id),
  FOREIGN KEY (tenant_id, inquiry_id) REFERENCES supplier_inquiry (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES purchase_order (tenant_id, id)
);
CREATE INDEX supplier_inquiry_supplier_partner_idx ON supplier_inquiry_supplier (tenant_id, supplier_id);

-- Angebotener Preis je Position, netto nach Rabatt; ohne Zeile nicht angeboten
CREATE TABLE supplier_inquiry_price (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  inquiry_id uuid NOT NULL,
  invitation_id uuid NOT NULL,
  item_id uuid NOT NULL,
  unit_price numeric(14,4) NOT NULL CHECK (unit_price >= 0),
  net_amount numeric(14,2) NOT NULL CHECK (net_amount >= 0),
  available_on date,
  -- hier bestellt
  awarded boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, invitation_id, item_id),
  FOREIGN KEY (tenant_id, inquiry_id, invitation_id) REFERENCES supplier_inquiry_supplier (tenant_id, inquiry_id, id),
  FOREIGN KEY (tenant_id, inquiry_id, item_id) REFERENCES supplier_inquiry_item (tenant_id, inquiry_id, id)
);
CREATE UNIQUE INDEX supplier_inquiry_price_award_idx ON supplier_inquiry_price (tenant_id, inquiry_id, item_id) WHERE awarded;

-- Bedarf, der gerade angefragt wird
ALTER TABLE purchase_request ADD COLUMN inquiry_item_id uuid, ADD FOREIGN KEY (tenant_id, inquiry_item_id) REFERENCES supplier_inquiry_item (tenant_id, id);
CREATE INDEX purchase_request_inquiry_idx ON purchase_request (tenant_id, inquiry_item_id) WHERE inquiry_item_id IS NOT NULL;

-- Jeder Lieferant bekommt seine eigene festgeschriebene Anfrage; document_id ist die Zeile in supplier_inquiry_supplier
ALTER TABLE supply_pdf DROP CONSTRAINT supply_pdf_document_type_check, ADD CONSTRAINT supply_pdf_document_type_check CHECK (document_type IN ('purchase_order', 'delivery', 'supplier_inquiry'));

-- ── Bestelltes und Verworfenes bleibt; angefragte Positionen ändern sich nicht mehr ──
CREATE FUNCTION guard_inquiry() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.status IN ('ordered', 'cancelled') OR (OLD.status = 'open' AND NEW.status = 'draft') THEN RAISE EXCEPTION 'inquiry is final' USING ERRCODE = 'NX114'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER supplier_inquiry_guard BEFORE UPDATE ON supplier_inquiry FOR EACH ROW EXECUTE FUNCTION guard_inquiry();
CREATE FUNCTION guard_inquiry_part() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE state text := (SELECT status FROM supplier_inquiry WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.inquiry_id ELSE NEW.inquiry_id END);
BEGIN
  IF state IN ('ordered', 'cancelled') OR (state = 'open' AND (TG_TABLE_NAME = 'supplier_inquiry_item' OR (TG_TABLE_NAME = 'supplier_inquiry_supplier' AND TG_OP = 'DELETE')))
    OR (state = 'draft' AND TG_TABLE_NAME = 'supplier_inquiry_price') THEN RAISE EXCEPTION 'inquiry is final' USING ERRCODE = 'NX114'; END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['supplier_inquiry_item', 'supplier_inquiry_supplier', 'supplier_inquiry_price'] LOOP
    EXECUTE format('CREATE TRIGGER %I_guard BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION guard_inquiry_part()', t, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO nexora_app', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['supplier_inquiry', 'supplier_inquiry_item', 'supplier_inquiry_supplier', 'supplier_inquiry_price'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
CREATE TRIGGER supplier_inquiry_stamp BEFORE INSERT ON supplier_inquiry FOR EACH ROW EXECUTE FUNCTION stamp_creator();
GRANT SELECT, INSERT, UPDATE ON supplier_inquiry TO nexora_app;

-- ── Ansichten ──
CREATE VIEW supplier_inquiry_reference WITH (security_invoker = true) AS
  SELECT i.tenant_id, i.inquiry_id, i.id AS item_id, 'order'::text AS kind, d.id AS document_id, d.number, b.name AS partner_name
  FROM supplier_inquiry_item i JOIN sales_item s ON s.id = i.sales_item_id JOIN sales_document d ON d.id = s.document_id JOIN business_partner b ON b.id = d.partner_id
  UNION
  SELECT i.tenant_id, i.inquiry_id, i.id, CASE WHEN r.id IS NULL THEN 'service_order' ELSE 'repair' END, coalesce(r.id, o.id), coalesce(r.number, o.number), b.name
  FROM supplier_inquiry_item i JOIN purchase_request q ON q.inquiry_item_id = i.id LEFT JOIN repair_order r ON r.id = q.repair_order_id LEFT JOIN service_order o ON o.id = q.service_order_id
  JOIN business_partner b ON b.id = coalesce(r.partner_id, o.partner_id)
  WHERE i.sales_item_id IS NULL;
CREATE VIEW supplier_inquiry_list WITH (security_invoker = true) AS
  SELECT q.id, q.tenant_id, q.version, q.number, q.status, q.due_on, q.needed_on, q.created_by_name, q.created_at, q.updated_at,
         (SELECT count(*)::int FROM supplier_inquiry_item i WHERE i.tenant_id = q.tenant_id AND i.inquiry_id = q.id) AS items, x.suppliers, x.supplier_names, x.quotes,
         q.status = 'open' AND x.quotes + x.declined < x.suppliers AND q.due_on < (now() AT TIME ZONE 'Europe/Berlin')::date AS overdue,
         coalesce((SELECT string_agg(DISTINCT f.number, ', ' ORDER BY f.number) FROM supplier_inquiry_reference f WHERE f.inquiry_id = q.id), '') AS reference
  FROM supplier_inquiry q CROSS JOIN LATERAL (
    SELECT count(*)::int AS suppliers, count(*) FILTER (WHERE s.status = 'quoted')::int AS quotes, count(*) FILTER (WHERE s.status = 'declined')::int AS declined, coalesce(string_agg(b.name, ', ' ORDER BY b.name), '') AS supplier_names
    FROM supplier_inquiry_supplier s JOIN business_partner b ON b.id = s.supplier_id WHERE s.tenant_id = q.tenant_id AND s.inquiry_id = q.id) x;
CREATE OR REPLACE VIEW purchase_request_list WITH (security_invoker = true) AS
  SELECT r.id, r.tenant_id, r.version, r.product_id, p.number AS product_number, r.name, r.quantity, r.unit, r.needed_on, r.supplier_id, b.name AS supplier_name, r.source, r.sales_item_id, r.service_order_id,
         coalesce(d.number, s.number, ro.number, '') AS reference, d.id AS sales_document_id, r.note, r.status, i.order_id, h.number AS order_number, r.created_by_name, r.created_at, r.repair_order_id,
         CASE WHEN r.status = 'open' AND iq.status IN ('draft', 'open') THEN iq.number END AS inquiry_number
  FROM purchase_request r LEFT JOIN product p ON p.id = r.product_id LEFT JOIN business_partner b ON b.id = r.supplier_id
  LEFT JOIN sales_item k ON k.id = r.sales_item_id LEFT JOIN sales_document d ON d.id = k.document_id LEFT JOIN service_order s ON s.id = r.service_order_id LEFT JOIN repair_order ro ON ro.id = r.repair_order_id
  LEFT JOIN purchase_order_item i ON i.id = r.order_item_id LEFT JOIN purchase_order h ON h.id = i.order_id
  LEFT JOIN supplier_inquiry_item ii ON ii.id = r.inquiry_item_id LEFT JOIN supplier_inquiry iq ON iq.id = ii.inquiry_id;
GRANT SELECT ON supplier_inquiry_reference, supplier_inquiry_list TO nexora_app;

CREATE FUNCTION provision_inquiry(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES (p_tenant, 'supplier_inquiry', 'AF-', 100001, 999999);
$$;
REVOKE EXECUTE ON FUNCTION provision_inquiry(uuid) FROM PUBLIC;
SELECT provision_inquiry(id) FROM tenant;
