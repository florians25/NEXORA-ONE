-- Favoriten und zuletzt Geöffnetes für alle Arten der globalen Suche, nicht mehr nur für Geschäftspartner.
-- Der Datensatz steht je Art in einer anderen Tabelle, deshalb ohne Fremdschlüssel. Der Server prüft beim Vermerken, ob die Person ihn lesen darf,
-- und liest die Bezeichnung jedes Mal unter ihren Rechten; Gelöschtes und Gesperrtes erscheint nicht.
CREATE TABLE user_shortcut (
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL REFERENCES app_user ON DELETE CASCADE,
  object text NOT NULL CHECK (object ~ '^[a-zA-Z]{2,20}$'),
  record_id uuid NOT NULL,
  favorite boolean NOT NULL DEFAULT false,
  opened_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id, object, record_id)
);
CREATE INDEX user_shortcut_recent_idx ON user_shortcut (tenant_id, user_id, opened_at DESC);
ALTER TABLE user_shortcut ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_only ON user_shortcut USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT, UPDATE, DELETE ON user_shortcut TO nexora_app;

INSERT INTO user_shortcut (tenant_id, user_id, object, record_id, favorite, opened_at)
  SELECT tenant_id, user_id, 'partner', partner_id, favorite, opened_at FROM user_object;
DROP TABLE user_object;
