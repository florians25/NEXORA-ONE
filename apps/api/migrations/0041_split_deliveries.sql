-- Anlieferungen (vom Lieferanten angekündigt), Teillieferungen und Liefersplit zum Kundenauftrag.
-- Geplantes bucht keinen Bestand: gebucht wird erst mit Wareneingang und Lieferschein.

-- ── Auslieferung: geplanter Tag und Herkunft einer geteilten Lieferung ──
ALTER TABLE delivery
  ADD COLUMN planned_on date,
  ADD COLUMN split_from_id uuid,
  ADD FOREIGN KEY (tenant_id, partner_id, split_from_id) REFERENCES delivery (tenant_id, partner_id, id);
CREATE INDEX delivery_split_idx ON delivery (tenant_id, partner_id, split_from_id) WHERE split_from_id IS NOT NULL;

-- Restmenge, die der Kunde nicht mehr bekommt. Nur ergänzend: eine negative Zeile öffnet die Menge wieder.
CREATE TABLE delivery_closure (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  sales_item_id uuid NOT NULL,
  quantity numeric(14,3) NOT NULL CHECK (quantity <> 0),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 2000),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, sales_item_id) REFERENCES sales_item (tenant_id, partner_id, id)
);
CREATE INDEX delivery_closure_item_idx ON delivery_closure (tenant_id, partner_id, sales_item_id);

-- Liefervorgabe je Kundenauftrag; ohne Zeile sind Teillieferungen erlaubt
CREATE TABLE delivery_rule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  sales_document_id uuid NOT NULL,
  complete_only boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, sales_document_id),
  FOREIGN KEY (tenant_id, partner_id, sales_document_id) REFERENCES sales_document (tenant_id, partner_id, id)
);
CREATE INDEX delivery_rule_partner_idx ON delivery_rule (tenant_id, partner_id, sales_document_id);

-- ── Anlieferung zur Bestellung ──
CREATE TABLE inbound_delivery (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  order_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'announced' CHECK (status IN ('announced', 'received', 'cancelled')),
  expected_on date,
  supplier_note text NOT NULL DEFAULT '' CHECK (length(supplier_note) <= 100),
  carrier text NOT NULL DEFAULT '' CHECK (length(carrier) <= 100),
  tracking_number text NOT NULL DEFAULT '' CHECK (length(tracking_number) <= 100),
  packages integer CHECK (packages BETWEEN 1 AND 9999),
  note text NOT NULL DEFAULT '',
  split_from_id uuid,
  -- Wareneingang, der sie erledigt hat
  receipt_id uuid,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, order_id, id),
  UNIQUE (tenant_id, number),
  CHECK ((status = 'received') = (receipt_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, order_id) REFERENCES purchase_order (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id, split_from_id) REFERENCES inbound_delivery (tenant_id, order_id, id),
  FOREIGN KEY (tenant_id, order_id, receipt_id) REFERENCES goods_receipt (tenant_id, order_id, id)
);
CREATE INDEX inbound_delivery_status_idx ON inbound_delivery (tenant_id, status, expected_on);
CREATE INDEX inbound_delivery_split_idx ON inbound_delivery (tenant_id, order_id, split_from_id) WHERE split_from_id IS NOT NULL;
CREATE UNIQUE INDEX inbound_delivery_receipt_idx ON inbound_delivery (tenant_id, order_id, receipt_id) WHERE receipt_id IS NOT NULL;

CREATE TABLE inbound_delivery_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  order_id uuid NOT NULL,
  inbound_id uuid NOT NULL,
  order_item_id uuid NOT NULL,
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, inbound_id, order_item_id),
  FOREIGN KEY (tenant_id, order_id, inbound_id) REFERENCES inbound_delivery (tenant_id, order_id, id),
  FOREIGN KEY (tenant_id, order_id, order_item_id) REFERENCES purchase_order_item (tenant_id, order_id, id)
);
CREATE INDEX inbound_delivery_item_order_idx ON inbound_delivery_item (tenant_id, order_id, order_item_id);

-- Erledigtes und Verworfenes bleibt. Nur das Storno des Wareneingangs öffnet eine Anlieferung wieder.
CREATE FUNCTION guard_inbound() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF OLD.status = 'received' AND NEW.status = 'announced' AND EXISTS (SELECT 1 FROM goods_receipt r WHERE r.tenant_id = OLD.tenant_id AND r.reverses_id = OLD.receipt_id) THEN RETURN NEW; END IF;
  IF OLD.status <> 'announced' THEN RAISE EXCEPTION 'inbound delivery is final' USING ERRCODE = 'NX114'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER inbound_delivery_guard BEFORE UPDATE ON inbound_delivery FOR EACH ROW EXECUTE FUNCTION guard_inbound();
CREATE FUNCTION guard_inbound_item() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE state text := (SELECT status FROM inbound_delivery WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.inbound_id ELSE NEW.inbound_id END);
BEGIN
  -- Verworfenes darf mit seiner Bestellposition verschwinden, wenn eine neue Fassung der Bestellung sie streicht
  IF state = 'received' OR (state = 'cancelled' AND TG_OP <> 'DELETE') THEN RAISE EXCEPTION 'inbound delivery is final' USING ERRCODE = 'NX114'; END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER inbound_delivery_item_guard BEFORE INSERT OR UPDATE OR DELETE ON inbound_delivery_item FOR EACH ROW EXECUTE FUNCTION guard_inbound_item();

-- ── Ansichten ──
-- closed: Rest wird nicht mehr geliefert; planned: steht schon in einem Lieferentwurf
CREATE OR REPLACE VIEW sales_item_supply WITH (security_invoker = true) AS
  SELECT i.id, i.tenant_id, i.partner_id, i.document_id, i.product_id, i.quantity AS ordered, x.delivered, x.returned, greatest(i.quantity - x.delivered + x.replaced - z.closed, 0) AS open,
         (SELECT coalesce(sum(r.open_quantity), 0) FROM stock_reservation r WHERE r.tenant_id = i.tenant_id AND r.partner_id = i.partner_id AND r.sales_item_id = i.id) AS reserved,
         (SELECT coalesce(sum(g.open), 0) FROM purchase_order_item o JOIN purchase_order h ON h.id = o.order_id JOIN purchase_order_item_progress g ON g.id = o.id
          WHERE o.tenant_id = i.tenant_id AND o.sales_item_id = i.id AND h.status NOT IN ('completed', 'cancelled')) AS on_order,
         (SELECT coalesce(sum(q.quantity), 0) FROM purchase_request q WHERE q.tenant_id = i.tenant_id AND q.sales_item_id = i.id AND q.status = 'open') AS requested,
         z.closed, x.planned
  FROM sales_item i JOIN sales_document d ON d.id = i.document_id AND d.kind = 'order' JOIN product p ON p.id = i.product_id AND p.stocked CROSS JOIN LATERAL (
    SELECT coalesce(sum(t.quantity) FILTER (WHERE l.status = 'posted' AND l.kind = 'delivery'), 0) AS delivered, coalesce(sum(t.quantity) FILTER (WHERE l.status = 'posted' AND l.kind = 'return'), 0) AS returned,
           coalesce(sum(t.quantity) FILTER (WHERE l.status = 'posted' AND l.kind = 'return' AND l.replacement), 0) AS replaced, coalesce(sum(t.quantity) FILTER (WHERE l.status IN ('draft', 'picked')), 0) AS planned
    FROM delivery_item t JOIN delivery l ON l.id = t.delivery_id WHERE t.tenant_id = i.tenant_id AND t.partner_id = i.partner_id AND t.sales_item_id = i.id) x
  CROSS JOIN LATERAL (SELECT coalesce(sum(c.quantity), 0) AS closed FROM delivery_closure c WHERE c.tenant_id = i.tenant_id AND c.partner_id = i.partner_id AND c.sales_item_id = i.id) z
  WHERE i.kind = 'item' AND (NOT i.optional OR i.selected);

-- partial: ein Teil ist beim Kunden, der Rest steht noch aus
CREATE OR REPLACE VIEW fulfilment_list WITH (security_invoker = true) AS
  SELECT d.id, d.tenant_id, d.number, d.title, d.partner_id, b.name AS partner_name, d.status, d.document_date, d.delivery_date,
         count(*)::int AS items, count(*) FILTER (WHERE s.open > 0)::int AS open_items, bool_and(s.open <= s.reserved) AND bool_or(s.open > 0) AS ready,
         bool_or(s.open > s.reserved + s.on_order + s.requested) AS uncovered, floor(100 * sum(s.ordered - s.open) / sum(s.ordered))::int AS delivered_percent,
         bool_or(s.open > 0) AND sum(s.delivered - s.returned) > 0 AS partial, coalesce(bool_or(r.complete_only), false) AS complete_only
  FROM sales_document d JOIN business_partner b ON b.id = d.partner_id JOIN sales_item_supply s ON s.tenant_id = d.tenant_id AND s.partner_id = d.partner_id AND s.document_id = d.id
  LEFT JOIN delivery_rule r ON r.tenant_id = d.tenant_id AND r.partner_id = d.partner_id AND r.sales_document_id = d.id
  WHERE d.kind = 'order' GROUP BY d.id, b.name;

CREATE OR REPLACE VIEW delivery_list WITH (security_invoker = true) AS
  SELECT d.id, d.tenant_id, d.number, d.kind, d.status, d.partner_id, b.name AS partner_name, d.sales_document_id, s.number AS order_number, d.shipping, d.carrier, d.tracking_number, d.delivered_on, d.created_at,
         d.created_by_name, h.id IS NOT NULL AS handed_over, (SELECT count(*)::int FROM delivery_item i WHERE i.tenant_id = d.tenant_id AND i.partner_id = d.partner_id AND i.delivery_id = d.id) AS items,
         d.planned_on, d.split_from_id, d.status IN ('draft', 'picked') AND d.planned_on < (now() AT TIME ZONE 'Europe/Berlin')::date AS overdue
  FROM delivery d JOIN business_partner b ON b.id = d.partner_id LEFT JOIN sales_document s ON s.id = d.sales_document_id LEFT JOIN delivery_handover h ON h.tenant_id = d.tenant_id AND h.delivery_id = d.id;

CREATE VIEW inbound_delivery_list WITH (security_invoker = true) AS
  SELECT d.id, d.tenant_id, d.version, d.number, d.status, d.order_id, o.number AS order_number, o.supplier_id, b.name AS supplier_name, o.ship_partner_id IS NOT NULL AS direct, d.expected_on, d.supplier_note, d.carrier, d.tracking_number, d.packages,
         d.split_from_id, d.receipt_id, r.number AS receipt_number, d.created_by_name, d.created_at, d.status = 'announced' AND d.expected_on < (now() AT TIME ZONE 'Europe/Berlin')::date AS overdue,
         (SELECT count(*)::int FROM inbound_delivery_item i WHERE i.tenant_id = d.tenant_id AND i.order_id = d.order_id AND i.inbound_id = d.id) AS items
  FROM inbound_delivery d JOIN purchase_order o ON o.id = d.order_id JOIN business_partner b ON b.id = o.supplier_id LEFT JOIN goods_receipt r ON r.id = d.receipt_id;

-- ── Versionen, Audit, Zeilenrechte ──
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['delivery_rule', 'inbound_delivery', 'inbound_delivery_item'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['delivery_closure', 'inbound_delivery'] LOOP
    EXECUTE format('CREATE TRIGGER %I_stamp BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION stamp_creator()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['delivery_closure', 'delivery_rule', 'inbound_delivery', 'inbound_delivery_item'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
CREATE TRIGGER delivery_closure_immutable BEFORE UPDATE OR DELETE ON delivery_closure FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER delivery_closure_no_truncate BEFORE TRUNCATE ON delivery_closure FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

GRANT SELECT, INSERT ON delivery_closure TO nexora_app;
GRANT SELECT, INSERT, UPDATE ON delivery_rule, inbound_delivery TO nexora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON inbound_delivery_item TO nexora_app;
GRANT SELECT ON inbound_delivery_list TO nexora_app;

CREATE FUNCTION provision_inbound(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES (p_tenant, 'inbound_delivery', 'AL-', 100001, 999999);
$$;
REVOKE EXECUTE ON FUNCTION provision_inbound(uuid) FROM PUBLIC;
SELECT provision_inbound(id) FROM tenant;

-- ── Wofür bestellt wurde: Kundenauftrag, Reparatur oder Serviceauftrag; ohne Zeile fürs Lager ──
CREATE VIEW purchase_item_reference WITH (security_invoker = true) AS
  SELECT i.tenant_id, i.order_id, i.id AS order_item_id, NULL::uuid AS request_id, 'order'::text AS kind, d.id AS document_id, d.number, b.name AS partner_name, i.quantity, NULL::date AS needed_on, i.created_at
  FROM purchase_order_item i JOIN sales_item s ON s.id = i.sales_item_id JOIN sales_document d ON d.id = s.document_id JOIN business_partner b ON b.id = d.partner_id
  UNION ALL
  SELECT i.tenant_id, i.order_id, i.id, q.id, CASE WHEN r.id IS NULL THEN 'service_order' ELSE 'repair' END, coalesce(r.id, o.id), coalesce(r.number, o.number), b.name, q.quantity, q.needed_on, q.created_at
  FROM purchase_order_item i JOIN purchase_request q ON q.order_item_id = i.id AND q.status = 'ordered' LEFT JOIN repair_order r ON r.id = q.repair_order_id LEFT JOIN service_order o ON o.id = q.service_order_id
  JOIN business_partner b ON b.id = coalesce(r.partner_id, o.partner_id)
  WHERE i.sales_item_id IS NULL;
CREATE OR REPLACE VIEW purchase_order_list WITH (security_invoker = true) AS
  SELECT o.id, o.tenant_id, o.number, o.revision, o.supplier_id, b.name AS supplier_name, o.status, o.order_date, o.expected_on, o.confirmed_on, o.announced_on, o.net_total, o.currency,
         o.created_by_name, o.ship_partner_id IS NOT NULL AS direct, o.created_at, o.updated_at,
         x.items, x.open_items, CASE WHEN x.wanted > 0 THEN least(100, floor(100 * x.received / x.wanted))::int ELSE 0 END AS received_percent,
         o.status = 'ordered' AND x.due < (now() AT TIME ZONE 'Europe/Berlin')::date AS overdue,
         coalesce((SELECT string_agg(DISTINCT f.number, ', ' ORDER BY f.number) FROM purchase_item_reference f WHERE f.order_id = o.id), '') AS reference
  FROM purchase_order o JOIN business_partner b ON b.id = o.supplier_id CROSS JOIN LATERAL (
    SELECT count(*)::int AS items, count(*) FILTER (WHERE g.open > 0)::int AS open_items, coalesce(sum(greatest(i.quantity - i.closed_quantity, 0)), 0) AS wanted,
           coalesce(sum(least(g.received, i.quantity)), 0) AS received, min(coalesce(i.confirmed_on, i.expected_on, o.expected_on)) FILTER (WHERE g.open > 0) AS due
    FROM purchase_order_item i JOIN purchase_order_item_progress g ON g.id = i.id WHERE i.tenant_id = o.tenant_id AND i.order_id = o.id) x;
GRANT SELECT ON purchase_item_reference TO nexora_app;
