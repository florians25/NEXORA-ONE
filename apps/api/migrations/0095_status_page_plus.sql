-- Statusseite, Ausbau: Gruppen, Vorlagen, Nachbetrachtung, veröffentlichte Antwortzeiten und Abonnement per E-Mail ohne Zugang.
CREATE TABLE status_group (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  position integer NOT NULL DEFAULT 10,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX status_group_name_idx ON status_group (tenant_id, lower(trim(name)));
-- Verschwindet die Gruppe, bleiben ihre Dienste ohne Gruppe stehen
ALTER TABLE status_component ADD COLUMN group_id uuid, ADD FOREIGN KEY (tenant_id, group_id) REFERENCES status_group (tenant_id, id) ON DELETE SET NULL (group_id);
CREATE INDEX status_component_group_idx ON status_component (tenant_id, group_id);

CREATE TABLE status_template (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  kind text NOT NULL CHECK (kind IN ('incident', 'maintenance')),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  severity text NOT NULL DEFAULT 'degraded' CHECK (severity IN ('degraded', 'partial', 'major')),
  body text NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 5000),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX status_template_name_idx ON status_template (tenant_id, lower(trim(name)));

-- Nachbetrachtung nach dem Ende einer Störung; für Kunden nur, wenn ausdrücklich freigegeben
ALTER TABLE status_event
  ADD COLUMN cause text NOT NULL DEFAULT '' CHECK (length(cause) <= 5000),
  ADD COLUMN measures text NOT NULL DEFAULT '' CHECK (length(measures) <= 5000),
  ADD COLUMN review_published boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT status_event_review CHECK (cause || measures = '' OR (kind = 'incident' AND state = 'resolved')),
  ADD CONSTRAINT status_event_review_published CHECK (NOT review_published OR trim(cause) <> '');

-- Antwortzeiten des Dienstes auf der Statusseite zeigen; ab Werk aus
ALTER TABLE monitor ADD COLUMN show_response boolean NOT NULL DEFAULT false, ADD CONSTRAINT monitor_show_response CHECK (NOT show_response OR (component_id IS NOT NULL AND kind <> 'heartbeat'));

-- Abonnement ohne Zugang. Das Geheimnis leitet der Server aus Kennung und Schlüssel ab; gespeichert ist nur seine Prüfsumme.
CREATE TABLE status_subscriber (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant,
  email text NOT NULL CHECK (email = lower(trim(email)) AND length(email) BETWEEN 3 AND 254),
  language text NOT NULL CHECK (language IN ('de', 'en')),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  -- letzte Bitte um Bestätigung; begrenzt wiederholte Anfragen
  asked_at timestamptz NOT NULL DEFAULT now(),
  -- NULL: noch nicht bestätigt, erhält keine Meldungen
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, email)
);
CREATE INDEX status_subscriber_open_idx ON status_subscriber (asked_at) WHERE confirmed_at IS NULL;

/* Vor der Prüfung ist nur das Geheimnis bekannt; verraten werden Mandant und Kennung. */
CREATE FUNCTION status_subscriber_by_token(p_hash text) RETURNS TABLE (tenant_id uuid, subscriber_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT s.tenant_id, s.id FROM status_subscriber s WHERE s.token_hash = p_hash $$;
REVOKE EXECUTE ON FUNCTION status_subscriber_by_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION status_subscriber_by_token(text) TO nexora_app;

/* Nie bestätigte Adressen gehören niemandem, der zugestimmt hat: nach zwei Tagen löschen */
CREATE FUNCTION forget_status_subscribers() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ DELETE FROM status_subscriber WHERE confirmed_at IS NULL AND asked_at < now() - interval '2 days' $$;
REVOKE EXECUTE ON FUNCTION forget_status_subscribers() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION forget_status_subscribers() TO nexora_app;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['status_group','status_template','status_subscriber'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO nexora_app', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['status_group','status_template'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t || '_touch', t);
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t || '_audit', t);
  END LOOP;
END $$;
-- Das Protokoll ist unlöschbar; eine Adresse soll nach der Abmeldung aber verschwinden
CREATE TRIGGER status_subscriber_audit AFTER INSERT OR UPDATE OR DELETE ON status_subscriber FOR EACH ROW EXECUTE FUNCTION audit_row('email', 'token_hash');
