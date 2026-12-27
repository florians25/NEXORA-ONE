-- Geplanter Geräteabgleich: ruft ab und bereitet die Vorschau vor. Übernommen wird weiterhin nur, was eine Person auswählt.
ALTER TABLE device_source
  ADD COLUMN refresh text NOT NULL DEFAULT 'manual' CHECK (refresh IN ('manual', 'daily', 'weekly')),
  -- Zahl neuer und geänderter Geräte in der offenen Vorschau
  ADD COLUMN pending integer NOT NULL DEFAULT 0 CHECK (pending >= 0),
  -- Fehlercode des letzten geplanten Abrufs; leer = in Ordnung
  ADD COLUMN last_error text NOT NULL DEFAULT '' CHECK (length(last_error) <= 60),
  -- Fingerabdrücke der Abweichungen, die schon gezeigt oder gemeldet wurden: gemeldet wird jede nur einmal
  ADD COLUMN noticed text[] NOT NULL DEFAULT '{}';
UPDATE device_source SET pending = (SELECT count(*) FROM json_array_elements(preview -> 'rows') r WHERE r ->> 'status' IN ('new', 'changed')) WHERE preview IS NOT NULL;

DROP TRIGGER device_source_touch ON device_source;
CREATE TRIGGER device_source_touch BEFORE UPDATE OF name, url, auth_header, list_path, map_id, map_name, map_serial, map_manufacturer, map_model, map_seen, directory_id, client_id, secret, device_type, refresh, active ON device_source FOR EACH ROW EXECUTE FUNCTION touch_row();
DROP TRIGGER device_source_audit ON device_source;
CREATE TRIGGER device_source_audit AFTER INSERT OR DELETE OR UPDATE OF name, url, auth_header, list_path, map_id, map_name, map_serial, map_manufacturer, map_model, map_seen, directory_id, client_id, secret, device_type, refresh, active ON device_source
  FOR EACH ROW EXECUTE FUNCTION audit_row('secret', 'url', 'preview', 'preview_id', 'fetched_at', 'pending', 'last_error', 'noticed');

-- ab 6 Uhr Ortszeit, je Quelle höchstens einmal am Tag
CREATE FUNCTION schedule_device_jobs() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO job (tenant_id, kind, key, payload, max_attempts)
    SELECT n.id, 'devices.fetch', 'devices.fetch:' || s.id || ':' || d.today, jsonb_build_object('id', s.id), 3
    FROM device_source s JOIN tenant n ON n.id = s.tenant_id CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE n.time_zone)::date AS today) d
    WHERE s.active AND s.refresh <> 'manual' AND extract(hour FROM now() AT TIME ZONE n.time_zone) >= 6
      AND (s.fetched_at IS NULL OR (s.fetched_at AT TIME ZONE n.time_zone)::date <= d.today - CASE s.refresh WHEN 'daily' THEN 1 ELSE 7 END)
  ON CONFLICT (tenant_id, key) DO NOTHING;
END $$;
REVOKE EXECUTE ON FUNCTION schedule_device_jobs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION schedule_device_jobs() TO nexora_app;

-- Dokumentenliste: Sperren direkt prüfen statt über einen Funktionsaufruf je Datei
CREATE OR REPLACE VIEW doc_file_list WITH (security_invoker = true) AS
  SELECT f.*, k.id AS class_id, k.name AS class_name, k.years, k.basis, k.period_start,
    CASE WHEN k.years IS NULL OR (k.period_start = 'event' AND f.retention_from IS NULL) THEN NULL
      ELSE doc_period_end(greatest(f.retention_from, f.document_date), k.years) END AS retention_end,
    EXISTS (SELECT 1 FROM doc_hold h WHERE h.tenant_id = f.tenant_id AND h.released_at IS NULL AND (h.until IS NULL OR h.until >= (now() AT TIME ZONE 'Europe/Berlin')::date)
      AND (h.scope = 'all' OR h.class_id = k.id OR h.partner_id = f.partner_id OR h.document_id = CASE WHEN f.source = 'document' THEN f.id END)) AS on_hold,
    f.source NOT IN ('document', 'attachment') AS protected
  FROM doc_file f CROSS JOIN LATERAL (SELECT * FROM doc_class_rule r WHERE r.tenant_id = f.tenant_id AND r.key = f.class_key LIMIT 1) k;
