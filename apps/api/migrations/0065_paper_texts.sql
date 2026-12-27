-- Eigene Texte je Belegart. Angebote und Aufträge übernehmen sie als änderbare Vorgabe, andere Belege drucken den Schlusstext.
CREATE TABLE paper_text (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  kind text NOT NULL CHECK (kind IN ('quote', 'estimate', 'order', 'delivery', 'return', 'purchase_order', 'supplier_inquiry', 'repair_intake', 'repair_estimate', 'repair_report', 'maintenance_report')),
  intro text NOT NULL DEFAULT '' CHECK (length(intro) <= 5000),
  closing text NOT NULL DEFAULT '' CHECK (length(closing) <= 5000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, kind),
  CHECK (intro = '' OR kind IN ('quote', 'estimate', 'order'))
);
CREATE TRIGGER paper_text_touch BEFORE UPDATE ON paper_text FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER paper_text_audit AFTER INSERT OR UPDATE OR DELETE ON paper_text FOR EACH ROW EXECUTE FUNCTION audit_row();
ALTER TABLE paper_text ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_only ON paper_text USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT, UPDATE ON paper_text TO nexora_app;
