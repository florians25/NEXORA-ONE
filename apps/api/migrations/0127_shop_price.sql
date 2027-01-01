-- Ladenpreise: Endpreise für Kasse, Verkäuferplatz und Preisetikett. Mit Enddatum ist es eine Aktion, ohne gilt der Preis, bis ein neuer folgt.
CREATE TABLE shop_price (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  product_id uuid NOT NULL,
  -- Preis je Einheit mit Umsatzsteuer
  gross numeric(14,2) NOT NULL CHECK (gross > 0),
  valid_from date NOT NULL,
  valid_to date,
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  created_by uuid,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (valid_to >= valid_from),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id)
);
CREATE INDEX shop_price_product_idx ON shop_price (tenant_id, product_id, valid_from DESC);
-- Ein Preis, zu dem schon verkauft worden sein kann, bleibt als Nachweis stehen: geändert wird nur sein Ende
CREATE FUNCTION guard_shop_price() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.product_id, NEW.gross, NEW.valid_from) IS DISTINCT FROM (OLD.product_id, OLD.gross, OLD.valid_from) THEN RAISE EXCEPTION 'shop price is fixed' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER shop_price_guard BEFORE UPDATE ON shop_price FOR EACH ROW EXECUTE FUNCTION guard_shop_price();
CREATE TRIGGER shop_price_touch BEFORE UPDATE ON shop_price FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER shop_price_audit AFTER INSERT OR UPDATE OR DELETE ON shop_price FOR EACH ROW EXECUTE FUNCTION audit_row();
ALTER TABLE shop_price ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_all ON shop_price USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT, UPDATE, DELETE ON shop_price TO nexora_app;
