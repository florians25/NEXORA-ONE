-- Telefonannahme: Anrufe, Rückrufe und Wiedervorlagen, Schnellvorlagen und Beobachter am Ticket.

ALTER TABLE step_template ADD UNIQUE (tenant_id, id);

-- ── Schnellvorlagen: häufige Anliegen mit Leitfragen, Einstufung und üblicher Lösung ──
CREATE TABLE ticket_template (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  type text NOT NULL CHECK (type IN ('incident', 'request')),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  -- je Zeile eine Frage; die Antworten stehen später in der Beschreibung
  questions text NOT NULL DEFAULT '' CHECK (length(questions) <= 5000),
  solution text NOT NULL DEFAULT '' CHECK (length(solution) <= 10000),
  impact smallint NOT NULL DEFAULT 3 CHECK (impact BETWEEN 1 AND 3),
  urgency smallint NOT NULL DEFAULT 3 CHECK (urgency BETWEEN 1 AND 3),
  category_id uuid,
  queue_id uuid,
  step_template_id uuid,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id, category_id) REFERENCES ticket_category (tenant_id, id),
  FOREIGN KEY (tenant_id, queue_id) REFERENCES ticket_queue (tenant_id, id),
  FOREIGN KEY (tenant_id, step_template_id) REFERENCES step_template (tenant_id, id) ON DELETE SET NULL (step_template_id)
);

-- ── Anrufe: Verlauf je Kunde und Ticket. Keine Aufzeichnung, nur was die annehmende Person notiert ──
CREATE TABLE service_call (
  -- vom Aufrufer erzeugt: eine Wiederholung legt nichts doppelt an
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid,
  contact_id uuid,
  task_id uuid,
  user_id uuid DEFAULT current_actor(),
  user_name text NOT NULL DEFAULT '',
  direction text NOT NULL CHECK (direction IN ('in', 'out')),
  outcome text NOT NULL CHECK (outcome IN ('ticket', 'solved', 'note', 'follow_up', 'info', 'missed')),
  caller_number text NOT NULL DEFAULT '' CHECK (length(caller_number) <= 50),
  caller_name text NOT NULL DEFAULT '' CHECK (length(caller_name) <= 200),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 10000),
  started_at timestamptz NOT NULL,
  ended_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (ended_at >= started_at AND ended_at - started_at <= interval '12 hours'),
  CHECK (partner_id IS NOT NULL OR (contact_id IS NULL AND task_id IS NULL)),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, contact_id) REFERENCES contact (tenant_id, partner_id, id) ON DELETE SET NULL (contact_id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id)
);
CREATE INDEX service_call_day_idx ON service_call (tenant_id, started_at DESC);
CREATE INDEX service_call_partner_idx ON service_call (tenant_id, partner_id, started_at DESC);
CREATE INDEX service_call_contact_idx ON service_call (tenant_id, partner_id, contact_id);
CREATE INDEX service_call_task_idx ON service_call (tenant_id, partner_id, task_id) WHERE task_id IS NOT NULL;

-- ── Rückrufe und Wiedervorlagen ──
CREATE TABLE follow_up (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  kind text NOT NULL CHECK (kind IN ('callback', 'reminder')),
  partner_id uuid,
  contact_id uuid,
  task_id uuid,
  assignee_id uuid,
  subject text NOT NULL CHECK (length(trim(subject)) BETWEEN 1 AND 200),
  phone text NOT NULL DEFAULT '' CHECK (length(phone) <= 50),
  person text NOT NULL DEFAULT '' CHECK (length(person) <= 200),
  due_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
  -- vergebliche Versuche
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  result text NOT NULL DEFAULT '' CHECK (length(result) <= 5000),
  closed_at timestamptz,
  closed_by_name text NOT NULL DEFAULT '',
  notified_at timestamptz,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK ((status = 'open') = (closed_at IS NULL)),
  CHECK (kind <> 'callback' OR length(trim(phone)) > 0),
  CHECK (partner_id IS NOT NULL OR (contact_id IS NULL AND task_id IS NULL)),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, contact_id) REFERENCES contact (tenant_id, partner_id, id) ON DELETE SET NULL (contact_id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX follow_up_open_idx ON follow_up (tenant_id, due_at) WHERE status = 'open';
CREATE INDEX follow_up_partner_idx ON follow_up (tenant_id, partner_id, contact_id);
CREATE INDEX follow_up_task_idx ON follow_up (tenant_id, partner_id, task_id) WHERE task_id IS NOT NULL;
CREATE INDEX follow_up_assignee_idx ON follow_up (tenant_id, assignee_id);

-- ── Beobachter: erhalten Hinweise wie die zuständige Person, ohne zuständig zu sein ──
CREATE TABLE task_watcher (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  task_id uuid NOT NULL,
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, task_id, user_id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id) ON DELETE CASCADE
);
CREATE INDEX task_watcher_task_idx ON task_watcher (tenant_id, partner_id, task_id);
CREATE INDEX task_watcher_user_idx ON task_watcher (tenant_id, user_id);

CREATE TRIGGER service_call_stamp BEFORE INSERT ON service_call FOR EACH ROW EXECUTE FUNCTION stamp_itsm('user_name');
CREATE TRIGGER follow_up_stamp BEFORE INSERT ON follow_up FOR EACH ROW EXECUTE FUNCTION stamp_itsm('created_by_name');
CREATE TRIGGER ticket_template_touch BEFORE UPDATE ON ticket_template FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER follow_up_touch BEFORE UPDATE ON follow_up FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER ticket_template_audit AFTER INSERT OR UPDATE OR DELETE ON ticket_template FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER task_watcher_audit AFTER INSERT OR DELETE ON task_watcher FOR EACH ROW EXECUTE FUNCTION audit_row();
-- Rufnummern, Namen und Notizen bleiben dem Protokoll fern: es ist unveränderlich, Anrufe müssen löschbar sein
CREATE TRIGGER service_call_audit AFTER INSERT OR UPDATE OR DELETE ON service_call FOR EACH ROW EXECUTE FUNCTION audit_row('caller_number', 'caller_name', 'note');
CREATE TRIGGER follow_up_audit AFTER INSERT OR UPDATE OR DELETE ON follow_up FOR EACH ROW EXECUTE FUNCTION audit_row('phone', 'person', 'subject', 'result', 'notified_at');

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ticket_template', 'service_call', 'follow_up', 'task_watcher'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON ticket_template TO nexora_app;
-- Ändern nur zum Umhängen beim Zusammenführen und zum Anonymisieren; Löschen nur über die Frist
GRANT SELECT, INSERT, UPDATE ON service_call, follow_up TO nexora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON task_watcher TO nexora_app;

-- ── Suche nach Rufnummern, gleich wie sie geschrieben sind ──
CREATE FUNCTION phone_key(p text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT regexp_replace(regexp_replace(p, '[^0-9]', '', 'g'), '^(0049|49|0)', '') $$;
CREATE INDEX contact_phone_key_idx ON contact (tenant_id, phone_key(phone)) WHERE phone <> '';
CREATE INDEX contact_mobile_key_idx ON contact (tenant_id, phone_key(mobile)) WHERE mobile <> '';
CREATE INDEX business_partner_phone_key_idx ON business_partner (tenant_id, phone_key(phone)) WHERE phone <> '';

-- ── Eingangsweg Telefon: der Server setzt app.channel für die Dauer der Annahme ──
ALTER TABLE task DROP CONSTRAINT task_source_check, ADD CONSTRAINT task_source_check CHECK (source IN ('staff', 'portal', 'email', 'monitoring', 'phone'));
CREATE OR REPLACE FUNCTION stamp_task() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  NEW.created_by := current_actor();
  NEW.created_by_name := coalesce(event_source_name(), mail_sender(), (SELECT display_name FROM app_user WHERE id = current_actor()), 'System');
  NEW.source := CASE WHEN event_source_name() IS NOT NULL THEN 'monitoring' WHEN mail_sender() IS NOT NULL THEN 'email' WHEN current_partner() IS NOT NULL THEN 'portal'
    WHEN current_setting('app.channel', true) = 'phone' THEN 'phone' ELSE 'staff' END;
  NEW.unanswered := current_partner() IS NOT NULL OR mail_sender() IS NOT NULL;
  RETURN NEW;
END $$;

-- ── Fällige Rückrufe melden ──
CREATE FUNCTION schedule_desk_jobs() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO job (tenant_id, kind, key, max_attempts)
    SELECT DISTINCT f.tenant_id, 'desk.follow_up', 'desk.follow_up', 3 FROM follow_up f WHERE f.status = 'open' AND f.notified_at IS NULL AND f.due_at <= now()
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0
    WHERE job.status = 'done' OR (job.status IN ('failed', 'discarded') AND job.finished_at < now() - interval '1 hour')
$$;
REVOKE EXECUTE ON FUNCTION schedule_desk_jobs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION schedule_desk_jobs() TO nexora_app;

-- ── Löschfrist für Anrufe und erledigte Rückrufe ──
ALTER TABLE data_retention ADD COLUMN service_call_days integer CHECK (service_call_days BETWEEN 30 AND 3650);
GRANT UPDATE (service_call_days) ON data_retention TO nexora_app;
ALTER TABLE data_retention_run DROP CONSTRAINT data_retention_run_area_check,
  ADD CONSTRAINT data_retention_run_area_check CHECK (area IN ('mail_outbound', 'mail_inbound', 'notification', 'job', 'service_call'));
CREATE OR REPLACE FUNCTION retention_due(p_area text, p_before timestamptz) RETURNS TABLE (id uuid, created_at timestamptz) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  -- E-Mails mit Belegen, wartende und durch Löschsperren geschützte bleiben
  SELECT m.id, m.created_at FROM mail_outbound m
   WHERE p_area = 'mail_outbound' AND m.tenant_id = current_tenant() AND current_partner() IS NULL AND m.created_at < p_before
     AND m.status <> 'queued' AND m.sales_file_id IS NULL AND NOT EXISTS (SELECT 1 FROM mail_file f WHERE f.tenant_id = m.tenant_id AND f.mail_id = m.id)
     AND NOT doc_on_hold(m.tenant_id, NULL, m.partner_id, NULL)
  UNION ALL
  -- Unentschiedene Eingänge bleiben; übernommene erst, wenn das Ticket ebenso lange abgeschlossen ist (sie bestimmen die Empfänger von Antworten)
  SELECT i.id, i.created_at FROM mail_inbound i LEFT JOIN task t ON t.tenant_id = i.tenant_id AND t.id = i.task_id
   WHERE p_area = 'mail_inbound' AND i.tenant_id = current_tenant() AND current_partner() IS NULL AND i.created_at < p_before
     AND (i.status IN ('ignored', 'discarded') OR (i.status = 'accepted' AND (t.id IS NULL OR (t.status IN ('closed', 'rejected', 'cancelled') AND t.updated_at < p_before))))
     AND NOT doc_on_hold(i.tenant_id, NULL, i.partner_id, NULL)
  UNION ALL
  SELECT n.id, n.created_at FROM notification n
   WHERE p_area = 'notification' AND n.tenant_id = current_tenant() AND current_partner() IS NULL AND n.created_at < p_before
  UNION ALL
  SELECT j.id, j.finished_at FROM job j
   WHERE p_area = 'job' AND j.tenant_id = current_tenant() AND current_partner() IS NULL AND j.status IN ('done', 'discarded') AND j.finished_at < p_before
  UNION ALL
  -- Anrufe zu laufenden Tickets und offene Rückrufe bleiben
  SELECT s.id, s.created_at FROM service_call s LEFT JOIN task t ON t.tenant_id = s.tenant_id AND t.id = s.task_id
   WHERE p_area = 'service_call' AND s.tenant_id = current_tenant() AND current_partner() IS NULL AND s.created_at < p_before
     AND (t.id IS NULL OR t.status IN ('closed', 'rejected', 'cancelled')) AND NOT doc_on_hold(s.tenant_id, NULL, s.partner_id, NULL)
  UNION ALL
  SELECT f.id, f.closed_at FROM follow_up f
   WHERE p_area = 'service_call' AND f.tenant_id = current_tenant() AND current_partner() IS NULL AND f.closed_at < p_before AND NOT doc_on_hold(f.tenant_id, NULL, f.partner_id, NULL)
$$;
CREATE OR REPLACE FUNCTION apply_retention() RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  s data_retention;
  r record;
  ids uuid[];
  v_cutoff timestamptz;
  v_more boolean := false;
BEGIN
  IF current_tenant() IS NULL OR current_partner() IS NOT NULL THEN RAISE EXCEPTION 'tenant required' USING ERRCODE = 'insufficient_privilege'; END IF;
  SELECT * INTO s FROM data_retention WHERE tenant_id = current_tenant() FOR UPDATE;
  FOR r IN SELECT * FROM (VALUES ('mail_outbound', s.mail_outbound_days), ('mail_inbound', s.mail_inbound_days), ('notification', s.notification_days), ('job', s.job_days), ('service_call', s.service_call_days)) x (area, days)
    WHERE days IS NOT NULL LOOP
    v_cutoff := now() - make_interval(days => r.days);
    ids := ARRAY(SELECT d.id FROM retention_due(r.area, v_cutoff) d ORDER BY d.created_at LIMIT 5000);
    CONTINUE WHEN cardinality(ids) = 0;
    IF r.area = 'mail_outbound' THEN
      DELETE FROM mail_outbound WHERE tenant_id = current_tenant() AND id = ANY (ids);
    ELSIF r.area = 'mail_inbound' THEN
      -- Gespeicherte Originale gleich mit entfernen
      INSERT INTO job (tenant_id, kind, key, payload) SELECT tenant_id, 'file.remove', 'file.remove:' || raw_key, jsonb_build_object('storage', raw_storage, 'key', raw_key)
        FROM mail_inbound WHERE tenant_id = current_tenant() AND id = ANY (ids) AND raw_key IS NOT NULL ON CONFLICT (tenant_id, key) DO NOTHING;
      DELETE FROM mail_inbound WHERE tenant_id = current_tenant() AND id = ANY (ids);
    ELSIF r.area = 'notification' THEN
      DELETE FROM notification WHERE tenant_id = current_tenant() AND id = ANY (ids);
    ELSIF r.area = 'service_call' THEN
      DELETE FROM service_call WHERE tenant_id = current_tenant() AND id = ANY (ids);
      DELETE FROM follow_up WHERE tenant_id = current_tenant() AND id = ANY (ids);
    ELSE
      DELETE FROM job WHERE tenant_id = current_tenant() AND id = ANY (ids);
    END IF;
    INSERT INTO data_retention_run (tenant_id, area, days, cutoff, deleted) VALUES (current_tenant(), r.area, r.days, v_cutoff, cardinality(ids));
    v_more := v_more OR cardinality(ids) = 5000;
  END LOOP;
  RETURN v_more;
END $$;
CREATE OR REPLACE FUNCTION schedule_operations_jobs() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO job (tenant_id, kind, key, max_attempts)
    SELECT tenant_id, 'retention.apply', 'retention.apply', 3 FROM data_retention WHERE num_nonnulls(mail_outbound_days, mail_inbound_days, notification_days, job_days, service_call_days) > 0
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0
    WHERE job.status IN ('done', 'failed', 'discarded') AND job.finished_at < now() - interval '1 day'
$$;
