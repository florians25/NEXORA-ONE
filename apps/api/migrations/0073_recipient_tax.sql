-- Steuerschuld des Empfängers bei Eingangsrechnungen und Teilmengen im Fakturavorrat.

-- '' = noch nicht entschieden, 'none' = geprüft, keine Steuerschuld; sonst Art der geschuldeten Steuer
ALTER TABLE supplier_invoice
  ADD COLUMN recipient_tax text NOT NULL DEFAULT '' CHECK (recipient_tax IN ('', 'none', 'in_eu_service', 'in_eu_acquisition', 'in_foreign_service', 'in_domestic')),
  ADD COLUMN recipient_tax_by_name text NOT NULL DEFAULT '',
  ADD COLUMN recipient_tax_at timestamptz,
  ADD CONSTRAINT supplier_invoice_recipient_tax_net CHECK (recipient_tax IN ('', 'none') OR tax_total = 0);

ALTER TABLE journal_line DROP CONSTRAINT journal_line_tax_key_check;
ALTER TABLE journal_line ADD CONSTRAINT journal_line_tax_key_check
  CHECK (tax_key IN ('', 'input_19', 'input_7', 'output_19', 'output_7', 'in_eu_service', 'in_eu_acquisition', 'in_foreign_service', 'in_domestic'));

-- Abgeteilte Restmenge; verweist immer auf die ursprüngliche Zeile, nie auf einen anderen Rest
ALTER TABLE billable_item ADD COLUMN split_from uuid,
  ADD CONSTRAINT billable_item_split_fkey FOREIGN KEY (tenant_id, partner_id, split_from) REFERENCES billable_item (tenant_id, partner_id, id),
  ADD CONSTRAINT billable_item_split_self CHECK (split_from IS DISTINCT FROM id);
CREATE INDEX billable_item_split_idx ON billable_item (tenant_id, partner_id, split_from) WHERE split_from IS NOT NULL;

-- Stand einer Leistung über alle Teile: Solange ein Teil offen ist, ist sie nicht fertig berechnet
CREATE FUNCTION billable_state(p_id uuid) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT status FROM billable_item WHERE id = p_id OR split_from = p_id ORDER BY array_position(ARRAY['blocked', 'open', 'drafted', 'invoiced', 'cancelled'], status) LIMIT 1 $$;
GRANT EXECUTE ON FUNCTION billable_state(uuid) TO nexora_app;

-- Abgeteilte Mengen gehören zum selben Projekt und Vertrag wie die ursprüngliche Zeile
CREATE OR REPLACE VIEW ctl_billable_target WITH (security_invoker = true) AS
SELECT b.tenant_id, b.id AS billable_id, b.service_from, b.service_to, b.cost_center_id,
  CASE WHEN b.reference_type = 'contract' THEN b.reference_id ELSE s.contract_id END AS contract_id,
  CASE WHEN b.reference_type = 'project' THEN b.reference_id ELSE coalesce(p.project_id, l.project_id, r.project_id, z.project_id) END AS project_id
FROM billable_item b
  LEFT JOIN billable_item o ON b.source_type = 'invoice_cancellation' AND o.tenant_id = b.tenant_id AND o.id = b.source_id
  LEFT JOIN service_settlement s ON s.tenant_id = b.tenant_id AND s.status = 'active' AND s.source_type = coalesce(o.source_type, b.source_type) AND s.source_id = coalesce(o.source_id, b.source_id)
  LEFT JOIN ctl_order_project p ON b.reference_type = 'service_order' AND p.tenant_id = b.tenant_id AND p.order_id = b.reference_id
  LEFT JOIN project_link l ON b.reference_type = 'ticket' AND l.tenant_id = b.tenant_id AND l.task_id = b.reference_id
  LEFT JOIN (SELECT t.tenant_id, t.billable_id, g.project_id FROM sales_transfer t JOIN project_billing g ON g.tenant_id = t.tenant_id AND g.transfer_id = t.id WHERE t.withdrawn_at IS NULL) r ON r.tenant_id = b.tenant_id AND r.billable_id = coalesce(b.split_from, b.id)
  LEFT JOIN (SELECT DISTINCT ON (t.tenant_id, t.billable_id) t.tenant_id, t.billable_id, y.project_id FROM sales_transfer t JOIN service_settlement y ON y.tenant_id = t.tenant_id AND y.transfer_id = t.id AND y.status = 'active'
    WHERE t.withdrawn_at IS NULL AND y.project_id IS NOT NULL) z ON z.tenant_id = b.tenant_id AND z.billable_id = coalesce(b.split_from, b.id);
