-- Kasse: gewährter Rabatt je Position und der Bon zum Mitnehmen aufs Handy (QR-Code auf der Kundenanzeige).

-- Nachlass an der Kasse mit Steuer; der Betrag der Position ist schon verringert
ALTER TABLE cash_receipt_line ADD COLUMN discount numeric(14,2) NOT NULL DEFAULT 0 CHECK (discount >= 0);
ALTER TABLE cash_register ADD COLUMN receipt_download boolean NOT NULL DEFAULT true;

-- Link zum Bon. Gespeichert ist nur die Prüfsumme; das Geheimnis leitet der Server ab und zeigt es bei Bedarf erneut.
CREATE TABLE cash_receipt_link (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  receipt_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  expires_at timestamptz NOT NULL,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, receipt_id),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES cash_receipt (tenant_id, id)
);
CREATE TRIGGER cash_receipt_link_immutable BEFORE UPDATE OR DELETE ON cash_receipt_link FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER cash_receipt_link_no_truncate BEFORE TRUNCATE ON cash_receipt_link FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
CREATE TRIGGER cash_receipt_link_stamp BEFORE INSERT ON cash_receipt_link FOR EACH ROW EXECUTE FUNCTION stamp_creator();
CREATE TRIGGER cash_receipt_link_audit AFTER INSERT ON cash_receipt_link FOR EACH ROW EXECUTE FUNCTION audit_row('token_hash');
ALTER TABLE cash_receipt_link ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_all ON cash_receipt_link USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT ON cash_receipt_link TO nexora_app;

CREATE FUNCTION cash_receipt_link_tenant(p_hash text) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT tenant_id FROM cash_receipt_link WHERE token_hash = p_hash AND expires_at > now() $$;
REVOKE EXECUTE ON FUNCTION cash_receipt_link_tenant(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cash_receipt_link_tenant(text) TO nexora_app;
