-- Interne Fristen je Priorität und mit eigener Geschäftszeit je Team.

-- Leer = es gilt der Wert für alle Prioritäten bzw. die Standard-SLA
ALTER TABLE ticket_queue
  ADD COLUMN hours_policy_id uuid,
  ADD COLUMN takeover_p1 integer CHECK (takeover_p1 BETWEEN 1 AND 100000),
  ADD COLUMN takeover_p2 integer CHECK (takeover_p2 BETWEEN 1 AND 100000),
  ADD COLUMN takeover_p3 integer CHECK (takeover_p3 BETWEEN 1 AND 100000),
  ADD COLUMN takeover_p4 integer CHECK (takeover_p4 BETWEEN 1 AND 100000),
  ADD COLUMN completion_p1 integer CHECK (completion_p1 BETWEEN 1 AND 100000),
  ADD COLUMN completion_p2 integer CHECK (completion_p2 BETWEEN 1 AND 100000),
  ADD COLUMN completion_p3 integer CHECK (completion_p3 BETWEEN 1 AND 100000),
  ADD COLUMN completion_p4 integer CHECK (completion_p4 BETWEEN 1 AND 100000),
  ADD FOREIGN KEY (tenant_id, hours_policy_id) REFERENCES sla_policy (tenant_id, id);
CREATE INDEX ticket_queue_hours_idx ON ticket_queue (tenant_id, hours_policy_id) WHERE hours_policy_id IS NOT NULL;

-- Hat nur eine andere Priorität ein Ziel, läuft die Uhr ohne Ziel mit: Wird das Ticket hochgestuft, zählt die Zeit ab dem Eintreffen
ALTER TABLE ola_clock DROP CONSTRAINT ola_clock_check;

CREATE FUNCTION ola_target(q ticket_queue, priority integer, OUT takeover integer, OUT completion integer) LANGUAGE sql STABLE AS $$
  SELECT coalesce((ARRAY[q.takeover_p1, q.takeover_p2, q.takeover_p3, q.takeover_p4])[priority], q.takeover_minutes),
         coalesce((ARRAY[q.completion_p1, q.completion_p2, q.completion_p3, q.completion_p4])[priority], q.completion_minutes)
$$;

CREATE OR REPLACE FUNCTION track_ola() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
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
      -- Mit der Priorität wechselt auch das Ziel, gerechnet ab dem Eintreffen
      IF NEW.priority IS DISTINCT FROM OLD.priority THEN
        UPDATE ola_clock o SET takeover_minutes = g.takeover, completion_minutes = g.completion
          FROM ticket_queue q, ola_target(q, NEW.priority) g
          WHERE o.id = k.id AND q.id = k.queue_id AND (o.takeover_minutes, o.completion_minutes) IS DISTINCT FROM (g.takeover, g.completion);
      END IF;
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
    SELECT q.tenant_id, NEW.partner_id, NEW.id, q.id, g.takeover, g.completion,
      jsonb_build_object('hours', p.hours, 'timeZone', n.time_zone, 'state', n.federal_state, 'observeHolidays', p.observe_holidays, 'closedDays', p.closed_days, 'pauseReasons', p.pause_reasons),
      CASE WHEN NEW.assignee_id IS NOT NULL AND (reopened OR TG_OP = 'INSERT' OR NEW.assignee_id IS DISTINCT FROM OLD.assignee_id
        OR EXISTS (SELECT 1 FROM ticket_queue_member m WHERE m.queue_id = q.id AND m.user_id = NEW.assignee_id)) THEN now() END,
      CASE WHEN NEW.status = 'approval' OR (NEW.status = 'waiting' AND NEW.wait_reason = ANY (p.pause_reasons)) THEN now() END
    FROM ticket_queue q JOIN tenant n ON n.id = q.tenant_id
      JOIN sla_policy p ON p.tenant_id = q.tenant_id AND CASE WHEN q.hours_policy_id IS NULL THEN p.is_default ELSE p.id = q.hours_policy_id END
      CROSS JOIN LATERAL ola_target(q, NEW.priority) g
    WHERE q.tenant_id = NEW.tenant_id AND q.id = NEW.queue_id AND num_nonnulls(q.takeover_minutes, q.completion_minutes, q.takeover_p1, q.takeover_p2, q.takeover_p3, q.takeover_p4, q.completion_p1, q.completion_p2, q.completion_p3, q.completion_p4) > 0;
  RETURN NULL;
END $$;
DROP TRIGGER task_ola ON task;
CREATE TRIGGER task_ola AFTER INSERT OR UPDATE OF queue_id, assignee_id, status, wait_reason, priority ON task FOR EACH ROW EXECUTE FUNCTION track_ola();
