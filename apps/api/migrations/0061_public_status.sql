-- Öffentliche Statusseite ohne Anmeldung (ab Werk aus) und Statusmeldungen per E-Mail je Person (ab Werk aus).
-- Das Geheimnis der Adresse leitet der Server aus Kennung und Schlüssel ab; hier steht nur seine Prüfsumme. Eine neue Kennung macht die alte Adresse ungültig.
ALTER TABLE itsm_settings
  ADD COLUMN status_page_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN status_page_link uuid,
  ADD COLUMN status_page_hash text UNIQUE CHECK (status_page_hash ~ '^[0-9a-f]{64}$'),
  ADD CHECK ((status_page_link IS NULL) = (status_page_hash IS NULL)),
  ADD CHECK (NOT status_page_enabled OR status_page_hash IS NOT NULL);

-- Öffentlich ist nur, was ausdrücklich so gekennzeichnet ist, und nie etwas, das einen einzelnen Kunden betrifft
ALTER TABLE status_component ADD COLUMN public boolean NOT NULL DEFAULT false, ADD CONSTRAINT status_component_public CHECK (NOT public OR partner_id IS NULL);
ALTER TABLE status_event ADD COLUMN public boolean NOT NULL DEFAULT false, ADD CONSTRAINT status_event_public CHECK (NOT public OR (published AND general));

-- Vor der Prüfung ist nur das Geheimnis bekannt; mehr als der Mandant wird nicht verraten
CREATE FUNCTION status_page_tenant(p_hash text) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT tenant_id FROM itsm_settings WHERE status_page_hash = p_hash AND status_page_enabled $$;
REVOKE EXECUTE ON FUNCTION status_page_tenant(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION status_page_tenant(text) TO nexora_app;

-- Ansprechpartner ohne Zugang; wer einen Zugang hat, entscheidet dort selbst
ALTER TABLE contact ADD COLUMN status_mail boolean NOT NULL DEFAULT false;
