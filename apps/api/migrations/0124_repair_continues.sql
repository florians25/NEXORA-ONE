-- Reparaturen, die auf Teile warten, gehen von selbst weiter, sobald alles da ist.
-- Der Wareneingang erledigt das sofort. Diese Aufgabe holt nach, was auf anderem Weg ins Lager kam oder vor dem Update gebucht wurde.
CREATE FUNCTION schedule_repair_parts_jobs() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO job (tenant_id, kind, key, ref_id, max_attempts)
    SELECT o.tenant_id, 'repair.parts', 'repair.parts:' || o.id || ':' || o.version, o.id, 5
    FROM repair_order o
    WHERE o.status = 'parts' AND EXISTS (SELECT 1 FROM repair_part x WHERE x.order_id = o.id AND x.quantity > 0) AND (
      -- Es fehlt etwas, das frei im Lager liegt
      EXISTS (SELECT 1 FROM repair_part_state s WHERE s.tenant_id = o.tenant_id AND s.order_id = o.id AND s.quantity > s.issued + s.reserved AND (
        EXISTS (SELECT 1 FROM stock_balance b JOIN stock_location l ON l.id = b.location_id WHERE b.tenant_id = o.tenant_id AND b.product_id = s.product_id AND b.state = 'available' AND b.owner_id IS NULL AND b.quantity > 0 AND l.kind NOT IN ('transit', 'quarantine'))))
      -- oder alles kam, nachdem das Warten begann. Wer danach von Hand auf „Wartet auf Teile“ stellt, behält recht
      OR (NOT EXISTS (SELECT 1 FROM repair_part_state s WHERE s.tenant_id = o.tenant_id AND s.order_id = o.id AND s.quantity > s.issued + s.reserved)
        AND EXISTS (SELECT 1 FROM stock_reservation r WHERE r.tenant_id = o.tenant_id AND r.repair_order_id = o.id
          AND r.created_at > (SELECT max(e.created_at) FROM repair_event e WHERE e.tenant_id = o.tenant_id AND e.order_id = o.id AND e.kind = 'status' AND e.to_status = 'parts'))))
  ON CONFLICT (tenant_id, key) DO NOTHING;
$$;
REVOKE EXECUTE ON FUNCTION schedule_repair_parts_jobs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION schedule_repair_parts_jobs() TO nexora_app;
