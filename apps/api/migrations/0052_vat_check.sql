-- Abfragen ausländischer USt-IdNrn. beim Bundeszentralamt für Steuern (eVatR). Jede Abfrage bleibt als Nachweis unverändert stehen, auch eine misslungene.
CREATE TABLE vat_check (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  own_vat_id text NOT NULL CHECK (own_vat_id ~ '^DE[0-9]{9}$'),
  vat_id text NOT NULL CHECK (vat_id ~ '^[A-Z]{2}[0-9A-Z+*]{2,12}$'),
  -- so gefragt
  name text NOT NULL,
  street text NOT NULL DEFAULT '',
  postal_code text NOT NULL DEFAULT '',
  city text NOT NULL DEFAULT '',
  -- valid gültig, differs gültig mit abweichenden Angaben, invalid ungültig, refused Anfrage abgelehnt, unavailable keine Auskunft
  result text NOT NULL CHECK (result IN ('valid', 'differs', 'invalid', 'refused', 'unavailable')),
  status_code text NOT NULL DEFAULT '' CHECK (length(status_code) <= 40),
  request_id text NOT NULL DEFAULT '' CHECK (length(request_id) <= 100),
  answered_at text NOT NULL DEFAULT '' CHECK (length(answered_at) <= 60),
  -- A stimmt überein, B weicht ab, C nicht gefragt, D vom Mitgliedstaat nicht mitgeteilt
  name_match text NOT NULL DEFAULT '' CHECK (name_match IN ('', 'A', 'B', 'C', 'D')),
  street_match text NOT NULL DEFAULT '' CHECK (street_match IN ('', 'A', 'B', 'C', 'D')),
  postal_code_match text NOT NULL DEFAULT '' CHECK (postal_code_match IN ('', 'A', 'B', 'C', 'D')),
  city_match text NOT NULL DEFAULT '' CHECK (city_match IN ('', 'A', 'B', 'C', 'D')),
  valid_from text NOT NULL DEFAULT '' CHECK (length(valid_from) <= 40),
  valid_to text NOT NULL DEFAULT '' CHECK (length(valid_to) <= 40),
  -- Antwort im Wortlaut
  answer text NOT NULL DEFAULT '' CHECK (length(answer) <= 10000),
  created_by uuid NOT NULL DEFAULT current_actor(),
  created_by_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX vat_check_partner_idx ON vat_check (tenant_id, partner_id, created_at DESC);
CREATE TRIGGER vat_check_immutable BEFORE UPDATE OR DELETE ON vat_check FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER vat_check_no_truncate BEFORE TRUNCATE ON vat_check FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
CREATE TRIGGER vat_check_audit AFTER INSERT ON vat_check FOR EACH ROW EXECUTE FUNCTION audit_row('answer');
ALTER TABLE vat_check ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_all ON vat_check USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT ON vat_check TO nexora_app;
