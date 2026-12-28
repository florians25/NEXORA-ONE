-- Monatliches Arbeitszeitblatt je Kunde: von Hand ergänzte Einträge und die versendeten Fassungen

CREATE TABLE time_sheet_line (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  day date NOT NULL,
  person text NOT NULL DEFAULT '' CHECK (length(person) <= 200),
  -- Uhrzeiten sind freiwillig, aber nur gemeinsam
  starts_at time,
  ends_at time,
  description text NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 2000),
  work_minutes integer NOT NULL DEFAULT 0 CHECK (work_minutes BETWEEN 0 AND 60000),
  travel_minutes integer NOT NULL DEFAULT 0 CHECK (travel_minutes BETWEEN 0 AND 60000),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  CHECK (work_minutes + travel_minutes > 0),
  CHECK ((starts_at IS NULL) = (ends_at IS NULL)),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id)
);
CREATE INDEX time_sheet_line_partner_idx ON time_sheet_line (tenant_id, partner_id, day);
CREATE INDEX time_entry_partner_day_idx ON time_entry (tenant_id, partner_id, day) WHERE partner_id IS NOT NULL;

-- genau die Fassung, die der Kunde bekommen hat
CREATE TABLE time_sheet (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  month date NOT NULL CHECK (extract(day FROM month) = 1),
  revision integer NOT NULL CHECK (revision > 0),
  number text NOT NULL,
  mail_id uuid NOT NULL,
  file bytea NOT NULL,
  size integer NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (encode(sha256(file), 'hex') = sha256 AND length(file) = size),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, mail_id),
  UNIQUE (tenant_id, partner_id, month, revision),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, mail_id) REFERENCES mail_outbound (tenant_id, id)
);
CREATE TRIGGER time_sheet_immutable BEFORE UPDATE OR DELETE ON time_sheet FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER time_sheet_no_truncate BEFORE TRUNCATE ON time_sheet FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
CREATE TRIGGER time_sheet_stamp BEFORE INSERT ON time_sheet FOR EACH ROW EXECUTE FUNCTION stamp_creator();
CREATE TRIGGER time_sheet_audit AFTER INSERT ON time_sheet FOR EACH ROW EXECUTE FUNCTION audit_row('file');
CREATE TRIGGER time_sheet_line_stamp BEFORE INSERT ON time_sheet_line FOR EACH ROW EXECUTE FUNCTION stamp_creator();
CREATE TRIGGER time_sheet_line_touch BEFORE UPDATE ON time_sheet_line FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER time_sheet_line_audit AFTER INSERT OR UPDATE OR DELETE ON time_sheet_line FOR EACH ROW EXECUTE FUNCTION audit_row();
ALTER TABLE time_sheet_line ENABLE ROW LEVEL SECURITY;
ALTER TABLE time_sheet ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_all ON time_sheet_line USING (tenant_id = current_tenant() AND current_partner() IS NULL);
CREATE POLICY internal_all ON time_sheet USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT, UPDATE, DELETE ON time_sheet_line TO nexora_app;
GRANT SELECT, INSERT ON time_sheet TO nexora_app;

-- Versendete Arbeitszeitblätter unterliegen nicht der Löschfrist des Postausgangs
CREATE OR REPLACE FUNCTION retention_due(p_area text, p_before timestamptz) RETURNS TABLE (id uuid, created_at timestamptz) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  -- E-Mails mit Belegen, wartende und durch Löschsperren geschützte bleiben
  SELECT m.id, m.created_at FROM mail_outbound m
   WHERE p_area = 'mail_outbound' AND m.tenant_id = current_tenant() AND current_partner() IS NULL AND m.created_at < p_before
     AND m.status <> 'queued' AND m.sales_file_id IS NULL AND NOT EXISTS (SELECT 1 FROM mail_file f WHERE f.tenant_id = m.tenant_id AND f.mail_id = m.id)
     AND NOT EXISTS (SELECT 1 FROM supply_mail f WHERE f.tenant_id = m.tenant_id AND f.mail_id = m.id)
     AND NOT EXISTS (SELECT 1 FROM service_report_mail f WHERE f.tenant_id = m.tenant_id AND f.mail_id = m.id)
     AND NOT EXISTS (SELECT 1 FROM time_sheet f WHERE f.tenant_id = m.tenant_id AND f.mail_id = m.id)
     AND NOT doc_on_hold(m.tenant_id, NULL, m.partner_id, NULL)
  UNION ALL
  -- Unentschiedene Eingänge bleiben; übernommene erst, wenn das Ticket ebenso lange abgeschlossen ist (sie bestimmen die Empfänger von Antworten)
  SELECT i.id, i.created_at FROM mail_inbound i LEFT JOIN task t ON t.tenant_id = i.tenant_id AND t.id = i.task_id
   WHERE p_area = 'mail_inbound' AND i.tenant_id = current_tenant() AND current_partner() IS NULL AND i.created_at < p_before
     AND (i.status IN ('ignored', 'discarded') OR (i.status = 'accepted' AND (t.id IS NULL OR (t.status IN ('closed', 'rejected', 'cancelled') AND t.updated_at < p_before))))
     AND NOT doc_on_hold(i.tenant_id, NULL, i.partner_id, NULL)
  UNION ALL
  SELECT n.id, n.created_at FROM notification n
   WHERE p_area = 'notification' AND n.tenant_id = current_tenant() AND current_partner() IS NULL AND n.created_at < p_before
  UNION ALL
  SELECT j.id, j.finished_at FROM job j
   WHERE p_area = 'job' AND j.tenant_id = current_tenant() AND current_partner() IS NULL AND j.status IN ('done', 'discarded') AND j.finished_at < p_before
  UNION ALL
  -- Anrufe zu laufenden Tickets und offene Rückrufe bleiben
  SELECT s.id, s.created_at FROM service_call s LEFT JOIN task t ON t.tenant_id = s.tenant_id AND t.id = s.task_id
   WHERE p_area = 'service_call' AND s.tenant_id = current_tenant() AND current_partner() IS NULL AND s.created_at < p_before
     AND (t.id IS NULL OR t.status IN ('closed', 'rejected', 'cancelled')) AND NOT doc_on_hold(s.tenant_id, NULL, s.partner_id, NULL)
  UNION ALL
  SELECT f.id, f.closed_at FROM follow_up f
   WHERE p_area = 'service_call' AND f.tenant_id = current_tenant() AND current_partner() IS NULL AND f.closed_at < p_before AND NOT doc_on_hold(f.tenant_id, NULL, f.partner_id, NULL)
$$;
