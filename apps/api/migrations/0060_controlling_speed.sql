-- Controlling mit großem Bestand: Zeiten, Einsätze und Aufteilungen über den Auftrag finden, ohne den Kunden zu kennen (Projektbudget, Faktensicht).
CREATE INDEX time_entry_by_order_idx ON time_entry (tenant_id, order_id) WHERE order_id IS NOT NULL;
CREATE INDEX time_entry_by_task_idx ON time_entry (tenant_id, task_id) WHERE task_id IS NOT NULL;
CREATE INDEX service_order_by_task_idx ON service_order (tenant_id, task_id) WHERE task_id IS NOT NULL;
CREATE INDEX cost_allocation_line_by_order_idx ON cost_allocation_line (tenant_id, order_id) WHERE order_id IS NOT NULL;
-- Zuordnung von Zeiten und Fakturavorrat zu Vertrag und Projekt ohne Zugriff auf die breite Tabelle
DROP INDEX service_settlement_active;
CREATE UNIQUE INDEX service_settlement_active ON service_settlement (tenant_id, source_type, source_id) INCLUDE (contract_id) WHERE status = 'active';
