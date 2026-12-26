-- Übernahme aus einem Altsystem: offene Posten, Verträge und Anfangsbestände mit Herkunft je Zeile und Rücknahme.
--   NX152 Import lässt sich nicht mehr zurücknehmen

ALTER TABLE import_run ADD COLUMN kind text NOT NULL DEFAULT '' CHECK (kind IN ('', 'partners', 'assets', 'open_items', 'contracts', 'stock'));
-- Nach einer Rücknahme darf dieselbe Datei erneut laufen
ALTER TABLE import_run ADD COLUMN attempt integer NOT NULL DEFAULT 1 CHECK (attempt > 0);
ALTER TABLE import_run DROP CONSTRAINT import_run_tenant_id_sha256_key, ADD UNIQUE (tenant_id, sha256, attempt);
CREATE INDEX import_run_created_idx ON import_run (tenant_id, created_at DESC);

-- ── Offene Posten ohne eigenen Beleg ──
ALTER TABLE open_item
  ADD COLUMN import_id uuid,
  -- Betrag des ursprünglichen Belegs; amount ist der übernommene Rest
  ADD COLUMN original_amount numeric(14,2),
  -- Angaben des Altsystems, nur für Steuer aus Skonto, Ausbuchung und Zahlungseingang bei Istversteuerung
  ADD COLUMN tax_rate numeric(5,2) CHECK (tax_rate BETWEEN 0 AND 99),
  ADD COLUMN tax_on_payment boolean NOT NULL DEFAULT false,
  ADD FOREIGN KEY (tenant_id, import_id) REFERENCES import_run (tenant_id, id),
  DROP CONSTRAINT open_item_check,
  ADD CONSTRAINT open_item_source_check CHECK (num_nonnulls(invoice_id, supplier_invoice_id, import_id) = CASE kind WHEN 'on_account' THEN 0 ELSE 1 END),
  ADD CONSTRAINT open_item_import_check CHECK (import_id IS NOT NULL OR (original_amount IS NULL AND tax_rate IS NULL AND NOT tax_on_payment));
CREATE INDEX open_item_import_idx ON open_item (tenant_id, import_id) WHERE import_id IS NOT NULL;
-- Ein Beleg mit zwei Steuersätzen kommt in zwei Zeilen; zurückgenommene Posten stehen auf null
CREATE UNIQUE INDEX open_item_import_number_idx ON open_item (tenant_id, side, partner_id, number, coalesce(tax_rate, -1)) WHERE import_id IS NOT NULL AND amount <> 0;

ALTER TABLE contract ADD COLUMN previous_number text NOT NULL DEFAULT '' CHECK (length(previous_number) <= 50);

-- ── Herkunft je Zeile ──
ALTER TABLE import_row
  ALTER COLUMN partner_id DROP NOT NULL,
  ADD COLUMN label text NOT NULL DEFAULT '',
  ADD COLUMN open_item_id uuid, ADD COLUMN contract_id uuid, ADD COLUMN stock_document_id uuid, ADD COLUMN product_id uuid,
  ADD FOREIGN KEY (tenant_id, open_item_id) REFERENCES open_item (tenant_id, id),
  ADD FOREIGN KEY (tenant_id, contract_id) REFERENCES contract (tenant_id, id),
  ADD FOREIGN KEY (tenant_id, stock_document_id) REFERENCES stock_document (tenant_id, id),
  ADD FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
  ADD CHECK (num_nonnulls(partner_id, product_id) = 1);
CREATE INDEX import_row_open_item_idx ON import_row (tenant_id, open_item_id) WHERE open_item_id IS NOT NULL;
CREATE INDEX import_row_contract_idx ON import_row (tenant_id, contract_id) WHERE contract_id IS NOT NULL;
CREATE INDEX import_row_stock_document_idx ON import_row (tenant_id, stock_document_id) WHERE stock_document_id IS NOT NULL;
CREATE INDEX import_row_product_idx ON import_row (tenant_id, product_id) WHERE product_id IS NOT NULL;

-- ── Rücknahme: eigener, unveränderlicher Eintrag ──
CREATE TABLE import_withdrawal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  run_id uuid NOT NULL,
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  created_by uuid NOT NULL DEFAULT current_actor(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, run_id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES import_run (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES membership (tenant_id, user_id)
);
CREATE TRIGGER import_withdrawal_immutable BEFORE UPDATE OR DELETE ON import_withdrawal FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER import_withdrawal_no_truncate BEFORE TRUNCATE ON import_withdrawal FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
CREATE TRIGGER import_withdrawal_audit AFTER INSERT ON import_withdrawal FOR EACH ROW EXECUTE FUNCTION audit_row();
ALTER TABLE import_withdrawal ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_all ON import_withdrawal USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT ON import_withdrawal TO nexora_app;

-- Nur Unberührtes geht zurück. Bestände bucht die Anwendung vorher über Gegenbewegungen aus.
CREATE FUNCTION withdraw_import() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_kind text;
BEGIN
  IF NEW.tenant_id IS DISTINCT FROM current_tenant() OR current_partner() IS NOT NULL THEN RAISE EXCEPTION 'tenant mismatch' USING ERRCODE = '42501'; END IF;
  SELECT kind INTO v_kind FROM import_run WHERE tenant_id = NEW.tenant_id AND id = NEW.run_id;
  IF v_kind = 'open_items' THEN
    PERFORM 1 FROM open_item WHERE tenant_id = NEW.tenant_id AND import_id = NEW.run_id ORDER BY id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM open_item o WHERE o.tenant_id = NEW.tenant_id AND o.import_id = NEW.run_id AND (o.open_amount <> o.amount
         OR EXISTS (SELECT 1 FROM payment_allocation x WHERE x.tenant_id = o.tenant_id AND x.open_item_id = o.id)
         OR EXISTS (SELECT 1 FROM payment_run_item x WHERE x.tenant_id = o.tenant_id AND x.open_item_id = o.id)
         OR EXISTS (SELECT 1 FROM dunning_notice_item x WHERE x.tenant_id = o.tenant_id AND x.open_item_id = o.id))) THEN
      RAISE EXCEPTION 'imported items are in use' USING ERRCODE = 'NX152';
    END IF;
    UPDATE open_item SET amount = 0, open_amount = 0, settled_at = now() WHERE tenant_id = NEW.tenant_id AND import_id = NEW.run_id;
  ELSIF v_kind = 'contracts' THEN
    PERFORM 1 FROM contract WHERE tenant_id = NEW.tenant_id AND id IN (SELECT contract_id FROM import_row WHERE tenant_id = NEW.tenant_id AND run_id = NEW.run_id) ORDER BY id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM contract k JOIN import_row r ON r.tenant_id = k.tenant_id AND r.contract_id = k.id WHERE r.tenant_id = NEW.tenant_id AND r.run_id = NEW.run_id AND k.status NOT IN ('draft', 'cancelled')) THEN
      RAISE EXCEPTION 'imported contracts are active' USING ERRCODE = 'NX152';
    END IF;
    UPDATE contract SET status = 'cancelled' WHERE tenant_id = NEW.tenant_id AND status = 'draft' AND id IN (SELECT contract_id FROM import_row WHERE tenant_id = NEW.tenant_id AND run_id = NEW.run_id);
  ELSIF v_kind IS DISTINCT FROM 'stock' THEN
    RAISE EXCEPTION 'import cannot be withdrawn' USING ERRCODE = 'NX152';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER import_withdrawal_apply AFTER INSERT ON import_withdrawal FOR EACH ROW EXECUTE FUNCTION withdraw_import();
