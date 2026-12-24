-- Verbindet Vertrieb und Lager: Gelieferte Mengen am Kundenauftrag kommen aus gebuchten Lieferungen.
-- Eine Rücknahme mit Ersatzlieferung öffnet die Menge wieder; eine Rücknahme ohne Ersatz lässt sie erfüllt.
CREATE OR REPLACE VIEW sales_item_progress WITH (security_invoker = true) AS
  SELECT i.id, i.tenant_id, i.document_id,
    (SELECT coalesce(sum(f.quantity), 0) FROM document_flow f JOIN sales_document d ON d.id = f.to_id AND d.tenant_id = f.tenant_id
      WHERE f.tenant_id = i.tenant_id AND f.from_type = 'quote' AND f.from_id = i.document_id AND f.from_item_id = i.id AND f.to_type = 'order' AND d.status <> 'cancelled') AS ordered,
    (SELECT coalesce(sum(f.quantity), 0) FROM document_flow f JOIN service_order s ON s.id = f.to_id AND s.tenant_id = f.tenant_id
      WHERE f.tenant_id = i.tenant_id AND f.from_type = 'order' AND f.from_id = i.document_id AND f.from_item_id = i.id AND f.to_type = 'service_order' AND s.status <> 'cancelled') AS scheduled,
    (SELECT coalesce(sum(CASE WHEN l.kind = 'delivery' THEN x.quantity WHEN l.replacement THEN -x.quantity ELSE 0 END), 0) FROM delivery_item x JOIN delivery l ON l.id = x.delivery_id AND l.tenant_id = x.tenant_id
      WHERE x.tenant_id = i.tenant_id AND x.partner_id = i.partner_id AND x.sales_item_id = i.id AND l.status = 'posted') AS delivered,
    coalesce(t.quantity, 0) AS billed_quantity, coalesce(t.percent, 0) AS billed_percent, coalesce(t.amount, 0) AS billed_amount
  FROM sales_item i LEFT JOIN LATERAL (
    SELECT sum(x.quantity) AS quantity, sum(x.percent) AS percent, sum(x.net_amount) AS amount FROM sales_transfer x
    WHERE x.tenant_id = i.tenant_id AND x.partner_id = i.partner_id AND x.document_id = i.document_id AND x.item_id = i.id AND x.withdrawn_at IS NULL) t ON true;
