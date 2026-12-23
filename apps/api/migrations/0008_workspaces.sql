-- Arbeitsplätze: gespeicherte Listenansichten und persönliche Einstellungen je Benutzer.

-- Ansicht = benannter URL-Zustand einer Liste (Filter, Sortierung, Spalten). Enthält keine Fachdaten.
CREATE TABLE saved_view (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL DEFAULT current_actor(),
  list text NOT NULL CHECK (list ~ '^[a-z][a-z-]{0,39}$'),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  shared boolean NOT NULL DEFAULT false,
  state jsonb NOT NULL CHECK (jsonb_typeof(state) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, user_id, list, name),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX saved_view_list_idx ON saved_view (tenant_id, list) WHERE shared;

CREATE TABLE user_preference (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL DEFAULT current_actor(),
  key text NOT NULL CHECK (key ~ '^[a-z][a-z-]*(:[a-z][a-z-]*)?$' AND length(key) <= 80),
  value jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, user_id, key),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['saved_view','user_preference'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    -- Eigene Einträge, auch für externe Benutzer
    EXECUTE format('CREATE POLICY own ON %I USING (tenant_id = current_tenant() AND user_id = current_actor())', t);
  END LOOP;
END $$;
-- Inhalte bleiben außerhalb des Protokolls: persönliche Einstellungen, Suchbegriffe
CREATE TRIGGER saved_view_audit AFTER INSERT OR UPDATE OR DELETE ON saved_view FOR EACH ROW EXECUTE FUNCTION audit_row('state');
CREATE TRIGGER user_preference_audit AFTER INSERT OR UPDATE OR DELETE ON user_preference FOR EACH ROW EXECUTE FUNCTION audit_row('value');

-- Geteilte Ansichten liest das interne Team. Löschen darf außer dem Urheber nur die Verwaltung (prüft die Anwendung).
CREATE POLICY team_read ON saved_view FOR SELECT USING (tenant_id = current_tenant() AND current_partner() IS NULL AND shared);
CREATE POLICY team_delete ON saved_view FOR DELETE USING (tenant_id = current_tenant() AND current_partner() IS NULL AND shared);
-- Externe teilen nicht: ihre Ansichten sind sonst für das ganze Team sichtbar
CREATE POLICY external_private ON saved_view AS RESTRICTIVE USING (true) WITH CHECK (current_partner() IS NULL OR NOT shared);

GRANT SELECT, INSERT, UPDATE, DELETE ON saved_view TO nexora_app;
GRANT SELECT, INSERT, UPDATE ON user_preference TO nexora_app;

-- Zeitachse eines Vorgangs und Historie einzelner Einträge
CREATE INDEX audit_event_entity_idx ON audit_event (tenant_id, entity_id, seq);
-- Kennzahlen: Eingang und Lösung je Tag
CREATE INDEX task_created_idx ON task (tenant_id, created_at);
CREATE INDEX task_resolved_idx ON task (tenant_id, resolved_at) WHERE resolved_at IS NOT NULL;
