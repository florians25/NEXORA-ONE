-- Inventar beim Zusammenführen von Geschäftspartnern: Verlauf, Übergaben und beendete Inventuren folgen dem Gerät.
-- Ändern darf sich allein die Zuordnung zu Kunde, Ansprechpartner und Standort, nie Inhalt oder PDF.

-- Weitere Zuordnungsspalten nennt der Trigger als Argument
CREATE OR REPLACE FUNCTION forbid_change_but_merge() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF to_jsonb(NEW) - ('{partner_id}'::text[] || TG_ARGV) = to_jsonb(OLD) - ('{partner_id}'::text[] || TG_ARGV) AND partner_merging(OLD.partner_id, NEW.partner_id) THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$;
DROP TRIGGER ci_lifecycle_immutable ON ci_lifecycle;
CREATE TRIGGER ci_lifecycle_immutable BEFORE UPDATE OR DELETE ON ci_lifecycle FOR EACH ROW EXECUTE FUNCTION forbid_change_but_merge();
DROP TRIGGER ci_protocol_immutable ON ci_protocol;
CREATE TRIGGER ci_protocol_immutable BEFORE UPDATE OR DELETE ON ci_protocol FOR EACH ROW EXECUTE FUNCTION forbid_change_but_merge('contact_id');
DROP TRIGGER ci_protocol_item_immutable ON ci_protocol_item;
CREATE TRIGGER ci_protocol_item_immutable BEFORE UPDATE OR DELETE ON ci_protocol_item FOR EACH ROW EXECUTE FUNCTION forbid_change_but_merge();
GRANT UPDATE (partner_id) ON ci_lifecycle, ci_protocol_item TO nexora_app;
GRANT UPDATE (partner_id, contact_id) ON ci_protocol, ci_holder TO nexora_app;

-- Die Laufzeitrolle ändert den Verlauf der Personen nur beim Zusammenführen; sonst schreibt ihn record_ci_change
CREATE FUNCTION guard_ci_holder() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.partner_id, NEW.contact_id) IS DISTINCT FROM (OLD.partner_id, OLD.contact_id) AND NOT partner_merging(OLD.partner_id, NEW.partner_id) THEN RAISE EXCEPTION 'ci_holder is append-only'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ci_holder_guard BEFORE UPDATE ON ci_holder FOR EACH ROW EXECUTE FUNCTION guard_ci_holder();

CREATE OR REPLACE FUNCTION guard_ci_count() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF to_jsonb(NEW) - '{partner_id,site_id}'::text[] = to_jsonb(OLD) - '{partner_id,site_id}'::text[] AND partner_merging(OLD.partner_id, NEW.partner_id) THEN RETURN NEW; END IF;
  IF OLD.status <> 'open' THEN RAISE EXCEPTION 'Inventur ist abgeschlossen' USING ERRCODE = 'NX261'; END IF;
  IF (NEW.partner_id, NEW.number) IS DISTINCT FROM (OLD.partner_id, OLD.number) OR NEW.site_id IS DISTINCT FROM OLD.site_id THEN RAISE EXCEPTION 'Umfang der Inventur steht fest' USING ERRCODE = 'NX261'; END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION guard_ci_count_item() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF to_jsonb(NEW) - '{partner_id,site_id,found_site_id}'::text[] = to_jsonb(OLD) - '{partner_id,site_id,found_site_id}'::text[] AND partner_merging(OLD.partner_id, NEW.partner_id) THEN RETURN NEW; END IF;
  END IF;
  -- Die Sperre lässt mehrere Personen zugleich zählen und wartet auf einen laufenden Abschluss
  PERFORM 1 FROM ci_count WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.count_id ELSE NEW.count_id END AND status = 'open' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Inventur ist abgeschlossen' USING ERRCODE = 'NX261'; END IF;
  -- Die Sollliste ist eingefroren: nur Zählung und Übernahme dürfen sich ändern
  IF TG_OP = 'UPDATE' AND (to_jsonb(NEW) - ARRAY['ci_id','result','found_site_id','found_site_name','found_room','note','applied','counted_by_name','counted_at','updated_at','version'])
       IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['ci_id','result','found_site_id','found_site_name','found_room','note','applied','counted_by_name','counted_at','updated_at','version']) THEN
    RAISE EXCEPTION 'Sollliste steht fest' USING ERRCODE = 'NX261';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
-- Wechselt ein Gerät nur mit seinem Kunden den Datensatz des Ansprechpartners, hat es niemand zurückgegeben
CREATE OR REPLACE FUNCTION record_ci_change() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  protocol uuid := nullif(current_setting('app.ci_protocol', true), '')::uuid;
  who text := coalesce((SELECT display_name FROM app_user WHERE id = current_actor()), 'System');
BEGIN
  IF TG_OP = 'INSERT' OR NEW.status <> OLD.status THEN
    INSERT INTO ci_lifecycle (tenant_id, partner_id, ci_id, from_status, to_status, reason, data_carrier, data_proof, created_by_name)
    VALUES (NEW.tenant_id, NEW.partner_id, NEW.id, CASE WHEN TG_OP = 'INSERT' THEN '' ELSE OLD.status END, NEW.status, coalesce(current_setting('app.ci_reason', true), ''),
      nullif(current_setting('app.ci_carrier', true), ''), coalesce(current_setting('app.ci_proof', true), ''), who);
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.partner_id <> OLD.partner_id THEN RETURN NULL; END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.contact_id IS DISTINCT FROM OLD.contact_id AND OLD.contact_id IS NOT NULL THEN
    UPDATE ci_holder SET until = now(), return_id = (SELECT id FROM ci_protocol WHERE id = protocol AND kind = 'return') WHERE tenant_id = NEW.tenant_id AND ci_id = NEW.id AND until IS NULL;
  END IF;
  IF NEW.contact_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.contact_id IS DISTINCT FROM OLD.contact_id) THEN
    INSERT INTO ci_holder (tenant_id, partner_id, ci_id, contact_id, since, issue_id, created_by_name)
    VALUES (NEW.tenant_id, NEW.partner_id, NEW.id, NEW.contact_id, now(), (SELECT id FROM ci_protocol WHERE id = protocol AND kind = 'issue'), who);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER ci_count_merged_partner BEFORE INSERT ON ci_count FOR EACH ROW EXECUTE FUNCTION reject_merged_partner('partner_id');
CREATE TRIGGER ci_protocol_merged_partner BEFORE INSERT ON ci_protocol FOR EACH ROW EXECUTE FUNCTION reject_merged_partner('partner_id');
