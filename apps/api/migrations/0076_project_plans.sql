-- Projektpläne: festgehaltene Planstände zum Vergleich und Import aus einer Datei

-- ── Planstand (Basisplan), nach dem Festhalten unveränderlich ──
CREATE TABLE project_baseline (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  project_id uuid NOT NULL,
  number integer NOT NULL CHECK (number > 0),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  -- errechnetes und zugesagtes Ende zu diesem Zeitpunkt
  planned_end date,
  due_date date,
  -- Vorgänge als Abzug: der Vergleich nennt auch, was inzwischen gelöscht ist
  items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, project_id, number),
  FOREIGN KEY (tenant_id, project_id) REFERENCES project (tenant_id, id)
);
-- ── Woher importierte Vorgänge stammen ──
CREATE TABLE project_plan_import (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  project_id uuid NOT NULL,
  file_name text NOT NULL,
  sha256 text NOT NULL,
  rows integer NOT NULL CHECK (rows > 0),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES project (tenant_id, id)
);
CREATE INDEX project_plan_import_file_idx ON project_plan_import (tenant_id, project_id, sha256);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['project_baseline', 'project_plan_import'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
    EXECUTE format('CREATE TRIGGER %I_stamp BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION stamp_creator()', t, t);
    EXECUTE format('CREATE TRIGGER %I_open BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION guard_project_open()', t, t);
    EXECUTE format('CREATE TRIGGER %I_final BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t, t);
    EXECUTE format('GRANT SELECT, INSERT ON %I TO nexora_app', t);
  END LOOP;
END $$;
CREATE TRIGGER project_baseline_audit AFTER INSERT ON project_baseline FOR EACH ROW EXECUTE FUNCTION audit_row('items');
CREATE TRIGGER project_plan_import_audit AFTER INSERT ON project_plan_import FOR EACH ROW EXECUTE FUNCTION audit_row();
