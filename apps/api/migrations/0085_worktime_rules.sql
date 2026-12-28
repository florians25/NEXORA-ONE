-- Arbeitszeit: stundenweise Abwesenheiten, Obergrenze und Verfall von Überstunden. Beides ist ab Werk aus.

-- ── Stundenweise Abwesenheit: von–bis an einem Tag, Ortszeit wie im Arbeitszeitmodell ──
ALTER TABLE absence DROP CONSTRAINT absence_part_check,
  ADD CONSTRAINT absence_part_check CHECK (part IN ('full', 'am', 'pm', 'hours')),
  ADD COLUMN from_time text CHECK (from_time ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  ADD COLUMN to_time text CHECK (to_time ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  ADD CONSTRAINT absence_hours CHECK (num_nonnulls(from_time, to_time) = CASE part WHEN 'hours' THEN 2 ELSE 0 END AND (part <> 'hours' OR from_time < to_time));

-- Stunden dürfen sich mit nichts überschneiden, sonst zählte dieselbe Zeit doppelt. Halbe Tage sind um 12 Uhr getrennt.
CREATE FUNCTION check_absence_overlap() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM worktime_lock(NEW.tenant_id, NEW.user_id);
  IF EXISTS (SELECT 1 FROM absence a WHERE a.tenant_id = NEW.tenant_id AND a.user_id = NEW.user_id AND a.id <> NEW.id AND 'hours' IN (a.part, NEW.part)
      AND a.first_day <= NEW.last_day AND NEW.first_day <= a.last_day
      AND (CASE a.part WHEN 'hours' THEN a.from_time WHEN 'pm' THEN '12:00' ELSE '00:00' END) < (CASE NEW.part WHEN 'hours' THEN NEW.to_time WHEN 'am' THEN '12:00' ELSE '24:00' END)
      AND (CASE NEW.part WHEN 'hours' THEN NEW.from_time WHEN 'pm' THEN '12:00' ELSE '00:00' END) < (CASE a.part WHEN 'hours' THEN a.to_time WHEN 'am' THEN '12:00' ELSE '24:00' END)) THEN
    RAISE EXCEPTION 'absences overlap' USING ERRCODE = 'NX539';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER absence_overlap BEFORE INSERT OR UPDATE ON absence FOR EACH ROW EXECUTE FUNCTION check_absence_overlap();

-- ── Obergrenze und Verfall je Arbeitszeitmodell ──
-- `default` übernimmt die Vorgabe des Betriebs (Zeile ohne Person). `*_from` ist der erste Monat, dessen Abschluss kürzen darf.
ALTER TABLE work_schedule
  ADD COLUMN cap_mode text NOT NULL DEFAULT 'default' CHECK (cap_mode IN ('default', 'off', 'report', 'cut')),
  ADD COLUMN cap_minutes integer CHECK (cap_minutes BETWEEN 0 AND 60000),
  ADD COLUMN cap_from date,
  ADD COLUMN expiry_mode text NOT NULL DEFAULT 'default' CHECK (expiry_mode IN ('default', 'off', 'on')),
  ADD COLUMN expiry_months integer CHECK (expiry_months BETWEEN 1 AND 36),
  ADD COLUMN expiry_from date;
ALTER TABLE work_schedule DISABLE TRIGGER USER;
UPDATE work_schedule SET cap_mode = 'off', expiry_mode = 'off' WHERE user_id IS NULL;
ALTER TABLE work_schedule ENABLE TRIGGER USER;

-- Jede Änderung der Regel wirkt frühestens ab dem nächsten Monat: Bis dahin sieht die Person die Vorwarnung.
CREATE FUNCTION stamp_overtime_rule() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE soonest date := (date_trunc('month', worktime_day(NEW.tenant_id, now())) + interval '1 month')::date;
BEGIN
  IF NEW.user_id IS NULL THEN
    IF NEW.cap_mode = 'default' THEN NEW.cap_mode := 'off'; END IF;
    IF NEW.expiry_mode = 'default' THEN NEW.expiry_mode := 'off'; END IF;
  END IF;
  IF NEW.cap_mode NOT IN ('report', 'cut') THEN NEW.cap_minutes := NULL; END IF;
  IF NEW.expiry_mode <> 'on' THEN NEW.expiry_months := NULL; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.cap_mode IN ('report', 'cut') THEN NEW.cap_from := soonest; END IF;
    IF NEW.expiry_mode = 'on' THEN NEW.expiry_from := soonest; END IF;
  ELSE
    IF (NEW.cap_mode, NEW.cap_minutes) IS DISTINCT FROM (OLD.cap_mode, OLD.cap_minutes) THEN NEW.cap_from := soonest; END IF;
    IF (NEW.expiry_mode, NEW.expiry_months) IS DISTINCT FROM (OLD.expiry_mode, OLD.expiry_months) THEN NEW.expiry_from := soonest; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER work_schedule_overtime BEFORE INSERT OR UPDATE ON work_schedule FOR EACH ROW EXECUTE FUNCTION stamp_overtime_rule();
ALTER TABLE work_schedule
  ADD CHECK (user_id IS NOT NULL OR 'default' NOT IN (cap_mode, expiry_mode)),
  ADD CHECK ((cap_mode IN ('report', 'cut')) = (cap_minutes IS NOT NULL)),
  ADD CHECK ((expiry_mode = 'on') = (expiry_months IS NOT NULL));

-- ── Kürzung: eigene Buchung beim Monatsabschluss mit Grund. Fällt beim Wiederöffnen weg, bleibt aber sichtbar. ──
CREATE TABLE worktime_reduction (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL,
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  kind text NOT NULL CHECK (kind IN ('cap', 'expiry')),
  minutes integer NOT NULL CHECK (minutes > 0),
  -- Grund: überschrittene Obergrenze oder Herkunftsmonat mit Frist
  limit_minutes integer, origin_month date, after_months integer,
  created_by uuid NOT NULL DEFAULT current_actor(),
  created_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  UNIQUE (tenant_id, id),
  CHECK ((kind = 'cap') = (limit_minutes IS NOT NULL) AND num_nonnulls(origin_month, after_months) = CASE kind WHEN 'expiry' THEN 2 ELSE 0 END),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX worktime_reduction_user_idx ON worktime_reduction (tenant_id, user_id, month);
CREATE FUNCTION check_worktime_reduction() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.withdrawn_at IS NOT NULL OR NEW.withdrawn_at IS NULL OR (to_jsonb(NEW) - 'withdrawn_at') <> (to_jsonb(OLD) - 'withdrawn_at') THEN RAISE EXCEPTION 'Eine Kürzung ist unveränderlich' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  PERFORM worktime_lock(NEW.tenant_id, NEW.user_id);
  IF worktime_month_state(NEW.tenant_id, NEW.user_id, NEW.month) = 'closed' THEN RAISE EXCEPTION 'month is closed' USING ERRCODE = 'NX531'; END IF;
  IF NEW.month < worktime_closed_until(NEW.tenant_id, NEW.user_id) THEN RAISE EXCEPTION 'a later month is closed' USING ERRCODE = 'NX536'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER worktime_reduction_check BEFORE INSERT OR UPDATE ON worktime_reduction FOR EACH ROW EXECUTE FUNCTION check_worktime_reduction();
-- Gekürzt wird nur zusammen mit dem Abschluss desselben Monats
CREATE FUNCTION check_worktime_reduction_closed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF worktime_month_state(NEW.tenant_id, NEW.user_id, NEW.month) IS DISTINCT FROM 'closed' AND EXISTS (SELECT 1 FROM worktime_reduction WHERE tenant_id = NEW.tenant_id AND id = NEW.id AND withdrawn_at IS NULL) THEN
    RAISE EXCEPTION 'a reduction needs a closed month' USING ERRCODE = 'NX532';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER worktime_reduction_closed AFTER INSERT ON worktime_reduction DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_worktime_reduction_closed();
CREATE FUNCTION withdraw_worktime_reductions() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM current_tenant() THEN RAISE EXCEPTION 'tenant mismatch' USING ERRCODE = '42501'; END IF;
  UPDATE worktime_reduction SET withdrawn_at = now() WHERE tenant_id = NEW.tenant_id AND user_id = NEW.user_id AND month = NEW.month AND withdrawn_at IS NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER worktime_month_event_reductions AFTER INSERT ON worktime_month_event FOR EACH ROW WHEN (NEW.kind = 'reopened') EXECUTE FUNCTION withdraw_worktime_reductions();
CREATE TRIGGER worktime_reduction_no_delete BEFORE DELETE ON worktime_reduction FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER worktime_reduction_no_truncate BEFORE TRUNCATE ON worktime_reduction FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
CREATE TRIGGER worktime_reduction_audit AFTER INSERT OR UPDATE ON worktime_reduction FOR EACH ROW EXECUTE FUNCTION audit_row('minutes', 'limit_minutes');
ALTER TABLE worktime_reduction ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_all ON worktime_reduction USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT (tenant_id, user_id, month, kind, minutes, limit_minutes, origin_month, after_months) ON worktime_reduction TO nexora_app;

-- ── Vorwarnung: einmal je Kalendertag ab 6 Uhr, nur wo eine Regel gilt ──
CREATE FUNCTION schedule_worktime_jobs() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO job (tenant_id, kind, key, max_attempts)
    SELECT n.id, 'worktime.warn', 'worktime.warn:' || (now() AT TIME ZONE n.time_zone)::date, 5 FROM tenant n
    WHERE extract(hour FROM now() AT TIME ZONE n.time_zone) >= 6 AND EXISTS (SELECT 1 FROM work_schedule w WHERE w.tenant_id = n.id AND (w.cap_mode IN ('report', 'cut') OR w.expiry_mode = 'on'))
  ON CONFLICT (tenant_id, key) DO NOTHING
$$;
REVOKE EXECUTE ON FUNCTION schedule_worktime_jobs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION schedule_worktime_jobs() TO nexora_app;
