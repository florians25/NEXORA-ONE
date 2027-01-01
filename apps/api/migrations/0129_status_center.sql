-- Statusseite als Zentrale: feste Adresse /status, Zustand aus den Prüfungen, weitere Prüfarten.
-- Je Installation zeigt höchstens ein Mandant seine Seite unter /status; alle übrigen behalten ihre eigene Adresse.
ALTER TABLE itsm_settings ADD COLUMN status_page_main boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX itsm_settings_status_main_idx ON itsm_settings ((true)) WHERE status_page_main;
UPDATE itsm_settings SET status_page_main = true WHERE status_page_enabled AND (SELECT count(*) FROM itsm_settings WHERE status_page_enabled) = 1;

CREATE FUNCTION status_page_main_tenant() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT tenant_id FROM itsm_settings WHERE status_page_main AND status_page_enabled $$;
/* Vergeben oder nicht; an wen, erfährt niemand */
CREATE FUNCTION status_page_main_taken() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT EXISTS (SELECT 1 FROM itsm_settings WHERE status_page_main AND tenant_id IS DISTINCT FROM current_tenant()) $$;
REVOKE EXECUTE ON FUNCTION status_page_main_tenant(), status_page_main_taken() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION status_page_main_tenant(), status_page_main_taken() TO nexora_app;

-- Zustand des Dienstes folgt neben den Meldungen auch seinen Prüfungen
ALTER TABLE status_component ADD COLUMN live boolean NOT NULL DEFAULT true;

ALTER TABLE monitor DROP CONSTRAINT monitor_kind_check, ADD CONSTRAINT monitor_kind_check CHECK (kind IN ('http', 'tcp', 'heartbeat', 'tls', 'dns', 'mail', 'system')),
  -- dns: Art des Eintrags
  ADD COLUMN record_type text NOT NULL DEFAULT 'A' CHECK (record_type IN ('A', 'AAAA', 'CNAME', 'MX', 'NS', 'TXT')),
  -- http: Wert in einer JSON-Antwort, z. B. status = ok
  ADD COLUMN json_path text NOT NULL DEFAULT '' CHECK (length(json_path) <= 200),
  ADD COLUMN json_value text NOT NULL DEFAULT '' CHECK (length(json_value) <= 200),
  ADD CONSTRAINT monitor_json CHECK (json_value = '' OR json_path <> '');
