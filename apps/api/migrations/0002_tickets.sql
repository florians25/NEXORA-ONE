-- Service Desk: gemeinsame Vorgangsbasis (task) mit fachlich getrennten Entitäten, Kommunikation und SLA-Uhr.

-- ── Audit: Spalten können ausgenommen werden (Trigger-Argumente), z. B. Nachrichtentexte ──
CREATE OR REPLACE FUNCTION audit_row() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  o jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) ELSE '{}' END;
  n jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) ELSE '{}' END;
  r jsonb := CASE WHEN TG_OP = 'DELETE' THEN o ELSE n END;
  diff jsonb;
BEGIN
  SELECT coalesce(jsonb_object_agg(k, jsonb_build_object('old', o -> k, 'new', n -> k)), '{}') INTO diff
  FROM (SELECT jsonb_object_keys(o || n) AS k) keys
  WHERE (o -> k) IS DISTINCT FROM (n -> k)
    AND k NOT IN ('id', 'tenant_id', 'created_at', 'updated_at', 'version')
    AND NOT k = ANY (coalesce(TG_ARGV, '{}')); -- ohne Argumente ist TG_ARGV NULL
  IF TG_OP = 'UPDATE' AND diff = '{}' THEN RETURN NULL; END IF;
  PERFORM write_audit(
    CASE WHEN TG_TABLE_NAME = 'tenant' THEN (r ->> 'id')::uuid ELSE (r ->> 'tenant_id')::uuid END,
    current_actor(), lower(TG_OP), TG_TABLE_NAME,
    coalesce(r ->> 'id', r ->> 'membership_id')::uuid,
    CASE WHEN TG_TABLE_NAME = 'business_partner' THEN (r ->> 'id')::uuid ELSE (r ->> 'partner_id')::uuid END,
    diff);
  RETURN NULL;
END $$;

-- ── Service Level ──
CREATE TABLE sla_policy (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  is_default boolean NOT NULL DEFAULT false,
  -- {"1": [["08:00","17:00"]], …}, 1 = Montag
  hours jsonb NOT NULL,
  observe_holidays boolean NOT NULL DEFAULT true,
  closed_days date[] NOT NULL DEFAULT '{}',
  -- Minuten Geschäftszeit je Priorität 1 bis 4
  response_minutes integer[] NOT NULL CHECK (array_length(response_minutes, 1) = 4 AND 0 < ALL (response_minutes)),
  resolution_minutes integer[] NOT NULL CHECK (array_length(resolution_minutes, 1) = 4 AND 0 < ALL (resolution_minutes)),
  -- Wartegründe, die die Lösungsfrist anhalten
  pause_reasons text[] NOT NULL DEFAULT '{customer,appointment}' CHECK (pause_reasons <@ ARRAY['customer', 'supplier', 'appointment']),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);
CREATE UNIQUE INDEX sla_policy_one_default ON sla_policy (tenant_id) WHERE is_default;

ALTER TABLE business_partner ADD COLUMN sla_policy_id uuid,
  ADD FOREIGN KEY (tenant_id, sla_policy_id) REFERENCES sla_policy (tenant_id, id);
CREATE INDEX business_partner_sla_idx ON business_partner (tenant_id, sla_policy_id);

CREATE TABLE ticket_category (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);

-- ── Vorgangsbasis ──
ALTER TABLE contact ADD UNIQUE (tenant_id, partner_id, id);

CREATE TABLE task (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  type text NOT NULL CHECK (type IN ('incident', 'request')),
  partner_id uuid NOT NULL,
  site_id uuid,
  contact_id uuid,
  category_id uuid,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  description text NOT NULL,
  status text NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'approval', 'in_progress', 'waiting', 'resolved', 'closed', 'rejected', 'cancelled')),
  wait_reason text CHECK (wait_reason IN ('customer', 'supplier', 'appointment')),
  impact smallint NOT NULL CHECK (impact BETWEEN 1 AND 3),
  urgency smallint NOT NULL CHECK (urgency BETWEEN 1 AND 3),
  priority smallint NOT NULL CHECK (priority BETWEEN 1 AND 4),
  assignee_id uuid,
  resolution text NOT NULL DEFAULT '',
  resolved_at timestamptz,
  closed_at timestamptz,
  -- Kunde hat zuletzt geschrieben und wartet auf Antwort
  unanswered boolean NOT NULL DEFAULT false,
  -- nächste laufende Frist; NULL, solange die Uhr steht. Einzelheiten in sla_clock
  due_at timestamptz,
  source text NOT NULL DEFAULT 'staff' CHECK (source IN ('staff', 'portal')),
  created_by uuid DEFAULT current_actor(),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, type),
  UNIQUE (tenant_id, partner_id, id),
  UNIQUE (tenant_id, number),
  CHECK ((status = 'waiting') = (wait_reason IS NOT NULL)),
  CHECK (type = 'request' OR status NOT IN ('approval', 'rejected')),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, site_id) REFERENCES site (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, contact_id) REFERENCES contact (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES ticket_category (tenant_id, id),
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX task_partner_idx ON task (tenant_id, partner_id, created_at DESC);
CREATE INDEX task_site_idx ON task (tenant_id, partner_id, site_id);
CREATE INDEX task_contact_idx ON task (tenant_id, partner_id, contact_id);
CREATE INDEX task_category_idx ON task (tenant_id, category_id);
CREATE INDEX task_assignee_idx ON task (tenant_id, assignee_id);
CREATE INDEX task_open_idx ON task (tenant_id, due_at) WHERE status NOT IN ('closed', 'rejected', 'cancelled');

-- Fachliche Erweiterungen: gleicher Schlüssel, Art über den Fremdschlüssel erzwungen
CREATE TABLE incident (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  partner_id uuid NOT NULL,
  type text NOT NULL DEFAULT 'incident' CHECK (type = 'incident'),
  -- interne Ursachenangabe, nie für Kunden
  cause text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, id, type) REFERENCES task (tenant_id, id, type),
  FOREIGN KEY (tenant_id, partner_id, id) REFERENCES task (tenant_id, partner_id, id)
);
CREATE TABLE service_request (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  partner_id uuid NOT NULL,
  type text NOT NULL DEFAULT 'request' CHECK (type = 'request'),
  approval text NOT NULL DEFAULT 'none' CHECK (approval IN ('none', 'pending', 'approved', 'rejected')),
  approval_by uuid,
  approval_by_name text NOT NULL DEFAULT '',
  approval_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, id, type) REFERENCES task (tenant_id, id, type),
  FOREIGN KEY (tenant_id, partner_id, id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, approval_by) REFERENCES membership (tenant_id, user_id)
);

-- Kommunikation: append-only
CREATE TABLE task_message (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  task_id uuid NOT NULL,
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'internal')),
  body text NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 10000),
  from_customer boolean NOT NULL DEFAULT false,
  author_id uuid,
  author_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id)
);
CREATE INDEX task_message_task_idx ON task_message (tenant_id, partner_id, task_id, seq);

-- Uhren je Ziel. Frist = Beginn + Ziel + angehaltene Geschäftszeit, stets aus gespeicherten Zeitpunkten berechnet.
CREATE TABLE sla_clock (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  task_id uuid NOT NULL,
  policy_id uuid NOT NULL,
  target text NOT NULL CHECK (target IN ('response', 'resolution')),
  target_minutes integer NOT NULL CHECK (target_minutes > 0),
  started_at timestamptz NOT NULL,
  paused_ms bigint NOT NULL DEFAULT 0 CHECK (paused_ms >= 0),
  paused_at timestamptz,
  stopped_at timestamptz,
  due_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, task_id, target),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, policy_id) REFERENCES sla_policy (tenant_id, id)
);
CREATE INDEX sla_clock_task_idx ON sla_clock (tenant_id, partner_id, task_id);
CREATE INDEX sla_clock_policy_idx ON sla_clock (tenant_id, policy_id);

-- Urheber und Herkunft setzt die Datenbank; Angaben des Aufrufers gelten nicht.
CREATE FUNCTION stamp_task() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  NEW.created_by := current_actor();
  NEW.created_by_name := coalesce((SELECT display_name FROM app_user WHERE id = current_actor()), 'System');
  NEW.source := CASE WHEN current_partner() IS NULL THEN 'staff' ELSE 'portal' END;
  NEW.unanswered := current_partner() IS NOT NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER task_stamp BEFORE INSERT ON task FOR EACH ROW EXECUTE FUNCTION stamp_task();
CREATE FUNCTION stamp_message() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  NEW.author_id := current_actor();
  NEW.author_name := coalesce((SELECT display_name FROM app_user WHERE id = current_actor()), 'System');
  -- Mitgliedschaft statt Sitzungskontext: gilt auch, wenn der Server im Auftrag eines Kunden intern weiterarbeitet
  NEW.from_customer := EXISTS (SELECT 1 FROM membership WHERE tenant_id = NEW.tenant_id AND user_id = current_actor() AND partner_id IS NOT NULL);
  RETURN NEW;
END $$;
CREATE TRIGGER task_message_stamp BEFORE INSERT ON task_message FOR EACH ROW EXECUTE FUNCTION stamp_message();
CREATE TRIGGER task_message_immutable BEFORE UPDATE OR DELETE ON task_message FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER task_message_no_truncate BEFORE TRUNCATE ON task_message FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- Zuständig sind nur interne, aktive Benutzer.
CREATE FUNCTION check_assignee() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.assignee_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM membership WHERE tenant_id = NEW.tenant_id AND user_id = NEW.assignee_id AND partner_id IS NULL AND active) THEN
    RAISE EXCEPTION 'assignee must be an active internal user' USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER task_assignee_insert BEFORE INSERT ON task FOR EACH ROW EXECUTE FUNCTION check_assignee();
CREATE TRIGGER task_assignee_update BEFORE UPDATE OF assignee_id ON task FOR EACH ROW
  WHEN (NEW.assignee_id IS DISTINCT FROM OLD.assignee_id) EXECUTE FUNCTION check_assignee();

-- Auswählbare Bearbeiter; security_invoker: es gelten die Zeilenrechte des Aufrufers
CREATE VIEW agent WITH (security_invoker = true) AS
  SELECT u.id, m.tenant_id, u.display_name, m.active
  FROM membership m JOIN app_user u ON u.id = m.user_id WHERE m.partner_id IS NULL;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['sla_policy','ticket_category','task','incident','service_request','sla_clock'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['sla_policy','ticket_category','task','incident','service_request','sla_clock','task_message'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
CREATE TRIGGER task_message_audit AFTER INSERT ON task_message FOR EACH ROW EXECUTE FUNCTION audit_row('body', 'seq');

-- Externe: eigene Vorgänge lesen und melden, öffentliche Nachrichten lesen und schreiben. Kein UPDATE, kein DELETE.
CREATE POLICY external_read ON task FOR SELECT USING (tenant_id = current_tenant() AND partner_id = current_partner());
CREATE POLICY external_create ON task FOR INSERT WITH CHECK (tenant_id = current_tenant() AND partner_id = current_partner() AND status = 'new' AND assignee_id IS NULL);
CREATE POLICY external_read ON service_request FOR SELECT USING (tenant_id = current_tenant() AND partner_id = current_partner());
CREATE POLICY external_read ON task_message FOR SELECT USING (tenant_id = current_tenant() AND partner_id = current_partner() AND visibility = 'public');
CREATE POLICY external_create ON task_message FOR INSERT WITH CHECK (tenant_id = current_tenant() AND partner_id = current_partner() AND visibility = 'public');

GRANT SELECT, INSERT, UPDATE ON sla_policy, ticket_category, task, incident, service_request, sla_clock TO nexora_app;
GRANT SELECT, INSERT ON task_message TO nexora_app;
GRANT SELECT ON agent TO nexora_app;

-- ── Grundeinstellungen je Mandant; auch beim Anlegen neuer Mandanten aufgerufen ──
CREATE FUNCTION provision_service_desk(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES
    (p_tenant, 'incident', 'INC-', 100001, 999999), (p_tenant, 'request', 'REQ-', 100001, 999999);
  INSERT INTO sla_policy (tenant_id, name, is_default, hours, response_minutes, resolution_minutes) VALUES
    (p_tenant, 'Standard', true,
     '{"1":[["08:00","17:00"]],"2":[["08:00","17:00"]],"3":[["08:00","17:00"]],"4":[["08:00","17:00"]],"5":[["08:00","17:00"]]}',
     '{30,60,240,480}', '{240,480,1440,2700}');
  INSERT INTO ticket_category (tenant_id, name)
    SELECT p_tenant, unnest(ARRAY['Arbeitsplatz', 'Server und Cloud', 'Netzwerk und Internet', 'E-Mail', 'Drucker', 'Software', 'Zugänge und Rechte', 'Sonstiges']);
$$;
REVOKE EXECUTE ON FUNCTION provision_service_desk(uuid) FROM PUBLIC;
SELECT provision_service_desk(id) FROM tenant;

-- Neue Rechte für bestehende Standardrollen
UPDATE role SET permissions = permissions || CASE
    WHEN key = 'owner' THEN '{ticket.read,ticket.create,ticket.write,ticket.approve,ticket.internal}'::text[]
    WHEN key IN ('service_desk', 'technician', 'dispatcher') THEN '{ticket.read,ticket.internal,ticket.create,ticket.write}'
    WHEN key = 'sales' THEN '{ticket.read,ticket.internal,ticket.create}'
    WHEN key IN ('purchasing', 'accounting', 'auditor') THEN '{ticket.read,ticket.internal}'
    WHEN key = 'customer_admin' THEN '{ticket.read,ticket.create,ticket.approve}'
    WHEN key = 'customer_contact' THEN '{ticket.read,ticket.create}'
    ELSE '{}' END;
