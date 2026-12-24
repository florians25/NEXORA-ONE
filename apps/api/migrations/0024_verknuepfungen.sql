-- Verknüpfungen zwischen Modulen: Eingangsrechnung und Kostenaufteilung, Reparatur als Dokumentobjekt, Projekt als Datensatzart für Abläufe und eigene Felder

-- ── Controlling: Eingangsrechnungen genau einmal ──
-- Gegenüber 0021 geändert: Von einer teilweise aufgeteilten Position zählt der Rest weiter, und Lagerware zählt auch dann nicht über die Rechnung, wenn sie aufgeteilt wurde.
CREATE OR REPLACE VIEW ctl_fact WITH (security_invoker = true) AS
SELECT x.tenant_id, CASE WHEN x.kind = 'deduction' OR coalesce(io.kind, i.kind) = 'advance' THEN 'advance' ELSE 'revenue' END AS measure,
  'invoice' AS doc_type, i.id AS doc_id, x.id AS line_id, x.name AS label, i.invoice_date AS day,
  coalesce(x.service_from, i.service_from, i.invoice_date) AS service_from, coalesce(x.service_to, i.service_to, x.service_from, i.service_from, i.invoice_date) AS service_to,
  (x.net_amount - coalesce(d.discount, 0))::numeric(14,2) AS amount, 0 AS minutes, i.partner_id, g.contract_id, j.id AS project_id, NULL::uuid AS user_id,
  coalesce(x.cost_center_id, co.cost_center_id, g.cost_center_id, j.cost_center_id) AS cost_center_id, coalesce(x.product_id, co.product_id) AS product_id, '' AS issue
FROM invoice i JOIN invoice_item x ON x.tenant_id = i.tenant_id AND x.invoice_id = i.id
  LEFT JOIN invoice io ON io.tenant_id = i.tenant_id AND io.id = i.corrects_id
  LEFT JOIN invoice_item co ON co.tenant_id = x.tenant_id AND co.id = x.corrects_item_id
  LEFT JOIN ctl_invoice_discount d ON d.tenant_id = x.tenant_id AND d.item_id = x.id
  LEFT JOIN ctl_billable_target g ON g.tenant_id = x.tenant_id AND g.billable_id = coalesce(x.billable_item_id, co.billable_item_id)
  LEFT JOIN project j ON j.tenant_id = i.tenant_id AND j.id = g.project_id
WHERE i.status = 'issued'
UNION ALL
-- Material aus dem Lager: Ausgabe abzüglich Rückgabe zum Einstandswert
SELECT m.tenant_id, CASE WHEN m.partner_id IS NULL THEN 'overhead' ELSE 'material' END, m.document_type, m.document_id, m.id, a.name, (m.created_at AT TIME ZONE 'Europe/Berlin')::date, (m.created_at AT TIME ZONE 'Europe/Berlin')::date, (m.created_at AT TIME ZONE 'Europe/Berlin')::date,
  coalesce(m.unit_cost * (m.quantity - coalesce(b.quantity, 0)), 0)::numeric(14,2), 0, m.partner_id, NULL, p.project_id, NULL, coalesce(m.cost_center_id, j.cost_center_id), m.product_id, CASE WHEN m.unit_cost IS NULL THEN 'uncosted' ELSE '' END
FROM stock_movement m JOIN product a ON a.tenant_id = m.tenant_id AND a.id = m.product_id
  LEFT JOIN (SELECT tenant_id, origin_id, sum(quantity) AS quantity FROM stock_movement WHERE kind = 'issue_return' GROUP BY 1, 2) b ON b.tenant_id = m.tenant_id AND b.origin_id = m.id
  LEFT JOIN (SELECT tenant_id, reverses_id FROM stock_movement WHERE reverses_id IS NOT NULL) v ON v.tenant_id = m.tenant_id AND v.reverses_id = m.id
  LEFT JOIN ctl_order_project p ON m.document_type = 'service_order' AND p.tenant_id = m.tenant_id AND p.order_id = m.document_id
  LEFT JOIN project j ON j.tenant_id = m.tenant_id AND j.id = p.project_id
WHERE m.kind IN ('issue_service', 'issue_warranty', 'issue_consumable') AND m.quantity > coalesce(b.quantity, 0) AND v.reverses_id IS NULL
UNION ALL
-- Lieferungen und Kundenrückgaben
SELECT m.tenant_id, 'material', 'delivery', h.id, m.id, a.name, (m.created_at AT TIME ZONE 'Europe/Berlin')::date, (m.created_at AT TIME ZONE 'Europe/Berlin')::date, (m.created_at AT TIME ZONE 'Europe/Berlin')::date,
  coalesce(CASE WHEN m.kind = 'delivery_return' THEN -1 ELSE 1 END * m.unit_cost * m.quantity, 0)::numeric(14,2), 0, h.partner_id, NULL, j.id, NULL, coalesce(m.cost_center_id, j.cost_center_id), m.product_id, CASE WHEN m.unit_cost IS NULL THEN 'uncosted' ELSE '' END
FROM stock_movement m JOIN delivery h ON h.tenant_id = m.tenant_id AND h.id = m.document_id JOIN product a ON a.tenant_id = m.tenant_id AND a.id = m.product_id
  LEFT JOIN (SELECT tenant_id, reverses_id FROM stock_movement WHERE reverses_id IS NOT NULL) v ON v.tenant_id = m.tenant_id AND v.reverses_id = m.id
  LEFT JOIN project j ON j.tenant_id = h.tenant_id AND j.source_document_id = h.sales_document_id
WHERE m.document_type = 'delivery' AND m.kind IN ('delivery', 'delivery_return') AND v.reverses_id IS NULL
UNION ALL
-- Kosten an Auftragspositionen
SELECT x.tenant_id, CASE WHEN x.kind = 'material' THEN 'material' ELSE 'external' END, 'service_order', x.order_id, x.id, x.description, x.incurred_on, x.incurred_on, x.incurred_on, x.cost::numeric(14,2), 0, x.partner_id, s.contract_id, p.project_id, NULL, j.cost_center_id, NULL, ''
FROM service_order_position x
  LEFT JOIN service_settlement s ON s.tenant_id = x.tenant_id AND s.source_type = 'service_order_position' AND s.source_id = x.id AND s.status = 'active'
  LEFT JOIN ctl_order_project p ON p.tenant_id = x.tenant_id AND p.order_id = x.order_id LEFT JOIN project j ON j.tenant_id = x.tenant_id AND j.id = p.project_id
WHERE x.cost IS NOT NULL
UNION ALL
-- Von Hand erfasste Projektkosten
SELECT x.tenant_id, x.kind, 'project', x.project_id, x.id, x.name, x.day, x.day, x.day, x.amount, 0, j.partner_id, NULL, x.project_id, NULL, j.cost_center_id, NULL, ''
FROM project_cost x JOIN project j ON j.tenant_id = x.tenant_id AND j.id = x.project_id
UNION ALL
-- Eingangsrechnungen, soweit freigegeben aufgeteilt
SELECT l.tenant_id, CASE WHEN coalesce(l.partner_id, l.contract_id, l.order_id, l.project_id) IS NULL THEN 'overhead' WHEN i.category = 'goods' THEN 'material' ELSE 'external' END, 'supplier_invoice', h.id, l.id, i.name, h.invoice_date, l.service_from, l.service_to,
  l.amount, 0, coalesce(l.partner_id, k.partner_id, o.partner_id, j.partner_id), l.contract_id, coalesce(l.project_id, p.project_id), NULL, coalesce(l.cost_center_id, i.cost_center_id, j.cost_center_id), i.product_id, ''
FROM cost_allocation_line l JOIN cost_allocation a ON a.tenant_id = l.tenant_id AND a.id = l.allocation_id AND a.status = 'approved'
  JOIN supplier_invoice_item i ON i.tenant_id = a.tenant_id AND i.id = a.invoice_item_id JOIN supplier_invoice h ON h.tenant_id = i.tenant_id AND h.id = i.invoice_id
  LEFT JOIN product g ON g.tenant_id = i.tenant_id AND g.id = i.product_id
  LEFT JOIN contract k ON k.tenant_id = l.tenant_id AND k.id = l.contract_id LEFT JOIN service_order o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
  LEFT JOIN ctl_order_project p ON p.tenant_id = l.tenant_id AND p.order_id = l.order_id LEFT JOIN project j ON j.tenant_id = l.tenant_id AND j.id = coalesce(l.project_id, p.project_id)
WHERE NOT (i.category = 'goods' AND coalesce(g.stocked, false))
UNION ALL
-- Nicht oder nur teilweise aufgeteilte Eingangsrechnungen: gezählt wird der Rest; Lagerware wird erst mit der Ausgabe zu Kosten
SELECT i.tenant_id, CASE WHEN s.partner_id IS NULL THEN 'overhead' WHEN i.category = 'goods' THEN 'material' ELSE 'external' END, 'supplier_invoice', h.id, i.id, i.name, h.invoice_date,
  coalesce(i.service_from, h.service_from, h.invoice_date), coalesce(i.service_to, h.service_to, i.service_from, h.service_from, h.invoice_date),
  (supplier_item_cost(h.kind, i.net_amount) - coalesce(z.amount, 0))::numeric(14,2), 0, s.partner_id, NULL, j.id, NULL, coalesce(i.cost_center_id, q.cost_center_id, j.cost_center_id), i.product_id, ''
FROM supplier_invoice_item i JOIN supplier_invoice h ON h.tenant_id = i.tenant_id AND h.id = i.invoice_id AND h.status = 'approved'
  LEFT JOIN product a ON a.tenant_id = i.tenant_id AND a.id = i.product_id
  LEFT JOIN purchase_order_item q ON q.tenant_id = i.tenant_id AND q.id = i.order_item_id LEFT JOIN sales_item s ON s.tenant_id = q.tenant_id AND s.id = q.sales_item_id
  LEFT JOIN project j ON j.tenant_id = s.tenant_id AND j.source_document_id = s.document_id
  LEFT JOIN (SELECT c.tenant_id, c.invoice_item_id, sum(l.amount) AS amount FROM cost_allocation c JOIN cost_allocation_line l ON l.tenant_id = c.tenant_id AND l.allocation_id = c.id WHERE c.status = 'approved' GROUP BY 1, 2) z
    ON z.tenant_id = i.tenant_id AND z.invoice_item_id = i.id
WHERE NOT (i.category = 'goods' AND coalesce(a.stocked, false)) AND (z.amount IS NULL OR supplier_item_cost(h.kind, i.net_amount) <> z.amount)
UNION ALL
-- Eigene Zeit zum internen Satz des Tages, je Buchung gerundet
SELECT e.tenant_id, CASE WHEN e.partner_id IS NULL AND e.project_id IS NULL THEN 'labour_internal' ELSE 'labour' END,
  CASE WHEN e.order_id IS NOT NULL THEN 'service_order' WHEN e.task_id IS NOT NULL THEN 'ticket' WHEN e.project_id IS NOT NULL THEN 'project' ELSE 'time' END, coalesce(e.order_id, e.task_id, e.project_id), e.id, e.description, e.day, e.day, e.day,
  coalesce(round((e.work_seconds + e.travel_seconds) * r.rate / 3600, 2), 0)::numeric(14,2), round((e.work_seconds + e.travel_seconds) / 60.0)::int, e.partner_id, s.contract_id, coalesce(e.project_id, p.project_id, t.project_id), e.user_id,
  coalesce(e.cost_center_id, j.cost_center_id), NULL, CASE WHEN r.rate IS NULL AND e.work_seconds + e.travel_seconds > 0 THEN 'unrated' ELSE '' END
FROM time_entry e
  LEFT JOIN internal_rate_span r ON r.tenant_id = e.tenant_id AND r.user_id = e.user_id AND e.day >= r.valid_from AND (r.valid_to IS NULL OR e.day < r.valid_to)
  LEFT JOIN service_settlement s ON s.tenant_id = e.tenant_id AND s.source_type = 'time_entry' AND s.source_id = e.id AND s.status = 'active'
  LEFT JOIN ctl_order_project p ON p.tenant_id = e.tenant_id AND p.order_id = e.order_id LEFT JOIN project_link t ON t.tenant_id = e.tenant_id AND t.task_id = e.task_id
  LEFT JOIN project j ON j.tenant_id = e.tenant_id AND j.id = coalesce(e.project_id, p.project_id, t.project_id)
WHERE e.status <> 'rejected';

-- ── Dokumente: Reparatur als Vorgang ──
ALTER TABLE doc_link DROP CONSTRAINT doc_link_object_type_check, ADD CONSTRAINT doc_link_object_type_check CHECK (object_type IN ('asset', 'contract', 'service_order', 'sales_document', 'ticket', 'invoice', 'project', 'repair'));
CREATE OR REPLACE FUNCTION doc_object_table(p_type text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_type WHEN 'asset' THEN 'configuration_item' WHEN 'contract' THEN 'contract' WHEN 'service_order' THEN 'service_order' WHEN 'sales_document' THEN 'sales_document'
    WHEN 'ticket' THEN 'task' WHEN 'invoice' THEN 'invoice' WHEN 'project' THEN 'project' WHEN 'repair' THEN 'repair_order' END $$;

-- ── Projekte in Abläufen und eigenen Feldern; Vorlagen nehmen nicht teil ──
CREATE OR REPLACE FUNCTION wf_record(p_object text, p_id uuid) RETURNS TABLE (number text, title text, partner_id uuid, creator uuid, status text, amount numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.number, t.title, t.partner_id, t.created_by, t.status, NULL::numeric FROM task t WHERE p_object = 'ticket' AND t.id = p_id AND t.tenant_id = current_tenant()
  UNION ALL SELECT o.number, o.title, o.partner_id, NULL, o.status, NULL FROM service_order o WHERE p_object = 'order' AND o.id = p_id AND o.tenant_id = current_tenant()
  UNION ALL SELECT k.number, k.title, k.partner_id, NULL, k.status, k.monthly_value FROM contract k WHERE p_object = 'contract' AND k.id = p_id AND k.tenant_id = current_tenant()
  UNION ALL SELECT d.number, d.title, d.partner_id, d.owner_id, d.status, d.net_total FROM sales_document d WHERE p_object = 'quote' AND d.kind = 'quote' AND d.id = p_id AND d.tenant_id = current_tenant()
  UNION ALL SELECT o.number, b.name, o.supplier_id, o.created_by, o.status, o.net_total FROM purchase_order o JOIN business_partner b ON b.id = o.supplier_id AND b.tenant_id = o.tenant_id WHERE p_object = 'purchase_order' AND o.id = p_id AND o.tenant_id = current_tenant()
  UNION ALL SELECT v.number, b.name, v.supplier_id, v.created_by, v.status, v.net_total FROM supplier_invoice v JOIN business_partner b ON b.id = v.supplier_id AND b.tenant_id = v.tenant_id WHERE p_object = 'supplier_invoice' AND v.id = p_id AND v.tenant_id = current_tenant()
  UNION ALL SELECT a.number, a.name, a.partner_id, NULL, a.status, NULL FROM configuration_item a WHERE p_object = 'asset' AND a.id = p_id AND a.tenant_id = current_tenant()
  UNION ALL SELECT b.number, b.name, b.id, NULL, b.status, NULL FROM business_partner b WHERE p_object = 'partner' AND b.id = p_id AND b.tenant_id = current_tenant()
  UNION ALL SELECT p.number, p.name, NULL, NULL, CASE WHEN p.active THEN 'active' ELSE 'archived' END, NULL FROM product p WHERE p_object = 'item' AND p.id = p_id AND p.tenant_id = current_tenant()
  UNION ALL SELECT j.number, j.title, j.partner_id, NULL, j.status, NULL FROM project j WHERE p_object = 'project' AND NOT j.template AND j.id = p_id AND j.tenant_id = current_tenant()
$$;
ALTER TABLE custom_field DROP CONSTRAINT custom_field_object_check, ADD CONSTRAINT custom_field_object_check CHECK (object IN ('ticket', 'partner', 'asset', 'order', 'item', 'contract', 'project'));
-- Projekte zeigt das Portal nur über eigene Endpunkte ohne eigene Felder; eine Freigabe für Kunden bliebe wirkungslos
ALTER TABLE custom_field ADD CONSTRAINT custom_field_project_internal CHECK (NOT (object = 'project' AND customer_visible));
CREATE TRIGGER project_workflow_created AFTER INSERT ON project FOR EACH ROW WHEN (NOT NEW.template) EXECUTE FUNCTION emit_workflow_event('project.created');
CREATE TRIGGER project_workflow_status AFTER UPDATE OF status ON project FOR EACH ROW WHEN (NOT NEW.template AND NEW.status <> OLD.status) EXECUTE FUNCTION emit_workflow_event('project.status');
