-- Belegeingang: Foto oder PDF ablegen, Werte daraus vorschlagen, buchen oder an eine Buchung hängen.
-- Die Datei bleibt unverändert; gelesene Werte sind Vorschläge und lösen nie selbst eine Buchung aus.

CREATE TABLE receipt (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  file_name text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 200),
  mime_type text NOT NULL CHECK (mime_type IN ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage text NOT NULL CHECK (storage IN ('local', 's3')),
  storage_key text NOT NULL,
  scan_status text NOT NULL CHECK (scan_status IN ('unscanned', 'pending', 'clean', 'infected')),
  scan_detail text NOT NULL DEFAULT '',
  -- empty: kein Text erkannt, failed: Datei nicht lesbar
  read_state text NOT NULL DEFAULT 'pending' CHECK (read_state IN ('pending', 'done', 'empty', 'failed')),
  direction text NOT NULL DEFAULT 'out' CHECK (direction IN ('in', 'out')),
  amount numeric(14,2) CHECK (amount > 0),
  receipt_date date,
  seller text NOT NULL DEFAULT '' CHECK (length(seller) <= 200),
  document_no text NOT NULL DEFAULT '' CHECK (length(document_no) <= 100),
  -- [{"rate": "19", "gross": "93.82"}]
  taxes jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(taxes) = 'array'),
  discarded_at timestamptz,
  discard_reason text NOT NULL DEFAULT '' CHECK (length(discard_reason) <= 1000),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  UNIQUE (tenant_id, sha256)
);
CREATE INDEX receipt_created_idx ON receipt (tenant_id, created_at DESC);

-- Bleibt auch nach einem Storno stehen: Die stornierte Buchung behält ihren Nachweis
CREATE TABLE receipt_entry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  receipt_id uuid NOT NULL,
  entry_id uuid NOT NULL,
  -- booked: aus dem Beleg gebucht, attached: nachträglich angehängt und wieder lösbar
  kind text NOT NULL CHECK (kind IN ('booked', 'attached')),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, receipt_id, entry_id),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES receipt (tenant_id, id),
  FOREIGN KEY (tenant_id, entry_id) REFERENCES journal_entry (tenant_id, id)
);
CREATE INDEX receipt_entry_entry_idx ON receipt_entry (tenant_id, entry_id);
CREATE FUNCTION guard_receipt_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.kind = 'booked' THEN RAISE EXCEPTION 'receipt is evidence of this entry' USING ERRCODE = 'NX201'; END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER receipt_entry_guard BEFORE DELETE ON receipt_entry FOR EACH ROW EXECUTE FUNCTION guard_receipt_entry();

CREATE TRIGGER receipt_touch BEFORE UPDATE ON receipt FOR EACH ROW EXECUTE FUNCTION touch_row();
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['receipt', 'receipt_entry'] LOOP
    EXECUTE format('CREATE TRIGGER %I_stamp BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION stamp_itsm(''created_by_name'')', t, t);
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row(''storage_key'')', t, t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
-- Datei und Nummer sind nach dem Ablegen fest
GRANT SELECT, INSERT ON receipt TO nexora_app;
GRANT UPDATE (scan_status, scan_detail, read_state, direction, amount, receipt_date, seller, document_no, taxes, discarded_at, discard_reason) ON receipt TO nexora_app;
GRANT SELECT, INSERT, DELETE ON receipt_entry TO nexora_app;

CREATE VIEW receipt_list WITH (security_invoker = true) AS
  SELECT r.*, CASE
      WHEN EXISTS (SELECT 1 FROM receipt_entry x WHERE x.tenant_id = r.tenant_id AND x.receipt_id = r.id AND NOT EXISTS (SELECT 1 FROM journal_entry z WHERE z.tenant_id = r.tenant_id AND z.reverses_id = x.entry_id)) THEN 'booked'
      WHEN r.discarded_at IS NOT NULL THEN 'discarded' ELSE 'open' END AS state
  FROM receipt r;
GRANT SELECT ON receipt_list TO nexora_app;

-- Belege erscheinen mit Frist, Sperre und Volltext in der Dokumentenablage
DO $$
BEGIN
  EXECUTE 'CREATE OR REPLACE VIEW doc_file WITH (security_invoker = true) AS ' || rtrim(trim(pg_get_viewdef('doc_file'::regclass)), ';') || $view$
  UNION ALL
  SELECT r.tenant_id, 'receipt', r.id, r.id, NULL::uuid, r.number, r.seller, 'accounting_record', coalesce(r.receipt_date, (r.created_at AT TIME ZONE 'Europe/Berlin')::date), NULL::date, false,
    r.file_name, r.mime_type, r.size_bytes, r.sha256, r.scan_status, r.storage, r.storage_key, NULL::text, 'receipt', r.id, r.number, 'finance.read', NULL::text, '{}'::text[], r.document_no, r.created_by_name, r.created_at,
    ARRAY[r.id] || ARRAY(SELECT x.entry_id FROM receipt_entry x WHERE x.tenant_id = r.tenant_id AND x.receipt_id = r.id)
  FROM receipt r$view$;
END $$;

CREATE FUNCTION provision_receipts(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES (p_tenant, 'receipt', 'BL-', 100001, 999999);
$$;
REVOKE EXECUTE ON FUNCTION provision_receipts(uuid) FROM PUBLIC;
SELECT provision_receipts(id) FROM tenant;
