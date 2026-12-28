-- Antworten von Lieferanten am Beleg: Bestellung, Anfrage je Lieferant oder Rahmenvereinbarung.
-- Der Eintrag im Posteingang kann nach Frist gelöscht werden, die Antwort bleibt als Geschäftsbrief am Beleg.
ALTER TABLE mail_inbound ADD UNIQUE (tenant_id, id),
  ADD COLUMN suggested_order_id uuid, ADD COLUMN suggested_invitation_id uuid, ADD COLUMN suggested_agreement_id uuid,
  ADD CONSTRAINT mail_inbound_suggestion_check CHECK (num_nonnulls(suggested_order_id, suggested_invitation_id, suggested_agreement_id) <= 1),
  ADD FOREIGN KEY (tenant_id, suggested_order_id) REFERENCES purchase_order (tenant_id, id),
  ADD FOREIGN KEY (tenant_id, suggested_invitation_id) REFERENCES supplier_inquiry_supplier (tenant_id, id),
  ADD FOREIGN KEY (tenant_id, suggested_agreement_id) REFERENCES purchase_agreement (tenant_id, id);
CREATE INDEX mail_inbound_suggestion_idx ON mail_inbound (tenant_id, (coalesce(suggested_order_id, suggested_invitation_id, suggested_agreement_id))) WHERE status = 'review';

CREATE TABLE supply_reply (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  inbound_id uuid,
  message_ref text NOT NULL,
  supplier_id uuid NOT NULL,
  order_id uuid,
  invitation_id uuid,
  agreement_id uuid,
  from_address text NOT NULL,
  from_name text NOT NULL DEFAULT '',
  subject text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  -- vom Mailsystem des Absenders erzeugt, etwa Eingangsbestätigung oder Abwesenheit
  automatic boolean NOT NULL DEFAULT false,
  received_at timestamptz NOT NULL,
  read_at timestamptz,
  read_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, message_ref),
  CHECK (num_nonnulls(order_id, invitation_id, agreement_id) = 1),
  FOREIGN KEY (tenant_id, inbound_id) REFERENCES mail_inbound (tenant_id, id) ON DELETE SET NULL (inbound_id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES purchase_order (tenant_id, id),
  FOREIGN KEY (tenant_id, invitation_id) REFERENCES supplier_inquiry_supplier (tenant_id, id),
  FOREIGN KEY (tenant_id, agreement_id) REFERENCES purchase_agreement (tenant_id, id)
);
CREATE INDEX supply_reply_document_idx ON supply_reply (tenant_id, (coalesce(order_id, invitation_id, agreement_id)), received_at DESC);
CREATE INDEX supply_reply_inbound_idx ON supply_reply (tenant_id, inbound_id);
CREATE INDEX supply_reply_supplier_idx ON supply_reply (tenant_id, supplier_id);

CREATE TABLE supply_reply_file (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  reply_id uuid NOT NULL,
  file_name text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL,
  sha256 text NOT NULL,
  storage text NOT NULL,
  storage_key text NOT NULL,
  scan_status text NOT NULL CHECK (scan_status IN ('unscanned', 'pending', 'clean', 'infected')),
  scan_detail text NOT NULL DEFAULT '',
  scanned_at timestamptz,
  -- als Angebot abgelegt
  document_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, reply_id) REFERENCES supply_reply (tenant_id, id),
  FOREIGN KEY (tenant_id, document_id) REFERENCES doc_record (tenant_id, id) ON DELETE SET NULL (document_id)
);
CREATE INDEX supply_reply_file_reply_idx ON supply_reply_file (tenant_id, reply_id);
CREATE INDEX supply_reply_file_document_idx ON supply_reply_file (tenant_id, document_id);

-- Text, Absender und Datei bleiben, wie sie ankamen; änderbar sind nur Lesevermerk, Prüfergebnis und Verweise
CREATE FUNCTION guard_supply_reply() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE free text[] := ARRAY['read_at', 'read_by_name', 'inbound_id', 'updated_at', 'version', 'scan_status', 'scan_detail', 'scanned_at', 'document_id'];
BEGIN
  IF TG_OP = 'DELETE' OR to_jsonb(NEW) - free <> to_jsonb(OLD) - free THEN RAISE EXCEPTION 'supplier replies are immutable'; END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['supply_reply', 'supply_reply_file'] LOOP
    EXECUTE format('CREATE TRIGGER %I_guard BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION guard_supply_reply()', t, t);
    EXECUTE format('CREATE TRIGGER %I_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_change()', t, t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
CREATE TRIGGER supply_reply_touch BEFORE UPDATE ON supply_reply FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER supply_reply_audit AFTER INSERT OR UPDATE ON supply_reply FOR EACH ROW EXECUTE FUNCTION audit_row('subject', 'body', 'message_ref');
CREATE TRIGGER supply_reply_file_audit AFTER INSERT OR UPDATE ON supply_reply_file FOR EACH ROW EXECUTE FUNCTION audit_row('storage_key');
GRANT SELECT, INSERT, UPDATE (read_at, read_by_name) ON supply_reply TO nexora_app;
GRANT SELECT, INSERT, UPDATE (scan_status, scan_detail, scanned_at, document_id) ON supply_reply_file TO nexora_app;

-- Ungelesene Antworten je Beleg, dazu Nachrichten, die noch geprüft werden müssen
CREATE VIEW supply_reply_open WITH (security_invoker = true) AS
  SELECT r.tenant_id, coalesce(r.order_id, i.inquiry_id, r.agreement_id) AS document_id
  FROM supply_reply r LEFT JOIN supplier_inquiry_supplier i ON i.id = r.invitation_id AND i.tenant_id = r.tenant_id WHERE r.read_at IS NULL
  UNION ALL
  SELECT m.tenant_id, coalesce(m.suggested_order_id, i.inquiry_id, m.suggested_agreement_id)
  FROM mail_inbound m LEFT JOIN supplier_inquiry_supplier i ON i.id = m.suggested_invitation_id AND i.tenant_id = m.tenant_id
  WHERE m.status = 'review' AND coalesce(m.suggested_order_id, m.suggested_invitation_id, m.suggested_agreement_id) IS NOT NULL;
GRANT SELECT ON supply_reply_open TO nexora_app;
DO $$
DECLARE v text;
BEGIN
  FOREACH v IN ARRAY ARRAY['purchase_order_list', 'supplier_inquiry_list', 'purchase_agreement_list'] LOOP
    EXECUTE format('CREATE OR REPLACE VIEW %I WITH (security_invoker = true) AS SELECT q.*, (SELECT count(*)::int FROM supply_reply_open n WHERE n.tenant_id = q.tenant_id AND n.document_id = q.id) AS new_replies FROM (%s) q',
      v, rtrim(trim(pg_get_viewdef(v::regclass)), ';'));
  END LOOP;
  -- Anhänge der Antworten erscheinen mit Frist, Sperre und Volltext in der Dokumentenablage
  EXECUTE 'CREATE OR REPLACE VIEW doc_file WITH (security_invoker = true) AS ' || rtrim(trim(pg_get_viewdef('doc_file'::regclass)), ';') || $view$
  UNION ALL
  SELECT f.tenant_id, 'supply_reply_file', f.id, f.id, r.supplier_id, coalesce(o.number, q.number, a.number), r.subject, 'business_letter', (r.received_at AT TIME ZONE 'Europe/Berlin')::date, NULL::date, false,
    f.file_name, f.mime_type, f.size_bytes, f.sha256, f.scan_status, f.storage, f.storage_key, NULL::text,
    CASE WHEN o.id IS NOT NULL THEN 'purchase_order' WHEN q.id IS NOT NULL THEN 'supplier_inquiry' ELSE 'purchase_agreement' END, coalesce(o.id, q.id, a.id), coalesce(o.number, q.number, a.number),
    'purchase.read', NULL::text, '{}'::text[], '', coalesce(nullif(r.from_name, ''), r.from_address), f.created_at, ARRAY[coalesce(o.id, q.id, a.id)]
  FROM supply_reply_file f JOIN supply_reply r ON r.id = f.reply_id AND r.tenant_id = f.tenant_id
  LEFT JOIN purchase_order o ON o.id = r.order_id AND o.tenant_id = r.tenant_id
  LEFT JOIN supplier_inquiry_supplier i ON i.id = r.invitation_id AND i.tenant_id = r.tenant_id LEFT JOIN supplier_inquiry q ON q.id = i.inquiry_id AND q.tenant_id = i.tenant_id
  LEFT JOIN purchase_agreement a ON a.id = r.agreement_id AND a.tenant_id = r.tenant_id$view$;
END $$;
