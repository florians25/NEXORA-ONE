-- Fremdgeräte und Laufkundschaft: Hardware, die nur zur Reparatur kommt, ohne das betreute Inventar zu verfälschen.

-- Betreute Geräte zählen zum Inventar; Fremdgeräte haben nur eine Akte mit Vorgängen
ALTER TABLE configuration_item ADD COLUMN managed boolean NOT NULL DEFAULT true;
-- Einzige Quelle dafür, ob ein Gerät zum Bestand zählt. PostgreSQL 16 kann den Ausdruck nur über eine neue Spalte ändern.
ALTER TABLE configuration_item DROP COLUMN present;
ALTER TABLE configuration_item ADD COLUMN present boolean GENERATED ALWAYS AS (managed AND status NOT IN ('lost', 'retired', 'disposed')) STORED;
CREATE INDEX configuration_item_foreign_idx ON configuration_item (tenant_id, partner_id) WHERE NOT managed;
-- Wiedererkennen über die Seriennummer, gleich wie sie geschrieben ist
CREATE INDEX configuration_item_serial_idx ON configuration_item (tenant_id, (upper(regexp_replace(serial_number, '\s', '', 'g')))) WHERE serial_number <> '';
CREATE INDEX repair_order_serial_idx ON repair_order (tenant_id, (upper(regexp_replace(serial_number, '\s', '', 'g')))) WHERE serial_number <> '';

-- Laufkundschaft: bei der Annahme angelegt, ohne laufende Betreuung
ALTER TABLE business_partner ADD COLUMN walk_in boolean NOT NULL DEFAULT false;

-- Bestehende Reparaturen mit Ticket und Gerät: Das Ticket kennt das Gerät jetzt auch
INSERT INTO task_ci (tenant_id, partner_id, task_id, ci_id)
  SELECT DISTINCT tenant_id, partner_id, task_id, ci_id FROM repair_order WHERE task_id IS NOT NULL AND ci_id IS NOT NULL
ON CONFLICT (tenant_id, task_id, ci_id) DO NOTHING;

UPDATE role SET permissions = permissions || '{partner.walkin}'::text[] WHERE key IN ('owner', 'service_desk', 'technician', 'dispatcher');
