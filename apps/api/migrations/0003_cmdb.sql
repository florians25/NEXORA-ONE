-- CMDB: Geräte und Systeme der Kunden, ihre Abhängigkeiten und die Verknüpfung mit Vorgängen.

CREATE TABLE configuration_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  partner_id uuid NOT NULL,
  site_id uuid,
  contact_id uuid,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  type text NOT NULL CHECK (type IN ('workstation', 'server', 'vm', 'network', 'printer', 'mobile', 'cloud_service', 'domain', 'certificate', 'software', 'service', 'other')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('planned', 'active', 'in_repair', 'retired')),
  manufacturer text NOT NULL DEFAULT '',
  model text NOT NULL DEFAULT '',
  serial_number text NOT NULL DEFAULT '',
  inventory_number text NOT NULL DEFAULT '',
  criticality smallint NOT NULL DEFAULT 2 CHECK (criticality BETWEEN 1 AND 3),
  warranty_until date,
  -- Ablauf von Domains, Zertifikaten und Lizenzen
  expires_on date,
  -- intern, nie für Kunden
  notes text NOT NULL DEFAULT '',
  -- Verweis auf einen Eintrag im Passwort-Tresor, niemals das Geheimnis selbst
  secret_reference text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, site_id) REFERENCES site (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, contact_id) REFERENCES contact (tenant_id, partner_id, id)
);
CREATE INDEX configuration_item_partner_idx ON configuration_item (tenant_id, partner_id, name);
CREATE INDEX configuration_item_site_idx ON configuration_item (tenant_id, partner_id, site_id);
CREATE INDEX configuration_item_contact_idx ON configuration_item (tenant_id, partner_id, contact_id);
CREATE INDEX configuration_item_expiry_idx ON configuration_item (tenant_id, expires_on) WHERE expires_on IS NOT NULL;

-- source <kind> target; beide gehören demselben Kunden
CREATE TABLE ci_relation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  source_id uuid NOT NULL,
  target_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('depends_on', 'runs_on', 'connected_to')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  CHECK (source_id <> target_id),
  UNIQUE (tenant_id, source_id, target_id, kind),
  FOREIGN KEY (tenant_id, partner_id, source_id) REFERENCES configuration_item (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, target_id) REFERENCES configuration_item (tenant_id, partner_id, id)
);
CREATE INDEX ci_relation_source_idx ON ci_relation (tenant_id, partner_id, source_id);
CREATE INDEX ci_relation_target_idx ON ci_relation (tenant_id, partner_id, target_id);

CREATE TABLE task_ci (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  task_id uuid NOT NULL,
  ci_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, task_id, ci_id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, ci_id) REFERENCES configuration_item (tenant_id, partner_id, id)
);
CREATE INDEX task_ci_task_idx ON task_ci (tenant_id, partner_id, task_id);
CREATE INDEX task_ci_ci_idx ON task_ci (tenant_id, partner_id, ci_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['configuration_item','ci_relation','task_ci'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
    EXECUTE format('CREATE POLICY external_read ON %I FOR SELECT USING (tenant_id = current_tenant() AND partner_id = current_partner())', t);
  END LOOP;
END $$;

-- Geräte werden nicht gelöscht, sondern ausgemustert
GRANT SELECT, INSERT, UPDATE ON configuration_item TO nexora_app;
-- UPDATE nur, weil die Zeilensperre vor dem Löschen (FOR UPDATE) das Recht verlangt
GRANT SELECT, INSERT, UPDATE, DELETE ON ci_relation, task_ci TO nexora_app;

-- ── Grundeinstellungen je Mandant; auch beim Anlegen neuer Mandanten aufgerufen ──
CREATE FUNCTION provision_cmdb(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES (p_tenant, 'ci', 'CI-', 100001, 999999);
$$;
REVOKE EXECUTE ON FUNCTION provision_cmdb(uuid) FROM PUBLIC;
SELECT provision_cmdb(id) FROM tenant;

-- Neue Rechte für bestehende Standardrollen
UPDATE role SET permissions = permissions || CASE
    WHEN key IN ('owner', 'service_desk', 'technician', 'dispatcher') THEN '{ci.read,ci.write,ci.internal}'::text[]
    WHEN key IN ('sales', 'purchasing', 'accounting', 'auditor') THEN '{ci.read,ci.internal}'
    WHEN key IN ('customer_admin', 'customer_contact') THEN '{ci.read}'
    ELSE '{}' END;
