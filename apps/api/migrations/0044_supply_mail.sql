-- Bestellungen und Lieferantenanfragen per E-Mail: jede Nachricht bleibt mit Beleg und versendetem PDF verknüpft.
-- Herstellerteilenummer an der Position: gilt auch ohne Artikelstamm und bleibt am Beleg stehen, wenn sich der Artikel ändert
ALTER TABLE purchase_order_item ADD COLUMN manufacturer_number text NOT NULL DEFAULT '' CHECK (length(manufacturer_number) <= 100);
ALTER TABLE supplier_inquiry_item ADD COLUMN manufacturer_number text NOT NULL DEFAULT '' CHECK (length(manufacturer_number) <= 100);

ALTER TABLE supply_pdf ADD UNIQUE (tenant_id, id);

CREATE TABLE supply_mail (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  mail_id uuid NOT NULL,
  -- genau die Fassung, die versendet wurde
  pdf_id uuid NOT NULL,
  supplier_id uuid NOT NULL,
  order_id uuid,
  invitation_id uuid,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, mail_id),
  CHECK (num_nonnulls(order_id, invitation_id) = 1),
  FOREIGN KEY (tenant_id, mail_id) REFERENCES mail_outbound (tenant_id, id),
  FOREIGN KEY (tenant_id, pdf_id) REFERENCES supply_pdf (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES purchase_order (tenant_id, id),
  FOREIGN KEY (tenant_id, invitation_id) REFERENCES supplier_inquiry_supplier (tenant_id, id)
);
CREATE INDEX supply_mail_order_idx ON supply_mail (tenant_id, order_id, created_at DESC);
CREATE INDEX supply_mail_invitation_idx ON supply_mail (tenant_id, invitation_id, created_at DESC);
CREATE INDEX supply_mail_supplier_idx ON supply_mail (tenant_id, supplier_id, created_at DESC);
CREATE INDEX supply_mail_pdf_idx ON supply_mail (tenant_id, pdf_id);

CREATE TRIGGER supply_mail_immutable BEFORE UPDATE OR DELETE ON supply_mail FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER supply_mail_no_truncate BEFORE TRUNCATE ON supply_mail FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
CREATE TRIGGER supply_mail_stamp BEFORE INSERT ON supply_mail FOR EACH ROW EXECUTE FUNCTION stamp_creator();
CREATE TRIGGER supply_mail_audit AFTER INSERT ON supply_mail FOR EACH ROW EXECUTE FUNCTION audit_row();
ALTER TABLE supply_mail ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_all ON supply_mail USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT ON supply_mail TO nexora_app;

-- Versandnachweise von Bestellungen und Anfragen unterliegen nicht der Löschfrist des Postausgangs
CREATE OR REPLACE FUNCTION retention_due(p_area text, p_before timestamptz) RETURNS TABLE (id uuid, created_at timestamptz) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  -- E-Mails mit Belegen, wartende und durch Löschsperren geschützte bleiben
  SELECT m.id, m.created_at FROM mail_outbound m
   WHERE p_area = 'mail_outbound' AND m.tenant_id = current_tenant() AND current_partner() IS NULL AND m.created_at < p_before
     AND m.status <> 'queued' AND m.sales_file_id IS NULL AND NOT EXISTS (SELECT 1 FROM mail_file f WHERE f.tenant_id = m.tenant_id AND f.mail_id = m.id)
     AND NOT EXISTS (SELECT 1 FROM supply_mail f WHERE f.tenant_id = m.tenant_id AND f.mail_id = m.id)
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
