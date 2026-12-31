-- Reparatur vor Ort: Der Serviceauftrag trägt den Termin, abgerechnet wird über die Reparatur
ALTER TABLE service_order ADD COLUMN repair_id uuid, ADD CONSTRAINT service_order_repair_fk FOREIGN KEY (tenant_id, repair_id) REFERENCES repair_order (tenant_id, id);
CREATE INDEX service_order_repair_idx ON service_order (tenant_id, repair_id) WHERE repair_id IS NOT NULL;
-- Zeit eines solchen Termins zählt wie Werkstattzeit; andere zugeordnete Buchungen rechnet weiter die Zeiterfassung ab
ALTER TABLE repair_labor ADD COLUMN visit boolean NOT NULL DEFAULT false, ADD CONSTRAINT repair_labor_visit_time CHECK (NOT visit OR time_entry_id IS NOT NULL);
