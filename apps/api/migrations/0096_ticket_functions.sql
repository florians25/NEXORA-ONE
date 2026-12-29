-- Ticketfunktionen: Makros, geplant gesendete Antworten, Eskalation, angeheftete Nachrichten und Abschlussart.

-- Mehrere Schritte mit einem Klick; jeder leere Wert lässt das Ticket an dieser Stelle unverändert
CREATE TABLE ticket_macro (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  category_id uuid,
  body text NOT NULL DEFAULT '' CHECK (length(body) <= 10000),
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'internal')),
  next_status text CHECK (next_status IN ('in_progress', 'waiting', 'resolved')),
  wait_reason text CHECK (wait_reason IN ('customer', 'supplier', 'appointment')),
  outcome text CHECK (outcome IN ('fixed', 'workaround', 'advice', 'no_fault', 'third_party', 'no_response')),
  assign_me boolean NOT NULL DEFAULT false,
  set_assignee_id uuid,
  set_queue_id uuid,
  set_priority smallint CHECK (set_priority BETWEEN 1 AND 4),
  set_tag_id uuid,
  step_template_id uuid,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, id),
  CHECK (next_status IS DISTINCT FROM 'resolved' OR (visibility = 'public' AND trim(body) <> '')),
  CHECK ((wait_reason IS NOT NULL) = (next_status IS NOT DISTINCT FROM 'waiting')),
  CHECK (outcome IS NULL OR next_status IS NOT DISTINCT FROM 'resolved'),
  CHECK (NOT assign_me OR set_assignee_id IS NULL),
  FOREIGN KEY (tenant_id, category_id) REFERENCES ticket_category (tenant_id, id),
  FOREIGN KEY (tenant_id, set_assignee_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, set_queue_id) REFERENCES ticket_queue (tenant_id, id),
  FOREIGN KEY (tenant_id, set_tag_id) REFERENCES ticket_tag (tenant_id, id),
  FOREIGN KEY (tenant_id, step_template_id) REFERENCES step_template (tenant_id, id) ON DELETE SET NULL (step_template_id)
);
CREATE INDEX ticket_macro_category_idx ON ticket_macro (tenant_id, category_id);
CREATE INDEX ticket_macro_assignee_idx ON ticket_macro (tenant_id, set_assignee_id);
CREATE INDEX ticket_macro_queue_idx ON ticket_macro (tenant_id, set_queue_id);
CREATE INDEX ticket_macro_tag_idx ON ticket_macro (tenant_id, set_tag_id);
CREATE INDEX ticket_macro_steps_idx ON ticket_macro (tenant_id, step_template_id);

-- Antwort an den Kunden, die erst zum Termin hinausgeht. held: nicht gesendet, weil sich das Ticket inzwischen geändert hat
CREATE TABLE task_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  task_id uuid NOT NULL,
  body text NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 10000),
  send_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'sent', 'held', 'cancelled')),
  hold_reason text CHECK (hold_reason IN ('customer_wrote', 'ticket_done', 'author_gone')),
  author_id uuid NOT NULL,
  author_name text NOT NULL DEFAULT '',
  message_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK ((status = 'held') = (hold_reason IS NOT NULL)),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, task_id, message_id) REFERENCES task_message (tenant_id, task_id, id),
  FOREIGN KEY (tenant_id, author_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX task_outbox_task_idx ON task_outbox (tenant_id, partner_id, task_id);
CREATE INDEX task_outbox_author_idx ON task_outbox (tenant_id, author_id);

-- Eskalation mit Grund, vom Team oder vom Kunden; höchstens eine offene je Ticket
CREATE TABLE task_escalation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  task_id uuid NOT NULL,
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 2000),
  from_customer boolean NOT NULL DEFAULT false,
  raised_by_name text NOT NULL DEFAULT '',
  ended_at timestamptz,
  ended_by_name text NOT NULL DEFAULT '',
  end_note text NOT NULL DEFAULT '' CHECK (length(end_note) <= 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id)
);
CREATE INDEX task_escalation_task_idx ON task_escalation (tenant_id, partner_id, task_id);
CREATE UNIQUE INDEX task_escalation_open_idx ON task_escalation (tenant_id, task_id) WHERE ended_at IS NULL;

-- Nachrichten, die das Team oben auf der Seite sehen will
CREATE TABLE task_pin (
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  task_id uuid NOT NULL,
  message_id uuid NOT NULL,
  pinned_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  PRIMARY KEY (tenant_id, message_id),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, task_id, message_id) REFERENCES task_message (tenant_id, task_id, id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id)
);
CREATE INDEX task_pin_task_idx ON task_pin (tenant_id, partner_id, task_id);

ALTER TABLE task ADD COLUMN outcome text CHECK (outcome IN ('fixed', 'workaround', 'advice', 'no_fault', 'third_party', 'no_response')),
  -- Beginn der offenen Eskalation, gespiegelt für Liste und Filter
  ADD COLUMN escalated_at timestamptz;
CREATE INDEX task_escalated_idx ON task (tenant_id, escalated_at) WHERE escalated_at IS NOT NULL;

-- Eine Eskalation endet mit der Lösung von selbst
CREATE FUNCTION mirror_escalation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE task SET escalated_at = CASE WHEN NEW.ended_at IS NULL THEN NEW.created_at END WHERE id = NEW.task_id AND tenant_id = NEW.tenant_id
    AND escalated_at IS DISTINCT FROM CASE WHEN NEW.ended_at IS NULL THEN NEW.created_at END;
  RETURN NULL;
END $$;
CREATE TRIGGER task_escalation_mirror AFTER INSERT OR UPDATE OF ended_at ON task_escalation FOR EACH ROW EXECUTE FUNCTION mirror_escalation();
CREATE FUNCTION end_escalation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE task_escalation SET ended_at = now(), ended_by_name = coalesce((SELECT display_name FROM app_user WHERE id = current_actor()), 'System')
  WHERE tenant_id = NEW.tenant_id AND task_id = NEW.id AND ended_at IS NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER task_end_escalation AFTER UPDATE OF status ON task FOR EACH ROW
  WHEN (OLD.escalated_at IS NOT NULL AND NEW.status IN ('resolved', 'closed', 'rejected', 'cancelled') AND NEW.status <> OLD.status) EXECUTE FUNCTION end_escalation();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ticket_macro', 'task_outbox', 'task_escalation'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t || '_touch', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['ticket_macro', 'task_outbox', 'task_escalation', 'task_pin'] LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row(%s)', t || '_audit', t, CASE t WHEN 'task_outbox' THEN '''body''' ELSE '' END);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON ticket_macro TO nexora_app;
GRANT SELECT, INSERT, UPDATE ON task_outbox, task_escalation TO nexora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON task_pin TO nexora_app;
