-- Controlling: Angaben für die Kostenprognose und Artikelbezug an Zeiten.

-- ── Wiederkehrende Kosten: was davon in die Kostenprognose zählt ──
ALTER TABLE ctl_recurring_cost
  -- open: noch nicht zugeordnet, zählt nicht · none: Zahlung ohne Kosten, etwa Tilgung oder Steuer
  ADD COLUMN cost_type text NOT NULL DEFAULT 'open' CHECK (cost_type IN ('open', 'overhead', 'personnel', 'none')),
  -- im Zahlbetrag enthaltene Vorsteuer; Kosten sind netto
  ADD COLUMN tax_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (tax_percent BETWEEN 0 AND 30),
  -- Lieferant, dessen Rechnung diese Kosten belegt: Liegt sie für den Zeitraum vor, zählt nur die Rechnung
  ADD COLUMN supplier_id uuid,
  ADD FOREIGN KEY (tenant_id, supplier_id) REFERENCES business_partner (tenant_id, id);
CREATE INDEX ctl_recurring_cost_supplier_idx ON ctl_recurring_cost (tenant_id, supplier_id) WHERE supplier_id IS NOT NULL;

-- ── Artikel (Dienstleistung) an der Leistungsart und an der Zeit ──
ALTER TABLE activity_type ADD COLUMN product_id uuid, ADD FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id);
CREATE INDEX activity_type_product_idx ON activity_type (tenant_id, product_id) WHERE product_id IS NOT NULL;
ALTER TABLE time_entry ADD COLUMN product_id uuid, ADD FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id);
CREATE INDEX time_entry_product_idx ON time_entry (tenant_id, product_id) WHERE product_id IS NOT NULL;
-- Der Artikel steht ab dem Erfassen fest: Position des Kundenauftrags, gegen die das Projekt abrechnet, sonst Leistungsart.
-- Spätere Änderungen an der Leistungsart lassen vorhandene Zeiten und damit frühere Auswertungen unverändert.
CREATE FUNCTION stamp_time_product() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.activity_type_id, NEW.project_id, NEW.order_id, NEW.task_id) IS NOT DISTINCT FROM (OLD.activity_type_id, OLD.project_id, OLD.order_id, OLD.task_id) THEN RETURN NEW; END IF;
  NEW.product_id := coalesce(
    (SELECT i.product_id FROM project j JOIN sales_item i ON i.tenant_id = j.tenant_id AND i.id = j.time_item_id WHERE j.tenant_id = NEW.tenant_id AND j.id = coalesce(NEW.project_id,
      (SELECT p.project_id FROM ctl_order_project p WHERE p.tenant_id = NEW.tenant_id AND p.order_id = NEW.order_id), (SELECT l.project_id FROM project_link l WHERE l.tenant_id = NEW.tenant_id AND l.task_id = NEW.task_id))),
    (SELECT a.product_id FROM activity_type a WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.activity_type_id));
  RETURN NEW;
END $$;
CREATE TRIGGER time_entry_product BEFORE INSERT OR UPDATE OF activity_type_id, project_id, order_id, task_id ON time_entry FOR EACH ROW EXECUTE FUNCTION stamp_time_product();

-- Faktensicht: Zeiten nennen ihren Artikel. Die übrigen Zweige bleiben unverändert.
DO $$
DECLARE
  body text := rtrim(trim(pg_get_viewdef('ctl_fact'::regclass)), ';');
  found int := regexp_count(body, 'COALESCE\(e\.cost_center_id, j\.cost_center_id\) AS cost_center_id,\s+NULL::uuid AS product_id');
BEGIN
  IF found <> 1 THEN RAISE EXCEPTION 'view ctl_fact has changed'; END IF;
  EXECUTE 'CREATE OR REPLACE VIEW ctl_fact WITH (security_invoker = true) AS ' || regexp_replace(body, '(COALESCE\(e\.cost_center_id, j\.cost_center_id\) AS cost_center_id,\s+)NULL::uuid AS product_id', '\1e.product_id');
END $$;
