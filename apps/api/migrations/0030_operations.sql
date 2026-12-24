-- Betrieb: Störungen und Entwarnungen, Lebenszeichen des Hintergrunddienstes, Löschfristen je Mandant,
-- Wiederholung von Personenlöschungen nach dem Einspielen einer Sicherung.

-- ── Lebenszeichen ──
-- Eine Zeile für die ganze Installation, ohne Mandantenbezug
CREATE TABLE worker_pulse (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO worker_pulse DEFAULT VALUES;
-- Kein Mandantenbezug, deshalb für alle sichtbar
ALTER TABLE worker_pulse ENABLE ROW LEVEL SECURITY;
CREATE POLICY everyone ON worker_pulse USING (true);
GRANT SELECT, UPDATE (at) ON worker_pulse TO nexora_app;

-- ── Störungen ──
-- Je Störung eine Zeile vom Auftreten bis zur Entwarnung. notified_at bleibt leer, solange die Karenzzeit läuft.
CREATE TABLE system_alert (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  kind text NOT NULL CHECK (kind IN ('backup', 'offsite', 'watch', 'worker', 'jobs', 'mail', 'disk')),
  -- Unterscheidung innerhalb der Art, z. B. die Aufgabenart
  subject text NOT NULL DEFAULT '',
  detail jsonb NOT NULL DEFAULT '{}',
  since timestamptz NOT NULL DEFAULT now(),
  notified_at timestamptz,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX system_alert_open_idx ON system_alert (tenant_id, kind, subject) WHERE resolved_at IS NULL;
CREATE INDEX system_alert_list_idx ON system_alert (tenant_id, since DESC);

-- Was in den Aufgaben eines Mandanten klemmt. Ohne Mandant (Betriebsüberwachung) nur Summen über alle.
-- Endgültig gescheiterte Aufgaben zählen. n = 0 heißt: nach einem Fehler läuft ein neuer Versuch; eine offene Störung bleibt dann offen, eine neue entsteht nicht.
CREATE FUNCTION system_problems() RETURNS TABLE (kind text, subject text, n integer) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT 'jobs', j.kind, (count(*) FILTER (WHERE j.status = 'failed' OR j.finished_at IS NOT NULL))::int FROM job j
   WHERE (current_tenant() IS NULL OR j.tenant_id = current_tenant()) AND current_partner() IS NULL
     AND (j.status = 'failed' OR (j.status IN ('queued', 'running') AND j.last_error <> ''))
   GROUP BY j.kind
  UNION ALL
  -- Mailserver nicht erreichbar: wiederholt gescheitert und seither nichts versendet
  SELECT 'mail', '', count(*)::int FROM job j
   WHERE (current_tenant() IS NULL OR j.tenant_id = current_tenant()) AND current_partner() IS NULL
     AND j.kind = 'mail.send' AND j.status IN ('queued', 'running') AND j.attempts >= 2 AND j.last_error <> ''
     AND j.updated_at > coalesce((SELECT max(m.sent_at) FROM mail_outbound m WHERE m.tenant_id = j.tenant_id), '-infinity')
  HAVING count(*) > 0
$$;
CREATE FUNCTION system_tenants() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT id FROM tenant $$;

-- ── Löschfristen ──
-- NULL heißt: nichts löschen. Vorgabe für alle Mandanten, bis der Inhaber eine Frist setzt.
CREATE TABLE data_retention (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES tenant,
  mail_outbound_days integer CHECK (mail_outbound_days BETWEEN 90 AND 3650),
  mail_inbound_days integer CHECK (mail_inbound_days BETWEEN 30 AND 3650),
  notification_days integer CHECK (notification_days BETWEEN 90 AND 3650),
  job_days integer CHECK (job_days BETWEEN 14 AND 3650),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1
);
-- Nachweis: wann wie viel gelöscht wurde, ohne Inhalte
CREATE TABLE data_retention_run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  area text NOT NULL CHECK (area IN ('mail_outbound', 'mail_inbound', 'notification', 'job')),
  days integer NOT NULL,
  cutoff timestamptz NOT NULL,
  deleted integer NOT NULL CHECK (deleted > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX data_retention_run_idx ON data_retention_run (tenant_id, created_at DESC);

-- Was eine Frist erfasst. Vorschau und Löschung verwenden dieselbe Bedingung.
CREATE FUNCTION retention_due(p_area text, p_before timestamptz) RETURNS TABLE (id uuid, created_at timestamptz) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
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
$$;

-- Löscht nur nach den gespeicherten Fristen; der Aufrufer kann keine eigenen vorgeben. Höchstens 5000 je Bereich und Aufruf; true heißt: es ist noch mehr fällig.
CREATE FUNCTION apply_retention() RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  s data_retention;
  r record;
  ids uuid[];
  v_cutoff timestamptz;
  v_more boolean := false;
BEGIN
  IF current_tenant() IS NULL OR current_partner() IS NOT NULL THEN RAISE EXCEPTION 'tenant required' USING ERRCODE = 'insufficient_privilege'; END IF;
  SELECT * INTO s FROM data_retention WHERE tenant_id = current_tenant() FOR UPDATE;
  FOR r IN SELECT * FROM (VALUES ('mail_outbound', s.mail_outbound_days), ('mail_inbound', s.mail_inbound_days), ('notification', s.notification_days), ('job', s.job_days)) x (area, days) WHERE days IS NOT NULL LOOP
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
    ELSE
      DELETE FROM job WHERE tenant_id = current_tenant() AND id = ANY (ids);
    END IF;
    INSERT INTO data_retention_run (tenant_id, area, days, cutoff, deleted) VALUES (current_tenant(), r.area, r.days, v_cutoff, cardinality(ids));
    v_more := v_more OR cardinality(ids) = 5000;
  END LOOP;
  RETURN v_more;
END $$;

-- Wie 0005, aber ohne die bisher fest eingebaute Löschung (Aufgaben nach 14, Benachrichtigungen nach 180 Tagen)
CREATE OR REPLACE FUNCTION schedule_jobs() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO job (tenant_id, kind, key, max_attempts)
    SELECT DISTINCT k.tenant_id, 'escalation', 'escalation', 3 FROM sla_clock k
      JOIN escalation_step s ON s.tenant_id = k.tenant_id AND s.target = k.target AND s.active
      WHERE k.stopped_at IS NULL AND k.paused_at IS NULL AND k.due_at + make_interval(mins => s.offset_minutes) <= now()
        AND NOT EXISTS (SELECT 1 FROM escalation_event e WHERE e.tenant_id = k.tenant_id AND e.clock_id = k.id AND e.step_id = s.id)
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0 WHERE job.status IN ('done', 'failed', 'discarded');
  INSERT INTO job (tenant_id, kind, key, max_attempts)
    SELECT tenant_id, 'mail.fetch', 'mail.fetch', 1 FROM mail_settings WHERE inbound_enabled
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0
    WHERE job.status IN ('done', 'failed', 'discarded')
      AND job.finished_at < now() - make_interval(mins => (SELECT poll_minutes FROM mail_settings m WHERE m.tenant_id = job.tenant_id));
  UPDATE mail_outbound SET sealed_body = NULL WHERE sealed_body IS NOT NULL AND created_at < now() - interval '72 hours';
END $$;

CREATE FUNCTION schedule_operations_jobs() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO job (tenant_id, kind, key, max_attempts)
    SELECT tenant_id, 'retention.apply', 'retention.apply', 3 FROM data_retention WHERE num_nonnulls(mail_outbound_days, mail_inbound_days, notification_days, job_days) > 0
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0
    WHERE job.status IN ('done', 'failed', 'discarded') AND job.finished_at < now() - interval '1 day'
$$;

-- ── Personenlöschungen nach einem Restore wiederholen ──
-- Schlüsselprüfsumme der E-Mail-Adresse aus der Anfrage: findet Verstreutes wieder, ohne die Adresse aufzubewahren
ALTER TABLE doc_request ADD COLUMN email_key text NOT NULL DEFAULT '';
CREATE TABLE erasure_replay (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  -- Nummer der ursprünglichen Anfrage; die eingespielte Datenbank kennt sie meist nicht
  number text NOT NULL,
  contact_id uuid,
  user_id uuid,
  person_partner_id uuid,
  email_key text NOT NULL DEFAULT '',
  erased_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done')),
  result jsonb,
  handled_at timestamptz,
  handled_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number, erased_at),
  CHECK ((status = 'done') = (handled_at IS NOT NULL))
);

-- Alle ausgeführten Personenlöschungen, auch noch zu wiederholende: die Liste muss jeden weiteren Restore überstehen
CREATE VIEW erasure_list WITH (security_invoker = true) AS
  SELECT tenant_id, number, contact_id, user_id, person_partner_id, email_key, erased_at FROM doc_request WHERE erased_at IS NOT NULL
  UNION SELECT tenant_id, number, contact_id, user_id, person_partner_id, email_key, erased_at FROM erasure_replay;

-- Für infra/backup.sh und ./nexora restore, nur als Datenbank-Administrator
CREATE FUNCTION export_erasures() RETURNS jsonb LANGUAGE sql STABLE AS
$$ SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.erased_at), '[]') FROM erasure_list e $$;
CREATE FUNCTION import_erasures(p_list jsonb) RETURNS integer LANGUAGE sql AS $$
  WITH added AS (
    INSERT INTO erasure_replay (tenant_id, number, contact_id, user_id, person_partner_id, email_key, erased_at)
    SELECT x.tenant_id, x.number, x.contact_id, x.user_id, x.person_partner_id, coalesce(x.email_key, ''), x.erased_at
      FROM jsonb_to_recordset(p_list) AS x (tenant_id uuid, number text, contact_id uuid, user_id uuid, person_partner_id uuid, email_key text, erased_at timestamptz)
     WHERE EXISTS (SELECT 1 FROM tenant t WHERE t.id = x.tenant_id)
       AND NOT EXISTS (SELECT 1 FROM erasure_list e WHERE e.tenant_id = x.tenant_id AND e.number = x.number AND e.erased_at = x.erased_at)
    ON CONFLICT DO NOTHING RETURNING 1)
  SELECT count(*)::int FROM added
$$;

-- ── Änderungsstempel, Protokoll, Row Level Security ──
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['system_alert', 'data_retention', 'data_retention_run', 'erasure_replay'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['data_retention', 'erasure_replay'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['data_retention', 'data_retention_run', 'erasure_replay'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
  END LOOP;
END $$;
-- Protokolliert werden Meldung und Entwarnung, nicht jede Messung
CREATE TRIGGER system_alert_audit AFTER UPDATE OF notified_at, resolved_at ON system_alert FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER data_retention_run_immutable BEFORE UPDATE OR DELETE ON data_retention_run FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER data_retention_run_no_truncate BEFORE TRUNCATE ON data_retention_run FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

GRANT SELECT, INSERT, DELETE, UPDATE (detail, notified_at, resolved_at) ON system_alert TO nexora_app;
GRANT SELECT, UPDATE (mail_outbound_days, mail_inbound_days, notification_days, job_days) ON data_retention TO nexora_app;
GRANT SELECT ON data_retention_run, erasure_list TO nexora_app;
GRANT SELECT, INSERT, UPDATE (status, result, handled_at, handled_by_name) ON erasure_replay TO nexora_app;
REVOKE EXECUTE ON FUNCTION system_problems(), system_tenants(), retention_due(text, timestamptz), apply_retention(), schedule_operations_jobs(), export_erasures(), import_erasures(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION system_problems(), system_tenants(), retention_due(text, timestamptz), apply_retention(), schedule_operations_jobs() TO nexora_app;

-- ── Grundeinstellungen je Mandant ──
CREATE FUNCTION provision_operations(p_tenant uuid) RETURNS void LANGUAGE sql AS $$ INSERT INTO data_retention (tenant_id) VALUES (p_tenant) $$;
REVOKE EXECUTE ON FUNCTION provision_operations(uuid) FROM PUBLIC;
SELECT provision_operations(id) FROM tenant;
UPDATE role SET permissions = permissions || '{system.read}'::text[] WHERE key = 'owner';
