-- Erinnerung an das monatliche Arbeitszeitblatt: gilt je Kunde ab diesem Tag, leer heißt aus. Verschickt wird nichts von selbst.
ALTER TABLE business_partner ADD COLUMN time_sheet_since date;

-- Einmal je Kalendertag ab 6 Uhr, nur wo ein Kunde das Blatt verlangt; so zählen auch später nachgetragene Zeiten
CREATE FUNCTION schedule_time_sheet_jobs() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO job (tenant_id, kind, key, max_attempts)
    SELECT n.id, 'time_sheet.due', 'time_sheet.due:' || (now() AT TIME ZONE n.time_zone)::date, 5 FROM tenant n
    WHERE extract(hour FROM now() AT TIME ZONE n.time_zone) >= 6 AND EXISTS (SELECT 1 FROM business_partner b WHERE b.tenant_id = n.id AND b.time_sheet_since IS NOT NULL AND b.status <> 'archived')
  ON CONFLICT (tenant_id, key) DO NOTHING
$$;
REVOKE EXECUTE ON FUNCTION schedule_time_sheet_jobs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION schedule_time_sheet_jobs() TO nexora_app;
