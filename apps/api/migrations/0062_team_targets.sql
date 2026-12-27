-- Interne Fristen der Teams (OLA) und verlangte Qualifikationen am Wartungsplan.

-- ── Ziele je Warteschlange; leer = keine Frist ──
ALTER TABLE ticket_queue
  ADD COLUMN takeover_minutes integer CHECK (takeover_minutes BETWEEN 1 AND 100000),
  ADD COLUMN completion_minutes integer CHECK (completion_minutes BETWEEN 1 AND 100000);

-- Ein Eintrag je Aufenthalt eines Tickets in einer Warteschlange. Hier stehen nur Tatsachen und die beim Eintreffen gültigen Regeln;
-- ob eine Frist gehalten wurde, rechnet die Anwendung daraus nach Geschäftszeit.
CREATE TABLE ola_clock (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  task_id uuid NOT NULL,
  queue_id uuid NOT NULL,
  takeover_minutes integer CHECK (takeover_minutes > 0),
  completion_minutes integer CHECK (completion_minutes > 0),
  -- Geschäftszeit und Pausengründe der Standard-SLA
  rules jsonb NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  taken_at timestamptz,
  paused_at timestamptz,
  -- abgeschlossene Pausen als [[von, bis], …]
  pauses jsonb NOT NULL DEFAULT '[]',
  ended_at timestamptz,
  takeover_alerted boolean NOT NULL DEFAULT false,
  completion_alerted boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  CHECK (num_nonnulls(takeover_minutes, completion_minutes) > 0),
  CHECK (ended_at IS NULL OR paused_at IS NULL),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, queue_id) REFERENCES ticket_queue (tenant_id, id)
);
CREATE UNIQUE INDEX ola_clock_open_idx ON ola_clock (tenant_id, task_id) WHERE ended_at IS NULL;
CREATE INDEX ola_clock_task_idx ON ola_clock (tenant_id, partner_id, task_id);
CREATE INDEX ola_clock_queue_idx ON ola_clock (tenant_id, queue_id, started_at);

/* Läuft auch, wenn ein Kunde sein Ticket anlegt: er sieht weder Warteschlange noch Uhr.
   Übernommen ist ein Ticket, sobald jemand zugewiesen wird. Eine schon vorher zuständige Person zählt nur, wenn sie zum Team gehört. */
CREATE FUNCTION track_ola() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  k ola_clock;
  done boolean := NEW.status IN ('resolved', 'closed', 'rejected', 'cancelled');
  held boolean;
  reopened boolean := TG_OP = 'UPDATE' AND OLD.status IN ('resolved', 'closed', 'rejected', 'cancelled');
BEGIN
  SELECT * INTO k FROM ola_clock WHERE tenant_id = NEW.tenant_id AND task_id = NEW.id AND ended_at IS NULL;
  IF FOUND THEN
    IF done OR NEW.queue_id IS DISTINCT FROM k.queue_id THEN
      UPDATE ola_clock SET ended_at = now(), paused_at = NULL,
        pauses = CASE WHEN paused_at IS NULL THEN pauses ELSE pauses || jsonb_build_array(jsonb_build_array(paused_at, now())) END WHERE id = k.id;
    ELSE
      held := NEW.status = 'approval' OR (NEW.status = 'waiting' AND k.rules -> 'pauseReasons' ? coalesce(NEW.wait_reason, ''));
      IF held <> (k.paused_at IS NOT NULL) OR (k.taken_at IS NULL AND NEW.assignee_id IS NOT NULL AND NEW.assignee_id IS DISTINCT FROM OLD.assignee_id) THEN
        UPDATE ola_clock SET
          taken_at = coalesce(taken_at, CASE WHEN NEW.assignee_id IS NOT NULL AND NEW.assignee_id IS DISTINCT FROM OLD.assignee_id THEN now() END),
          pauses = CASE WHEN held OR paused_at IS NULL THEN pauses ELSE pauses || jsonb_build_array(jsonb_build_array(paused_at, now())) END,
          paused_at = CASE WHEN held THEN coalesce(paused_at, now()) END
        WHERE id = k.id;
      END IF;
      RETURN NULL;
    END IF;
  END IF;
  IF done OR NEW.queue_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.queue_id IS NOT DISTINCT FROM OLD.queue_id AND NOT reopened) THEN RETURN NULL; END IF;
  INSERT INTO ola_clock (tenant_id, partner_id, task_id, queue_id, takeover_minutes, completion_minutes, rules, taken_at, paused_at)
    SELECT q.tenant_id, NEW.partner_id, NEW.id, q.id, q.takeover_minutes, q.completion_minutes,
      jsonb_build_object('hours', p.hours, 'timeZone', n.time_zone, 'state', n.federal_state, 'observeHolidays', p.observe_holidays, 'closedDays', p.closed_days, 'pauseReasons', p.pause_reasons),
      CASE WHEN NEW.assignee_id IS NOT NULL AND (reopened OR TG_OP = 'INSERT' OR NEW.assignee_id IS DISTINCT FROM OLD.assignee_id
        OR EXISTS (SELECT 1 FROM ticket_queue_member m WHERE m.queue_id = q.id AND m.user_id = NEW.assignee_id)) THEN now() END,
      CASE WHEN NEW.status = 'approval' OR (NEW.status = 'waiting' AND NEW.wait_reason = ANY (p.pause_reasons)) THEN now() END
    FROM ticket_queue q JOIN tenant n ON n.id = q.tenant_id JOIN sla_policy p ON p.tenant_id = q.tenant_id AND p.is_default
    WHERE q.tenant_id = NEW.tenant_id AND q.id = NEW.queue_id AND num_nonnulls(q.takeover_minutes, q.completion_minutes) > 0;
  RETURN NULL;
END $$;
CREATE TRIGGER task_ola AFTER INSERT OR UPDATE OF queue_id, assignee_id, status, wait_reason ON task FOR EACH ROW EXECUTE FUNCTION track_ola();

-- ── Qualifikationen am Wartungsplan ──
CREATE TABLE maintenance_plan_qualification (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  plan_id uuid NOT NULL,
  qualification_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, plan_id, qualification_id),
  FOREIGN KEY (tenant_id, plan_id) REFERENCES maintenance_plan (tenant_id, id),
  FOREIGN KEY (tenant_id, qualification_id) REFERENCES qualification (tenant_id, id)
);
CREATE INDEX maintenance_plan_qualification_idx ON maintenance_plan_qualification (tenant_id, qualification_id);

-- ── Schutz ──
CREATE TRIGGER ola_clock_touch BEFORE UPDATE ON ola_clock FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER ola_clock_audit AFTER INSERT OR UPDATE OR DELETE ON ola_clock FOR EACH ROW EXECUTE FUNCTION audit_row('rules', 'pauses');
CREATE TRIGGER maintenance_plan_qualification_audit AFTER INSERT OR UPDATE OR DELETE ON maintenance_plan_qualification FOR EACH ROW EXECUTE FUNCTION audit_row();
ALTER TABLE ola_clock ENABLE ROW LEVEL SECURITY;
ALTER TABLE maintenance_plan_qualification ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_all ON ola_clock USING (tenant_id = current_tenant() AND current_partner() IS NULL);
CREATE POLICY internal_all ON maintenance_plan_qualification USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, UPDATE ON ola_clock TO nexora_app;
GRANT SELECT, INSERT, DELETE ON maintenance_plan_qualification TO nexora_app;

-- ── Daueraufgaben: wie bisher, dazu Hinweise auf überschrittene interne Fristen ──
CREATE OR REPLACE FUNCTION schedule_itsm_jobs() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO job (tenant_id, kind, key, max_attempts)
    SELECT s.tenant_id, 'itsm.autoclose', 'itsm.autoclose', 3 FROM itsm_settings s
    WHERE EXISTS (SELECT 1 FROM task t WHERE t.tenant_id = s.tenant_id AND t.status = 'resolved' AND t.resolved_at < now() - make_interval(days => s.auto_close_days))
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0
    WHERE job.status = 'done' OR (job.status IN ('failed', 'discarded') AND job.finished_at < now() - interval '1 hour');
  -- einmal je Kalendertag ab 6 Uhr Ortszeit
  INSERT INTO job (tenant_id, kind, key, max_attempts)
    SELECT n.id, 'itsm.expiry', 'itsm.expiry:' || (now() AT TIME ZONE n.time_zone)::date, 3 FROM tenant n
    WHERE extract(hour FROM now() AT TIME ZONE n.time_zone) >= 6
  ON CONFLICT (tenant_id, key) DO NOTHING;
  -- Geschäftszeit vergeht nie schneller als die Uhr: erst danach lohnt das genaue Rechnen
  INSERT INTO job (tenant_id, kind, key, max_attempts)
    SELECT DISTINCT k.tenant_id, 'itsm.ola', 'itsm.ola', 3 FROM ola_clock k
    WHERE k.ended_at IS NULL AND k.paused_at IS NULL
      AND ((k.taken_at IS NULL AND NOT k.takeover_alerted AND k.started_at + make_interval(mins => k.takeover_minutes) <= now())
        OR (NOT k.completion_alerted AND k.started_at + make_interval(mins => k.completion_minutes) <= now()))
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0
    WHERE job.status IN ('done', 'failed', 'discarded') AND job.finished_at < now() - interval '1 minute';
  DELETE FROM event_delivery WHERE created_at < now() - interval '90 days';
END $$;
