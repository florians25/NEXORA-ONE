-- CSV-Import: Protokoll je Lauf und Herkunft jedes angelegten Partners (Datei und Zeile). Nur anhängen.
CREATE TABLE import_run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  file_name text NOT NULL CHECK (length(file_name) <= 200),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  total_rows integer NOT NULL CHECK (total_rows >= 0),
  created_rows integer NOT NULL CHECK (created_rows >= 0),
  skipped_rows integer NOT NULL CHECK (skipped_rows >= 0),
  created_by uuid NOT NULL DEFAULT current_actor(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, sha256),
  FOREIGN KEY (tenant_id, created_by) REFERENCES membership (tenant_id, user_id)
);

CREATE TABLE import_row (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  run_id uuid NOT NULL,
  line integer NOT NULL CHECK (line > 1),
  partner_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, run_id, line),
  FOREIGN KEY (tenant_id, run_id) REFERENCES import_run (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id)
);
CREATE INDEX import_row_partner_idx ON import_row (tenant_id, partner_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['import_run','import_row'] LOOP
    EXECUTE format('CREATE TRIGGER %I_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t, t);
    EXECUTE format('CREATE TRIGGER %I_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_change()', t, t);
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT ON import_run, import_row TO nexora_app;
