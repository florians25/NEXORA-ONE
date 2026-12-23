-- Kommunikation: Hintergrundaufgaben, E-Mail (Ausgang, Eingang, Vorlagen), Benachrichtigungen, Eskalation und Anhänge.

-- ── Hintergrundaufgaben ──
-- (tenant_id, key) macht das Einreihen idempotent. Gesperrt wird über eine Frist, damit ein Absturz nichts verliert.
CREATE TABLE job (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  kind text NOT NULL,
  key text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  ref_id uuid,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'discarded')),
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 8 CHECK (max_attempts > 0),
  run_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  lock_token uuid,
  last_error text NOT NULL DEFAULT '',
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, key)
);
CREATE INDEX job_ready_idx ON job (run_at) WHERE status IN ('queued', 'running');
CREATE INDEX job_list_idx ON job (tenant_id, status, updated_at DESC);
CREATE INDEX job_ref_idx ON job (tenant_id, ref_id);

-- ── E-Mail ──
CREATE TABLE mail_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES tenant,
  -- off: kein Versand · record: nur aufzeichnen · redirect: alles an redirect_to · live: an echte Empfänger
  mode text NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'record', 'redirect', 'live')),
  -- Adresse der Installation beim Aktivieren. Eine kopierte Datenbank versendet und liest unter anderer Adresse nichts.
  bound_origin text NOT NULL DEFAULT '',
  redirect_to text NOT NULL DEFAULT '',
  allowed_domains text[] NOT NULL DEFAULT '{}',
  language text NOT NULL DEFAULT 'de' CHECK (language IN ('de', 'en')),
  from_name text NOT NULL DEFAULT '',
  from_address text NOT NULL DEFAULT '',
  smtp_host text NOT NULL DEFAULT '',
  smtp_port integer NOT NULL DEFAULT 587 CHECK (smtp_port BETWEEN 1 AND 65535),
  smtp_security text NOT NULL DEFAULT 'starttls' CHECK (smtp_security IN ('tls', 'starttls', 'none')),
  smtp_user text NOT NULL DEFAULT '',
  smtp_password text, -- AES-256-GCM durch die Anwendung
  inbound_enabled boolean NOT NULL DEFAULT false,
  inbound_address text NOT NULL DEFAULT '',
  -- Postfach versteht name+zusatz@domain: Antwortadresse trägt dann den signierten Bezug
  plus_addressing boolean NOT NULL DEFAULT false,
  auto_create boolean NOT NULL DEFAULT true,
  -- Kennung des eigenen Mailservers in Authentication-Results; gesetzt = nur DMARC-geprüfte Absender automatisch
  trusted_authserv text NOT NULL DEFAULT '',
  imap_host text NOT NULL DEFAULT '',
  imap_port integer NOT NULL DEFAULT 993 CHECK (imap_port BETWEEN 1 AND 65535),
  imap_security text NOT NULL DEFAULT 'tls' CHECK (imap_security IN ('tls', 'starttls', 'none')),
  imap_user text NOT NULL DEFAULT '',
  imap_password text,
  imap_folder text NOT NULL DEFAULT 'INBOX',
  poll_minutes integer NOT NULL DEFAULT 2 CHECK (poll_minutes BETWEEN 1 AND 60),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1
);

-- Lesestand des Postfachs, getrennt von den Einstellungen, damit Abrufe deren Version nicht ändern
CREATE TABLE mail_cursor (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES tenant,
  mailbox text NOT NULL,
  uid_validity bigint NOT NULL,
  last_uid bigint NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now()
);

-- Nur Abweichungen vom mitgelieferten Text
CREATE TABLE mail_template (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  key text NOT NULL,
  language text NOT NULL CHECK (language IN ('de', 'en')),
  subject text NOT NULL CHECK (length(trim(subject)) BETWEEN 1 AND 200),
  body text NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 10000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, key, language)
);

ALTER TABLE task_message ADD UNIQUE (tenant_id, task_id, id), ADD UNIQUE (tenant_id, task_id, id, visibility);

CREATE TABLE mail_outbound (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid,
  task_id uuid,
  message_id uuid,
  template text NOT NULL,
  audience text NOT NULL CHECK (audience IN ('customer', 'staff')),
  event_key text NOT NULL,
  recipient text NOT NULL,
  recipient_name text NOT NULL DEFAULT '',
  subject text NOT NULL,
  body text NOT NULL,
  -- Verschlüsselter Text mit Einmal-Link; wird nach dem Versand entfernt
  sealed_body text,
  message_ref text NOT NULL,
  reply_to text NOT NULL DEFAULT '',
  thread_refs text[] NOT NULL DEFAULT '{}',
  status text NOT NULL CHECK (status IN ('queued', 'sent', 'recorded', 'suppressed', 'failed')),
  detail text NOT NULL DEFAULT '',
  -- tatsächlicher Empfänger, im Testmodus die Umleitungsadresse
  sent_to text NOT NULL DEFAULT '',
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  -- je Ereignis und Empfänger höchstens eine Nachricht
  UNIQUE (tenant_id, event_key, recipient),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, task_id, message_id) REFERENCES task_message (tenant_id, task_id, id)
);
CREATE INDEX mail_outbound_list_idx ON mail_outbound (tenant_id, created_at DESC);
CREATE INDEX mail_outbound_task_idx ON mail_outbound (tenant_id, partner_id, task_id);
CREATE INDEX mail_outbound_message_idx ON mail_outbound (tenant_id, task_id, message_id);

-- Zweite Sperre hinter der Anwendung: Interne Notizen gehen nie an Kunden.
CREATE FUNCTION forbid_internal_mail() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.audience = 'customer' AND NEW.message_id IS NOT NULL
     AND (SELECT visibility FROM task_message WHERE id = NEW.message_id) IS DISTINCT FROM 'public' THEN
    RAISE EXCEPTION 'internal message must not be mailed to customers' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER mail_outbound_guard BEFORE INSERT OR UPDATE OF audience, message_id ON mail_outbound FOR EACH ROW EXECUTE FUNCTION forbid_internal_mail();

CREATE TABLE mail_inbound (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  message_ref text NOT NULL,
  from_address text NOT NULL DEFAULT '',
  from_name text NOT NULL DEFAULT '',
  subject text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  size_bytes bigint NOT NULL DEFAULT 0,
  attachment_count integer NOT NULL DEFAULT 0,
  received_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL CHECK (status IN ('accepted', 'review', 'ignored', 'discarded')),
  reason text NOT NULL DEFAULT '',
  partner_id uuid,
  task_id uuid,
  message_id uuid,
  suggested_task_id uuid,
  -- Original für die Prüfablage; wird nach der Entscheidung gelöscht
  raw_storage text,
  raw_key text,
  handled_by uuid,
  handled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, message_ref),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, task_id, message_id) REFERENCES task_message (tenant_id, task_id, id),
  FOREIGN KEY (tenant_id, suggested_task_id) REFERENCES task (tenant_id, id),
  FOREIGN KEY (tenant_id, handled_by) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX mail_inbound_list_idx ON mail_inbound (tenant_id, status, created_at DESC);
CREATE INDEX mail_inbound_sender_idx ON mail_inbound (tenant_id, from_address, created_at);
CREATE INDEX mail_inbound_task_idx ON mail_inbound (tenant_id, partner_id, task_id);

-- ── Benachrichtigungen ──
CREATE TABLE notification (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL,
  event text NOT NULL,
  -- je Ereignis und Benutzer genau eine Benachrichtigung
  event_key text NOT NULL,
  task_id uuid,
  data jsonb NOT NULL DEFAULT '{}',
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id, event_key),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, task_id) REFERENCES task (tenant_id, id)
);
CREATE INDEX notification_list_idx ON notification (tenant_id, user_id, created_at DESC);
CREATE INDEX notification_unread_idx ON notification (tenant_id, user_id) WHERE read_at IS NULL;
CREATE INDEX notification_task_idx ON notification (tenant_id, task_id);

CREATE TABLE notification_preference (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL,
  event text NOT NULL,
  in_app boolean NOT NULL,
  email boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, user_id, event),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);

-- ── Eskalation ──
CREATE TABLE escalation_step (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  target text NOT NULL CHECK (target IN ('response', 'resolution')),
  -- Minuten zur Frist: negativ davor, positiv danach
  offset_minutes integer NOT NULL CHECK (offset_minutes BETWEEN -10080 AND 10080),
  recipients text[] NOT NULL CHECK (cardinality(recipients) > 0 AND recipients <@ ARRAY['assignee', 'team', 'owner']),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, target, offset_minutes)
);
ALTER TABLE sla_clock ADD UNIQUE (tenant_id, id);
-- Der eindeutige Schlüssel sorgt dafür, dass jede Stufe je Uhr genau einmal auslöst.
CREATE TABLE escalation_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  step_id uuid NOT NULL,
  clock_id uuid NOT NULL,
  due_at timestamptz NOT NULL,
  -- false: beim selben Lauf durch eine höhere Stufe überholt
  notified boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, step_id, clock_id),
  FOREIGN KEY (tenant_id, step_id) REFERENCES escalation_step (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, clock_id) REFERENCES sla_clock (tenant_id, id)
);
CREATE INDEX escalation_event_clock_idx ON escalation_event (tenant_id, clock_id);
CREATE INDEX sla_clock_running_idx ON sla_clock (tenant_id, target, due_at) WHERE stopped_at IS NULL AND paused_at IS NULL;

-- ── Anhänge ──
CREATE TABLE attachment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  task_id uuid NOT NULL,
  message_id uuid,
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'internal')),
  file_name text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 200),
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  storage text NOT NULL CHECK (storage IN ('local', 's3')),
  storage_key text NOT NULL,
  -- unscanned: kein Virenscanner eingerichtet · pending: wartet auf Prüfung
  scan_status text NOT NULL DEFAULT 'unscanned' CHECK (scan_status IN ('unscanned', 'pending', 'clean', 'infected')),
  scan_detail text NOT NULL DEFAULT '',
  scanned_at timestamptz,
  from_customer boolean NOT NULL DEFAULT false,
  uploaded_by uuid,
  uploaded_by_name text NOT NULL DEFAULT '',
  -- Gelöscht: Datei entfernt, Nachweis bleibt
  deleted_at timestamptz,
  deleted_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  -- Sichtbarkeit folgt der Nachricht
  FOREIGN KEY (tenant_id, task_id, message_id, visibility) REFERENCES task_message (tenant_id, task_id, id, visibility),
  FOREIGN KEY (tenant_id, uploaded_by) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX attachment_task_idx ON attachment (tenant_id, partner_id, task_id, created_at);
CREATE INDEX attachment_message_idx ON attachment (tenant_id, task_id, message_id);

-- ── Herkunft E-Mail: der Server setzt app.mail_sender, wenn er eine geprüfte Nachricht übernimmt ──
CREATE FUNCTION mail_sender() RETURNS text LANGUAGE sql STABLE AS
$$ SELECT CASE WHEN current_actor() IS NULL THEN nullif(current_setting('app.mail_sender', true), '') END $$;
ALTER TABLE task DROP CONSTRAINT task_source_check, ADD CONSTRAINT task_source_check CHECK (source IN ('staff', 'portal', 'email'));

CREATE OR REPLACE FUNCTION stamp_task() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  NEW.created_by := current_actor();
  NEW.created_by_name := coalesce(mail_sender(), (SELECT display_name FROM app_user WHERE id = current_actor()), 'System');
  NEW.source := CASE WHEN mail_sender() IS NOT NULL THEN 'email' WHEN current_partner() IS NULL THEN 'staff' ELSE 'portal' END;
  NEW.unanswered := current_partner() IS NOT NULL OR mail_sender() IS NOT NULL;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION stamp_message() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  NEW.author_id := current_actor();
  NEW.author_name := coalesce(mail_sender(), (SELECT display_name FROM app_user WHERE id = current_actor()), 'System');
  -- Mitgliedschaft statt Sitzungskontext: gilt auch, wenn der Server im Auftrag eines Kunden intern weiterarbeitet
  NEW.from_customer := mail_sender() IS NOT NULL
    OR EXISTS (SELECT 1 FROM membership WHERE tenant_id = NEW.tenant_id AND user_id = current_actor() AND partner_id IS NOT NULL);
  RETURN NEW;
END $$;
CREATE FUNCTION stamp_attachment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  NEW.uploaded_by := current_actor();
  NEW.uploaded_by_name := coalesce(mail_sender(), (SELECT display_name FROM app_user WHERE id = current_actor()), 'System');
  NEW.from_customer := mail_sender() IS NOT NULL
    OR EXISTS (SELECT 1 FROM membership WHERE tenant_id = NEW.tenant_id AND user_id = current_actor() AND partner_id IS NOT NULL);
  RETURN NEW;
END $$;
CREATE TRIGGER attachment_stamp BEFORE INSERT ON attachment FOR EACH ROW EXECUTE FUNCTION stamp_attachment();

-- ── Outbox: Ereignisse entstehen in derselben Transaktion wie die Änderung, gleich über welchen Weg sie kommt ──
CREATE FUNCTION enqueue_ticket_event() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  event text := TG_ARGV[0];
  task uuid := CASE WHEN TG_TABLE_NAME = 'task' THEN NEW.id ELSE (to_jsonb(NEW) ->> 'task_id')::uuid END;
  detail jsonb := '{}';
  suffix text := '';
BEGIN
  IF event = 'ticket.status' THEN
    detail := jsonb_build_object('from', OLD.status, 'to', NEW.status);
    suffix := ':' || NEW.version;
  ELSIF event = 'ticket.assigned' THEN
    detail := jsonb_build_object('assignee', NEW.assignee_id);
    suffix := ':' || NEW.version;
  ELSIF event = 'ticket.file' THEN
    -- mehrere Dateien kurz nacheinander ergeben eine Benachrichtigung
    detail := jsonb_build_object('file', NEW.id);
    suffix := ':' || NEW.visibility || ':' || NEW.uploaded_by_name || ':' || floor(extract(epoch FROM now()) / 300);
  END IF;
  INSERT INTO job (tenant_id, kind, key, ref_id, payload) VALUES (NEW.tenant_id, event,
    event || ':' || CASE WHEN event IN ('ticket.message') THEN NEW.id ELSE task END || suffix, task,
    detail || jsonb_build_object('id', NEW.id, 'actor', current_actor(), 'sender', mail_sender(),
      'external', mail_sender() IS NOT NULL OR EXISTS (
        SELECT 1 FROM membership WHERE tenant_id = NEW.tenant_id AND user_id = current_actor() AND partner_id IS NOT NULL)))
  ON CONFLICT (tenant_id, key) DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER task_event_created AFTER INSERT ON task FOR EACH ROW EXECUTE FUNCTION enqueue_ticket_event('ticket.created');
CREATE TRIGGER task_event_status AFTER UPDATE OF status ON task FOR EACH ROW
  WHEN (NEW.status IS DISTINCT FROM OLD.status) EXECUTE FUNCTION enqueue_ticket_event('ticket.status');
CREATE TRIGGER task_event_assigned AFTER UPDATE OF assignee_id ON task FOR EACH ROW
  WHEN (NEW.assignee_id IS NOT NULL AND NEW.assignee_id IS DISTINCT FROM OLD.assignee_id) EXECUTE FUNCTION enqueue_ticket_event('ticket.assigned');
CREATE TRIGGER task_message_event AFTER INSERT ON task_message FOR EACH ROW EXECUTE FUNCTION enqueue_ticket_event('ticket.message');
CREATE TRIGGER attachment_event AFTER INSERT ON attachment FOR EACH ROW
  WHEN (NEW.message_id IS NULL) EXECUTE FUNCTION enqueue_ticket_event('ticket.file');

-- ── Änderungsstempel, Protokoll, Row Level Security ──
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['job','mail_settings','mail_template','mail_outbound','mail_inbound','notification_preference','escalation_step'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['mail_template','notification_preference','escalation_step','escalation_event','attachment'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['job','mail_settings','mail_cursor','mail_template','mail_outbound','mail_inbound','notification',
    'notification_preference','escalation_step','escalation_event','attachment'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['job','mail_settings','mail_cursor','mail_template','mail_outbound','mail_inbound','escalation_step','escalation_event','attachment'] LOOP
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
  -- Persönliche Einträge: nur der Benutzer selbst; der Hintergrunddienst arbeitet ohne Benutzer
  FOREACH t IN ARRAY ARRAY['notification','notification_preference'] LOOP
    EXECUTE format('CREATE POLICY own_entries ON %I USING (tenant_id = current_tenant() AND user_id = current_actor())', t);
    EXECUTE format('CREATE POLICY background ON %I USING (tenant_id = current_tenant() AND current_actor() IS NULL AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
-- Kennwörter erscheinen nie im Protokoll; ihre Änderung schreibt die Anwendung als eigenes Ereignis
CREATE TRIGGER mail_settings_audit AFTER INSERT OR UPDATE OR DELETE ON mail_settings FOR EACH ROW EXECUTE FUNCTION audit_row('smtp_password', 'imap_password');
CREATE TRIGGER mail_outbound_audit AFTER INSERT OR UPDATE ON mail_outbound FOR EACH ROW
  EXECUTE FUNCTION audit_row('subject', 'body', 'sealed_body', 'event_key', 'message_ref', 'reply_to', 'thread_refs', 'recipient_name');
CREATE TRIGGER mail_inbound_audit AFTER INSERT OR UPDATE ON mail_inbound FOR EACH ROW EXECUTE FUNCTION audit_row('subject', 'body', 'message_ref', 'raw_key', 'raw_storage');
-- Aufgaben: nur Eingriffe von Hand, nicht jeder Lauf
CREATE TRIGGER job_audit AFTER UPDATE ON job FOR EACH ROW
  WHEN (OLD.status = 'failed' AND NEW.status IN ('queued', 'discarded') AND current_actor() IS NOT NULL)
  EXECUTE FUNCTION audit_row('payload', 'locked_until', 'lock_token', 'finished_at', 'run_at', 'last_error');

CREATE POLICY external_read ON attachment FOR SELECT USING (
  tenant_id = current_tenant() AND partner_id = current_partner() AND visibility = 'public' AND deleted_at IS NULL);
CREATE POLICY external_create ON attachment FOR INSERT WITH CHECK (tenant_id = current_tenant() AND partner_id = current_partner() AND visibility = 'public');

GRANT SELECT, INSERT, UPDATE ON job, mail_settings, mail_cursor, mail_outbound, mail_inbound, notification, notification_preference TO nexora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON mail_template, escalation_step TO nexora_app;
GRANT SELECT, INSERT ON escalation_event, attachment TO nexora_app;
-- Inhalt, Sichtbarkeit und Herkunft einer Datei sind unveränderlich
GRANT UPDATE (scan_status, scan_detail, scanned_at, deleted_at, deleted_by_name) ON attachment TO nexora_app;

-- ── Aufgabenverteilung über alle Mandanten: nur diese beiden Funktionen, sonst arbeitet auch der Hintergrunddienst je Mandant ──
CREATE FUNCTION claim_jobs(p_limit integer, p_lease interval) RETURNS SETOF job
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  -- Wiederholt abgestürzte Aufgaben nicht endlos neu beginnen
  UPDATE job SET status = 'failed', finished_at = now(), last_error = 'Mehrfach abgebrochen'
   WHERE status = 'running' AND locked_until < now() AND attempts >= max_attempts;
  RETURN QUERY UPDATE job SET status = 'running', attempts = attempts + 1, locked_until = now() + p_lease, lock_token = gen_random_uuid()
   WHERE id IN (SELECT j.id FROM job j WHERE (j.status = 'queued' AND j.run_at <= now()) OR (j.status = 'running' AND j.locked_until < now())
                ORDER BY j.run_at, j.created_at FOR UPDATE SKIP LOCKED LIMIT p_limit)
   RETURNING *;
END $$;

CREATE FUNCTION schedule_jobs() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  -- Eine Zeile je Mandant und Zweck, die immer wieder verwendet wird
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
  -- Aufräumen
  DELETE FROM job WHERE status IN ('done', 'discarded') AND finished_at < now() - interval '14 days';
  DELETE FROM notification WHERE created_at < now() - interval '180 days';
  UPDATE mail_outbound SET sealed_body = NULL WHERE sealed_body IS NOT NULL AND created_at < now() - interval '72 hours';
END $$;
REVOKE EXECUTE ON FUNCTION claim_jobs(integer, interval), schedule_jobs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_jobs(integer, interval), schedule_jobs() TO nexora_app;

-- ── Grundeinstellungen je Mandant; auch beim Anlegen neuer Mandanten aufgerufen ──
CREATE FUNCTION provision_communication(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO mail_settings (tenant_id) VALUES (p_tenant);
  INSERT INTO escalation_step (tenant_id, target, offset_minutes, recipients) VALUES
    (p_tenant, 'response', -15, '{assignee}'), (p_tenant, 'response', 0, '{team}'),
    (p_tenant, 'resolution', -60, '{assignee}'), (p_tenant, 'resolution', 0, '{assignee,team}'), (p_tenant, 'resolution', 240, '{owner}');
$$;
REVOKE EXECUTE ON FUNCTION provision_communication(uuid) FROM PUBLIC;
SELECT provision_communication(id) FROM tenant;
