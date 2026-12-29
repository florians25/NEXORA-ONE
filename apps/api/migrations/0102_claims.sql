-- Reklamationen und Retouren zu verkaufter oder eingekaufter Ware, unabhängig von einer Reparatur.
-- Gebucht wird ausschließlich über die vorhandenen Vorgänge: Rücknahme, Lieferung, Rücksendung an den Lieferanten und Wareneingang.
-- Angekommene Ware bleibt bis zur Entscheidung Eigentum des Kunden (Fremdeigentum im Lager); erst Ersatz oder Gutschrift nehmen sie zurück.
CREATE TABLE claim (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  side text NOT NULL CHECK (side IN ('customer', 'supplier')),
  partner_id uuid NOT NULL,
  contact_id uuid,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'received', 'sent', 'decided', 'done', 'cancelled')),
  reason text NOT NULL CHECK (reason IN ('defective', 'wrong_item', 'damaged_in_transit', 'not_as_described', 'not_wanted', 'surplus')),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  wish text NOT NULL DEFAULT 'replacement' CHECK (wish IN ('replacement', 'credit', 'repair', 'none')),
  outcome text CHECK (outcome IN ('replacement', 'credit', 'repair', 'rejected')),
  outcome_note text NOT NULL DEFAULT '' CHECK (length(outcome_note) <= 2000),
  responsible_id uuid,
  due_on date,
  delivery_id uuid,
  sales_document_id uuid,
  order_id uuid,
  task_id uuid,
  -- Reklamation des Kunden, aus der die beim Lieferanten entstand
  source_id uuid,
  -- Vorgangsnummer der Gegenseite, z. B. die RMA-Nummer des Lieferanten
  partner_reference text NOT NULL DEFAULT '' CHECK (length(partner_reference) <= 100),
  carrier text NOT NULL DEFAULT '' CHECK (length(carrier) <= 100),
  tracking_number text NOT NULL DEFAULT '' CHECK (length(tracking_number) <= 100),
  credit_number text NOT NULL DEFAULT '' CHECK (length(credit_number) <= 100),
  received_at timestamptz,
  sent_at timestamptz,
  decided_at timestamptz,
  closed_at timestamptz,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK (CASE side WHEN 'customer' THEN status <> 'sent' AND order_id IS NULL AND source_id IS NULL ELSE status NOT IN ('received', 'decided') AND delivery_id IS NULL AND sales_document_id IS NULL AND order_id IS NOT NULL END),
  CHECK (status NOT IN ('open', 'received') OR outcome IS NULL),
  CHECK ((status IN ('done', 'cancelled')) = (closed_at IS NOT NULL)),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, contact_id) REFERENCES contact (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, responsible_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, partner_id, delivery_id) REFERENCES delivery (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, sales_document_id) REFERENCES sales_document (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES purchase_order (tenant_id, id),
  FOREIGN KEY (tenant_id, task_id) REFERENCES task (tenant_id, id),
  FOREIGN KEY (tenant_id, source_id) REFERENCES claim (tenant_id, id)
);
CREATE INDEX claim_status_idx ON claim (tenant_id, side, status, due_on);
CREATE INDEX claim_partner_idx ON claim (tenant_id, partner_id, created_at DESC);
CREATE INDEX claim_delivery_idx ON claim (tenant_id, partner_id, delivery_id) WHERE delivery_id IS NOT NULL;
CREATE INDEX claim_sales_idx ON claim (tenant_id, partner_id, sales_document_id) WHERE sales_document_id IS NOT NULL;
CREATE INDEX claim_contact_idx ON claim (tenant_id, partner_id, contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX claim_order_idx ON claim (tenant_id, order_id) WHERE order_id IS NOT NULL;
CREATE INDEX claim_task_idx ON claim (tenant_id, task_id) WHERE task_id IS NOT NULL;
CREATE INDEX claim_responsible_idx ON claim (tenant_id, responsible_id) WHERE responsible_id IS NOT NULL;
-- Je Reklamation eines Kunden läuft beim Lieferanten höchstens eine
CREATE UNIQUE INDEX claim_source_idx ON claim (tenant_id, source_id) WHERE source_id IS NOT NULL AND status <> 'cancelled';
CREATE INDEX claim_search_idx ON claim USING gin (lower(number || ' ' || partner_reference || ' ' || description) gin_trgm_ops);

CREATE TABLE claim_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  claim_id uuid NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  product_id uuid NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit text NOT NULL,
  delivery_item_id uuid,
  order_item_id uuid,
  batch_id uuid,
  -- Wo die Ware liegt und in welchem Zustand; steht nach dem Eintreffen fest
  location_id uuid,
  state text CHECK (state IN ('available', 'blocked', 'defective')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, claim_id, position),
  CHECK ((delivery_item_id IS NULL) <> (order_item_id IS NULL)),
  CHECK ((location_id IS NULL) = (state IS NULL)),
  FOREIGN KEY (tenant_id, claim_id) REFERENCES claim (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
  FOREIGN KEY (tenant_id, delivery_item_id) REFERENCES delivery_item (tenant_id, id),
  FOREIGN KEY (tenant_id, order_item_id) REFERENCES purchase_order_item (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id, batch_id) REFERENCES stock_batch (tenant_id, product_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES stock_location (tenant_id, id)
);
CREATE INDEX claim_item_delivery_idx ON claim_item (tenant_id, delivery_item_id) WHERE delivery_item_id IS NOT NULL;
CREATE INDEX claim_item_order_idx ON claim_item (tenant_id, order_item_id) WHERE order_item_id IS NOT NULL;
CREATE INDEX claim_item_product_idx ON claim_item (tenant_id, product_id);

CREATE TABLE claim_item_serial (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  item_id uuid NOT NULL,
  serial_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, item_id, serial_id),
  FOREIGN KEY (tenant_id, item_id) REFERENCES claim_item (tenant_id, id),
  FOREIGN KEY (tenant_id, serial_id) REFERENCES stock_serial (tenant_id, id)
);
CREATE INDEX claim_item_serial_idx ON claim_item_serial (tenant_id, serial_id);

-- Verlauf in Worten; Feldänderungen stehen zusätzlich im Änderungsprotokoll
CREATE TABLE claim_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  claim_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('created', 'received', 'decided', 'delivered', 'given_back', 'sent', 'credited', 'refused', 'returned', 'passed_on', 'done', 'cancelled')),
  text text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, claim_id) REFERENCES claim (tenant_id, id)
);
CREATE INDEX claim_event_claim_idx ON claim_event (tenant_id, claim_id, created_at);

-- Erledigtes bleibt; ergänzen lassen sich nur Nummer der Gegenseite und Versandangaben
CREATE FUNCTION guard_claim() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE free text[] := '{partner_reference,carrier,tracking_number,version,updated_at}';
BEGIN
  IF OLD.status IN ('done', 'cancelled') AND to_jsonb(NEW) - free <> to_jsonb(OLD) - free THEN RAISE EXCEPTION 'claim is final' USING ERRCODE = 'NX114'; END IF;
  IF NEW.number <> OLD.number OR NEW.side <> OLD.side THEN RAISE EXCEPTION 'claim identity is immutable' USING ERRCODE = 'NX114'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER claim_guard BEFORE UPDATE ON claim FOR EACH ROW EXECUTE FUNCTION guard_claim();
-- Positionen stehen fest, sobald die Ware unterwegs, entschieden oder erledigt ist
CREATE FUNCTION guard_claim_part() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r jsonb := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  v_claim uuid := coalesce((r ->> 'claim_id')::uuid, (SELECT claim_id FROM claim_item WHERE id = (r ->> 'item_id')::uuid));
BEGIN
  IF (SELECT status FROM claim WHERE id = v_claim) <> 'open' THEN RAISE EXCEPTION 'claim is final' USING ERRCODE = 'NX114'; END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER claim_item_guard BEFORE INSERT OR UPDATE OR DELETE ON claim_item FOR EACH ROW EXECUTE FUNCTION guard_claim_part();
CREATE TRIGGER claim_item_serial_guard BEFORE INSERT OR UPDATE OR DELETE ON claim_item_serial FOR EACH ROW EXECUTE FUNCTION guard_claim_part();
CREATE TRIGGER claim_event_immutable BEFORE UPDATE OR DELETE ON claim_event FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER claim_event_no_truncate BEFORE TRUNCATE ON claim_event FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- ── Selbsttätiger Abschluss ──
-- Ersatz beim Kunden: geliefert ist, was seit der Entscheidung zur Auftragsposition hinausging. Frühere Reklamationen derselben Position zählen zuerst.
CREATE FUNCTION settle_customer_claims(p_tenant uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT k.id FROM claim k WHERE k.tenant_id = p_tenant AND k.side = 'customer' AND k.status = 'decided' AND k.outcome = 'replacement' AND NOT EXISTS (
      SELECT 1 FROM claim_item i JOIN delivery_item g ON g.tenant_id = i.tenant_id AND g.id = i.delivery_item_id
      WHERE i.tenant_id = k.tenant_id AND i.claim_id = k.id AND coalesce((SELECT s.open FROM sales_item_supply s WHERE s.tenant_id = i.tenant_id AND s.id = g.sales_item_id), 0) > 0
        AND (SELECT coalesce(sum(x.quantity), 0) FROM delivery_item x JOIN delivery d ON d.id = x.delivery_id WHERE x.tenant_id = i.tenant_id AND x.sales_item_id = g.sales_item_id AND d.kind = 'delivery' AND d.status = 'posted' AND d.posted_at >= k.decided_at)
          < (SELECT sum(y.quantity) FROM claim_item y JOIN claim o ON o.id = y.claim_id JOIN delivery_item z ON z.id = y.delivery_item_id
             WHERE y.tenant_id = i.tenant_id AND z.sales_item_id = g.sales_item_id AND (o.id = k.id OR o.status = 'decided' AND o.outcome = 'replacement' AND o.decided_at < k.decided_at)))
  LOOP
    UPDATE claim SET status = 'done', closed_at = now() WHERE id = r.id;
    INSERT INTO claim_event (tenant_id, claim_id, kind) VALUES (p_tenant, r.id, 'done');
  END LOOP;
END $$;
-- Ersatz vom Lieferanten: eingetroffen ist, was seit der Rücksendung zur Bestellposition hereinkam
CREATE FUNCTION settle_supplier_claims(p_tenant uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT k.id FROM claim k WHERE k.tenant_id = p_tenant AND k.side = 'supplier' AND k.status = 'sent' AND k.wish IN ('replacement', 'repair') AND NOT EXISTS (
      SELECT 1 FROM claim_item i WHERE i.tenant_id = k.tenant_id AND i.claim_id = k.id AND coalesce((SELECT g.open FROM purchase_order_item_progress g WHERE g.tenant_id = i.tenant_id AND g.id = i.order_item_id), 0) > 0
        AND (SELECT coalesce(sum(x.quantity), 0) FROM goods_receipt_item x JOIN goods_receipt h ON h.id = x.receipt_id WHERE x.tenant_id = i.tenant_id AND x.order_item_id = i.order_item_id AND h.kind = 'receipt' AND h.created_at >= k.sent_at
               AND NOT EXISTS (SELECT 1 FROM goods_receipt u WHERE u.tenant_id = h.tenant_id AND u.reverses_id = h.id))
          < (SELECT sum(y.quantity) FROM claim_item y JOIN claim o ON o.id = y.claim_id WHERE y.tenant_id = i.tenant_id AND y.order_item_id = i.order_item_id AND (o.id = k.id OR o.status = 'sent' AND o.wish IN ('replacement', 'repair') AND o.sent_at < k.sent_at)))
  LOOP
    UPDATE claim SET status = 'done', outcome = wish, closed_at = now() WHERE id = r.id;
    INSERT INTO claim_event (tenant_id, claim_id, kind) VALUES (p_tenant, r.id, 'done');
  END LOOP;
END $$;
REVOKE EXECUTE ON FUNCTION settle_customer_claims(uuid), settle_supplier_claims(uuid) FROM PUBLIC;
CREATE FUNCTION claims_follow() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME IN ('delivery', 'delivery_closure') THEN PERFORM settle_customer_claims(NEW.tenant_id);
  ELSIF TG_TABLE_NAME = 'goods_receipt_item' THEN PERFORM settle_supplier_claims(NEW.tenant_id);
  ELSE
    -- Reparatur aus einer Reklamation ist beendet
    WITH done AS (UPDATE claim k SET status = 'done', closed_at = now() WHERE k.tenant_id = NEW.tenant_id AND k.status = 'decided' AND k.outcome = 'repair'
        AND EXISTS (SELECT 1 FROM document_flow f WHERE f.tenant_id = k.tenant_id AND f.from_type = 'claim' AND f.from_id = k.id AND f.to_type = 'repair' AND f.to_id = NEW.id)
        AND NOT EXISTS (SELECT 1 FROM document_flow f JOIN repair_order o ON o.tenant_id = f.tenant_id AND o.id = f.to_id WHERE f.tenant_id = k.tenant_id AND f.from_type = 'claim' AND f.from_id = k.id AND f.to_type = 'repair' AND o.status NOT IN ('handed_over', 'closed', 'cancelled'))
      RETURNING k.id)
    INSERT INTO claim_event (tenant_id, claim_id, kind) SELECT NEW.tenant_id, id, 'done' FROM done;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER delivery_claims AFTER UPDATE OF status ON delivery FOR EACH ROW WHEN (NEW.kind = 'delivery' AND NEW.status = 'posted' AND OLD.status <> 'posted') EXECUTE FUNCTION claims_follow();
CREATE TRIGGER delivery_closure_claims AFTER INSERT ON delivery_closure FOR EACH ROW EXECUTE FUNCTION claims_follow();
CREATE TRIGGER goods_receipt_item_claims AFTER INSERT ON goods_receipt_item FOR EACH ROW EXECUTE FUNCTION claims_follow();
CREATE TRIGGER repair_order_claims AFTER UPDATE OF status ON repair_order FOR EACH ROW WHEN (NEW.status IN ('handed_over', 'closed', 'cancelled') AND OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION claims_follow();

-- ── Liste ──
CREATE VIEW claim_list WITH (security_invoker = true) AS
  SELECT k.id, k.tenant_id, k.version, k.number, k.side, k.status, k.reason, k.wish, k.outcome, k.partner_id, b.name AS partner_name, k.responsible_id, u.display_name AS responsible_name, k.due_on, k.partner_reference, k.tracking_number,
         coalesce(d.number, s.number, o.number, '') AS document_number, x.items, x.goods, x.serials, k.status NOT IN ('done', 'cancelled') AS open,
         k.status NOT IN ('done', 'cancelled') AND k.due_on < (now() AT TIME ZONE 'Europe/Berlin')::date AS overdue, k.created_by_name, k.created_at, k.closed_at
  FROM claim k JOIN business_partner b ON b.id = k.partner_id LEFT JOIN app_user u ON u.id = k.responsible_id LEFT JOIN delivery d ON d.id = k.delivery_id LEFT JOIN sales_document s ON s.id = k.sales_document_id LEFT JOIN purchase_order o ON o.id = k.order_id
  CROSS JOIN LATERAL (SELECT count(*)::int AS items, coalesce(string_agg(trim_scale(i.quantity)::text || ' × ' || i.name, ', ' ORDER BY i.position), '') AS goods,
      coalesce((SELECT string_agg(r.number, ', ' ORDER BY r.number) FROM claim_item j JOIN claim_item_serial q ON q.tenant_id = j.tenant_id AND q.item_id = j.id JOIN stock_serial r ON r.id = q.serial_id WHERE j.tenant_id = k.tenant_id AND j.claim_id = k.id), '') AS serials
    FROM claim_item i WHERE i.tenant_id = k.tenant_id AND i.claim_id = k.id) x;

-- ── Versionen, Audit, Zeilenrechte ──
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['claim', 'claim_item'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t || '_touch', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['claim', 'claim_event'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION stamp_creator()', t || '_stamp', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['claim', 'claim_item', 'claim_item_serial', 'claim_event'] LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t || '_audit', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON claim TO nexora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON claim_item TO nexora_app;
GRANT SELECT, INSERT, DELETE ON claim_item_serial TO nexora_app;
GRANT SELECT, INSERT ON claim_event TO nexora_app;
GRANT SELECT ON claim_list TO nexora_app;

CREATE FUNCTION provision_claims(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES (p_tenant, 'claim', 'REK-', 100001, 999999);
$$;
REVOKE EXECUTE ON FUNCTION provision_claims(uuid) FROM PUBLIC;
SELECT provision_claims(id) FROM tenant;

ALTER TABLE supply_pdf DROP CONSTRAINT supply_pdf_document_type_check, ADD CONSTRAINT supply_pdf_document_type_check CHECK (document_type IN ('purchase_order', 'delivery', 'supplier_inquiry', 'purchase_agreement', 'claim'));

-- Bewegungen nennen die Reklamation
CREATE OR REPLACE VIEW stock_movement_list WITH (security_invoker = true) AS
  SELECT m.id, m.seq, m.tenant_id, m.kind, m.product_id, p.number AS product_number, p.name AS product_name, m.quantity, m.unit,
         m.from_location_id, f.code AS from_code, m.from_state, m.to_location_id, t.code AS to_code, m.to_state, m.serial_id, s.number AS serial_number, b.number AS batch_number,
         m.partner_id, k.name AS partner_name, m.unit_cost, m.cost_basis, m.document_type, m.document_id, m.reason, m.reverses_id,
         coalesce(d.number, r.number, l.number, c.number, so.number, sd.number, ro.number, cl.number, '') AS document_number,
         EXISTS (SELECT 1 FROM stock_movement x WHERE x.tenant_id = m.tenant_id AND x.reverses_id = m.id) AS reversed, m.created_by_name, m.created_at
  FROM stock_movement m JOIN product p ON p.id = m.product_id LEFT JOIN stock_location f ON f.id = m.from_location_id LEFT JOIN stock_location t ON t.id = m.to_location_id
  LEFT JOIN stock_serial s ON s.id = m.serial_id LEFT JOIN stock_batch b ON b.id = m.batch_id LEFT JOIN business_partner k ON k.id = m.partner_id
  LEFT JOIN stock_document d ON m.document_type = 'stock_document' AND d.id = m.document_id LEFT JOIN goods_receipt r ON m.document_type = 'goods_receipt' AND r.id = m.document_id
  LEFT JOIN delivery l ON m.document_type = 'delivery' AND l.id = m.document_id LEFT JOIN stock_count c ON m.document_type = 'stock_count' AND c.id = m.document_id
  LEFT JOIN service_order so ON m.document_type = 'service_order' AND so.id = m.document_id LEFT JOIN sales_document sd ON m.document_type = 'order' AND sd.id = m.document_id
  LEFT JOIN repair_order ro ON m.document_type = 'repair' AND ro.id = m.document_id LEFT JOIN claim cl ON m.document_type = 'claim' AND cl.id = m.document_id;

-- Suche nach Nummer, Vorgangsnummer der Gegenseite und Beschreibung
CREATE OR REPLACE FUNCTION search_candidates(p_type text, p_query text, p_limit int, p_private boolean DEFAULT false)
RETURNS TABLE (id uuid, rank int) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  q text := lower(regexp_replace(trim(p_query), '\s+', ' ', 'g'));
  t text; doc text := 'lower(x.number || '' '' || x.title)'; num text := 'lower(x.number) = $1'; starts text := 'lower(x.number) LIKE $2'; label text := 'x.title';
  source text; own text := 'x.partner_id'; cond text := ''; word text; esc text;
BEGIN
  IF current_tenant() IS NULL OR length(q) < 2 THEN RETURN; END IF;
  CASE p_type
    WHEN 'partner' THEN t := 'business_partner'; own := 'x.id'; label := 'x.name'; num := '$1 IN (lower(x.number), x.customer_number, x.supplier_number, lower(x.legacy_number))';
      doc := 'lower(x.number || '' '' || coalesce(x.customer_number, '''') || '' '' || coalesce(x.supplier_number, '''') || '' '' || x.legacy_number || '' '' || x.name || '' '' || x.name_addition || '' '' || x.email)';
    WHEN 'contact' THEN t := 'contact'; label := 'x.last_name'; num := 'false'; starts := 'false'; doc := 'lower(x.first_name || '' '' || x.last_name || '' '' || x.email)';
    WHEN 'site' THEN t := 'site'; label := 'x.name'; num := 'false'; starts := 'false'; doc := 'lower(x.name || '' '' || x.street || '' '' || x.postal_code || '' '' || x.city)';
    WHEN 'ticket' THEN t := 'task'; num := '$1 IN (lower(x.number), lower(x.previous_number))'; doc := 'lower(x.number || '' '' || x.title || '' '' || x.previous_number)';
    WHEN 'asset' THEN t := 'configuration_item'; label := 'x.name'; num := '$1 IN (lower(x.number), lower(x.serial_number), lower(x.inventory_number))';
      doc := 'lower(x.number || '' '' || x.name || '' '' || x.manufacturer || '' '' || x.model || '' '' || x.serial_number || '' '' || x.inventory_number)';
    WHEN 'order' THEN t := 'service_order';
    WHEN 'project' THEN t := 'project'; own := NULL; cond := ' AND NOT x.template';
    WHEN 'repair' THEN t := 'repair_order'; own := NULL; label := 'x.device_name'; num := '$1 IN (lower(x.number), lower(x.serial_number))'; doc := 'lower(x.number || '' '' || x.device_name || '' '' || x.serial_number)';
    WHEN 'quote' THEN t := 'sales_document'; own := NULL; cond := ' AND x.kind = ''quote'''; num := '$1 IN (lower(x.number), lower(x.previous_number))'; doc := 'lower(x.number || '' '' || x.title || '' '' || x.previous_number)';
    WHEN 'salesOrder' THEN t := 'sales_document'; own := NULL; cond := ' AND x.kind = ''order'''; num := '$1 IN (lower(x.number), lower(x.previous_number))'; doc := 'lower(x.number || '' '' || x.title || '' '' || x.previous_number)';
    WHEN 'product' THEN t := 'product'; own := NULL; label := 'x.name'; num := '$1 IN (lower(x.number), lower(x.manufacturer_number))'; doc := 'lower(x.number || '' '' || x.name || '' '' || x.manufacturer_number)';
    WHEN 'contract' THEN t := 'contract'; own := NULL; num := '$1 IN (lower(x.number), lower(x.previous_number))'; doc := 'lower(x.number || '' '' || x.title || '' '' || x.previous_number)';
    WHEN 'invoice' THEN t := 'invoice'; own := NULL; doc := 'lower(coalesce(x.number, '''') || '' '' || x.title)';
    WHEN 'purchaseOrder' THEN t := 'purchase_order'; own := NULL; label := 'x.confirmation_number'; num := '$1 IN (lower(x.number), lower(x.confirmation_number))'; doc := 'lower(x.number || '' '' || x.confirmation_number)';
    WHEN 'supplierInquiry' THEN t := 'supplier_inquiry'; own := NULL; label := 'x.note'; doc := 'lower(x.number || '' '' || x.note)';
    WHEN 'claim' THEN t := 'claim'; own := NULL; label := 'x.description'; num := '$1 IN (lower(x.number), lower(x.partner_reference))'; doc := 'lower(x.number || '' '' || x.partner_reference || '' '' || x.description)';
    WHEN 'document' THEN t := 'doc_record'; own := NULL;
      IF NOT p_private THEN cond := ' AND NOT EXISTS (SELECT 1 FROM doc_class k WHERE k.id = x.class_id AND k.key = ''privacy'')'; END IF;
    WHEN 'article' THEN t := 'kb_article'; own := NULL; label := 'r.title'; doc := 'lower(x.number || '' '' || r.title)';
    ELSE RAISE EXCEPTION 'unknown search type %', p_type USING ERRCODE = 'invalid_parameter_value';
  END CASE;
  IF current_partner() IS NOT NULL THEN
    IF own IS NULL THEN RETURN; END IF;
    cond := cond || format(' AND %s = %L', own, current_partner());
  END IF;
  FOREACH word IN ARRAY (string_to_array(q, ' '))[1:6] LOOP
    esc := replace(replace(replace(word, '\', '\\'), '%', '\%'), '_', '\_');
    -- Zwei Zeichen ergeben kein Trigramm: dann nur Wortanfänge, damit der Index greift
    cond := cond || CASE WHEN length(word) > 2 THEN format(' AND %s LIKE %L', doc, '%' || esc || '%')
      ELSE format(' AND (%1$s LIKE %2$L OR %1$s LIKE %3$L)', doc, esc || '%', '% ' || esc || '%') END;
  END LOOP;
  esc := replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  source := CASE p_type WHEN 'article' THEN 'kb_article x JOIN kb_version r ON r.tenant_id = x.tenant_id AND r.article_id = x.id AND r.no = x.latest_no' ELSE t || ' x' END;
  RETURN QUERY EXECUTE format(
    'SELECT x.id, CASE WHEN %s THEN 0 WHEN %s THEN 1 WHEN lower(%s) LIKE $2 THEN 2 ELSE 3 END AS k FROM %s WHERE x.tenant_id = $3%s ORDER BY k, x.created_at DESC, x.id LIMIT $4',
    num, starts, label, source, cond) USING q, esc, current_tenant(), p_limit;
END $fn$;
