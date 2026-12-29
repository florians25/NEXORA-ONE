-- Kostenvoranschlag der Reparatur nur noch aus angelegten Artikeln.
-- Ausgestellte Fassungen bleiben, wie sie sind: Die Prüfung gilt ab hier für neue Zeilen (NOT VALID), alte behalten einen leeren Artikel.
ALTER TABLE repair_estimate_item
  ADD COLUMN product_id uuid,
  -- Artikelnummer zum Zeitpunkt der Fassung
  ADD COLUMN product_number text NOT NULL DEFAULT '',
  -- Zusatz zum Artikelnamen, z. B. was genau gemacht wird
  ADD COLUMN description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  ADD CONSTRAINT repair_estimate_item_product_fk FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
  ADD CONSTRAINT repair_estimate_item_product CHECK (product_id IS NOT NULL) NOT VALID;
CREATE INDEX repair_estimate_item_product_idx ON repair_estimate_item (tenant_id, product_id) WHERE product_id IS NOT NULL;

-- Artikel, mit denen der Vorschlag die Arbeitszeit und die Diagnosepauschale ansetzt
ALTER TABLE repair_settings
  ADD COLUMN labor_product_id uuid,
  ADD COLUMN diagnosis_product_id uuid,
  ADD CONSTRAINT repair_settings_labor_product_fk FOREIGN KEY (tenant_id, labor_product_id) REFERENCES product (tenant_id, id),
  ADD CONSTRAINT repair_settings_diagnosis_product_fk FOREIGN KEY (tenant_id, diagnosis_product_id) REFERENCES product (tenant_id, id);
