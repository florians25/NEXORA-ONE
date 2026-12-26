-- Artikelstamm: Materialarten, Pauschalen, weitere Stammdaten, Lieferantenkonditionen mit Staffelpreisen, Pflegeliste.

ALTER TABLE product DROP CONSTRAINT product_kind_check, ADD CONSTRAINT product_kind_check CHECK (kind IN ('service', 'flat', 'goods', 'license', 'bundle')),
  DROP CONSTRAINT product_construction_service, ADD CONSTRAINT product_construction_service CHECK (NOT construction OR kind IN ('service', 'flat')),
  -- Materialart, nur bei Ware von Bedeutung: Handelsware, Ersatzteil, Verbrauchsmaterial, Zubehör
  ADD COLUMN material_type text NOT NULL DEFAULT 'trade' CHECK (material_type IN ('trade', 'spare', 'consumable', 'accessory')),
  ADD CONSTRAINT product_material_goods CHECK (kind = 'goods' OR material_type = 'trade'),
  -- kalkulierte Zeit je Einheit bei Dienstleistungen und Pauschalen
  ADD COLUMN planned_minutes integer CHECK (planned_minutes BETWEEN 1 AND 60000),
  ADD CONSTRAINT product_planned_kind CHECK (planned_minutes IS NULL OR kind IN ('service', 'flat')),
  ADD COLUMN warranty_months integer CHECK (warranty_months BETWEEN 0 AND 240),
  -- steht auf Bestellung und Lieferantenanfrage
  ADD COLUMN purchase_text text NOT NULL DEFAULT '' CHECK (length(purchase_text) <= 2000),
  ADD COLUMN website text NOT NULL DEFAULT '' CHECK (length(website) <= 500),
  ADD COLUMN net_weight numeric(12,3) CHECK (net_weight >= 0),
  ADD COLUMN origin_country text CHECK (origin_country ~ '^[A-Z]{2}$'),
  -- Warennummer der Außenhandelsstatistik
  ADD COLUMN customs_number text CHECK (customs_number ~ '^[0-9]{8,11}$'),
  ADD COLUMN successor_id uuid CHECK (successor_id <> id),
  ADD FOREIGN KEY (tenant_id, successor_id) REFERENCES product (tenant_id, id);
UPDATE product p SET material_type = 'spare' FROM spare_part s WHERE s.product_id = p.id AND p.kind = 'goods';
CREATE INDEX product_successor_idx ON product (tenant_id, successor_id) WHERE successor_id IS NOT NULL;

ALTER TABLE product_supplier ADD UNIQUE (tenant_id, id),
  ADD COLUMN supplier_name text NOT NULL DEFAULT '' CHECK (length(supplier_name) <= 200),
  ADD COLUMN valid_to date,
  ADD COLUMN website text NOT NULL DEFAULT '' CHECK (length(website) <= 500),
  ADD COLUMN note text NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
  -- gesperrte Lieferanten schlägt die Bedarfsermittlung nicht mehr vor
  ADD COLUMN blocked boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT product_supplier_blocked CHECK (NOT (blocked AND preferred));

CREATE TABLE product_supplier_price (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  offer_id uuid NOT NULL,
  min_quantity numeric(14,3) NOT NULL CHECK (min_quantity > 0),
  price numeric(14,4) NOT NULL CHECK (price >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, offer_id, min_quantity),
  FOREIGN KEY (tenant_id, offer_id) REFERENCES product_supplier (tenant_id, id) ON DELETE CASCADE
);
CREATE TRIGGER product_supplier_price_touch BEFORE UPDATE ON product_supplier_price FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER product_supplier_price_audit AFTER INSERT OR UPDATE OR DELETE ON product_supplier_price FOR EACH ROW EXECUTE FUNCTION audit_row();
ALTER TABLE product_supplier_price ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_all ON product_supplier_price USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT, UPDATE, DELETE ON product_supplier_price TO nexora_app;

-- Preis eines Lieferanten für eine Menge: höchste erreichte Staffel, sonst der Grundpreis
CREATE FUNCTION supplier_price(p_offer uuid, p_quantity numeric) RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT coalesce((SELECT t.price FROM product_supplier_price t WHERE t.offer_id = p_offer AND t.min_quantity <= p_quantity ORDER BY t.min_quantity DESC LIMIT 1), (SELECT s.price FROM product_supplier s WHERE s.id = p_offer));
$$;

CREATE VIEW product_list WITH (security_invoker = true) AS
  SELECT p.id, p.tenant_id, p.version, p.number, p.kind, CASE p.kind WHEN 'goods' THEN p.material_type ELSE p.kind END AS type, p.name, p.manufacturer, p.manufacturer_number, p.gtin, p.group_id, g.name AS group_name, p.unit, p.tax_class, p.sales_price, p.purchase_price,
         CASE WHEN p.sales_price > 0 AND p.purchase_price IS NOT NULL THEN round((p.sales_price - p.purchase_price) * 100 / p.sales_price, 1) END AS margin_percent,
         round(p.sales_price * 60 / p.planned_minutes, 2) AS hourly_price, p.planned_minutes, p.stocked, p.active, m.supplier_id AS main_supplier_id, m.name AS main_supplier, coalesce(n.suppliers, 0) AS suppliers,
         p.kind = 'goods' AND coalesce(n.suppliers, 0) = 0 AS no_supplier, p.kind <> 'bundle' AND p.purchase_price IS NULL AS no_purchase_price, p.sales_price = 0 AS no_sales_price, p.created_at, p.updated_at
  FROM product p LEFT JOIN product_group g ON g.id = p.group_id
  LEFT JOIN LATERAL (SELECT s.supplier_id, b.name FROM product_supplier s JOIN business_partner b ON b.id = s.supplier_id WHERE s.product_id = p.id AND NOT s.blocked ORDER BY s.preferred DESC, s.price LIMIT 1) m ON true
  LEFT JOIN LATERAL (SELECT count(*)::int AS suppliers FROM product_supplier s WHERE s.product_id = p.id) n ON true;
GRANT SELECT ON product_list TO nexora_app;
