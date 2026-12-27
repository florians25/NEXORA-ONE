-- Wiederkehrende Tickets, Nachfassen beim Kunden, geplanter Aufwand; Reparaturvorlagen, Nachbesserung und Abholerinnerung.

-- ── Wiederkehrende Tickets ──
CREATE TABLE ticket_schedule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  category_id uuid,
  queue_id uuid,
  assignee_id uuid,
  step_template_id uuid,
  estimated_minutes integer CHECK (estimated_minutes BETWEEN 1 AND 60000),
  unit text NOT NULL DEFAULT 'month' CHECK (unit IN ('week', 'month', 'year')),
  count integer NOT NULL DEFAULT 1 CHECK (count BETWEEN 1 AND 60),
  first_on date NOT NULL,
  -- immer vom ersten Termin gerechnet, damit Monatsenden nicht wandern
  next_on date NOT NULL,
  ends_on date CHECK (ends_on >= first_on),
  last_on date,
  last_error text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES ticket_category (tenant_id, id),
  FOREIGN KEY (tenant_id, queue_id) REFERENCES ticket_queue (tenant_id, id),
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, step_template_id) REFERENCES step_template (tenant_id, id)
);
CREATE INDEX ticket_schedule_due ON ticket_schedule (tenant_id, next_on) WHERE active;
CREATE INDEX ticket_schedule_partner ON ticket_schedule (tenant_id, partner_id);

-- ── Ticket: Herkunft, Aufwand, Nachfassen ──
ALTER TABLE task
  ADD COLUMN schedule_id uuid,
  ADD COLUMN estimated_minutes integer CHECK (estimated_minutes BETWEEN 1 AND 60000),
  -- seit wann die Antwort des Kunden aussteht und wann zuletzt nachgefragt wurde
  ADD COLUMN waiting_since timestamptz,
  ADD COLUMN nudged_at timestamptz,
  ADD FOREIGN KEY (tenant_id, schedule_id) REFERENCES ticket_schedule (tenant_id, id);
CREATE INDEX task_schedule_idx ON task (tenant_id, schedule_id) WHERE schedule_id IS NOT NULL;
CREATE INDEX task_waiting_idx ON task (tenant_id, waiting_since) WHERE waiting_since IS NOT NULL;
UPDATE task SET waiting_since = now() WHERE status = 'waiting' AND wait_reason = 'customer';
CREATE FUNCTION track_waiting() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'waiting' AND NEW.wait_reason = 'customer' THEN NEW.waiting_since := coalesce(NEW.waiting_since, now());
  ELSE NEW.waiting_since := NULL; NEW.nudged_at := NULL; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER task_waiting BEFORE UPDATE OF status, wait_reason ON task FOR EACH ROW EXECUTE FUNCTION track_waiting();

ALTER TABLE itsm_settings
  -- NULL = ausgeschaltet
  ADD COLUMN followup_days integer CHECK (followup_days BETWEEN 1 AND 90),
  ADD COLUMN followup_close_days integer CHECK (followup_close_days BETWEEN 1 AND 90),
  ADD COLUMN followup_text text NOT NULL DEFAULT E'Guten Tag,\n\nzu diesem Ticket fehlt uns noch Ihre Antwort. Bitte melden Sie sich kurz, damit wir weitermachen können. Hat sich das Anliegen erledigt, genügt eine kurze Nachricht.'
    CHECK (length(trim(followup_text)) BETWEEN 1 AND 5000),
  ADD CHECK (followup_close_days IS NULL OR followup_days IS NOT NULL);

/* Zuletzt vom Team geschrieben oder auf „Wartet auf Kunde“ gestellt: ab dann zählt die Wartezeit. */
CREATE FUNCTION waiting_from(t task) RETURNS timestamptz LANGUAGE sql STABLE AS $$
  SELECT greatest(t.waiting_since, (SELECT max(m.created_at) FROM task_message m WHERE m.tenant_id = t.tenant_id AND m.task_id = t.id AND m.visibility = 'public' AND NOT m.from_customer AND m.author_id IS NOT NULL))
$$;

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
  -- Fällige Wiederholungen; nach einem Fehler erst in einer Stunde wieder
  INSERT INTO job (tenant_id, kind, key, max_attempts)
    SELECT DISTINCT s.tenant_id, 'itsm.recurring', 'itsm.recurring', 3 FROM ticket_schedule s JOIN tenant n ON n.id = s.tenant_id
    WHERE s.active AND s.next_on <= (now() AT TIME ZONE n.time_zone)::date AND (s.ends_on IS NULL OR s.next_on <= s.ends_on)
      AND (s.last_error = '' OR s.updated_at < now() - interval '1 hour')
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0
    WHERE job.status = 'done' OR (job.status IN ('failed', 'discarded') AND job.finished_at < now() - interval '1 hour');
  INSERT INTO job (tenant_id, kind, key, max_attempts)
    SELECT DISTINCT s.tenant_id, 'itsm.followup', 'itsm.followup', 3 FROM itsm_settings s JOIN task t ON t.tenant_id = s.tenant_id
    WHERE s.followup_days IS NOT NULL AND t.waiting_since < now() - make_interval(days => least(s.followup_days, coalesce(s.followup_close_days, s.followup_days)))
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0
    WHERE job.status IN ('done', 'failed', 'discarded') AND job.finished_at < now() - interval '1 hour';
  DELETE FROM event_delivery WHERE created_at < now() - interval '90 days';
END $$;

-- ── Reparaturvorlagen ──
CREATE TABLE repair_template (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  diagnosis text NOT NULL DEFAULT '',
  work_summary text NOT NULL DEFAULT '',
  -- je Zeile ein Prüfpunkt, "!" am Anfang macht ihn zur Pflicht
  diagnosis_checks text NOT NULL DEFAULT '',
  quality_checks text NOT NULL DEFAULT '',
  flat_price numeric(14,2) CHECK (flat_price >= 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX repair_template_name ON repair_template (tenant_id, lower(trim(name)));
CREATE TABLE repair_template_part (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  template_id uuid NOT NULL,
  product_id uuid NOT NULL,
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, template_id, product_id),
  FOREIGN KEY (tenant_id, template_id) REFERENCES repair_template (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id)
);
CREATE INDEX repair_template_part_product ON repair_template_part (tenant_id, product_id);

-- ── Nachbesserung und Abholung ──
ALTER TABLE repair_order
  ADD COLUMN rework_of_id uuid,
  ADD COLUMN pickup_reminded_at timestamptz,
  ADD COLUMN pickup_reminders integer NOT NULL DEFAULT 0,
  ADD FOREIGN KEY (tenant_id, partner_id, rework_of_id) REFERENCES repair_order (tenant_id, partner_id, id),
  ADD CHECK (rework_of_id <> id);
CREATE INDEX repair_order_rework ON repair_order (tenant_id, partner_id, rework_of_id) WHERE rework_of_id IS NOT NULL;
ALTER TABLE repair_settings
  ADD COLUMN pickup_reminder_days integer CHECK (pickup_reminder_days BETWEEN 1 AND 90),
  -- so lange nach der Fertigmeldung weist die Reparatur auf eine mögliche Nachbesserung hin
  ADD COLUMN rework_months integer NOT NULL DEFAULT 24 CHECK (rework_months BETWEEN 1 AND 60);
ALTER TABLE repair_event DROP CONSTRAINT repair_event_kind_check,
  ADD CONSTRAINT repair_event_kind_check CHECK (kind IN ('status', 'estimate', 'decision', 'part', 'exchange', 'rma', 'loan', 'erasure', 'handover', 'template', 'rework', 'reminder'));
ALTER TABLE notice_settings DROP CONSTRAINT notice_settings_disabled_events_check,
  ADD CONSTRAINT notice_settings_disabled_events_check CHECK (disabled_events <@ ARRAY['visit_planned','visit_confirmed','visit_moved','visit_cancelled','visit_reminder','repair_estimate','repair_ready','repair_pickup','repair_returned']);

-- Wird das Gerät nach der Fertigmeldung noch einmal geöffnet, beginnt die Abholung neu.
CREATE FUNCTION reset_pickup() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.pickup_reminded_at := NULL; NEW.pickup_reminders := 0;
  RETURN NEW;
END $$;
CREATE TRIGGER repair_order_pickup BEFORE UPDATE OF status ON repair_order FOR EACH ROW WHEN (NEW.status = 'ready' AND OLD.status <> 'ready') EXECUTE FUNCTION reset_pickup();

CREATE OR REPLACE FUNCTION schedule_repair_jobs() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO job (tenant_id, kind, key, max_attempts)
    SELECT DISTINCT tenant_id, 'maintenance.run', 'maintenance.run', 3 FROM maintenance_plan WHERE active
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0
    WHERE job.status IN ('done', 'failed', 'discarded') AND job.finished_at < now() - interval '1 hour';
  -- höchstens drei Erinnerungen je Fertigmeldung
  INSERT INTO job (tenant_id, kind, key, ref_id, max_attempts)
    SELECT o.tenant_id, 'repair.pickup', 'repair.pickup:' || o.id, o.id, 3 FROM repair_order o JOIN repair_settings s ON s.tenant_id = o.tenant_id JOIN notice_settings k ON k.tenant_id = o.tenant_id
    WHERE o.status = 'ready' AND o.pickup_reminders < 3 AND NOT 'repair_pickup' = ANY (k.disabled_events) AND coalesce(o.pickup_reminded_at, o.finished_at) < now() - make_interval(days => s.pickup_reminder_days)
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0
    WHERE job.status IN ('done', 'failed', 'discarded') AND job.finished_at < now() - interval '12 hours';
END $$;

-- ── Für wen eingetroffene Ware bestimmt ist ──
-- Verteilt wie bei der Reservierung in der Reihenfolge des Bedarfs; Beschädigtes und Zurückgenommenes gehört niemandem.
CREATE VIEW goods_receipt_share WITH (security_invoker = true) AS
  WITH got AS (
    SELECT i.*, coalesce((SELECT sum(CASE WHEN x.kind = 'receipt' THEN g.quantity WHEN x.replacement THEN -g.quantity ELSE 0 END) FROM goods_receipt_item g JOIN goods_receipt x ON x.id = g.receipt_id
        WHERE g.order_item_id = i.order_item_id AND x.kind IN ('receipt', 'return') AND (g.created_at, g.position) < (i.created_at, i.position) AND NOT EXISTS (SELECT 1 FROM goods_receipt u WHERE u.reverses_id = x.id)), 0) AS before
    FROM goods_receipt_item i JOIN goods_receipt r ON r.id = i.receipt_id
    WHERE r.kind = 'receipt' AND i.condition = 'ok' AND i.inspection <> 'failed' AND NOT EXISTS (SELECT 1 FROM goods_receipt u WHERE u.reverses_id = r.id)
  ), demand AS (
    SELECT f.*, sum(f.quantity) OVER (PARTITION BY f.order_item_id ORDER BY f.needed_on NULLS LAST, f.created_at, f.request_id) AS upto FROM purchase_item_reference f WHERE f.kind IN ('repair', 'service_order')
  )
  SELECT g.tenant_id, g.receipt_id, g.id AS receipt_item_id, d.kind, d.document_id, d.number, d.request_id, (least(g.before + g.quantity, d.upto) - greatest(g.before, d.upto - d.quantity))::numeric(14,3) AS quantity
  FROM got g JOIN demand d ON d.order_item_id = g.order_item_id
  WHERE least(g.before + g.quantity, d.upto) > greatest(g.before, d.upto - d.quantity);
GRANT SELECT ON goods_receipt_share TO nexora_app;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ticket_schedule','repair_template'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['ticket_schedule','repair_template','repair_template_part'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_only ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON ticket_schedule, repair_template, repair_template_part TO nexora_app;
