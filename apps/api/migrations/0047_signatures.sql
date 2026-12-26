-- Unterschrift auf Angeboten und Kostenvoranschlägen: per Link aus der Ferne, vor Ort am Gerät oder im Portal.
-- Einfache elektronische Signatur; das unterschriebene Dokument bleibt unverändert, der Nachweis kommt dazu.
CREATE TABLE signature_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  estimate_id uuid,
  quote_id uuid,
  -- Prüfsumme des PDF, um dessen Unterschrift gebeten wird
  document_sha256 text NOT NULL CHECK (document_sha256 ~ '^[0-9a-f]{64}$'),
  -- Der Link selbst wird nie gespeichert
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  recipient_name text NOT NULL CHECK (length(trim(recipient_name)) BETWEEN 1 AND 200),
  recipient_email text NOT NULL DEFAULT '' CHECK (length(recipient_email) <= 254),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'signed', 'declined', 'withdrawn')),
  expires_at timestamptz NOT NULL,
  opened_at timestamptz,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (num_nonnulls(estimate_id, quote_id) = 1),
  FOREIGN KEY (tenant_id, estimate_id) REFERENCES repair_estimate (tenant_id, id),
  FOREIGN KEY (tenant_id, quote_id) REFERENCES sales_document (tenant_id, id)
);
CREATE UNIQUE INDEX signature_request_estimate_open ON signature_request (tenant_id, estimate_id) WHERE status = 'open' AND estimate_id IS NOT NULL;
CREATE UNIQUE INDEX signature_request_quote_open ON signature_request (tenant_id, quote_id) WHERE status = 'open' AND quote_id IS NOT NULL;

CREATE TABLE signature_proof (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  estimate_id uuid,
  quote_id uuid,
  request_id uuid,
  channel text NOT NULL CHECK (channel IN ('link', 'onsite', 'portal')),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  number text NOT NULL,
  document_sha256 text NOT NULL CHECK (document_sha256 ~ '^[0-9a-f]{64}$'),
  signature bytea NOT NULL CHECK (octet_length(signature) <= 300000),
  -- Dokument mit eingesetzter Unterschrift und Nachweisseite
  file bytea NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, estimate_id),
  UNIQUE (tenant_id, quote_id),
  CHECK (num_nonnulls(estimate_id, quote_id) = 1),
  CHECK ((channel = 'link') = (request_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, estimate_id) REFERENCES repair_estimate (tenant_id, id),
  FOREIGN KEY (tenant_id, quote_id) REFERENCES sales_document (tenant_id, id),
  FOREIGN KEY (tenant_id, request_id) REFERENCES signature_request (tenant_id, id)
);

ALTER TABLE repair_estimate_decision DROP CONSTRAINT repair_estimate_decision_channel_check, ADD CONSTRAINT repair_estimate_decision_channel_check CHECK (channel IN ('portal', 'onsite', 'phone', 'written', 'link'));
ALTER TABLE quote_decision DROP CONSTRAINT quote_decision_channel_check, ADD CONSTRAINT quote_decision_channel_check CHECK (channel IN ('portal', 'phone', 'email', 'letter', 'on_site', 'link'));
-- RMA-Begleitschein beim Versand, Leihschein bei der Ausgabe
ALTER TABLE repair_paper DROP CONSTRAINT repair_paper_kind_check, ADD CONSTRAINT repair_paper_kind_check CHECK (kind IN ('intake', 'estimate', 'report', 'maintenance', 'rma', 'loan'));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['signature_request', 'signature_proof'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
    EXECUTE format('CREATE TRIGGER %I_stamp BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION stamp_creator()', t, t);
  END LOOP;
END $$;
CREATE TRIGGER signature_request_touch BEFORE UPDATE ON signature_request FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER signature_request_audit AFTER INSERT OR UPDATE OR DELETE ON signature_request FOR EACH ROW EXECUTE FUNCTION audit_row('token_hash');
CREATE TRIGGER signature_proof_audit AFTER INSERT ON signature_proof FOR EACH ROW EXECUTE FUNCTION audit_row('signature', 'file');
CREATE TRIGGER signature_proof_immutable BEFORE UPDATE OR DELETE ON signature_proof FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER signature_proof_no_truncate BEFORE TRUNCATE ON signature_proof FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
GRANT SELECT, INSERT, UPDATE ON signature_request TO nexora_app;
GRANT SELECT, INSERT ON signature_proof TO nexora_app;

-- Mandant zu einem Link; mehr verrät die Funktion nicht
CREATE FUNCTION signature_link_tenant(p_hash text) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT tenant_id FROM signature_request WHERE token_hash = p_hash $$;
REVOKE EXECUTE ON FUNCTION signature_link_tenant(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION signature_link_tenant(text) TO nexora_app;
