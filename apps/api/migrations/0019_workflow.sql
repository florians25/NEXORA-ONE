-- Abläufe und Anpassung: Workflows, Genehmigungsketten, eigene Felder, KI-Hilfe.
-- Datensätze verschiedener Fachtabellen werden über Art und Kennung angesprochen; wf_record() prüft Bestand und Mandant.

UPDATE role SET permissions = permissions || CASE key
  WHEN 'owner' THEN ARRAY['workflow.read', 'workflow.write', 'ai.use']
  WHEN 'service_desk' THEN ARRAY['workflow.read', 'ai.use']
  WHEN 'auditor' THEN ARRAY['workflow.read']
  ELSE ARRAY['ai.use'] END
WHERE NOT external AND key IN ('owner', 'service_desk', 'auditor', 'technician', 'dispatcher');

-- Nummer, Titel und Ersteller eines Datensatzes im eigenen Mandanten
CREATE FUNCTION wf_record(p_object text, p_id uuid) RETURNS TABLE (number text, title text, partner_id uuid, creator uuid, status text, amount numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t.number, t.title, t.partner_id, t.created_by, t.status, NULL::numeric FROM task t WHERE p_object = 'ticket' AND t.id = p_id AND t.tenant_id = current_tenant()
  UNION ALL SELECT o.number, o.title, o.partner_id, NULL, o.status, NULL FROM service_order o WHERE p_object = 'order' AND o.id = p_id AND o.tenant_id = current_tenant()
  UNION ALL SELECT k.number, k.title, k.partner_id, NULL, k.status, k.monthly_value FROM contract k WHERE p_object = 'contract' AND k.id = p_id AND k.tenant_id = current_tenant()
  UNION ALL SELECT d.number, d.title, d.partner_id, d.owner_id, d.status, d.net_total FROM sales_document d WHERE p_object = 'quote' AND d.kind = 'quote' AND d.id = p_id AND d.tenant_id = current_tenant()
  UNION ALL SELECT o.number, b.name, o.supplier_id, o.created_by, o.status, o.net_total FROM purchase_order o JOIN business_partner b ON b.id = o.supplier_id AND b.tenant_id = o.tenant_id WHERE p_object = 'purchase_order' AND o.id = p_id AND o.tenant_id = current_tenant()
  UNION ALL SELECT v.number, b.name, v.supplier_id, v.created_by, v.status, v.net_total FROM supplier_invoice v JOIN business_partner b ON b.id = v.supplier_id AND b.tenant_id = v.tenant_id WHERE p_object = 'supplier_invoice' AND v.id = p_id AND v.tenant_id = current_tenant()
  UNION ALL SELECT a.number, a.name, a.partner_id, NULL, a.status, NULL FROM configuration_item a WHERE p_object = 'asset' AND a.id = p_id AND a.tenant_id = current_tenant()
  UNION ALL SELECT b.number, b.name, b.id, NULL, b.status, NULL FROM business_partner b WHERE p_object = 'partner' AND b.id = p_id AND b.tenant_id = current_tenant()
  UNION ALL SELECT p.number, p.name, NULL, NULL, CASE WHEN p.active THEN 'active' ELSE 'archived' END, NULL FROM product p WHERE p_object = 'item' AND p.id = p_id AND p.tenant_id = current_tenant()
$$;
CREATE FUNCTION wf_check_record() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM wf_record(NEW.object, NEW.record_id)) THEN RAISE EXCEPTION 'record does not exist' USING ERRCODE = 'foreign_key_violation'; END IF;
  RETURN NEW;
END $$;

-- ── Genehmigungsketten ──
CREATE TABLE staff_manager (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL,
  manager_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, user_id),
  CHECK (user_id <> manager_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, manager_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX staff_manager_idx ON staff_manager (tenant_id, manager_id);
CREATE TABLE approval_delegate (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL,
  delegate_id uuid NOT NULL,
  from_day date NOT NULL,
  to_day date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  CHECK (user_id <> delegate_id),
  CHECK (to_day >= from_day),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, delegate_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX approval_delegate_idx ON approval_delegate (tenant_id, delegate_id, to_day);
CREATE INDEX approval_delegate_user_idx ON approval_delegate (tenant_id, user_id);

CREATE TABLE approval_policy (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  -- document: sperrt den Beleg, bis die Kette durchlaufen ist · workflow: nur auf Anforderung eines Ablaufs
  binding text NOT NULL CHECK (binding IN ('document', 'workflow')),
  object text CHECK (object IN ('quote', 'purchase_order', 'supplier_invoice')),
  -- Vergleichswert der Stufen: Nettobetrag oder Gesamtrabatt in Prozent
  measure text NOT NULL DEFAULT 'amount' CHECK (measure IN ('amount', 'discount')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK ((binding = 'document') = (object IS NOT NULL)),
  CHECK (measure = 'amount' OR object = 'quote')
);
CREATE UNIQUE INDEX approval_policy_document_idx ON approval_policy (tenant_id, object) WHERE active AND binding = 'document';
CREATE TABLE approval_stage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  policy_id uuid NOT NULL,
  position integer NOT NULL CHECK (position BETWEEN 1 AND 10),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  approver text NOT NULL CHECK (approver IN ('user', 'role', 'manager')),
  user_id uuid,
  role_id uuid,
  -- Stufe gilt erst ab diesem Wert; leer = immer
  min_value numeric(14,2) CHECK (min_value >= 0),
  due_hours integer CHECK (due_hours BETWEEN 1 AND 8760),
  escalate_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, policy_id, position) DEFERRABLE INITIALLY DEFERRED,
  CHECK ((approver = 'user') = (user_id IS NOT NULL) AND (approver = 'role') = (role_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, policy_id) REFERENCES approval_policy (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, role_id) REFERENCES role (tenant_id, id),
  FOREIGN KEY (tenant_id, escalate_user_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX approval_stage_user_idx ON approval_stage (tenant_id, user_id);
CREATE INDEX approval_stage_role_idx ON approval_stage (tenant_id, role_id);
CREATE INDEX approval_stage_escalate_idx ON approval_stage (tenant_id, escalate_user_id);

-- ── Abläufe ──
CREATE TABLE workflow (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  -- Arbeitsstand; wirksam ist immer nur die veröffentlichte Fassung
  draft jsonb NOT NULL,
  active boolean NOT NULL DEFAULT false,
  archived boolean NOT NULL DEFAULT false,
  current_version integer,
  -- aus der veröffentlichten Fassung, für die Suche nach zuständigen Abläufen
  object text,
  trigger_kind text CHECK (trigger_kind IN ('event', 'schedule', 'manual')),
  trigger_event text,
  next_run_at timestamptz,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (NOT active OR (current_version IS NOT NULL AND NOT archived))
);
CREATE UNIQUE INDEX workflow_name_idx ON workflow (tenant_id, lower(name)) WHERE NOT archived;
CREATE INDEX workflow_event_idx ON workflow (tenant_id, trigger_event) WHERE active;
CREATE INDEX workflow_next_idx ON workflow (next_run_at) WHERE active AND trigger_kind = 'schedule';
CREATE TABLE workflow_version (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  workflow_id uuid NOT NULL,
  number integer NOT NULL CHECK (number > 0),
  definition jsonb NOT NULL,
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  -- Rechte dieser Person begrenzen jede Ausführung
  published_by uuid NOT NULL DEFAULT current_actor(),
  published_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, workflow_id, number),
  UNIQUE (tenant_id, workflow_id, id),
  FOREIGN KEY (tenant_id, workflow_id) REFERENCES workflow (tenant_id, id),
  FOREIGN KEY (tenant_id, published_by) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX workflow_version_user_idx ON workflow_version (tenant_id, published_by);
ALTER TABLE workflow ADD FOREIGN KEY (tenant_id, id, current_version) REFERENCES workflow_version (tenant_id, workflow_id, number) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE workflow_run (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  workflow_id uuid NOT NULL,
  version_id uuid NOT NULL,
  object text NOT NULL,
  record_id uuid NOT NULL,
  number text NOT NULL DEFAULT '',
  title text NOT NULL DEFAULT '',
  -- gleiche Ursache startet denselben Ablauf nur einmal
  trigger_key text NOT NULL,
  cause text NOT NULL,
  started_by uuid,
  started_by_name text NOT NULL DEFAULT '',
  parent_id uuid,
  depth integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'waiting', 'done', 'failed', 'cancelled', 'skipped')),
  -- Schritt, an dem der Ablauf steht; seq macht veraltete Aufgaben wirkungslos
  step_id text,
  seq integer NOT NULL DEFAULT 1,
  wait_kind text CHECK (wait_kind IN ('time', 'approval', 'webhook')),
  due_at timestamptz,
  error text NOT NULL DEFAULT '',
  finished_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, workflow_id, trigger_key),
  FOREIGN KEY (tenant_id, workflow_id, version_id) REFERENCES workflow_version (tenant_id, workflow_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES workflow_run (tenant_id, id),
  FOREIGN KEY (tenant_id, started_by) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX workflow_run_list_idx ON workflow_run (tenant_id, created_at DESC);
CREATE INDEX workflow_run_record_idx ON workflow_run (tenant_id, record_id, workflow_id, created_at);
CREATE INDEX workflow_run_status_idx ON workflow_run (tenant_id, status);
CREATE INDEX workflow_run_version_idx ON workflow_run (tenant_id, workflow_id, version_id);
CREATE INDEX workflow_run_parent_idx ON workflow_run (tenant_id, parent_id);
CREATE INDEX workflow_run_user_idx ON workflow_run (tenant_id, started_by);
CREATE TRIGGER workflow_run_record BEFORE INSERT ON workflow_run FOR EACH ROW EXECUTE FUNCTION wf_check_record();
CREATE TABLE workflow_run_step (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL REFERENCES tenant,
  run_id uuid NOT NULL,
  step_id text NOT NULL,
  kind text NOT NULL,
  name text NOT NULL DEFAULT '',
  result text NOT NULL CHECK (result IN ('done', 'yes', 'no', 'waiting', 'resumed', 'approved', 'rejected', 'failed', 'retried', 'cancelled', 'skipped')),
  detail jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, run_id) REFERENCES workflow_run (tenant_id, id)
);
CREATE INDEX workflow_run_step_idx ON workflow_run_step (tenant_id, run_id, seq);

CREATE TABLE workflow_endpoint (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  url text NOT NULL CHECK (length(url) <= 500),
  -- verschlüsselt durch die Anwendung, wird nur einmal bei der Anlage gezeigt
  secret text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);
CREATE TABLE workflow_delivery (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  endpoint_id uuid NOT NULL,
  run_id uuid,
  step_id text NOT NULL DEFAULT '',
  run_seq integer,
  body jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'delivered', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  http_status integer,
  detail text NOT NULL DEFAULT '',
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, endpoint_id) REFERENCES workflow_endpoint (tenant_id, id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES workflow_run (tenant_id, id)
);
CREATE INDEX workflow_delivery_endpoint_idx ON workflow_delivery (tenant_id, endpoint_id, created_at DESC);
CREATE INDEX workflow_delivery_run_idx ON workflow_delivery (tenant_id, run_id);

CREATE TABLE approval_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  policy_id uuid NOT NULL,
  object text NOT NULL,
  record_id uuid NOT NULL,
  number text NOT NULL DEFAULT '',
  title text NOT NULL,
  value numeric(14,2),
  measure text NOT NULL,
  -- Prüfsumme des Beleginhalts: eine spätere Änderung entwertet die Genehmigung
  fingerprint text NOT NULL DEFAULT '',
  requester_id uuid,
  requester_name text NOT NULL DEFAULT '',
  -- Anfordernde Person und Ersteller des Belegs entscheiden nie selbst, auch nicht in Vertretung
  excluded uuid[] NOT NULL DEFAULT '{}',
  run_id uuid,
  step_id text NOT NULL DEFAULT '',
  run_seq integer,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, policy_id) REFERENCES approval_policy (tenant_id, id),
  FOREIGN KEY (tenant_id, requester_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES workflow_run (tenant_id, id)
);
CREATE UNIQUE INDEX approval_request_open_idx ON approval_request (tenant_id, record_id) WHERE status = 'pending' AND run_id IS NULL;
CREATE INDEX approval_request_record_idx ON approval_request (tenant_id, record_id);
CREATE INDEX approval_request_list_idx ON approval_request (tenant_id, status, created_at DESC);
CREATE INDEX approval_request_policy_idx ON approval_request (tenant_id, policy_id);
CREATE INDEX approval_request_requester_idx ON approval_request (tenant_id, requester_id);
CREATE INDEX approval_request_run_idx ON approval_request (tenant_id, run_id);
CREATE TABLE approval_request_stage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  request_id uuid NOT NULL,
  position integer NOT NULL,
  name text NOT NULL,
  approver text NOT NULL,
  user_id uuid,
  role_id uuid,
  due_hours integer,
  escalate_user_id uuid,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'active', 'approved', 'rejected', 'cancelled')),
  activated_at timestamptz,
  due_at timestamptz,
  escalated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, request_id, position),
  FOREIGN KEY (tenant_id, request_id) REFERENCES approval_request (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, role_id) REFERENCES role (tenant_id, id),
  FOREIGN KEY (tenant_id, escalate_user_id) REFERENCES membership (tenant_id, user_id)
);
CREATE UNIQUE INDEX approval_request_stage_active_idx ON approval_request_stage (tenant_id, request_id) WHERE status = 'active';
CREATE INDEX approval_request_stage_due_idx ON approval_request_stage (due_at) WHERE status = 'active' AND escalated_at IS NULL;
CREATE INDEX approval_request_stage_user_idx ON approval_request_stage (tenant_id, user_id);
CREATE INDEX approval_request_stage_role_idx ON approval_request_stage (tenant_id, role_id);
CREATE INDEX approval_request_stage_escalate_idx ON approval_request_stage (tenant_id, escalate_user_id);
CREATE TABLE approval_decision (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  request_id uuid NOT NULL,
  stage_id uuid NOT NULL,
  approved boolean NOT NULL,
  user_id uuid NOT NULL,
  user_name text NOT NULL,
  -- Vertretung oder Eskalation: für wen entschieden wurde
  on_behalf_of uuid,
  on_behalf_name text NOT NULL DEFAULT '',
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, stage_id),
  UNIQUE (tenant_id, request_id, user_id),
  FOREIGN KEY (tenant_id, request_id) REFERENCES approval_request (tenant_id, id),
  FOREIGN KEY (tenant_id, stage_id) REFERENCES approval_request_stage (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, on_behalf_of) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX approval_decision_user_idx ON approval_decision (tenant_id, user_id);
CREATE INDEX approval_decision_behalf_idx ON approval_decision (tenant_id, on_behalf_of);

-- Wer eine aktive Stufe jetzt entscheiden darf: vorgesehene Personen, Eskalation und deren Vertretungen
CREATE FUNCTION approval_deciders(p_stage uuid) RETURNS TABLE (user_id uuid, on_behalf_of uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  WITH s AS (SELECT s.*, r.excluded FROM approval_request_stage s JOIN approval_request r ON r.id = s.request_id AND r.tenant_id = s.tenant_id WHERE s.id = p_stage AND s.tenant_id = current_tenant()),
  staff AS (SELECT m.id, m.user_id FROM membership m WHERE m.tenant_id = current_tenant() AND m.active AND m.partner_id IS NULL),
  named AS (
    SELECT s.user_id FROM s WHERE s.user_id IS NOT NULL
    UNION SELECT m.user_id FROM s JOIN membership_role x ON x.role_id = s.role_id AND x.tenant_id = s.tenant_id JOIN staff m ON m.id = x.membership_id
    UNION SELECT s.escalate_user_id FROM s WHERE s.escalated_at IS NOT NULL AND s.escalate_user_id IS NOT NULL),
  pairs AS (
    SELECT n.user_id, NULL::uuid AS on_behalf_of FROM named n
    UNION ALL SELECT d.delegate_id, d.user_id FROM named n JOIN approval_delegate d ON d.user_id = n.user_id AND d.tenant_id = current_tenant()
      WHERE (now() AT TIME ZONE (SELECT time_zone FROM tenant WHERE id = current_tenant()))::date BETWEEN d.from_day AND d.to_day)
  SELECT DISTINCT ON (p.user_id) p.user_id, p.on_behalf_of FROM pairs p JOIN staff m ON m.user_id = p.user_id CROSS JOIN s
  WHERE p.user_id <> ALL(s.excluded) AND (p.on_behalf_of IS NULL OR p.on_behalf_of <> ALL(s.excluded))
    AND NOT EXISTS (SELECT 1 FROM approval_decision x WHERE x.request_id = s.request_id AND x.tenant_id = s.tenant_id AND x.user_id = p.user_id)
  ORDER BY p.user_id, p.on_behalf_of NULLS FIRST
$$;

-- Vergleichswert und Prüfsumme eines Belegs
CREATE FUNCTION approval_measure(p_object text, p_id uuid, p_measure text) RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT CASE WHEN p_measure = 'discount' THEN (
    -- Gesamtrabatt gegenüber den eingetragenen Einzelpreisen; auch optionale Positionen zählen
    SELECT coalesce(round(100 - 100 * sum(i.net_amount) * (1 - d.discount_percent / 100) / nullif(sum(i.quantity * i.unit_price), 0), 2), d.discount_percent)
    FROM sales_document d LEFT JOIN sales_item i ON i.document_id = d.id AND i.tenant_id = d.tenant_id AND i.kind = 'item'
    WHERE d.id = p_id AND d.tenant_id = current_tenant() GROUP BY d.discount_percent)
  ELSE (SELECT abs(amount) FROM wf_record(p_object, p_id)) END
$$;
CREATE FUNCTION approval_fingerprint(p_object text, p_id uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT encode(sha256(convert_to(string_agg(x, '|' ORDER BY x), 'UTF8')), 'hex') FROM (
    SELECT concat_ws('/', d.partner_id, d.discount_percent, d.net_total) AS x FROM sales_document d WHERE p_object = 'quote' AND d.id = p_id AND d.tenant_id = current_tenant()
    UNION ALL SELECT concat_ws('/', i.id, i.product_id, i.name, i.quantity, i.unit_price, i.discount_percent, i.net_amount, i.optional) FROM sales_item i WHERE p_object = 'quote' AND i.document_id = p_id AND i.tenant_id = current_tenant()
    UNION ALL SELECT concat_ws('/', o.supplier_id, o.net_total) FROM purchase_order o WHERE p_object = 'purchase_order' AND o.id = p_id AND o.tenant_id = current_tenant()
    UNION ALL SELECT concat_ws('/', i.id, i.product_id, i.name, i.quantity, i.unit_price, i.discount_percent, i.net_amount) FROM purchase_order_item i WHERE p_object = 'purchase_order' AND i.order_id = p_id AND i.tenant_id = current_tenant()
    UNION ALL SELECT concat_ws('/', v.supplier_id, v.supplier_number, v.kind, v.net_total, v.gross_total) FROM supplier_invoice v WHERE p_object = 'supplier_invoice' AND v.id = p_id AND v.tenant_id = current_tenant()
    UNION ALL SELECT concat_ws('/', i.id, i.product_id, i.name, i.quantity, i.unit_price, i.net_amount) FROM supplier_invoice_item i WHERE p_object = 'supplier_invoice' AND i.invoice_id = p_id AND i.tenant_id = current_tenant()) parts
$$;
-- Zuständige Kette eines Belegs, falls mindestens eine Stufe greift
CREATE FUNCTION approval_required(p_object text, p_id uuid) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT p.id FROM approval_policy p WHERE p.tenant_id = current_tenant() AND p.active AND p.binding = 'document' AND p.object = p_object
    AND EXISTS (SELECT 1 FROM approval_stage s WHERE s.policy_id = p.id AND s.tenant_id = p.tenant_id AND (s.min_value IS NULL OR s.min_value <= approval_measure(p_object, p_id, p.measure)))
$$;
CREATE FUNCTION approval_granted(p_object text, p_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT approval_required(p_object, p_id) IS NULL OR EXISTS (
    SELECT 1 FROM approval_request r WHERE r.tenant_id = current_tenant() AND r.record_id = p_id AND r.object = p_object AND r.run_id IS NULL AND r.status = 'approved'
      AND r.policy_id = approval_required(p_object, p_id) AND r.fingerprint = approval_fingerprint(p_object, p_id))
$$;

-- Meldet Stufen und Ergebnisse an den Hintergrunddienst
CREATE FUNCTION approval_event(p_request uuid, p_what text) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  INSERT INTO job (tenant_id, kind, key, ref_id, payload) SELECT tenant_id, 'workflow.approval', 'workflow.approval:' || id || ':' || p_what, id, jsonb_build_object('what', split_part(p_what, ':', 1))
  FROM approval_request WHERE id = p_request ON CONFLICT (tenant_id, key) DO NOTHING
$$;
CREATE FUNCTION activate_approval_stage(p_request uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s uuid;
BEGIN
  UPDATE approval_request_stage SET status = 'active', activated_at = now(), due_at = now() + make_interval(hours => due_hours)
  WHERE id = (SELECT id FROM approval_request_stage WHERE request_id = p_request AND status = 'open' ORDER BY position LIMIT 1) RETURNING id INTO s;
  IF s IS NULL THEN RETURN false; END IF;
  PERFORM approval_event(p_request, 'stage:' || s);
  RETURN true;
END $$;
/* Eröffnet eine Anfrage mit den Stufen, die beim Wert gelten. Ohne p_run ist es die Kette des Belegs. */
CREATE FUNCTION open_approval(p_policy uuid, p_object text, p_record uuid, p_title text, p_requester uuid, p_run uuid, p_step text, p_seq integer) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  p approval_policy; r record; v numeric; req uuid; boss uuid; stage record;
BEGIN
  IF current_partner() IS NOT NULL THEN RAISE EXCEPTION 'internal only' USING ERRCODE = 'insufficient_privilege'; END IF;
  SELECT * INTO p FROM approval_policy WHERE id = p_policy AND tenant_id = current_tenant() AND active;
  SELECT * INTO r FROM wf_record(p_object, p_record);
  IF p.id IS NULL OR r.number IS NULL THEN RAISE EXCEPTION 'approval policy or record missing' USING ERRCODE = 'NX193'; END IF;
  v := approval_measure(p_object, p_record, CASE WHEN p_object = 'quote' THEN p.measure ELSE 'amount' END);
  SELECT manager_id INTO boss FROM staff_manager WHERE tenant_id = p.tenant_id AND user_id = p_requester;
  INSERT INTO approval_request (tenant_id, policy_id, object, record_id, number, title, value, measure, fingerprint, requester_id, requester_name, excluded, run_id, step_id, run_seq)
    VALUES (p.tenant_id, p.id, p_object, p_record, r.number, left(coalesce(nullif(trim(p_title), ''), r.title), 300), v, p.measure, coalesce(approval_fingerprint(p_object, p_record), ''), p_requester,
      coalesce((SELECT display_name FROM app_user WHERE id = p_requester), 'System'), array_remove(ARRAY[p_requester, r.creator], NULL), p_run, coalesce(p_step, ''), p_seq) RETURNING id INTO req;
  -- Ohne Betrag gelten alle Stufen
  INSERT INTO approval_request_stage (tenant_id, request_id, position, name, approver, user_id, role_id, due_hours, escalate_user_id)
    SELECT s.tenant_id, req, s.position, s.name, s.approver, CASE s.approver WHEN 'manager' THEN boss ELSE s.user_id END, s.role_id, s.due_hours, s.escalate_user_id
    FROM approval_stage s WHERE s.policy_id = p.id AND s.tenant_id = p.tenant_id AND (s.min_value IS NULL OR v IS NULL OR s.min_value <= v);
  FOR stage IN SELECT x.id, x.name FROM approval_request_stage x WHERE x.request_id = req LOOP
    IF NOT EXISTS (SELECT 1 FROM approval_deciders(stage.id)) THEN RAISE EXCEPTION 'no approver for stage %', stage.name USING ERRCODE = 'NX193'; END IF;
  END LOOP;
  IF NOT activate_approval_stage(req) THEN
    UPDATE approval_request SET status = 'approved', decided_at = now() WHERE id = req;
    PERFORM approval_event(req, 'decided');
  END IF;
  RETURN req;
END $$;
CREATE FUNCTION decide_approval(p_request uuid, p_version integer, p_approved boolean, p_note text) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r approval_request; s approval_request_stage; d record;
BEGIN
  SELECT * INTO r FROM approval_request WHERE id = p_request AND tenant_id = current_tenant() FOR UPDATE;
  IF r.id IS NULL OR current_partner() IS NOT NULL THEN RETURN NULL; END IF;
  IF r.version <> p_version OR r.status <> 'pending' THEN RAISE EXCEPTION 'approval request has changed' USING ERRCODE = 'NX195'; END IF;
  SELECT * INTO s FROM approval_request_stage WHERE request_id = r.id AND status = 'active';
  SELECT * INTO d FROM approval_deciders(s.id) x WHERE x.user_id = current_actor();
  IF d.user_id IS NULL THEN RAISE EXCEPTION 'not entitled to decide' USING ERRCODE = 'NX192'; END IF;
  IF r.run_id IS NULL AND r.fingerprint <> coalesce(approval_fingerprint(r.object, r.record_id), '') THEN RAISE EXCEPTION 'document has changed' USING ERRCODE = 'NX195'; END IF;
  INSERT INTO approval_decision (tenant_id, request_id, stage_id, approved, user_id, user_name, on_behalf_of, on_behalf_name, note)
    VALUES (r.tenant_id, r.id, s.id, p_approved, d.user_id, (SELECT display_name FROM app_user WHERE id = d.user_id), d.on_behalf_of, coalesce((SELECT display_name FROM app_user WHERE id = d.on_behalf_of), ''), p_note);
  UPDATE approval_request_stage SET status = CASE WHEN p_approved THEN 'approved' ELSE 'rejected' END WHERE id = s.id;
  IF p_approved AND activate_approval_stage(r.id) THEN
    UPDATE approval_request SET updated_at = now() WHERE id = r.id;
    RETURN 'pending';
  END IF;
  UPDATE approval_request_stage SET status = 'cancelled' WHERE request_id = r.id AND status = 'open';
  UPDATE approval_request SET status = CASE WHEN p_approved THEN 'approved' ELSE 'rejected' END, decided_at = now() WHERE id = r.id;
  PERFORM approval_event(r.id, 'decided');
  -- Eine abgelehnte Bestellung wird wie bei der Ablehnung am Beleg wieder zum Entwurf
  IF NOT p_approved AND r.run_id IS NULL AND r.object = 'purchase_order' THEN
    UPDATE purchase_order SET status = 'draft', approval_note = p_note WHERE id = r.record_id AND tenant_id = r.tenant_id AND status = 'approval';
  END IF;
  RETURN CASE WHEN p_approved THEN 'approved' ELSE 'rejected' END;
END $$;
CREATE FUNCTION cancel_approval(p_request uuid) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  UPDATE approval_request SET status = 'cancelled', decided_at = now() WHERE id = p_request AND tenant_id = current_tenant() AND current_partner() IS NULL AND status = 'pending';
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE approval_request_stage SET status = 'cancelled' WHERE request_id = p_request AND status IN ('open', 'active');
  PERFORM approval_event(p_request, 'decided');
  RETURN true;
END $$;
CREATE FUNCTION escalate_approvals() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s record;
BEGIN
  FOR s IN UPDATE approval_request_stage SET escalated_at = now() WHERE tenant_id = current_tenant() AND status = 'active' AND escalated_at IS NULL AND due_at <= now() RETURNING id, request_id LOOP
    PERFORM approval_event(s.request_id, 'escalated:' || s.id);
  END LOOP;
END $$;

-- Sperre am Beleg: zusätzlich zu den vorhandenen Regeln, nie an ihrer Stelle
CREATE FUNCTION guard_approval() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT approval_granted(TG_ARGV[0], NEW.id) THEN RAISE EXCEPTION 'approval chain is not complete' USING ERRCODE = 'NX191'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sales_document_approval BEFORE UPDATE OF status ON sales_document FOR EACH ROW WHEN (NEW.kind = 'quote' AND OLD.status = 'draft' AND NEW.status = 'sent') EXECUTE FUNCTION guard_approval('quote');
CREATE TRIGGER purchase_order_approval BEFORE UPDATE OF status ON purchase_order FOR EACH ROW WHEN (NEW.status = 'approved' AND OLD.status <> 'approved') EXECUTE FUNCTION guard_approval('purchase_order');
CREATE TRIGGER supplier_invoice_approval BEFORE UPDATE OF status ON supplier_invoice FOR EACH ROW WHEN (NEW.status = 'approved' AND OLD.status <> 'approved') EXECUTE FUNCTION guard_approval('supplier_invoice');
-- Verlässt der Beleg den Zustand, in dem gefragt wurde, ist die offene Anfrage hinfällig
CREATE FUNCTION withdraw_approval() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM cancel_approval(r.id) FROM approval_request r WHERE r.tenant_id = NEW.tenant_id AND r.record_id = NEW.id AND r.run_id IS NULL AND r.status = 'pending';
  RETURN NULL;
END $$;
CREATE TRIGGER purchase_order_withdraw AFTER UPDATE OF status ON purchase_order FOR EACH ROW WHEN (OLD.status = 'approval' AND NEW.status <> 'approval') EXECUTE FUNCTION withdraw_approval();
CREATE TRIGGER supplier_invoice_withdraw AFTER UPDATE OF status ON supplier_invoice FOR EACH ROW WHEN (NEW.status IN ('rejected', 'cancelled') AND OLD.status <> NEW.status) EXECUTE FUNCTION withdraw_approval();
-- Eine neue Fassung oder ein gelöschter Entwurf nimmt offene Anfragen mit
CREATE FUNCTION withdraw_deleted_approval() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM cancel_approval(r.id) FROM approval_request r WHERE r.tenant_id = OLD.tenant_id AND r.record_id = OLD.id AND r.run_id IS NULL AND r.status = 'pending';
  RETURN NULL;
END $$;
CREATE TRIGGER sales_document_withdraw AFTER DELETE ON sales_document FOR EACH ROW EXECUTE FUNCTION withdraw_deleted_approval();

-- ── Fachereignisse: nur wenn ein aktiver Ablauf zuhört, in derselben Transaktion wie die Änderung ──
CREATE FUNCTION emit_workflow_event() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r jsonb := to_jsonb(NEW); rec uuid := (CASE WHEN TG_TABLE_NAME = 'task_message' THEN r ->> 'task_id' ELSE r ->> 'id' END)::uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM workflow w WHERE w.tenant_id = NEW.tenant_id AND w.active AND w.trigger_kind = 'event' AND w.trigger_event = TG_ARGV[0]) THEN
    INSERT INTO job (tenant_id, kind, key, ref_id, payload) VALUES (NEW.tenant_id, 'workflow.event', 'workflow.event:' || gen_random_uuid(), rec,
      jsonb_build_object('event', TG_ARGV[0], 'record', rec, 'actor', current_actor(), 'run', nullif(current_setting('app.workflow_run', true), '')));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER task_workflow_created AFTER INSERT ON task FOR EACH ROW EXECUTE FUNCTION emit_workflow_event('ticket.created');
CREATE TRIGGER task_workflow_status AFTER UPDATE OF status ON task FOR EACH ROW WHEN (NEW.status <> OLD.status) EXECUTE FUNCTION emit_workflow_event('ticket.status');
CREATE TRIGGER task_workflow_assigned AFTER UPDATE OF assignee_id ON task FOR EACH ROW WHEN (NEW.assignee_id IS NOT NULL AND NEW.assignee_id IS DISTINCT FROM OLD.assignee_id) EXECUTE FUNCTION emit_workflow_event('ticket.assigned');
CREATE TRIGGER task_message_workflow AFTER INSERT ON task_message FOR EACH ROW WHEN (NEW.from_customer AND NEW.visibility = 'public') EXECUTE FUNCTION emit_workflow_event('ticket.reply');
CREATE TRIGGER service_order_workflow_created AFTER INSERT ON service_order FOR EACH ROW EXECUTE FUNCTION emit_workflow_event('order.created');
CREATE TRIGGER service_order_workflow_status AFTER UPDATE OF status ON service_order FOR EACH ROW WHEN (NEW.status <> OLD.status) EXECUTE FUNCTION emit_workflow_event('order.status');
CREATE TRIGGER contract_workflow_status AFTER UPDATE OF status ON contract FOR EACH ROW WHEN (NEW.status <> OLD.status) EXECUTE FUNCTION emit_workflow_event('contract.status');
CREATE TRIGGER sales_document_workflow_created AFTER INSERT ON sales_document FOR EACH ROW WHEN (NEW.kind = 'quote') EXECUTE FUNCTION emit_workflow_event('quote.created');
CREATE TRIGGER sales_document_workflow_status AFTER UPDATE OF status ON sales_document FOR EACH ROW WHEN (NEW.kind = 'quote' AND NEW.status <> OLD.status) EXECUTE FUNCTION emit_workflow_event('quote.status');
CREATE TRIGGER purchase_order_workflow_status AFTER UPDATE OF status ON purchase_order FOR EACH ROW WHEN (NEW.status <> OLD.status) EXECUTE FUNCTION emit_workflow_event('purchase_order.status');
CREATE TRIGGER supplier_invoice_workflow_created AFTER INSERT ON supplier_invoice FOR EACH ROW EXECUTE FUNCTION emit_workflow_event('supplier_invoice.created');
CREATE TRIGGER supplier_invoice_workflow_status AFTER UPDATE OF status ON supplier_invoice FOR EACH ROW WHEN (NEW.status <> OLD.status) EXECUTE FUNCTION emit_workflow_event('supplier_invoice.status');
CREATE TRIGGER configuration_item_workflow_created AFTER INSERT ON configuration_item FOR EACH ROW EXECUTE FUNCTION emit_workflow_event('asset.created');
CREATE TRIGGER configuration_item_workflow_status AFTER UPDATE OF status ON configuration_item FOR EACH ROW WHEN (NEW.status <> OLD.status) EXECUTE FUNCTION emit_workflow_event('asset.status');
CREATE TRIGGER business_partner_workflow_created AFTER INSERT ON business_partner FOR EACH ROW EXECUTE FUNCTION emit_workflow_event('partner.created');
CREATE TRIGGER business_partner_workflow_status AFTER UPDATE OF status ON business_partner FOR EACH ROW WHEN (NEW.status <> OLD.status) EXECUTE FUNCTION emit_workflow_event('partner.status');

-- ── Eigene Felder ──
CREATE TABLE custom_field (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  object text NOT NULL CHECK (object IN ('ticket', 'partner', 'asset', 'order', 'item', 'contract')),
  key text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  type text NOT NULL CHECK (type IN ('text', 'area', 'number', 'boolean', 'date', 'select')),
  label_de text NOT NULL CHECK (length(trim(label_de)) BETWEEN 1 AND 100),
  label_en text NOT NULL DEFAULT '' CHECK (length(label_en) <= 100),
  help text NOT NULL DEFAULT '' CHECK (length(help) <= 300),
  required boolean NOT NULL DEFAULT false,
  options text[] NOT NULL DEFAULT '{}',
  -- geprüftes Format statt freier Muster
  format text CHECK (format IN ('email', 'url', 'phone', 'digits')),
  min_value numeric(18,4),
  max_value numeric(18,4),
  max_length integer CHECK (max_length BETWEEN 1 AND 2000),
  position integer NOT NULL DEFAULT 10,
  customer_visible boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, object, key),
  UNIQUE (tenant_id, object, id),
  CHECK ((type = 'select') = (cardinality(options) > 0)),
  CHECK (format IS NULL OR type = 'text'),
  CHECK (max_value >= min_value),
  -- Artikel haben keine Kundensicht
  CHECK (NOT (object = 'item' AND customer_visible))
);
CREATE FUNCTION guard_custom_field() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.object, NEW.key, NEW.type) IS DISTINCT FROM (OLD.object, OLD.key, OLD.type) THEN RAISE EXCEPTION 'identity of a custom field is fixed' USING ERRCODE = 'NX194'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER custom_field_guard BEFORE UPDATE ON custom_field FOR EACH ROW EXECUTE FUNCTION guard_custom_field();
CREATE TABLE custom_field_version (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  field_id uuid NOT NULL,
  number integer NOT NULL,
  definition jsonb NOT NULL,
  author_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, field_id, number),
  FOREIGN KEY (tenant_id, field_id) REFERENCES custom_field (tenant_id, id)
);
CREATE FUNCTION log_custom_field() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO custom_field_version (tenant_id, field_id, number, definition, author_name)
    VALUES (NEW.tenant_id, NEW.id, NEW.version, to_jsonb(NEW) - ARRAY['id', 'tenant_id', 'created_at', 'updated_at', 'version'], coalesce((SELECT display_name FROM app_user WHERE id = current_actor()), 'System'));
  RETURN NULL;
END $$;
CREATE TRIGGER custom_field_log AFTER INSERT OR UPDATE ON custom_field FOR EACH ROW EXECUTE FUNCTION log_custom_field();
CREATE TABLE custom_value (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  object text NOT NULL,
  field_id uuid NOT NULL,
  record_id uuid NOT NULL,
  value text NOT NULL CHECK (length(value) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, record_id, field_id),
  FOREIGN KEY (tenant_id, object, field_id) REFERENCES custom_field (tenant_id, object, id)
);
CREATE INDEX custom_value_field_idx ON custom_value (tenant_id, object, field_id);
CREATE TRIGGER custom_value_record BEFORE INSERT OR UPDATE OF record_id, object ON custom_value FOR EACH ROW EXECUTE FUNCTION wf_check_record();
-- Für Filter in der Ticketliste: |schlüssel=wert|, gepflegt durch Trigger wie bei den Tags
ALTER TABLE task ADD COLUMN custom_values text NOT NULL DEFAULT '';
CREATE FUNCTION publish_custom_values(p_tenant uuid, p_task uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp AS $$
  UPDATE task t SET custom_values = x.v FROM (
    SELECT coalesce('|' || string_agg(f.key || '=' || translate(v.value, E'|\n\r', '   '), '|' ORDER BY f.key) || '|', '') AS v
    FROM custom_value v JOIN custom_field f ON f.id = v.field_id AND f.tenant_id = v.tenant_id WHERE v.record_id = p_task AND v.tenant_id = p_tenant AND f.active) x
  WHERE t.id = p_task AND t.tenant_id = p_tenant AND t.custom_values <> x.v
$$;
-- Änderungen erscheinen im Protokoll des Datensatzes, dem der Wert gehört
CREATE FUNCTION audit_custom_value() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r custom_value := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END; k text; p uuid;
BEGIN
  SELECT key INTO k FROM custom_field WHERE id = r.field_id;
  SELECT partner_id INTO p FROM wf_record(r.object, r.record_id);
  IF TG_OP <> 'UPDATE' OR NEW.value <> OLD.value THEN
    PERFORM write_audit(r.tenant_id, current_actor(), 'update', CASE r.object WHEN 'ticket' THEN 'task' WHEN 'partner' THEN 'business_partner' WHEN 'asset' THEN 'configuration_item' WHEN 'order' THEN 'service_order' WHEN 'item' THEN 'product' ELSE r.object END,
      r.record_id, p, jsonb_build_object('custom.' || k, jsonb_build_object('old', CASE WHEN TG_OP <> 'INSERT' THEN OLD.value END, 'new', CASE WHEN TG_OP <> 'DELETE' THEN NEW.value END)));
  END IF;
  IF r.object = 'ticket' THEN PERFORM publish_custom_values(r.tenant_id, r.record_id); END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER custom_value_audit AFTER INSERT OR UPDATE OR DELETE ON custom_value FOR EACH ROW EXECUTE FUNCTION audit_custom_value();
CREATE FUNCTION refresh_custom_values() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  PERFORM publish_custom_values(v.tenant_id, v.record_id) FROM custom_value v WHERE v.field_id = NEW.id AND v.tenant_id = NEW.tenant_id AND v.object = 'ticket';
  RETURN NULL;
END $$;
CREATE TRIGGER custom_field_refresh AFTER UPDATE OF active ON custom_field FOR EACH ROW WHEN (NEW.active <> OLD.active) EXECUTE FUNCTION refresh_custom_values();

-- ── KI-Hilfe: ab Werk aus ──
CREATE TABLE ai_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES tenant,
  enabled boolean NOT NULL DEFAULT false,
  provider text NOT NULL DEFAULT 'claude' CHECK (provider IN ('claude', 'compatible')),
  -- nur für die selbst betriebene Adresse
  base_url text NOT NULL DEFAULT '' CHECK (length(base_url) <= 500),
  model text NOT NULL DEFAULT '' CHECK (length(model) <= 200),
  -- verschlüsselt durch die Anwendung, wird nie ausgeliefert
  api_key text,
  redact_email boolean NOT NULL DEFAULT true,
  redact_phone boolean NOT NULL DEFAULT true,
  redact_iban boolean NOT NULL DEFAULT true,
  include_internal boolean NOT NULL DEFAULT false,
  monthly_requests integer NOT NULL DEFAULT 200 CHECK (monthly_requests BETWEEN 0 AND 100000),
  accepted_by_name text NOT NULL DEFAULT '',
  accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  CHECK (NOT enabled OR (model <> '' AND accepted_at IS NOT NULL AND (provider = 'claude' OR base_url <> '') AND (provider = 'compatible' OR api_key IS NOT NULL)))
);
-- Nur der Inhaber schaltet ein, wechselt Ziel oder Schlüssel
CREATE FUNCTION guard_ai_settings() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM membership m JOIN membership_role x ON x.membership_id = m.id JOIN role r ON r.id = x.role_id
                 WHERE m.tenant_id = NEW.tenant_id AND m.user_id = current_actor() AND m.active AND r.key = 'owner') THEN
    RAISE EXCEPTION 'owner required' USING ERRCODE = 'NX122';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ai_settings_guard BEFORE UPDATE ON ai_settings FOR EACH ROW EXECUTE FUNCTION guard_ai_settings();
CREATE TABLE ai_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  task_id uuid NOT NULL,
  user_id uuid NOT NULL DEFAULT current_actor(),
  user_name text NOT NULL DEFAULT '',
  kind text NOT NULL CHECK (kind IN ('summary', 'classify', 'reply', 'knowledge')),
  provider text NOT NULL,
  host text NOT NULL,
  model text NOT NULL,
  -- genau das, was das System verlassen hat; nach 90 Tagen gelöscht
  sent text NOT NULL,
  redactions integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed')),
  error text NOT NULL DEFAULT '',
  result jsonb,
  input_tokens integer,
  output_tokens integer,
  -- NULL: noch nicht entschieden
  used boolean,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, task_id) REFERENCES task (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX ai_request_list_idx ON ai_request (tenant_id, created_at DESC);
CREATE INDEX ai_request_task_idx ON ai_request (tenant_id, partner_id, task_id);
CREATE INDEX ai_request_user_idx ON ai_request (tenant_id, user_id);

-- ── Namen, Änderungsstempel, Protokoll, Row Level Security ──
CREATE TRIGGER workflow_stamp BEFORE INSERT ON workflow FOR EACH ROW EXECUTE FUNCTION stamp_itsm('created_by_name');
CREATE TRIGGER workflow_version_stamp BEFORE INSERT ON workflow_version FOR EACH ROW EXECUTE FUNCTION stamp_itsm('published_by_name');
CREATE TRIGGER ai_request_stamp BEFORE INSERT ON ai_request FOR EACH ROW EXECUTE FUNCTION stamp_itsm('user_name');
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['staff_manager','approval_delegate','approval_policy','approval_stage','workflow','workflow_run','workflow_endpoint','workflow_delivery','approval_request','approval_request_stage','custom_field','custom_value','ai_settings','ai_request'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['staff_manager','approval_delegate','approval_policy','approval_stage','workflow_version','approval_request_stage','approval_decision','custom_field'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['staff_manager','approval_delegate','approval_policy','approval_stage','workflow','workflow_version','workflow_run','workflow_run_step','workflow_endpoint','workflow_delivery','approval_request','approval_request_stage',
    'approval_decision','custom_field','custom_field_version','custom_value','ai_settings','ai_request'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['workflow_version','workflow_run_step','approval_decision','custom_field_version'] LOOP
    EXECUTE format('CREATE TRIGGER %I_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t, t);
    EXECUTE format('CREATE TRIGGER %I_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_change()', t, t);
  END LOOP;
END $$;
CREATE TRIGGER workflow_audit AFTER INSERT OR UPDATE OR DELETE ON workflow FOR EACH ROW EXECUTE FUNCTION audit_row('draft', 'next_run_at');
CREATE TRIGGER workflow_run_audit AFTER INSERT OR UPDATE OF status ON workflow_run FOR EACH ROW EXECUTE FUNCTION audit_row('seq', 'step_id', 'wait_kind', 'due_at', 'trigger_key', 'finished_at');
-- Schritte sind selbst das Protokoll; Fehler stehen zusätzlich im Audit
CREATE TRIGGER workflow_run_step_audit AFTER INSERT ON workflow_run_step FOR EACH ROW WHEN (NEW.result = 'failed') EXECUTE FUNCTION audit_row('seq');
CREATE TRIGGER workflow_endpoint_audit AFTER INSERT OR UPDATE OR DELETE ON workflow_endpoint FOR EACH ROW EXECUTE FUNCTION audit_row('secret');
CREATE TRIGGER workflow_delivery_audit AFTER INSERT OR UPDATE OF status ON workflow_delivery FOR EACH ROW EXECUTE FUNCTION audit_row('body');
CREATE TRIGGER approval_request_audit AFTER INSERT OR UPDATE OF status ON approval_request FOR EACH ROW EXECUTE FUNCTION audit_row('fingerprint', 'excluded', 'run_seq');
CREATE TRIGGER custom_field_version_audit AFTER INSERT ON custom_field_version FOR EACH ROW EXECUTE FUNCTION audit_row('definition');
-- Schlüssel erscheinen nie im Protokoll; ihre Änderung schreibt die Anwendung als eigenes Ereignis
CREATE TRIGGER ai_settings_audit AFTER INSERT OR UPDATE OR DELETE ON ai_settings FOR EACH ROW EXECUTE FUNCTION audit_row('api_key');
CREATE TRIGGER ai_request_audit AFTER INSERT OR UPDATE OF status, used ON ai_request FOR EACH ROW EXECUTE FUNCTION audit_row('sent', 'result');

-- Kunden sehen freigegebene Felder an Datensätzen, die sie selbst sehen dürfen; die Unterabfragen laufen unter ihren eigenen Zeilenrechten
CREATE POLICY external_read ON custom_field FOR SELECT USING (tenant_id = current_tenant() AND current_partner() IS NOT NULL AND customer_visible AND active);
CREATE POLICY external_read ON custom_value FOR SELECT USING (tenant_id = current_tenant() AND current_partner() IS NOT NULL
  AND EXISTS (SELECT 1 FROM custom_field f WHERE f.id = field_id)
  AND CASE object
    WHEN 'ticket' THEN EXISTS (SELECT 1 FROM task t WHERE t.id = record_id AND t.partner_id = current_partner())
    WHEN 'partner' THEN record_id = current_partner()
    WHEN 'asset' THEN EXISTS (SELECT 1 FROM configuration_item t WHERE t.id = record_id AND t.partner_id = current_partner())
    WHEN 'order' THEN EXISTS (SELECT 1 FROM service_order t WHERE t.id = record_id AND t.partner_id = current_partner())
    WHEN 'contract' THEN EXISTS (SELECT 1 FROM contract t WHERE t.id = record_id AND t.partner_id = current_partner())
    ELSE false END);

GRANT SELECT, INSERT, UPDATE, DELETE ON staff_manager, approval_delegate, approval_stage, custom_value TO nexora_app;
GRANT SELECT, INSERT, UPDATE ON approval_policy, workflow, workflow_run, workflow_endpoint, workflow_delivery, custom_field, ai_request TO nexora_app;
GRANT SELECT, INSERT ON workflow_version, workflow_run_step TO nexora_app;
GRANT SELECT, UPDATE ON ai_settings TO nexora_app;
-- Anfragen und Entscheidungen entstehen nur über die geprüften Funktionen
GRANT SELECT ON approval_request, approval_request_stage, approval_decision, custom_field_version TO nexora_app;

CREATE FUNCTION schedule_workflow_jobs() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO job (tenant_id, kind, key, ref_id, payload, max_attempts)
    SELECT w.tenant_id, 'workflow.schedule', 'workflow.schedule:' || w.id || ':' || extract(epoch FROM w.next_run_at)::bigint, w.id, jsonb_build_object('at', w.next_run_at), 5
    FROM workflow w WHERE w.active AND w.trigger_kind = 'schedule' AND w.next_run_at <= now()
  ON CONFLICT (tenant_id, key) DO NOTHING;
  INSERT INTO job (tenant_id, kind, key, max_attempts)
    SELECT DISTINCT s.tenant_id, 'workflow.due', 'workflow.due', 3 FROM approval_request_stage s WHERE s.status = 'active' AND s.escalated_at IS NULL AND s.due_at <= now()
  ON CONFLICT (tenant_id, key) DO UPDATE SET status = 'queued', run_at = now(), attempts = 0 WHERE job.status IN ('done', 'failed', 'discarded');
  DELETE FROM ai_request WHERE created_at < now() - interval '90 days';
END $$;
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['wf_record(text, uuid)', 'approval_deciders(uuid)', 'approval_measure(text, uuid, text)', 'approval_fingerprint(text, uuid)', 'approval_required(text, uuid)', 'approval_granted(text, uuid)', 'approval_event(uuid, text)',
    'activate_approval_stage(uuid)', 'open_approval(uuid, text, uuid, text, uuid, uuid, text, integer)', 'decide_approval(uuid, integer, boolean, text)', 'cancel_approval(uuid)', 'escalate_approvals()', 'publish_custom_values(uuid, uuid)', 'schedule_workflow_jobs()'] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['wf_record(text, uuid)', 'approval_deciders(uuid)', 'approval_measure(text, uuid, text)', 'approval_required(text, uuid)', 'approval_granted(text, uuid)',
    'open_approval(uuid, text, uuid, text, uuid, uuid, text, integer)', 'decide_approval(uuid, integer, boolean, text)', 'cancel_approval(uuid)', 'escalate_approvals()', 'schedule_workflow_jobs()'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO nexora_app', f);
  END LOOP;
END $$;

CREATE FUNCTION provision_workflow(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO ai_settings (tenant_id) VALUES (p_tenant);
$$;
REVOKE EXECUTE ON FUNCTION provision_workflow(uuid) FROM PUBLIC;
SELECT provision_workflow(id) FROM tenant;
