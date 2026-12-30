-- Zeiten laufen von selbst in die Abrechnung: erst Freigabe nach einer Frist, dann beim Abschluss des Vorgangs ein Rechnungsentwurf.
-- Festgeschrieben und versendet wird weiterhin nur von Hand.
ALTER TABLE time_settings
  ADD COLUMN auto_release boolean NOT NULL DEFAULT true,
  ADD COLUMN auto_release_minutes integer NOT NULL DEFAULT 30 CHECK (auto_release_minutes BETWEEN 0 AND 10080),
  ADD COLUMN auto_draft boolean NOT NULL DEFAULT true,
  -- Was vor der Einführung liegen blieb, wird nicht rückwirkend abgerechnet
  ADD COLUMN auto_since timestamptz NOT NULL DEFAULT now();

CREATE FUNCTION schedule_time_billing_jobs() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  -- Nur Zeiten, über die noch niemand entschieden hat. Vermutlich vergessene Timer bleiben zur Prüfung liegen.
  INSERT INTO job (tenant_id, kind, key, ref_id, max_attempts)
    SELECT e.tenant_id, 'time.release', 'time.release:' || e.id || ':' || e.version, e.id, 5
    FROM time_entry e JOIN time_settings s ON s.tenant_id = e.tenant_id
    WHERE s.auto_release AND e.status = 'recorded' AND e.decided_at IS NULL AND e.created_at >= s.auto_since AND e.updated_at <= now() - make_interval(mins => s.auto_release_minutes)
      AND NOT EXISTS (SELECT 1 FROM time_segment_valid g WHERE g.entry_id = e.id AND g.ended_at - g.started_at > make_interval(mins => s.forgotten_after_minutes))
  ON CONFLICT (tenant_id, key) DO NOTHING;
  -- Ein Entwurf je abgeschlossenem Vorgang, sobald nichts mehr zu klären oder freizugeben ist
  INSERT INTO job (tenant_id, kind, key, ref_id, payload, max_attempts)
    SELECT b.tenant_id, 'billing.draft', 'billing.draft:' || b.reference_id || ':' || md5(string_agg(b.id::text, ',' ORDER BY b.id)), b.reference_id, jsonb_build_object('type', b.reference_type), 5
    FROM billable_item b JOIN time_settings s ON s.tenant_id = b.tenant_id
    WHERE s.auto_draft AND b.reference_type IN ('ticket', 'service_order', 'repair') AND b.status IN ('open', 'blocked')
      AND (b.reference_type <> 'ticket' OR EXISTS (SELECT 1 FROM task t WHERE t.id = b.reference_id AND t.status IN ('resolved', 'closed')))
      AND (b.reference_type <> 'service_order' OR EXISTS (SELECT 1 FROM service_order o WHERE o.id = b.reference_id AND o.status IN ('completed', 'closed')))
      AND (b.reference_type <> 'repair' OR EXISTS (SELECT 1 FROM repair_order r WHERE r.id = b.reference_id AND r.status IN ('handed_over', 'closed')))
      AND NOT EXISTS (SELECT 1 FROM time_entry e WHERE e.tenant_id = b.tenant_id AND e.status IN ('running', 'paused', 'recorded') AND b.reference_id IN (e.order_id, e.task_id))
    GROUP BY b.tenant_id, b.partner_id, b.reference_type, b.reference_id, s.auto_since HAVING min(b.created_at) >= s.auto_since AND bool_and(b.status = 'open') AND sum(b.net_amount) > 0
  ON CONFLICT (tenant_id, key) DO NOTHING;
$$;
REVOKE EXECUTE ON FUNCTION schedule_time_billing_jobs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION schedule_time_billing_jobs() TO nexora_app;
