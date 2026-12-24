-- ITSM-Ausbau: Warteschlangen, Regeln, Major Incident, Problem, Change, Statusseite, Zufriedenheit, Lizenzen, Ereigniseingang.
-- Problem und Change stehen bewusst neben "task": sie betreffen oft mehrere Kunden, haben keine SLA-Uhr und sind nie für Kunden sichtbar.

-- ── Einstellungen je Mandant ──
CREATE TABLE itsm_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES tenant,
  -- Priorität je Auswirkung (Zeile) und Dringlichkeit (Spalte), zeilenweise
  priority_matrix smallint[] NOT NULL DEFAULT '{1,2,3,2,3,4,3,4,4}' CHECK (cardinality(priority_matrix) = 9 AND 1 <= ALL (priority_matrix) AND 4 >= ALL (priority_matrix)),
  -- Tage nach der Lösung; NULL = nie automatisch schließen
  auto_close_days integer CHECK (auto_close_days BETWEEN 1 AND 365),
  -- Vorlauf der Ablaufwarnungen in Tagen
  expiry_days integer[] NOT NULL DEFAULT '{60,30,14,7,1}' CHECK (cardinality(expiry_days) BETWEEN 1 AND 10 AND 0 <= ALL (expiry_days) AND 365 >= ALL (expiry_days)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1
);

-- ── Warteschlangen und Tags ──
CREATE TABLE ticket_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  description text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);
CREATE TABLE ticket_queue_member (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  queue_id uuid NOT NULL,
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, queue_id, user_id),
  FOREIGN KEY (tenant_id, queue_id) REFERENCES ticket_queue (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX ticket_queue_member_user_idx ON ticket_queue_member (tenant_id, user_id);
ALTER TABLE ticket_category ADD COLUMN default_queue_id uuid, ADD FOREIGN KEY (tenant_id, default_queue_id) REFERENCES ticket_queue (tenant_id, id);
CREATE INDEX ticket_category_queue_idx ON ticket_category (tenant_id, default_queue_id);

CREATE TABLE ticket_tag (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 40 AND name !~ '[|]'),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);

-- ── Ticket-Ausbau ──
ALTER TABLE task
  ADD COLUMN queue_id uuid,
  ADD COLUMN parent_id uuid,
  ADD COLUMN duplicate_of uuid,
  -- Namen der Tags als |a|b|, gepflegt durch Trigger; Listen filtern danach
  ADD COLUMN tags text NOT NULL DEFAULT '',
  ADD COLUMN reopen_count integer NOT NULL DEFAULT 0,
  -- Wechsel von einer Person zur anderen oder von einer Warteschlange zur anderen
  ADD COLUMN handoff_count integer NOT NULL DEFAULT 0,
  -- Ergebnis der gestoppten Uhren; NULL, solange sie laufen
  ADD COLUMN response_met boolean,
  ADD COLUMN resolution_met boolean,
  ADD FOREIGN KEY (tenant_id, queue_id) REFERENCES ticket_queue (tenant_id, id),
  ADD FOREIGN KEY (tenant_id, partner_id, parent_id) REFERENCES task (tenant_id, partner_id, id),
  ADD FOREIGN KEY (tenant_id, partner_id, duplicate_of) REFERENCES task (tenant_id, partner_id, id),
  ADD CHECK (parent_id <> id), ADD CHECK (duplicate_of <> id),
  DROP CONSTRAINT task_source_check, ADD CONSTRAINT task_source_check CHECK (source IN ('staff', 'portal', 'email', 'monitoring'));
CREATE INDEX task_queue_idx ON task (tenant_id, queue_id);
CREATE INDEX task_parent_idx ON task (tenant_id, partner_id, parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX task_duplicate_idx ON task (tenant_id, partner_id, duplicate_of) WHERE duplicate_of IS NOT NULL;
CREATE INDEX task_resolved_at_idx ON task (tenant_id, resolved_at) WHERE resolved_at IS NOT NULL;

-- Bisherige Wiedereröffnungen aus dem Protokoll übernehmen, ohne Versionen und Ereignisse auszulösen
ALTER TABLE task DISABLE TRIGGER USER;
UPDATE task t SET reopen_count = e.n FROM (
  SELECT entity_id, count(*)::int AS n FROM audit_event
  WHERE entity = 'task' AND changes -> 'status' ->> 'old' = 'resolved' AND changes -> 'status' ->> 'new' = 'in_progress' GROUP BY entity_id) e WHERE e.entity_id = t.id;
UPDATE task t SET response_met = r.stopped_at <= r.due_at FROM sla_clock r WHERE r.task_id = t.id AND r.target = 'response' AND r.stopped_at IS NOT NULL;
UPDATE task t SET resolution_met = r.stopped_at <= r.due_at FROM sla_clock r WHERE r.task_id = t.id AND r.target = 'resolution' AND r.stopped_at IS NOT NULL;
ALTER TABLE task ENABLE TRIGGER USER;

CREATE FUNCTION publish_clock_result() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE met boolean := CASE WHEN NEW.stopped_at IS NOT NULL THEN NEW.stopped_at <= NEW.due_at END;
BEGIN
  IF NEW.target = 'response' THEN UPDATE task SET response_met = met WHERE id = NEW.task_id AND response_met IS DISTINCT FROM met;
  ELSE UPDATE task SET resolution_met = met WHERE id = NEW.task_id AND resolution_met IS DISTINCT FROM met; END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER sla_clock_result AFTER UPDATE OF stopped_at, due_at ON sla_clock FOR EACH ROW EXECUTE FUNCTION publish_clock_result();

CREATE FUNCTION count_task_changes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status = 'resolved' AND NEW.status = 'in_progress' THEN NEW.reopen_count := OLD.reopen_count + 1; END IF;
  IF (OLD.assignee_id IS NOT NULL AND NEW.assignee_id IS NOT NULL AND NEW.assignee_id <> OLD.assignee_id)
     OR (OLD.queue_id IS NOT NULL AND NEW.queue_id IS NOT NULL AND NEW.queue_id <> OLD.queue_id) THEN NEW.handoff_count := OLD.handoff_count + 1; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER task_count_changes BEFORE UPDATE OF status, assignee_id, queue_id ON task FOR EACH ROW EXECUTE FUNCTION count_task_changes();

-- Genau eine Ebene: ein Unter-Ticket hat keine eigenen. Ein Duplikat zeigt nie auf ein Duplikat.
CREATE FUNCTION check_task_tree() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.parent_id IS NOT NULL AND (EXISTS (SELECT 1 FROM task WHERE id = NEW.parent_id AND parent_id IS NOT NULL) OR EXISTS (SELECT 1 FROM task WHERE parent_id = NEW.id))
     OR NEW.duplicate_of IS NOT NULL AND EXISTS (SELECT 1 FROM task WHERE id = NEW.duplicate_of AND duplicate_of IS NOT NULL) THEN
    RAISE EXCEPTION 'ticket hierarchy' USING ERRCODE = 'NX143';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER task_tree BEFORE INSERT OR UPDATE OF parent_id, duplicate_of ON task FOR EACH ROW EXECUTE FUNCTION check_task_tree();

CREATE TABLE task_tag (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  task_id uuid NOT NULL,
  tag_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, task_id, tag_id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, tag_id) REFERENCES ticket_tag (tenant_id, id)
);
CREATE INDEX task_tag_tag_idx ON task_tag (tenant_id, tag_id);
CREATE FUNCTION publish_tags() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE ids uuid[];
BEGIN
  IF TG_TABLE_NAME = 'ticket_tag' THEN SELECT array_agg(task_id) INTO ids FROM task_tag WHERE tag_id = NEW.id;
  ELSE ids := ARRAY[CASE WHEN TG_OP = 'DELETE' THEN OLD.task_id ELSE NEW.task_id END]; END IF;
  UPDATE task t SET tags = x.tags FROM (
    SELECT u.id, coalesce('|' || string_agg(g.name, '|' ORDER BY lower(g.name)) || '|', '') AS tags
    FROM unnest(ids) u (id) LEFT JOIN task_tag l ON l.task_id = u.id LEFT JOIN ticket_tag g ON g.id = l.tag_id GROUP BY u.id) x
  WHERE t.id = x.id AND t.tags <> x.tags;
  RETURN NULL;
END $$;
CREATE TRIGGER task_tag_publish AFTER INSERT OR DELETE ON task_tag FOR EACH ROW EXECUTE FUNCTION publish_tags();
CREATE TRIGGER ticket_tag_publish AFTER UPDATE OF name ON ticket_tag FOR EACH ROW EXECUTE FUNCTION publish_tags();

-- Verwandte Tickets, auch kundenübergreifend; deshalb nur intern
CREATE TABLE task_relation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  task_id uuid NOT NULL,
  other_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (task_id < other_id),
  UNIQUE (tenant_id, task_id, other_id),
  FOREIGN KEY (tenant_id, task_id) REFERENCES task (tenant_id, id),
  FOREIGN KEY (tenant_id, other_id) REFERENCES task (tenant_id, id)
);
CREATE INDEX task_relation_other_idx ON task_relation (tenant_id, other_id);

CREATE TABLE task_step (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  task_id uuid NOT NULL,
  position integer NOT NULL DEFAULT 1,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 300),
  assignee_id uuid,
  due_on date,
  done_at timestamptz,
  done_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX task_step_task_idx ON task_step (tenant_id, partner_id, task_id, position);
CREATE INDEX task_step_assignee_idx ON task_step (tenant_id, assignee_id);
CREATE TRIGGER task_step_assignee BEFORE INSERT OR UPDATE OF assignee_id ON task_step FOR EACH ROW EXECUTE FUNCTION check_assignee();

CREATE TABLE step_template (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  -- eine Aufgabe je Zeile
  items text NOT NULL CHECK (length(trim(items)) BETWEEN 1 AND 5000),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, name)
);
CREATE TABLE reply_template (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  body text NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 10000),
  category_id uuid,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id, category_id) REFERENCES ticket_category (tenant_id, id)
);
CREATE INDEX reply_template_category_idx ON reply_template (tenant_id, category_id);

-- ── Zuordnungsregeln: alle gesetzten Bedingungen müssen zutreffen ──
CREATE TABLE assignment_rule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  position integer NOT NULL DEFAULT 10 CHECK (position BETWEEN 1 AND 9999),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  active boolean NOT NULL DEFAULT true,
  -- keine weiteren Regeln, wenn diese greift
  stop boolean NOT NULL DEFAULT false,
  category_id uuid,
  partner_id uuid,
  sender text NOT NULL DEFAULT '',
  -- durch Komma getrennt; eines genügt
  keywords text NOT NULL DEFAULT '',
  set_queue_id uuid,
  set_assignee_id uuid,
  set_priority smallint CHECK (set_priority BETWEEN 1 AND 4),
  set_tag_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  CHECK (num_nonnulls(category_id, partner_id) > 0 OR trim(sender) <> '' OR trim(keywords) <> ''),
  CHECK (num_nonnulls(set_queue_id, set_assignee_id, set_priority, set_tag_id) > 0),
  FOREIGN KEY (tenant_id, category_id) REFERENCES ticket_category (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, set_queue_id) REFERENCES ticket_queue (tenant_id, id),
  FOREIGN KEY (tenant_id, set_assignee_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, set_tag_id) REFERENCES ticket_tag (tenant_id, id)
);
CREATE INDEX assignment_rule_category_idx ON assignment_rule (tenant_id, category_id);
CREATE INDEX assignment_rule_partner_idx ON assignment_rule (tenant_id, partner_id);
CREATE INDEX assignment_rule_queue_idx ON assignment_rule (tenant_id, set_queue_id);
CREATE INDEX assignment_rule_assignee_idx ON assignment_rule (tenant_id, set_assignee_id);
CREATE INDEX assignment_rule_tag_idx ON assignment_rule (tenant_id, set_tag_id);
CREATE TABLE assignment_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  task_id uuid NOT NULL,
  -- Name zum Zeitpunkt der Anwendung; die Regel darf später gelöscht werden
  rule_id uuid,
  rule_name text NOT NULL,
  actions jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id)
);
CREATE INDEX assignment_log_task_idx ON assignment_log (tenant_id, partner_id, task_id);
CREATE INDEX assignment_log_list_idx ON assignment_log (tenant_id, created_at DESC);

-- ── Problem ──
CREATE TABLE problem (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'analysis', 'known_error', 'resolved', 'closed', 'cancelled')),
  priority smallint NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 4),
  category_id uuid,
  assignee_id uuid,
  cause text NOT NULL DEFAULT '',
  workaround text NOT NULL DEFAULT '',
  solution text NOT NULL DEFAULT '',
  -- verknüpfte Tickets, gepflegt durch Trigger
  ticket_count integer NOT NULL DEFAULT 0,
  resolved_at timestamptz,
  closed_at timestamptz,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK (status <> 'known_error' OR (cause <> '' AND workaround <> '')),
  CHECK (status <> 'resolved' OR (cause <> '' AND solution <> '')),
  FOREIGN KEY (tenant_id, category_id) REFERENCES ticket_category (tenant_id, id),
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX problem_category_idx ON problem (tenant_id, category_id);
CREATE INDEX problem_assignee_idx ON problem (tenant_id, assignee_id);
CREATE INDEX problem_text_idx ON problem USING gin (to_tsvector('german', title || ' ' || description || ' ' || cause || ' ' || workaround));

-- ── Change ──
CREATE TABLE change_template (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  implement_plan text NOT NULL CHECK (trim(implement_plan) <> ''),
  test_plan text NOT NULL CHECK (trim(test_plan) <> ''),
  backout_plan text NOT NULL CHECK (trim(backout_plan) <> ''),
  planned_minutes integer NOT NULL DEFAULT 60 CHECK (planned_minutes BETWEEN 5 AND 43200),
  active boolean NOT NULL DEFAULT true,
  -- Wer die Vorlage zuletzt freigegeben hat; das Anlegen und Ändern verlangt change.approve
  approved_by_name text NOT NULL DEFAULT '',
  approved_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);
CREATE TABLE change_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  type text NOT NULL CHECK (type IN ('standard', 'normal', 'emergency')),
  template_id uuid,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approval', 'approved', 'implementing', 'review', 'closed', 'rejected', 'cancelled')),
  assignee_id uuid,
  -- Bewertung: eigene Einschätzung und Antworten; das Ergebnis berechnet der Server samt Begründung
  impact smallint NOT NULL DEFAULT 3 CHECK (impact BETWEEN 1 AND 3),
  tested boolean NOT NULL DEFAULT false,
  reversible boolean NOT NULL DEFAULT false,
  routine boolean NOT NULL DEFAULT false,
  risk smallint NOT NULL DEFAULT 2 CHECK (risk BETWEEN 1 AND 3),
  assessment jsonb NOT NULL DEFAULT '{}',
  implement_plan text NOT NULL DEFAULT '',
  test_plan text NOT NULL DEFAULT '',
  backout_plan text NOT NULL DEFAULT '',
  planned_start timestamptz,
  planned_end timestamptz,
  actual_start timestamptz,
  actual_end timestamptz,
  -- Notfall: Genehmigung wird nachgeholt
  approval text NOT NULL DEFAULT 'none' CHECK (approval IN ('none', 'pending', 'approved', 'rejected', 'preapproved')),
  approval_by uuid,
  approval_by_name text NOT NULL DEFAULT '',
  approval_at timestamptz,
  approval_note text NOT NULL DEFAULT '',
  outcome text CHECK (outcome IN ('success', 'partial', 'failed', 'backed_out')),
  review_note text NOT NULL DEFAULT '',
  closed_at timestamptz,
  created_by uuid DEFAULT current_actor(),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK (planned_end > planned_start), CHECK (actual_end >= actual_start),
  CHECK ((type = 'standard') = (template_id IS NOT NULL)),
  -- Ein bereits umgesetzter Notfall lässt sich auch nach einer Ablehnung abschließen; die Ablehnung bleibt stehen
  CHECK (status <> 'closed' OR (outcome IS NOT NULL AND (approval IN ('approved', 'preapproved') OR (type = 'emergency' AND approval = 'rejected')))),
  FOREIGN KEY (tenant_id, template_id) REFERENCES change_template (tenant_id, id),
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, approval_by) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX change_request_plan_idx ON change_request (tenant_id, planned_start, planned_end);
CREATE INDEX change_request_template_idx ON change_request (tenant_id, template_id);
CREATE INDEX change_request_assignee_idx ON change_request (tenant_id, assignee_id);

-- Was genehmigt wird, steht fest: Plan, Zeitraum und Bewertung ändern sich nur im Entwurf. Ein Standard-Change folgt immer der Vorlage.
CREATE FUNCTION guard_change() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE t change_template;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.status IN ('closed', 'cancelled') THEN RAISE EXCEPTION 'change is closed' USING ERRCODE = 'NX141'; END IF;
  IF TG_OP = 'UPDATE' AND OLD.status <> 'draft' AND
     (NEW.type, NEW.title, NEW.description, NEW.impact, NEW.tested, NEW.reversible, NEW.routine, NEW.risk, NEW.implement_plan, NEW.test_plan, NEW.backout_plan, NEW.planned_start, NEW.planned_end) IS DISTINCT FROM
     (OLD.type, OLD.title, OLD.description, OLD.impact, OLD.tested, OLD.reversible, OLD.routine, OLD.risk, OLD.implement_plan, OLD.test_plan, OLD.backout_plan, OLD.planned_start, OLD.planned_end) THEN
    RAISE EXCEPTION 'approved plan is fixed' USING ERRCODE = 'NX142';
  END IF;
  IF NEW.type = 'standard' AND (TG_OP = 'INSERT' OR OLD.status = 'draft') THEN
    SELECT * INTO t FROM change_template WHERE id = NEW.template_id;
    IF (NEW.implement_plan, NEW.test_plan, NEW.backout_plan) IS DISTINCT FROM (t.implement_plan, t.test_plan, t.backout_plan) THEN
      RAISE EXCEPTION 'standard change follows its template' USING ERRCODE = 'NX144';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER change_request_guard BEFORE INSERT OR UPDATE ON change_request FOR EACH ROW EXECUTE FUNCTION guard_change();
CREATE FUNCTION guard_problem() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('closed', 'cancelled') THEN RAISE EXCEPTION 'problem is closed' USING ERRCODE = 'NX141'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER problem_guard BEFORE UPDATE ON problem FOR EACH ROW EXECUTE FUNCTION guard_problem();

-- Wartungsfenster (wöchentlich, Ortszeit) und Sperrzeiten (Zeitraum); ohne Kunde für alle
CREATE TABLE maintenance_window (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  kind text NOT NULL CHECK (kind IN ('window', 'freeze')),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  partner_id uuid,
  weekday smallint CHECK (weekday BETWEEN 1 AND 7),
  starts_time text CHECK (starts_time ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  -- kleiner als der Beginn: endet am Folgetag
  ends_time text CHECK (ends_time ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  starts_on date,
  ends_on date,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (CASE kind WHEN 'window' THEN num_nonnulls(weekday, starts_time, ends_time) = 3 AND starts_time <> ends_time ELSE num_nonnulls(starts_on, ends_on) = 2 AND ends_on >= starts_on END),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id)
);
CREATE INDEX maintenance_window_partner_idx ON maintenance_window (tenant_id, partner_id);

-- ── Major Incident ──
CREATE TABLE major_incident (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'investigating' CHECK (status IN ('investigating', 'identified', 'monitoring', 'resolved', 'closed')),
  manager_id uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  closed_at timestamptz,
  resolution text NOT NULL DEFAULT '',
  -- Nachbereitung
  summary text NOT NULL DEFAULT '',
  lessons text NOT NULL DEFAULT '',
  ticket_count integer NOT NULL DEFAULT 0,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK (status NOT IN ('resolved', 'closed') OR (resolution <> '' AND resolved_at IS NOT NULL)),
  CHECK (status <> 'closed' OR summary <> ''),
  FOREIGN KEY (tenant_id, manager_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX major_incident_manager_idx ON major_incident (tenant_id, manager_id);
-- ── Verknüpfungen: Vorgang mit Ticket oder Gerät ──
-- Je Zeile genau eine Quelle und genau ein Ziel. Eine Tabelle statt acht gleichförmiger; Fremdschlüssel sichern jede Spalte.
CREATE TABLE itsm_link (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  problem_id uuid,
  change_id uuid,
  major_id uuid,
  task_id uuid,
  ci_id uuid,
  target_problem_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(problem_id, change_id, major_id) = 1),
  CHECK (num_nonnulls(task_id, ci_id, target_problem_id) = 1),
  CHECK (target_problem_id IS NULL OR problem_id IS NULL),
  UNIQUE NULLS NOT DISTINCT (tenant_id, problem_id, change_id, major_id, task_id, ci_id, target_problem_id),
  FOREIGN KEY (tenant_id, problem_id) REFERENCES problem (tenant_id, id),
  FOREIGN KEY (tenant_id, change_id) REFERENCES change_request (tenant_id, id),
  FOREIGN KEY (tenant_id, major_id) REFERENCES major_incident (tenant_id, id),
  FOREIGN KEY (tenant_id, task_id) REFERENCES task (tenant_id, id),
  FOREIGN KEY (tenant_id, ci_id) REFERENCES configuration_item (tenant_id, id),
  FOREIGN KEY (tenant_id, target_problem_id) REFERENCES problem (tenant_id, id)
);
CREATE INDEX itsm_link_change_idx ON itsm_link (tenant_id, change_id) WHERE change_id IS NOT NULL;
CREATE INDEX itsm_link_major_idx ON itsm_link (tenant_id, major_id) WHERE major_id IS NOT NULL;
CREATE INDEX itsm_link_task_idx ON itsm_link (tenant_id, task_id) WHERE task_id IS NOT NULL;
CREATE INDEX itsm_link_ci_idx ON itsm_link (tenant_id, ci_id) WHERE ci_id IS NOT NULL;
CREATE INDEX itsm_link_problem_idx ON itsm_link (tenant_id, target_problem_id) WHERE target_problem_id IS NOT NULL;
-- Ein Ticket gehört zu höchstens einem Major Incident
CREATE UNIQUE INDEX itsm_link_one_major ON itsm_link (tenant_id, task_id) WHERE major_id IS NOT NULL AND task_id IS NOT NULL;

CREATE FUNCTION count_links() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE l itsm_link;
BEGIN
  IF TG_OP = 'DELETE' THEN l := OLD; ELSE l := NEW; END IF;
  IF l.task_id IS NOT NULL THEN
    UPDATE problem SET ticket_count = (SELECT count(*) FROM itsm_link x WHERE x.problem_id = l.problem_id AND x.task_id IS NOT NULL) WHERE id = l.problem_id;
    UPDATE major_incident SET ticket_count = (SELECT count(*) FROM itsm_link x WHERE x.major_id = l.major_id AND x.task_id IS NOT NULL) WHERE id = l.major_id;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER itsm_link_count AFTER INSERT OR DELETE ON itsm_link FOR EACH ROW EXECUTE FUNCTION count_links();

-- ── Verlauf von Problem, Change und Major Incident; nur anhängen ──
CREATE TABLE itsm_journal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL REFERENCES tenant,
  problem_id uuid,
  change_id uuid,
  major_id uuid,
  kind text NOT NULL CHECK (kind IN ('note', 'customer', 'status', 'decision')),
  -- bei "status" der neue Stand, bei "decision" approved/rejected
  state text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '' CHECK (length(body) <= 10000),
  -- Zahl der Tickets, in die ein Kunden-Update geschrieben wurde
  tickets integer NOT NULL DEFAULT 0,
  author_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(problem_id, change_id, major_id) = 1),
  CHECK (trim(state) <> '' OR trim(body) <> ''),
  FOREIGN KEY (tenant_id, problem_id) REFERENCES problem (tenant_id, id),
  FOREIGN KEY (tenant_id, change_id) REFERENCES change_request (tenant_id, id),
  FOREIGN KEY (tenant_id, major_id) REFERENCES major_incident (tenant_id, id)
);
CREATE INDEX itsm_journal_problem_idx ON itsm_journal (tenant_id, problem_id, seq) WHERE problem_id IS NOT NULL;
CREATE INDEX itsm_journal_change_idx ON itsm_journal (tenant_id, change_id, seq) WHERE change_id IS NOT NULL;
CREATE INDEX itsm_journal_major_idx ON itsm_journal (tenant_id, major_id, seq) WHERE major_id IS NOT NULL;

-- ── Statusseite ──
CREATE TABLE status_component (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  description text NOT NULL DEFAULT '',
  position integer NOT NULL DEFAULT 10,
  -- NULL: für alle Kunden sichtbar, sonst nur für diesen
  partner_id uuid,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id)
);
CREATE INDEX status_component_partner_idx ON status_component (tenant_id, partner_id);
CREATE TABLE status_event (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  kind text NOT NULL CHECK (kind IN ('incident', 'maintenance')),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  state text NOT NULL,
  severity text NOT NULL DEFAULT 'degraded' CHECK (severity IN ('degraded', 'partial', 'major', 'maintenance')),
  starts_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz,
  published boolean NOT NULL DEFAULT false,
  -- true: alle Kunden, sonst nur die eingetragenen
  general boolean NOT NULL DEFAULT false,
  major_id uuid,
  change_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (ends_at > starts_at),
  CHECK (CASE kind WHEN 'incident' THEN state IN ('investigating', 'identified', 'monitoring', 'resolved') AND severity <> 'maintenance'
    ELSE state IN ('scheduled', 'in_progress', 'completed', 'cancelled') AND severity = 'maintenance' END),
  FOREIGN KEY (tenant_id, major_id) REFERENCES major_incident (tenant_id, id),
  FOREIGN KEY (tenant_id, change_id) REFERENCES change_request (tenant_id, id)
);
CREATE INDEX status_event_list_idx ON status_event (tenant_id, starts_at DESC);
CREATE INDEX status_event_major_idx ON status_event (tenant_id, major_id);
CREATE INDEX status_event_change_idx ON status_event (tenant_id, change_id);
CREATE TABLE status_event_scope (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  event_id uuid NOT NULL,
  component_id uuid,
  partner_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(component_id, partner_id) = 1),
  UNIQUE NULLS NOT DISTINCT (tenant_id, event_id, component_id, partner_id),
  FOREIGN KEY (tenant_id, event_id) REFERENCES status_event (tenant_id, id),
  FOREIGN KEY (tenant_id, component_id) REFERENCES status_component (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id)
);
CREATE INDEX status_event_scope_component_idx ON status_event_scope (tenant_id, component_id);
CREATE INDEX status_event_scope_partner_idx ON status_event_scope (tenant_id, partner_id);
CREATE TABLE status_event_update (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL REFERENCES tenant,
  event_id uuid NOT NULL,
  state text NOT NULL,
  body text NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 5000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, event_id) REFERENCES status_event (tenant_id, id)
);
CREATE INDEX status_event_update_idx ON status_event_update (tenant_id, event_id, seq);
CREATE TABLE status_subscription (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL,
  -- NULL: alle sichtbaren Dienste
  component_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (tenant_id, user_id, component_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, component_id) REFERENCES status_component (tenant_id, id)
);
CREATE INDEX status_subscription_component_idx ON status_subscription (tenant_id, component_id);

-- ── Kundenzufriedenheit: einmal je Lösung ──
CREATE TABLE ticket_rating (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  task_id uuid NOT NULL,
  resolved_at timestamptz NOT NULL,
  score smallint NOT NULL CHECK (score BETWEEN 1 AND 5),
  comment text NOT NULL DEFAULT '' CHECK (length(comment) <= 2000),
  rated_by uuid NOT NULL DEFAULT current_actor(),
  rated_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, task_id, resolved_at),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, rated_by) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX ticket_rating_task_idx ON ticket_rating (tenant_id, partner_id, task_id);
CREATE INDEX ticket_rating_by_idx ON ticket_rating (tenant_id, rated_by);

-- ── CMDB: Lizenzen und Vorlagen ──
CREATE TABLE license (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  partner_id uuid NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  vendor text NOT NULL DEFAULT '',
  metric text NOT NULL CHECK (metric IN ('user', 'device')),
  quantity integer NOT NULL CHECK (quantity BETWEEN 0 AND 1000000),
  -- gepflegt durch Trigger; Differenz zu quantity zeigt Über- und Unterlizenzierung
  assigned integer NOT NULL DEFAULT 0,
  available integer NOT NULL GENERATED ALWAYS AS (quantity - assigned) STORED,
  expires_on date,
  auto_renew boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  -- Verweis auf den Passwort-Tresor, nie der Schlüssel selbst
  secret_reference text NOT NULL DEFAULT '',
  notes text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, id),
  UNIQUE (tenant_id, partner_id, id, metric),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id)
);
CREATE INDEX license_expiry_idx ON license (tenant_id, expires_on) WHERE expires_on IS NOT NULL;
CREATE TABLE license_assignment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  license_id uuid NOT NULL,
  metric text NOT NULL,
  contact_id uuid,
  ci_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  CHECK (CASE metric WHEN 'user' THEN contact_id IS NOT NULL AND ci_id IS NULL ELSE ci_id IS NOT NULL AND contact_id IS NULL END),
  UNIQUE NULLS NOT DISTINCT (tenant_id, license_id, contact_id, ci_id),
  FOREIGN KEY (tenant_id, partner_id, license_id, metric) REFERENCES license (tenant_id, partner_id, id, metric),
  FOREIGN KEY (tenant_id, partner_id, contact_id) REFERENCES contact (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, ci_id) REFERENCES configuration_item (tenant_id, partner_id, id)
);
CREATE INDEX license_assignment_license_idx ON license_assignment (tenant_id, partner_id, license_id);
CREATE INDEX license_assignment_contact_idx ON license_assignment (tenant_id, partner_id, contact_id);
CREATE INDEX license_assignment_ci_idx ON license_assignment (tenant_id, partner_id, ci_id);
CREATE FUNCTION count_license() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE target uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.license_id ELSE NEW.license_id END;
BEGIN
  UPDATE license SET assigned = (SELECT count(*) FROM license_assignment WHERE license_id = target) WHERE id = target;
  RETURN NULL;
END $$;
CREATE TRIGGER license_assignment_count AFTER INSERT OR DELETE ON license_assignment FOR EACH ROW EXECUTE FUNCTION count_license();

CREATE TABLE ci_template (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  type text NOT NULL CHECK (type IN ('workstation', 'server', 'vm', 'network', 'printer', 'mobile', 'cloud_service', 'domain', 'certificate', 'software', 'service', 'other')),
  manufacturer text NOT NULL DEFAULT '',
  model text NOT NULL DEFAULT '',
  criticality smallint NOT NULL DEFAULT 2 CHECK (criticality BETWEEN 1 AND 3),
  warranty_months integer CHECK (warranty_months BETWEEN 1 AND 240),
  notes text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, name)
);
-- Importprotokoll: auch Geräte
ALTER TABLE import_row ADD COLUMN ci_id uuid, ADD FOREIGN KEY (tenant_id, partner_id, ci_id) REFERENCES configuration_item (tenant_id, partner_id, id);
CREATE INDEX import_row_ci_idx ON import_row (tenant_id, partner_id, ci_id) WHERE ci_id IS NOT NULL;

-- ── Ereigniseingang ──
CREATE TABLE event_source (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  -- Der Schlüssel selbst wird nur einmal angezeigt und nie gespeichert
  key_hash text NOT NULL CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  partner_id uuid,
  queue_id uuid,
  -- Meldungen ab dieser Schwere (1 = kritisch) werden zu Tickets
  ticket_severity smallint NOT NULL DEFAULT 3 CHECK (ticket_severity BETWEEN 1 AND 4),
  auto_resolve boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, queue_id) REFERENCES ticket_queue (tenant_id, id)
);
CREATE INDEX event_source_partner_idx ON event_source (tenant_id, partner_id);
CREATE INDEX event_source_queue_idx ON event_source (tenant_id, queue_id);
CREATE TABLE event_alert (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  source_id uuid NOT NULL,
  dedup_key text NOT NULL CHECK (length(dedup_key) BETWEEN 1 AND 200),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  severity smallint NOT NULL CHECK (severity BETWEEN 1 AND 4),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  device text NOT NULL DEFAULT '',
  partner_id uuid,
  ci_id uuid,
  task_id uuid,
  occurrences integer NOT NULL DEFAULT 1,
  first_at timestamptz NOT NULL DEFAULT now(),
  last_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, source_id) REFERENCES event_source (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, ci_id) REFERENCES configuration_item (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id)
);
CREATE UNIQUE INDEX event_alert_open_idx ON event_alert (tenant_id, source_id, dedup_key) WHERE status = 'open';
CREATE INDEX event_alert_list_idx ON event_alert (tenant_id, last_at DESC);
CREATE INDEX event_alert_task_idx ON event_alert (tenant_id, partner_id, task_id);
CREATE INDEX event_alert_ci_idx ON event_alert (tenant_id, partner_id, ci_id);
-- Protokoll jeder Zustellung; Signaturen sind eindeutig und verhindern Wiederholungen
CREATE TABLE event_delivery (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  source_id uuid NOT NULL,
  signature text,
  result text NOT NULL CHECK (result IN ('created', 'bundled', 'repeated', 'resolved', 'ignored', 'unassigned', 'rejected')),
  reason text NOT NULL DEFAULT '',
  alert_id uuid,
  size_bytes integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, source_id, signature),
  FOREIGN KEY (tenant_id, source_id) REFERENCES event_source (tenant_id, id),
  FOREIGN KEY (tenant_id, alert_id) REFERENCES event_alert (tenant_id, id)
);
CREATE INDEX event_delivery_list_idx ON event_delivery (tenant_id, source_id, created_at DESC);
CREATE INDEX event_delivery_alert_idx ON event_delivery (tenant_id, alert_id);
-- Vor der Prüfung des Schlüssels ist nur die Kennung bekannt; mehr als der Mandant wird nicht verraten
CREATE FUNCTION event_source_tenant(p_id uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT tenant_id FROM event_source WHERE id = p_id AND active $$;

-- Herkunft Überwachung: der Server setzt app.event_source, wenn er eine geprüfte Meldung übernimmt
CREATE FUNCTION event_source_name() RETURNS text LANGUAGE sql STABLE AS
$$ SELECT CASE WHEN current_actor() IS NULL THEN nullif(current_setting('app.event_source', true), '') END $$;
CREATE OR REPLACE FUNCTION stamp_task() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  NEW.created_by := current_actor();
  NEW.created_by_name := coalesce(event_source_name(), mail_sender(), (SELECT display_name FROM app_user WHERE id = current_actor()), 'System');
  NEW.source := CASE WHEN event_source_name() IS NOT NULL THEN 'monitoring' WHEN mail_sender() IS NOT NULL THEN 'email' WHEN current_partner() IS NULL THEN 'staff' ELSE 'portal' END;
  NEW.unanswered := current_partner() IS NOT NULL OR mail_sender() IS NOT NULL;
  RETURN NEW;
END $$;

-- Urhebername der neuen Vorgänge setzt die Datenbank
CREATE FUNCTION stamp_itsm() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE who text := coalesce((SELECT display_name FROM app_user WHERE id = current_actor()), 'System');
BEGIN
  RETURN jsonb_populate_record(NEW, jsonb_build_object(TG_ARGV[0], who));
END $$;
CREATE TRIGGER problem_stamp BEFORE INSERT ON problem FOR EACH ROW EXECUTE FUNCTION stamp_itsm('created_by_name');
CREATE TRIGGER change_request_stamp BEFORE INSERT ON change_request FOR EACH ROW EXECUTE FUNCTION stamp_itsm('created_by_name');
CREATE TRIGGER major_incident_stamp BEFORE INSERT ON major_incident FOR EACH ROW EXECUTE FUNCTION stamp_itsm('created_by_name');
CREATE TRIGGER itsm_journal_stamp BEFORE INSERT ON itsm_journal FOR EACH ROW EXECUTE FUNCTION stamp_itsm('author_name');
CREATE TRIGGER ticket_rating_stamp BEFORE INSERT ON ticket_rating FOR EACH ROW EXECUTE FUNCTION stamp_itsm('rated_by_name');
CREATE TRIGGER change_template_stamp BEFORE INSERT OR UPDATE OF name, description, implement_plan, test_plan, backout_plan, active ON change_template FOR EACH ROW EXECUTE FUNCTION stamp_itsm('approved_by_name');
-- Zuständig sind nur interne, aktive Benutzer
CREATE TRIGGER problem_assignee BEFORE INSERT OR UPDATE OF assignee_id ON problem FOR EACH ROW EXECUTE FUNCTION check_assignee();
CREATE TRIGGER change_request_assignee BEFORE INSERT OR UPDATE OF assignee_id ON change_request FOR EACH ROW EXECUTE FUNCTION check_assignee();

-- ── Änderungsstempel, Protokoll, Row Level Security ──
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['itsm_settings','ticket_queue','ticket_queue_member','ticket_tag','task_step','step_template','reply_template','assignment_rule','problem','change_template','change_request',
    'maintenance_window','major_incident','status_component','status_event','license','license_assignment','ci_template','event_source','event_alert'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['itsm_settings','ticket_queue','ticket_queue_member','ticket_tag','task_tag','task_relation','task_step','step_template','reply_template','assignment_rule','problem','change_template',
    'change_request','maintenance_window','major_incident','itsm_link','status_component','status_event','status_event_scope','status_subscription','license','license_assignment','ci_template'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['itsm_settings','ticket_queue','ticket_queue_member','ticket_tag','task_tag','task_relation','task_step','step_template','reply_template','assignment_rule','assignment_log','problem',
    'change_template','change_request','maintenance_window','major_incident','itsm_journal','itsm_link','status_component','status_event','status_event_scope','status_event_update','ticket_rating',
    'license','license_assignment','ci_template','event_source','event_alert','event_delivery'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
  -- Nur anhängen
  FOREACH t IN ARRAY ARRAY['itsm_journal','status_event_update','assignment_log','ticket_rating'] LOOP
    EXECUTE format('CREATE TRIGGER %I_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t, t);
    EXECUTE format('CREATE TRIGGER %I_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_change()', t, t);
  END LOOP;
END $$;
CREATE TRIGGER itsm_journal_audit AFTER INSERT ON itsm_journal FOR EACH ROW EXECUTE FUNCTION audit_row('body', 'seq');
CREATE TRIGGER status_event_update_audit AFTER INSERT ON status_event_update FOR EACH ROW EXECUTE FUNCTION audit_row('body', 'seq');
CREATE TRIGGER assignment_log_audit AFTER INSERT ON assignment_log FOR EACH ROW EXECUTE FUNCTION audit_row('seq');
CREATE TRIGGER ticket_rating_audit AFTER INSERT ON ticket_rating FOR EACH ROW EXECUTE FUNCTION audit_row('comment');
CREATE TRIGGER event_source_audit AFTER INSERT OR UPDATE OR DELETE ON event_source FOR EACH ROW EXECUTE FUNCTION audit_row('key_hash');
-- Meldungen: Anlegen, Zuordnen und Entwarnen; nicht jede Wiederholung
CREATE TRIGGER event_alert_audit AFTER INSERT OR UPDATE OF status, partner_id, ci_id, task_id ON event_alert FOR EACH ROW EXECUTE FUNCTION audit_row('description', 'last_at', 'occurrences');
-- Zustellungen sind selbst das Protokoll; abgelehnte zusätzlich im Audit
CREATE TRIGGER event_delivery_audit AFTER INSERT ON event_delivery FOR EACH ROW WHEN (NEW.result = 'rejected') EXECUTE FUNCTION audit_row('signature');

-- Eigene Einträge; der Hintergrunddienst arbeitet ohne Benutzer
ALTER TABLE status_subscription ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_entries ON status_subscription USING (tenant_id = current_tenant() AND user_id = current_actor());
CREATE POLICY background ON status_subscription USING (tenant_id = current_tenant() AND current_actor() IS NULL AND current_partner() IS NULL);
CREATE POLICY external_read ON ticket_rating FOR SELECT USING (tenant_id = current_tenant() AND partner_id = current_partner());

GRANT SELECT, INSERT, UPDATE ON itsm_settings, ticket_queue, ticket_tag, problem, change_template, change_request, major_incident, status_event, license, event_source, event_alert TO nexora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ticket_queue_member, task_step, step_template, reply_template, assignment_rule, maintenance_window, status_component, license_assignment, ci_template TO nexora_app;
GRANT SELECT, INSERT, DELETE ON task_tag, task_relation, itsm_link, status_event_scope, status_subscription TO nexora_app;
GRANT SELECT, INSERT ON assignment_log, itsm_journal, status_event_update, ticket_rating, event_delivery TO nexora_app;
REVOKE EXECUTE ON FUNCTION event_source_tenant(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION event_source_tenant(uuid) TO nexora_app;

-- ── Daueraufgaben: eigene Funktion, damit schedule_jobs() unverändert bleibt ──
CREATE FUNCTION schedule_itsm_jobs() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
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
  DELETE FROM event_delivery WHERE created_at < now() - interval '90 days';
END $$;
REVOKE EXECUTE ON FUNCTION schedule_itsm_jobs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION schedule_itsm_jobs() TO nexora_app;

-- ── Grundeinstellungen je Mandant; auch beim Anlegen neuer Mandanten aufgerufen ──
CREATE FUNCTION provision_itsm(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES
    (p_tenant, 'problem', 'PRB-', 100001, 999999), (p_tenant, 'change', 'CHG-', 100001, 999999), (p_tenant, 'major', 'MI-', 100001, 999999), (p_tenant, 'license', 'LIZ-', 100001, 999999);
  INSERT INTO itsm_settings (tenant_id) VALUES (p_tenant);
$$;
REVOKE EXECUTE ON FUNCTION provision_itsm(uuid) FROM PUBLIC;
SELECT provision_itsm(id) FROM tenant;
