-- Controlling, Ausbau: Kostenstellenhierarchie, Umlagen mit festgeschriebenen Läufen, Prognoseszenarien und Stundensatz-Kalkulation.
-- Umlagen sind interne Verrechnung zwischen Kostenstellen; das Finanzjournal bleibt unberührt.
-- NX212 Kreis in der Hierarchie · NX213 Umlagelauf ist festgeschrieben

-- ── Kostenstellen: Hierarchie, Art, Verantwortung, Gültigkeit ──
ALTER TABLE cost_center
  ADD COLUMN parent_id uuid,
  -- main: Hauptkostenstelle, auxiliary: Hilfskostenstelle, deren Kosten umgelegt werden sollen
  ADD COLUMN kind text NOT NULL DEFAULT 'main' CHECK (kind IN ('main', 'auxiliary')),
  ADD COLUMN responsible_id uuid,
  ADD COLUMN valid_from date,
  ADD COLUMN valid_to date,
  ADD COLUMN note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  ADD CHECK (valid_to >= valid_from),
  ADD FOREIGN KEY (tenant_id, parent_id) REFERENCES cost_center (tenant_id, id),
  ADD FOREIGN KEY (tenant_id, responsible_id) REFERENCES membership (tenant_id, user_id);
CREATE INDEX cost_center_parent_idx ON cost_center (tenant_id, parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX cost_center_responsible_idx ON cost_center (tenant_id, responsible_id) WHERE responsible_id IS NOT NULL;
-- Kein Kreis, auch nicht bei gleichzeitigen Änderungen: die Sperre reiht alle Umhängungen eines Mandanten ein
CREATE FUNCTION check_cost_center_parent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.parent_id IS NULL THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('cost_center:' || NEW.tenant_id, 0));
  IF EXISTS (
    WITH RECURSIVE up AS (
      SELECT NEW.parent_id AS id
      UNION
      SELECT x.parent_id FROM cost_center x JOIN up ON x.id = up.id WHERE x.tenant_id = NEW.tenant_id AND x.parent_id IS NOT NULL
    ) SELECT 1 FROM up WHERE id = NEW.id)
    THEN RAISE EXCEPTION 'cost center cycle' USING ERRCODE = 'NX212'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cost_center_cycle BEFORE INSERT OR UPDATE OF parent_id ON cost_center FOR EACH ROW EXECUTE FUNCTION check_cost_center_parent();

-- ── Planwerte auch für interne Zeit, damit der Plan bis zum Ergebnis nach Gemeinkosten reicht ──
ALTER TABLE ctl_plan_value DROP CONSTRAINT ctl_plan_value_metric_check,
  ADD CONSTRAINT ctl_plan_value_metric_check CHECK (metric IN ('revenue', 'material', 'external', 'labour', 'overhead', 'labour_internal'));

-- ── Statistische Kennzahlen je Kostenstelle, z. B. Kopfzahl oder Fläche ──
CREATE TABLE ctl_statistic (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  unit text NOT NULL DEFAULT '' CHECK (length(unit) <= 20),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);
CREATE TABLE ctl_statistic_value (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  statistic_id uuid NOT NULL,
  cost_center_id uuid NOT NULL,
  -- gilt ab diesem Monat bis zum nächsten Wert
  valid_from date NOT NULL CHECK (extract(day FROM valid_from) = 1),
  value numeric(14,3) NOT NULL CHECK (value >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, statistic_id, cost_center_id, valid_from),
  FOREIGN KEY (tenant_id, statistic_id) REFERENCES ctl_statistic (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, cost_center_id) REFERENCES cost_center (tenant_id, id)
);

-- ── Umlagezyklen ──
CREATE TABLE ctl_alloc_cycle (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  -- Reihenfolge im Stufenleiterverfahren
  position integer NOT NULL CHECK (position BETWEEN 1 AND 999),
  sender_id uuid NOT NULL,
  -- Anteil der Kosten des Senders, der umgelegt wird
  percent numeric(5,2) NOT NULL DEFAULT 100 CHECK (percent > 0 AND percent <= 100),
  basis text NOT NULL CHECK (basis IN ('percent', 'revenue', 'hours', 'statistic')),
  statistic_id uuid,
  valid_from date NOT NULL CHECK (extract(day FROM valid_from) = 1),
  -- letzter Monat, für den der Zyklus gilt (dessen erster Tag)
  valid_to date CHECK (extract(day FROM valid_to) = 1),
  active boolean NOT NULL DEFAULT true,
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  CHECK (valid_to >= valid_from),
  CHECK ((basis = 'statistic') = (statistic_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, sender_id) REFERENCES cost_center (tenant_id, id),
  FOREIGN KEY (tenant_id, statistic_id) REFERENCES ctl_statistic (tenant_id, id)
);
CREATE TABLE ctl_alloc_receiver (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  cycle_id uuid NOT NULL,
  cost_center_id uuid NOT NULL,
  -- nur bei festen Prozenten; sonst ergibt sich das Gewicht aus der Bezugsgröße des Monats
  percent numeric(5,2) CHECK (percent > 0 AND percent <= 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, cycle_id, cost_center_id),
  FOREIGN KEY (tenant_id, cycle_id) REFERENCES ctl_alloc_cycle (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, cost_center_id) REFERENCES cost_center (tenant_id, id)
);

-- ── Umlageläufe: festgeschrieben mit den Ausgangskosten; Korrektur nur durch Storno und neuen Lauf ──
CREATE TABLE ctl_alloc_run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  revision integer NOT NULL CHECK (revision > 0),
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  created_by_name text NOT NULL DEFAULT '',
  reversed_at timestamptz,
  reversed_by_name text NOT NULL DEFAULT '',
  reverse_reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, month, revision),
  CHECK ((status = 'reversed') = (reversed_at IS NOT NULL AND length(trim(reverse_reason)) > 0))
);
CREATE UNIQUE INDEX ctl_alloc_run_one_posted ON ctl_alloc_run (tenant_id, month) WHERE status = 'posted';
CREATE TRIGGER ctl_alloc_run_stamp BEFORE INSERT ON ctl_alloc_run FOR EACH ROW EXECUTE FUNCTION stamp_creator();
CREATE TABLE ctl_alloc_primary (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  run_id uuid NOT NULL,
  -- leer: Kosten ohne Kostenstelle
  cost_center_id uuid,
  overhead numeric(14,2) NOT NULL,
  labour_internal numeric(14,2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE NULLS NOT DISTINCT (tenant_id, run_id, cost_center_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES ctl_alloc_run (tenant_id, id),
  FOREIGN KEY (tenant_id, cost_center_id) REFERENCES cost_center (tenant_id, id)
);
CREATE TABLE ctl_alloc_line (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  run_id uuid NOT NULL,
  cycle_id uuid NOT NULL,
  -- Stand des Zyklus zum Zeitpunkt des Laufs
  cycle_name text NOT NULL,
  position integer NOT NULL,
  basis text NOT NULL,
  sender_id uuid NOT NULL,
  receiver_id uuid NOT NULL,
  weight numeric(18,4) NOT NULL CHECK (weight > 0),
  amount numeric(14,2) NOT NULL CHECK (amount <> 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, run_id, cycle_id, receiver_id),
  CHECK (sender_id <> receiver_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES ctl_alloc_run (tenant_id, id),
  FOREIGN KEY (tenant_id, cycle_id) REFERENCES ctl_alloc_cycle (tenant_id, id),
  FOREIGN KEY (tenant_id, sender_id) REFERENCES cost_center (tenant_id, id),
  FOREIGN KEY (tenant_id, receiver_id) REFERENCES cost_center (tenant_id, id)
);
CREATE FUNCTION guard_ctl_alloc_run() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE loose text[] := ARRAY['status', 'reversed_at', 'reversed_by_name', 'reverse_reason', 'updated_at', 'version'];
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'allocation run is final' USING ERRCODE = 'NX213'; END IF;
  IF OLD.status <> 'posted' OR NEW.status <> 'reversed' OR to_jsonb(NEW) - loose IS DISTINCT FROM to_jsonb(OLD) - loose
    THEN RAISE EXCEPTION 'allocation run is final' USING ERRCODE = 'NX213'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ctl_alloc_run_guard BEFORE UPDATE OR DELETE ON ctl_alloc_run FOR EACH ROW EXECUTE FUNCTION guard_ctl_alloc_run();
-- Zeilen entstehen nur in derselben Transaktion wie ihr Lauf
CREATE FUNCTION guard_ctl_alloc_detail() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'allocation run is final' USING ERRCODE = 'NX213'; END IF;
  IF NOT EXISTS (SELECT 1 FROM ctl_alloc_run r WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.run_id AND r.status = 'posted' AND r.created_at = now())
    THEN RAISE EXCEPTION 'allocation run is final' USING ERRCODE = 'NX213'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ctl_alloc_primary_guard BEFORE INSERT OR UPDATE OR DELETE ON ctl_alloc_primary FOR EACH ROW EXECUTE FUNCTION guard_ctl_alloc_detail();
CREATE TRIGGER ctl_alloc_line_guard BEFORE INSERT OR UPDATE OR DELETE ON ctl_alloc_line FOR EACH ROW EXECUTE FUNCTION guard_ctl_alloc_detail();

-- ── Prognose: drei Szenarien mit einstellbarer Gewichtung ──
CREATE TABLE ctl_scenario (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  key text NOT NULL CHECK (key IN ('cautious', 'expected', 'optimistic')),
  -- Anteil, mit dem Vereinbartes zählt
  billable_percent numeric(5,2) NOT NULL DEFAULT 100 CHECK (billable_percent BETWEEN 0 AND 100),
  contract_percent numeric(5,2) NOT NULL DEFAULT 100 CHECK (contract_percent BETWEEN 0 AND 100),
  backlog_percent numeric(5,2) NOT NULL DEFAULT 100 CHECK (backlog_percent BETWEEN 0 AND 100),
  -- Faktor auf die Wahrscheinlichkeit der Verkaufschance; das Ergebnis ist auf 100 % begrenzt
  pipeline_percent numeric(5,2) NOT NULL DEFAULT 100 CHECK (pipeline_percent BETWEEN 0 AND 300),
  min_probability integer NOT NULL DEFAULT 0 CHECK (min_probability BETWEEN 0 AND 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, key)
);

-- ── Stundensatz-Kalkulation; alle Werte gibt der Anwender vor ──
CREATE TABLE ctl_rate_scheme (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  -- Rolle, mit deren hinterlegtem Satz verglichen wird; leer: allgemeiner Satz
  qualification_id uuid,
  salary numeric(14,2) NOT NULL CHECK (salary > 0),
  social numeric(5,2) NOT NULL CHECK (social >= 0),
  workdays numeric(5,1) NOT NULL CHECK (workdays BETWEEN 1 AND 366),
  vacation numeric(5,1) NOT NULL CHECK (vacation >= 0),
  sick numeric(5,1) NOT NULL CHECK (sick >= 0),
  holidays numeric(5,1) NOT NULL CHECK (holidays >= 0),
  hours_per_day numeric(4,2) NOT NULL CHECK (hours_per_day > 0 AND hours_per_day <= 24),
  productive numeric(5,2) NOT NULL CHECK (productive > 0 AND productive <= 100),
  overhead numeric(6,2) NOT NULL CHECK (overhead >= 0),
  profit numeric(6,2) NOT NULL CHECK (profit >= 0),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  CHECK (workdays > vacation + sick + holidays),
  FOREIGN KEY (tenant_id, qualification_id) REFERENCES qualification (tenant_id, id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ctl_statistic','ctl_statistic_value','ctl_alloc_cycle','ctl_alloc_receiver','ctl_alloc_run','ctl_alloc_primary','ctl_alloc_line','ctl_scenario','ctl_rate_scheme'] LOOP
    IF t NOT IN ('ctl_statistic_value', 'ctl_alloc_receiver', 'ctl_alloc_primary', 'ctl_alloc_line') THEN EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t); END IF;
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON ctl_statistic, ctl_alloc_cycle, ctl_rate_scheme TO nexora_app;
GRANT SELECT, INSERT, DELETE ON ctl_statistic_value, ctl_alloc_receiver TO nexora_app;
GRANT SELECT, INSERT, UPDATE ON ctl_alloc_run TO nexora_app;
GRANT SELECT, INSERT ON ctl_alloc_primary, ctl_alloc_line TO nexora_app;
GRANT SELECT, UPDATE ON ctl_scenario TO nexora_app;

CREATE OR REPLACE FUNCTION provision_controlling(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO ctl_settings (tenant_id) VALUES (p_tenant);
  INSERT INTO ctl_scenario (tenant_id, key, pipeline_percent) VALUES (p_tenant, 'cautious', 0), (p_tenant, 'expected', 100), (p_tenant, 'optimistic', 150);
$$;
INSERT INTO ctl_scenario (tenant_id, key, pipeline_percent) SELECT t.id, x.key, x.pipeline FROM tenant t CROSS JOIN (VALUES ('cautious', 0), ('expected', 100), ('optimistic', 150)) x(key, pipeline);
