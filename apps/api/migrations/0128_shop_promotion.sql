-- Aktionen im Laden: mehrere Artikel mit gemeinsamem Zeitraum. Die Freigabe legt je Artikel einen Ladenpreis an; Kasse, Verkäuferplatz und Etikett kennen nur diesen.

-- Kurznummer zum Eintippen an der Kasse
ALTER TABLE product ADD COLUMN plu text CHECK (plu ~ '^[1-9][0-9]{0,4}$'), ADD CONSTRAINT product_plu_key UNIQUE (tenant_id, plu);
CREATE OR REPLACE VIEW product_list WITH (security_invoker = true) AS
  SELECT p.id, p.tenant_id, p.version, p.number, p.kind, CASE p.kind WHEN 'goods' THEN p.material_type ELSE p.kind END AS type, p.name, p.manufacturer, p.manufacturer_number, p.gtin, p.group_id, g.name AS group_name, p.unit, p.tax_class, p.sales_price, p.purchase_price,
         CASE WHEN p.sales_price > 0 AND p.purchase_price IS NOT NULL THEN round((p.sales_price - p.purchase_price) * 100 / p.sales_price, 1) END AS margin_percent,
         round(p.sales_price * 60 / p.planned_minutes, 2) AS hourly_price, p.planned_minutes, p.stocked, p.active, m.supplier_id AS main_supplier_id, m.name AS main_supplier, coalesce(n.suppliers, 0) AS suppliers,
         p.kind = 'goods' AND coalesce(n.suppliers, 0) = 0 AS no_supplier, p.kind <> 'bundle' AND p.purchase_price IS NULL AS no_purchase_price, p.sales_price = 0 AS no_sales_price, p.created_at, p.updated_at, p.for_shop, p.for_service, p.plu
  FROM product p LEFT JOIN product_group g ON g.id = p.group_id
  LEFT JOIN LATERAL (SELECT s.supplier_id, b.name FROM product_supplier s JOIN business_partner b ON b.id = s.supplier_id WHERE s.product_id = p.id AND NOT s.blocked ORDER BY s.preferred DESC, s.price LIMIT 1) m ON true
  LEFT JOIN LATERAL (SELECT count(*)::int AS suppliers FROM product_supplier s WHERE s.product_id = p.id) n ON true;

CREATE TABLE shop_promotion (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 100),
  valid_from date NOT NULL,
  valid_to date NOT NULL,
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'released')),
  released_at timestamptz,
  released_by_name text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (valid_to >= valid_from),
  CHECK (valid_to - valid_from <= 366),
  CHECK ((status = 'released') = (released_at IS NOT NULL))
);
CREATE INDEX shop_promotion_list_idx ON shop_promotion (tenant_id, valid_from DESC);

CREATE TABLE shop_promotion_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  promotion_id uuid NOT NULL,
  product_id uuid NOT NULL,
  -- Aktionspreis je Einheit mit Umsatzsteuer
  gross numeric(14,2) NOT NULL CHECK (gross > 0),
  planned numeric(14,3) CHECK (planned > 0),
  -- bei der Freigabe festgehalten: Normalpreis und niedrigster Endpreis der 30 Tage vor Beginn
  regular_gross numeric(14,2),
  lowest_gross numeric(14,2),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, promotion_id, product_id),
  FOREIGN KEY (tenant_id, promotion_id) REFERENCES shop_promotion (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id)
);
CREATE INDEX shop_promotion_item_product_idx ON shop_promotion_item (tenant_id, product_id);

ALTER TABLE shop_price ADD COLUMN promotion_id uuid, ADD FOREIGN KEY (tenant_id, promotion_id) REFERENCES shop_promotion (tenant_id, id),
  ADD CONSTRAINT shop_price_promotion_key UNIQUE (tenant_id, promotion_id, product_id), ADD CHECK (promotion_id IS NULL OR valid_to IS NOT NULL);
CREATE OR REPLACE FUNCTION guard_shop_price() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.product_id, NEW.gross, NEW.valid_from, NEW.promotion_id) IS DISTINCT FROM (OLD.product_id, OLD.gross, OLD.valid_from, OLD.promotion_id) THEN RAISE EXCEPTION 'shop price is fixed' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;

-- Nach der Freigabe stehen Artikel, Preise und Beginn fest; nur das Ende lässt sich vorziehen. Zurück in den Entwurf geht es, solange keine Preise mehr dazu bestehen.
CREATE FUNCTION guard_shop_promotion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'released promotion is fixed' USING ERRCODE = '23514'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'released' AND NEW.status = 'released' AND (NEW.valid_from IS DISTINCT FROM OLD.valid_from OR NEW.valid_to > OLD.valid_to) THEN RAISE EXCEPTION 'released promotion is fixed' USING ERRCODE = '23514'; END IF;
  IF OLD.status = 'released' AND NEW.status = 'draft' AND EXISTS (SELECT 1 FROM shop_price WHERE promotion_id = OLD.id) THEN RAISE EXCEPTION 'promotion still has prices' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER shop_promotion_guard BEFORE UPDATE OR DELETE ON shop_promotion FOR EACH ROW EXECUTE FUNCTION guard_shop_promotion();
CREATE FUNCTION guard_shop_promotion_item() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM shop_promotion WHERE id = CASE TG_OP WHEN 'DELETE' THEN OLD.promotion_id ELSE NEW.promotion_id END AND status = 'released') THEN RAISE EXCEPTION 'released promotion is fixed' USING ERRCODE = '23514'; END IF;
  RETURN CASE TG_OP WHEN 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER shop_promotion_item_guard BEFORE INSERT OR UPDATE OR DELETE ON shop_promotion_item FOR EACH ROW EXECUTE FUNCTION guard_shop_promotion_item();

CREATE TRIGGER shop_promotion_touch BEFORE UPDATE ON shop_promotion FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER shop_promotion_audit AFTER INSERT OR UPDATE OR DELETE ON shop_promotion FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER shop_promotion_item_audit AFTER INSERT OR UPDATE OR DELETE ON shop_promotion_item FOR EACH ROW EXECUTE FUNCTION audit_row();
ALTER TABLE shop_promotion ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_promotion_item ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_all ON shop_promotion USING (tenant_id = current_tenant() AND current_partner() IS NULL);
CREATE POLICY internal_all ON shop_promotion_item USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT, UPDATE, DELETE ON shop_promotion, shop_promotion_item TO nexora_app;
