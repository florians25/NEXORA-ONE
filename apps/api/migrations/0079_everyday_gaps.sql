-- Kundennummern aus dem Altsystem, Anfragen in der Suche, Angebote als Datei an der Anfrage, Austritt in der Arbeitszeit

-- ── Bisherige Nummer: nicht eindeutig, weil Kunden und Lieferanten im Altsystem dieselbe Nummer tragen können ──
ALTER TABLE business_partner ADD COLUMN legacy_number text NOT NULL DEFAULT '' CHECK (length(legacy_number) <= 40);
DROP INDEX business_partner_search_idx;
CREATE INDEX business_partner_search_idx ON business_partner USING gin (lower(number || ' ' || coalesce(customer_number, '') || ' ' || coalesce(supplier_number, '') || ' ' || legacy_number || ' ' || name || ' ' || name_addition || ' ' || email) gin_trgm_ops);
CREATE INDEX supplier_inquiry_search_idx ON supplier_inquiry USING gin (lower(number || ' ' || note) gin_trgm_ops);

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
    WHEN 'ticket' THEN t := 'task';
    WHEN 'asset' THEN t := 'configuration_item'; label := 'x.name'; num := '$1 IN (lower(x.number), lower(x.serial_number), lower(x.inventory_number))';
      doc := 'lower(x.number || '' '' || x.name || '' '' || x.manufacturer || '' '' || x.model || '' '' || x.serial_number || '' '' || x.inventory_number)';
    WHEN 'order' THEN t := 'service_order';
    WHEN 'project' THEN t := 'project'; own := NULL; cond := ' AND NOT x.template';
    WHEN 'repair' THEN t := 'repair_order'; own := NULL; label := 'x.device_name'; num := '$1 IN (lower(x.number), lower(x.serial_number))'; doc := 'lower(x.number || '' '' || x.device_name || '' '' || x.serial_number)';
    WHEN 'quote' THEN t := 'sales_document'; own := NULL; cond := ' AND x.kind = ''quote''';
    WHEN 'salesOrder' THEN t := 'sales_document'; own := NULL; cond := ' AND x.kind = ''order''';
    WHEN 'product' THEN t := 'product'; own := NULL; label := 'x.name'; num := '$1 IN (lower(x.number), lower(x.manufacturer_number))'; doc := 'lower(x.number || '' '' || x.name || '' '' || x.manufacturer_number)';
    WHEN 'contract' THEN t := 'contract'; own := NULL;
    WHEN 'invoice' THEN t := 'invoice'; own := NULL; doc := 'lower(coalesce(x.number, '''') || '' '' || x.title)';
    WHEN 'purchaseOrder' THEN t := 'purchase_order'; own := NULL; label := 'x.confirmation_number'; num := '$1 IN (lower(x.number), lower(x.confirmation_number))'; doc := 'lower(x.number || '' '' || x.confirmation_number)';
    WHEN 'supplierInquiry' THEN t := 'supplier_inquiry'; own := NULL; label := 'x.note'; doc := 'lower(x.number || '' '' || x.note)';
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

-- ── Dokumente: Angebote gehören zum Lieferanten, der an der Anfrage beteiligt ist ──
ALTER TABLE doc_link DROP CONSTRAINT doc_link_object_type_check, ADD CONSTRAINT doc_link_object_type_check CHECK (object_type IN ('asset', 'contract', 'service_order', 'sales_document', 'ticket', 'invoice', 'project', 'repair', 'supplier_inquiry'));
CREATE OR REPLACE FUNCTION doc_object_table(p_type text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_type WHEN 'asset' THEN 'configuration_item' WHEN 'contract' THEN 'contract' WHEN 'service_order' THEN 'service_order' WHEN 'sales_document' THEN 'sales_document'
    WHEN 'ticket' THEN 'task' WHEN 'invoice' THEN 'invoice' WHEN 'project' THEN 'project' WHEN 'repair' THEN 'repair_order' WHEN 'supplier_inquiry' THEN 'supplier_inquiry' END $$;
CREATE OR REPLACE FUNCTION check_doc_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t text := doc_object_table(NEW.object_type); target jsonb; owner uuid;
BEGIN
  IF to_regclass('public.' || t) IS NULL THEN RAISE EXCEPTION 'object type not available' USING ERRCODE = 'NX205'; END IF;
  EXECUTE format('SELECT to_jsonb(x) FROM %I x WHERE x.id = $1 AND x.tenant_id = $2', t) INTO target USING NEW.object_id, NEW.tenant_id;
  SELECT partner_id INTO owner FROM doc_record WHERE id = NEW.document_id AND tenant_id = NEW.tenant_id;
  IF NEW.object_type = 'supplier_inquiry' THEN
    IF NOT EXISTS (SELECT 1 FROM supplier_inquiry_supplier s WHERE s.tenant_id = NEW.tenant_id AND s.inquiry_id = NEW.object_id AND s.supplier_id = owner) THEN RAISE EXCEPTION 'supplier is not part of the inquiry' USING ERRCODE = 'NX205'; END IF;
  ELSIF target IS NULL OR (target ->> 'partner_id')::uuid IS DISTINCT FROM owner THEN RAISE EXCEPTION 'object does not belong to the partner of the document' USING ERRCODE = 'NX205';
  END IF;
  RETURN NEW;
END $$;

-- ── Austritt: Ab dem Tag danach zählt kein Soll mehr. Abgeschlossene Monate behalten ihr festgehaltenes Soll. ──
ALTER TABLE worktime_person ADD COLUMN left_on date;
CREATE FUNCTION check_worktime_left() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE before date := CASE TG_OP WHEN 'UPDATE' THEN OLD.left_on END;
BEGIN
  IF NEW.left_on IS DISTINCT FROM before AND least(NEW.left_on, before) < (worktime_closed_until(NEW.tenant_id, NEW.user_id) + interval '1 month' - interval '1 day')::date THEN
    RAISE EXCEPTION 'a month after the last working day is closed' USING ERRCODE = 'NX538';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER worktime_person_left BEFORE INSERT OR UPDATE ON worktime_person FOR EACH ROW EXECUTE FUNCTION check_worktime_left();
