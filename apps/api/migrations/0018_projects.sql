-- Projekte: Strukturplan, Termine, Budget, Risiken, Änderungen, Abnahmen und Abrechnung.
-- Zeiten bleiben in time_entry, Forderungen im Fakturavorrat, Fremdkosten in cost_allocation.
-- Zeilen tragen interne Angaben: Kunden haben hier keinen Tabellenzugriff, das Portal liest über eigene Dienste.

CREATE TABLE project (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  internal_note text NOT NULL DEFAULT '',
  -- Vorlagen stehen in derselben Tabelle und nehmen an keinem Ablauf teil
  template boolean NOT NULL DEFAULT false,
  -- leer: internes Projekt oder Vorlage
  partner_id uuid,
  site_id uuid,
  contact_id uuid,
  lead_id uuid,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'on_hold', 'completed', 'cancelled')),
  status_note text NOT NULL DEFAULT '',
  billing_type text NOT NULL CHECK (billing_type IN ('fixed', 'time_material', 'internal')),
  start_date date NOT NULL,
  -- zugesagtes Ende; das errechnete Ende steht in planned_end
  due_date date,
  planned_end date,
  health text NOT NULL DEFAULT 'green' CHECK (health IN ('green', 'yellow', 'red')),
  health_reason text NOT NULL DEFAULT '',
  health_at timestamptz,
  progress integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  -- Angebot oder Auftrag, aus dem das Projekt stammt
  source_document_id uuid,
  -- Aufwand: Auftragsposition, gegen die freigegebene Stunden zählen
  time_item_id uuid,
  -- Kostenstelle interner Projekte
  cost_center_id uuid,
  warn_percent integer NOT NULL DEFAULT 80 CHECK (warn_percent BETWEEN 1 AND 100),
  acceptance_required boolean NOT NULL DEFAULT true,
  portal_visible boolean NOT NULL DEFAULT false,
  -- Text für den Kunden, nur im Portal
  portal_note text NOT NULL DEFAULT '',
  completed_at timestamptz,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, id),
  UNIQUE (tenant_id, number),
  CHECK (template OR (billing_type = 'internal') = (partner_id IS NULL)),
  CHECK (NOT template OR (partner_id IS NULL AND status = 'draft' AND source_document_id IS NULL AND NOT portal_visible)),
  CHECK (due_date >= start_date),
  CHECK (health = 'green' OR length(trim(health_reason)) > 0),
  CHECK (NOT portal_visible OR partner_id IS NOT NULL),
  CHECK (partner_id IS NOT NULL OR (site_id IS NULL AND contact_id IS NULL AND source_document_id IS NULL)),
  CHECK (time_item_id IS NULL OR (source_document_id IS NOT NULL AND billing_type = 'time_material')),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, site_id) REFERENCES site (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, contact_id) REFERENCES contact (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, source_document_id) REFERENCES sales_document (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, time_item_id) REFERENCES sales_item (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, lead_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, cost_center_id) REFERENCES cost_center (tenant_id, id)
);
CREATE INDEX project_partner_idx ON project (tenant_id, partner_id, created_at DESC);
CREATE INDEX project_status_idx ON project (tenant_id, status, due_date) WHERE NOT template;
CREATE INDEX project_source_idx ON project (tenant_id, source_document_id) WHERE source_document_id IS NOT NULL;
CREATE TRIGGER project_stamp BEFORE INSERT ON project FOR EACH ROW EXECUTE FUNCTION stamp_creator();
CREATE TRIGGER project_lead_insert BEFORE INSERT ON project FOR EACH ROW WHEN (NEW.lead_id IS NOT NULL) EXECUTE FUNCTION check_lead();
CREATE TRIGGER project_lead_update BEFORE UPDATE OF lead_id ON project FOR EACH ROW WHEN (NEW.lead_id IS NOT NULL AND NEW.lead_id IS DISTINCT FROM OLD.lead_id) EXECUTE FUNCTION check_lead();

CREATE TABLE project_member (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  project_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role text NOT NULL DEFAULT '' CHECK (length(role) <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, project_id, user_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES project (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX project_member_user_idx ON project_member (tenant_id, user_id);

-- ── Strukturplan ──
CREATE TABLE project_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  project_id uuid NOT NULL,
  parent_id uuid,
  kind text NOT NULL CHECK (kind IN ('phase', 'package', 'task', 'milestone')),
  position integer NOT NULL DEFAULT 1 CHECK (position > 0),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'blocked', 'done', 'cancelled')),
  status_note text NOT NULL DEFAULT '',
  progress integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  priority integer NOT NULL DEFAULT 3 CHECK (priority BETWEEN 1 AND 4),
  assignee_id uuid,
  effort_minutes integer NOT NULL DEFAULT 0 CHECK (effort_minutes BETWEEN 0 AND 6000000),
  -- Dauer in Arbeitstagen; Meilensteine haben keine
  duration_days integer NOT NULL DEFAULT 1 CHECK (duration_days BETWEEN 0 AND 2000),
  -- frühester Beginn, falls vorgegeben
  not_before date,
  -- errechnet aus Dauer, Abhängigkeiten und Arbeitskalender
  start_date date,
  end_date date,
  slack_days integer,
  critical boolean NOT NULL DEFAULT false,
  acceptance_required boolean NOT NULL DEFAULT false,
  portal_visible boolean NOT NULL DEFAULT false,
  done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, project_id, id),
  CHECK (kind <> 'milestone' OR (duration_days = 0 AND effort_minutes = 0)),
  CHECK (kind <> 'task' OR duration_days >= 1),
  CHECK (kind = 'milestone' OR NOT acceptance_required),
  CHECK (kind IN ('phase', 'milestone') OR NOT portal_visible),
  CHECK (kind IN ('task', 'milestone') OR (assignee_id IS NULL AND effort_minutes = 0 AND not_before IS NULL)),
  CHECK (kind <> 'phase' OR parent_id IS NULL),
  CHECK (status <> 'blocked' OR length(trim(status_note)) > 0),
  FOREIGN KEY (tenant_id, project_id) REFERENCES project (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id, parent_id) REFERENCES project_item (tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX project_item_tree_idx ON project_item (tenant_id, project_id, parent_id, position);
CREATE INDEX project_item_assignee_idx ON project_item (tenant_id, assignee_id, end_date) WHERE assignee_id IS NOT NULL AND status NOT IN ('done', 'cancelled');
CREATE TRIGGER project_item_assignee_insert BEFORE INSERT ON project_item FOR EACH ROW EXECUTE FUNCTION check_assignee();
CREATE TRIGGER project_item_assignee_update BEFORE UPDATE OF assignee_id ON project_item FOR EACH ROW WHEN (NEW.assignee_id IS DISTINCT FROM OLD.assignee_id) EXECUTE FUNCTION check_assignee();

-- Phase > Arbeitspaket > Aufgabe/Meilenstein: die feste Rangfolge schließt Kreise im Baum aus
CREATE FUNCTION check_project_item() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.kind <> OLD.kind THEN RAISE EXCEPTION 'kind is fixed' USING ERRCODE = 'NX182'; END IF;
  IF NEW.parent_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM project_item x WHERE x.tenant_id = NEW.tenant_id AND x.project_id = NEW.project_id AND x.id = NEW.parent_id
      AND (x.kind = 'phase' OR (x.kind = 'package' AND NEW.kind IN ('task', 'milestone'))))
    THEN RAISE EXCEPTION 'parent does not fit' USING ERRCODE = 'NX182'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER project_item_structure BEFORE INSERT OR UPDATE OF parent_id, kind ON project_item FOR EACH ROW EXECUTE FUNCTION check_project_item();

CREATE TABLE project_dependency (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  project_id uuid NOT NULL,
  from_id uuid NOT NULL,
  to_id uuid NOT NULL,
  -- Ende-Anfang, Anfang-Anfang, Ende-Ende, Anfang-Ende
  type text NOT NULL DEFAULT 'FS' CHECK (type IN ('FS', 'SS', 'FF', 'SF')),
  -- Abstand in Arbeitstagen, negativ für Überlappung
  lag_days integer NOT NULL DEFAULT 0 CHECK (lag_days BETWEEN -365 AND 365),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, project_id, from_id, to_id),
  CHECK (from_id <> to_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES project (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id, from_id) REFERENCES project_item (tenant_id, project_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, project_id, to_id) REFERENCES project_item (tenant_id, project_id, id) ON DELETE CASCADE
);
CREATE INDEX project_dependency_to_idx ON project_dependency (tenant_id, project_id, to_id);

-- Kein Kreis, auch nicht bei gleichzeitigem Anlegen: die Projektzeile reiht alle Prüfungen ein
CREATE FUNCTION check_project_dependency() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM project WHERE tenant_id = NEW.tenant_id AND id = NEW.project_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM project_item WHERE tenant_id = NEW.tenant_id AND id IN (NEW.from_id, NEW.to_id) AND kind NOT IN ('task', 'milestone'))
    THEN RAISE EXCEPTION 'only tasks and milestones have dependencies' USING ERRCODE = 'NX182'; END IF;
  IF EXISTS (
    WITH RECURSIVE reach AS (
      SELECT NEW.to_id AS id
      UNION
      SELECT d.to_id FROM project_dependency d JOIN reach r ON d.from_id = r.id WHERE d.tenant_id = NEW.tenant_id AND d.project_id = NEW.project_id AND d.id <> NEW.id
    ) SELECT 1 FROM reach WHERE id = NEW.from_id)
    THEN RAISE EXCEPTION 'dependency cycle' USING ERRCODE = 'NX181'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER project_dependency_cycle BEFORE INSERT OR UPDATE ON project_dependency FOR EACH ROW EXECUTE FUNCTION check_project_dependency();

-- ── Zeiten: vorhandene Zeiterfassung erweitert ──
ALTER TABLE time_entry
  ADD COLUMN project_id uuid,
  ADD COLUMN project_item_id uuid,
  ADD COLUMN cost_center_id uuid,
  ADD FOREIGN KEY (tenant_id, project_id) REFERENCES project (tenant_id, id),
  ADD FOREIGN KEY (tenant_id, project_id, project_item_id) REFERENCES project_item (tenant_id, project_id, id),
  ADD FOREIGN KEY (tenant_id, cost_center_id) REFERENCES cost_center (tenant_id, id);
DO $$
DECLARE r record;
BEGIN
  -- die beiden unbenannten Regeln aus 0007, die nur Auftrag und Ticket kannten
  FOR r IN SELECT conname FROM pg_constraint WHERE conrelid = 'time_entry'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%order_id%' LOOP
    EXECUTE format('ALTER TABLE time_entry DROP CONSTRAINT %I', r.conname);
  END LOOP;
END $$;
ALTER TABLE time_entry
  ADD CONSTRAINT time_entry_one_target CHECK (num_nonnulls(order_id, task_id, project_id) <= 1),
  ADD CONSTRAINT time_entry_target_partner CHECK (CASE WHEN order_id IS NOT NULL OR task_id IS NOT NULL THEN partner_id IS NOT NULL WHEN project_id IS NULL THEN partner_id IS NULL ELSE true END),
  ADD CONSTRAINT time_entry_project_item CHECK (project_item_id IS NULL OR project_id IS NOT NULL),
  -- Kostenstelle nur für interne Zeit
  ADD CONSTRAINT time_entry_cost_center CHECK (cost_center_id IS NULL OR partner_id IS NULL);
CREATE INDEX time_entry_project_idx ON time_entry (tenant_id, project_id, project_item_id) WHERE project_id IS NOT NULL;
CREATE INDEX time_entry_cost_center_idx ON time_entry (tenant_id, cost_center_id, day) WHERE cost_center_id IS NOT NULL;

CREATE FUNCTION check_time_project() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE x project;
BEGIN
  IF NEW.project_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO x FROM project WHERE tenant_id = NEW.tenant_id AND id = NEW.project_id;
  IF x.template OR x.partner_id IS DISTINCT FROM NEW.partner_id
    OR (NEW.project_item_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM project_item WHERE tenant_id = NEW.tenant_id AND id = NEW.project_item_id AND kind = 'task'))
    THEN RAISE EXCEPTION 'time does not fit the project' USING ERRCODE = 'NX183'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER time_entry_project BEFORE INSERT OR UPDATE OF project_id, project_item_id, partner_id ON time_entry FOR EACH ROW EXECUTE FUNCTION check_time_project();

ALTER TABLE service_settlement
  ADD COLUMN project_id uuid,
  -- Projekt aus einem Auftrag: Übergabe gegen dessen Position
  ADD COLUMN transfer_id uuid,
  ADD FOREIGN KEY (tenant_id, partner_id, project_id) REFERENCES project (tenant_id, partner_id, id),
  ADD FOREIGN KEY (tenant_id, transfer_id) REFERENCES sales_transfer (tenant_id, id);
CREATE INDEX service_settlement_project_idx ON service_settlement (tenant_id, partner_id, project_id) WHERE project_id IS NOT NULL;

-- ── Verknüpfte Tickets und Serviceaufträge ──
CREATE TABLE project_link (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  project_id uuid NOT NULL,
  partner_id uuid NOT NULL,
  project_item_id uuid,
  order_id uuid,
  task_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  -- ein Vorgang gehört zu höchstens einem Projekt
  UNIQUE (tenant_id, order_id),
  UNIQUE (tenant_id, task_id),
  CHECK (num_nonnulls(order_id, task_id) = 1),
  FOREIGN KEY (tenant_id, partner_id, project_id) REFERENCES project (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, project_id, project_item_id) REFERENCES project_item (tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, partner_id, order_id) REFERENCES service_order (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id)
);
CREATE INDEX project_link_project_idx ON project_link (tenant_id, project_id);

-- ── Budget und Kosten (nur mit project.internal) ──
CREATE TABLE internal_rate (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  -- leer: gilt für alle ohne eigenen Satz
  user_id uuid,
  rate numeric(14,4) NOT NULL CHECK (rate >= 0),
  valid_from date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE NULLS NOT DISTINCT (tenant_id, user_id, valid_from),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);
CREATE TABLE project_budget (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  project_id uuid NOT NULL,
  -- Phase; leer: ohne Phase
  item_id uuid,
  minutes integer NOT NULL DEFAULT 0 CHECK (minutes >= 0),
  labour numeric(14,2) NOT NULL DEFAULT 0 CHECK (labour >= 0),
  material numeric(14,2) NOT NULL DEFAULT 0 CHECK (material >= 0),
  external numeric(14,2) NOT NULL DEFAULT 0 CHECK (external >= 0),
  revenue numeric(14,2) NOT NULL DEFAULT 0 CHECK (revenue >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE NULLS NOT DISTINCT (tenant_id, project_id, item_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES project (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id, item_id) REFERENCES project_item (tenant_id, project_id, id)
);
-- Kosten ohne Beleg im System, z. B. Entnahme ohne Lagerbuchung. Storno durch Gegenbuchung.
CREATE TABLE project_cost (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  project_id uuid NOT NULL,
  item_id uuid,
  kind text NOT NULL CHECK (kind IN ('material', 'external')),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  amount numeric(14,2) NOT NULL CHECK (amount <> 0),
  day date NOT NULL,
  reverses_id uuid,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, project_id, id),
  UNIQUE (tenant_id, reverses_id),
  CHECK (reverses_id IS NOT NULL OR amount > 0),
  FOREIGN KEY (tenant_id, project_id) REFERENCES project (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id, item_id) REFERENCES project_item (tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, project_id, reverses_id) REFERENCES project_cost (tenant_id, project_id, id)
);
CREATE INDEX project_cost_idx ON project_cost (tenant_id, project_id, day);
CREATE TRIGGER project_cost_stamp BEFORE INSERT ON project_cost FOR EACH ROW EXECUTE FUNCTION stamp_creator();
CREATE TRIGGER project_cost_final BEFORE UPDATE OR DELETE ON project_cost FOR EACH ROW EXECUTE FUNCTION forbid_change();
-- Bestellpositionen für das Projekt: gebunden, bis die Eingangsrechnung zugeordnet ist
CREATE TABLE project_commitment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  project_id uuid NOT NULL,
  item_id uuid,
  order_item_id uuid NOT NULL,
  kind text NOT NULL DEFAULT 'external' CHECK (kind IN ('material', 'external')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, order_item_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES project (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id, item_id) REFERENCES project_item (tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, order_item_id) REFERENCES purchase_order_item (tenant_id, id)
);
CREATE INDEX project_commitment_idx ON project_commitment (tenant_id, project_id);
-- Eingangsrechnungen kommen über die vorhandene Kostenaufteilung; sie verhindert, dass mehr als der Rechnungsbetrag verteilt wird
ALTER TABLE cost_allocation_line
  ADD COLUMN project_id uuid,
  ADD COLUMN project_item_id uuid,
  ADD CHECK (project_item_id IS NULL OR project_id IS NOT NULL),
  ADD FOREIGN KEY (tenant_id, project_id) REFERENCES project (tenant_id, id),
  ADD FOREIGN KEY (tenant_id, project_id, project_item_id) REFERENCES project_item (tenant_id, project_id, id);
CREATE INDEX cost_allocation_line_project_idx ON cost_allocation_line (tenant_id, project_id) WHERE project_id IS NOT NULL;

-- ── Risiken, offene Punkte, Änderungen ──
CREATE TABLE project_risk (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  project_id uuid NOT NULL,
  kind text NOT NULL DEFAULT 'risk' CHECK (kind IN ('risk', 'chance')),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  probability integer NOT NULL CHECK (probability BETWEEN 1 AND 5),
  impact integer NOT NULL CHECK (impact BETWEEN 1 AND 5),
  score integer GENERATED ALWAYS AS (probability * impact) STORED,
  measure text NOT NULL DEFAULT '',
  owner_id uuid,
  due_on date,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'mitigated', 'occurred', 'closed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES project (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX project_risk_idx ON project_risk (tenant_id, project_id, status);
CREATE TABLE project_issue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  project_id uuid NOT NULL,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  owner_id uuid,
  due_on date,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  result text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (status <> 'done' OR length(trim(result)) > 0),
  FOREIGN KEY (tenant_id, project_id) REFERENCES project (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX project_issue_idx ON project_issue (tenant_id, project_id, status);
CREATE TRIGGER project_issue_stamp BEFORE INSERT ON project_issue FOR EACH ROW EXECUTE FUNCTION stamp_creator();
CREATE TABLE project_change (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  project_id uuid NOT NULL,
  number integer NOT NULL CHECK (number > 0),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  reason text NOT NULL CHECK (length(trim(reason)) > 0),
  -- Auswirkung: Kosten und Erlös intern, Termin in Kalendertagen
  cost_effect numeric(14,2) NOT NULL DEFAULT 0,
  revenue_effect numeric(14,2) NOT NULL DEFAULT 0,
  days_effect integer NOT NULL DEFAULT 0 CHECK (days_effect BETWEEN -2000 AND 2000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'rejected')),
  decision_note text NOT NULL DEFAULT '',
  decided_by_name text NOT NULL DEFAULT '',
  decided_at timestamptz,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, project_id, number),
  CHECK ((status = 'open') = (decided_at IS NULL)),
  FOREIGN KEY (tenant_id, project_id) REFERENCES project (tenant_id, id)
);
CREATE TRIGGER project_change_stamp BEFORE INSERT ON project_change FOR EACH ROW EXECUTE FUNCTION stamp_creator();
CREATE FUNCTION guard_project_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'open' THEN RAISE EXCEPTION 'change request is decided' USING ERRCODE = 'NX184'; END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER project_change_final BEFORE UPDATE OR DELETE ON project_change FOR EACH ROW EXECUTE FUNCTION guard_project_change();

-- ── Abnahme und Statusbericht: unveränderlich, die jüngste gilt ──
CREATE TABLE project_acceptance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL REFERENCES tenant,
  project_id uuid NOT NULL,
  -- Meilenstein; leer: Gesamtabnahme
  item_id uuid,
  subject text NOT NULL,
  result text NOT NULL CHECK (result IN ('accepted', 'accepted_with_defects', 'rejected')),
  note text NOT NULL DEFAULT '',
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  -- PNG, bei Abnahme vor Ort
  signature bytea CHECK (octet_length(signature) <= 200000),
  channel text NOT NULL CHECK (channel IN ('onsite', 'portal', 'document')),
  decided_by uuid,
  recorded_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK (result = 'accepted' OR length(trim(note)) > 0),
  FOREIGN KEY (tenant_id, project_id) REFERENCES project (tenant_id, id),
  FOREIGN KEY (tenant_id, project_id, item_id) REFERENCES project_item (tenant_id, project_id, id)
);
CREATE INDEX project_acceptance_idx ON project_acceptance (tenant_id, project_id, item_id, seq DESC);
CREATE TABLE project_report (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  project_id uuid NOT NULL,
  number integer NOT NULL CHECK (number > 0),
  health text NOT NULL,
  summary text NOT NULL CHECK (length(trim(summary)) > 0),
  -- im Portal abrufbar
  portal_visible boolean NOT NULL DEFAULT false,
  file bytea NOT NULL,
  sha256 text NOT NULL,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, project_id, number),
  FOREIGN KEY (tenant_id, project_id) REFERENCES project (tenant_id, id)
);
CREATE TRIGGER project_report_stamp BEFORE INSERT ON project_report FOR EACH ROW EXECUTE FUNCTION stamp_creator();
CREATE TRIGGER project_acceptance_final BEFORE UPDATE OR DELETE ON project_acceptance FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER project_report_final BEFORE UPDATE OR DELETE ON project_report FOR EACH ROW EXECUTE FUNCTION forbid_change();

-- ── Abrechnungsplan für Festpreise ──
CREATE TABLE project_billing (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  project_id uuid NOT NULL,
  partner_id uuid NOT NULL,
  -- Meilenstein, der die Rate auslöst
  item_id uuid NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  -- Anteil an einer Position des Kundenauftrags oder eigener Betrag
  sales_item_id uuid,
  percent numeric(5,2) CHECK (percent > 0 AND percent <= 100),
  amount numeric(14,2) CHECK (amount > 0),
  generation integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'billed')),
  billable_id uuid,
  transfer_id uuid,
  billed_by_name text NOT NULL DEFAULT '',
  billed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (CASE WHEN sales_item_id IS NULL THEN amount IS NOT NULL AND percent IS NULL ELSE percent IS NOT NULL AND amount IS NULL END),
  CHECK ((status = 'billed') = (billed_at IS NOT NULL AND num_nonnulls(billable_id, transfer_id) = 1)),
  FOREIGN KEY (tenant_id, partner_id, project_id) REFERENCES project (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, project_id, item_id) REFERENCES project_item (tenant_id, project_id, id),
  FOREIGN KEY (tenant_id, partner_id, sales_item_id) REFERENCES sales_item (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, billable_id) REFERENCES billable_item (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, transfer_id) REFERENCES sales_transfer (tenant_id, id)
);
CREATE INDEX project_billing_idx ON project_billing (tenant_id, project_id, status);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['project','project_member','project_item','project_dependency','project_link','internal_rate','project_budget','project_commitment','project_risk','project_issue','project_change','project_billing'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO nexora_app', t);
  END LOOP;
  REVOKE DELETE ON project FROM nexora_app;
  FOREACH t IN ARRAY ARRAY['project_cost','project_acceptance','project_report'] LOOP
    EXECUTE format('GRANT SELECT, INSERT ON %I TO nexora_app', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['project','project_member','project_item','project_dependency','project_link','internal_rate','project_budget','project_commitment','project_risk','project_issue','project_change','project_billing',
    'project_cost','project_acceptance','project_report'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;

-- Abgeschlossene und abgebrochene Projekte ändern Plan, Team und Register nicht mehr. Raten, Fremdkosten und Belege dürfen folgen.
CREATE FUNCTION guard_project_open() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r jsonb := to_jsonb(CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END);
BEGIN
  IF EXISTS (SELECT 1 FROM project WHERE tenant_id = (r ->> 'tenant_id')::uuid AND id = (r ->> 'project_id')::uuid AND status IN ('completed', 'cancelled'))
    THEN RAISE EXCEPTION 'project is closed' USING ERRCODE = 'NX184'; END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['project_member','project_item','project_dependency','project_link','project_budget','project_risk','project_issue','project_change'] LOOP
    EXECUTE format('CREATE TRIGGER %I_open BEFORE INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION guard_project_open()', t, t);
  END LOOP;
END $$;
CREATE TRIGGER project_cost_audit AFTER INSERT ON project_cost FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER project_acceptance_audit AFTER INSERT ON project_acceptance FOR EACH ROW EXECUTE FUNCTION audit_row('signature');
CREATE TRIGGER project_report_audit AFTER INSERT ON project_report FOR EACH ROW EXECUTE FUNCTION audit_row('file');

CREATE FUNCTION provision_projects(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES (p_tenant, 'project', 'PR-', 100001, 999999);
$$;
REVOKE EXECUTE ON FUNCTION provision_projects(uuid) FROM PUBLIC;
SELECT provision_projects(id) FROM tenant;

UPDATE role SET permissions = permissions || CASE key
  WHEN 'owner' THEN '{project.read,project.write,project.internal,project.accept}'::text[]
  WHEN 'service_desk' THEN '{project.read}'::text[]
  WHEN 'technician' THEN '{project.read}'::text[]
  WHEN 'dispatcher' THEN '{project.read,project.write}'::text[]
  WHEN 'sales' THEN '{project.read,project.write,project.internal}'::text[]
  WHEN 'purchasing' THEN '{project.read}'::text[]
  WHEN 'accounting' THEN '{project.read,project.internal}'::text[]
  WHEN 'auditor' THEN '{project.read,project.internal}'::text[]
  WHEN 'customer_admin' THEN '{project.read,project.accept}'::text[]
  WHEN 'customer_approver' THEN '{project.read,project.accept}'::text[]
  WHEN 'customer_contact' THEN '{project.read}'::text[]
  ELSE '{}'::text[] END
WHERE key IN ('owner','service_desk','technician','dispatcher','sales','purchasing','accounting','auditor','customer_admin','customer_approver','customer_contact');
