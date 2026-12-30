-- Materialanforderung als dritte Ticketart (Nummernkreis 84) mit eigenen Positionen: Toner leer, Verbrauchsmaterial, Zubehör.
-- Der Kunde nennt, was fehlt; der Betrieb ordnet einen Artikel zu, und daraus entstehen Reservierung oder Bestellung.
ALTER TABLE task DROP CONSTRAINT task_type_check, ADD CONSTRAINT task_type_check CHECK (type IN ('incident', 'request', 'material'));
ALTER TABLE ticket_template DROP CONSTRAINT ticket_template_type_check, ADD CONSTRAINT ticket_template_type_check CHECK (type IN ('incident', 'request', 'material'));

CREATE OR REPLACE FUNCTION number_range_plan() RETURNS TABLE (object text, old_prefix text, first_value bigint, last_value bigint) LANGUAGE sql IMMUTABLE AS $$
  VALUES
    ('product', 'ART-', 412001, 499999), ('partner', 'GP-', 200001, 299999),
    -- Service
    ('incident', 'INC-', 8000001, 8099999), ('request', 'REQ-', 8100001, 8199999), ('problem', 'PRB-', 8200001, 8299999), ('change', 'CHG-', 8300001, 8399999), ('material', 'MAT-', 8400001, 8499999), ('major', 'MI-', 1400001, 1499999),
    ('service_order', 'SA-', 1500001, 1599999), ('repair', 'RA-', 7000001, 7099999), ('kb', 'KB-', 1700001, 1799999), ('claim', 'REK-', 1800001, 1899999),
    -- Vertrieb
    ('sales_order', 'KA-', 2000001, 2099999), ('opportunity', 'CH-', 2100001, 2199999), ('estimate', 'KV-', 2300001, 2399999), ('billing_run', 'AL-', 2700001, 2799999), ('project', 'PR-', 2800001, 2899999),
    ('lead', 'LE-', 2900001, 2999999), ('quote', 'AN-', 3000001, 3099999), ('delivery', 'LS-', 3500001, 3599999), ('contract', 'VT-', 9000001, 9099999),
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

INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) SELECT id, 'material', 'MAT-', 1, 999999 FROM tenant;

CREATE TABLE task_material (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  task_id uuid NOT NULL,
  -- Reihenfolge der Erfassung
  position integer GENERATED ALWAYS AS IDENTITY,
  -- leer, solange noch kein Artikel zugeordnet ist, etwa bei Meldungen aus dem Kundenportal
  product_id uuid,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  quantity numeric(12,3) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit text NOT NULL DEFAULT '' CHECK (length(unit) <= 20),
  -- für welches Gerät, etwa den Drucker
  ci_id uuid,
  -- Auftrag, über den das Material besorgt wird; danach steht die Position fest
  order_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, ci_id) REFERENCES configuration_item (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES sales_document (tenant_id, id),
  CHECK (order_id IS NULL OR product_id IS NOT NULL)
);
CREATE INDEX task_material_task_idx ON task_material (tenant_id, partner_id, task_id);
CREATE INDEX task_material_ci_idx ON task_material (tenant_id, ci_id) WHERE ci_id IS NOT NULL;
CREATE TRIGGER task_material_touch BEFORE UPDATE ON task_material FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER task_material_audit AFTER INSERT OR UPDATE OR DELETE ON task_material FOR EACH ROW EXECUTE FUNCTION audit_row();
ALTER TABLE task_material ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_all ON task_material USING (tenant_id = current_tenant() AND current_partner() IS NULL);
CREATE POLICY external_read ON task_material FOR SELECT USING (tenant_id = current_tenant() AND partner_id = current_partner());
GRANT SELECT, INSERT, UPDATE, DELETE ON task_material TO nexora_app;

-- Was über einen Auftrag läuft, wird dort geändert oder zurückgegeben
CREATE FUNCTION keep_ordered_material() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.order_id IS NOT NULL THEN RAISE EXCEPTION 'material is already on an order' USING ERRCODE = 'foreign_key_violation'; END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER task_material_keep BEFORE DELETE ON task_material FOR EACH ROW EXECUTE FUNCTION keep_ordered_material();
