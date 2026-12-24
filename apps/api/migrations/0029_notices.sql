-- Benachrichtigungen über Termine, Reparaturen und Fristen des Inventars.
-- Aufträge entstehen per Trigger in der Transaktion der Änderung: wird sie zurückgerollt, wird nichts gemeldet.

-- ── Einstellungen des Mandanten ──
CREATE TABLE notice_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES tenant,
  -- Ereignisse, die Kunden nicht gemeldet werden; leer = alle
  disabled_events text[] NOT NULL DEFAULT '{}' CHECK (disabled_events <@ ARRAY['visit_planned','visit_confirmed','visit_moved','visit_cancelled','visit_reminder','repair_estimate','repair_ready','repair_returned']),
  -- So lange muss Ruhe sein, bevor eine Änderung gemeldet wird; mehrere Änderungen ergeben eine Nachricht
  settle_minutes integer NOT NULL DEFAULT 5 CHECK (settle_minutes BETWEEN 0 AND 60),
  reminder_hours integer NOT NULL DEFAULT 24 CHECK (reminder_hours BETWEEN 1 AND 168),
  replace_days integer NOT NULL DEFAULT 90 CHECK (replace_days BETWEEN 0 AND 365),
  lease_days integer NOT NULL DEFAULT 90 CHECK (lease_days BETWEEN 0 AND 365),
  warranty_days integer NOT NULL DEFAULT 30 CHECK (warranty_days BETWEEN 0 AND 365),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

-- ── Stand, den Kunde (ohne user_id) und Einsatzkräfte zuletzt kannten ──
-- Gemeldet wird nur der Unterschied dazu. Hin und zurück verschoben ergibt keine Nachricht.
ALTER TABLE appointment ADD CONSTRAINT appointment_tenant_id_key UNIQUE (tenant_id, id);
CREATE TABLE appointment_notice (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  appointment_id uuid NOT NULL,
  user_id uuid,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  confirmed boolean NOT NULL DEFAULT false,
  told_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CONSTRAINT appointment_notice_once UNIQUE NULLS NOT DISTINCT (tenant_id, appointment_id, user_id),
  FOREIGN KEY (tenant_id, appointment_id) REFERENCES appointment (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX appointment_notice_user_idx ON appointment_notice (tenant_id, user_id);

-- ── Je Gerät, Anlass und Datum genau eine Erinnerung ──
CREATE TABLE ci_reminder (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  ci_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('replace', 'lease', 'warranty')),
  due_on date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, ci_id, kind, due_on),
  FOREIGN KEY (tenant_id, ci_id) REFERENCES configuration_item (tenant_id, id) ON DELETE CASCADE
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notice_settings','appointment_notice'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['notice_settings','appointment_notice','ci_reminder'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
GRANT SELECT, UPDATE ON notice_settings TO nexora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON appointment_notice TO nexora_app;
GRANT SELECT, INSERT ON ci_reminder TO nexora_app;

CREATE FUNCTION provision_notices(p_tenant uuid) RETURNS void LANGUAGE sql AS $$ INSERT INTO notice_settings (tenant_id) VALUES (p_tenant) $$;
REVOKE EXECUTE ON FUNCTION provision_notices(uuid) FROM PUBLIC;
SELECT provision_notices(id) FROM tenant;

-- Bestehende Termine gelten als bekannt; sonst käme nach dem Einspielen zu jedem alten Termin eine Meldung oder zu seiner Absage keine
INSERT INTO appointment_notice (tenant_id, appointment_id, starts_at, ends_at, confirmed)
  SELECT tenant_id, id, starts_at, ends_at, customer_state = 'confirmed' FROM appointment WHERE status = 'planned' AND ends_at > now();
INSERT INTO appointment_notice (tenant_id, appointment_id, user_id, starts_at, ends_at)
  SELECT t.tenant_id, a.id, t.user_id, a.starts_at, a.ends_at FROM appointment_technician t JOIN appointment a ON a.id = t.appointment_id WHERE a.status = 'planned' AND a.ends_at > now();

-- ── Aufträge der Warteschlange ──
-- Eine Zeile je Vorgang. Eine weitere Änderung schiebt sie hinaus und nimmt einem laufenden Durchgang die Sperre:
-- er rollt zurück und der neuere Stand wird gemeldet.
CREATE FUNCTION queue_notice(p_tenant uuid, p_kind text, p_ref uuid, p_payload jsonb DEFAULT '{}') RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO job (tenant_id, kind, key, ref_id, payload, run_at)
    SELECT p_tenant, p_kind, p_kind || ':' || p_ref, p_ref, p_payload || jsonb_build_object('actor', current_actor()),
           now() + make_interval(mins => coalesce((SELECT settle_minutes FROM notice_settings WHERE tenant_id = p_tenant), 5))
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', attempts = 0, run_at = excluded.run_at, locked_until = NULL, lock_token = NULL, finished_at = NULL, last_error = '',
    payload = CASE WHEN job.status IN ('queued', 'running') THEN job.payload ELSE '{}' END || excluded.payload
$$;
REVOKE EXECUTE ON FUNCTION queue_notice(uuid, text, uuid, jsonb) FROM PUBLIC;

CREATE FUNCTION queue_visit_notice() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE detail jsonb := '{}';
BEGIN
  IF TG_TABLE_NAME = 'appointment_technician' THEN
    IF TG_OP = 'DELETE' THEN PERFORM queue_notice(OLD.tenant_id, 'visit.notice', OLD.appointment_id);
    ELSE PERFORM queue_notice(NEW.tenant_id, 'visit.notice', NEW.appointment_id); END IF;
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.customer_state, NEW.customer_at) IS DISTINCT FROM (OLD.customer_state, OLD.customer_at) THEN
    detail := jsonb_build_object('byCustomer', EXISTS (SELECT 1 FROM membership WHERE tenant_id = NEW.tenant_id AND user_id = current_actor() AND partner_id IS NOT NULL));
  END IF;
  PERFORM queue_notice(NEW.tenant_id, 'visit.notice', NEW.id, detail);
  RETURN NULL;
END $$;
CREATE TRIGGER appointment_notice_new AFTER INSERT ON appointment FOR EACH ROW EXECUTE FUNCTION queue_visit_notice();
CREATE TRIGGER appointment_notice_changed AFTER UPDATE ON appointment FOR EACH ROW
  WHEN ((OLD.starts_at, OLD.ends_at, OLD.status, OLD.customer_state, OLD.customer_at) IS DISTINCT FROM (NEW.starts_at, NEW.ends_at, NEW.status, NEW.customer_state, NEW.customer_at)) EXECUTE FUNCTION queue_visit_notice();
CREATE TRIGGER appointment_technician_notice AFTER INSERT OR DELETE ON appointment_technician FOR EACH ROW EXECUTE FUNCTION queue_visit_notice();

CREATE FUNCTION queue_repair_notice() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'repair_estimate' THEN PERFORM queue_notice(NEW.tenant_id, 'repair.estimate', NEW.order_id);
  ELSIF NEW.status = 'ready' THEN PERFORM queue_notice(NEW.tenant_id, 'repair.ready', NEW.id);
  ELSE PERFORM queue_notice(NEW.tenant_id, 'repair.returned', NEW.id); END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER repair_estimate_notice AFTER INSERT ON repair_estimate FOR EACH ROW EXECUTE FUNCTION queue_repair_notice();
CREATE TRIGGER repair_order_notice AFTER UPDATE OF status ON repair_order FOR EACH ROW
  WHEN (NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('ready', 'handed_over')) EXECUTE FUNCTION queue_repair_notice();

-- ── Zeitgesteuert ──
-- Der Vorlauf rechnet in Ortszeit: 24 Stunden vor 9 Uhr ist auch über die Zeitumstellung hinweg 9 Uhr am Vortag.
CREATE FUNCTION visit_remind_at(p_start timestamptz, p_hours integer, p_zone text) RETURNS timestamptz LANGUAGE sql STABLE AS
  $$ SELECT ((p_start AT TIME ZONE p_zone) - make_interval(hours => p_hours)) AT TIME ZONE p_zone $$;
CREATE FUNCTION schedule_notice_jobs() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO job (tenant_id, kind, key, ref_id, payload)
    SELECT a.tenant_id, 'visit.remind', 'visit.remind:' || a.id || ':' || floor(extract(epoch FROM a.starts_at)), a.id, jsonb_build_object('start', floor(extract(epoch FROM a.starts_at)))
    FROM appointment a JOIN notice_settings s ON s.tenant_id = a.tenant_id JOIN tenant n ON n.id = a.tenant_id
      JOIN appointment_notice k ON k.tenant_id = a.tenant_id AND k.appointment_id = a.id AND k.user_id IS NULL AND k.starts_at = a.starts_at
      CROSS JOIN LATERAL (SELECT visit_remind_at(a.starts_at, s.reminder_hours, n.time_zone) AS remind_at) r
    WHERE a.status = 'planned' AND a.starts_at > now() AND a.starts_at < now() + interval '8 days' AND NOT 'visit_reminder' = ANY (s.disabled_events)
      -- Wer erst danach vom Termin erfuhr, braucht keine zweite Nachricht
      AND r.remind_at <= now() AND k.told_at < r.remind_at
  ON CONFLICT (tenant_id, key) DO NOTHING;
  -- einmal je Kalendertag ab 6 Uhr Ortszeit
  INSERT INTO job (tenant_id, kind, key, max_attempts)
    SELECT n.id, 'inventory.remind', 'inventory.remind:' || (now() AT TIME ZONE n.time_zone)::date, 5 FROM tenant n WHERE extract(hour FROM now() AT TIME ZONE n.time_zone) >= 6
  ON CONFLICT (tenant_id, key) DO NOTHING;
END $$;
REVOKE EXECUTE ON FUNCTION schedule_notice_jobs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION schedule_notice_jobs() TO nexora_app;
