-- Sicherheit und Anmeldung: eigene Rollen, Pflicht zum zweiten Faktor, Passkeys, Firmenanmeldung (OpenID Connect),
-- angemeldete Geräte der App, bekannte Geräte, Funktionsschalter.
-- Tabellen ohne tenant_id gehören zur Identität einer Person oder sind kurzlebig (wie app_user und app_session aus 0001)
-- und sind nur im Anmeldekontext erreichbar.

-- ── Eigene Rollen ──
ALTER TABLE role
  ADD COLUMN name text NOT NULL DEFAULT '' CHECK (length(name) <= 100),
  ADD COLUMN description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  -- Standardrollen gehören dem Produkt: nur Migrationen ändern sie
  ADD COLUMN system boolean NOT NULL DEFAULT true,
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN version integer NOT NULL DEFAULT 1,
  ADD CONSTRAINT role_custom_name CHECK (system OR length(trim(name)) >= 1);
CREATE UNIQUE INDEX role_custom_name_key ON role (tenant_id, lower(name)) WHERE NOT system;
CREATE TRIGGER role_touch BEFORE UPDATE ON role FOR EACH ROW EXECUTE FUNCTION touch_row();
-- Zusätzlich zu den vorhandenen Regeln: die Anwendung kann Standardrollen weder anlegen noch ändern oder löschen
CREATE POLICY custom_only_insert ON role AS RESTRICTIVE FOR INSERT WITH CHECK (NOT system);
CREATE POLICY custom_only_update ON role AS RESTRICTIVE FOR UPDATE USING (NOT system) WITH CHECK (NOT system);
CREATE POLICY custom_only_delete ON role AS RESTRICTIVE FOR DELETE USING (NOT system);
GRANT INSERT, DELETE ON role TO nexora_app;
GRANT UPDATE (name, description, permissions) ON role TO nexora_app;

-- ── Regeln je Mandant ──
CREATE TABLE security_policy (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant UNIQUE,
  -- wer einen zweiten Faktor braucht; ab Werk niemand
  mfa_scope text NOT NULL DEFAULT 'off' CHECK (mfa_scope IN ('off', 'roles', 'internal', 'all')),
  mfa_grace_days smallint NOT NULL DEFAULT 14 CHECK (mfa_grace_days BETWEEN 0 AND 90),
  -- Beginn der Übergangsfrist; wird bei jeder Ausweitung neu gesetzt
  mfa_since timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (mfa_scope = 'off' OR mfa_since IS NOT NULL)
);
CREATE TABLE mfa_role (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  role_id uuid NOT NULL,
  UNIQUE (tenant_id, role_id),
  FOREIGN KEY (tenant_id, role_id) REFERENCES role (tenant_id, id) ON DELETE CASCADE
);
CREATE TABLE tenant_feature (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  -- Katalog mit Bedeutung und Vorgabe: apps/api/src/modules/security/features.ts
  key text NOT NULL CHECK (key ~ '^[a-z][a-z_]{1,40}$'),
  enabled boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, key)
);

-- ── Firmenanmeldung ──
CREATE TABLE sso_provider (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  kind text NOT NULL CHECK (kind IN ('entra', 'oidc')),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  -- Aussteller und Verzeichnis sind fest: ein Wechsel würde vorhandene Verknüpfungen einem fremden Anbieter anvertrauen
  issuer text NOT NULL CHECK (length(issuer) BETWEEN 8 AND 500),
  directory_id uuid,
  client_id text NOT NULL CHECK (length(client_id) BETWEEN 1 AND 200),
  client_secret text NOT NULL, -- AES-256-GCM-verschlüsselt durch die Anwendung
  trust_mfa boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  CHECK ((kind = 'entra') = (directory_id IS NOT NULL))
);
CREATE TABLE sso_domain (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  provider_id uuid NOT NULL,
  domain text NOT NULL CHECK (domain = lower(domain) AND length(domain) BETWEEN 3 AND 253),
  -- steht öffentlich im DNS, kein Geheimnis
  token text NOT NULL,
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, domain),
  FOREIGN KEY (tenant_id, provider_id) REFERENCES sso_provider (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX sso_domain_provider_idx ON sso_domain (tenant_id, provider_id);
-- Eine Domäne gehört höchstens einem Mandanten
CREATE UNIQUE INDEX sso_domain_confirmed_key ON sso_domain (domain) WHERE confirmed_at IS NOT NULL;
CREATE TABLE user_identity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  provider_id uuid NOT NULL,
  user_id uuid NOT NULL,
  -- unveränderliche Kennung beim Anbieter, nie die E-Mail-Adresse
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 255),
  email text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (provider_id, subject),
  UNIQUE (provider_id, user_id),
  FOREIGN KEY (tenant_id, provider_id) REFERENCES sso_provider (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id) ON DELETE CASCADE
);
CREATE INDEX user_identity_user_idx ON user_identity (tenant_id, user_id);
-- Laufender Umweg über den Anbieter, höchstens zehn Minuten; nur Hashwerte von state und Browserkennung
CREATE TABLE sso_flow (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id uuid NOT NULL REFERENCES sso_provider ON DELETE CASCADE,
  mode text NOT NULL CHECK (mode IN ('login', 'invite', 'link', 'confirm')),
  state_hash text NOT NULL UNIQUE,
  browser_hash text NOT NULL,
  nonce text NOT NULL,
  verifier text NOT NULL, -- verschlüsselt
  user_id uuid REFERENCES app_user ON DELETE CASCADE,
  session_id uuid REFERENCES app_session ON DELETE CASCADE,
  invite_hash text,
  -- Anbieter hat bestätigt, der zweite Faktor steht noch aus
  waiting boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL
);
CREATE INDEX sso_flow_expiry_idx ON sso_flow (expires_at);

-- ── Passkeys ──
CREATE TABLE passkey (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app_user ON DELETE CASCADE,
  credential_id text NOT NULL UNIQUE,
  public_key bytea NOT NULL,
  counter bigint NOT NULL DEFAULT 0,
  transports text[] NOT NULL DEFAULT '{}',
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  synced boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX passkey_user_idx ON passkey (user_id);
CREATE TABLE auth_challenge (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purpose text NOT NULL CHECK (purpose IN ('register', 'login', 'factor', 'confirm')),
  challenge text NOT NULL,
  user_id uuid REFERENCES app_user ON DELETE CASCADE,
  session_id uuid REFERENCES app_session ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX auth_challenge_expiry_idx ON auth_challenge (expires_at);

-- ── Bekannte Browser: Grundlage der Benachrichtigung bei einem neuen Gerät ──
CREATE TABLE known_device (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app_user ON DELETE CASCADE,
  token_hash text NOT NULL,
  -- Prüfsumme des Netzes statt der Adresse selbst
  network_hash text NOT NULL,
  user_agent text NOT NULL DEFAULT '',
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, token_hash)
);

-- ── Anmeldung der App (OAuth 2, Authorization Code mit PKCE) ──
CREATE TABLE app_grant (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES app_user ON DELETE CASCADE,
  membership_id uuid NOT NULL REFERENCES membership ON DELETE CASCADE,
  client_id text NOT NULL,
  device_name text NOT NULL DEFAULT '',
  mfa boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX app_grant_user_idx ON app_grant (user_id);
CREATE INDEX app_grant_membership_idx ON app_grant (membership_id);
-- Verbrauchte Token bleiben bis zum Ablauf stehen: ihre Wiederverwendung verrät einen Diebstahl
CREATE TABLE app_refresh (
  token_hash text PRIMARY KEY,
  grant_id uuid NOT NULL REFERENCES app_grant ON DELETE CASCADE,
  used_at timestamptz,
  expires_at timestamptz NOT NULL
);
CREATE INDEX app_refresh_grant_idx ON app_refresh (grant_id);
CREATE TABLE oauth_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id text NOT NULL,
  redirect_uri text NOT NULL,
  code_challenge text NOT NULL,
  state text NOT NULL,
  device_name text NOT NULL DEFAULT '',
  user_id uuid REFERENCES app_user ON DELETE CASCADE,
  membership_id uuid REFERENCES membership ON DELETE CASCADE,
  mfa boolean NOT NULL DEFAULT false,
  code_hash text UNIQUE,
  grant_id uuid REFERENCES app_grant ON DELETE CASCADE,
  used_at timestamptz,
  expires_at timestamptz NOT NULL
);
CREATE INDEX oauth_request_expiry_idx ON oauth_request (expires_at);

ALTER TABLE app_session
  ADD COLUMN method text NOT NULL DEFAULT 'password' CHECK (method IN ('password', 'passkey', 'sso', 'app')),
  -- in dieser Sitzung wurde ein zweiter Faktor geprüft
  ADD COLUMN mfa boolean NOT NULL DEFAULT false,
  -- letzte Bestätigung der Person; heikle Aktionen verlangen eine frische
  ADD COLUMN confirmed_at timestamptz,
  ADD COLUMN provider_id uuid REFERENCES sso_provider ON DELETE CASCADE,
  ADD COLUMN grant_id uuid REFERENCES app_grant ON DELETE CASCADE;
UPDATE app_session s SET confirmed_at = s.created_at, mfa = u.totp_enabled FROM app_user u WHERE u.id = s.user_id;
CREATE INDEX app_session_membership_idx ON app_session (membership_id);

-- Neues Passwort oder gesperrter Zugang beendet auch die App, gleich über welchen Weg die Änderung kommt
CREATE FUNCTION revoke_app_grants() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'app_user' THEN DELETE FROM app_grant WHERE user_id = NEW.id;
  ELSE DELETE FROM app_grant WHERE membership_id = NEW.id; END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER app_user_revoke AFTER UPDATE OF password_hash ON app_user FOR EACH ROW
  WHEN (OLD.password_hash IS DISTINCT FROM NEW.password_hash) EXECUTE FUNCTION revoke_app_grants();
CREATE TRIGGER membership_revoke AFTER UPDATE OF active ON membership FOR EACH ROW
  WHEN (OLD.active AND NOT NEW.active) EXECUTE FUNCTION revoke_app_grants();

-- ── Regeln für die Anmeldung ──
-- Bis wann ein Zugang einen zweiten Faktor braucht; NULL = keine Pflicht
CREATE FUNCTION mfa_deadline(p_membership uuid) RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT greatest(p.mfa_since, m.created_at) + make_interval(days => p.mfa_grace_days)
  FROM membership m JOIN security_policy p ON p.tenant_id = m.tenant_id
  WHERE m.id = p_membership AND (p.mfa_scope = 'all' OR (p.mfa_scope = 'internal' AND m.partner_id IS NULL)
    OR (p.mfa_scope = 'roles' AND EXISTS (SELECT 1 FROM membership_role x JOIN mfa_role r ON r.tenant_id = x.tenant_id AND r.role_id = x.role_id WHERE x.membership_id = m.id)))
$$;
CREATE FUNCTION has_second_factor(p_user uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce((SELECT totp_enabled FROM app_user WHERE id = p_user), false) OR EXISTS (SELECT 1 FROM passkey WHERE user_id = p_user)
$$;
REVOKE EXECUTE ON FUNCTION mfa_deadline(uuid), has_second_factor(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mfa_deadline(uuid), has_second_factor(uuid) TO nexora_app;

-- ── Änderungsstempel, Protokoll, Row Level Security ──
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['security_policy','tenant_feature','sso_provider','sso_domain'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['security_policy','mfa_role','tenant_feature','sso_domain'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['security_policy','mfa_role','tenant_feature','sso_provider','sso_domain','user_identity'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
    EXECUTE format('CREATE POLICY auth_scope ON %I USING (is_auth_scope())', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['sso_flow','passkey','auth_challenge','known_device','app_grant','app_refresh','oauth_request'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY auth_scope ON %I USING (is_auth_scope())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO nexora_app', t);
  END LOOP;
END $$;
-- Geheimnis und Kennung beim Anbieter erscheinen nie im Protokoll
CREATE TRIGGER sso_provider_audit AFTER INSERT OR UPDATE OR DELETE ON sso_provider FOR EACH ROW EXECUTE FUNCTION audit_row('client_secret');
CREATE TRIGGER user_identity_audit AFTER INSERT OR UPDATE OR DELETE ON user_identity FOR EACH ROW EXECUTE FUNCTION audit_row('subject', 'last_login_at');

GRANT SELECT, UPDATE ON security_policy TO nexora_app;
GRANT SELECT, INSERT, DELETE ON mfa_role TO nexora_app;
GRANT SELECT, INSERT, UPDATE ON tenant_feature TO nexora_app;
GRANT SELECT, INSERT, DELETE ON sso_provider TO nexora_app;
GRANT UPDATE (name, client_id, client_secret, trust_mfa, active) ON sso_provider TO nexora_app;
GRANT SELECT, INSERT, DELETE ON sso_domain, user_identity TO nexora_app;
GRANT UPDATE (confirmed_at) ON sso_domain TO nexora_app;
GRANT UPDATE (last_login_at, email) ON user_identity TO nexora_app;

-- ── Grundeinstellungen je Mandant; auch beim Anlegen neuer Mandanten aufgerufen ──
CREATE FUNCTION provision_security(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO security_policy (tenant_id) VALUES (p_tenant);
$$;
REVOKE EXECUTE ON FUNCTION provision_security(uuid) FROM PUBLIC;
SELECT provision_security(id) FROM tenant;

-- Neues Recht, entspricht packages/domain/src/permissions.ts
UPDATE role SET permissions = permissions || '{security.manage}'::text[] WHERE key = 'owner';
