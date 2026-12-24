-- IT-Inventar der Kunden: Inventardaten, Lebenszyklus, Ausgabe und Rücknahme, Inventur beim Kunden.

ALTER TABLE configuration_item DROP CONSTRAINT configuration_item_status_check;
ALTER TABLE configuration_item ADD CONSTRAINT configuration_item_status_check CHECK (status IN ('planned', 'stock', 'active', 'in_repair', 'lost', 'retired', 'disposed'));
ALTER TABLE configuration_item
  -- Einzige Quelle dafür, ob ein Gerät zum Bestand zählt
  ADD COLUMN present boolean GENERATED ALWAYS AS (status NOT IN ('lost', 'retired', 'disposed')) STORED,
  ADD COLUMN purchased_on date,
  ADD COLUMN purchase_value numeric(14,2) CHECK (purchase_value >= 0),
  -- Der Kunde sieht den Wert nur nach ausdrücklicher Freigabe, unseren Einkaufspreis nie
  ADD COLUMN value_visible boolean NOT NULL DEFAULT false,
  ADD COLUMN supplier text NOT NULL DEFAULT '' CHECK (length(supplier) <= 200),
  ADD COLUMN receipt_reference text NOT NULL DEFAULT '' CHECK (length(receipt_reference) <= 200),
  ADD COLUMN ownership text NOT NULL DEFAULT 'customer' CHECK (ownership IN ('customer', 'leased', 'rented', 'provider')),
  ADD COLUMN ownership_until date,
  ADD COLUMN room text NOT NULL DEFAULT '' CHECK (length(room) <= 100),
  ADD COLUMN steward_id uuid,
  ADD COLUMN replace_on date,
  ADD COLUMN specs jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(specs) = 'object'),
  ADD CHECK (NOT (value_visible AND ownership = 'provider')),
  ADD CHECK (ownership_until IS NULL OR ownership <> 'customer'),
  ADD FOREIGN KEY (tenant_id, steward_id) REFERENCES membership (tenant_id, user_id);
-- Der abgeleitete Wert gehört nicht ins Protokoll, der Zustand steht dort bereits
DROP TRIGGER configuration_item_audit ON configuration_item;
CREATE TRIGGER configuration_item_audit AFTER INSERT OR UPDATE OR DELETE ON configuration_item FOR EACH ROW EXECUTE FUNCTION audit_row('present');
CREATE INDEX configuration_item_steward_idx ON configuration_item (tenant_id, steward_id) WHERE steward_id IS NOT NULL;
CREATE INDEX configuration_item_replace_idx ON configuration_item (tenant_id, replace_on) WHERE replace_on IS NOT NULL;

-- ── Verlauf ──
-- Jeder Zustandswechsel, gleich über welchen Weg er entsteht
CREATE TABLE ci_lifecycle (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  ci_id uuid NOT NULL,
  from_status text NOT NULL,
  to_status text NOT NULL,
  reason text NOT NULL DEFAULT '',
  data_carrier text CHECK (data_carrier IN ('erased', 'destroyed', 'retained', 'none')),
  data_proof text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, ci_id) REFERENCES configuration_item (tenant_id, partner_id, id)
);
CREATE INDEX ci_lifecycle_ci_idx ON ci_lifecycle (tenant_id, partner_id, ci_id, created_at DESC);

-- ── Ausgabe und Rücknahme ──
-- Unveränderliches Übergabeprotokoll mit PDF
CREATE TABLE ci_protocol (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('issue', 'return')),
  partner_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  contact_name text NOT NULL,
  signed_name text NOT NULL CHECK (length(trim(signed_name)) BETWEEN 1 AND 200),
  handed_over_at timestamptz NOT NULL,
  note text NOT NULL DEFAULT '',
  signature bytea,
  file bytea NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  -- ohne Unterschrift nur mit Begründung
  CHECK (signature IS NOT NULL OR length(trim(note)) > 0),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, contact_id) REFERENCES contact (tenant_id, partner_id, id)
);
CREATE INDEX ci_protocol_contact_idx ON ci_protocol (tenant_id, partner_id, contact_id);
CREATE TABLE ci_protocol_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  protocol_id uuid NOT NULL,
  position integer NOT NULL,
  ci_id uuid,
  -- zurückgegebene Lizenz eines Benutzers
  license_id uuid,
  number text NOT NULL,
  name text NOT NULL,
  serial_number text NOT NULL DEFAULT '',
  condition text NOT NULL DEFAULT '',
  accessories text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((ci_id IS NULL) <> (license_id IS NULL)),
  UNIQUE (tenant_id, protocol_id, position),
  FOREIGN KEY (tenant_id, partner_id, protocol_id) REFERENCES ci_protocol (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, ci_id) REFERENCES configuration_item (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, license_id) REFERENCES license (tenant_id, partner_id, id)
);
CREATE INDEX ci_protocol_item_ci_idx ON ci_protocol_item (tenant_id, partner_id, ci_id);
CREATE INDEX ci_protocol_item_license_idx ON ci_protocol_item (tenant_id, partner_id, license_id) WHERE license_id IS NOT NULL;

-- Wer ein Gerät wann hatte. Führend bleibt configuration_item.contact_id; den Verlauf schreibt die Datenbank.
CREATE TABLE ci_holder (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  ci_id uuid NOT NULL,
  contact_id uuid NOT NULL,
  -- leer: Zuordnung bestand schon vor Einführung des Verlaufs
  since timestamptz,
  until timestamptz,
  issue_id uuid,
  return_id uuid,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, partner_id, ci_id) REFERENCES configuration_item (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, contact_id) REFERENCES contact (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, issue_id) REFERENCES ci_protocol (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, return_id) REFERENCES ci_protocol (tenant_id, partner_id, id)
);
CREATE UNIQUE INDEX ci_holder_open_idx ON ci_holder (tenant_id, ci_id) WHERE until IS NULL;
CREATE INDEX ci_holder_ci_idx ON ci_holder (tenant_id, partner_id, ci_id);
CREATE INDEX ci_holder_contact_idx ON ci_holder (tenant_id, partner_id, contact_id);
CREATE INDEX ci_holder_issue_idx ON ci_holder (tenant_id, partner_id, issue_id) WHERE issue_id IS NOT NULL;
CREATE INDEX ci_holder_return_idx ON ci_holder (tenant_id, partner_id, return_id) WHERE return_id IS NOT NULL;

-- ── Inventur beim Kunden ──
CREATE TABLE ci_count (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  partner_id uuid NOT NULL,
  -- leer: alle Standorte
  site_id uuid,
  site_name text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'cancelled')),
  closed_at timestamptz,
  closed_by_name text NOT NULL DEFAULT '',
  file bytea,
  sha256 text CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  CHECK ((status = 'closed') = (file IS NOT NULL AND sha256 IS NOT NULL)),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, site_id) REFERENCES site (tenant_id, partner_id, id)
);
-- je Kunde und Standort läuft höchstens eine Inventur
CREATE UNIQUE INDEX ci_count_open_idx ON ci_count (tenant_id, partner_id, site_id) NULLS NOT DISTINCT WHERE status = 'open';
CREATE TABLE ci_count_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  count_id uuid NOT NULL,
  -- leer: Gerät war bisher unbekannt
  ci_id uuid,
  expected boolean NOT NULL,
  -- Stand beim Start oder beim ersten Scan
  number text NOT NULL DEFAULT '',
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  type text NOT NULL,
  serial_number text NOT NULL DEFAULT '',
  inventory_number text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT '',
  site_id uuid,
  site_name text NOT NULL DEFAULT '',
  room text NOT NULL DEFAULT '',
  result text NOT NULL DEFAULT 'open' CHECK (result IN ('open', 'found', 'misplaced', 'missing', 'new')),
  found_site_id uuid,
  found_site_name text NOT NULL DEFAULT '',
  found_room text NOT NULL DEFAULT '' CHECK (length(found_room) <= 100),
  note text NOT NULL DEFAULT '',
  applied boolean NOT NULL DEFAULT false,
  counted_by_name text NOT NULL DEFAULT '',
  counted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  CHECK ((result = 'open') = (counted_at IS NULL)),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, count_id, ci_id),
  FOREIGN KEY (tenant_id, partner_id, count_id) REFERENCES ci_count (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, ci_id) REFERENCES configuration_item (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, site_id) REFERENCES site (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, found_site_id) REFERENCES site (tenant_id, partner_id, id)
);
-- dasselbe unbekannte Gerät wird auch bei gleichzeitigem Scannen nur einmal erfasst
CREATE UNIQUE INDEX ci_count_item_serial_idx ON ci_count_item (tenant_id, count_id, lower(serial_number)) WHERE ci_id IS NULL AND serial_number <> '';
CREATE INDEX ci_count_item_ci_idx ON ci_count_item (tenant_id, partner_id, ci_id);

-- ── Regeln in der Datenbank ──
CREATE FUNCTION record_ci_change() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  protocol uuid := nullif(current_setting('app.ci_protocol', true), '')::uuid;
  who text := coalesce((SELECT display_name FROM app_user WHERE id = current_actor()), 'System');
BEGIN
  IF TG_OP = 'INSERT' OR NEW.status <> OLD.status THEN
    INSERT INTO ci_lifecycle (tenant_id, partner_id, ci_id, from_status, to_status, reason, data_carrier, data_proof, created_by_name)
    VALUES (NEW.tenant_id, NEW.partner_id, NEW.id, CASE WHEN TG_OP = 'INSERT' THEN '' ELSE OLD.status END, NEW.status, coalesce(current_setting('app.ci_reason', true), ''),
      nullif(current_setting('app.ci_carrier', true), ''), coalesce(current_setting('app.ci_proof', true), ''), who);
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
INSERT INTO ci_holder (tenant_id, partner_id, ci_id, contact_id, created_by_name) SELECT tenant_id, partner_id, id, contact_id, 'System' FROM configuration_item WHERE contact_id IS NOT NULL;
CREATE TRIGGER configuration_item_history AFTER INSERT OR UPDATE OF status, contact_id ON configuration_item FOR EACH ROW EXECUTE FUNCTION record_ci_change();

CREATE FUNCTION guard_ci_count() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'open' THEN RAISE EXCEPTION 'Inventur ist abgeschlossen' USING ERRCODE = 'NX261'; END IF;
  IF (NEW.partner_id, NEW.number) IS DISTINCT FROM (OLD.partner_id, OLD.number) OR NEW.site_id IS DISTINCT FROM OLD.site_id THEN RAISE EXCEPTION 'Umfang der Inventur steht fest' USING ERRCODE = 'NX261'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ci_count_guard BEFORE UPDATE ON ci_count FOR EACH ROW EXECUTE FUNCTION guard_ci_count();
CREATE FUNCTION guard_ci_count_item() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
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
CREATE TRIGGER ci_count_item_guard BEFORE INSERT OR UPDATE OR DELETE ON ci_count_item FOR EACH ROW EXECUTE FUNCTION guard_ci_count_item();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ci_count', 'ci_count_item'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['ci_lifecycle', 'ci_protocol_item', 'ci_holder', 'ci_count_item'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['ci_protocol', 'ci_count'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row(''file'', ''signature'')', t, t);
    EXECUTE format('CREATE TRIGGER %I_stamp BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION stamp_creator()', t, t);
  END LOOP;
  -- Kunden lesen Verlauf und Protokolle nur über feste Abfragen des Portals
  FOREACH t IN ARRAY ARRAY['ci_lifecycle', 'ci_protocol', 'ci_protocol_item', 'ci_holder', 'ci_count', 'ci_count_item'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['ci_lifecycle', 'ci_protocol', 'ci_protocol_item'] LOOP
    EXECUTE format('CREATE TRIGGER %I_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t, t);
    EXECUTE format('CREATE TRIGGER %I_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_change()', t, t);
  END LOOP;
END $$;

GRANT SELECT ON ci_lifecycle, ci_holder TO nexora_app;
GRANT SELECT, INSERT ON ci_protocol, ci_protocol_item TO nexora_app;
GRANT SELECT, INSERT, UPDATE ON ci_count, ci_count_item TO nexora_app;

CREATE VIEW ci_count_list WITH (security_invoker = true) AS
  SELECT n.id, n.tenant_id, n.number, n.partner_id, b.name AS partner_name, n.site_name, n.note, n.status, n.created_by_name, n.created_at, n.closed_at, x.total, x.counted, x.deviations
  FROM ci_count n JOIN business_partner b ON b.id = n.partner_id
  CROSS JOIN LATERAL (SELECT count(*)::int AS total, count(*) FILTER (WHERE result <> 'open')::int AS counted, count(*) FILTER (WHERE result IN ('misplaced', 'missing', 'new'))::int AS deviations FROM ci_count_item i WHERE i.count_id = n.id) x;
GRANT SELECT ON ci_count_list TO nexora_app;

-- ── Grundeinstellungen je Mandant; auch beim Anlegen neuer Mandanten aufgerufen ──
CREATE FUNCTION provision_inventory(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES (p_tenant, 'ci_protocol', 'UP-', 100001, 999999), (p_tenant, 'ci_count', 'IV-', 100001, 999999);
$$;
REVOKE EXECUTE ON FUNCTION provision_inventory(uuid) FROM PUBLIC;
SELECT provision_inventory(id) FROM tenant;
