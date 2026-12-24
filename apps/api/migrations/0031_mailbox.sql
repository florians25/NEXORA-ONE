-- Postfach mit OAuth 2 (Microsoft 365, Google) und Auswertung unzustellbarer Nachrichten (RFC 3464).

ALTER TABLE mail_settings ADD COLUMN auth_method text NOT NULL DEFAULT 'password' CHECK (auth_method IN ('password', 'oauth'));

-- ── Anmeldung beim Mailanbieter: Angaben der Firma ──
CREATE TABLE mail_oauth (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES tenant,
  provider text NOT NULL CHECK (provider IN ('microsoft', 'google')),
  -- Verzeichnis-ID oder bestätigte Domäne bei Microsoft; Google kennt keines
  directory text NOT NULL DEFAULT '',
  client_id text NOT NULL CHECK (client_id <> ''),
  client_secret text NOT NULL, -- AES-256-GCM durch die Anwendung
  account text NOT NULL CHECK (account <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  CHECK ((provider = 'microsoft') = (directory <> ''))
);

-- Zustand der Verbindung, getrennt von den Angaben, damit eine Erneuerung deren Version nicht ändert.
-- Die Zeile ist zugleich die Sperre: Wer erneuert, hält sie mit FOR UPDATE.
CREATE TABLE mail_oauth_token (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES mail_oauth (tenant_id),
  status text NOT NULL DEFAULT 'disconnected' CHECK (status IN ('disconnected', 'connected', 'reauth')),
  -- nur der Fehlerschlüssel des Anbieters, nie dessen Beschreibung
  error text NOT NULL DEFAULT '',
  -- Eine Datenbankkopie unter anderer Adresse benutzt die Token nicht
  bound_origin text NOT NULL DEFAULT '',
  refresh_token text,
  access_token text,
  access_expires_at timestamptz,
  connected_by uuid,
  connected_at timestamptz,
  smtp_verified_at timestamptz,
  imap_verified_at timestamptz,
  -- laufende Anmeldung, höchstens eine je Mandant
  flow_state text,
  flow_browser text,
  flow_verifier text,
  flow_user uuid,
  flow_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  CHECK (status <> 'connected' OR refresh_token IS NOT NULL),
  FOREIGN KEY (tenant_id, connected_by) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, flow_user) REFERENCES membership (tenant_id, user_id)
);

-- ── Rückläufer ──
ALTER TABLE mail_outbound
  ADD COLUMN bounce text NOT NULL DEFAULT '' CHECK (bounce IN ('', 'delayed', 'failed', 'address')),
  ADD COLUMN bounce_code text NOT NULL DEFAULT '',
  ADD COLUMN bounce_text text NOT NULL DEFAULT '',
  ADD COLUMN bounced_at timestamptz;
CREATE INDEX mail_outbound_ref_idx ON mail_outbound (tenant_id, message_ref);

-- Dauerhaft unzustellbare Adressen. Gilt für die Adresse, gleich bei welchem Ansprechpartner sie steht.
CREATE TABLE mail_undeliverable (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  address text NOT NULL CHECK (address = lower(address) AND address <> ''),
  code text NOT NULL DEFAULT '',
  -- leer, sobald die Löschfrist des Postausgangs die Nachricht entfernt hat; die Kennzeichnung bleibt
  outbound_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, address),
  FOREIGN KEY (tenant_id, outbound_id) REFERENCES mail_outbound (tenant_id, id) ON DELETE SET NULL (outbound_id)
);
CREATE INDEX mail_undeliverable_outbound_idx ON mail_undeliverable (tenant_id, outbound_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['mail_oauth', 'mail_oauth_token'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['mail_oauth', 'mail_oauth_token', 'mail_undeliverable'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
-- Geheimnisse und Token erscheinen nie im Protokoll, auch nicht verschlüsselt
CREATE TRIGGER mail_oauth_audit AFTER INSERT OR UPDATE ON mail_oauth FOR EACH ROW EXECUTE FUNCTION audit_row('client_secret');
CREATE TRIGGER mail_oauth_token_audit AFTER UPDATE ON mail_oauth_token FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status OR OLD.connected_at IS DISTINCT FROM NEW.connected_at)
  EXECUTE FUNCTION audit_row('refresh_token', 'access_token', 'access_expires_at', 'flow_state', 'flow_browser', 'flow_verifier', 'flow_user', 'flow_expires_at', 'bound_origin');
-- Die Meldung des fremden Servers kann Adressen und Namen enthalten und bleibt aus dem unveränderlichen Protokoll
DROP TRIGGER mail_outbound_audit ON mail_outbound;
CREATE TRIGGER mail_outbound_audit AFTER INSERT OR UPDATE ON mail_outbound FOR EACH ROW
  EXECUTE FUNCTION audit_row('subject', 'body', 'sealed_body', 'event_key', 'message_ref', 'reply_to', 'thread_refs', 'recipient_name', 'bounce_text');
CREATE TRIGGER mail_undeliverable_audit AFTER INSERT OR UPDATE OR DELETE ON mail_undeliverable FOR EACH ROW EXECUTE FUNCTION audit_row();

GRANT SELECT, INSERT, UPDATE ON mail_oauth, mail_oauth_token TO nexora_app;
GRANT SELECT, INSERT, DELETE ON mail_undeliverable TO nexora_app;
