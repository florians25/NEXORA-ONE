-- Freie Positionen im Voranschlag: nur wenn der Kunde nichts zahlt (Garantie, Vertrag, Kulanz), deshalb ohne Artikel immer mit Preis 0.
-- Die Abrechnungsart prüft die Anwendung; ältere Fassungen bleiben, wie sie sind (NOT VALID).
ALTER TABLE repair_estimate_item
  DROP CONSTRAINT repair_estimate_item_product,
  ADD CONSTRAINT repair_estimate_item_product CHECK (product_id IS NOT NULL OR unit_price = 0) NOT VALID;
ALTER TABLE repair_estimate_draft_item
  ADD COLUMN unit text NOT NULL DEFAULT '' CHECK (length(unit) <= 20);
