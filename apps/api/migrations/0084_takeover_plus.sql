-- Datenübernahme: offene Angebote, offene Kundenaufträge, offene Tickets und Vertragsguthaben.
--   NX152 Import lässt sich nicht mehr zurücknehmen

ALTER TABLE import_run DROP CONSTRAINT import_run_kind_check,
  ADD CONSTRAINT import_run_kind_check CHECK (kind IN ('', 'partners', 'assets', 'open_items', 'contracts', 'stock', 'quotes', 'sales_orders', 'tickets', 'balances'));

-- Nummer im Altsystem und Importlauf; import_id allein sagt „übernommen“
ALTER TABLE sales_document
  ADD COLUMN previous_number text NOT NULL DEFAULT '' CHECK (length(previous_number) <= 50), ADD COLUMN import_id uuid,
  ADD FOREIGN KEY (tenant_id, import_id) REFERENCES import_run (tenant_id, id), ADD CHECK (import_id IS NULL OR previous_number <> '');
ALTER TABLE task
  ADD COLUMN previous_number text NOT NULL DEFAULT '' CHECK (length(previous_number) <= 50), ADD COLUMN import_id uuid,
  ADD FOREIGN KEY (tenant_id, import_id) REFERENCES import_run (tenant_id, id), ADD CHECK (import_id IS NULL OR previous_number <> '');
CREATE INDEX sales_document_previous_idx ON sales_document (tenant_id, partner_id, lower(previous_number)) WHERE import_id IS NOT NULL;
CREATE INDEX task_previous_idx ON task (tenant_id, partner_id, lower(previous_number)) WHERE import_id IS NOT NULL;

ALTER TABLE import_row
  ADD COLUMN sales_document_id uuid, ADD COLUMN task_id uuid, ADD COLUMN contract_entry_id uuid,
  ADD FOREIGN KEY (tenant_id, sales_document_id) REFERENCES sales_document (tenant_id, id),
  ADD FOREIGN KEY (tenant_id, task_id) REFERENCES task (tenant_id, id),
  ADD FOREIGN KEY (tenant_id, contract_entry_id) REFERENCES contract_entry (tenant_id, id);
CREATE INDEX import_row_sales_document_idx ON import_row (tenant_id, sales_document_id) WHERE sales_document_id IS NOT NULL;
CREATE INDEX import_row_task_idx ON import_row (tenant_id, task_id) WHERE task_id IS NOT NULL;
CREATE INDEX import_row_contract_entry_idx ON import_row (tenant_id, contract_entry_id) WHERE contract_entry_id IS NOT NULL;

-- ── Ruhe während der Übernahme: keine E-Mail, kein Ablauf, keine Teamfrist ──
-- Die Einstellung gilt nur für die laufende Transaktion. Jede spätere Änderung am Beleg wirkt wie gewohnt.
CREATE FUNCTION importing() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce(current_setting('app.import', true), '') = 'on' $$;

DROP TRIGGER task_event_created ON task;
CREATE TRIGGER task_event_created AFTER INSERT ON task FOR EACH ROW WHEN (NOT importing()) EXECUTE FUNCTION enqueue_ticket_event('ticket.created');
DROP TRIGGER task_event_status ON task;
CREATE TRIGGER task_event_status AFTER UPDATE OF status ON task FOR EACH ROW WHEN (NEW.status IS DISTINCT FROM OLD.status AND NOT importing()) EXECUTE FUNCTION enqueue_ticket_event('ticket.status');
DROP TRIGGER task_message_event ON task_message;
CREATE TRIGGER task_message_event AFTER INSERT ON task_message FOR EACH ROW WHEN (NOT importing()) EXECUTE FUNCTION enqueue_ticket_event('ticket.message');
DROP TRIGGER task_workflow_created ON task;
CREATE TRIGGER task_workflow_created AFTER INSERT ON task FOR EACH ROW WHEN (NOT importing()) EXECUTE FUNCTION emit_workflow_event('ticket.created');
DROP TRIGGER task_workflow_status ON task;
CREATE TRIGGER task_workflow_status AFTER UPDATE OF status ON task FOR EACH ROW WHEN (NEW.status <> OLD.status AND NOT importing()) EXECUTE FUNCTION emit_workflow_event('ticket.status');
DROP TRIGGER sales_document_workflow_created ON sales_document;
CREATE TRIGGER sales_document_workflow_created AFTER INSERT ON sales_document FOR EACH ROW WHEN (NEW.kind = 'quote' AND NOT importing()) EXECUTE FUNCTION emit_workflow_event('quote.created');
DROP TRIGGER sales_document_workflow_status ON sales_document;
CREATE TRIGGER sales_document_workflow_status AFTER UPDATE OF status ON sales_document FOR EACH ROW WHEN (NEW.kind = 'quote' AND NEW.status <> OLD.status AND NOT importing()) EXECUTE FUNCTION emit_workflow_event('quote.status');

-- Ein übernommener Entwurf bleibt als Herkunft stehen: statt gelöscht wird er abgelöst.
CREATE OR REPLACE FUNCTION guard_sales_document() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  -- jederzeit änderbar: Organisation und Nachverfolgung, nicht der Inhalt
  loose text[] := ARRAY['status', 'status_note', 'internal_note', 'owner_id', 'follow_up_on', 'opportunity_id', 'sent_at', 'decided_at', 'auto_completed', 'updated_at', 'version'];
  editable boolean := CASE OLD.kind WHEN 'quote' THEN OLD.status = 'draft' ELSE OLD.status = 'open' END;
BEGIN
  IF (NEW.kind, NEW.number, NEW.revision, NEW.root_id, NEW.partner_id) IS DISTINCT FROM (OLD.kind, OLD.number, OLD.revision, OLD.root_id, OLD.partner_id)
     OR (OLD.import_id IS NOT NULL AND (NEW.import_id, NEW.previous_number) IS DISTINCT FROM (OLD.import_id, OLD.previous_number)) THEN
    RAISE EXCEPTION 'identity of a sales document is fixed' USING ERRCODE = 'NX101';
  END IF;
  -- Mit der Annahme ändert sich die Summe um die gewählten optionalen Positionen
  IF OLD.kind = 'quote' AND OLD.status = 'sent' AND NEW.status = 'accepted' THEN loose := loose || 'net_total'::text; END IF;
  IF NOT editable AND to_jsonb(NEW) - loose IS DISTINCT FROM to_jsonb(OLD) - loose THEN
    RAISE EXCEPTION 'sales document is locked' USING ERRCODE = 'NX101';
  END IF;
  IF OLD.kind = 'order' AND NEW.discount_percent <> OLD.discount_percent
     AND EXISTS (SELECT 1 FROM sales_transfer WHERE tenant_id = OLD.tenant_id AND partner_id = OLD.partner_id AND document_id = OLD.id AND withdrawn_at IS NULL) THEN
    RAISE EXCEPTION 'discount is fixed after billing started' USING ERRCODE = 'NX101';
  END IF;
  IF NEW.status <> OLD.status AND NOT (CASE OLD.kind
      WHEN 'quote' THEN CASE OLD.status WHEN 'draft' THEN NEW.status = 'sent' OR (NEW.status = 'superseded' AND OLD.import_id IS NOT NULL) WHEN 'sent' THEN NEW.status IN ('accepted', 'rejected', 'expired', 'superseded')
                                        WHEN 'expired' THEN NEW.status = 'superseded' WHEN 'rejected' THEN NEW.status = 'superseded' ELSE false END
      ELSE CASE OLD.status WHEN 'open' THEN NEW.status IN ('completed', 'cancelled') WHEN 'completed' THEN NEW.status = 'open' ELSE false END END) THEN
    RAISE EXCEPTION 'invalid transition % -> %', OLD.status, NEW.status USING ERRCODE = 'NX103';
  END IF;
  IF OLD.kind = 'order' AND NEW.status = 'cancelled' AND OLD.status <> 'cancelled'
     AND EXISTS (SELECT 1 FROM sales_item_progress p WHERE p.document_id = OLD.id AND p.tenant_id = OLD.tenant_id AND (p.scheduled > 0 OR p.delivered > 0 OR p.billed_amount > 0 OR p.billed_quantity > 0 OR p.billed_percent > 0)) THEN
    RAISE EXCEPTION 'order has successors' USING ERRCODE = 'NX103';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sales_document_withdraw_import AFTER UPDATE OF status ON sales_document FOR EACH ROW WHEN (OLD.status = 'draft' AND NEW.status = 'superseded') EXECUTE FUNCTION withdraw_deleted_approval();

-- ── Rücknahme ──
CREATE OR REPLACE FUNCTION withdraw_import() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_kind text; t text; used boolean;
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM current_tenant() OR current_partner() IS NOT NULL THEN RAISE EXCEPTION 'tenant mismatch' USING ERRCODE = '42501'; END IF;
  PERFORM set_config('app.import', 'on', true);
  SELECT kind INTO v_kind FROM import_run WHERE tenant_id = NEW.tenant_id AND id = NEW.run_id;
  IF v_kind = 'open_items' THEN
    PERFORM 1 FROM open_item WHERE tenant_id = NEW.tenant_id AND import_id = NEW.run_id ORDER BY id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM open_item o WHERE o.tenant_id = NEW.tenant_id AND o.import_id = NEW.run_id AND (o.open_amount <> o.amount
         OR EXISTS (SELECT 1 FROM payment_allocation x WHERE x.tenant_id = o.tenant_id AND x.open_item_id = o.id)
         OR EXISTS (SELECT 1 FROM payment_run_item x WHERE x.tenant_id = o.tenant_id AND x.open_item_id = o.id)
         OR EXISTS (SELECT 1 FROM dunning_notice_item x WHERE x.tenant_id = o.tenant_id AND x.open_item_id = o.id))) THEN
      RAISE EXCEPTION 'imported items are in use' USING ERRCODE = 'NX152';
    END IF;
    UPDATE open_item SET amount = 0, open_amount = 0, settled_at = now() WHERE tenant_id = NEW.tenant_id AND import_id = NEW.run_id;
  ELSIF v_kind = 'contracts' THEN
    PERFORM 1 FROM contract WHERE tenant_id = NEW.tenant_id AND id IN (SELECT contract_id FROM import_row WHERE tenant_id = NEW.tenant_id AND run_id = NEW.run_id) ORDER BY id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM contract k JOIN import_row r ON r.tenant_id = k.tenant_id AND r.contract_id = k.id WHERE r.tenant_id = NEW.tenant_id AND r.run_id = NEW.run_id
         AND (k.status NOT IN ('draft', 'cancelled') OR (SELECT coalesce(sum(e.amount), 0) FROM contract_entry e WHERE e.tenant_id = k.tenant_id AND e.contract_id = k.id) <> 0)) THEN
      RAISE EXCEPTION 'imported contracts are active or carry a balance' USING ERRCODE = 'NX152';
    END IF;
    UPDATE contract SET status = 'cancelled' WHERE tenant_id = NEW.tenant_id AND status = 'draft' AND id IN (SELECT contract_id FROM import_row WHERE tenant_id = NEW.tenant_id AND run_id = NEW.run_id);
  ELSIF v_kind IN ('quotes', 'sales_orders') THEN
    PERFORM 1 FROM sales_document WHERE tenant_id = NEW.tenant_id AND import_id = NEW.run_id ORDER BY id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM sales_document d WHERE d.tenant_id = NEW.tenant_id AND d.import_id = NEW.run_id AND (d.sent_at IS NOT NULL OR d.status NOT IN ('draft', 'superseded', 'open', 'cancelled')
         OR EXISTS (SELECT 1 FROM sales_file x WHERE x.tenant_id = d.tenant_id AND x.document_id = d.id)
         OR EXISTS (SELECT 1 FROM document_flow x WHERE x.tenant_id = d.tenant_id AND x.from_type = d.kind AND x.from_id = d.id)
         OR EXISTS (SELECT 1 FROM sales_document x WHERE x.tenant_id = d.tenant_id AND x.source_id = d.id)
         OR EXISTS (SELECT 1 FROM project x WHERE x.tenant_id = d.tenant_id AND x.source_document_id = d.id AND x.status <> 'cancelled')
         OR EXISTS (SELECT 1 FROM purchase_order x WHERE x.tenant_id = d.tenant_id AND x.sales_document_id = d.id AND x.status <> 'cancelled')
         OR EXISTS (SELECT 1 FROM purchase_order_item x JOIN purchase_order o ON o.id = x.order_id AND o.status <> 'cancelled' JOIN sales_item i ON i.id = x.sales_item_id WHERE i.tenant_id = d.tenant_id AND i.document_id = d.id)
         OR EXISTS (SELECT 1 FROM delivery x WHERE x.tenant_id = d.tenant_id AND x.sales_document_id = d.id AND x.status <> 'cancelled')
         OR EXISTS (SELECT 1 FROM stock_reservation x JOIN sales_item i ON i.id = x.sales_item_id WHERE i.tenant_id = d.tenant_id AND i.document_id = d.id AND x.open_quantity > 0)
         OR EXISTS (SELECT 1 FROM sales_item_progress p WHERE p.tenant_id = d.tenant_id AND p.document_id = d.id AND (p.ordered > 0 OR p.scheduled > 0 OR p.delivered > 0 OR p.billed_amount > 0 OR p.billed_quantity > 0 OR p.billed_percent > 0)))) THEN
      RAISE EXCEPTION 'imported documents are in use' USING ERRCODE = 'NX152';
    END IF;
    UPDATE sales_document SET status = CASE kind WHEN 'quote' THEN 'superseded' ELSE 'cancelled' END, status_note = left('Übernahme zurückgenommen: ' || NEW.reason, 2000), follow_up_on = NULL
      WHERE tenant_id = NEW.tenant_id AND import_id = NEW.run_id AND status IN ('draft', 'open');
  ELSIF v_kind = 'tickets' THEN
    PERFORM 1 FROM task WHERE tenant_id = NEW.tenant_id AND import_id = NEW.run_id ORDER BY id FOR UPDATE;
    -- Jede Änderung erhöht die Fassung; mehr als die übernommene Notiz ist schon Arbeit am Ticket
    used := EXISTS (SELECT 1 FROM task k WHERE k.tenant_id = NEW.tenant_id AND k.import_id = NEW.run_id AND (k.version > 1
      OR EXISTS (SELECT 1 FROM task x WHERE x.tenant_id = k.tenant_id AND k.id IN (x.parent_id, x.duplicate_of))
      OR (SELECT count(*) FROM task_message m WHERE m.tenant_id = k.tenant_id AND m.task_id = k.id) > 1));
    -- Zeiten, Aufträge, Geräte, Reparaturen, Dateien …: jede Tabelle, die auf ein Ticket zeigt
    FOR t IN SELECT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attname = 'task_id' AND NOT a.attisdropped
        AND c.relname NOT IN ('task_message', 'import_row', 'notification') LOOP
      EXIT WHEN used;
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I x JOIN task k ON k.id = x.task_id WHERE k.tenant_id = $1 AND k.import_id = $2)', t) INTO used USING NEW.tenant_id, NEW.run_id;
    END LOOP;
    IF used THEN RAISE EXCEPTION 'imported tickets are in use' USING ERRCODE = 'NX152'; END IF;
    UPDATE task SET status = 'cancelled', wait_reason = NULL, closed_at = now() WHERE tenant_id = NEW.tenant_id AND import_id = NEW.run_id;
  ELSIF v_kind = 'balances' THEN
    -- Storniert hat vorher die Anwendung; hier zählt nur, dass nichts stehen bleibt
    IF EXISTS (SELECT 1 FROM import_row r WHERE r.tenant_id = NEW.tenant_id AND r.run_id = NEW.run_id AND r.contract_entry_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM contract_entry e WHERE e.tenant_id = r.tenant_id AND e.type = 'reversal' AND e.origin_id = r.contract_entry_id)) THEN
      RAISE EXCEPTION 'imported balances are not reversed' USING ERRCODE = 'NX152';
    END IF;
    -- Konten, die erst die Übernahme angelegt hat, werden stillgelegt, solange dort nichts anderes gebucht ist
    UPDATE contract_account a SET active = false WHERE a.tenant_id = NEW.tenant_id AND a.active
      AND a.id IN (SELECT e.account_id FROM import_row r JOIN contract_entry e ON e.id = r.contract_entry_id JOIN import_run u ON u.id = r.run_id WHERE r.tenant_id = NEW.tenant_id AND r.run_id = NEW.run_id AND a.created_at = u.created_at)
      AND NOT EXISTS (SELECT 1 FROM contract_entry e WHERE e.account_id = a.id AND e.type <> 'reversal' AND NOT EXISTS (SELECT 1 FROM contract_entry v WHERE v.type = 'reversal' AND v.origin_id = e.id));
  ELSIF v_kind IS DISTINCT FROM 'stock' THEN
    RAISE EXCEPTION 'import cannot be withdrawn' USING ERRCODE = 'NX152';
  END IF;
  RETURN NULL;
END $$;

-- ── Suche findet auch die bisherige Nummer ──
DROP INDEX task_search_idx, sales_document_search_idx, contract_search_idx;
CREATE INDEX task_search_idx ON task USING gin (lower(number || ' ' || title || ' ' || previous_number) gin_trgm_ops);
CREATE INDEX sales_document_search_idx ON sales_document USING gin (lower(number || ' ' || title || ' ' || previous_number) gin_trgm_ops);
CREATE INDEX contract_search_idx ON contract USING gin (lower(number || ' ' || title || ' ' || previous_number) gin_trgm_ops);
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
