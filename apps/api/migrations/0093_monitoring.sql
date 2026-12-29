-- Überwachung externer Anwendungen: Nexora ruft eingetragene Ziele selbst ab oder wartet auf ihr Lebenszeichen.
CREATE TABLE monitor (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  kind text NOT NULL CHECK (kind IN ('http', 'tcp', 'heartbeat')),
  -- http: Adresse, tcp: name:port, heartbeat: leer
  target text NOT NULL DEFAULT '' CHECK (length(target) <= 1000),
  method text NOT NULL DEFAULT 'GET' CHECK (method IN ('GET', 'HEAD')),
  -- einzelne Codes und Bereiche, z. B. 200-299,401
  expect_status text NOT NULL DEFAULT '200-399' CHECK (expect_status ~ '^[1-5]\d\d(-[1-5]\d\d)?(,[1-5]\d\d(-[1-5]\d\d)?){0,9}$'),
  must_contain text NOT NULL DEFAULT '' CHECK (length(must_contain) <= 200),
  must_not_contain text NOT NULL DEFAULT '' CHECK (length(must_not_contain) <= 200),
  interval_seconds integer NOT NULL DEFAULT 60,
  timeout_seconds integer NOT NULL DEFAULT 10 CHECK (timeout_seconds BETWEEN 1 AND 30),
  -- nur Lebenszeichen: so lange darf es sich verspäten
  grace_seconds integer NOT NULL DEFAULT 300 CHECK (grace_seconds BETWEEN 60 AND 86400),
  -- so viele Fehlversuche nacheinander gelten als Ausfall
  attempts integer NOT NULL DEFAULT 2 CHECK (attempts BETWEEN 1 AND 10),
  slow_ms integer CHECK (slow_ms BETWEEN 50 AND 30000),
  cert_days integer NOT NULL DEFAULT 14 CHECK (cert_days BETWEEN 0 AND 90),
  partner_id uuid,
  component_id uuid,
  open_ticket boolean NOT NULL DEFAULT false,
  queue_id uuid,
  publish boolean NOT NULL DEFAULT false,
  -- Lebenszeichen: gespeichert ist nur die Prüfsumme des Geheimnisses
  token_hash text UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK ((kind = 'heartbeat') = (target = '')),
  CHECK ((kind = 'heartbeat') = (token_hash IS NOT NULL)),
  CHECK (interval_seconds BETWEEN 60 AND CASE kind WHEN 'heartbeat' THEN 2678400 ELSE 3600 END),
  CHECK (NOT open_ticket OR partner_id IS NOT NULL),
  CHECK (NOT publish OR component_id IS NOT NULL),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, component_id) REFERENCES status_component (tenant_id, id),
  FOREIGN KEY (tenant_id, queue_id) REFERENCES ticket_queue (tenant_id, id)
);
CREATE UNIQUE INDEX monitor_name_idx ON monitor (tenant_id, lower(trim(name)));
CREATE INDEX monitor_partner_idx ON monitor (tenant_id, partner_id);
CREATE INDEX monitor_component_idx ON monitor (tenant_id, component_id);
CREATE INDEX monitor_queue_idx ON monitor (tenant_id, queue_id);

-- Laufzeitzustand, getrennt von der Einrichtung: ändert sich mit jeder Prüfung
CREATE TABLE monitor_state (
  monitor_id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'up', 'slow', 'down', 'maintenance')),
  since timestamptz NOT NULL DEFAULT now(),
  failures integer NOT NULL DEFAULT 0,
  failing_since timestamptz,
  checked_at timestamptz,
  due_at timestamptz NOT NULL DEFAULT now(),
  response_ms integer,
  error text NOT NULL DEFAULT '',
  detail text NOT NULL DEFAULT '',
  cert_expires_at timestamptz,
  -- Lebenszeichen: letzte Meldung und ab wann wir überhaupt wieder zuhören
  beat_at timestamptz,
  listening_since timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, monitor_id),
  FOREIGN KEY (tenant_id, monitor_id) REFERENCES monitor (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX monitor_state_due_idx ON monitor_state (tenant_id, due_at);

CREATE TABLE monitor_outage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  monitor_id uuid NOT NULL,
  started_at timestamptz NOT NULL,
  ended_at timestamptz CHECK (ended_at >= started_at),
  error text NOT NULL DEFAULT '',
  detail text NOT NULL DEFAULT '',
  task_id uuid,
  event_id uuid,
  -- warum kein Ticket entstand
  problem text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, monitor_id) REFERENCES monitor (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, task_id) REFERENCES task (tenant_id, id),
  FOREIGN KEY (tenant_id, event_id) REFERENCES status_event (tenant_id, id)
);
CREATE UNIQUE INDEX monitor_outage_open_idx ON monitor_outage (tenant_id, monitor_id) WHERE ended_at IS NULL;
CREATE INDEX monitor_outage_list_idx ON monitor_outage (tenant_id, monitor_id, started_at DESC);
CREATE INDEX monitor_outage_task_idx ON monitor_outage (tenant_id, task_id);
CREATE INDEX monitor_outage_event_idx ON monitor_outage (tenant_id, event_id);

-- Einzelwerte, 7 Tage. `seconds` ist die Zeit seit der vorigen Prüfung, für die dieser Wert steht; 0 während einer Wartung
CREATE TABLE monitor_sample (
  id bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL REFERENCES tenant,
  monitor_id uuid NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  seconds numeric(9,3) NOT NULL DEFAULT 0 CHECK (seconds >= 0),
  down boolean NOT NULL DEFAULT false,
  ok boolean NOT NULL,
  response_ms integer,
  FOREIGN KEY (tenant_id, monitor_id) REFERENCES monitor (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX monitor_sample_list_idx ON monitor_sample (tenant_id, monitor_id, at);
CREATE INDEX monitor_sample_age_idx ON monitor_sample (at);

-- Tageswerte im Kalender des Mandanten, 400 Tage
CREATE TABLE monitor_day (
  tenant_id uuid NOT NULL REFERENCES tenant,
  monitor_id uuid NOT NULL,
  day date NOT NULL,
  measured_seconds numeric(12,3) NOT NULL DEFAULT 0 CHECK (measured_seconds >= 0),
  down_seconds numeric(12,3) NOT NULL DEFAULT 0 CHECK (down_seconds >= 0),
  PRIMARY KEY (tenant_id, monitor_id, day),
  FOREIGN KEY (tenant_id, monitor_id) REFERENCES monitor (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX monitor_day_age_idx ON monitor_day (day);

/* Zählt eine Zeitspanne auf die Kalendertage des Mandanten: gemessene Zeit, Ausfallzeit oder beides. */
CREATE FUNCTION monitor_count(p_monitor uuid, p_from timestamptz, p_to timestamptz, p_measured boolean, p_down boolean) RETURNS void LANGUAGE sql AS $$
  INSERT INTO monitor_day (tenant_id, monitor_id, day, measured_seconds, down_seconds)
    SELECT n.id, p_monitor, d::date, CASE WHEN p_measured THEN s.seconds ELSE 0 END, CASE WHEN p_down THEN s.seconds ELSE 0 END
    FROM tenant n, generate_series((p_from AT TIME ZONE n.time_zone)::date::timestamp, (p_to AT TIME ZONE n.time_zone)::date::timestamp, interval '1 day') d,
      LATERAL (SELECT extract(epoch FROM least(p_to, (d + interval '1 day') AT TIME ZONE n.time_zone) - greatest(p_from, d AT TIME ZONE n.time_zone)) AS seconds) s
    WHERE n.id = current_tenant() AND s.seconds > 0
  ON CONFLICT (tenant_id, monitor_id, day) DO UPDATE SET measured_seconds = monitor_day.measured_seconds + excluded.measured_seconds, down_seconds = monitor_day.down_seconds + excluded.down_seconds
$$;

/* Vor der Prüfung ist nur das Geheimnis bekannt; verraten werden Mandant und Kennung. */
CREATE FUNCTION monitor_by_token(p_hash text) RETURNS TABLE (tenant_id uuid, monitor_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT m.tenant_id, m.id FROM monitor m WHERE m.token_hash = p_hash AND m.active $$;
REVOKE EXECUTE ON FUNCTION monitor_by_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION monitor_by_token(text) TO nexora_app;

CREATE FUNCTION schedule_monitor_jobs() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO job (tenant_id, kind, key, max_attempts)
    SELECT DISTINCT m.tenant_id, 'monitor.run', 'monitor.run', 3 FROM monitor m JOIN monitor_state s ON s.monitor_id = m.id WHERE m.active AND s.due_at <= now()
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0 WHERE job.status IN ('done', 'failed', 'discarded');
  DELETE FROM monitor_sample WHERE at < now() - interval '7 days';
  DELETE FROM monitor_day WHERE day < (now() AT TIME ZONE 'Europe/Berlin')::date - 400;
  DELETE FROM monitor_outage WHERE ended_at < now() - interval '400 days';
END $$;
REVOKE EXECUTE ON FUNCTION schedule_monitor_jobs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION schedule_monitor_jobs() TO nexora_app;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['monitor','monitor_state','monitor_outage','monitor_sample','monitor_day'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
CREATE TRIGGER monitor_touch BEFORE UPDATE ON monitor FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER monitor_audit AFTER INSERT OR UPDATE OR DELETE ON monitor FOR EACH ROW EXECUTE FUNCTION audit_row('token_hash');
-- Beginn und Ende eines Ausfalls stehen im Protokoll, einzelne Messwerte nicht
CREATE TRIGGER monitor_outage_audit AFTER INSERT OR UPDATE ON monitor_outage FOR EACH ROW EXECUTE FUNCTION audit_row();

GRANT SELECT, INSERT, UPDATE, DELETE ON monitor TO nexora_app;
GRANT SELECT, INSERT, UPDATE ON monitor_state, monitor_outage, monitor_sample, monitor_day TO nexora_app;
