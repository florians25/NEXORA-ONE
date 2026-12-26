-- Arbeitszeit: Kommen, Gehen und Pausen, getrennt von der abrechenbaren Zeit (time_entry).
--   NX531 Monat abgeschlossen, NX532 Stempel passt nicht zum Stand, NX533 Schichten überschneiden sich, NX534 Schicht läuft über 24 Stunden

UPDATE role SET permissions = permissions || '{worktime.own}'::text[]
  WHERE key IN ('owner', 'service_desk', 'technician', 'dispatcher', 'sales', 'purchasing', 'accounting') AND NOT 'worktime.own' = ANY(permissions);
UPDATE role SET permissions = permissions || '{worktime.manage}'::text[] WHERE key = 'owner' AND NOT 'worktime.manage' = ANY(permissions);

-- ── Grenzwerte mit Gültigkeit: Eine Gesetzesänderung ist eine neue Zeile, nie eine Änderung ──
CREATE TABLE worktime_rule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  valid_from date NOT NULL,
  source text NOT NULL CHECK (length(trim(source)) BETWEEN 1 AND 500),
  -- alles in Minuten
  break_after integer NOT NULL, break_minutes integer NOT NULL,
  long_break_after integer NOT NULL, long_break_minutes integer NOT NULL,
  break_part integer NOT NULL, max_stretch integer NOT NULL,
  -- leer: die Grenze gilt nicht (mehr)
  day_normal integer, day_max integer, week_max integer,
  average_weeks integer NOT NULL, rest_minutes integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, valid_from),
  CHECK (least(break_after, break_minutes, long_break_minutes, break_part, max_stretch, day_normal, day_max, week_max, average_weeks, rest_minutes) > 0 AND long_break_after > break_after)
);

-- ── Angaben je Person ──
CREATE TABLE worktime_person (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL,
  -- aus für Personen, für die das Arbeitszeitgesetz nicht gilt
  hints boolean NOT NULL DEFAULT true,
  hints_note text NOT NULL DEFAULT '' CHECK (length(hints_note) <= 500),
  -- Pause, die im Arbeitszeitmodell nicht als Lücke steht; mindert nur das Soll, nie die erfasste Zeit
  planned_break integer NOT NULL DEFAULT 0 CHECK (planned_break BETWEEN 0 AND 240),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, user_id),
  CHECK (hints OR trim(hints_note) <> ''),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);

-- ── Schicht: geltender Stand. Die Anwendung liest nur; geschrieben wird allein durch Stempel und Korrekturen. ──
CREATE TABLE worktime_shift (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL,
  -- fachlicher Tag des Beginns in der Zeitzone des Mandanten
  day date NOT NULL,
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  breaks tstzmultirange NOT NULL DEFAULT '{}',
  break_started_at timestamptz,
  corrected boolean NOT NULL DEFAULT false,
  removed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (ended_at > started_at AND ended_at - started_at <= interval '24 hours'),
  CHECK (breaks <@ tstzrange(started_at, ended_at)),
  CHECK (break_started_at IS NULL OR (ended_at IS NULL AND break_started_at >= started_at)),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);
CREATE UNIQUE INDEX worktime_shift_open_idx ON worktime_shift (tenant_id, user_id) WHERE ended_at IS NULL AND NOT removed;
CREATE INDEX worktime_shift_day_idx ON worktime_shift (tenant_id, user_id, day);

-- ── Rohstempel: unveränderlich, Uhrzeit vom Server ──
CREATE TABLE worktime_stamp (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  shift_id uuid NOT NULL,
  user_id uuid NOT NULL DEFAULT current_actor(),
  kind text NOT NULL CHECK (kind IN ('in', 'break', 'resume', 'out')),
  at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, shift_id) REFERENCES worktime_shift (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX worktime_stamp_shift_idx ON worktime_stamp (tenant_id, shift_id, at);

-- ── Korrektur oder Nachtrag: vollständiger neuer Stand mit Begründung und Urheber ──
CREATE TABLE worktime_correction (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  -- leer beim Nachtrag; der Trigger legt die Schicht an
  shift_id uuid NOT NULL,
  user_id uuid NOT NULL,
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  breaks tstzmultirange NOT NULL DEFAULT '{}',
  removed boolean NOT NULL DEFAULT false,
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  created_by uuid NOT NULL DEFAULT current_actor(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, shift_id) REFERENCES worktime_shift (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX worktime_correction_shift_idx ON worktime_correction (tenant_id, shift_id, created_at);

-- ── Monat: Bestätigen, Abschließen, Wiederöffnen. Es gilt der jüngste Eintrag. ──
CREATE TABLE worktime_month_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  user_id uuid NOT NULL,
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  -- changed: nach der Bestätigung geändert, sie gilt nicht mehr
  kind text NOT NULL CHECK (kind IN ('confirmed', 'changed', 'closed', 'reopened')),
  reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 500),
  -- Summen in Minuten beim Bestätigen und Abschließen; targets hält beim Abschluss das Soll je Tag fest
  target_minutes integer, work_minutes integer, break_minutes integer, targets jsonb,
  created_by uuid NOT NULL DEFAULT current_actor(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (kind <> 'reopened' OR trim(reason) <> ''),
  CHECK ((kind IN ('confirmed', 'closed')) = (num_nonnulls(target_minutes, work_minutes, break_minutes) = 3) AND (kind = 'closed') = (targets IS NOT NULL)),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX worktime_month_event_idx ON worktime_month_event (tenant_id, user_id, month, seq DESC);

-- ── Regeln der Datenbank ──
-- Alle Schreibvorgänge zur Arbeitszeit einer Person laufen nacheinander
CREATE FUNCTION worktime_lock(p_tenant uuid, p_user uuid) RETURNS void LANGUAGE sql AS
$$ SELECT pg_advisory_xact_lock(hashtextextended('worktime' || p_tenant || p_user, 0)) $$;

CREATE FUNCTION worktime_day(p_tenant uuid, p_at timestamptz) RETURNS date LANGUAGE sql STABLE AS
$$ SELECT (p_at AT TIME ZONE time_zone)::date FROM tenant WHERE id = p_tenant $$;

CREATE FUNCTION worktime_month_state(p_tenant uuid, p_user uuid, p_month date) RETURNS text LANGUAGE sql STABLE AS
$$ SELECT kind FROM worktime_month_event WHERE tenant_id = p_tenant AND user_id = p_user AND month = p_month ORDER BY seq DESC LIMIT 1 $$;

CREATE FUNCTION check_worktime_shift() RETURNS trigger LANGUAGE plpgsql AS $$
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
    IF state = 'confirmed' THEN INSERT INTO worktime_month_event (tenant_id, user_id, month, kind) VALUES (NEW.tenant_id, NEW.user_id, m, 'changed'); END IF;
  END LOOP;
  RETURN NEW;
END $$;
CREATE TRIGGER worktime_shift_check BEFORE INSERT OR UPDATE ON worktime_shift FOR EACH ROW EXECUTE FUNCTION check_worktime_shift();

-- Ein Stempel führt die offene Schicht der Person fort
CREATE FUNCTION apply_worktime_stamp() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s worktime_shift;
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM current_tenant() OR current_partner() IS NOT NULL THEN RAISE EXCEPTION 'tenant mismatch' USING ERRCODE = '42501'; END IF;
  PERFORM worktime_lock(NEW.tenant_id, NEW.user_id);
  -- Genauer rechnet die Anwendung nicht; so bleiben Pausen beim Korrigieren innerhalb der Schicht
  NEW.at := date_trunc('milliseconds', NEW.at);
  SELECT * INTO s FROM worktime_shift WHERE tenant_id = NEW.tenant_id AND user_id = NEW.user_id AND ended_at IS NULL AND NOT removed;
  IF (NEW.kind = 'in') <> (s.id IS NULL) OR (NEW.kind = 'break' AND s.break_started_at IS NOT NULL) OR (NEW.kind = 'resume' AND s.break_started_at IS NULL) THEN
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
CREATE TRIGGER worktime_stamp_apply BEFORE INSERT ON worktime_stamp FOR EACH ROW EXECUTE FUNCTION apply_worktime_stamp();

CREATE FUNCTION apply_worktime_correction() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s worktime_shift;
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM current_tenant() OR current_partner() IS NOT NULL THEN RAISE EXCEPTION 'tenant mismatch' USING ERRCODE = '42501'; END IF;
  PERFORM worktime_lock(NEW.tenant_id, NEW.user_id);
  IF NEW.shift_id IS NULL THEN
    IF NEW.removed OR NEW.ended_at IS NULL THEN RAISE EXCEPTION 'entry is incomplete' USING ERRCODE = 'check_violation'; END IF;
    INSERT INTO worktime_shift (tenant_id, user_id, started_at, ended_at, breaks, corrected) VALUES (NEW.tenant_id, NEW.user_id, NEW.started_at, NEW.ended_at, NEW.breaks, true) RETURNING * INTO s;
    NEW.shift_id := s.id;
    RETURN NEW;
  END IF;
  SELECT * INTO s FROM worktime_shift WHERE tenant_id = NEW.tenant_id AND id = NEW.shift_id AND user_id = NEW.user_id FOR UPDATE;
  -- Nur eine laufende Schicht darf ohne Ende bleiben
  IF s.id IS NULL OR s.removed OR (NEW.ended_at IS NULL AND s.ended_at IS NOT NULL) THEN RAISE EXCEPTION 'shift cannot be corrected' USING ERRCODE = 'NX532'; END IF;
  UPDATE worktime_shift SET started_at = NEW.started_at, ended_at = NEW.ended_at, breaks = NEW.breaks, removed = NEW.removed, corrected = true,
      break_started_at = CASE WHEN NEW.ended_at IS NULL AND NOT NEW.removed THEN break_started_at END WHERE id = s.id;
  RETURN NEW;
END $$;
CREATE TRIGGER worktime_correction_apply BEFORE INSERT ON worktime_correction FOR EACH ROW EXECUTE FUNCTION apply_worktime_correction();

CREATE FUNCTION check_worktime_month() RETURNS trigger LANGUAGE plpgsql AS $$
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
  RETURN NEW;
END $$;
CREATE TRIGGER worktime_month_event_check BEFORE INSERT ON worktime_month_event FOR EACH ROW EXECUTE FUNCTION check_worktime_month();

-- ── Audit, Versionen, Zeilenrechte ──
CREATE TRIGGER worktime_person_touch BEFORE UPDATE ON worktime_person FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER worktime_shift_touch BEFORE UPDATE ON worktime_shift FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER worktime_rule_audit AFTER INSERT ON worktime_rule FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER worktime_person_audit AFTER INSERT OR UPDATE OR DELETE ON worktime_person FOR EACH ROW EXECUTE FUNCTION audit_row('hints_note');
-- Das Protokoll sehen auch Personen ohne Einblick in Arbeitszeiten: Uhrzeiten und Begründungen stehen nur in den Tabellen selbst
CREATE TRIGGER worktime_shift_audit AFTER INSERT OR UPDATE OR DELETE ON worktime_shift FOR EACH ROW EXECUTE FUNCTION audit_row('day', 'started_at', 'ended_at', 'breaks', 'break_started_at');
CREATE TRIGGER worktime_stamp_audit AFTER INSERT ON worktime_stamp FOR EACH ROW EXECUTE FUNCTION audit_row('at', 'kind');
CREATE TRIGGER worktime_correction_audit AFTER INSERT ON worktime_correction FOR EACH ROW EXECUTE FUNCTION audit_row('started_at', 'ended_at', 'breaks', 'reason');
CREATE TRIGGER worktime_month_event_audit AFTER INSERT ON worktime_month_event FOR EACH ROW EXECUTE FUNCTION audit_row('seq', 'reason', 'target_minutes', 'work_minutes', 'break_minutes', 'targets');
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['worktime_rule', 'worktime_person', 'worktime_shift', 'worktime_stamp', 'worktime_correction', 'worktime_month_event'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['worktime_rule', 'worktime_stamp', 'worktime_correction', 'worktime_month_event'] LOOP
    EXECUTE format('CREATE TRIGGER %I_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t, t);
    EXECUTE format('CREATE TRIGGER %I_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_change()', t, t);
  END LOOP;
END $$;
GRANT SELECT ON worktime_rule, worktime_shift, worktime_stamp, worktime_correction, worktime_month_event TO nexora_app;
GRANT SELECT, INSERT, UPDATE ON worktime_person TO nexora_app;
-- Uhrzeit und Urheber setzt die Datenbank, nicht die Anwendung
GRANT INSERT (tenant_id, kind) ON worktime_stamp TO nexora_app;
GRANT INSERT (tenant_id, shift_id, user_id, started_at, ended_at, breaks, removed, reason) ON worktime_correction TO nexora_app;
GRANT INSERT (tenant_id, user_id, month, kind, reason, target_minutes, work_minutes, break_minutes, targets) ON worktime_month_event TO nexora_app;

-- ── Grenzwerte je Mandant; auch beim Anlegen neuer Mandanten aufgerufen ──
CREATE FUNCTION provision_worktime(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO worktime_rule (tenant_id, valid_from, source, break_after, break_minutes, long_break_after, long_break_minutes, break_part, max_stretch, day_normal, day_max, average_weeks, rest_minutes) VALUES
    (p_tenant, '1994-07-01', 'ArbZG §§ 3, 4, 5, 9 (aus Fachwissen übernommen, nicht am Gesetzestext geprüft)', 360, 30, 540, 45, 15, 360, 480, 600, 24, 660);
$$;
REVOKE EXECUTE ON FUNCTION provision_worktime(uuid) FROM PUBLIC;
SELECT provision_worktime(id) FROM tenant;
