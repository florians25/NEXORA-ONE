-- Entscheidung des Betreibers vom 30.12.2026: Festschreiben verlangt keine eingetragene Freigabe der Steuerberatung mehr.
-- Weiter nötig sind ein Steuermodus zum Rechnungsdatum und eine Behandlung je Position. Frühere Einträge in finance_release bleiben als Nachweis.
CREATE OR REPLACE FUNCTION guard_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN RAISE EXCEPTION 'issued invoice' USING ERRCODE = 'NX120'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status <> 'draft' THEN RAISE EXCEPTION 'issued invoice' USING ERRCODE = 'NX120'; END IF;
  IF TG_OP = 'UPDATE' AND NEW.partner_id <> OLD.partner_id THEN RAISE EXCEPTION 'partner is fixed' USING ERRCODE = 'check_violation'; END IF;
  -- Festgeschrieben wird nur ein vorhandener Entwurf, nie eine fertige Zeile
  IF TG_OP = 'INSERT' AND NEW.status = 'issued' THEN RAISE EXCEPTION 'issue drafts only' USING ERRCODE = 'NX120'; END IF;
  IF NEW.status = 'issued' AND (NOT EXISTS (SELECT 1 FROM tax_period WHERE tenant_id = NEW.tenant_id AND valid_from <= NEW.invoice_date)
     OR EXISTS (SELECT 1 FROM invoice_item i WHERE i.tenant_id = NEW.tenant_id AND i.invoice_id = NEW.id AND i.treatment IS NULL)) THEN
    RAISE EXCEPTION 'tax mode or treatment missing' USING ERRCODE = 'NX121';
  END IF;
  RETURN NEW;
END $$;
-- Neue Einträge gibt es nicht mehr
REVOKE INSERT, UPDATE, DELETE ON finance_release FROM nexora_app;
