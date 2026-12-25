-- Briefpapier je Mandant: Logo, Hausfarbe und Formularoptionen für alle gedruckten Belege.
-- Ohne Zeile gelten die Vorgaben. Festgeschriebene Belege ändern sich nicht, sie liegen als Datei vor.
CREATE TABLE letterhead (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES tenant,
  accent text NOT NULL DEFAULT '#1f3a5f' CHECK (accent ~ '^#[0-9a-f]{6}$'),
  fold_marks boolean NOT NULL DEFAULT true,
  signature_fields boolean NOT NULL DEFAULT true,
  logo bytea CHECK (octet_length(logo) BETWEEN 1 AND 1048576),
  logo_type text CHECK (logo_type IN ('image/png', 'image/jpeg')),
  -- steht anstelle der Bilddaten im Änderungsprotokoll
  logo_sha256 text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (num_nulls(logo, logo_type, logo_sha256) IN (0, 3)),
  CHECK (logo IS NULL OR logo_sha256 = encode(sha256(logo), 'hex'))
);
CREATE TRIGGER letterhead_touch BEFORE UPDATE ON letterhead FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER letterhead_audit AFTER INSERT OR UPDATE OR DELETE ON letterhead FOR EACH ROW EXECUTE FUNCTION audit_row('logo');
ALTER TABLE letterhead ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_only ON letterhead USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT, UPDATE ON letterhead TO nexora_app;
