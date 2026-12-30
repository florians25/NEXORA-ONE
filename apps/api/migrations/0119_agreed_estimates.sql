-- Angenommene Kostenvoranschläge werden weitergeführt und wie vereinbart abgerechnet.
-- agreed: Leistungen wie angenommen, gebuchte Zeit zählt nur dagegen; agreed_plus: Zeit über dem Voranschlag kommt hinzu; effort: nach gebuchter Zeit
ALTER TABLE repair_settings ADD COLUMN estimate_billing text NOT NULL DEFAULT 'agreed' CHECK (estimate_billing IN ('agreed', 'agreed_plus', 'effort'));
-- leer: Voreinstellung der Werkstatt
ALTER TABLE repair_order ADD COLUMN estimate_billing text CHECK (estimate_billing IN ('agreed', 'agreed_plus', 'effort'));
-- Laufende Reparaturen mit angenommenem Voranschlag behalten ihre bisherige Abrechnung nach Aufwand
UPDATE repair_order o SET estimate_billing = 'effort' WHERE o.status NOT IN ('closed', 'cancelled') AND EXISTS (SELECT 1 FROM repair_estimate e WHERE e.order_id = o.id AND e.status = 'accepted');

-- Kundenauftrag aus einem angenommenen Kostenvoranschlag: Serviceaufträge daraus rechnen die vereinbarten Leistungen ab, nicht zusätzlich die Zeit. Bestehende Aufträge bleiben unverändert
ALTER TABLE sales_document ADD COLUMN agreed boolean NOT NULL DEFAULT false CHECK (NOT agreed OR kind = 'order');

-- Auch solche Kundenaufträge werden von selbst zum Rechnungsentwurf, sobald alles geliefert und geleistet ist
CREATE OR REPLACE FUNCTION schedule_time_billing_jobs() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO job (tenant_id, kind, key, ref_id, max_attempts)
    SELECT e.tenant_id, 'time.release', 'time.release:' || e.id || ':' || e.version, e.id, 5
    FROM time_entry e JOIN time_settings s ON s.tenant_id = e.tenant_id
    WHERE s.auto_release AND e.status = 'recorded' AND e.decided_at IS NULL AND e.created_at >= s.auto_since AND e.updated_at <= now() - make_interval(mins => s.auto_release_minutes)
      AND NOT EXISTS (SELECT 1 FROM time_segment_valid g WHERE g.entry_id = e.id AND g.ended_at - g.started_at > make_interval(mins => s.forgotten_after_minutes))
  ON CONFLICT (tenant_id, key) DO NOTHING;
  INSERT INTO job (tenant_id, kind, key, ref_id, payload, max_attempts)
    SELECT b.tenant_id, 'billing.draft', 'billing.draft:' || b.reference_id || ':' || md5(string_agg(b.id::text, ',' ORDER BY b.id)), b.reference_id, jsonb_build_object('type', b.reference_type), 5
    FROM billable_item b JOIN time_settings s ON s.tenant_id = b.tenant_id
    WHERE s.auto_draft AND b.reference_type IN ('ticket', 'service_order', 'repair', 'order') AND b.status IN ('open', 'blocked')
      AND (b.reference_type <> 'ticket' OR EXISTS (SELECT 1 FROM task t WHERE t.id = b.reference_id AND t.status IN ('resolved', 'closed')))
      AND (b.reference_type <> 'service_order' OR EXISTS (SELECT 1 FROM service_order o WHERE o.id = b.reference_id AND o.status IN ('completed', 'closed')))
      AND (b.reference_type <> 'repair' OR EXISTS (SELECT 1 FROM repair_order r WHERE r.id = b.reference_id AND r.status IN ('handed_over', 'closed')))
      AND (b.reference_type <> 'order' OR EXISTS (SELECT 1 FROM sales_document d WHERE d.id = b.reference_id AND d.agreed AND d.status <> 'cancelled') AND NOT EXISTS (
        SELECT 1 FROM sales_item i JOIN sales_item_progress x ON x.id = i.id LEFT JOIN product p ON p.id = i.product_id
        WHERE i.document_id = b.reference_id AND i.kind = 'item' AND (NOT i.optional OR i.selected) AND i.quantity > 0
          AND CASE WHEN coalesce(p.stocked, false) THEN x.delivered < i.quantity ELSE x.billed_quantity < i.quantity AND x.billed_percent < 100 END))
      AND NOT EXISTS (SELECT 1 FROM time_entry e WHERE e.tenant_id = b.tenant_id AND e.status IN ('running', 'paused', 'recorded') AND b.reference_id IN (e.order_id, e.task_id))
    GROUP BY b.tenant_id, b.partner_id, b.reference_type, b.reference_id, s.auto_since HAVING min(b.created_at) >= s.auto_since AND bool_and(b.status = 'open') AND sum(b.net_amount) > 0
  ON CONFLICT (tenant_id, key) DO NOTHING;
$$;
