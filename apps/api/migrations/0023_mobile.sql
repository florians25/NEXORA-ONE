-- Mobiler Arbeitsplatz (iPhone und iPad): Wiederholschutz für übertragene Vorgänge und Ziele für Push-Mitteilungen.
-- Fachdaten bleiben in ihren Modulen; hier entsteht keine zweite Wahrheit.

-- Jeder Vorgang trägt eine vom Gerät erzeugte UUID. Eintrag und Wirkung entstehen in derselben Transaktion,
-- eine Wiederholung nach Verbindungsabbruch liefert das erste Ergebnis und wirkt nicht noch einmal.
CREATE TABLE mobile_operation (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL,
  action text NOT NULL CHECK (length(action) BETWEEN 1 AND 40),
  -- nur die Prüfsumme: der Inhalt steht bereits im Fachobjekt und soll sich hier nicht verdoppeln (Datensparsamkeit)
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  -- Kennungen, Nummer und Änderungsstand des Ergebnisses, keine Inhalte
  result jsonb NOT NULL,
  -- Zeitpunkt auf dem Gerät; rein zur Nachvollziehbarkeit, nie Grundlage einer Buchung
  captured_at timestamptz,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX mobile_operation_user_idx ON mobile_operation (tenant_id, user_id, received_at);
CREATE TRIGGER mobile_operation_immutable BEFORE UPDATE OR DELETE ON mobile_operation FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER mobile_operation_audit AFTER INSERT ON mobile_operation FOR EACH ROW EXECUTE FUNCTION audit_row('payload_hash', 'result');

-- Ziel für Mitteilungen: genau eines je verbundenem Gerät. Wird das Gerät abgemeldet, verschwindet es mit.
CREATE TABLE push_device (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL,
  grant_id uuid NOT NULL UNIQUE REFERENCES app_grant ON DELETE CASCADE,
  -- Adresse des Geräts beim Mitteilungsdienst; identifiziert ein Gerät, deshalb nie im Protokoll
  token text NOT NULL UNIQUE CHECK (token ~ '^[0-9a-f]{64,200}$'),
  environment text NOT NULL CHECK (environment IN ('sandbox', 'production')),
  last_sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id) ON DELETE CASCADE
);
CREATE INDEX push_device_user_idx ON push_device (tenant_id, user_id);
CREATE TRIGGER push_device_touch BEFORE UPDATE ON push_device FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER push_device_audit AFTER INSERT OR UPDATE OR DELETE ON push_device FOR EACH ROW EXECUTE FUNCTION audit_row('token', 'last_sent_at');

ALTER TABLE mobile_operation ENABLE ROW LEVEL SECURITY;
ALTER TABLE push_device ENABLE ROW LEVEL SECURITY;
-- Persönlich: auch innerhalb des Mandanten sieht niemand die Einträge anderer. Kundenzugänge haben keine App.
CREATE POLICY own_entries ON mobile_operation USING (tenant_id = current_tenant() AND user_id = current_actor() AND current_partner() IS NULL);
CREATE POLICY own_entries ON push_device USING (tenant_id = current_tenant() AND user_id = current_actor() AND current_partner() IS NULL);
CREATE POLICY background ON push_device USING (tenant_id = current_tenant() AND current_actor() IS NULL AND current_partner() IS NULL);
GRANT SELECT, INSERT ON mobile_operation TO nexora_app;
GRANT SELECT, INSERT, DELETE ON push_device TO nexora_app;
GRANT UPDATE (token, environment, last_sent_at) ON push_device TO nexora_app;

-- Wechselt ein Gerät die Person, darf die vorige Anmeldung dort keine Mitteilungen mehr auslösen, auch nicht über Mandanten hinweg.
CREATE FUNCTION release_push_token(p_token text, p_grant uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  DELETE FROM push_device WHERE token = p_token AND grant_id <> p_grant
$$;
REVOKE EXECUTE ON FUNCTION release_push_token(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION release_push_token(text, uuid) TO nexora_app;

-- Jede neue Benachrichtigung geht zusätzlich an die Geräte der Person; Ereignis und Aufgabe entstehen gemeinsam.
CREATE FUNCTION enqueue_push() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO job (tenant_id, kind, key, ref_id, payload, max_attempts)
  SELECT d.tenant_id, 'push.send', 'push:' || NEW.id || ':' || d.id, NEW.task_id, jsonb_build_object('notification', NEW.id, 'device', d.id), 5
  FROM push_device d WHERE d.tenant_id = NEW.tenant_id AND d.user_id = NEW.user_id
  ON CONFLICT (tenant_id, key) DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER notification_push AFTER INSERT ON notification FOR EACH ROW EXECUTE FUNCTION enqueue_push();
