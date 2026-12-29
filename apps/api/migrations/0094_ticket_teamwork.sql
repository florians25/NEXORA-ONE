-- Zusammenarbeit am Ticket: wer es gerade offen hat, Freigaben des Kunden, Rückfragen an Dritte, Zurückstellen mit selbsttätiger Wiederaufnahme.

-- Flüchtig und ohne Protokoll: gilt nur für Sekunden, danach zählt der Eintrag nicht mehr
CREATE TABLE task_presence (
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  task_id uuid NOT NULL,
  user_id uuid NOT NULL,
  writing boolean NOT NULL DEFAULT false,
  seen_at timestamptz NOT NULL DEFAULT now(),
  -- Das Zusammenführen von Partnern verlangt eine Kennung je Zeile
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  PRIMARY KEY (tenant_id, task_id, user_id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id) ON DELETE CASCADE
);
CREATE INDEX task_presence_user_idx ON task_presence (tenant_id, user_id);
CREATE INDEX task_presence_task_idx ON task_presence (tenant_id, partner_id, task_id);

-- Eine Frage an den Kunden, die mit Ja oder Nein entschieden wird. Die Entscheidung bleibt mit Name und Zeitpunkt stehen
CREATE TABLE task_approval (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  task_id uuid NOT NULL,
  question text NOT NULL CHECK (length(trim(question)) BETWEEN 1 AND 2000),
  -- NULL: jede Person des Kunden mit dem Recht zu genehmigen
  contact_id uuid,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'declined', 'withdrawn')),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
  asked_by_name text NOT NULL DEFAULT '',
  decided_by uuid,
  decided_by_name text NOT NULL DEFAULT '',
  -- portal: selbst entschieden; phone, mail: vom Team nach Rückmeldung eingetragen
  channel text CHECK (channel IN ('portal', 'phone', 'mail')),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK ((status = 'open') = (decided_at IS NULL)),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, contact_id) REFERENCES contact (tenant_id, partner_id, id) ON DELETE SET NULL (contact_id)
);
CREATE INDEX task_approval_task_idx ON task_approval (tenant_id, partner_id, task_id);
CREATE INDEX task_approval_contact_idx ON task_approval (tenant_id, partner_id, contact_id);
CREATE FUNCTION keep_task_approval() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'open' AND (NEW.status, NEW.question, NEW.note, NEW.decided_by_name, NEW.decided_at) IS DISTINCT FROM (OLD.status, OLD.question, OLD.note, OLD.decided_by_name, OLD.decided_at) THEN
    RAISE EXCEPTION 'Eine Entscheidung bleibt unverändert';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER task_approval_final BEFORE UPDATE ON task_approval FOR EACH ROW EXECUTE FUNCTION keep_task_approval();
CREATE TRIGGER task_approval_touch BEFORE UPDATE ON task_approval FOR EACH ROW EXECUTE FUNCTION touch_row();

-- Wen wir außerhalb des Kunden zum Ticket gefragt haben. Antworten von dieser Adresse werden zur internen Notiz
CREATE TABLE task_external (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  task_id uuid NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  email text NOT NULL CHECK (email = lower(trim(email)) AND length(email) BETWEEN 3 AND 254),
  asked_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, task_id, email),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id)
);
CREATE INDEX task_external_task_idx ON task_external (tenant_id, partner_id, task_id);

-- Zurückgestelltes Ticket: bei Fälligkeit läuft es von selbst weiter
ALTER TABLE follow_up ADD COLUMN resumes boolean NOT NULL DEFAULT false, ADD CHECK (NOT resumes OR (kind = 'reminder' AND task_id IS NOT NULL));
-- Antwortvorlage mit Folge
ALTER TABLE reply_template ADD COLUMN next_status text CHECK (next_status IN ('waiting', 'resolved'));

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['task_approval', 'task_external'] LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t || '_audit', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['task_presence', 'task_approval', 'task_external'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON task_presence TO nexora_app;
GRANT SELECT, INSERT, UPDATE ON task_approval, task_external TO nexora_app;
