-- Arbeitsstand des Voranschlags einer Reparatur: Positionen lassen sich sichern, bevor daraus eine unveränderliche Fassung wird.
-- Teile verbindet der Artikel: Er steht je Reparatur höchstens einmal in repair_part.
CREATE TABLE repair_estimate_draft (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  order_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, order_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES repair_order (tenant_id, id)
);
CREATE TABLE repair_estimate_draft_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  draft_id uuid NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  -- Ohne Artikel nennt label, wofür noch einer zu wählen ist; ausstellen lässt sich eine solche Zeile nicht
  product_id uuid,
  label text NOT NULL DEFAULT '' CHECK (length(label) <= 200),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  quantity numeric(14,3) NOT NULL CHECK (quantity >= 0),
  unit_price numeric(14,4) NOT NULL CHECK (unit_price >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, draft_id, position),
  CHECK (product_id IS NOT NULL OR label <> ''),
  FOREIGN KEY (tenant_id, draft_id) REFERENCES repair_estimate_draft (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id)
);
CREATE INDEX repair_estimate_draft_item_product_idx ON repair_estimate_draft_item (tenant_id, product_id) WHERE product_id IS NOT NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['repair_estimate_draft', 'repair_estimate_draft_item'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t || '_audit', t);
  END LOOP;
END $$;
CREATE TRIGGER repair_estimate_draft_touch BEFORE UPDATE ON repair_estimate_draft FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER repair_estimate_draft_content BEFORE INSERT OR UPDATE ON repair_estimate_draft FOR EACH ROW EXECUTE FUNCTION guard_repair_content();
GRANT SELECT, INSERT, UPDATE, DELETE ON repair_estimate_draft TO nexora_app;
GRANT SELECT, INSERT, DELETE ON repair_estimate_draft_item TO nexora_app;
