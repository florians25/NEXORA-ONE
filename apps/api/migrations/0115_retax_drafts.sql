-- Rechnungsentwürfe, die ohne passenden Steuermodus entstanden sind, einmal neu berechnen: Der Modus kann inzwischen hinterlegt sein.
INSERT INTO job (tenant_id, kind, key, max_attempts)
  SELECT DISTINCT v.tenant_id, 'finance.retax', 'finance.retax:0115', 5 FROM invoice v JOIN invoice_item i ON i.tenant_id = v.tenant_id AND i.invoice_id = v.id
  WHERE v.status = 'draft' AND i.treatment IS NULL
ON CONFLICT (tenant_id, key) DO NOTHING;
