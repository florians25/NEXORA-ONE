-- Außendienst: wiederkehrende Aufträge jeder Art, Fotos im Leistungsnachweis, Nachweis per E-Mail, Kalender-Abo.

-- ── Wiederkehrende Aufträge: der Plan nennt die Art des Auftrags ──
ALTER TABLE maintenance_plan ADD COLUMN order_type text NOT NULL DEFAULT 'maintenance' CHECK (order_type IN ('remote', 'onsite', 'installation', 'maintenance', 'project'));

-- Ein Protokoll gibt es nur zur Wartung; die Liste nennt deshalb die Art
CREATE OR REPLACE VIEW maintenance_list WITH (security_invoker = true) AS
  SELECT o.id, o.tenant_id, o.version, o.number, o.plan_id, o.partner_id, b.name AS partner_name, o.title, o.status, o.priority, o.plan_day, o.due_on, p.ci_id, i.name AS ci_name, p.escalation_days,
         o.status NOT IN ('completed', 'closed', 'cancelled') AND coalesce(o.due_on < (now() AT TIME ZONE 'Europe/Berlin')::date, false) AS overdue,
         EXISTS (SELECT 1 FROM maintenance_protocol m WHERE m.service_order_id = o.id) AS has_protocol, EXISTS (SELECT 1 FROM maintenance_event e WHERE e.service_order_id = o.id AND e.kind = 'escalated') AS escalated, o.type
  FROM service_order o JOIN maintenance_plan p ON p.id = o.plan_id JOIN business_partner b ON b.id = o.partner_id LEFT JOIN configuration_item i ON i.id = p.ci_id;

-- ── Fotos: Nur was als Vorher oder Nachher gekennzeichnet ist, steht im Nachweis. Die Datei selbst bleibt ein Dokument. ──
CREATE TABLE service_order_photo (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  order_id uuid NOT NULL,
  document_id uuid NOT NULL,
  phase text CHECK (phase IN ('before', 'after')),
  caption text NOT NULL DEFAULT '' CHECK (length(caption) <= 200),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, order_id, document_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES service_order (tenant_id, id),
  -- Löscht ein freigegebener Löschlauf das Dokument, entfällt auch die Kennzeichnung
  FOREIGN KEY (tenant_id, document_id) REFERENCES doc_record (tenant_id, id) ON DELETE CASCADE
);
CREATE INDEX service_order_photo_document_idx ON service_order_photo (tenant_id, document_id);

-- ── Versandnachweis des Leistungsnachweises ──
ALTER TABLE service_report ADD UNIQUE (tenant_id, id);
CREATE TABLE service_report_mail (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  mail_id uuid NOT NULL,
  -- genau die Fassung, die versendet wurde
  report_id uuid NOT NULL,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, mail_id),
  FOREIGN KEY (tenant_id, mail_id) REFERENCES mail_outbound (tenant_id, id),
  FOREIGN KEY (tenant_id, report_id) REFERENCES service_report (tenant_id, id)
);
CREATE INDEX service_report_mail_report_idx ON service_report_mail (tenant_id, report_id, created_at DESC);
CREATE TRIGGER service_report_mail_immutable BEFORE UPDATE OR DELETE ON service_report_mail FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER service_report_mail_no_truncate BEFORE TRUNCATE ON service_report_mail FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
CREATE TRIGGER service_report_mail_stamp BEFORE INSERT ON service_report_mail FOR EACH ROW EXECUTE FUNCTION stamp_creator();

-- ── Kalender-Abo: je Person eine geheime Adresse, gespeichert nur als Prüfsumme ──
CREATE TABLE calendar_feed (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, user_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id) ON DELETE CASCADE
);
-- Person zu einer Adresse; mehr verrät die Funktion nicht
CREATE FUNCTION calendar_feed_owner(p_hash text) RETURNS TABLE (tenant_id uuid, user_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT f.tenant_id, f.user_id FROM calendar_feed f WHERE f.token_hash = p_hash $$;
REVOKE EXECUTE ON FUNCTION calendar_feed_owner(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION calendar_feed_owner(text) TO nexora_app;

-- ── Versionen, Audit, Zeilenrechte ──
CREATE TRIGGER service_order_photo_touch BEFORE UPDATE ON service_order_photo FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER service_order_photo_audit AFTER INSERT OR UPDATE OR DELETE ON service_order_photo FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER service_report_mail_audit AFTER INSERT ON service_report_mail FOR EACH ROW EXECUTE FUNCTION audit_row();
-- Jeder Abruf durch das Kalenderprogramm setzt last_used_at; das gehört nicht ins Protokoll
CREATE TRIGGER calendar_feed_audit AFTER INSERT OR DELETE OR UPDATE OF token_hash ON calendar_feed FOR EACH ROW EXECUTE FUNCTION audit_row('token_hash', 'last_used_at');
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['service_order_photo', 'service_report_mail', 'calendar_feed'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE, DELETE ON service_order_photo, calendar_feed TO nexora_app;
GRANT SELECT, INSERT ON service_report_mail TO nexora_app;

-- Versandnachweise von Leistungsnachweisen unterliegen nicht der Löschfrist des Postausgangs
CREATE OR REPLACE FUNCTION retention_due(p_area text, p_before timestamptz) RETURNS TABLE (id uuid, created_at timestamptz) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  -- E-Mails mit Belegen, wartende und durch Löschsperren geschützte bleiben
  SELECT m.id, m.created_at FROM mail_outbound m
   WHERE p_area = 'mail_outbound' AND m.tenant_id = current_tenant() AND current_partner() IS NULL AND m.created_at < p_before
     AND m.status <> 'queued' AND m.sales_file_id IS NULL AND NOT EXISTS (SELECT 1 FROM mail_file f WHERE f.tenant_id = m.tenant_id AND f.mail_id = m.id)
     AND NOT EXISTS (SELECT 1 FROM supply_mail f WHERE f.tenant_id = m.tenant_id AND f.mail_id = m.id)
     AND NOT EXISTS (SELECT 1 FROM service_report_mail f WHERE f.tenant_id = m.tenant_id AND f.mail_id = m.id)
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
