-- Lieferant meldet seine Lieferung selbst: persönlicher Link zur Bestellung ohne Anmeldung. Daraus entsteht eine Anlieferung.
CREATE TABLE supplier_link (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  order_id uuid NOT NULL,
  -- Das Geheimnis leitet der Server aus Kennung und Schlüssel ab; hier steht nur seine Prüfsumme
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'withdrawn')),
  opened_at timestamptz,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, order_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES purchase_order (tenant_id, id)
);
CREATE UNIQUE INDEX supplier_link_open_idx ON supplier_link (tenant_id, order_id) WHERE status = 'open';
CREATE TRIGGER supplier_link_touch BEFORE UPDATE ON supplier_link FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER supplier_link_stamp BEFORE INSERT ON supplier_link FOR EACH ROW EXECUTE FUNCTION stamp_creator();
CREATE TRIGGER supplier_link_audit AFTER INSERT OR UPDATE OR DELETE ON supplier_link FOR EACH ROW EXECUTE FUNCTION audit_row('token_hash');
ALTER TABLE supplier_link ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_all ON supplier_link USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT, UPDATE ON supplier_link TO nexora_app;

CREATE FUNCTION supplier_link_tenant(p_hash text) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS
  $$ SELECT tenant_id FROM supplier_link WHERE token_hash = p_hash $$;
REVOKE EXECUTE ON FUNCTION supplier_link_tenant(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION supplier_link_tenant(text) TO nexora_app;

-- Herkunft der Anlieferung; report_id verhindert, dass dieselbe Meldung zweimal ankommt
ALTER TABLE inbound_delivery
  ADD COLUMN link_id uuid,
  ADD COLUMN report_id uuid,
  ADD CHECK ((link_id IS NULL) = (report_id IS NULL)),
  ADD UNIQUE (tenant_id, report_id),
  ADD FOREIGN KEY (tenant_id, order_id, link_id) REFERENCES supplier_link (tenant_id, order_id, id);
