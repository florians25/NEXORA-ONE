-- Rahmenvereinbarung mit einem Lieferanten: Gesamtmengen und Preise einmal vereinbaren und in Teilen abrufen.
-- Ein Abruf ist eine gewöhnliche Bestellung, deren Positionen auf die Rahmenvereinbarung zeigen.

CREATE TABLE purchase_agreement (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  -- draft: Positionen änderbar · active: abgeschlossen, Mengen und Preise stehen fest · closed: beendet, keine Abrufe mehr
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'closed')),
  supplier_id uuid NOT NULL,
  valid_from date NOT NULL,
  -- ohne Angabe unbefristet
  valid_to date,
  -- Vertrags- oder Angebotsnummer des Lieferanten
  supplier_reference text NOT NULL DEFAULT '' CHECK (length(supplier_reference) <= 100),
  -- steht auf der Rahmenvereinbarung
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
  internal_note text NOT NULL DEFAULT '' CHECK (length(internal_note) <= 2000),
  close_reason text NOT NULL DEFAULT '' CHECK (length(close_reason) <= 2000),
  activated_at timestamptz,
  activated_by_name text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK (valid_to >= valid_from),
  CHECK (status <> 'closed' OR close_reason <> ''),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES business_partner (tenant_id, id)
);
CREATE INDEX purchase_agreement_supplier_idx ON purchase_agreement (tenant_id, supplier_id, status);

CREATE TABLE purchase_agreement_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  agreement_id uuid NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  product_id uuid,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  manufacturer_number text NOT NULL DEFAULT '' CHECK (length(manufacturer_number) <= 100),
  -- vereinbarte Gesamtmenge
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit text NOT NULL DEFAULT 'Stück' CHECK (length(trim(unit)) BETWEEN 1 AND 20),
  unit_price numeric(14,4) NOT NULL CHECK (unit_price >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, agreement_id) REFERENCES purchase_agreement (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id)
);
CREATE INDEX purchase_agreement_item_idx ON purchase_agreement_item (tenant_id, agreement_id, position);
CREATE INDEX purchase_agreement_item_product_idx ON purchase_agreement_item (tenant_id, product_id);

ALTER TABLE purchase_order_item ADD COLUMN agreement_item_id uuid, ADD FOREIGN KEY (tenant_id, agreement_item_id) REFERENCES purchase_agreement_item (tenant_id, id);
CREATE INDEX purchase_order_item_agreement_idx ON purchase_order_item (tenant_id, agreement_item_id) WHERE agreement_item_id IS NOT NULL;

ALTER TABLE supply_pdf DROP CONSTRAINT supply_pdf_document_type_check, ADD CONSTRAINT supply_pdf_document_type_check CHECK (document_type IN ('purchase_order', 'delivery', 'supplier_inquiry', 'purchase_agreement'));

-- ── Abgeschlossen stehen Lieferant, Beginn, Mengen und Preise fest; verlängern und beenden bleibt möglich ──
CREATE FUNCTION guard_agreement() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.status = 'closed' OR (OLD.status = 'active' AND (NEW.status = 'draft' OR (NEW.number, NEW.supplier_id, NEW.valid_from, NEW.note, NEW.activated_at) IS DISTINCT FROM (OLD.number, OLD.supplier_id, OLD.valid_from, OLD.note, OLD.activated_at)))
    THEN RAISE EXCEPTION 'agreement is final' USING ERRCODE = 'NX114'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER purchase_agreement_guard BEFORE UPDATE ON purchase_agreement FOR EACH ROW EXECUTE FUNCTION guard_agreement();
CREATE FUNCTION guard_agreement_item() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF (TG_OP <> 'INSERT' AND (SELECT status FROM purchase_agreement WHERE id = OLD.agreement_id) <> 'draft')
    OR (TG_OP <> 'DELETE' AND (SELECT status FROM purchase_agreement WHERE id = NEW.agreement_id) <> 'draft') THEN RAISE EXCEPTION 'agreement is final' USING ERRCODE = 'NX114'; END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER purchase_agreement_item_guard BEFORE INSERT OR UPDATE OR DELETE ON purchase_agreement_item FOR EACH ROW EXECUTE FUNCTION guard_agreement_item();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['purchase_agreement', 'purchase_agreement_item'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
CREATE TRIGGER purchase_agreement_stamp BEFORE INSERT ON purchase_agreement FOR EACH ROW EXECUTE FUNCTION stamp_creator();
GRANT SELECT, INSERT, UPDATE ON purchase_agreement TO nexora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON purchase_agreement_item TO nexora_app;

-- ── Fortschritt: Auch Bestellentwürfe verbrauchen die Rahmenmenge, stornierte Bestellungen und geschlossene Restmengen geben sie frei ──
CREATE VIEW purchase_agreement_progress WITH (security_invoker = true) AS
  SELECT i.tenant_id, i.id, i.agreement_id, i.quantity, i.unit_price, coalesce(x.called, 0) AS called, coalesce(x.delivered, 0) AS delivered, greatest(i.quantity - coalesce(x.called, 0), 0) AS open
  FROM purchase_agreement_item i LEFT JOIN LATERAL (
    SELECT sum(k.quantity - k.closed_quantity) AS called, sum(g.received - g.returned) AS delivered
    FROM purchase_order_item k JOIN purchase_order o ON o.id = k.order_id JOIN purchase_order_item_progress g ON g.id = k.id
    WHERE k.tenant_id = i.tenant_id AND k.agreement_item_id = i.id AND o.status <> 'cancelled') x ON true;
CREATE VIEW purchase_agreement_list WITH (security_invoker = true) AS
  SELECT a.id, a.tenant_id, a.version, a.number, a.status, a.supplier_id, b.name AS supplier_name, a.supplier_reference, a.valid_from, a.valid_to, a.created_by_name, a.created_at, a.updated_at,
         x.contents, x.items, x.total, x.open_total, CASE WHEN x.quantity > 0 THEN least(round(100 * x.called / x.quantity), 100)::int ELSE 0 END AS called_percent,
         CASE WHEN a.status <> 'active' THEN a.status WHEN a.valid_from > d.today THEN 'upcoming' WHEN a.valid_to < d.today THEN 'expired' WHEN x.open = 0 THEN 'used_up' WHEN a.valid_to < d.today + 30 THEN 'expiring' ELSE 'active' END AS state
  FROM purchase_agreement a JOIN business_partner b ON b.id = a.supplier_id CROSS JOIN (SELECT (now() AT TIME ZONE 'Europe/Berlin')::date AS today) d
  CROSS JOIN LATERAL (
    SELECT count(*)::int AS items, coalesce(string_agg(i.name, ', ' ORDER BY i.position), '') AS contents, coalesce(sum(round(g.quantity * g.unit_price, 2)), 0)::numeric(14,2) AS total, coalesce(sum(round(g.open * g.unit_price, 2)), 0)::numeric(14,2) AS open_total,
           -- Anteil je Position gleich gewichtet: Mengen verschiedener Einheiten lassen sich nicht addieren
           count(*)::numeric AS quantity, coalesce(sum(1 - g.open / g.quantity), 0) AS called, coalesce(sum(g.open), 0) AS open
    FROM purchase_agreement_item i JOIN purchase_agreement_progress g ON g.id = i.id WHERE i.tenant_id = a.tenant_id AND i.agreement_id = a.id) x;
GRANT SELECT ON purchase_agreement_progress, purchase_agreement_list TO nexora_app;

CREATE FUNCTION provision_agreement(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES (p_tenant, 'purchase_agreement', 'RV-', 100001, 999999);
$$;
REVOKE EXECUTE ON FUNCTION provision_agreement(uuid) FROM PUBLIC;
SELECT provision_agreement(id) FROM tenant;
