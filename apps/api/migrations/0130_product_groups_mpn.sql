-- Warengruppen mit Untergruppen; Herstellernummern ohne Trennzeichen suchen

ALTER TABLE product_group ADD COLUMN parent_id uuid, ADD FOREIGN KEY (tenant_id, parent_id) REFERENCES product_group (tenant_id, id), ADD CHECK (parent_id <> id);
ALTER TABLE product_group DROP CONSTRAINT product_group_tenant_id_name_key;
-- Derselbe Name darf unter verschiedenen Warengruppen stehen, nebeneinander nur einmal
CREATE UNIQUE INDEX product_group_tenant_id_name_key ON product_group (tenant_id, coalesce(parent_id, tenant_id), name);
CREATE INDEX product_group_parent_idx ON product_group (tenant_id, parent_id) WHERE parent_id IS NOT NULL;

CREATE FUNCTION product_group_depth() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $fn$
BEGIN
  IF NEW.parent_id IS NOT NULL AND (EXISTS (SELECT 1 FROM product_group WHERE tenant_id = NEW.tenant_id AND id = NEW.parent_id AND parent_id IS NOT NULL)
    OR EXISTS (SELECT 1 FROM product_group WHERE tenant_id = NEW.tenant_id AND parent_id = NEW.id)) THEN
    RAISE EXCEPTION 'product groups have two levels' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $fn$;
CREATE TRIGGER product_group_depth BEFORE INSERT OR UPDATE OF parent_id ON product_group FOR EACH ROW EXECUTE FUNCTION product_group_depth();

ALTER TABLE product ADD COLUMN manufacturer_key text GENERATED ALWAYS AS (regexp_replace(lower(manufacturer_number), '[^a-z0-9]', '', 'g')) STORED;
CREATE INDEX product_manufacturer_key_idx ON product USING gin (manufacturer_key gin_trgm_ops);

CREATE OR REPLACE VIEW product_list WITH (security_invoker = true) AS
  SELECT p.id, p.tenant_id, p.version, p.number, p.kind, CASE p.kind WHEN 'goods' THEN p.material_type ELSE p.kind END AS type, p.name, p.manufacturer, p.manufacturer_number, p.gtin, p.group_id, CASE WHEN h.id IS NULL THEN g.name ELSE left(h.name || ' / ' || g.name, 203) END AS group_name, p.unit, p.tax_class, p.sales_price, p.purchase_price,
         CASE WHEN p.sales_price > 0 AND p.purchase_price IS NOT NULL THEN round((p.sales_price - p.purchase_price) * 100 / p.sales_price, 1) END AS margin_percent,
         round(p.sales_price * 60 / p.planned_minutes, 2) AS hourly_price, p.planned_minutes, p.stocked, p.active, m.supplier_id AS main_supplier_id, m.name AS main_supplier, coalesce(n.suppliers, 0) AS suppliers,
         p.kind = 'goods' AND coalesce(n.suppliers, 0) = 0 AS no_supplier, p.kind <> 'bundle' AND p.purchase_price IS NULL AS no_purchase_price, p.sales_price = 0 AS no_sales_price, p.created_at, p.updated_at, p.for_shop, p.for_service, p.plu, p.manufacturer_key, g.parent_id AS group_parent_id
  FROM product p LEFT JOIN product_group g ON g.id = p.group_id LEFT JOIN product_group h ON h.id = g.parent_id
  LEFT JOIN LATERAL (SELECT s.supplier_id, b.name FROM product_supplier s JOIN business_partner b ON b.id = s.supplier_id WHERE s.product_id = p.id AND NOT s.blocked ORDER BY s.preferred DESC, s.price LIMIT 1) m ON true
  LEFT JOIN LATERAL (SELECT count(*)::int AS suppliers FROM product_supplier s WHERE s.product_id = p.id) n ON true;

CREATE OR REPLACE VIEW stock_product_list WITH (security_invoker = true) AS
  SELECT p.id, p.tenant_id, p.number, p.name, p.unit, p.tracking, p.manufacturer, p.manufacturer_number, p.gtin, p.active,
         b.available, b.reserved, b.blocked, b.defective, o.on_order, coalesce(d.minimum_stock, 0) AS minimum_stock, coalesce(d.target_stock, 0) AS target_stock,
         coalesce(d.minimum_stock, 0) > b.available + o.on_order AS shortage, p.manufacturer_key
  FROM product p LEFT JOIN product_planning d ON d.tenant_id = p.tenant_id AND d.product_id = p.id
  CROSS JOIN LATERAL (
    SELECT coalesce(sum(quantity) FILTER (WHERE state = 'available'), 0) AS available, coalesce(sum(quantity) FILTER (WHERE state = 'reserved'), 0) AS reserved,
           coalesce(sum(quantity) FILTER (WHERE state = 'blocked'), 0) AS blocked, coalesce(sum(quantity) FILTER (WHERE state = 'defective'), 0) AS defective
    FROM stock_balance s WHERE s.tenant_id = p.tenant_id AND s.product_id = p.id AND s.owner_id IS NULL) b
  -- frei zulaufend: ohne Mengen, die schon einem Kundenauftrag gehören
  CROSS JOIN LATERAL (
    SELECT coalesce(sum(g.open), 0) AS on_order FROM purchase_order_item i JOIN purchase_order h ON h.id = i.order_id JOIN purchase_order_item_progress g ON g.id = i.id
    WHERE i.tenant_id = p.tenant_id AND i.product_id = p.id AND i.sales_item_id IS NULL AND h.ship_partner_id IS NULL AND h.status NOT IN ('completed', 'cancelled')) o
  WHERE p.stocked;

CREATE OR REPLACE FUNCTION search_candidates(p_type text, p_query text, p_limit int, p_private boolean DEFAULT false)
RETURNS TABLE (id uuid, rank int) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  q text := lower(regexp_replace(trim(p_query), '\s+', ' ', 'g'));
  t text; doc text := 'lower(x.number || '' '' || x.title)'; num text := 'lower(x.number) = $1'; starts text := 'lower(x.number) LIKE $2'; label text := 'x.title';
  source text; own text := 'x.partner_id'; cond text := ''; word text; esc text; bare text;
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
    WHEN 'product' THEN t := 'product'; own := NULL; label := 'x.name'; num := '($1 IN (lower(x.number), lower(x.manufacturer_number), x.gtin, x.plu) OR x.manufacturer_key = nullif(regexp_replace($1, ''[^a-z0-9]'', '''', ''g''), ''''))'; doc := 'lower(x.number || '' '' || x.name || '' '' || x.manufacturer_number)';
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
    bare := regexp_replace(word, '[^a-z0-9]', '', 'g');
    -- Herstellernummern gelten mit und ohne Leerzeichen, Punkt, Binde- und Schrägstrich
    cond := cond || CASE WHEN p_type = 'product' AND length(bare) > 2 THEN format(' AND (%s LIKE %L OR x.manufacturer_key LIKE %L%s)', doc, '%' || esc || '%', '%' || bare || '%', CASE WHEN bare ~ '^[0-9]{3,14}$' THEN format(' OR x.gtin = %1$L OR x.plu = %1$L', bare) ELSE '' END)
      WHEN length(word) > 2 THEN format(' AND %s LIKE %L', doc, '%' || esc || '%')
      ELSE format(' AND (%1$s LIKE %2$L OR %1$s LIKE %3$L)', doc, esc || '%', '% ' || esc || '%') END;
  END LOOP;
  esc := replace(replace(replace(q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  source := CASE p_type WHEN 'article' THEN 'kb_article x JOIN kb_version r ON r.tenant_id = x.tenant_id AND r.article_id = x.id AND r.no = x.latest_no' ELSE t || ' x' END;
  RETURN QUERY EXECUTE format(
    'SELECT x.id, CASE WHEN %s THEN 0 WHEN %s THEN 1 WHEN lower(%s) LIKE $2 THEN 2 ELSE 3 END AS k FROM %s WHERE x.tenant_id = $3%s ORDER BY k, x.created_at DESC, x.id LIMIT $4',
    num, starts, label, source, cond) USING q, esc, current_tenant(), p_limit;
END $fn$;
