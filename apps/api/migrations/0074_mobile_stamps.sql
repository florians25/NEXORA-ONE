-- Stempeln vom Telefon, auch ohne Verbindung: `at` ist die Uhrzeit der Eingabe, `received_at` die nicht änderbare Ankunft auf dem Server.
-- Weichen beide ab, zeigt die Schicht das an.

ALTER TABLE worktime_stamp ADD COLUMN received_at timestamptz;
-- Bisherige Stempel tragen die Uhrzeit des Servers; die Sperre gegen Änderungen ruht nur für dieses eine Nachtragen
ALTER TABLE worktime_stamp DISABLE TRIGGER worktime_stamp_immutable;
UPDATE worktime_stamp SET received_at = at;
ALTER TABLE worktime_stamp ENABLE TRIGGER worktime_stamp_immutable;
ALTER TABLE worktime_stamp ALTER COLUMN received_at SET NOT NULL, ALTER COLUMN received_at SET DEFAULT now();
GRANT INSERT (at) ON worktime_stamp TO nexora_app;

CREATE OR REPLACE FUNCTION apply_worktime_stamp() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s worktime_shift;
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM current_tenant() OR current_partner() IS NOT NULL THEN RAISE EXCEPTION 'tenant mismatch' USING ERRCODE = '42501'; END IF;
  PERFORM worktime_lock(NEW.tenant_id, NEW.user_id);
  -- Genauer rechnet die Anwendung nicht; eine leicht vorgehende Uhr des Telefons stempelt nicht in die Zukunft
  NEW.at := date_trunc('milliseconds', least(NEW.at, now()));
  SELECT * INTO s FROM worktime_shift WHERE tenant_id = NEW.tenant_id AND user_id = NEW.user_id AND ended_at IS NULL AND NOT removed;
  IF (NEW.kind = 'in') <> (s.id IS NULL) OR (NEW.kind = 'break' AND s.break_started_at IS NOT NULL) OR (NEW.kind = 'resume' AND s.break_started_at IS NULL)
     -- Ein nachgereichter Stempel darf nicht vor dem liegen, was die Schicht schon enthält
     OR (NEW.kind <> 'in' AND NEW.at < greatest(s.started_at, s.break_started_at, upper(s.breaks))) THEN
    RAISE EXCEPTION 'stamp does not fit' USING ERRCODE = 'NX532';
  END IF;
  IF NEW.kind <> 'in' AND NEW.at - s.started_at > interval '24 hours' THEN RAISE EXCEPTION 'shift is too long' USING ERRCODE = 'NX534'; END IF;
  IF NEW.kind = 'in' THEN
    INSERT INTO worktime_shift (tenant_id, user_id, started_at) VALUES (NEW.tenant_id, NEW.user_id, NEW.at) RETURNING * INTO s;
  ELSIF NEW.kind = 'break' THEN
    UPDATE worktime_shift SET break_started_at = NEW.at WHERE id = s.id;
  ELSE
    UPDATE worktime_shift SET break_started_at = NULL, ended_at = CASE NEW.kind WHEN 'out' THEN NEW.at END,
        breaks = CASE WHEN s.break_started_at IS NULL THEN breaks ELSE breaks + tstzmultirange(tstzrange(s.break_started_at, NEW.at)) END WHERE id = s.id;
  END IF;
  NEW.shift_id := s.id;
  RETURN NEW;
END $$;
