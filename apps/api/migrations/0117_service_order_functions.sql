-- Serviceauftrag: Angaben des Kunden für die Rechnung und interne Notizen des Teams.
ALTER TABLE service_order
  ADD COLUMN customer_order_no text NOT NULL DEFAULT '' CHECK (length(customer_order_no) <= 100),
  ADD COLUMN customer_user text NOT NULL DEFAULT '' CHECK (length(customer_user) <= 100),
  ADD COLUMN customer_cost_center text NOT NULL DEFAULT '' CHECK (length(customer_cost_center) <= 100);

CREATE TABLE service_order_note (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  order_id uuid NOT NULL,
  body text NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 5000),
  -- angeheftete Notizen stehen oben
  pinned boolean NOT NULL DEFAULT false,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, order_id) REFERENCES service_order (tenant_id, partner_id, id)
);
CREATE INDEX service_order_note_order_idx ON service_order_note (tenant_id, partner_id, order_id, created_at DESC);
CREATE TRIGGER service_order_note_touch BEFORE UPDATE ON service_order_note FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER service_order_note_audit AFTER INSERT OR UPDATE OR DELETE ON service_order_note FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER service_order_note_stamp BEFORE INSERT ON service_order_note FOR EACH ROW EXECUTE FUNCTION stamp_creator();
ALTER TABLE service_order_note ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_all ON service_order_note USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT, UPDATE, DELETE ON service_order_note TO nexora_app;
