-- Außendienst: „Wir sind unterwegs“ und „Wir verspäten uns“ an den Kunden, Folgeauftrag mit Herkunft.

-- ── Meldungen an Kunden: zwei weitere Ereignisse, einzeln abschaltbar ──
ALTER TABLE notice_settings DROP CONSTRAINT notice_settings_disabled_events_check;
ALTER TABLE notice_settings ADD CONSTRAINT notice_settings_disabled_events_check
  CHECK (disabled_events <@ ARRAY['visit_planned', 'visit_confirmed', 'visit_moved', 'visit_cancelled', 'visit_reminder', 'visit_on_the_way', 'visit_delayed', 'repair_estimate', 'repair_ready', 'repair_pickup', 'repair_returned']);

-- ── Was dem Kunden von unterwegs gemeldet wurde ──
CREATE TABLE service_order_notice (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  order_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('on_the_way', 'delayed')),
  -- Minuten bis zur Ankunft oder Verspätung gegenüber dem vereinbarten Beginn
  minutes integer CHECK (minutes BETWEEN 1 AND 480),
  arrival_at timestamptz,
  -- Wie es ausging, als gemeldet wurde. Die Adresse steht nur im Postausgang; dessen Stand geht vor, solange es ihn gibt.
  outcome text NOT NULL CHECK (outcome IN ('queued', 'recorded', 'suppressed', 'portal', 'off', 'disabled', 'opted_out', 'no_address')),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES service_order (tenant_id, id),
  CHECK (kind <> 'delayed' OR minutes IS NOT NULL)
);
CREATE INDEX service_order_notice_order_idx ON service_order_notice (tenant_id, order_id, created_at DESC);
CREATE TRIGGER service_order_notice_immutable BEFORE UPDATE OR DELETE ON service_order_notice FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER service_order_notice_no_truncate BEFORE TRUNCATE ON service_order_notice FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
CREATE TRIGGER service_order_notice_stamp BEFORE INSERT ON service_order_notice FOR EACH ROW EXECUTE FUNCTION stamp_creator();
CREATE TRIGGER service_order_notice_audit AFTER INSERT ON service_order_notice FOR EACH ROW EXECUTE FUNCTION audit_row();
ALTER TABLE service_order_notice ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_all ON service_order_notice USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT ON service_order_notice TO nexora_app;

-- ── Folgeauftrag: aus welchem Auftrag er entstand ──
ALTER TABLE service_order ADD COLUMN origin_id uuid, ADD CONSTRAINT service_order_origin_fk FOREIGN KEY (tenant_id, origin_id) REFERENCES service_order (tenant_id, id), ADD CONSTRAINT service_order_origin_other CHECK (origin_id <> id);
CREATE INDEX service_order_origin_idx ON service_order (tenant_id, origin_id) WHERE origin_id IS NOT NULL;
