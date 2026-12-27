-- Eigene Ticketstatus: Namen des Betriebs unterhalb der festen Status „In Arbeit“ und „Wartet“.
-- Regeln, Fristen und Kundenanzeige hängen weiter allein am festen Status.
CREATE TABLE ticket_state (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40),
  status text NOT NULL CHECK (status IN ('in_progress', 'waiting')),
  wait_reason text CHECK (wait_reason IN ('customer', 'supplier', 'appointment')),
  position integer NOT NULL DEFAULT 10 CHECK (position BETWEEN 1 AND 9999),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK ((status = 'waiting') = (wait_reason IS NOT NULL))
);
CREATE UNIQUE INDEX ticket_state_name ON ticket_state (tenant_id, lower(trim(name)));
CREATE TRIGGER ticket_state_touch BEFORE UPDATE ON ticket_state FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER ticket_state_audit AFTER INSERT OR UPDATE OR DELETE ON ticket_state FOR EACH ROW EXECUTE FUNCTION audit_row();
ALTER TABLE ticket_state ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_only ON ticket_state USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT, UPDATE ON ticket_state TO nexora_app;

ALTER TABLE task ADD COLUMN state_id uuid, ADD COLUMN state_name text NOT NULL DEFAULT '',
  ADD FOREIGN KEY (tenant_id, state_id) REFERENCES ticket_state (tenant_id, id);
CREATE INDEX task_state_idx ON task (tenant_id, state_id) WHERE state_id IS NOT NULL;

-- Jeder Wechsel des festen Status, auch durch Kundenantwort oder Automatik, beendet den eigenen Status.
CREATE FUNCTION apply_ticket_state() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s ticket_state;
BEGIN
  IF NEW.state_id IS NOT DISTINCT FROM OLD.state_id AND (NEW.status, NEW.wait_reason) IS DISTINCT FROM (OLD.status, OLD.wait_reason) THEN
    NEW.state_id := NULL;
  END IF;
  IF NEW.state_id IS NULL THEN NEW.state_name := ''; RETURN NEW; END IF;
  SELECT * INTO s FROM ticket_state WHERE id = NEW.state_id AND tenant_id = NEW.tenant_id;
  IF (s.status, s.wait_reason) IS DISTINCT FROM (NEW.status, NEW.wait_reason) THEN
    RAISE EXCEPTION 'state does not match status' USING ERRCODE = 'check_violation';
  END IF;
  NEW.state_name := s.name;
  RETURN NEW;
END $$;
CREATE TRIGGER task_state BEFORE UPDATE OF state_id, status, wait_reason ON task FOR EACH ROW EXECUTE FUNCTION apply_ticket_state();

-- Umbenannt wird auch an laufenden Tickets.
CREATE FUNCTION rename_ticket_state() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE task SET state_name = NEW.name WHERE tenant_id = NEW.tenant_id AND state_id = NEW.id;
  RETURN NULL;
END $$;
CREATE TRIGGER ticket_state_rename AFTER UPDATE OF name ON ticket_state FOR EACH ROW WHEN (OLD.name <> NEW.name) EXECUTE FUNCTION rename_ticket_state();
