-- Angenommener Kostenvoranschlag: Überschreitung erkennen, einmal melden und festhalten, wann der Kunde informiert wurde.

-- Voreinstellung des Betriebs, keine Aussage darüber, was rechtlich eine wesentliche Überschreitung ist
ALTER TABLE tenant ADD COLUMN estimate_overrun_percent smallint NOT NULL DEFAULT 15 CHECK (estimate_overrun_percent BETWEEN 1 AND 100);

CREATE TABLE estimate_overrun (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  -- Voranschlag der Werkstatt oder des Vertriebs
  repair_estimate_id uuid,
  quote_id uuid,
  -- Beträge netto, wie sie beim Erkennen galten
  accepted_net numeric(14,2) NOT NULL,
  current_net numeric(14,2) NOT NULL,
  threshold_percent smallint NOT NULL,
  -- gesetzt, sobald jemand den Kunden informiert hat; ab diesem Betrag zählt der nächste Anstieg
  informed_at timestamptz,
  informed_by_name text NOT NULL DEFAULT '',
  informed_net numeric(14,2),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (num_nonnulls(repair_estimate_id, quote_id) = 1),
  CHECK ((informed_at IS NULL) = (informed_net IS NULL) AND (informed_at IS NULL) = (informed_by_name = '')),
  FOREIGN KEY (tenant_id, repair_estimate_id) REFERENCES repair_estimate (tenant_id, id),
  FOREIGN KEY (tenant_id, quote_id) REFERENCES sales_document (tenant_id, id)
);
-- Je Voranschlag ist höchstens eine Überschreitung offen; daran hängt der einmalige Hinweis
CREATE UNIQUE INDEX estimate_overrun_repair_open ON estimate_overrun (tenant_id, repair_estimate_id) WHERE informed_at IS NULL AND repair_estimate_id IS NOT NULL;
CREATE UNIQUE INDEX estimate_overrun_quote_open ON estimate_overrun (tenant_id, quote_id) WHERE informed_at IS NULL AND quote_id IS NOT NULL;
CREATE INDEX estimate_overrun_repair_idx ON estimate_overrun (tenant_id, repair_estimate_id, informed_at) WHERE repair_estimate_id IS NOT NULL;
CREATE INDEX estimate_overrun_quote_idx ON estimate_overrun (tenant_id, quote_id, informed_at) WHERE quote_id IS NOT NULL;

-- „Kunde informiert“ ist ein Nachweis und bleibt, wie er ist
CREATE TRIGGER estimate_overrun_final BEFORE UPDATE ON estimate_overrun FOR EACH ROW WHEN (OLD.informed_at IS NOT NULL) EXECUTE FUNCTION forbid_change();
CREATE TRIGGER estimate_overrun_touch BEFORE UPDATE ON estimate_overrun FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER estimate_overrun_audit AFTER INSERT OR UPDATE OR DELETE ON estimate_overrun FOR EACH ROW EXECUTE FUNCTION audit_row();
ALTER TABLE estimate_overrun ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_only ON estimate_overrun USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT, UPDATE ON estimate_overrun TO nexora_app;

-- Jeder Befehl an einer Reparatur ändert deren Stand; gerechnet wird danach im Hintergrund
CREATE FUNCTION queue_estimate_check() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM repair_estimate WHERE tenant_id = NEW.tenant_id AND order_id = NEW.id AND status = 'accepted') THEN
    INSERT INTO job (tenant_id, kind, key, ref_id, max_attempts) VALUES (NEW.tenant_id, 'estimate.check', 'estimate.check:' || NEW.id, NEW.id, 3)
    ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0 WHERE job.status IN ('done', 'failed', 'discarded');
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER repair_order_estimate_check AFTER UPDATE ON repair_order FOR EACH ROW
  WHEN (NEW.status IN ('diagnosis', 'waiting_approval', 'parts', 'in_repair', 'external', 'quality', 'ready')) EXECUTE FUNCTION queue_estimate_check();

-- Zeiten und Material zu Kundenaufträgen entstehen an vielen Stellen; für sie rechnet ein Lauf alle zehn Minuten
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
  INSERT INTO job (tenant_id, kind, key, max_attempts)
    SELECT DISTINCT tenant_id, 'estimate.check', 'estimate.check', 3 FROM sales_document WHERE estimate AND status = 'accepted'
    UNION SELECT DISTINCT tenant_id, 'estimate.check', 'estimate.check', 3 FROM repair_estimate WHERE status = 'accepted'
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0
    WHERE job.status IN ('done', 'failed', 'discarded') AND job.finished_at < now() - interval '10 minutes';
END $$;
