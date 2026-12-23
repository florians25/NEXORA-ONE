-- Vertrieb: Stücklisten, Preise, Leads, Verkaufschancen, Aktivitäten, Angebotsfassungen, Annahme, Auftragsfortschritt und Übergabe an den Fakturavorrat.

-- ── Artikel ──
-- Bestandteile eines Bundles; Bundles in Bundles sind ausgeschlossen, damit die Auflösung endlich und eindeutig bleibt
CREATE TABLE product_component (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  bundle_id uuid NOT NULL,
  product_id uuid NOT NULL,
  position integer NOT NULL DEFAULT 1 CHECK (position > 0),
  quantity numeric(14,3) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, bundle_id, product_id),
  CHECK (bundle_id <> product_id),
  FOREIGN KEY (tenant_id, bundle_id) REFERENCES product (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id)
);
CREATE INDEX product_component_part_idx ON product_component (tenant_id, product_id);
CREATE FUNCTION check_component() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Sperren verhindern, dass sich die Art gleichzeitig ändert
  IF (SELECT kind FROM product WHERE id = NEW.bundle_id AND tenant_id = NEW.tenant_id FOR SHARE) <> 'bundle'
     OR (SELECT kind FROM product WHERE id = NEW.product_id AND tenant_id = NEW.tenant_id FOR SHARE) = 'bundle' THEN
    RAISE EXCEPTION 'component needs a bundle and a simple product' USING ERRCODE = 'NX105';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER product_component_check BEFORE INSERT OR UPDATE ON product_component FOR EACH ROW EXECUTE FUNCTION check_component();
CREATE FUNCTION check_product_kind() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.kind = 'bundle' AND EXISTS (SELECT 1 FROM product_component WHERE bundle_id = OLD.id AND tenant_id = OLD.tenant_id))
     OR (NEW.kind = 'bundle' AND EXISTS (SELECT 1 FROM product_component WHERE product_id = OLD.id AND tenant_id = OLD.tenant_id)) THEN
    RAISE EXCEPTION 'product is part of a bundle definition' USING ERRCODE = 'NX105';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER product_kind_check BEFORE UPDATE OF kind ON product FOR EACH ROW WHEN (NEW.kind IS DISTINCT FROM OLD.kind) EXECUTE FUNCTION check_product_kind();

-- Übernommene Dateien: dieselbe Preisliste wird nicht zweimal eingelesen
CREATE TABLE product_import (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  file_name text NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  total_rows integer NOT NULL,
  created_rows integer NOT NULL,
  updated_rows integer NOT NULL,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, sha256)
);
CREATE TRIGGER product_import_stamp BEFORE INSERT ON product_import FOR EACH ROW EXECUTE FUNCTION stamp_creator();

-- ── Preise ──
CREATE TABLE price_list (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  note text NOT NULL DEFAULT '',
  -- gilt für alle Kunden ohne eigene Liste
  is_default boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  valid_from date,
  valid_to date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  CHECK (valid_to >= valid_from)
);
CREATE UNIQUE INDEX price_list_one_default ON price_list (tenant_id) WHERE is_default;

-- Ein Eintrag gehört entweder zu einer Preisliste oder zu genau einem Kunden
CREATE TABLE product_price (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  product_id uuid NOT NULL,
  price_list_id uuid,
  partner_id uuid,
  min_quantity numeric(14,3) NOT NULL DEFAULT 0 CHECK (min_quantity >= 0),
  unit_price numeric(14,4) CHECK (unit_price >= 0),
  discount_percent numeric(5,2) CHECK (discount_percent BETWEEN 0 AND 100),
  valid_from date,
  valid_to date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE NULLS NOT DISTINCT (tenant_id, product_id, price_list_id, partner_id, min_quantity, valid_from),
  CHECK (num_nonnulls(price_list_id, partner_id) = 1),
  CHECK (num_nonnulls(unit_price, discount_percent) = 1),
  CHECK (valid_to >= valid_from),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
  FOREIGN KEY (tenant_id, price_list_id) REFERENCES price_list (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id)
);
CREATE INDEX product_price_list_idx ON product_price (tenant_id, price_list_id);
CREATE INDEX product_price_partner_idx ON product_price (tenant_id, partner_id);

-- ── CRM ──
CREATE TABLE customer_segment (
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
CREATE TABLE partner_segment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  segment_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, segment_id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, segment_id) REFERENCES customer_segment (tenant_id, id)
);
CREATE INDEX partner_segment_segment_idx ON partner_segment (tenant_id, segment_id);

-- Vertriebliche Konditionen je Kunde, getrennt vom Stammsatz und nie für Kunden sichtbar
CREATE TABLE partner_sales (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  price_list_id uuid,
  discount_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
  owner_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, price_list_id) REFERENCES price_list (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX partner_sales_list_idx ON partner_sales (tenant_id, price_list_id);
CREATE INDEX partner_sales_owner_idx ON partner_sales (tenant_id, owner_id);

CREATE TABLE pipeline_stage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
  position integer NOT NULL CHECK (position > 0),
  probability integer NOT NULL CHECK (probability BETWEEN 0 AND 100),
  kind text NOT NULL DEFAULT 'open' CHECK (kind IN ('open', 'won', 'lost')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);
-- Genau eine Phase für gewonnen und eine für verloren
CREATE UNIQUE INDEX pipeline_stage_one_end ON pipeline_stage (tenant_id, kind) WHERE kind <> 'open';

CREATE TABLE opportunity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  partner_id uuid NOT NULL,
  contact_id uuid,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  stage_id uuid NOT NULL,
  probability integer NOT NULL CHECK (probability BETWEEN 0 AND 100),
  expected_value numeric(14,2) NOT NULL DEFAULT 0 CHECK (expected_value >= 0),
  expected_on date,
  owner_id uuid,
  source text NOT NULL DEFAULT 'other' CHECK (source IN ('website', 'phone', 'email', 'referral', 'event', 'campaign', 'other')),
  lost_reason text CHECK (lost_reason IN ('price', 'competitor', 'no_budget', 'no_need', 'timing', 'no_answer', 'other')),
  lost_note text NOT NULL DEFAULT '',
  stage_since timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, contact_id) REFERENCES contact (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, stage_id) REFERENCES pipeline_stage (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX opportunity_stage_idx ON opportunity (tenant_id, stage_id);
CREATE INDEX opportunity_contact_idx ON opportunity (tenant_id, partner_id, contact_id);
CREATE INDEX opportunity_owner_idx ON opportunity (tenant_id, owner_id) WHERE closed_at IS NULL;
CREATE TRIGGER opportunity_stamp BEFORE INSERT ON opportunity FOR EACH ROW EXECUTE FUNCTION stamp_creator();

-- Noch kein Geschäftspartner: Anfragen und Kontakte vor der Qualifizierung
CREATE TABLE sales_lead (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  company text NOT NULL DEFAULT '',
  first_name text NOT NULL DEFAULT '',
  last_name text NOT NULL DEFAULT '',
  job_title text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  website text NOT NULL DEFAULT '',
  city text NOT NULL DEFAULT '',
  source text NOT NULL DEFAULT 'other' CHECK (source IN ('website', 'phone', 'email', 'referral', 'event', 'campaign', 'other')),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'qualified', 'converted', 'lost')),
  need text NOT NULL DEFAULT '',
  expected_value numeric(14,2) CHECK (expected_value >= 0),
  lost_reason text CHECK (lost_reason IN ('price', 'competitor', 'no_budget', 'no_need', 'timing', 'no_answer', 'other')),
  owner_id uuid,
  partner_id uuid,
  opportunity_id uuid,
  converted_at timestamptz,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK (length(trim(company)) > 0 OR length(trim(last_name)) > 0),
  CHECK ((status = 'converted') = (converted_at IS NOT NULL)),
  CHECK (status <> 'converted' OR partner_id IS NOT NULL),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, opportunity_id) REFERENCES opportunity (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX sales_lead_status_idx ON sales_lead (tenant_id, status, created_at DESC);
CREATE INDEX sales_lead_partner_idx ON sales_lead (tenant_id, partner_id, opportunity_id);
CREATE INDEX sales_lead_owner_idx ON sales_lead (tenant_id, owner_id);
CREATE TRIGGER sales_lead_stamp BEFORE INSERT ON sales_lead FOR EACH ROW EXECUTE FUNCTION stamp_creator();
-- Ein übernommener Lead ist abgeschlossen; Änderungen gehören danach in Partner und Chance
CREATE FUNCTION lock_converted_lead() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'lead is converted' USING ERRCODE = 'NX101'; END $$;
CREATE TRIGGER sales_lead_locked BEFORE UPDATE OR DELETE ON sales_lead FOR EACH ROW WHEN (OLD.status = 'converted') EXECUTE FUNCTION lock_converted_lead();

-- ── Verkaufsbelege: Ergänzungen ──
ALTER TABLE sales_document
  ADD COLUMN opportunity_id uuid,
  ADD COLUMN sent_at timestamptz,
  ADD COLUMN decided_at timestamptz,
  -- Nachfassen: Wiedervorlage zum Angebot
  ADD COLUMN follow_up_on date,
  ADD COLUMN status_note text NOT NULL DEFAULT '',
  ADD FOREIGN KEY (tenant_id, partner_id, opportunity_id) REFERENCES opportunity (tenant_id, partner_id, id);
CREATE INDEX sales_document_opportunity_idx ON sales_document (tenant_id, partner_id, opportunity_id);
CREATE INDEX sales_document_root_idx ON sales_document (tenant_id, partner_id, root_id);
CREATE INDEX sales_document_contact_idx ON sales_document (tenant_id, partner_id, contact_id);
CREATE INDEX sales_document_owner_idx ON sales_document (tenant_id, owner_id);
CREATE TRIGGER sales_document_stamp BEFORE INSERT ON sales_document FOR EACH ROW EXECUTE FUNCTION stamp_creator();
ALTER TABLE sales_item
  -- Herkunft des Preises zum Zeitpunkt der Übernahme, z. B. "customer", "list:Stammkunden", "manual"
  ADD COLUMN price_source text NOT NULL DEFAULT '',
  -- Name des Bundles, aus dem die Position aufgelöst wurde
  ADD COLUMN bundle_name text NOT NULL DEFAULT '';

CREATE TABLE crm_activity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  kind text NOT NULL CHECK (kind IN ('call', 'meeting', 'task', 'note', 'email')),
  subject text NOT NULL CHECK (length(trim(subject)) BETWEEN 1 AND 200),
  body text NOT NULL DEFAULT '',
  partner_id uuid,
  contact_id uuid,
  lead_id uuid,
  opportunity_id uuid,
  document_id uuid,
  owner_id uuid,
  -- Wiedervorlage; ohne Frist ist es ein reiner Eintrag im Verlauf
  due_at timestamptz,
  done_at timestamptz,
  result text NOT NULL DEFAULT '',
  -- Erinnerung bereits verschickt
  reminded_at timestamptz,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (num_nonnulls(partner_id, lead_id) >= 1),
  CHECK (partner_id IS NOT NULL OR num_nonnulls(contact_id, opportunity_id, document_id) = 0),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, contact_id) REFERENCES contact (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, lead_id) REFERENCES sales_lead (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, opportunity_id) REFERENCES opportunity (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, document_id) REFERENCES sales_document (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX crm_activity_partner_idx ON crm_activity (tenant_id, partner_id, created_at DESC);
CREATE INDEX crm_activity_contact_idx ON crm_activity (tenant_id, partner_id, contact_id);
CREATE INDEX crm_activity_opportunity_idx ON crm_activity (tenant_id, partner_id, opportunity_id);
CREATE INDEX crm_activity_document_idx ON crm_activity (tenant_id, partner_id, document_id);
CREATE INDEX crm_activity_lead_idx ON crm_activity (tenant_id, lead_id);
CREATE INDEX crm_activity_due_idx ON crm_activity (tenant_id, owner_id, due_at) WHERE done_at IS NULL AND due_at IS NOT NULL;
CREATE TRIGGER crm_activity_stamp BEFORE INSERT ON crm_activity FOR EACH ROW EXECUTE FUNCTION stamp_creator();

-- ── Festgeschriebene PDF: genau dieses Dokument wurde versendet und angenommen ──
CREATE TABLE sales_file (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  document_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('quote', 'confirmation')),
  number text NOT NULL,
  -- fortlaufend je Beleg und Art
  sequence integer NOT NULL CHECK (sequence > 0),
  file bytea NOT NULL,
  size integer NOT NULL CHECK (size > 0),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, id),
  UNIQUE (tenant_id, partner_id, document_id, id),
  UNIQUE (tenant_id, document_id, kind, sequence),
  FOREIGN KEY (tenant_id, partner_id, document_id) REFERENCES sales_document (tenant_id, partner_id, id)
);
CREATE TRIGGER sales_file_stamp BEFORE INSERT ON sales_file FOR EACH ROW EXECUTE FUNCTION stamp_creator();

CREATE TABLE quote_decision (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  document_id uuid NOT NULL,
  file_id uuid NOT NULL,
  revision integer NOT NULL,
  sha256 text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('accept', 'reject')),
  -- Name der entscheidenden Person, wie angegeben
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  note text NOT NULL DEFAULT '',
  -- gewählte optionale Positionen
  selected_items uuid[] NOT NULL DEFAULT '{}',
  net_total numeric(14,2) NOT NULL,
  -- portal: Kunde selbst; sonst vom Team nach Anruf, E-Mail oder Schriftstück erfasst
  channel text NOT NULL CHECK (channel IN ('portal', 'phone', 'email', 'letter', 'on_site')),
  created_by uuid DEFAULT current_actor(),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- eine Entscheidung je Fassung
  UNIQUE (tenant_id, document_id),
  FOREIGN KEY (tenant_id, partner_id, document_id) REFERENCES sales_document (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, document_id, file_id) REFERENCES sales_file (tenant_id, partner_id, document_id, id)
);
CREATE TRIGGER quote_decision_stamp BEFORE INSERT ON quote_decision FOR EACH ROW EXECUTE FUNCTION stamp_creator();
-- Prüfsumme und Fassung stammen aus dem Dokument, nie vom Aufrufer
CREATE FUNCTION stamp_decision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  SELECT f.sha256, d.revision INTO STRICT NEW.sha256, NEW.revision FROM sales_file f JOIN sales_document d ON d.id = f.document_id WHERE f.id = NEW.file_id AND f.tenant_id = NEW.tenant_id AND f.kind = 'quote';
  RETURN NEW;
END $$;
CREATE TRIGGER quote_decision_file BEFORE INSERT ON quote_decision FOR EACH ROW EXECUTE FUNCTION stamp_decision();

-- ── Übergabe an den Fakturavorrat: Teile und Schluss, nie über 100 % ──
ALTER TABLE sales_item ADD UNIQUE (tenant_id, partner_id, document_id, id);
CREATE TABLE sales_transfer (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  document_id uuid NOT NULL,
  item_id uuid NOT NULL,
  -- genau eines von beiden: Menge der Position oder Anteil am Festpreis
  quantity numeric(14,3) CHECK (quantity > 0),
  percent numeric(5,2) CHECK (percent > 0 AND percent <= 100),
  net_amount numeric(14,2) NOT NULL,
  service_from date NOT NULL,
  service_to date NOT NULL,
  billable_id uuid,
  withdrawn_at timestamptz,
  withdrawn_by_name text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (num_nonnulls(quantity, percent) = 1),
  CHECK (service_to >= service_from),
  FOREIGN KEY (tenant_id, partner_id, document_id, item_id) REFERENCES sales_item (tenant_id, partner_id, document_id, id),
  FOREIGN KEY (tenant_id, partner_id, billable_id) REFERENCES billable_item (tenant_id, partner_id, id)
);
CREATE INDEX sales_transfer_item_idx ON sales_transfer (tenant_id, partner_id, document_id, item_id);
CREATE INDEX sales_transfer_billable_idx ON sales_transfer (tenant_id, partner_id, billable_id);
CREATE TRIGGER sales_transfer_stamp BEFORE INSERT ON sales_transfer FOR EACH ROW EXECUTE FUNCTION stamp_creator();

-- Fortschritt je Position, immer aus Belegfluss und Übergaben berechnet
CREATE VIEW sales_item_progress WITH (security_invoker = true) AS
  SELECT i.id, i.tenant_id, i.document_id,
    (SELECT coalesce(sum(f.quantity), 0) FROM document_flow f JOIN sales_document d ON d.id = f.to_id AND d.tenant_id = f.tenant_id
      WHERE f.tenant_id = i.tenant_id AND f.from_type = 'quote' AND f.from_id = i.document_id AND f.from_item_id = i.id AND f.to_type = 'order' AND d.status <> 'cancelled') AS ordered,
    (SELECT coalesce(sum(f.quantity), 0) FROM document_flow f JOIN service_order s ON s.id = f.to_id AND s.tenant_id = f.tenant_id
      WHERE f.tenant_id = i.tenant_id AND f.from_type = 'order' AND f.from_id = i.document_id AND f.from_item_id = i.id AND f.to_type = 'service_order' AND s.status <> 'cancelled') AS scheduled,
    (SELECT coalesce(sum(f.quantity), 0) FROM document_flow f
      WHERE f.tenant_id = i.tenant_id AND f.from_type = 'order' AND f.from_id = i.document_id AND f.from_item_id = i.id AND f.to_type = 'delivery') AS delivered,
    coalesce(t.quantity, 0) AS billed_quantity, coalesce(t.percent, 0) AS billed_percent, coalesce(t.amount, 0) AS billed_amount
  FROM sales_item i LEFT JOIN LATERAL (
    SELECT sum(x.quantity) AS quantity, sum(x.percent) AS percent, sum(x.net_amount) AS amount FROM sales_transfer x
    WHERE x.tenant_id = i.tenant_id AND x.partner_id = i.partner_id AND x.document_id = i.document_id AND x.item_id = i.id AND x.withdrawn_at IS NULL) t ON true;

-- ── Regeln, die auch neben der Anwendung gelten ──
-- NX101 Beleg gesperrt · NX102 Menge oder Anteil überschritten · NX103 Statuswechsel · NX104 Lagerartikel · NX105 Stückliste
CREATE FUNCTION guard_sales_document() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  -- jederzeit änderbar: Organisation und Nachverfolgung, nicht der Inhalt
  loose text[] := ARRAY['status', 'status_note', 'internal_note', 'owner_id', 'follow_up_on', 'opportunity_id', 'sent_at', 'decided_at', 'updated_at', 'version'];
  editable boolean := CASE OLD.kind WHEN 'quote' THEN OLD.status = 'draft' ELSE OLD.status = 'open' END;
BEGIN
  IF (NEW.kind, NEW.number, NEW.revision, NEW.root_id, NEW.partner_id) IS DISTINCT FROM (OLD.kind, OLD.number, OLD.revision, OLD.root_id, OLD.partner_id) THEN
    RAISE EXCEPTION 'identity of a sales document is fixed' USING ERRCODE = 'NX101';
  END IF;
  -- Mit der Annahme ändert sich die Summe um die gewählten optionalen Positionen
  IF OLD.kind = 'quote' AND OLD.status = 'sent' AND NEW.status = 'accepted' THEN loose := loose || 'net_total'::text; END IF;
  IF NOT editable AND to_jsonb(NEW) - loose IS DISTINCT FROM to_jsonb(OLD) - loose THEN
    RAISE EXCEPTION 'sales document is locked' USING ERRCODE = 'NX101';
  END IF;
  IF OLD.kind = 'order' AND NEW.discount_percent <> OLD.discount_percent
     AND EXISTS (SELECT 1 FROM sales_transfer WHERE tenant_id = OLD.tenant_id AND partner_id = OLD.partner_id AND document_id = OLD.id AND withdrawn_at IS NULL) THEN
    RAISE EXCEPTION 'discount is fixed after billing started' USING ERRCODE = 'NX101';
  END IF;
  IF NEW.status <> OLD.status AND NOT (CASE OLD.kind
      WHEN 'quote' THEN CASE OLD.status WHEN 'draft' THEN NEW.status = 'sent' WHEN 'sent' THEN NEW.status IN ('accepted', 'rejected', 'expired', 'superseded')
                                        WHEN 'expired' THEN NEW.status = 'superseded' WHEN 'rejected' THEN NEW.status = 'superseded' ELSE false END
      ELSE CASE OLD.status WHEN 'open' THEN NEW.status IN ('completed', 'cancelled') WHEN 'completed' THEN NEW.status = 'open' ELSE false END END) THEN
    RAISE EXCEPTION 'invalid transition % -> %', OLD.status, NEW.status USING ERRCODE = 'NX103';
  END IF;
  IF OLD.kind = 'order' AND NEW.status = 'cancelled' AND OLD.status <> 'cancelled'
     AND EXISTS (SELECT 1 FROM sales_item_progress p WHERE p.document_id = OLD.id AND p.tenant_id = OLD.tenant_id AND (p.scheduled > 0 OR p.delivered > 0 OR p.billed_amount > 0 OR p.billed_quantity > 0 OR p.billed_percent > 0)) THEN
    RAISE EXCEPTION 'order has successors' USING ERRCODE = 'NX103';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sales_document_guard BEFORE UPDATE ON sales_document FOR EACH ROW EXECUTE FUNCTION guard_sales_document();
-- Nur ein nie versendeter Entwurf darf verschwinden
CREATE FUNCTION guard_sales_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.kind <> 'quote' OR OLD.status <> 'draft' THEN RAISE EXCEPTION 'only drafts can be deleted' USING ERRCODE = 'NX101'; END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER sales_document_delete BEFORE DELETE ON sales_document FOR EACH ROW EXECUTE FUNCTION guard_sales_delete();

CREATE FUNCTION guard_sales_item() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  d record;
  p record;
BEGIN
  -- Teilt sich die Sperre mit gleichzeitigen Änderungen, schließt aber einen Statuswechsel aus
  SELECT kind, status INTO d FROM sales_document WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.document_id ELSE NEW.document_id END FOR SHARE;
  IF TG_OP = 'UPDATE' AND NEW.document_id <> OLD.document_id THEN RAISE EXCEPTION 'item belongs to its document' USING ERRCODE = 'NX101'; END IF;
  IF d.kind = 'quote' AND d.status <> 'draft' THEN
    IF NOT (TG_OP = 'UPDATE' AND d.status = 'sent' AND to_jsonb(NEW) - ARRAY['selected', 'updated_at', 'version'] = to_jsonb(OLD) - ARRAY['selected', 'updated_at', 'version']) THEN
      RAISE EXCEPTION 'quote is locked' USING ERRCODE = 'NX101';
    END IF;
  ELSIF d.kind = 'order' THEN
    IF d.status <> 'open' THEN RAISE EXCEPTION 'order is locked' USING ERRCODE = 'NX101'; END IF;
    IF TG_OP <> 'INSERT' THEN
      SELECT * INTO p FROM sales_item_progress WHERE id = OLD.id;
      IF TG_OP = 'DELETE' AND (p.scheduled > 0 OR p.delivered > 0 OR p.billed_quantity > 0 OR p.billed_percent > 0) THEN RAISE EXCEPTION 'item has successors' USING ERRCODE = 'NX101'; END IF;
      IF TG_OP = 'UPDATE' THEN
        IF NEW.quantity < greatest(p.scheduled, p.delivered, p.billed_quantity) OR (p.billed_percent > 0 AND NEW.quantity <> OLD.quantity) THEN
          RAISE EXCEPTION 'quantity is already used' USING ERRCODE = 'NX102';
        END IF;
        IF (p.billed_quantity > 0 OR p.billed_percent > 0) AND (NEW.unit_price, NEW.discount_percent, NEW.tax_class, NEW.product_id) IS DISTINCT FROM (OLD.unit_price, OLD.discount_percent, OLD.tax_class, OLD.product_id) THEN
          RAISE EXCEPTION 'price is fixed after billing started' USING ERRCODE = 'NX101';
        END IF;
      END IF;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sales_item_guard BEFORE INSERT OR UPDATE OR DELETE ON sales_item FOR EACH ROW EXECUTE FUNCTION guard_sales_item();

-- Die Zeilensperre auf der Angebotsposition reiht gleichzeitige Beauftragungen auf
CREATE FUNCTION guard_quote_flow() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE available numeric;
BEGIN
  SELECT quantity INTO available FROM sales_item WHERE id = NEW.from_item_id AND document_id = NEW.from_id AND tenant_id = NEW.tenant_id FOR UPDATE;
  IF available IS NULL OR coalesce(NEW.quantity, 0) <= 0 OR (SELECT ordered FROM sales_item_progress WHERE id = NEW.from_item_id) + NEW.quantity > available THEN
    RAISE EXCEPTION 'quantity exceeds quote' USING ERRCODE = 'NX102';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER document_flow_quote BEFORE INSERT ON document_flow FOR EACH ROW WHEN (NEW.from_type = 'quote' AND NEW.to_type = 'order' AND NEW.from_item_id IS NOT NULL) EXECUTE FUNCTION guard_quote_flow();

CREATE FUNCTION guard_transfer() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  i record;
  p record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.withdrawn_at IS NOT NULL OR to_jsonb(NEW) - ARRAY['billable_id', 'withdrawn_at', 'withdrawn_by_name', 'updated_at', 'version'] <> to_jsonb(OLD) - ARRAY['billable_id', 'withdrawn_at', 'withdrawn_by_name', 'updated_at', 'version']
       OR (OLD.billable_id IS NOT NULL AND NEW.billable_id IS DISTINCT FROM OLD.billable_id) THEN
      RAISE EXCEPTION 'transfer is fixed' USING ERRCODE = 'NX101';
    END IF;
    RETURN NEW;
  END IF;
  SELECT x.quantity, x.kind, x.optional AND NOT x.selected AS unused, d.kind AS document_kind, d.status, coalesce(a.stocked, false) AS stocked INTO i
    FROM sales_item x JOIN sales_document d ON d.id = x.document_id LEFT JOIN product a ON a.id = x.product_id WHERE x.id = NEW.item_id AND x.tenant_id = NEW.tenant_id FOR UPDATE OF x;
  IF i.document_kind IS DISTINCT FROM 'order' OR i.status <> 'open' OR i.kind <> 'item' OR i.unused THEN RAISE EXCEPTION 'item is not billable' USING ERRCODE = 'NX101'; END IF;
  -- Lagerartikel rechnet das Lager mit der Lieferung ab, sonst entstünde die Forderung doppelt
  IF i.stocked THEN RAISE EXCEPTION 'stocked goods are billed on delivery' USING ERRCODE = 'NX104'; END IF;
  SELECT * INTO p FROM sales_item_progress WHERE id = NEW.item_id;
  IF (NEW.quantity IS NOT NULL AND (p.billed_percent > 0 OR p.billed_quantity + NEW.quantity > i.quantity))
     OR (NEW.percent IS NOT NULL AND (p.billed_quantity > 0 OR p.billed_percent + NEW.percent > 100)) THEN
    RAISE EXCEPTION 'more than ordered' USING ERRCODE = 'NX102';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sales_transfer_guard BEFORE INSERT OR UPDATE ON sales_transfer FOR EACH ROW EXECUTE FUNCTION guard_transfer();

-- ── Versand: PDF als Anlage der ausgehenden Nachricht ──
ALTER TABLE mail_outbound ADD COLUMN sales_file_id uuid, ADD FOREIGN KEY (tenant_id, partner_id, sales_file_id) REFERENCES sales_file (tenant_id, partner_id, id),
  ADD CHECK (sales_file_id IS NULL OR partner_id IS NOT NULL);
CREATE INDEX mail_outbound_sales_idx ON mail_outbound (tenant_id, partner_id, sales_file_id);

-- ── Zeitgesteuert: abgelaufene Angebote und fällige Wiedervorlagen ──
CREATE FUNCTION schedule_sales_jobs() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO job (tenant_id, kind, key, max_attempts)
    SELECT t.id, 'sales.due', 'sales.due', 3 FROM tenant t
     WHERE EXISTS (SELECT 1 FROM sales_document d WHERE d.tenant_id = t.id AND d.kind = 'quote' AND d.status = 'sent' AND d.valid_until < (now() AT TIME ZONE t.time_zone)::date)
        OR EXISTS (SELECT 1 FROM crm_activity a WHERE a.tenant_id = t.id AND a.done_at IS NULL AND a.reminded_at IS NULL AND a.due_at <= now() AND a.owner_id IS NOT NULL)
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0 WHERE job.status IN ('done', 'failed', 'discarded');
$$;
REVOKE EXECUTE ON FUNCTION schedule_sales_jobs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION schedule_sales_jobs() TO nexora_app;

-- ── Schutz: alles intern; Kunden erhalten ausschließlich die REST-Antworten mit fester Spaltenliste ──
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['product_component','price_list','product_price','customer_segment','partner_sales','pipeline_stage','opportunity','sales_lead','crm_activity','sales_transfer'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['product_component','price_list','product_price','customer_segment','partner_segment','partner_sales','pipeline_stage','opportunity','sales_lead','sales_transfer','product_import','quote_decision'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['product_component','price_list','product_price','customer_segment','partner_segment','partner_sales','pipeline_stage','opportunity','sales_lead','crm_activity','sales_transfer',
    'product_import','sales_file','quote_decision'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['product_import','sales_file','quote_decision'] LOOP
    EXECUTE format('CREATE TRIGGER %I_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t, t);
    EXECUTE format('CREATE TRIGGER %I_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_change()', t, t);
  END LOOP;
END $$;
-- Freitext und Datei bleiben außerhalb des Protokolls
CREATE TRIGGER crm_activity_audit AFTER INSERT OR UPDATE OR DELETE ON crm_activity FOR EACH ROW EXECUTE FUNCTION audit_row('body', 'result', 'reminded_at');
CREATE TRIGGER sales_file_audit AFTER INSERT ON sales_file FOR EACH ROW EXECUTE FUNCTION audit_row('file');

GRANT SELECT, INSERT, UPDATE, DELETE ON product_component, price_list, product_price, customer_segment, pipeline_stage, crm_activity TO nexora_app;
GRANT SELECT, INSERT, DELETE ON partner_segment TO nexora_app;
GRANT SELECT, INSERT, UPDATE ON partner_sales, opportunity, sales_lead, sales_transfer TO nexora_app;
GRANT SELECT, INSERT ON product_import, sales_file, quote_decision TO nexora_app;
GRANT SELECT ON sales_item_progress TO nexora_app;
GRANT DELETE ON sales_document TO nexora_app;

-- ── Grundeinstellungen je Mandant; auch beim Anlegen neuer Mandanten aufgerufen ──
CREATE FUNCTION provision_sales(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES (p_tenant, 'lead', 'LE-', 100001, 999999), (p_tenant, 'opportunity', 'CH-', 100001, 999999);
  INSERT INTO pipeline_stage (tenant_id, name, position, probability, kind) VALUES
    (p_tenant, 'Neu', 1, 10, 'open'), (p_tenant, 'Qualifiziert', 2, 25, 'open'), (p_tenant, 'Angebot', 3, 50, 'open'), (p_tenant, 'Verhandlung', 4, 75, 'open'),
    (p_tenant, 'Gewonnen', 5, 100, 'won'), (p_tenant, 'Verloren', 6, 0, 'lost');
$$;
REVOKE EXECUTE ON FUNCTION provision_sales(uuid) FROM PUBLIC;
SELECT provision_sales(id) FROM tenant;
