-- Controlling und Berichte: Faktensicht auf Belegzeilen, Kostensätze je Rolle, Planwerte, Annahmen, Berichte und deren Versand.
-- Es gibt keine zweite Datenhaltung: jede Kennzahl entsteht beim Abruf aus den Originalbelegen.

-- ── Interne Kostensätze: zusätzlich je Rolle (Qualifikation) ──
ALTER TABLE internal_rate ADD COLUMN qualification_id uuid,
  ADD FOREIGN KEY (tenant_id, qualification_id) REFERENCES qualification (tenant_id, id),
  ADD CONSTRAINT internal_rate_scope CHECK (num_nonnulls(user_id, qualification_id) <= 1);
DO $$
DECLARE n text;
BEGIN
  SELECT conname INTO STRICT n FROM pg_constraint WHERE conrelid = 'internal_rate'::regclass AND contype = 'u' AND pg_get_constraintdef(oid) LIKE '%valid_from%';
  EXECUTE format('ALTER TABLE internal_rate DROP CONSTRAINT %I', n);
END $$;
ALTER TABLE internal_rate ADD CONSTRAINT internal_rate_once UNIQUE NULLS NOT DISTINCT (tenant_id, user_id, qualification_id, valid_from);
CREATE INDEX internal_rate_qualification_idx ON internal_rate (tenant_id, qualification_id) WHERE qualification_id IS NOT NULL;

-- Einzige Regel für den internen Satz einer Person: eigener Satz vor Satz der Rolle vor allgemeinem Satz, jeweils der jüngste gültige
-- (bei gleichem Beginn der höhere). Zeitscheiben [valid_from, valid_to), damit große Zeiträume ohne Einzelabfrage je Buchung rechnen.
CREATE VIEW internal_rate_span WITH (security_invoker = true) AS
WITH mark AS (
  SELECT m.tenant_id, m.user_id, r.valid_from AS day FROM membership m JOIN internal_rate r ON r.tenant_id = m.tenant_id AND (r.user_id = m.user_id OR r.user_id IS NULL) WHERE m.partner_id IS NULL
  UNION
  SELECT q.tenant_id, q.user_id, q.valid_until + 1 FROM user_qualification q WHERE q.valid_until IS NOT NULL)
SELECT k.tenant_id, k.user_id, k.day AS valid_from, lead(k.day) OVER (PARTITION BY k.tenant_id, k.user_id ORDER BY k.day) AS valid_to,
  (SELECT x.rate FROM internal_rate x
   WHERE x.tenant_id = k.tenant_id AND x.valid_from <= k.day AND (x.user_id = k.user_id OR (x.user_id IS NULL AND (x.qualification_id IS NULL OR EXISTS (
     SELECT 1 FROM user_qualification q WHERE q.tenant_id = k.tenant_id AND q.user_id = k.user_id AND q.qualification_id = x.qualification_id AND (q.valid_until IS NULL OR q.valid_until >= k.day)))))
   ORDER BY x.user_id IS NULL, x.qualification_id IS NULL, x.valid_from DESC, x.rate DESC LIMIT 1) AS rate
FROM mark k;
GRANT SELECT ON internal_rate_span TO nexora_app;

-- ── Zuordnung der Belege zu Projekt und Vertrag ──
-- wie im Projektmodul: unmittelbar verknüpfter Auftrag, sonst über das verknüpfte Ticket
CREATE VIEW ctl_order_project WITH (security_invoker = true) AS
SELECT o.tenant_id, o.id AS order_id, coalesce(d.project_id, t.project_id) AS project_id
FROM service_order o LEFT JOIN project_link d ON d.tenant_id = o.tenant_id AND d.order_id = o.id LEFT JOIN project_link t ON t.tenant_id = o.tenant_id AND t.task_id = o.task_id
WHERE coalesce(d.project_id, t.project_id) IS NOT NULL;

CREATE VIEW ctl_billable_target WITH (security_invoker = true) AS
SELECT b.tenant_id, b.id AS billable_id, b.service_from, b.service_to, b.cost_center_id,
  CASE WHEN b.reference_type = 'contract' THEN b.reference_id ELSE s.contract_id END AS contract_id,
  CASE WHEN b.reference_type = 'project' THEN b.reference_id ELSE coalesce(p.project_id, l.project_id, r.project_id, z.project_id) END AS project_id
FROM billable_item b
  -- nach einem Storno zählt die Herkunft der ursprünglichen Leistung
  LEFT JOIN billable_item o ON b.source_type = 'invoice_cancellation' AND o.tenant_id = b.tenant_id AND o.id = b.source_id
  LEFT JOIN service_settlement s ON s.tenant_id = b.tenant_id AND s.status = 'active' AND s.source_type = coalesce(o.source_type, b.source_type) AND s.source_id = coalesce(o.source_id, b.source_id)
  LEFT JOIN ctl_order_project p ON b.reference_type = 'service_order' AND p.tenant_id = b.tenant_id AND p.order_id = b.reference_id
  LEFT JOIN project_link l ON b.reference_type = 'ticket' AND l.tenant_id = b.tenant_id AND l.task_id = b.reference_id
  LEFT JOIN (SELECT t.tenant_id, t.billable_id, g.project_id FROM sales_transfer t JOIN project_billing g ON g.tenant_id = t.tenant_id AND g.transfer_id = t.id WHERE t.withdrawn_at IS NULL) r ON r.tenant_id = b.tenant_id AND r.billable_id = b.id
  LEFT JOIN (SELECT DISTINCT ON (t.tenant_id, t.billable_id) t.tenant_id, t.billable_id, y.project_id FROM sales_transfer t JOIN service_settlement y ON y.tenant_id = t.tenant_id AND y.transfer_id = t.id AND y.status = 'active'
    WHERE t.withdrawn_at IS NULL AND y.project_id IS NOT NULL) z ON z.tenant_id = b.tenant_id AND z.billable_id = b.id;

-- Kopfrabatt je Rechnungsposition: größter Rest, bei Gleichstand die frühere Position – dieselbe Verteilung wie im Finanzjournal (allocate)
CREATE VIEW ctl_invoice_discount WITH (security_invoker = true) AS
WITH part AS (
  SELECT x.tenant_id, x.id, x.invoice_id, x.tax_category, x.tax_rate, x.position, sign(t.discount) AS sign, abs(t.discount) * 100 AS cents, abs(x.net_amount) AS weight,
    sum(abs(x.net_amount)) OVER w AS total, row_number() OVER (PARTITION BY x.tenant_id, x.invoice_id, x.tax_category, x.tax_rate ORDER BY x.position) AS first
  FROM invoice_tax t JOIN invoice_item x ON x.tenant_id = t.tenant_id AND x.invoice_id = t.invoice_id AND x.tax_category = t.category AND x.tax_rate = t.rate AND x.kind = 'item'
  WHERE t.discount <> 0 WINDOW w AS (PARTITION BY x.tenant_id, x.invoice_id, x.tax_category, x.tax_rate)),
split AS (SELECT p.*, CASE WHEN total = 0 THEN CASE WHEN first = 1 THEN cents ELSE 0 END ELSE div(cents * weight, total) END AS base, CASE WHEN total = 0 THEN 0 ELSE mod(cents * weight, total) END AS rest FROM part p)
SELECT tenant_id, id AS item_id,
  (sign * (base + CASE WHEN row_number() OVER (PARTITION BY tenant_id, invoice_id, tax_category, tax_rate ORDER BY rest DESC, position)
    <= cents - sum(base) OVER (PARTITION BY tenant_id, invoice_id, tax_category, tax_rate) THEN 1 ELSE 0 END) / 100)::numeric(14,2) AS discount
FROM split;

-- ── Faktensicht: eine Zeile je Belegzeile ──
-- measure: revenue, advance (Anzahlung und deren Abzug), material, external, labour (Kunden- und Projektzeit), labour_internal, overhead (keinem Kunden, Vertrag oder Projekt zugeordnet)
-- day = Belegdatum, service_from/service_to = Leistungszeitraum, issue = fehlende Bewertung
CREATE VIEW ctl_fact WITH (security_invoker = true) AS
SELECT x.tenant_id, CASE WHEN x.kind = 'deduction' OR coalesce(io.kind, i.kind) = 'advance' THEN 'advance' ELSE 'revenue' END AS measure,
  'invoice' AS doc_type, i.id AS doc_id, x.id AS line_id, x.name AS label, i.invoice_date AS day,
  coalesce(x.service_from, i.service_from, i.invoice_date) AS service_from, coalesce(x.service_to, i.service_to, x.service_from, i.service_from, i.invoice_date) AS service_to,
  (x.net_amount - coalesce(d.discount, 0))::numeric(14,2) AS amount, 0 AS minutes, i.partner_id, g.contract_id, j.id AS project_id, NULL::uuid AS user_id,
  coalesce(x.cost_center_id, co.cost_center_id, g.cost_center_id, j.cost_center_id) AS cost_center_id, coalesce(x.product_id, co.product_id) AS product_id, '' AS issue
FROM invoice i JOIN invoice_item x ON x.tenant_id = i.tenant_id AND x.invoice_id = i.id
  LEFT JOIN invoice io ON io.tenant_id = i.tenant_id AND io.id = i.corrects_id
  LEFT JOIN invoice_item co ON co.tenant_id = x.tenant_id AND co.id = x.corrects_item_id
  LEFT JOIN ctl_invoice_discount d ON d.tenant_id = x.tenant_id AND d.item_id = x.id
  LEFT JOIN ctl_billable_target g ON g.tenant_id = x.tenant_id AND g.billable_id = coalesce(x.billable_item_id, co.billable_item_id)
  LEFT JOIN project j ON j.tenant_id = i.tenant_id AND j.id = g.project_id
WHERE i.status = 'issued'
UNION ALL
-- Material aus dem Lager: Ausgabe abzüglich Rückgabe zum Einstandswert
SELECT m.tenant_id, CASE WHEN m.partner_id IS NULL THEN 'overhead' ELSE 'material' END, m.document_type, m.document_id, m.id, a.name, (m.created_at AT TIME ZONE 'Europe/Berlin')::date, (m.created_at AT TIME ZONE 'Europe/Berlin')::date, (m.created_at AT TIME ZONE 'Europe/Berlin')::date,
  coalesce(m.unit_cost * (m.quantity - coalesce(b.quantity, 0)), 0)::numeric(14,2), 0, m.partner_id, NULL, p.project_id, NULL, coalesce(m.cost_center_id, j.cost_center_id), m.product_id, CASE WHEN m.unit_cost IS NULL THEN 'uncosted' ELSE '' END
FROM stock_movement m JOIN product a ON a.tenant_id = m.tenant_id AND a.id = m.product_id
  LEFT JOIN (SELECT tenant_id, origin_id, sum(quantity) AS quantity FROM stock_movement WHERE kind = 'issue_return' GROUP BY 1, 2) b ON b.tenant_id = m.tenant_id AND b.origin_id = m.id
  LEFT JOIN (SELECT tenant_id, reverses_id FROM stock_movement WHERE reverses_id IS NOT NULL) v ON v.tenant_id = m.tenant_id AND v.reverses_id = m.id
  LEFT JOIN ctl_order_project p ON m.document_type = 'service_order' AND p.tenant_id = m.tenant_id AND p.order_id = m.document_id
  LEFT JOIN project j ON j.tenant_id = m.tenant_id AND j.id = p.project_id
WHERE m.kind IN ('issue_service', 'issue_warranty', 'issue_consumable') AND m.quantity > coalesce(b.quantity, 0) AND v.reverses_id IS NULL
UNION ALL
-- Lieferungen und Kundenrückgaben
SELECT m.tenant_id, 'material', 'delivery', h.id, m.id, a.name, (m.created_at AT TIME ZONE 'Europe/Berlin')::date, (m.created_at AT TIME ZONE 'Europe/Berlin')::date, (m.created_at AT TIME ZONE 'Europe/Berlin')::date,
  coalesce(CASE WHEN m.kind = 'delivery_return' THEN -1 ELSE 1 END * m.unit_cost * m.quantity, 0)::numeric(14,2), 0, h.partner_id, NULL, j.id, NULL, coalesce(m.cost_center_id, j.cost_center_id), m.product_id, CASE WHEN m.unit_cost IS NULL THEN 'uncosted' ELSE '' END
FROM stock_movement m JOIN delivery h ON h.tenant_id = m.tenant_id AND h.id = m.document_id JOIN product a ON a.tenant_id = m.tenant_id AND a.id = m.product_id
  LEFT JOIN (SELECT tenant_id, reverses_id FROM stock_movement WHERE reverses_id IS NOT NULL) v ON v.tenant_id = m.tenant_id AND v.reverses_id = m.id
  LEFT JOIN project j ON j.tenant_id = h.tenant_id AND j.source_document_id = h.sales_document_id
WHERE m.document_type = 'delivery' AND m.kind IN ('delivery', 'delivery_return') AND v.reverses_id IS NULL
UNION ALL
-- Kosten an Auftragspositionen
SELECT x.tenant_id, CASE WHEN x.kind = 'material' THEN 'material' ELSE 'external' END, 'service_order', x.order_id, x.id, x.description, x.incurred_on, x.incurred_on, x.incurred_on, x.cost::numeric(14,2), 0, x.partner_id, s.contract_id, p.project_id, NULL, j.cost_center_id, NULL, ''
FROM service_order_position x
  LEFT JOIN service_settlement s ON s.tenant_id = x.tenant_id AND s.source_type = 'service_order_position' AND s.source_id = x.id AND s.status = 'active'
  LEFT JOIN ctl_order_project p ON p.tenant_id = x.tenant_id AND p.order_id = x.order_id LEFT JOIN project j ON j.tenant_id = x.tenant_id AND j.id = p.project_id
WHERE x.cost IS NOT NULL
UNION ALL
-- Von Hand erfasste Projektkosten
SELECT x.tenant_id, x.kind, 'project', x.project_id, x.id, x.name, x.day, x.day, x.day, x.amount, 0, j.partner_id, NULL, x.project_id, NULL, j.cost_center_id, NULL, ''
FROM project_cost x JOIN project j ON j.tenant_id = x.tenant_id AND j.id = x.project_id
UNION ALL
-- Eingangsrechnungen, soweit freigegeben aufgeteilt
SELECT l.tenant_id, CASE WHEN coalesce(l.partner_id, l.contract_id, l.order_id, l.project_id) IS NULL THEN 'overhead' WHEN i.category = 'goods' THEN 'material' ELSE 'external' END, 'supplier_invoice', h.id, l.id, i.name, h.invoice_date, l.service_from, l.service_to,
  l.amount, 0, coalesce(l.partner_id, k.partner_id, o.partner_id, j.partner_id), l.contract_id, coalesce(l.project_id, p.project_id), NULL, coalesce(l.cost_center_id, i.cost_center_id, j.cost_center_id), i.product_id, ''
FROM cost_allocation_line l JOIN cost_allocation a ON a.tenant_id = l.tenant_id AND a.id = l.allocation_id AND a.status = 'approved'
  JOIN supplier_invoice_item i ON i.tenant_id = a.tenant_id AND i.id = a.invoice_item_id JOIN supplier_invoice h ON h.tenant_id = i.tenant_id AND h.id = i.invoice_id
  LEFT JOIN contract k ON k.tenant_id = l.tenant_id AND k.id = l.contract_id LEFT JOIN service_order o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
  LEFT JOIN ctl_order_project p ON p.tenant_id = l.tenant_id AND p.order_id = l.order_id LEFT JOIN project j ON j.tenant_id = l.tenant_id AND j.id = coalesce(l.project_id, p.project_id)
UNION ALL
-- Nicht aufgeteilte Eingangsrechnungen; Lagerware wird erst mit der Ausgabe zu Kosten
SELECT i.tenant_id, CASE WHEN s.partner_id IS NULL THEN 'overhead' WHEN i.category = 'goods' THEN 'material' ELSE 'external' END, 'supplier_invoice', h.id, i.id, i.name, h.invoice_date,
  coalesce(i.service_from, h.service_from, h.invoice_date), coalesce(i.service_to, h.service_to, i.service_from, h.service_from, h.invoice_date),
  supplier_item_cost(h.kind, i.net_amount)::numeric(14,2), 0, s.partner_id, NULL, j.id, NULL, coalesce(i.cost_center_id, q.cost_center_id, j.cost_center_id), i.product_id, ''
FROM supplier_invoice_item i JOIN supplier_invoice h ON h.tenant_id = i.tenant_id AND h.id = i.invoice_id AND h.status = 'approved'
  LEFT JOIN product a ON a.tenant_id = i.tenant_id AND a.id = i.product_id
  LEFT JOIN purchase_order_item q ON q.tenant_id = i.tenant_id AND q.id = i.order_item_id LEFT JOIN sales_item s ON s.tenant_id = q.tenant_id AND s.id = q.sales_item_id
  LEFT JOIN project j ON j.tenant_id = s.tenant_id AND j.source_document_id = s.document_id
WHERE NOT (i.category = 'goods' AND coalesce(a.stocked, false)) AND NOT EXISTS (SELECT 1 FROM cost_allocation c WHERE c.tenant_id = i.tenant_id AND c.invoice_item_id = i.id AND c.status = 'approved')
UNION ALL
-- Eigene Zeit zum internen Satz des Tages, je Buchung gerundet
SELECT e.tenant_id, CASE WHEN e.partner_id IS NULL AND e.project_id IS NULL THEN 'labour_internal' ELSE 'labour' END,
  CASE WHEN e.order_id IS NOT NULL THEN 'service_order' WHEN e.task_id IS NOT NULL THEN 'ticket' WHEN e.project_id IS NOT NULL THEN 'project' ELSE 'time' END, coalesce(e.order_id, e.task_id, e.project_id), e.id, e.description, e.day, e.day, e.day,
  coalesce(round((e.work_seconds + e.travel_seconds) * r.rate / 3600, 2), 0)::numeric(14,2), round((e.work_seconds + e.travel_seconds) / 60.0)::int, e.partner_id, s.contract_id, coalesce(e.project_id, p.project_id, t.project_id), e.user_id,
  coalesce(e.cost_center_id, j.cost_center_id), NULL, CASE WHEN r.rate IS NULL AND e.work_seconds + e.travel_seconds > 0 THEN 'unrated' ELSE '' END
FROM time_entry e
  LEFT JOIN internal_rate_span r ON r.tenant_id = e.tenant_id AND r.user_id = e.user_id AND e.day >= r.valid_from AND (r.valid_to IS NULL OR e.day < r.valid_to)
  LEFT JOIN service_settlement s ON s.tenant_id = e.tenant_id AND s.source_type = 'time_entry' AND s.source_id = e.id AND s.status = 'active'
  LEFT JOIN ctl_order_project p ON p.tenant_id = e.tenant_id AND p.order_id = e.order_id LEFT JOIN project_link t ON t.tenant_id = e.tenant_id AND t.task_id = e.task_id
  LEFT JOIN project j ON j.tenant_id = e.tenant_id AND j.id = coalesce(e.project_id, p.project_id, t.project_id)
WHERE e.status <> 'rejected';
GRANT SELECT ON ctl_order_project, ctl_billable_target, ctl_invoice_discount, ctl_fact TO nexora_app;

-- Bis einschließlich p_day verbrauchter Anteil eines Betrags über [p_from, p_to], taggenau. Differenzen zweier Stände ergeben ohne Rundungsrest den Anteil dazwischen.
CREATE FUNCTION ctl_accrued(p_amount numeric, p_from date, p_to date, p_day date) RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT CASE WHEN p_day >= p_to THEN p_amount WHEN p_day < p_from THEN 0 ELSE round(p_amount * (p_day - p_from + 1) / (p_to - p_from + 1), 2) END $$;

CREATE INDEX time_entry_day_idx ON time_entry (tenant_id, day) WHERE status <> 'rejected';
CREATE INDEX stock_movement_cost_idx ON stock_movement (tenant_id, ((created_at AT TIME ZONE 'Europe/Berlin')::date)) WHERE kind IN ('issue_service', 'issue_warranty', 'issue_consumable', 'delivery', 'delivery_return');
CREATE INDEX supplier_invoice_day_idx ON supplier_invoice (tenant_id, invoice_date) WHERE status = 'approved';
CREATE INDEX service_order_position_day_idx ON service_order_position (tenant_id, incurred_on) WHERE cost IS NOT NULL;

-- ── Annahmen der Cashflow-Vorschau ──
CREATE TABLE ctl_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant UNIQUE,
  weeks integer NOT NULL DEFAULT 13 CHECK (weeks BETWEEN 4 AND 26),
  -- eigener Anfangsbestand; leer: letzter eingelesener Kontoauszug
  opening_balance numeric(14,2),
  opening_on date,
  -- Kunden zahlen im Mittel so viele Tage nach Fälligkeit
  delay_days integer NOT NULL DEFAULT 7 CHECK (delay_days BETWEEN 0 AND 120),
  -- Anteil, mit dem mehr als 90 Tage überfällige Forderungen noch eingehen
  old_percent numeric(5,2) NOT NULL DEFAULT 50 CHECK (old_percent BETWEEN 0 AND 100),
  -- Tage von heute bis zur Rechnung über offene Leistungen
  invoice_days integer NOT NULL DEFAULT 14 CHECK (invoice_days BETWEEN 0 AND 120),
  -- Zahlungsziel, wenn weder Kunde noch Lieferant eines hat
  net_days integer NOT NULL DEFAULT 14 CHECK (net_days BETWEEN 0 AND 120),
  tax_percent numeric(5,2) NOT NULL DEFAULT 19 CHECK (tax_percent BETWEEN 0 AND 30),
  -- ab wie vielen Personen die Auslastung des Teams ohne Personenrecht erscheint
  team_minimum integer NOT NULL DEFAULT 3 CHECK (team_minimum BETWEEN 2 AND 20),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK ((opening_balance IS NULL) = (opening_on IS NULL))
);
CREATE TABLE ctl_recurring_cost (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  -- Zahlbetrag brutto
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  interval_months integer NOT NULL DEFAULT 1 CHECK (interval_months IN (1, 2, 3, 6, 12)),
  first_on date NOT NULL,
  last_on date,
  cost_center_id uuid,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (last_on >= first_on),
  FOREIGN KEY (tenant_id, cost_center_id) REFERENCES cost_center (tenant_id, id)
);

-- ── Planwerte mit Fassungen ──
CREATE TABLE ctl_plan (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  year integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  revision integer NOT NULL CHECK (revision > 0),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
  activated_by_name text NOT NULL DEFAULT '',
  activated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, year, revision),
  CHECK ((status = 'draft') = (activated_at IS NULL))
);
CREATE UNIQUE INDEX ctl_plan_one_active ON ctl_plan (tenant_id, year) WHERE status = 'active';
CREATE TABLE ctl_plan_value (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  plan_id uuid NOT NULL,
  month integer NOT NULL CHECK (month BETWEEN 1 AND 12),
  metric text NOT NULL CHECK (metric IN ('revenue', 'material', 'external', 'labour', 'overhead')),
  -- leer: keiner Kostenstelle zugeordnet; der Plan des Betriebs ist die Summe aller Zeilen
  cost_center_id uuid,
  amount numeric(14,2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE NULLS NOT DISTINCT (tenant_id, plan_id, month, metric, cost_center_id),
  FOREIGN KEY (tenant_id, plan_id) REFERENCES ctl_plan (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, cost_center_id) REFERENCES cost_center (tenant_id, id)
);
-- Eine freigegebene Fassung bleibt, wie sie war; Änderungen brauchen eine neue Fassung.
CREATE FUNCTION guard_ctl_plan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'plan is final' USING ERRCODE = 'NX211'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status <> 'draft' AND (NEW.year, NEW.revision, NEW.name) IS DISTINCT FROM (OLD.year, OLD.revision, OLD.name)
    OR (OLD.status, NEW.status) NOT IN (('draft', 'draft'), ('draft', 'active'), ('active', 'active'), ('active', 'archived'), ('archived', 'archived'), ('archived', 'active'))
    THEN RAISE EXCEPTION 'plan is final' USING ERRCODE = 'NX211'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ctl_plan_guard BEFORE UPDATE OR DELETE ON ctl_plan FOR EACH ROW EXECUTE FUNCTION guard_ctl_plan();
CREATE FUNCTION guard_ctl_plan_value() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
BEGIN
  IF EXISTS (SELECT 1 FROM ctl_plan WHERE tenant_id = r.tenant_id AND id = r.plan_id AND status <> 'draft') THEN RAISE EXCEPTION 'plan is final' USING ERRCODE = 'NX211'; END IF;
  RETURN r;
END $$;
CREATE TRIGGER ctl_plan_value_guard BEFORE INSERT OR UPDATE OR DELETE ON ctl_plan_value FOR EACH ROW EXECUTE FUNCTION guard_ctl_plan_value();

-- ── Berichte ──
CREATE TABLE ctl_report (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  owner_id uuid NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  description text NOT NULL DEFAULT '',
  -- table: Generator auf dem Feldkatalog; monthly: Monatsübersicht
  kind text NOT NULL DEFAULT 'table' CHECK (kind IN ('table', 'monthly')),
  definition jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(definition) = 'object' AND pg_column_size(definition) <= 8000),
  shared boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX ctl_report_owner_idx ON ctl_report (tenant_id, owner_id);
CREATE TABLE ctl_report_schedule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  report_id uuid NOT NULL,
  frequency text NOT NULL CHECK (frequency IN ('weekly', 'monthly')),
  -- Wochentag 1 bis 7 oder Tag im Monat; kürzere Monate laufen am letzten Tag
  day integer NOT NULL,
  format text NOT NULL CHECK (format IN ('csv', 'xlsx', 'pdf')),
  active boolean NOT NULL DEFAULT true,
  active_from date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, report_id),
  CHECK (day BETWEEN 1 AND CASE frequency WHEN 'weekly' THEN 7 ELSE 31 END),
  FOREIGN KEY (tenant_id, report_id) REFERENCES ctl_report (tenant_id, id) ON DELETE CASCADE
);
CREATE TABLE ctl_report_recipient (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  schedule_id uuid NOT NULL,
  user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, schedule_id, user_id),
  FOREIGN KEY (tenant_id, schedule_id) REFERENCES ctl_report_schedule (tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX ctl_report_recipient_user_idx ON ctl_report_recipient (tenant_id, user_id);
-- Ergebnis eines Laufs je Empfänger, gerechnet mit dessen Rechten; nach 90 Tagen gelöscht
CREATE TABLE ctl_report_file (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  report_id uuid,
  user_id uuid NOT NULL,
  run_on date NOT NULL,
  report_name text NOT NULL,
  name text NOT NULL,
  mime text NOT NULL,
  content bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, report_id, user_id, run_on),
  FOREIGN KEY (tenant_id, report_id) REFERENCES ctl_report (tenant_id, id) ON DELETE SET NULL (report_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX ctl_report_file_user_idx ON ctl_report_file (tenant_id, user_id, created_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ctl_settings','ctl_recurring_cost','ctl_plan','ctl_plan_value','ctl_report','ctl_report_schedule','ctl_report_recipient','ctl_report_file'] LOOP
    IF t NOT IN ('ctl_report_recipient', 'ctl_report_file') THEN EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t); END IF;
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row(%s)', t, t, CASE t WHEN 'ctl_report_file' THEN '''content''' ELSE '' END);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['ctl_settings','ctl_recurring_cost','ctl_plan','ctl_plan_value'] LOOP
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO nexora_app', t);
  END LOOP;
END $$;
REVOKE INSERT, DELETE ON ctl_settings FROM nexora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ctl_report, ctl_report_schedule TO nexora_app;
GRANT SELECT, INSERT, DELETE ON ctl_report_recipient TO nexora_app;
GRANT SELECT, INSERT ON ctl_report_file TO nexora_app;
-- Eigene Berichte und geteilte sehen, nur eigene ändern; ohne Benutzer läuft der Hintergrunddienst.
CREATE POLICY report_read ON ctl_report FOR SELECT USING (tenant_id = current_tenant() AND current_partner() IS NULL AND (shared OR owner_id = current_actor() OR current_actor() IS NULL));
CREATE POLICY report_insert ON ctl_report FOR INSERT WITH CHECK (tenant_id = current_tenant() AND current_partner() IS NULL AND owner_id = current_actor());
CREATE POLICY report_update ON ctl_report FOR UPDATE USING (tenant_id = current_tenant() AND current_partner() IS NULL AND owner_id = current_actor());
CREATE POLICY report_delete ON ctl_report FOR DELETE USING (tenant_id = current_tenant() AND current_partner() IS NULL AND owner_id = current_actor());
CREATE POLICY schedule_owner ON ctl_report_schedule USING (tenant_id = current_tenant() AND current_partner() IS NULL AND (current_actor() IS NULL OR EXISTS (SELECT 1 FROM ctl_report r WHERE r.id = report_id AND r.owner_id = current_actor())));
CREATE POLICY recipient_owner ON ctl_report_recipient USING (tenant_id = current_tenant() AND current_partner() IS NULL AND EXISTS (SELECT 1 FROM ctl_report_schedule s WHERE s.id = schedule_id));
CREATE POLICY file_own ON ctl_report_file USING (tenant_id = current_tenant() AND current_partner() IS NULL AND (user_id = current_actor() OR current_actor() IS NULL));

-- Geplante Berichte ab 6 Uhr Ortszeit; ein versäumter Termin wird bis zu einer Woche nachgeholt.
CREATE FUNCTION schedule_controlling_jobs() RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO job (tenant_id, kind, key, ref_id, payload, max_attempts)
    SELECT x.tenant_id, 'controlling.report', 'controlling.report:' || x.id || ':' || x.due, x.id, jsonb_build_object('day', x.due), 4
    FROM (
      SELECT s.id, s.tenant_id, s.active_from, d.today, CASE s.frequency WHEN 'weekly' THEN d.today - ((extract(isodow FROM d.today)::int - s.day + 7) % 7)
        ELSE (SELECT max(least(m::date + s.day - 1, (m + interval '1 month')::date - 1)) FILTER (WHERE least(m::date + s.day - 1, (m + interval '1 month')::date - 1) <= d.today)
              FROM (VALUES (date_trunc('month', d.today::timestamp)), (date_trunc('month', d.today::timestamp) - interval '1 month')) v(m)) END AS due
      FROM ctl_report_schedule s JOIN tenant n ON n.id = s.tenant_id CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE n.time_zone - interval '6 hours')::date AS today) d
      WHERE s.active) x
    WHERE x.due >= x.active_from AND x.due > x.today - 7
  ON CONFLICT (tenant_id, key) DO NOTHING;
  DELETE FROM ctl_report_file WHERE created_at < now() - interval '90 days';
END $$;
REVOKE EXECUTE ON FUNCTION schedule_controlling_jobs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION schedule_controlling_jobs() TO nexora_app;

CREATE FUNCTION provision_controlling(p_tenant uuid) RETURNS void LANGUAGE sql AS $$ INSERT INTO ctl_settings (tenant_id) VALUES (p_tenant) $$;
REVOKE EXECUTE ON FUNCTION provision_controlling(uuid) FROM PUBLIC;
SELECT provision_controlling(id) FROM tenant;

UPDATE role SET permissions = permissions || CASE key
  WHEN 'owner' THEN '{controlling.read,controlling.write,controlling.rates,controlling.people}'::text[]
  WHEN 'accounting' THEN '{controlling.read,controlling.write,controlling.rates}'::text[]
  ELSE '{controlling.read}'::text[] END
WHERE key IN ('owner', 'accounting', 'auditor');
