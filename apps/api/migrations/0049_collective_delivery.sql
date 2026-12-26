-- Sammellieferung: Eine Lieferung darf Positionen mehrerer Aufträge desselben Kunden enthalten.
-- Welche Aufträge das sind, steht an den Positionen. delivery.sales_document_id bleibt der Auftrag, aus dem die Lieferung entstand.

-- Aufträge einer Lieferung in der Reihenfolge ihrer ersten Position
CREATE VIEW delivery_order WITH (security_invoker = true) AS
  SELECT i.tenant_id, i.partner_id, i.delivery_id, o.id AS sales_document_id, o.number, o.customer_reference, min(i.position) AS position
  FROM delivery_item i JOIN sales_item s ON s.tenant_id = i.tenant_id AND s.partner_id = i.partner_id AND s.id = i.sales_item_id
    JOIN sales_document o ON o.tenant_id = s.tenant_id AND o.partner_id = s.partner_id AND o.id = s.document_id
  GROUP BY i.tenant_id, i.partner_id, i.delivery_id, o.id;
GRANT SELECT ON delivery_order TO nexora_app;

CREATE OR REPLACE VIEW delivery_list WITH (security_invoker = true) AS
  SELECT d.id, d.tenant_id, d.number, d.kind, d.status, d.partner_id, b.name AS partner_name, d.sales_document_id,
         coalesce((SELECT string_agg(o.number, ', ' ORDER BY o.position) FROM delivery_order o WHERE o.tenant_id = d.tenant_id AND o.partner_id = d.partner_id AND o.delivery_id = d.id), s.number) AS order_number, d.shipping, d.carrier, d.tracking_number, d.delivered_on, d.created_at,
         d.created_by_name, h.id IS NOT NULL AS handed_over, (SELECT count(*)::int FROM delivery_item i WHERE i.tenant_id = d.tenant_id AND i.partner_id = d.partner_id AND i.delivery_id = d.id) AS items,
         d.planned_on, d.split_from_id, d.status IN ('draft', 'picked') AND d.planned_on < (now() AT TIME ZONE 'Europe/Berlin')::date AS overdue
  FROM delivery d JOIN business_partner b ON b.id = d.partner_id LEFT JOIN sales_document s ON s.id = d.sales_document_id LEFT JOIN delivery_handover h ON h.tenant_id = d.tenant_id AND h.delivery_id = d.id;

-- open_deliveries: Lieferungen in Arbeit, auch wenn sie aus einem anderen Auftrag entstanden
CREATE OR REPLACE VIEW fulfilment_list WITH (security_invoker = true) AS
  SELECT d.id, d.tenant_id, d.number, d.title, d.partner_id, b.name AS partner_name, d.status, d.document_date, d.delivery_date,
         count(*)::int AS items, count(*) FILTER (WHERE s.open > 0)::int AS open_items, bool_and(s.open <= s.reserved) AND bool_or(s.open > 0) AS ready,
         bool_or(s.open > s.reserved + s.on_order + s.requested) AS uncovered, floor(100 * sum(s.ordered - s.open) / sum(s.ordered))::int AS delivered_percent,
         bool_or(s.open > 0) AND sum(s.delivered - s.returned) > 0 AS partial, coalesce(bool_or(r.complete_only), false) AS complete_only,
         (SELECT count(DISTINCT l.id)::int FROM sales_item p JOIN delivery_item i ON i.tenant_id = p.tenant_id AND i.partner_id = p.partner_id AND i.sales_item_id = p.id JOIN delivery l ON l.id = i.delivery_id AND l.status IN ('draft', 'picked')
          WHERE p.tenant_id = d.tenant_id AND p.partner_id = d.partner_id AND p.document_id = d.id) AS open_deliveries
  FROM sales_document d JOIN business_partner b ON b.id = d.partner_id JOIN sales_item_supply s ON s.tenant_id = d.tenant_id AND s.partner_id = d.partner_id AND s.document_id = d.id
  LEFT JOIN delivery_rule r ON r.tenant_id = d.tenant_id AND r.partner_id = d.partner_id AND r.sales_document_id = d.id
  WHERE d.kind = 'order' GROUP BY d.id, b.name;

-- Projektkosten und Dokumentbezug folgen der Position statt dem führenden Auftrag. Die übrigen Zweige der beiden Ansichten bleiben unverändert.
DO $$
DECLARE
  x record; body text;
BEGIN
  FOR x IN SELECT * FROM (VALUES
    ('ctl_fact', 'j.source_document_id = h.sales_document_id',
     'j.source_document_id = (SELECT p.document_id FROM delivery_item i JOIN sales_item p ON p.tenant_id = i.tenant_id AND p.partner_id = i.partner_id AND p.id = i.sales_item_id WHERE i.tenant_id = m.tenant_id AND i.id = m.document_item_id)'),
    ('doc_file', 'ARRAY[l.id, l.sales_document_id]',
     'ARRAY[l.id] || ARRAY(SELECT o.sales_document_id FROM delivery_order o WHERE o.tenant_id = l.tenant_id AND o.partner_id = l.partner_id AND o.delivery_id = l.id)')
  ) AS v (name, before, after) LOOP
    body := rtrim(trim(pg_get_viewdef(x.name::regclass)), ';');
    IF (length(body) - length(replace(body, x.before, ''))) <> length(x.before) THEN RAISE EXCEPTION 'view % has changed', x.name; END IF;
    EXECUTE format('CREATE OR REPLACE VIEW %I WITH (security_invoker = true) AS %s', x.name, replace(body, x.before, x.after));
  END LOOP;
END $$;
