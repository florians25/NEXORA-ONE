-- Eigene Kennzahlen auf der Startseite: Zahl der Treffer einer gespeicherten Listenansicht. Gezählt wird beim Anzeigen mit den Rechten der Person,
-- deshalb steht hier kein Ergebnis.
CREATE TABLE home_tile (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL DEFAULT current_actor(),
  list text NOT NULL CHECK (list ~ '^[a-z][a-z-]{0,39}$'),
  -- Leer, wenn die Ansicht gelöscht wurde: Die Kachel bleibt stehen und sagt es
  view_id uuid,
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 60),
  threshold integer CHECK (threshold BETWEEN 1 AND 1000000),
  position integer NOT NULL CHECK (position >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id),
  FOREIGN KEY (tenant_id, view_id) REFERENCES saved_view (tenant_id, id) ON DELETE SET NULL (view_id)
);
CREATE INDEX home_tile_user_idx ON home_tile (tenant_id, user_id, position);
CREATE INDEX home_tile_view_idx ON home_tile (tenant_id, view_id);
CREATE TRIGGER home_tile_touch BEFORE UPDATE ON home_tile FOR EACH ROW EXECUTE FUNCTION touch_row();
-- Die selbst vergebene Bezeichnung bleibt wie bei den Ansichten außerhalb des Protokolls
CREATE TRIGGER home_tile_audit AFTER INSERT OR UPDATE OR DELETE ON home_tile FOR EACH ROW EXECUTE FUNCTION audit_row('title');
ALTER TABLE home_tile ENABLE ROW LEVEL SECURITY;
CREATE POLICY own ON home_tile USING (tenant_id = current_tenant() AND user_id = current_actor() AND current_partner() IS NULL);
GRANT SELECT, INSERT, UPDATE, DELETE ON home_tile TO nexora_app;

-- Mehrfachaktionen brauchen je Zeile die Fassung für If-Match
CREATE OR REPLACE VIEW repair_list WITH (security_invoker = true) AS
  SELECT o.id, o.tenant_id, o.number, o.partner_id, b.name AS partner_name, o.ci_id, o.device_name, o.manufacturer, o.model, o.serial_number, o.symptom, o.status, o.outcome, o.billing, o.priority, o.assignee_id,
         u.display_name AS assignee_name, o.fault_code_id, f.code AS fault_code, o.received_at, o.desired_on, o.promised_on, o.finished_at, o.created_at, o.updated_at,
         o.status NOT IN ('ready', 'handed_over', 'closed', 'cancelled') AND coalesce(o.promised_on < (now() AT TIME ZONE 'Europe/Berlin')::date, false) AS overdue,
         o.status NOT IN ('ready', 'handed_over', 'closed', 'cancelled') AND EXISTS (SELECT 1 FROM repair_part_state p WHERE p.order_id = o.id AND p.issued + p.reserved < p.quantity) AS parts_missing,
         o.version
  FROM repair_order o JOIN business_partner b ON b.id = o.partner_id LEFT JOIN app_user u ON u.id = o.assignee_id LEFT JOIN repair_fault_code f ON f.id = o.fault_code_id;
CREATE OR REPLACE VIEW purchase_order_list WITH (security_invoker = true) AS
  SELECT o.id, o.tenant_id, o.number, o.revision, o.supplier_id, b.name AS supplier_name, o.status, o.order_date, o.expected_on, o.confirmed_on, o.announced_on, o.net_total, o.currency,
         o.created_by_name, o.ship_partner_id IS NOT NULL AS direct, o.created_at, o.updated_at,
         x.items, x.open_items, CASE WHEN x.wanted > 0 THEN least(100, floor(100 * x.received / x.wanted))::int ELSE 0 END AS received_percent,
         o.status = 'ordered' AND x.due < (now() AT TIME ZONE 'Europe/Berlin')::date AS overdue,
         coalesce((SELECT string_agg(DISTINCT f.number, ', ' ORDER BY f.number) FROM purchase_item_reference f WHERE f.order_id = o.id), '') AS reference,
         (SELECT count(*)::int FROM supply_reply_open n WHERE n.tenant_id = o.tenant_id AND n.document_id = o.id) AS new_replies,
         o.version
  FROM purchase_order o JOIN business_partner b ON b.id = o.supplier_id CROSS JOIN LATERAL (
    SELECT count(*)::int AS items, count(*) FILTER (WHERE g.open > 0)::int AS open_items, coalesce(sum(greatest(i.quantity - i.closed_quantity, 0)), 0) AS wanted,
           coalesce(sum(least(g.received, i.quantity)), 0) AS received, min(coalesce(i.confirmed_on, i.expected_on, o.expected_on)) FILTER (WHERE g.open > 0) AS due
    FROM purchase_order_item i JOIN purchase_order_item_progress g ON g.id = i.id WHERE i.tenant_id = o.tenant_id AND i.order_id = o.id) x;
