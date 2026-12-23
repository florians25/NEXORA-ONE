-- Serviceaufträge, Disposition, Zeiterfassung und Leistungsnachweise.

-- Fachliche Fehlercodes der Trigger, in errors.ts übersetzt:
--   NX001 Auftrag nicht mehr änderbar, NX002 Termin überschneidet sich, NX003 Zeiten überschneiden sich, NX004 Rohzeit unveränderlich

-- ── Stammdaten für Einsatz und Zeit ──
CREATE TABLE qualification (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);
CREATE TABLE user_qualification (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL,
  qualification_id uuid NOT NULL,
  valid_until date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, user_id, qualification_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, qualification_id) REFERENCES qualification (tenant_id, id)
);
CREATE INDEX user_qualification_idx ON user_qualification (tenant_id, qualification_id);

-- Planbare Arbeitszeit; user_id NULL ist die Vorgabe für alle ohne eigenen Eintrag
CREATE TABLE work_schedule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid,
  hours jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE NULLS NOT DISTINCT (tenant_id, user_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);
-- Ganze Kalendertage. Bewusst ohne Krankheit als Grund: für die Planung genügt "nicht verfügbar".
CREATE TABLE absence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL,
  kind text NOT NULL DEFAULT 'unavailable' CHECK (kind IN ('vacation', 'training', 'unavailable')),
  first_day date NOT NULL,
  last_day date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  CHECK (last_day >= first_day AND last_day - first_day <= 730),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX absence_user_idx ON absence (tenant_id, user_id, first_day);

CREATE TABLE activity_type (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  billable boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);
-- Genau eine Zeile je Mandant. Wirkt nur auf abrechenbare Minuten, nie auf Rohzeiten.
CREATE TABLE time_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES tenant,
  rounding_minutes integer NOT NULL DEFAULT 15 CHECK (rounding_minutes BETWEEN 1 AND 60),
  rounding_mode text NOT NULL DEFAULT 'up' CHECK (rounding_mode IN ('up', 'nearest')),
  minimum_minutes integer NOT NULL DEFAULT 0 CHECK (minimum_minutes BETWEEN 0 AND 480),
  -- ab dieser Laufzeit gilt ein Zeitabschnitt als vermutlich vergessen
  forgotten_after_minutes integer NOT NULL DEFAULT 600 CHECK (forgotten_after_minutes BETWEEN 60 AND 1440),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1
);
-- Eine Zeile je Prüfpunkt; Pflichtpunkte beginnen mit "!"
CREATE TABLE checklist_template (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  items text NOT NULL CHECK (length(trim(items)) > 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);

-- ── Wiederkehrende Wartung ──
CREATE TABLE maintenance_plan (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  site_id uuid,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  checklist_template_id uuid,
  planned_minutes integer NOT NULL DEFAULT 60 CHECK (planned_minutes BETWEEN 5 AND 14400),
  interval_unit text NOT NULL CHECK (interval_unit IN ('week', 'month', 'year')),
  interval_count integer NOT NULL DEFAULT 1 CHECK (interval_count BETWEEN 1 AND 60),
  -- Fälligkeit = first_due + occurrences × Intervall: rechnet immer vom Anfang, damit Monatsenden nicht wandern
  first_due date NOT NULL,
  occurrences integer NOT NULL DEFAULT 0 CHECK (occurrences >= 0),
  next_due date NOT NULL,
  lead_days integer NOT NULL DEFAULT 14 CHECK (lead_days BETWEEN 0 AND 365),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, site_id) REFERENCES site (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, checklist_template_id) REFERENCES checklist_template (tenant_id, id)
);
CREATE INDEX maintenance_plan_partner_idx ON maintenance_plan (tenant_id, partner_id, site_id);
CREATE INDEX maintenance_plan_template_idx ON maintenance_plan (tenant_id, checklist_template_id);
CREATE INDEX maintenance_plan_due_idx ON maintenance_plan (tenant_id, next_due) WHERE active;

-- ── Serviceauftrag ──
CREATE TABLE service_order (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  type text NOT NULL CHECK (type IN ('remote', 'onsite', 'installation', 'maintenance', 'project')),
  partner_id uuid NOT NULL,
  site_id uuid,
  contact_id uuid,
  task_id uuid,
  plan_id uuid,
  plan_day date,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  -- intern, nie für Kunden und nie im Leistungsnachweis
  internal_note text NOT NULL DEFAULT '',
  priority smallint NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 4),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'scheduled', 'in_progress', 'on_hold', 'completed', 'closed', 'cancelled')),
  status_note text NOT NULL DEFAULT '',
  lead_id uuid,
  planned_minutes integer NOT NULL DEFAULT 60 CHECK (planned_minutes BETWEEN 5 AND 14400),
  due_on date,
  work_summary text NOT NULL DEFAULT '',
  completed_at timestamptz,
  closed_at timestamptz,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, id),
  UNIQUE (tenant_id, number),
  -- Wartung: je Plan und Fälligkeit höchstens ein Auftrag, auch bei gleichzeitigem Erzeugen
  UNIQUE (tenant_id, plan_id, plan_day),
  CHECK ((plan_id IS NULL) = (plan_day IS NULL)),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, site_id) REFERENCES site (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, contact_id) REFERENCES contact (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, plan_id) REFERENCES maintenance_plan (tenant_id, id),
  FOREIGN KEY (tenant_id, lead_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX service_order_partner_idx ON service_order (tenant_id, partner_id, created_at DESC);
CREATE INDEX service_order_site_idx ON service_order (tenant_id, partner_id, site_id);
CREATE INDEX service_order_contact_idx ON service_order (tenant_id, partner_id, contact_id);
CREATE INDEX service_order_task_idx ON service_order (tenant_id, partner_id, task_id);
CREATE INDEX service_order_lead_idx ON service_order (tenant_id, lead_id);
CREATE INDEX service_order_open_idx ON service_order (tenant_id, status, due_on) WHERE status NOT IN ('closed', 'cancelled');

CREATE TABLE service_order_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  order_id uuid NOT NULL,
  position integer NOT NULL DEFAULT 0,
  kind text NOT NULL DEFAULT 'task' CHECK (kind IN ('task', 'check')),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 300),
  required boolean NOT NULL DEFAULT false,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'done', 'not_applicable')),
  -- erscheint im Leistungsnachweis
  result text NOT NULL DEFAULT '',
  done_by_name text NOT NULL DEFAULT '',
  done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  CHECK ((state = 'open') = (done_at IS NULL)),
  FOREIGN KEY (tenant_id, partner_id, order_id) REFERENCES service_order (tenant_id, partner_id, id)
);
CREATE INDEX service_order_item_idx ON service_order_item (tenant_id, partner_id, order_id, position);

CREATE TABLE service_order_ci (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  order_id uuid NOT NULL,
  ci_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, order_id, ci_id),
  FOREIGN KEY (tenant_id, partner_id, order_id) REFERENCES service_order (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, ci_id) REFERENCES configuration_item (tenant_id, partner_id, id)
);
CREATE INDEX service_order_ci_order_idx ON service_order_ci (tenant_id, partner_id, order_id);
CREATE INDEX service_order_ci_ci_idx ON service_order_ci (tenant_id, partner_id, ci_id);

CREATE TABLE service_order_qualification (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  order_id uuid NOT NULL,
  qualification_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, order_id, qualification_id),
  FOREIGN KEY (tenant_id, partner_id, order_id) REFERENCES service_order (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, qualification_id) REFERENCES qualification (tenant_id, id)
);
CREATE INDEX service_order_qualification_order_idx ON service_order_qualification (tenant_id, partner_id, order_id);
CREATE INDEX service_order_qualification_idx ON service_order_qualification (tenant_id, qualification_id);

-- Dokumentierte Aufwände. Keine Lagerbuchung, keine Rechnungsposition.
CREATE TABLE service_order_position (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  order_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('mileage', 'expense', 'external', 'material')),
  description text NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 500),
  quantity numeric(12,3) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit text NOT NULL CHECK (length(trim(unit)) BETWEEN 1 AND 20),
  -- eigene Kosten gesamt in Mandantenwährung, nie für Kunden
  cost numeric(12,2) CHECK (cost >= 0),
  billable boolean NOT NULL DEFAULT true,
  incurred_on date NOT NULL,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, partner_id, order_id) REFERENCES service_order (tenant_id, partner_id, id)
);
CREATE INDEX service_order_position_idx ON service_order_position (tenant_id, partner_id, order_id, incurred_on);

-- ── Termine ──
CREATE TABLE appointment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  order_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'done', 'cancelled')),
  -- für den Kunden sichtbar
  note text NOT NULL DEFAULT '',
  cancel_reason text NOT NULL DEFAULT '',
  -- Begründung einer bewussten Doppelbelegung oder Planung außerhalb der Verfügbarkeit, intern
  override_reason text NOT NULL DEFAULT '',
  customer_state text NOT NULL DEFAULT 'open' CHECK (customer_state IN ('open', 'confirmed', 'proposed')),
  customer_name text NOT NULL DEFAULT '',
  customer_note text NOT NULL DEFAULT '',
  customer_at timestamptz,
  proposed_starts_at timestamptz,
  proposed_ends_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, partner_id, id),
  CHECK (ends_at > starts_at AND ends_at - starts_at <= interval '7 days'),
  CHECK ((customer_state = 'proposed') = (proposed_starts_at IS NOT NULL)),
  CHECK ((proposed_starts_at IS NULL) = (proposed_ends_at IS NULL)),
  CHECK (proposed_ends_at > proposed_starts_at),
  FOREIGN KEY (tenant_id, partner_id, order_id) REFERENCES service_order (tenant_id, partner_id, id)
);
CREATE INDEX appointment_order_idx ON appointment (tenant_id, partner_id, order_id);
CREATE INDEX appointment_time_idx ON appointment (tenant_id, starts_at, ends_at) WHERE status <> 'cancelled';

CREATE TABLE appointment_technician (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  appointment_id uuid NOT NULL,
  user_id uuid NOT NULL,
  -- Name bei der Einteilung: Kunden sehen, wer kommt, ohne Zugriff auf Benutzerkonten
  user_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, appointment_id, user_id),
  FOREIGN KEY (tenant_id, partner_id, appointment_id) REFERENCES appointment (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX appointment_technician_appointment_idx ON appointment_technician (tenant_id, partner_id, appointment_id);
CREATE INDEX appointment_technician_user_idx ON appointment_technician (tenant_id, user_id);

-- Eine Person ist nie unbegründet doppelt eingeteilt. Die Sperre je Person reiht gleichzeitige Planungen ein;
-- danach sieht die Prüfung alle bereits festgeschriebenen Termine.
CREATE FUNCTION assert_no_overlap(p_appointment uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  a appointment;
  person uuid;
BEGIN
  SELECT * INTO a FROM appointment WHERE id = p_appointment;
  FOR person IN SELECT user_id FROM appointment_technician WHERE tenant_id = a.tenant_id AND appointment_id = a.id ORDER BY user_id LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('appointment' || a.tenant_id || person, 0));
    IF a.status = 'planned' AND a.override_reason = '' AND EXISTS (
      SELECT 1 FROM appointment_technician t JOIN appointment o ON o.id = t.appointment_id
      WHERE t.tenant_id = a.tenant_id AND t.user_id = person AND o.id <> a.id AND o.status = 'planned'
        AND o.starts_at < a.ends_at AND a.starts_at < o.ends_at) THEN
      RAISE EXCEPTION 'appointment overlaps' USING ERRCODE = 'NX002';
    END IF;
  END LOOP;
END $$;
REVOKE EXECUTE ON FUNCTION assert_no_overlap(uuid) FROM PUBLIC;
CREATE FUNCTION check_appointment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM assert_no_overlap(CASE WHEN TG_TABLE_NAME = 'appointment' THEN (to_jsonb(NEW) ->> 'id')::uuid ELSE (to_jsonb(NEW) ->> 'appointment_id')::uuid END);
  RETURN NULL;
END $$;
CREATE TRIGGER appointment_overlap AFTER UPDATE OF starts_at, ends_at, status, override_reason ON appointment
  FOR EACH ROW EXECUTE FUNCTION check_appointment();
CREATE TRIGGER appointment_technician_overlap AFTER INSERT OR UPDATE ON appointment_technician
  FOR EACH ROW EXECUTE FUNCTION check_appointment();

-- Namen und Urheber setzt die Datenbank
CREATE FUNCTION stamp_technician() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  SELECT u.display_name INTO NEW.user_name FROM membership m JOIN app_user u ON u.id = m.user_id
    WHERE m.tenant_id = NEW.tenant_id AND m.user_id = NEW.user_id AND m.partner_id IS NULL AND m.active;
  IF NOT FOUND THEN RAISE EXCEPTION 'technician must be an active internal user' USING ERRCODE = 'foreign_key_violation'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER appointment_technician_stamp BEFORE INSERT ON appointment_technician FOR EACH ROW EXECUTE FUNCTION stamp_technician();
CREATE FUNCTION check_lead() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM membership WHERE tenant_id = NEW.tenant_id AND user_id = NEW.lead_id AND partner_id IS NULL AND active) THEN
    RAISE EXCEPTION 'lead must be an active internal user' USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER service_order_lead_insert BEFORE INSERT ON service_order FOR EACH ROW WHEN (NEW.lead_id IS NOT NULL) EXECUTE FUNCTION check_lead();
CREATE TRIGGER service_order_lead_update BEFORE UPDATE OF lead_id ON service_order FOR EACH ROW
  WHEN (NEW.lead_id IS NOT NULL AND NEW.lead_id IS DISTINCT FROM OLD.lead_id) EXECUTE FUNCTION check_lead();
CREATE FUNCTION stamp_creator() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  NEW.created_by_name := coalesce((SELECT display_name FROM app_user WHERE id = current_actor()), 'System');
  RETURN NEW;
END $$;
CREATE TRIGGER service_order_stamp BEFORE INSERT ON service_order FOR EACH ROW EXECUTE FUNCTION stamp_creator();
CREATE TRIGGER service_order_position_stamp BEFORE INSERT ON service_order_position FOR EACH ROW EXECUTE FUNCTION stamp_creator();

-- Nach der Fertigstellung ruhen alle Bestandteile des Auftrags; Änderungen verlangen das Wiederöffnen.
CREATE FUNCTION check_order_open() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r jsonb := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  s text;
BEGIN
  -- FOR SHARE: eine gleichzeitige Fertigstellung wartet oder wird hier gesehen
  SELECT status INTO s FROM service_order WHERE id = (r ->> 'order_id')::uuid FOR SHARE;
  IF s IN ('completed', 'closed', 'cancelled') THEN RAISE EXCEPTION 'order is completed' USING ERRCODE = 'NX001'; END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;

-- ── Zeiterfassung ──
-- Buchung: worauf und wofür. Zustand und Summen folgen aus den Zeitabschnitten.
CREATE TABLE time_entry (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL,
  -- NULL = interne Zeit
  partner_id uuid,
  order_id uuid,
  task_id uuid,
  activity_type_id uuid NOT NULL,
  -- erscheint im Leistungsnachweis
  description text NOT NULL DEFAULT '',
  internal_note text NOT NULL DEFAULT '',
  billable boolean NOT NULL,
  status text NOT NULL DEFAULT 'recorded' CHECK (status IN ('running', 'paused', 'recorded', 'rejected', 'released')),
  source text NOT NULL CHECK (source IN ('timer', 'manual')),
  -- fachlicher Tag des Beginns in der Zeitzone des Mandanten
  day date NOT NULL,
  work_seconds integer NOT NULL DEFAULT 0 CHECK (work_seconds >= 0),
  travel_seconds integer NOT NULL DEFAULT 0 CHECK (travel_seconds >= 0),
  break_seconds integer NOT NULL DEFAULT 0 CHECK (break_seconds >= 0),
  -- Ergebnis der Freigabe mit der damals geltenden Regel; Rohzeiten bleiben unberührt
  billable_minutes integer CHECK (billable_minutes >= 0),
  billing_rule text NOT NULL DEFAULT '',
  decided_by_name text NOT NULL DEFAULT '',
  decided_at timestamptz,
  decision_note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, user_id, id),
  CHECK (order_id IS NULL OR task_id IS NULL),
  CHECK ((partner_id IS NOT NULL) = (order_id IS NOT NULL OR task_id IS NOT NULL)),
  CHECK (partner_id IS NOT NULL OR NOT billable),
  CHECK ((status = 'released') = (billable_minutes IS NOT NULL)),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, partner_id, order_id) REFERENCES service_order (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, activity_type_id) REFERENCES activity_type (tenant_id, id)
);
CREATE INDEX time_entry_user_idx ON time_entry (tenant_id, user_id, day);
CREATE INDEX time_entry_order_idx ON time_entry (tenant_id, partner_id, order_id);
CREATE INDEX time_entry_task_idx ON time_entry (tenant_id, partner_id, task_id);
CREATE INDEX time_entry_activity_idx ON time_entry (tenant_id, activity_type_id);
CREATE INDEX time_entry_review_idx ON time_entry (tenant_id, day) WHERE status = 'recorded';

-- Rohzeitpunkte. Unveränderlich; eine Korrektur ist ein weiterer Abschnitt mit Verweis und Begründung.
CREATE TABLE time_segment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL,
  entry_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('work', 'travel', 'break')),
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  -- Eingang beim Server; weicht bei nachträglich übertragenen Zeiten vom Zeitpunkt ab
  start_received_at timestamptz NOT NULL DEFAULT now(),
  end_received_at timestamptz,
  corrects_id uuid,
  -- hebt den korrigierten Abschnitt ersatzlos auf
  void boolean NOT NULL DEFAULT false,
  reason text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, entry_id, id),
  -- je Abschnitt höchstens eine Korrektur, die selbst wieder korrigiert werden kann
  UNIQUE (tenant_id, corrects_id),
  CHECK (ended_at >= started_at),
  CHECK ((ended_at IS NULL) = (end_received_at IS NULL)),
  CHECK (corrects_id IS NULL OR (length(trim(reason)) > 0 AND ended_at IS NOT NULL)),
  CHECK (NOT void OR corrects_id IS NOT NULL),
  FOREIGN KEY (tenant_id, user_id, entry_id) REFERENCES time_entry (tenant_id, user_id, id),
  FOREIGN KEY (tenant_id, entry_id, corrects_id) REFERENCES time_segment (tenant_id, entry_id, id)
);
CREATE UNIQUE INDEX time_segment_one_active ON time_segment (tenant_id, user_id) WHERE ended_at IS NULL;
CREATE INDEX time_segment_user_idx ON time_segment (tenant_id, user_id, started_at);
CREATE INDEX time_segment_entry_idx ON time_segment (tenant_id, user_id, entry_id);

-- Geltende Abschnitte: weder korrigiert noch aufgehoben
CREATE VIEW time_segment_valid WITH (security_invoker = true) AS
  SELECT s.* FROM time_segment s
  WHERE NOT s.void AND NOT EXISTS (SELECT 1 FROM time_segment n WHERE n.tenant_id = s.tenant_id AND n.corrects_id = s.id);

CREATE FUNCTION guard_segment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'raw time is immutable' USING ERRCODE = 'NX004'; END IF;
  IF TG_OP = 'UPDATE' THEN
    -- einzige Änderung: ein laufender Abschnitt endet genau einmal
    IF OLD.ended_at IS NOT NULL OR NEW.ended_at IS NULL
       OR to_jsonb(NEW) - '{ended_at,end_received_at}'::text[] <> to_jsonb(OLD) - '{ended_at,end_received_at}'::text[] THEN
      RAISE EXCEPTION 'raw time is immutable' USING ERRCODE = 'NX004';
    END IF;
  ELSE
    NEW.created_by_name := coalesce((SELECT display_name FROM app_user WHERE id = current_actor()), 'System');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('time' || NEW.tenant_id || NEW.user_id, 0));
  IF NOT NEW.void AND EXISTS (
    SELECT 1 FROM time_segment s
    WHERE s.tenant_id = NEW.tenant_id AND s.user_id = NEW.user_id AND s.id <> NEW.id AND s.id IS DISTINCT FROM NEW.corrects_id AND NOT s.void
      AND s.started_at < coalesce(NEW.ended_at, 'infinity') AND NEW.started_at < coalesce(s.ended_at, 'infinity')
      AND NOT EXISTS (SELECT 1 FROM time_segment n WHERE n.tenant_id = s.tenant_id AND n.corrects_id = s.id)) THEN
    -- Zwei laufende Abschnitte meldet der eindeutige Index verständlicher
    IF NEW.ended_at IS NOT NULL OR NOT EXISTS (SELECT 1 FROM time_segment s WHERE s.tenant_id = NEW.tenant_id AND s.user_id = NEW.user_id AND s.ended_at IS NULL AND s.id <> NEW.id) THEN
      RAISE EXCEPTION 'time overlaps' USING ERRCODE = 'NX003';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER time_segment_guard BEFORE INSERT OR UPDATE OR DELETE ON time_segment FOR EACH ROW EXECUTE FUNCTION guard_segment();
CREATE TRIGGER time_segment_no_truncate BEFORE TRUNCATE ON time_segment FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- Zeitbefehle mit der UUID des Geräts: Wiederholungen nach Verbindungsabbruch wirken genau einmal.
CREATE TABLE time_operation (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL,
  action text NOT NULL,
  payload jsonb NOT NULL,
  entry_id uuid,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, entry_id) REFERENCES time_entry (tenant_id, id)
);
CREATE INDEX time_operation_user_idx ON time_operation (tenant_id, user_id, received_at);
CREATE INDEX time_operation_entry_idx ON time_operation (tenant_id, entry_id);
CREATE TRIGGER time_operation_immutable BEFORE UPDATE OR DELETE ON time_operation FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- ── Leistungsnachweis ──
CREATE TABLE service_report (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  order_id uuid NOT NULL,
  number text NOT NULL,
  report_version integer NOT NULL CHECK (report_version > 0),
  file bytea NOT NULL,
  size integer NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, partner_id, id),
  UNIQUE (tenant_id, order_id, report_version),
  CHECK (encode(sha256(file), 'hex') = sha256 AND length(file) = size),
  FOREIGN KEY (tenant_id, partner_id, order_id) REFERENCES service_order (tenant_id, partner_id, id)
);
CREATE INDEX service_report_order_idx ON service_report (tenant_id, partner_id, order_id);
-- Einfache Bestätigung mit Name, Zeitpunkt und Belegversion; ausdrücklich keine qualifizierte elektronische Signatur
CREATE TABLE service_report_confirmation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  report_id uuid NOT NULL,
  sha256 text NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  channel text NOT NULL CHECK (channel IN ('portal', 'on_site')),
  note text NOT NULL DEFAULT '',
  signature bytea CHECK (length(signature) <= 300000),
  recorded_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, report_id),
  FOREIGN KEY (tenant_id, partner_id, report_id) REFERENCES service_report (tenant_id, partner_id, id)
);
CREATE INDEX service_report_confirmation_idx ON service_report_confirmation (tenant_id, partner_id, report_id);
CREATE TRIGGER service_report_stamp BEFORE INSERT ON service_report FOR EACH ROW EXECUTE FUNCTION stamp_creator();
CREATE FUNCTION stamp_confirmation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  NEW.recorded_by_name := coalesce((SELECT display_name FROM app_user WHERE id = current_actor()), 'System');
  SELECT sha256 INTO NEW.sha256 FROM service_report WHERE id = NEW.report_id AND tenant_id = NEW.tenant_id;
  RETURN NEW;
END $$;
CREATE TRIGGER service_report_confirmation_stamp BEFORE INSERT ON service_report_confirmation FOR EACH ROW EXECUTE FUNCTION stamp_confirmation();

-- ── Audit, Versionen, Zeilenrechte ──
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['qualification','user_qualification','work_schedule','absence','activity_type','time_settings','checklist_template','maintenance_plan',
    'service_order','service_order_item','service_order_ci','service_order_qualification','service_order_position','appointment','appointment_technician','time_entry'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['qualification','user_qualification','work_schedule','absence','activity_type','time_settings','checklist_template','maintenance_plan',
    'service_order','service_order_item','service_order_ci','service_order_qualification','service_order_position','appointment','appointment_technician',
    'time_entry','time_segment','time_operation','service_report','service_report_confirmation'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
  -- Externe lesen Auftrag, Termine und Nachweise des eigenen Unternehmens; Zeiten, Kosten und Checklisten bleiben intern
  FOREACH t IN ARRAY ARRAY['service_order','appointment','appointment_technician','service_report','service_report_confirmation'] LOOP
    EXECUTE format('CREATE POLICY external_read ON %I FOR SELECT USING (tenant_id = current_tenant() AND partner_id = current_partner())', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['service_order_item','service_order_ci','service_order_qualification','service_order_position'] LOOP
    EXECUTE format('CREATE TRIGGER %I_open BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION check_order_open()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['service_report','service_report_confirmation'] LOOP
    EXECUTE format('CREATE TRIGGER %I_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t, t);
    EXECUTE format('CREATE TRIGGER %I_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_change()', t, t);
  END LOOP;
END $$;
CREATE TRIGGER time_segment_audit AFTER INSERT OR UPDATE ON time_segment FOR EACH ROW EXECUTE FUNCTION audit_row('seq');
CREATE TRIGGER time_operation_audit AFTER INSERT ON time_operation FOR EACH ROW EXECUTE FUNCTION audit_row('payload');
CREATE TRIGGER service_report_audit AFTER INSERT ON service_report FOR EACH ROW EXECUTE FUNCTION audit_row('file');
CREATE TRIGGER service_report_confirmation_audit AFTER INSERT ON service_report_confirmation FOR EACH ROW EXECUTE FUNCTION audit_row('signature');

GRANT SELECT, INSERT, UPDATE ON qualification, activity_type, time_settings, checklist_template, maintenance_plan, service_order, appointment, time_entry, time_segment TO nexora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON user_qualification, work_schedule, absence, service_order_item, service_order_ci, service_order_qualification,
  service_order_position, appointment_technician TO nexora_app;
GRANT SELECT, INSERT ON time_operation, service_report, service_report_confirmation TO nexora_app;
GRANT SELECT ON time_segment_valid TO nexora_app;

-- ── Grundeinstellungen je Mandant; auch beim Anlegen neuer Mandanten aufgerufen ──
CREATE FUNCTION provision_service_orders(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES (p_tenant, 'service_order', 'SA-', 100001, 999999);
  INSERT INTO time_settings (tenant_id) VALUES (p_tenant);
  INSERT INTO work_schedule (tenant_id, hours) VALUES (p_tenant,
    '{"1":[["08:00","17:00"]],"2":[["08:00","17:00"]],"3":[["08:00","17:00"]],"4":[["08:00","17:00"]],"5":[["08:00","17:00"]]}');
  INSERT INTO activity_type (tenant_id, name, billable) VALUES
    (p_tenant, 'Fernwartung', true), (p_tenant, 'Service vor Ort', true), (p_tenant, 'Installation', true), (p_tenant, 'Wartung', true),
    (p_tenant, 'Beratung', true), (p_tenant, 'Intern', false);
$$;
REVOKE EXECUTE ON FUNCTION provision_service_orders(uuid) FROM PUBLIC;
SELECT provision_service_orders(id) FROM tenant;

-- Neue Rechte für bestehende Standardrollen
UPDATE role SET permissions = permissions || CASE
    WHEN key = 'owner' THEN '{order.read,order.internal,order.write,order.confirm,schedule.write,time.track,time.read,time.approve}'::text[]
    WHEN key = 'dispatcher' THEN '{order.read,order.internal,order.write,schedule.write,time.track,time.read,time.approve}'
    WHEN key = 'service_desk' THEN '{order.read,order.internal,order.write,schedule.write,time.track}'
    WHEN key = 'technician' THEN '{order.read,order.internal,order.write,time.track}'
    WHEN key IN ('sales', 'purchasing') THEN '{order.read,order.internal}'
    WHEN key IN ('accounting', 'auditor') THEN '{order.read,order.internal,time.read}'
    WHEN key = 'customer_admin' THEN '{order.read,order.confirm}'
    WHEN key = 'customer_contact' THEN '{order.read}'
    ELSE '{}' END;

-- Die Vorgabe der Arbeitszeit bleibt immer bestehen
CREATE FUNCTION keep_default_schedule() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'default schedule is required' USING ERRCODE = 'check_violation'; END $$;
CREATE TRIGGER work_schedule_keep_default BEFORE DELETE ON work_schedule FOR EACH ROW WHEN (OLD.user_id IS NULL) EXECUTE FUNCTION keep_default_schedule();
