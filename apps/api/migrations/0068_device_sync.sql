-- Geräteabgleich: Geräteliste einer fremden Quelle lesen, vergleichen und nach Freigabe übernehmen. Nur lesend, kein Scannen von Netzen.
CREATE TABLE device_source (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  -- Kunde und Art stehen nach dem Anlegen fest
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  kind text NOT NULL CHECK (kind IN ('json', 'intune')),
  -- JSON-Liste: Adresse, Kopfzeile der Anmeldung, Weg zur Liste und Namen der Felder (auch verschachtelt, "system.serial")
  url text NOT NULL DEFAULT '' CHECK (length(url) <= 1000),
  auth_header text NOT NULL DEFAULT 'Authorization' CHECK (auth_header ~ '^[A-Za-z0-9-]{1,60}$'),
  list_path text NOT NULL DEFAULT '' CHECK (length(list_path) <= 200),
  map_id text NOT NULL DEFAULT '' CHECK (length(map_id) <= 200),
  map_name text NOT NULL DEFAULT '' CHECK (length(map_name) <= 200),
  map_serial text NOT NULL DEFAULT '' CHECK (length(map_serial) <= 200),
  map_manufacturer text NOT NULL DEFAULT '' CHECK (length(map_manufacturer) <= 200),
  map_model text NOT NULL DEFAULT '' CHECK (length(map_model) <= 200),
  map_seen text NOT NULL DEFAULT '' CHECK (length(map_seen) <= 200),
  -- Microsoft 365
  directory_id text NOT NULL DEFAULT '',
  client_id text NOT NULL DEFAULT '',
  -- verschlüsselt: Wert der Kopfzeile oder Geheimnis der Anwendung
  secret text,
  -- Art neu angelegter Geräte, wenn die Quelle nichts Genaueres sagt
  device_type text NOT NULL DEFAULT 'workstation',
  active boolean NOT NULL DEFAULT true,
  fetched_at timestamptz,
  -- letzter Abruf bis zur Übernahme; json statt jsonb, weil die Übernahme den Wortlaut vergleicht
  preview_id uuid,
  preview json,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  CHECK ((preview_id IS NULL) = (preview IS NULL)),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id)
);
CREATE INDEX device_source_partner_idx ON device_source (tenant_id, partner_id);
-- Welches Gerät der Quelle welches Gerät im Inventar ist
CREATE TABLE device_link (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  source_id uuid NOT NULL,
  external_id text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 200),
  ci_id uuid NOT NULL,
  -- zuletzt übernommener Name der Quelle: eigene Gerätenamen gelten erst wieder als abweichend, wenn sich der Name dort ändert
  name text NOT NULL DEFAULT '',
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, source_id, external_id),
  UNIQUE (tenant_id, source_id, ci_id),
  FOREIGN KEY (tenant_id, source_id) REFERENCES device_source (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, ci_id) REFERENCES configuration_item (tenant_id, partner_id, id)
);
CREATE INDEX device_link_ci_idx ON device_link (tenant_id, partner_id, ci_id);

CREATE TRIGGER device_source_touch BEFORE UPDATE OF name, url, auth_header, list_path, map_id, map_name, map_serial, map_manufacturer, map_model, map_seen, directory_id, client_id, secret, device_type, active ON device_source FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER device_source_audit AFTER INSERT OR DELETE OR UPDATE OF name, url, auth_header, list_path, map_id, map_name, map_serial, map_manufacturer, map_model, map_seen, directory_id, client_id, secret, device_type, active ON device_source
  FOR EACH ROW EXECUTE FUNCTION audit_row('secret', 'url', 'preview', 'preview_id', 'fetched_at');
CREATE TRIGGER device_link_audit AFTER INSERT OR DELETE OR UPDATE OF external_id, ci_id, name ON device_link FOR EACH ROW EXECUTE FUNCTION audit_row('last_seen_at');
CREATE TRIGGER device_source_merged_partner BEFORE INSERT ON device_source FOR EACH ROW EXECUTE FUNCTION reject_merged_partner('partner_id');
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['device_source', 'device_link'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO nexora_app', t);
  END LOOP;
END $$;
