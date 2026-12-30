-- Geplante Teile einer Reparatur enden auf einem von zwei Wegen: verwendet oder mit Begründung nicht verwendet.
-- quantity ist weiterhin der Bedarf; was nicht verwendet wurde, zählt nicht mehr dazu und steht mit Grund daneben.
ALTER TABLE repair_part ADD COLUMN unused numeric(14,3) NOT NULL DEFAULT 0 CHECK (unused >= 0), ADD COLUMN unused_reason text NOT NULL DEFAULT '' CHECK (length(unused_reason) <= 2000), ADD COLUMN unused_at timestamptz,
  DROP CONSTRAINT repair_part_quantity_check, ADD CONSTRAINT repair_part_quantity_check CHECK (quantity >= 0 AND quantity + unused > 0), ADD CONSTRAINT repair_part_unused_reason CHECK (unused = 0 OR (length(trim(unused_reason)) >= 10 AND unused_at IS NOT NULL));

-- Wohin nicht verwendete Teile gehen; leer: Nexora legt beim ersten Mal das Ersatzteillager an
ALTER TABLE repair_settings ADD COLUMN spare_location_id uuid, ADD CONSTRAINT repair_settings_spare_location_fk FOREIGN KEY (tenant_id, spare_location_id) REFERENCES stock_location (tenant_id, id);
CREATE INDEX repair_settings_spare_location_idx ON repair_settings (tenant_id, spare_location_id);

CREATE OR REPLACE VIEW repair_part_state WITH (security_invoker = true) AS
  SELECT p.id, p.tenant_id, p.version, p.order_id, p.product_id, a.number AS product_number, a.tracking, p.name, p.unit, p.quantity, p.unit_price,
         coalesce((SELECT sum(r.open_quantity) FROM stock_reservation r WHERE r.tenant_id = p.tenant_id AND r.repair_order_id = p.order_id AND r.product_id = p.product_id), 0)::numeric(14,3) AS reserved,
         coalesce((SELECT sum(CASE WHEN m.kind = 'issue_return' THEN -m.quantity ELSE m.quantity END) FROM stock_movement m
           WHERE m.tenant_id = p.tenant_id AND m.document_type = 'repair' AND m.document_id = p.order_id AND m.document_item_id = p.id AND m.kind IN ('issue_service', 'issue_warranty', 'issue_return')), 0)::numeric(14,3) AS issued,
         coalesce((SELECT sum(q.quantity) FROM purchase_request q WHERE q.tenant_id = p.tenant_id AND q.repair_order_id = p.order_id AND q.product_id = p.product_id AND q.status <> 'cancelled'
           -- vollständig geliefert ist kein offener Bedarf mehr
           AND NOT EXISTS (SELECT 1 FROM purchase_order_item_progress g WHERE g.id = q.order_item_id AND g.open <= 0)), 0)::numeric(14,3) AS requested,
         p.unused, p.unused_reason, p.unused_at
  FROM repair_part p JOIN product a ON a.id = p.product_id;
