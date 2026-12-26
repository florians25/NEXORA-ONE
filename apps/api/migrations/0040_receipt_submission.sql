-- Belege einreichen: aus der App, auch von Personen ohne Zugriff auf die Buchhaltung.

UPDATE role SET permissions = permissions || '{receipt.submit}'::text[] WHERE key IN ('owner', 'service_desk', 'technician', 'dispatcher', 'sales', 'purchasing', 'accounting') AND NOT 'receipt.submit' = ANY(permissions);

ALTER TABLE receipt
  -- Angabe der einreichenden Person: cash Firmenkasse, company Firmenkarte oder -konto, private selbst ausgelegt
  ADD COLUMN paid_with text NOT NULL DEFAULT '' CHECK (paid_with IN ('', 'cash', 'company', 'private')),
  ADD COLUMN note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  ADD COLUMN service_order_id uuid,
  ADD COLUMN submitted_by uuid,
  ADD FOREIGN KEY (tenant_id, service_order_id) REFERENCES service_order (tenant_id, id),
  ADD FOREIGN KEY (tenant_id, submitted_by) REFERENCES membership (tenant_id, user_id);
CREATE INDEX receipt_submitted_idx ON receipt (tenant_id, submitted_by, created_at DESC);

-- r.* der Sicht wurde beim Anlegen aufgelöst und kennt die neuen Spalten nicht
DROP VIEW receipt_list;
CREATE VIEW receipt_list WITH (security_invoker = true) AS
  SELECT r.*, CASE
      WHEN EXISTS (SELECT 1 FROM receipt_entry x WHERE x.tenant_id = r.tenant_id AND x.receipt_id = r.id AND NOT EXISTS (SELECT 1 FROM journal_entry z WHERE z.tenant_id = r.tenant_id AND z.reverses_id = x.entry_id)) THEN 'booked'
      WHEN r.discarded_at IS NOT NULL THEN 'discarded' ELSE 'open' END AS state
  FROM receipt r;
GRANT SELECT ON receipt_list TO nexora_app;
