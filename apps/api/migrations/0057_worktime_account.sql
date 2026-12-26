-- Stundenkonto: Übertrag in den nächsten Monat, Anfangssaldo, Abschluss der Reihe nach. Halbe Abwesenheitstage.

-- ── Halbe Tage ──
ALTER TABLE absence ADD COLUMN part text NOT NULL DEFAULT 'full' CHECK (part IN ('full', 'am', 'pm')),
  ADD CONSTRAINT absence_half_single_day CHECK (part = 'full' OR first_day = last_day);

-- ── Stundenkonto ──
-- Stand vor dem ersten erfassten Tag, etwa aus der bisherigen Zeiterfassung
ALTER TABLE worktime_person ADD COLUMN opening_minutes integer NOT NULL DEFAULT 0 CHECK (opening_minutes BETWEEN -60000 AND 60000);
-- Stand am Monatsende, beim Abschluss festgehalten; spätere Monate rechnen von hier weiter
ALTER TABLE worktime_month_event ADD COLUMN account_minutes integer;
GRANT INSERT (account_minutes) ON worktime_month_event TO nexora_app;
DROP TRIGGER worktime_month_event_audit ON worktime_month_event;
CREATE TRIGGER worktime_month_event_audit AFTER INSERT ON worktime_month_event FOR EACH ROW EXECUTE FUNCTION audit_row('seq', 'reason', 'target_minutes', 'work_minutes', 'break_minutes', 'targets', 'account_minutes');

-- Jüngster abgeschlossener Monat einer Person
CREATE FUNCTION worktime_closed_until(p_tenant uuid, p_user uuid) RETURNS date LANGUAGE sql STABLE AS $$
  SELECT max(month) FROM (SELECT DISTINCT ON (month) month, kind FROM worktime_month_event WHERE tenant_id = p_tenant AND user_id = p_user ORDER BY month, seq DESC) x WHERE kind = 'closed'
$$;

CREATE OR REPLACE FUNCTION check_worktime_shift() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE m date; state text;
BEGIN
  NEW.day := worktime_day(NEW.tenant_id, NEW.started_at);
  IF NOT NEW.removed AND EXISTS (SELECT 1 FROM worktime_shift s WHERE s.tenant_id = NEW.tenant_id AND s.user_id = NEW.user_id AND s.id <> NEW.id AND NOT s.removed
       AND s.started_at < coalesce(NEW.ended_at, 'infinity') AND NEW.started_at < coalesce(s.ended_at, 'infinity')) THEN
    RAISE EXCEPTION 'shifts overlap' USING ERRCODE = 'NX533';
  END IF;
  -- Betroffen sind der alte und der neue Monat
  FOR m IN SELECT DISTINCT date_trunc('month', d)::date FROM unnest(CASE TG_OP WHEN 'UPDATE' THEN ARRAY[OLD.day, NEW.day] ELSE ARRAY[NEW.day] END) d LOOP
    state := worktime_month_state(NEW.tenant_id, NEW.user_id, m);
    IF state = 'closed' THEN RAISE EXCEPTION 'month is closed' USING ERRCODE = 'NX531'; END IF;
    -- Der festgehaltene Stand eines späteren Monats enthält diesen Monat schon
    IF m < worktime_closed_until(NEW.tenant_id, NEW.user_id) THEN RAISE EXCEPTION 'a later month is closed' USING ERRCODE = 'NX536'; END IF;
    IF state = 'confirmed' THEN INSERT INTO worktime_month_event (tenant_id, user_id, month, kind) VALUES (NEW.tenant_id, NEW.user_id, m, 'changed'); END IF;
  END LOOP;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION check_worktime_month() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE state text; month_end date := (NEW.month + interval '1 month')::date;
BEGIN
  PERFORM worktime_lock(NEW.tenant_id, NEW.user_id);
  state := worktime_month_state(NEW.tenant_id, NEW.user_id, NEW.month);
  IF state = 'closed' AND NEW.kind <> 'reopened' THEN RAISE EXCEPTION 'month is closed' USING ERRCODE = 'NX531'; END IF;
  IF (NEW.kind = 'reopened' AND state IS DISTINCT FROM 'closed') OR (NEW.kind = 'confirmed' AND NEW.created_by <> NEW.user_id) THEN RAISE EXCEPTION 'wrong month state' USING ERRCODE = 'NX532'; END IF;
  IF NEW.kind IN ('confirmed', 'closed') AND (worktime_day(NEW.tenant_id, now()) < month_end
       OR EXISTS (SELECT 1 FROM worktime_shift s WHERE s.tenant_id = NEW.tenant_id AND s.user_id = NEW.user_id AND s.ended_at IS NULL AND NOT s.removed AND s.day >= NEW.month AND s.day < month_end)) THEN
    RAISE EXCEPTION 'month is not over' USING ERRCODE = 'NX532';
  END IF;
  -- Der Übertrag stimmt nur, wenn Monate der Reihe nach abgeschlossen und rückwärts wieder geöffnet werden
  IF NEW.kind IN ('closed', 'reopened') AND NEW.month < worktime_closed_until(NEW.tenant_id, NEW.user_id) THEN RAISE EXCEPTION 'a later month is closed' USING ERRCODE = 'NX536'; END IF;
  IF NEW.kind = 'closed' THEN
    IF NEW.account_minutes IS NULL THEN RAISE EXCEPTION 'account balance is missing' USING ERRCODE = 'not_null_violation'; END IF;
    IF EXISTS (SELECT 1 FROM generate_series((SELECT date_trunc('month', min(s.day)) FROM worktime_shift s WHERE s.tenant_id = NEW.tenant_id AND s.user_id = NEW.user_id AND NOT s.removed), NEW.month - interval '1 month', interval '1 month') m
        WHERE worktime_month_state(NEW.tenant_id, NEW.user_id, m::date) IS DISTINCT FROM 'closed') THEN
      RAISE EXCEPTION 'an earlier month is open' USING ERRCODE = 'NX535';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION check_worktime_opening() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.opening_minutes <> (CASE TG_OP WHEN 'UPDATE' THEN OLD.opening_minutes ELSE 0 END) AND worktime_closed_until(NEW.tenant_id, NEW.user_id) IS NOT NULL THEN
    RAISE EXCEPTION 'opening balance is fixed' USING ERRCODE = 'NX537';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER worktime_person_opening BEFORE INSERT OR UPDATE ON worktime_person FOR EACH ROW EXECUTE FUNCTION check_worktime_opening();
