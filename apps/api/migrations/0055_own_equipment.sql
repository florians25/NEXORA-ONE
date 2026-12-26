-- Eigene Geräte des Betriebs: ohne Kunde. Kunden sehen sie nie, weil ihre Regeln einen Kunden verlangen.
ALTER TABLE configuration_item ALTER COLUMN partner_id DROP NOT NULL;
-- Ohne Kunde prüfen die zusammengesetzten Fremdschlüssel Standort und Ansprechpartner nicht; beide gehören immer einem Kunden
ALTER TABLE configuration_item ADD CONSTRAINT configuration_item_own_check
  CHECK (partner_id IS NOT NULL OR (site_id IS NULL AND contact_id IS NULL AND managed AND ownership <> 'customer'));
CREATE INDEX configuration_item_own_idx ON configuration_item (tenant_id, name) WHERE partner_id IS NULL;

-- Ein Gerät wechselt nie zwischen eigenem Bestand und Kunde; sonst gälte sein Verlauf für den Falschen
CREATE FUNCTION guard_own_equipment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.partner_id IS NULL) <> (NEW.partner_id IS NULL) THEN RAISE EXCEPTION 'Eigenes Gerät und Kundengerät lassen sich nicht umwandeln' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER configuration_item_own BEFORE UPDATE OF partner_id ON configuration_item FOR EACH ROW EXECUTE FUNCTION guard_own_equipment();

ALTER TABLE ci_lifecycle ALTER COLUMN partner_id DROP NOT NULL;
ALTER TABLE ci_lifecycle ADD FOREIGN KEY (tenant_id, ci_id) REFERENCES configuration_item (tenant_id, id);
