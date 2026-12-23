-- Wissensdatenbank und Servicekatalog.
-- Kunden sehen ausschließlich veröffentlichte Fassungen (kb_publication) und für sie freigegebene Leistungen:
-- Entwürfe, Versionen und interne Aufgaben haben keine Regel für externe Benutzer.

CREATE TABLE kb_category (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  description text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);

CREATE TABLE kb_article (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  category_id uuid,
  visibility text NOT NULL DEFAULT 'internal' CHECK (visibility IN ('internal', 'customers', 'selected')),
  -- Stand der Arbeitsfassung; die veröffentlichte Fassung bleibt daneben bestehen
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'review', 'published', 'archived')),
  latest_no integer NOT NULL DEFAULT 1,
  published_no integer,
  review_due date,
  review_note text NOT NULL DEFAULT '',
  created_by uuid DEFAULT current_actor(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, category_id) REFERENCES kb_category (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX kb_article_category_idx ON kb_article (tenant_id, category_id);

CREATE TABLE kb_version (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  article_id uuid NOT NULL,
  no integer NOT NULL CHECK (no > 0),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  summary text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  tags text[] NOT NULL DEFAULT '{}',
  note text NOT NULL DEFAULT '',
  author_id uuid DEFAULT current_actor(),
  author_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, article_id, no),
  FOREIGN KEY (tenant_id, article_id) REFERENCES kb_article (tenant_id, id)
);

CREATE FUNCTION kb_tags_text(text[]) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT coalesce(array_to_string($1, ' '), '') $$;

-- Die für Leser gültige Fassung; hierauf arbeitet die Suche
CREATE TABLE kb_publication (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  category_id uuid,
  visibility text NOT NULL CHECK (visibility IN ('internal', 'customers', 'selected')),
  version_no integer NOT NULL,
  title text NOT NULL,
  summary text NOT NULL,
  body text NOT NULL,
  tags text[] NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  search tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('german'::regconfig, title), 'A') ||
    setweight(to_tsvector('german'::regconfig, kb_tags_text(tags)), 'B') ||
    setweight(to_tsvector('german'::regconfig, summary), 'B') ||
    setweight(to_tsvector('german'::regconfig, body), 'C')) STORED,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, id) REFERENCES kb_article (tenant_id, id),
  FOREIGN KEY (tenant_id, category_id) REFERENCES kb_category (tenant_id, id)
);
CREATE INDEX kb_publication_search_idx ON kb_publication USING gin (search);
CREATE INDEX kb_publication_category_idx ON kb_publication (tenant_id, category_id);

CREATE TABLE kb_audience (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  article_id uuid NOT NULL,
  partner_id uuid NOT NULL,
  UNIQUE (tenant_id, article_id, partner_id),
  FOREIGN KEY (tenant_id, article_id) REFERENCES kb_article (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id)
);

CREATE TABLE kb_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  article_id uuid NOT NULL,
  partner_id uuid,
  user_id uuid NOT NULL,
  helpful boolean NOT NULL,
  comment text NOT NULL DEFAULT '' CHECK (length(comment) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, article_id, user_id),
  FOREIGN KEY (tenant_id, article_id) REFERENCES kb_article (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);

CREATE TABLE task_article (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  task_id uuid NOT NULL,
  article_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, task_id, article_id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, article_id) REFERENCES kb_article (tenant_id, id)
);
CREATE INDEX task_article_task_idx ON task_article (tenant_id, partner_id, task_id);
CREATE INDEX task_article_article_idx ON task_article (tenant_id, article_id);

-- ── Servicekatalog ──
CREATE TABLE catalog_category (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  description text NOT NULL DEFAULT '',
  icon text NOT NULL DEFAULT 'sap-icon://product',
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);

CREATE TABLE catalog_service (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  category_id uuid,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 150),
  summary text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  icon text NOT NULL DEFAULT 'sap-icon://product',
  active boolean NOT NULL DEFAULT false,
  visibility text NOT NULL DEFAULT 'internal' CHECK (visibility IN ('internal', 'customers', 'selected')),
  duration_days integer CHECK (duration_days BETWEEN 0 AND 3650),
  -- unverbindlicher Preishinweis; es wird nichts abgerechnet
  price numeric(12,2) CHECK (price >= 0),
  price_note text NOT NULL DEFAULT '',
  price_public boolean NOT NULL DEFAULT false,
  approval_customer boolean NOT NULL DEFAULT false,
  approval_internal boolean NOT NULL DEFAULT false,
  form jsonb NOT NULL DEFAULT '[]',
  form_version integer NOT NULL DEFAULT 1,
  -- Vorlage der Aufgaben: [{title, description, assigneeId}]
  fulfillment jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  FOREIGN KEY (tenant_id, category_id) REFERENCES catalog_category (tenant_id, id)
);
CREATE INDEX catalog_service_category_idx ON catalog_service (tenant_id, category_id);

CREATE TABLE catalog_audience (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  service_id uuid NOT NULL,
  partner_id uuid NOT NULL,
  UNIQUE (tenant_id, service_id, partner_id),
  FOREIGN KEY (tenant_id, service_id) REFERENCES catalog_service (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id)
);

-- Bestellung zum Ticket (Typ request). Eingaben und Konditionen sind eine unveränderliche Momentaufnahme.
CREATE TABLE catalog_order (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  task_id uuid NOT NULL,
  service_id uuid NOT NULL,
  service_name text NOT NULL,
  form_version integer NOT NULL,
  form jsonb NOT NULL,
  -- [{key, label, type, value, display}]
  answers jsonb NOT NULL,
  price numeric(12,2),
  price_note text NOT NULL DEFAULT '',
  price_public boolean NOT NULL DEFAULT false,
  duration_days integer,
  approval_customer boolean NOT NULL,
  internal_approval text NOT NULL DEFAULT 'none' CHECK (internal_approval IN ('none', 'pending', 'approved', 'rejected')),
  internal_by_name text NOT NULL DEFAULT '',
  internal_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, task_id),
  UNIQUE (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, service_id) REFERENCES catalog_service (tenant_id, id)
);
CREATE INDEX catalog_order_partner_idx ON catalog_order (tenant_id, partner_id, created_at DESC);
CREATE INDEX catalog_order_service_idx ON catalog_order (tenant_id, service_id);

CREATE TABLE fulfillment_task (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  order_id uuid NOT NULL,
  position integer NOT NULL,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  assignee_id uuid,
  done_at timestamptz,
  done_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, order_id, position),
  FOREIGN KEY (tenant_id, partner_id, order_id) REFERENCES catalog_order (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX fulfillment_order_idx ON fulfillment_task (tenant_id, partner_id, order_id);
CREATE INDEX fulfillment_assignee_idx ON fulfillment_task (tenant_id, assignee_id) WHERE done_at IS NULL;
CREATE TRIGGER fulfillment_assignee_insert BEFORE INSERT ON fulfillment_task FOR EACH ROW EXECUTE FUNCTION check_assignee();
CREATE TRIGGER fulfillment_assignee_update BEFORE UPDATE OF assignee_id ON fulfillment_task FOR EACH ROW
  WHEN (NEW.assignee_id IS DISTINCT FROM OLD.assignee_id) EXECUTE FUNCTION check_assignee();

CREATE FUNCTION stamp_kb_version() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  NEW.author_id := current_actor();
  NEW.author_name := coalesce((SELECT display_name FROM app_user WHERE id = current_actor()), 'System');
  RETURN NEW;
END $$;
CREATE TRIGGER kb_version_stamp BEFORE INSERT ON kb_version FOR EACH ROW EXECUTE FUNCTION stamp_kb_version();
CREATE TRIGGER kb_version_immutable BEFORE UPDATE OR DELETE ON kb_version FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER kb_version_no_truncate BEFORE TRUNCATE ON kb_version FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- An einer Bestellung ändert sich nur die interne Genehmigung.
CREATE FUNCTION freeze_order() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF to_jsonb(NEW) - ARRAY['internal_approval','internal_by_name','internal_at','updated_at','version']
     IS DISTINCT FROM to_jsonb(OLD) - ARRAY['internal_approval','internal_by_name','internal_at','updated_at','version'] THEN
    RAISE EXCEPTION 'order is immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER catalog_order_frozen BEFORE UPDATE ON catalog_order FOR EACH ROW EXECUTE FUNCTION freeze_order();

-- Solange die interne Genehmigung offen ist, wird am Vorgang nicht gearbeitet.
CREATE FUNCTION require_internal_approval() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM catalog_order WHERE tenant_id = NEW.tenant_id AND task_id = NEW.id AND internal_approval = 'pending') THEN
    RAISE EXCEPTION 'internal approval pending' USING ERRCODE = 'NX001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER task_internal_approval BEFORE UPDATE OF status ON task FOR EACH ROW
  WHEN (NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('approval', 'in_progress', 'waiting', 'resolved', 'closed'))
  EXECUTE FUNCTION require_internal_approval();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['kb_category','kb_article','kb_feedback','catalog_category','catalog_service','catalog_order','fulfillment_task'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['kb_category','kb_article','kb_audience','kb_feedback','task_article','catalog_category','catalog_service','catalog_audience','catalog_order','fulfillment_task'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['kb_category','kb_article','kb_version','kb_publication','kb_audience','kb_feedback','task_article',
                           'catalog_category','catalog_service','catalog_audience','catalog_order','fulfillment_task'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
END $$;
-- Texte stehen in den Versionen; das Protokoll hält nur fest, wer wann was geändert hat
CREATE TRIGGER kb_version_audit AFTER INSERT ON kb_version FOR EACH ROW EXECUTE FUNCTION audit_row('body', 'article_id');
CREATE TRIGGER kb_publication_audit AFTER INSERT OR UPDATE OR DELETE ON kb_publication FOR EACH ROW EXECUTE FUNCTION audit_row('body', 'search');

-- Externe: nur Veröffentlichtes und Freigegebenes
CREATE POLICY external_read ON kb_audience FOR SELECT USING (tenant_id = current_tenant() AND partner_id = current_partner());
CREATE POLICY external_read ON kb_publication FOR SELECT USING (tenant_id = current_tenant() AND current_partner() IS NOT NULL AND (
  visibility = 'customers' OR (visibility = 'selected' AND EXISTS (SELECT 1 FROM kb_audience a WHERE a.article_id = kb_publication.id AND a.partner_id = current_partner()))));
CREATE POLICY external_read ON kb_category FOR SELECT USING (tenant_id = current_tenant() AND current_partner() IS NOT NULL
  AND EXISTS (SELECT 1 FROM kb_publication p WHERE p.category_id = kb_category.id));
CREATE POLICY external_read ON task_article FOR SELECT USING (tenant_id = current_tenant() AND partner_id = current_partner()
  AND EXISTS (SELECT 1 FROM kb_publication p WHERE p.id = task_article.article_id));
CREATE POLICY external_read ON kb_feedback FOR SELECT USING (tenant_id = current_tenant() AND partner_id = current_partner() AND user_id = current_actor());
CREATE POLICY external_create ON kb_feedback FOR INSERT WITH CHECK (tenant_id = current_tenant() AND partner_id = current_partner() AND user_id = current_actor()
  AND EXISTS (SELECT 1 FROM kb_publication p WHERE p.id = kb_feedback.article_id));
CREATE POLICY external_change ON kb_feedback FOR UPDATE USING (tenant_id = current_tenant() AND partner_id = current_partner() AND user_id = current_actor());

CREATE POLICY external_read ON catalog_audience FOR SELECT USING (tenant_id = current_tenant() AND partner_id = current_partner());
CREATE POLICY external_read ON catalog_service FOR SELECT USING (tenant_id = current_tenant() AND current_partner() IS NOT NULL AND active AND (
  visibility = 'customers' OR (visibility = 'selected' AND EXISTS (SELECT 1 FROM catalog_audience a WHERE a.service_id = catalog_service.id AND a.partner_id = current_partner()))));
CREATE POLICY external_read ON catalog_category FOR SELECT USING (tenant_id = current_tenant() AND current_partner() IS NOT NULL
  AND EXISTS (SELECT 1 FROM catalog_service s WHERE s.category_id = catalog_category.id));
CREATE POLICY external_read ON catalog_order FOR SELECT USING (tenant_id = current_tenant() AND partner_id = current_partner());

GRANT SELECT, INSERT, UPDATE ON kb_category, kb_article, kb_feedback, catalog_category, catalog_service, catalog_order, fulfillment_task TO nexora_app;
GRANT SELECT, INSERT ON kb_version TO nexora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON kb_publication, kb_audience, task_article, catalog_audience TO nexora_app;

-- ── Grundeinstellungen je Mandant ──
CREATE FUNCTION provision_knowledge(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES (p_tenant, 'kb', 'KB-', 100001, 999999);
  INSERT INTO kb_category (tenant_id, name) SELECT p_tenant, unnest(ARRAY['Anleitungen', 'Häufige Fragen', 'Störungen und Lösungen', 'Intern']);
  INSERT INTO catalog_category (tenant_id, name, icon, position) VALUES
    (p_tenant, 'Arbeitsplatz', 'sap-icon://laptop', 1), (p_tenant, 'Zugänge und Rechte', 'sap-icon://key', 2), (p_tenant, 'Netzwerk und Server', 'sap-icon://it-host', 3);
$$;
REVOKE EXECUTE ON FUNCTION provision_knowledge(uuid) FROM PUBLIC;
SELECT provision_knowledge(id) FROM tenant;

UPDATE role SET permissions = permissions || CASE
    WHEN key IN ('owner', 'service_desk') THEN '{knowledge.read,knowledge.write,knowledge.publish,catalog.read,catalog.order,catalog.manage}'::text[]
    WHEN key IN ('technician', 'dispatcher') THEN '{knowledge.read,knowledge.write,catalog.read,catalog.order}'
    WHEN key = 'sales' THEN '{knowledge.read,catalog.read,catalog.order}'
    WHEN key IN ('purchasing', 'accounting', 'auditor') THEN '{knowledge.read,catalog.read}'
    WHEN key IN ('customer_admin', 'customer_contact') THEN '{knowledge.read,catalog.read,catalog.order}'
    ELSE '{}' END;
