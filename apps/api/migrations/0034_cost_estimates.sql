-- Kostenvoranschlag im Vertrieb: zweite Form des Angebots mit eigenem Nummernkreis.
-- Ablauf, Fassungen, Festschreibung und Annahme sind dieselben; der Beleg nennt geschätzte Kosten statt eines Festpreises.
ALTER TABLE sales_document
  ADD COLUMN estimate boolean NOT NULL DEFAULT false,
  -- Angebot aus einem Voranschlag oder umgekehrt; der Belegfluss liest diese Spalte
  ADD COLUMN source_id uuid,
  ADD CONSTRAINT sales_document_estimate_check CHECK (NOT estimate OR kind = 'quote'),
  ADD CONSTRAINT sales_document_source_check CHECK (source_id IS NULL OR (kind = 'quote' AND source_id <> id)),
  ADD CONSTRAINT sales_document_source_fk FOREIGN KEY (tenant_id, partner_id, source_id) REFERENCES sales_document (tenant_id, partner_id, id);
CREATE INDEX sales_document_source_idx ON sales_document (tenant_id, partner_id, source_id) WHERE source_id IS NOT NULL;

-- Nummer und Form gehören zusammen und bleiben, auch im Entwurf
CREATE FUNCTION guard_sales_form() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'form and source of a sales document are fixed' USING ERRCODE = 'NX101';
END $$;
CREATE TRIGGER sales_document_form BEFORE UPDATE ON sales_document FOR EACH ROW
  WHEN ((NEW.estimate, NEW.source_id) IS DISTINCT FROM (OLD.estimate, OLD.source_id)) EXECUTE FUNCTION guard_sales_form();

CREATE OR REPLACE FUNCTION provision_erp(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES
    (p_tenant, 'product', 'ART-', 100001, 999999), (p_tenant, 'quote', 'AN-', 100001, 999999), (p_tenant, 'estimate', 'KV-', 100001, 999999),
    (p_tenant, 'sales_order', 'KA-', 100001, 999999), (p_tenant, 'supplier_invoice', 'ER-', 100001, 999999);
$$;
INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) SELECT id, 'estimate', 'KV-', 100001, 999999 FROM tenant;
