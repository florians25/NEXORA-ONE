-- Listen in Einkauf und Lager: Inhalt auf einen Blick, Auftragsbestätigung und ob die Lieferung angekündigt, aber noch nichts eingegangen ist
CREATE OR REPLACE VIEW purchase_order_list WITH (security_invoker = true) AS
  SELECT o.id, o.tenant_id, o.number, o.revision, o.supplier_id, b.name AS supplier_name, o.status, o.order_date, o.expected_on, o.confirmed_on, o.announced_on, o.net_total, o.currency,
         o.created_by_name, o.ship_partner_id IS NOT NULL AS direct, o.created_at, o.updated_at,
         x.items, x.open_items, CASE WHEN x.wanted > 0 THEN least(100, floor(100 * x.received / x.wanted))::int ELSE 0 END AS received_percent,
         o.status = 'ordered' AND x.due < (now() AT TIME ZONE 'Europe/Berlin')::date AS overdue,
         coalesce((SELECT string_agg(DISTINCT f.number, ', ' ORDER BY f.number) FROM purchase_item_reference f WHERE f.order_id = o.id), '') AS reference,
         (SELECT count(*)::int FROM supply_reply_open n WHERE n.tenant_id = o.tenant_id AND n.document_id = o.id) AS new_replies,
         o.version, coalesce((SELECT (array_agg(n.name ORDER BY n.position))[1] || CASE WHEN count(*) > 1 THEN ' +' || count(*) - 1 ELSE '' END FROM purchase_order_item n WHERE n.tenant_id = o.tenant_id AND n.order_id = o.id), '') AS content, o.confirmation_number,
         o.status = 'ordered' AND NOT EXISTS (SELECT 1 FROM goods_receipt g WHERE g.tenant_id = o.tenant_id AND g.order_id = o.id)
           AND (o.announced_on IS NOT NULL OR EXISTS (SELECT 1 FROM inbound_delivery d WHERE d.tenant_id = o.tenant_id AND d.order_id = o.id AND d.status = 'announced')) AS announced
  FROM purchase_order o JOIN business_partner b ON b.id = o.supplier_id CROSS JOIN LATERAL (
    SELECT count(*)::int AS items, count(*) FILTER (WHERE g.open > 0)::int AS open_items, coalesce(sum(greatest(i.quantity - i.closed_quantity, 0)), 0) AS wanted,
           coalesce(sum(least(g.received, i.quantity)), 0) AS received, min(coalesce(i.confirmed_on, i.expected_on, o.expected_on)) FILTER (WHERE g.open > 0) AS due
    FROM purchase_order_item i JOIN purchase_order_item_progress g ON g.id = i.id WHERE i.tenant_id = o.tenant_id AND i.order_id = o.id) x;

CREATE OR REPLACE VIEW goods_receipt_list WITH (security_invoker = true) AS
  SELECT r.id, r.tenant_id, r.number, r.kind, r.order_id, o.number AS order_number, o.supplier_id, b.name AS supplier_name, r.supplier_note, r.delivered_on, r.created_by_name, r.created_at,
         EXISTS (SELECT 1 FROM goods_receipt x WHERE x.tenant_id = r.tenant_id AND x.reverses_id = r.id) AS reversed,
         (SELECT count(*)::int FROM goods_receipt_item i WHERE i.tenant_id = r.tenant_id AND i.order_id = r.order_id AND i.receipt_id = r.id) AS items,
         (SELECT count(*)::int FROM goods_receipt_item i WHERE i.tenant_id = r.tenant_id AND i.order_id = r.order_id AND i.receipt_id = r.id AND i.inspection = 'pending') AS pending,
         coalesce((SELECT (array_agg(n.name ORDER BY n.position))[1] || CASE WHEN count(*) > 1 THEN ' +' || count(*) - 1 ELSE '' END FROM goods_receipt_item i JOIN purchase_order_item n ON n.id = i.order_item_id WHERE i.tenant_id = r.tenant_id AND i.order_id = r.order_id AND i.receipt_id = r.id), '') AS content
  FROM goods_receipt r JOIN purchase_order o ON o.id = r.order_id JOIN business_partner b ON b.id = o.supplier_id;

CREATE OR REPLACE VIEW inbound_delivery_list WITH (security_invoker = true) AS
  SELECT d.id, d.tenant_id, d.version, d.number, d.status, d.order_id, o.number AS order_number, o.supplier_id, b.name AS supplier_name, o.ship_partner_id IS NOT NULL AS direct, d.expected_on, d.supplier_note, d.carrier, d.tracking_number, d.packages,
         d.split_from_id, d.receipt_id, r.number AS receipt_number, d.created_by_name, d.created_at, d.status = 'announced' AND d.expected_on < (now() AT TIME ZONE 'Europe/Berlin')::date AS overdue,
         (SELECT count(*)::int FROM inbound_delivery_item i WHERE i.tenant_id = d.tenant_id AND i.order_id = d.order_id AND i.inbound_id = d.id) AS items,
         coalesce((SELECT (array_agg(n.name ORDER BY n.position))[1] || CASE WHEN count(*) > 1 THEN ' +' || count(*) - 1 ELSE '' END FROM inbound_delivery_item i JOIN purchase_order_item n ON n.id = i.order_item_id WHERE i.tenant_id = d.tenant_id AND i.order_id = d.order_id AND i.inbound_id = d.id), '') AS content
  FROM inbound_delivery d JOIN purchase_order o ON o.id = d.order_id JOIN business_partner b ON b.id = o.supplier_id LEFT JOIN goods_receipt r ON r.id = d.receipt_id;

CREATE OR REPLACE VIEW delivery_list WITH (security_invoker = true) AS
  SELECT d.id, d.tenant_id, d.number, d.kind, d.status, d.partner_id, b.name AS partner_name, d.sales_document_id,
         coalesce((SELECT string_agg(o.number, ', ' ORDER BY o.position) FROM delivery_order o WHERE o.tenant_id = d.tenant_id AND o.partner_id = d.partner_id AND o.delivery_id = d.id), s.number) AS order_number, d.shipping, d.carrier, d.tracking_number, d.delivered_on, d.created_at,
         d.created_by_name, h.id IS NOT NULL AS handed_over, (SELECT count(*)::int FROM delivery_item i WHERE i.tenant_id = d.tenant_id AND i.partner_id = d.partner_id AND i.delivery_id = d.id) AS items,
         d.planned_on, d.split_from_id, d.status IN ('draft', 'picked') AND d.planned_on < (now() AT TIME ZONE 'Europe/Berlin')::date AS overdue,
         coalesce((SELECT (array_agg(n.name ORDER BY n.position))[1] || CASE WHEN count(*) > 1 THEN ' +' || count(*) - 1 ELSE '' END FROM delivery_item n WHERE n.tenant_id = d.tenant_id AND n.partner_id = d.partner_id AND n.delivery_id = d.id), '') AS content
  FROM delivery d JOIN business_partner b ON b.id = d.partner_id LEFT JOIN sales_document s ON s.id = d.sales_document_id LEFT JOIN delivery_handover h ON h.tenant_id = d.tenant_id AND h.delivery_id = d.id;
