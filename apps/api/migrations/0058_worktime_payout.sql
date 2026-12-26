-- Ausgezahlte Überstunden: mindern das Stundenkonto im Monat ihres Tages. Reine Aufzeichnung in Minuten, ohne Geldbetrag und ohne Buchung.
CREATE TABLE worktime_payout (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL,
  day date NOT NULL,
  minutes integer NOT NULL CHECK (minutes BETWEEN 1 AND 60000),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  created_by uuid NOT NULL DEFAULT current_actor(),
  created_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  withdrawn_reason text NOT NULL DEFAULT '' CHECK (length(withdrawn_reason) <= 500),
  UNIQUE (tenant_id, id),
  CHECK ((withdrawn_at IS NULL) = (withdrawn_reason = '')),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX worktime_payout_user_idx ON worktime_payout (tenant_id, user_id, day);

-- Unveränderlich bis auf die einmalige Rücknahme; beides nur, solange der Monat und alle späteren offen sind
CREATE FUNCTION check_worktime_payout() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE m date := date_trunc('month', NEW.day)::date;
BEGIN
  PERFORM worktime_lock(NEW.tenant_id, NEW.user_id);
  IF TG_OP = 'UPDATE' AND (OLD.withdrawn_at IS NOT NULL OR NEW.withdrawn_at IS NULL
     OR (to_jsonb(NEW) - 'withdrawn_at' - 'withdrawn_reason') <> (to_jsonb(OLD) - 'withdrawn_at' - 'withdrawn_reason')) THEN
    RAISE EXCEPTION 'Eine Auszahlung ist unveränderlich' USING ERRCODE = '23514';
  END IF;
  IF worktime_month_state(NEW.tenant_id, NEW.user_id, m) = 'closed' THEN RAISE EXCEPTION 'month is closed' USING ERRCODE = 'NX531'; END IF;
  IF m < worktime_closed_until(NEW.tenant_id, NEW.user_id) THEN RAISE EXCEPTION 'a later month is closed' USING ERRCODE = 'NX536'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER worktime_payout_check BEFORE INSERT OR UPDATE ON worktime_payout FOR EACH ROW EXECUTE FUNCTION check_worktime_payout();
CREATE TRIGGER worktime_payout_no_delete BEFORE DELETE ON worktime_payout FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER worktime_payout_no_truncate BEFORE TRUNCATE ON worktime_payout FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
CREATE TRIGGER worktime_payout_audit AFTER INSERT OR UPDATE ON worktime_payout FOR EACH ROW EXECUTE FUNCTION audit_row('minutes', 'note', 'withdrawn_reason');
ALTER TABLE worktime_payout ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_all ON worktime_payout USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT (tenant_id, user_id, day, minutes, note), UPDATE (withdrawn_at, withdrawn_reason) ON worktime_payout TO nexora_app;
