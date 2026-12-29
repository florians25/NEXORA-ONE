-- Beschaffung je Position: Lieferant, Weg der Ware, Wunschtermin und interner Hinweis stehen am Angebot und Auftrag selbst.
-- Aus einem Auftrag entstehen so je Lieferant eigene Bestellungen.
ALTER TABLE sales_item
  ADD COLUMN supplier_id uuid,
  -- stock: erst aus dem Bestand, den Rest bestellen; order: immer für diesen Auftrag bestellen
  ADD COLUMN sourcing text NOT NULL DEFAULT 'stock' CHECK (sourcing IN ('stock', 'order')),
  ADD COLUMN needed_on date,
  -- mit dem Lieferanten für diese Position vereinbarter Einkaufspreis; sonst gelten seine Konditionen
  ADD COLUMN cost_fixed boolean NOT NULL DEFAULT false,
  ADD COLUMN internal_note text NOT NULL DEFAULT '' CHECK (length(internal_note) <= 2000),
  ADD FOREIGN KEY (tenant_id, supplier_id) REFERENCES business_partner (tenant_id, id);
CREATE INDEX sales_item_supplier_idx ON sales_item (tenant_id, supplier_id) WHERE supplier_id IS NOT NULL;
