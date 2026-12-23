-- Fundament: Mandanten, Identität, Rechte, Geschäftspartner, Audit.
-- Ausführung als Eigentümerrolle (nexora_owner). Die Laufzeitrolle nexora_app ist
-- weder Eigentümer noch Superuser, damit Row Level Security immer greift.

CREATE EXTENSION IF NOT EXISTS pg_trgm;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

-- ── Sitzungskontext (wird je Transaktion per set_config(..., true) gesetzt) ──
CREATE FUNCTION current_tenant() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;
CREATE FUNCTION current_actor() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;
-- Gesetzt für externe Benutzer: beschränkt sämtliche Zugriffe auf einen Geschäftspartner.
CREATE FUNCTION current_partner() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('app.partner_id', true), '')::uuid $$;
-- 'auth' nur im Anmeldemodul, bevor ein Mandant feststeht.
CREATE FUNCTION is_auth_scope() RETURNS boolean LANGUAGE sql STABLE AS
$$ SELECT coalesce(current_setting('app.scope', true), '') = 'auth' $$;

-- ── Mandant ──
CREATE TABLE tenant (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  legal_name text NOT NULL DEFAULT '',
  street text NOT NULL DEFAULT '',
  postal_code text NOT NULL DEFAULT '',
  city text NOT NULL DEFAULT '',
  country char(2) NOT NULL DEFAULT 'DE',
  federal_state text CHECK (federal_state ~ '^DE-[A-Z]{2}$'),
  email text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  vat_id text,
  tax_number text,
  currency char(3) NOT NULL DEFAULT 'EUR',
  time_zone text NOT NULL DEFAULT 'Europe/Berlin',
  fiscal_year_start_month smallint NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1
);

CREATE TABLE number_range (
  tenant_id uuid NOT NULL REFERENCES tenant,
  object text NOT NULL,
  prefix text NOT NULL DEFAULT '',
  next_value bigint NOT NULL,
  max_value bigint NOT NULL,
  PRIMARY KEY (tenant_id, object),
  CHECK (next_value <= max_value + 1)
);

-- ── Geschäftspartner ──
CREATE TABLE payment_term (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  code text NOT NULL,
  name text NOT NULL,
  net_days integer NOT NULL CHECK (net_days BETWEEN 0 AND 365),
  discount_days integer NOT NULL DEFAULT 0 CHECK (discount_days >= 0),
  discount_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_percent >= 0 AND discount_percent < 100),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  CHECK (discount_days <= net_days)
);

CREATE TABLE business_partner (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('company', 'person')),
  is_customer boolean NOT NULL DEFAULT false,
  is_supplier boolean NOT NULL DEFAULT false,
  is_prospect boolean NOT NULL DEFAULT false,
  customer_number text,
  supplier_number text,
  -- Anzeigename: Firma bzw. "Vorname Nachname"
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  name_addition text NOT NULL DEFAULT '',
  first_name text NOT NULL DEFAULT '',
  last_name text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  website text NOT NULL DEFAULT '',
  vat_id text,
  tax_number text,
  buyer_reference text,
  payment_term_id uuid,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'blocked', 'archived')),
  internal_note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  UNIQUE (tenant_id, customer_number),
  UNIQUE (tenant_id, supplier_number),
  FOREIGN KEY (tenant_id, payment_term_id) REFERENCES payment_term (tenant_id, id),
  CONSTRAINT partner_has_role CHECK (is_customer OR is_supplier OR is_prospect)
);
CREATE INDEX business_partner_name_idx ON business_partner (tenant_id, lower(name));
CREATE INDEX business_partner_trgm_idx ON business_partner USING gin (lower(name) gin_trgm_ops);
CREATE INDEX business_partner_term_idx ON business_partner (tenant_id, payment_term_id);

CREATE TABLE site (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  street text NOT NULL DEFAULT '',
  address_addition text NOT NULL DEFAULT '',
  postal_code text NOT NULL DEFAULT '',
  city text NOT NULL DEFAULT '',
  country char(2) NOT NULL DEFAULT 'DE',
  federal_state text CHECK (federal_state ~ '^DE-[A-Z]{2}$'),
  phone text NOT NULL DEFAULT '',
  access_note text NOT NULL DEFAULT '',
  is_billing boolean NOT NULL DEFAULT false,
  is_delivery boolean NOT NULL DEFAULT false,
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id)
);
CREATE UNIQUE INDEX site_one_primary ON site (tenant_id, partner_id) WHERE is_primary;
CREATE INDEX site_partner_idx ON site (tenant_id, partner_id);

CREATE TABLE contact (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  site_id uuid,
  salutation text NOT NULL DEFAULT '',
  first_name text NOT NULL DEFAULT '',
  last_name text NOT NULL CHECK (length(trim(last_name)) BETWEEN 1 AND 100),
  job_title text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  mobile text NOT NULL DEFAULT '',
  is_primary boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  -- Standort muss zum selben Geschäftspartner gehören
  FOREIGN KEY (tenant_id, partner_id, site_id) REFERENCES site (tenant_id, partner_id, id)
);
CREATE UNIQUE INDEX contact_one_primary ON contact (tenant_id, partner_id) WHERE is_primary;
CREATE INDEX contact_partner_idx ON contact (tenant_id, partner_id);
CREATE INDEX contact_site_idx ON contact (tenant_id, partner_id, site_id);

-- ── Identität und Rechte ──
CREATE TABLE app_user (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL CHECK (email = lower(email)),
  display_name text NOT NULL CHECK (length(trim(display_name)) BETWEEN 1 AND 200),
  password_hash text,
  totp_secret text,              -- AES-256-GCM-verschlüsselt durch die Anwendung
  totp_enabled boolean NOT NULL DEFAULT false,
  totp_last_step bigint NOT NULL DEFAULT 0,
  language text NOT NULL DEFAULT 'de' CHECK (language IN ('de', 'en')),
  theme text NOT NULL DEFAULT 'auto' CHECK (theme IN ('auto', 'light', 'dark')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (email)
);

CREATE TABLE recovery_code (
  user_id uuid NOT NULL REFERENCES app_user ON DELETE CASCADE,
  code_hash text NOT NULL,
  PRIMARY KEY (user_id, code_hash)
);

CREATE TABLE role (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  key text NOT NULL,
  external boolean NOT NULL DEFAULT false,
  permissions text[] NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, key)
);

CREATE TABLE membership (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL REFERENCES app_user,
  -- NULL = interner Benutzer; sonst externer Benutzer genau dieses Geschäftspartners
  partner_id uuid,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, user_id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id)
);
CREATE INDEX membership_user_idx ON membership (user_id);

CREATE TABLE membership_role (
  tenant_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  role_id uuid NOT NULL,
  PRIMARY KEY (membership_id, role_id),
  FOREIGN KEY (tenant_id, membership_id) REFERENCES membership (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, role_id) REFERENCES role (tenant_id, id)
);

-- Interne Rollen nur für interne, externe nur für externe Mitgliedschaften.
CREATE FUNCTION check_membership_role() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT external FROM role WHERE id = NEW.role_id)
     IS DISTINCT FROM (SELECT partner_id IS NOT NULL FROM membership WHERE id = NEW.membership_id) THEN
    RAISE EXCEPTION 'role audience mismatch' USING ERRCODE = 'check_violation', CONSTRAINT = 'role_audience';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER membership_role_audience BEFORE INSERT OR UPDATE ON membership_role
  FOR EACH ROW EXECUTE FUNCTION check_membership_role();
CREATE FUNCTION forbid_partner_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.partner_id IS DISTINCT FROM OLD.partner_id OR NEW.user_id <> OLD.user_id THEN
    RAISE EXCEPTION 'membership identity is immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER membership_immutable BEFORE UPDATE ON membership
  FOR EACH ROW EXECUTE FUNCTION forbid_partner_change();

CREATE TABLE app_session (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES app_user ON DELETE CASCADE,
  membership_id uuid NOT NULL REFERENCES membership ON DELETE CASCADE,
  user_agent text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX app_session_user_idx ON app_session (user_id);

-- Einmal-Links für Einladung und Passwort-Zurücksetzung
CREATE TABLE auth_token (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app_user ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenant,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE login_failure (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email text NOT NULL,
  ip text NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_failure_idx ON login_failure (email, at);

-- Favoriten und zuletzt geöffnete Objekte
CREATE TABLE user_object (
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL REFERENCES app_user ON DELETE CASCADE,
  partner_id uuid NOT NULL,
  favorite boolean NOT NULL DEFAULT false,
  opened_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, partner_id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id) ON DELETE CASCADE
);

-- ── Audit (append-only) ──
CREATE TABLE audit_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL REFERENCES tenant,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_id uuid,
  actor_name text NOT NULL DEFAULT '',
  action text NOT NULL,
  entity text NOT NULL,
  entity_id uuid,
  -- Zugehöriger Geschäftspartner für die Historie der Kundenakte
  partner_id uuid,
  changes jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_event_tenant_idx ON audit_event (tenant_id, seq DESC);
CREATE INDEX audit_event_partner_idx ON audit_event (tenant_id, partner_id, seq DESC);

CREATE FUNCTION forbid_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END $$;
CREATE TRIGGER audit_event_immutable BEFORE UPDATE OR DELETE ON audit_event
  FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER audit_event_no_truncate BEFORE TRUNCATE ON audit_event
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

CREATE FUNCTION write_audit(p_tenant uuid, p_actor uuid, p_action text, p_entity text,
                            p_id uuid, p_partner uuid, p_changes jsonb)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO audit_event (tenant_id, actor_id, actor_name, action, entity, entity_id, partner_id, changes)
  VALUES (p_tenant, p_actor, coalesce((SELECT display_name FROM app_user WHERE id = p_actor), 'System'),
          p_action, p_entity, p_id, p_partner, p_changes)
$$;

CREATE FUNCTION audit_row() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  o jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) ELSE '{}' END;
  n jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) ELSE '{}' END;
  r jsonb := CASE WHEN TG_OP = 'DELETE' THEN o ELSE n END;
  diff jsonb;
BEGIN
  SELECT coalesce(jsonb_object_agg(k, jsonb_build_object('old', o -> k, 'new', n -> k)), '{}') INTO diff
  FROM (SELECT jsonb_object_keys(o || n) AS k) keys
  WHERE (o -> k) IS DISTINCT FROM (n -> k)
    AND k NOT IN ('id', 'tenant_id', 'created_at', 'updated_at', 'version');
  IF TG_OP = 'UPDATE' AND diff = '{}' THEN RETURN NULL; END IF;
  PERFORM write_audit(
    CASE WHEN TG_TABLE_NAME = 'tenant' THEN (r ->> 'id')::uuid ELSE (r ->> 'tenant_id')::uuid END,
    current_actor(), lower(TG_OP), TG_TABLE_NAME,
    coalesce(r ->> 'id', r ->> 'membership_id')::uuid,
    CASE WHEN TG_TABLE_NAME = 'business_partner' THEN (r ->> 'id')::uuid ELSE (r ->> 'partner_id')::uuid END,
    diff);
  RETURN NULL;
END $$;

CREATE FUNCTION touch_row() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.version := OLD.version + 1;
  NEW.updated_at := now();
  NEW.created_at := OLD.created_at;
  RETURN NEW;
END $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant','payment_term','business_partner','site','contact','membership'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['tenant','payment_term','business_partner','site','contact','membership','membership_role','role'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
  END LOOP;
END $$;

-- ── Row Level Security ──
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tenant','number_range','payment_term','business_partner','site','contact','app_user',
    'recovery_code','role','membership','membership_role','app_session','auth_token','login_failure','user_object','audit_event'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
  -- Nur für interne Benutzer
  FOREACH t IN ARRAY ARRAY['number_range','payment_term','role','membership_role','membership','user_object','audit_event'] LOOP
    EXECUTE format('CREATE POLICY internal_only ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
  -- Intern voll, extern ausschließlich lesend auf den eigenen Partner
  FOREACH t IN ARRAY ARRAY['site','contact'] LOOP
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
    EXECUTE format('CREATE POLICY external_read ON %I FOR SELECT USING (tenant_id = current_tenant() AND partner_id = current_partner())', t);
  END LOOP;
END $$;
CREATE POLICY internal_all ON business_partner USING (tenant_id = current_tenant() AND current_partner() IS NULL);
CREATE POLICY external_read ON business_partner FOR SELECT USING (tenant_id = current_tenant() AND id = current_partner());

CREATE POLICY own_tenant_read ON tenant FOR SELECT USING (id = current_tenant() OR is_auth_scope());
CREATE POLICY own_tenant_write ON tenant FOR UPDATE USING (id = current_tenant() AND current_partner() IS NULL);

CREATE POLICY same_tenant ON app_user USING (
  current_partner() IS NULL AND EXISTS (
    SELECT 1 FROM membership m WHERE m.user_id = app_user.id AND m.tenant_id = current_tenant()));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['app_user','recovery_code','role','membership','membership_role','app_session','auth_token','login_failure'] LOOP
    EXECUTE format('CREATE POLICY auth_scope ON %I USING (is_auth_scope())', t);
  END LOOP;
END $$;

GRANT USAGE ON SCHEMA public TO nexora_app;
GRANT SELECT, UPDATE ON tenant, number_range TO nexora_app;
GRANT SELECT ON role, payment_term, audit_event TO nexora_app;
GRANT SELECT, INSERT, UPDATE ON business_partner, membership, app_user TO nexora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON site, contact, membership_role, app_session, auth_token,
  login_failure, recovery_code, user_object TO nexora_app;
