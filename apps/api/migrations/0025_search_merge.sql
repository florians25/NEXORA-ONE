-- Globale Suche über alle Bereiche und Zusammenführen von Geschäftspartnern.

-- ── Suche ──
-- LIKE gilt in PostgreSQL nicht als "leakproof". Hinter Row Level Security bleiben Trigramm-Indizes deshalb ungenutzt.
-- Die Kandidaten sucht darum eine eigene Funktion, die selbst auf Mandant und Kunde begrenzt; ausgeliefert wird erst nach
-- einem zweiten Zugriff der Laufzeitrolle, für den die Zeilenregeln unverändert gelten.
CREATE INDEX business_partner_search_idx ON business_partner USING gin (lower(number || ' ' || coalesce(customer_number, '') || ' ' || coalesce(supplier_number, '') || ' ' || name || ' ' || name_addition || ' ' || email) gin_trgm_ops);
CREATE INDEX contact_search_idx ON contact USING gin (lower(first_name || ' ' || last_name || ' ' || email) gin_trgm_ops);
CREATE INDEX site_search_idx ON site USING gin (lower(name || ' ' || street || ' ' || postal_code || ' ' || city) gin_trgm_ops);
CREATE INDEX task_search_idx ON task USING gin (lower(number || ' ' || title) gin_trgm_ops);
CREATE INDEX configuration_item_search_idx ON configuration_item USING gin (lower(number || ' ' || name || ' ' || manufacturer || ' ' || model || ' ' || serial_number || ' ' || inventory_number) gin_trgm_ops);
CREATE INDEX service_order_search_idx ON service_order USING gin (lower(number || ' ' || title) gin_trgm_ops);
CREATE INDEX project_search_idx ON project USING gin (lower(number || ' ' || title) gin_trgm_ops);
CREATE INDEX repair_order_search_idx ON repair_order USING gin (lower(number || ' ' || device_name || ' ' || serial_number) gin_trgm_ops);
CREATE INDEX sales_document_search_idx ON sales_document USING gin (lower(number || ' ' || title) gin_trgm_ops);
CREATE INDEX product_search_idx ON product USING gin (lower(number || ' ' || name || ' ' || manufacturer_number) gin_trgm_ops);
CREATE INDEX contract_search_idx ON contract USING gin (lower(number || ' ' || title) gin_trgm_ops);
CREATE INDEX invoice_search_idx ON invoice USING gin (lower(coalesce(number, '') || ' ' || title) gin_trgm_ops);
CREATE INDEX purchase_order_search_idx ON purchase_order USING gin (lower(number || ' ' || confirmation_number) gin_trgm_ops);
CREATE INDEX doc_record_search_idx ON doc_record USING gin (lower(number || ' ' || title) gin_trgm_ops);

-- Kennungen und Rang je Art: 0 Nummer genau, 1 Nummer beginnt so, 2 Bezeichnung beginnt so, 3 kommt vor
CREATE FUNCTION search_candidates(p_type text, p_query text, p_limit int, p_private boolean DEFAULT false)
RETURNS TABLE (id uuid, rank int) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  q text := lower(regexp_replace(trim(p_query), '\s+', ' ', 'g'));
  t text; doc text := 'lower(x.number || '' '' || x.title)'; num text := 'lower(x.number) = $1'; starts text := 'lower(x.number) LIKE $2'; label text := 'x.title';
  source text; own text := 'x.partner_id'; cond text := ''; word text; esc text;
BEGIN
  IF current_tenant() IS NULL OR length(q) < 2 THEN RETURN; END IF;
  CASE p_type
    WHEN 'partner' THEN t := 'business_partner'; own := 'x.id'; label := 'x.name'; num := '$1 IN (lower(x.number), x.customer_number, x.supplier_number)';
      doc := 'lower(x.number || '' '' || coalesce(x.customer_number, '''') || '' '' || coalesce(x.supplier_number, '''') || '' '' || x.name || '' '' || x.name_addition || '' '' || x.email)';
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
REVOKE EXECUTE ON FUNCTION search_candidates(text, text, int, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION search_candidates(text, text, int, boolean) TO nexora_app;

-- ── Geschäftspartner zusammenführen ──
ALTER TABLE business_partner ADD COLUMN merged_into_id uuid,
  ADD FOREIGN KEY (tenant_id, merged_into_id) REFERENCES business_partner (tenant_id, id),
  ADD CONSTRAINT partner_merged_archived CHECK (merged_into_id IS NULL OR (status = 'archived' AND merged_into_id <> id));
CREATE INDEX business_partner_merged_idx ON business_partner (tenant_id, merged_into_id) WHERE merged_into_id IS NOT NULL;

-- Nachweis je Zusammenführung; Werte der geänderten Felder stehen im Änderungsprotokoll
CREATE TABLE partner_merge (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant (id),
  source_id uuid NOT NULL,
  target_id uuid NOT NULL,
  taken text[] NOT NULL DEFAULT '{}',
  moved jsonb NOT NULL DEFAULT '{}',
  kept jsonb NOT NULL DEFAULT '{}',
  access jsonb NOT NULL DEFAULT '[]',
  -- Kopierte Ansprechpartner und Standorte: alte Kennung zu neuer; Auskunft und Löschung finden so beide
  copies jsonb NOT NULL DEFAULT '{}',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, source_id),
  CHECK (source_id <> target_id),
  FOREIGN KEY (tenant_id, source_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, target_id) REFERENCES business_partner (tenant_id, id)
);
CREATE INDEX partner_merge_target_idx ON partner_merge (tenant_id, target_id);

-- Geprüfte Paare, die keine Dubletten sind
CREATE TABLE partner_distinct (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant (id),
  first_id uuid NOT NULL,
  second_id uuid NOT NULL,
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 500),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, first_id, second_id),
  CHECK (first_id < second_id),
  FOREIGN KEY (tenant_id, first_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, second_id) REFERENCES business_partner (tenant_id, id)
);
CREATE INDEX partner_distinct_second_idx ON partner_distinct (tenant_id, second_id);

ALTER TABLE partner_merge ENABLE ROW LEVEL SECURITY;
ALTER TABLE partner_distinct ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_all ON partner_merge USING (tenant_id = current_tenant() AND current_partner() IS NULL);
CREATE POLICY internal_all ON partner_distinct USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT ON partner_merge TO nexora_app;
GRANT SELECT, INSERT, DELETE ON partner_distinct TO nexora_app;

CREATE FUNCTION stamp_merge() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.created_at := now(); -- Beginn der Transaktion, siehe partner_merging
  RETURN NEW;
END $$;
CREATE TRIGGER partner_merge_stamp BEFORE INSERT ON partner_merge FOR EACH ROW EXECUTE FUNCTION stamp_merge();
CREATE TRIGGER partner_merge_creator BEFORE INSERT ON partner_merge FOR EACH ROW EXECUTE FUNCTION stamp_creator();
CREATE TRIGGER partner_merge_audit AFTER INSERT OR UPDATE OR DELETE ON partner_merge FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER partner_merge_immutable BEFORE UPDATE OR DELETE ON partner_merge FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER partner_merge_no_truncate BEFORE TRUNCATE ON partner_merge EXECUTE FUNCTION forbid_change();
CREATE TRIGGER partner_distinct_creator BEFORE INSERT ON partner_distinct FOR EACH ROW EXECUTE FUNCTION stamp_creator();
CREATE TRIGGER partner_distinct_audit AFTER INSERT OR UPDATE OR DELETE ON partner_distinct FOR EACH ROW EXECUTE FUNCTION audit_row();

-- Wahr nur innerhalb der Transaktion, die genau diese beiden Partner zusammenführt
CREATE FUNCTION partner_merging(p_source uuid, p_target uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM partner_merge WHERE tenant_id = current_tenant() AND source_id = p_source AND target_id = p_target AND created_at = now())
$$;

-- Der Verlauf eines umgehängten Vorgangs folgt ihm: allein die Zuordnung zum Kunden ändert sich, nie der Inhalt
CREATE FUNCTION forbid_change_but_merge() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF to_jsonb(NEW) - 'partner_id' = to_jsonb(OLD) - 'partner_id' AND partner_merging(OLD.partner_id, NEW.partner_id) THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['task_message', 'assignment_log', 'ticket_rating', 'asset_meter_reading', 'import_row'] LOOP
    EXECUTE format('DROP TRIGGER %I ON %I', t || '_immutable', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_change_but_merge()', t || '_immutable', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['task_message', 'assignment_log', 'ticket_rating', 'asset_meter_reading', 'import_row', 'attachment', 'partner_segment', 'status_event_scope', 'task_tag'] LOOP
    EXECUTE format('GRANT UPDATE (partner_id) ON %I TO nexora_app', t);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION forbid_partner_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.user_id <> OLD.user_id OR (NEW.partner_id IS DISTINCT FROM OLD.partner_id AND NOT partner_merging(OLD.partner_id, NEW.partner_id)) THEN
    RAISE EXCEPTION 'membership identity is immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- Wer entzogen oder einem anderen Kunden zugeordnet wird, meldet sich neu an: keine Sitzung behält den alten Blick
CREATE FUNCTION end_moved_access() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  DELETE FROM app_grant WHERE membership_id = NEW.id;
  DELETE FROM app_session WHERE membership_id = NEW.id;
  RETURN NULL;
END $$;
REVOKE EXECUTE ON FUNCTION end_moved_access() FROM PUBLIC;
CREATE TRIGGER membership_moved AFTER UPDATE OF partner_id, active ON membership FOR EACH ROW
  WHEN (NEW.partner_id IS DISTINCT FROM OLD.partner_id OR (OLD.active AND NOT NEW.active)) EXECUTE FUNCTION end_moved_access();

CREATE OR REPLACE FUNCTION check_time_project() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE x project;
BEGIN
  IF NEW.project_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO x FROM project WHERE tenant_id = NEW.tenant_id AND id = NEW.project_id;
  -- Beim Zusammenführen wechseln Projekt und Zeiten in derselben Anweisung den Partner
  IF x.template OR (x.partner_id IS DISTINCT FROM NEW.partner_id AND NOT partner_merging(x.partner_id, NEW.partner_id))
    OR (NEW.project_item_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM project_item WHERE tenant_id = NEW.tenant_id AND id = NEW.project_item_id AND kind = 'task'))
    THEN RAISE EXCEPTION 'time does not fit the project' USING ERRCODE = 'NX183'; END IF;
  RETURN NEW;
END $$;

-- Der aufgegebene Partner bleibt stillgelegt und zeigt auf das Ziel
CREATE FUNCTION guard_merged_partner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.merged_into_id IS NOT NULL THEN
    IF (NEW.status, NEW.merged_into_id) IS DISTINCT FROM (OLD.status, OLD.merged_into_id) THEN RAISE EXCEPTION 'partner is merged' USING ERRCODE = 'NX221'; END IF;
  ELSIF NEW.merged_into_id IS NOT NULL AND NOT partner_merging(OLD.id, NEW.merged_into_id) THEN RAISE EXCEPTION 'only a merge sets the target' USING ERRCODE = 'NX221'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER business_partner_merged BEFORE UPDATE ON business_partner FOR EACH ROW EXECUTE FUNCTION guard_merged_partner();

CREATE FUNCTION reject_merged_partner() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_partner uuid := (to_jsonb(NEW) ->> TG_ARGV[0])::uuid;
BEGIN
  IF v_partner IS NOT NULL AND EXISTS (SELECT 1 FROM business_partner WHERE tenant_id = NEW.tenant_id AND id = v_partner AND merged_into_id IS NOT NULL) THEN
    RAISE EXCEPTION 'partner is merged' USING ERRCODE = 'NX221';
  END IF;
  RETURN NEW;
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['site', 'contact', 'membership', 'task', 'configuration_item', 'service_order', 'maintenance_plan', 'project', 'sales_document', 'contract', 'opportunity', 'repair_order', 'license'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION reject_merged_partner(''partner_id'')', t || '_merged_partner', t);
  END LOOP;
END $$;
CREATE TRIGGER purchase_order_merged_partner BEFORE INSERT ON purchase_order FOR EACH ROW EXECUTE FUNCTION reject_merged_partner('supplier_id');

-- Neues Recht, entspricht packages/domain/src/permissions.ts
UPDATE role SET permissions = permissions || '{partner.merge}'::text[] WHERE key = 'owner';
