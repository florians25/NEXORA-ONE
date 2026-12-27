-- Telefonanlage: Anrufe erkennen, verpasste Anrufe festhalten, aus der Anwendung wählen.
-- Allgemeine Schnittstelle: die Anlage ruft beim Klingeln, Abheben und Auflegen eine Adresse auf. Keine Aufzeichnung.
CREATE TABLE telephony_source (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  -- Der Schlüssel selbst wird nur einmal angezeigt und nie gespeichert
  key_hash text NOT NULL CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  missed_callback boolean NOT NULL DEFAULT true,
  -- Wählen: Aufruf der Anlage mit {number} und {extension}; leer = nur Anrufe erkennen
  dial_url text NOT NULL DEFAULT '' CHECK (length(dial_url) <= 1000),
  dial_method text NOT NULL DEFAULT 'POST' CHECK (dial_method IN ('GET', 'POST')),
  dial_body text NOT NULL DEFAULT '' CHECK (length(dial_body) <= 2000),
  -- verschlüsselter Wert der Kopfzeile Authorization
  dial_auth text,
  active boolean NOT NULL DEFAULT true,
  last_event_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);
-- Durchwahlen: wer sieht den Anruf, wessen Telefon klingelt beim Wählen
CREATE TABLE telephony_extension (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  source_id uuid NOT NULL,
  extension text NOT NULL CHECK (extension ~ '^[A-Za-z0-9._-]{1,50}$'),
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, source_id, extension),
  FOREIGN KEY (tenant_id, source_id) REFERENCES telephony_source (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id) ON DELETE CASCADE
);
CREATE INDEX telephony_extension_user_idx ON telephony_extension (tenant_id, user_id);
-- Nur laufende eingehende Gespräche: beim Auflegen verschwindet die Zeile, der Verlauf steht in service_call
CREATE TABLE live_call (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  source_id uuid NOT NULL,
  call_ref text NOT NULL CHECK (length(call_ref) BETWEEN 1 AND 200),
  extension text NOT NULL DEFAULT '',
  caller_number text NOT NULL DEFAULT '' CHECK (length(caller_number) <= 50),
  -- in der Telefonannahme übernommen: zählt nicht mehr als verpasst
  taken_by uuid,
  answered_at timestamptz,
  started_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, source_id, call_ref, extension),
  FOREIGN KEY (tenant_id, source_id) REFERENCES telephony_source (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, taken_by) REFERENCES membership (tenant_id, user_id) ON DELETE SET NULL (taken_by)
);
CREATE INDEX live_call_taken_idx ON live_call (tenant_id, taken_by);

CREATE TRIGGER telephony_source_touch BEFORE UPDATE OF name, key_hash, missed_callback, dial_url, dial_method, dial_body, dial_auth, active ON telephony_source FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER telephony_extension_touch BEFORE UPDATE ON telephony_extension FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER telephony_source_audit AFTER INSERT OR DELETE OR UPDATE OF name, key_hash, missed_callback, dial_url, dial_method, dial_body, dial_auth, active ON telephony_source FOR EACH ROW EXECUTE FUNCTION audit_row('key_hash', 'dial_auth', 'dial_url', 'dial_body');
CREATE TRIGGER telephony_extension_audit AFTER INSERT OR UPDATE OR DELETE ON telephony_extension FOR EACH ROW EXECUTE FUNCTION audit_row();
-- Festgehalten wird nur, wer einen Anruf übernommen hat; Rufnummern bleiben dem unveränderlichen Protokoll fern
CREATE TRIGGER live_call_audit AFTER UPDATE OF taken_by ON live_call FOR EACH ROW EXECUTE FUNCTION audit_row('caller_number', 'call_ref', 'extension');

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['telephony_source', 'telephony_extension', 'live_call'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO nexora_app', t);
  END LOOP;
END $$;
-- Vor der Prüfung des Schlüssels ist nur die Kennung bekannt
CREATE FUNCTION telephony_source_tenant(p_id uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
$$ SELECT tenant_id FROM telephony_source WHERE id = p_id AND active $$;
REVOKE ALL ON FUNCTION telephony_source_tenant(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION telephony_source_tenant(uuid) TO nexora_app;
