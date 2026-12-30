-- Angaben, die der Kunde auf seiner Rechnung lesen will: Bestellnummer, Anwender, Kostenstelle
ALTER TABLE repair_order
  ADD COLUMN customer_order_no text NOT NULL DEFAULT '' CHECK (length(customer_order_no) <= 100),
  ADD COLUMN customer_user text NOT NULL DEFAULT '' CHECK (length(customer_user) <= 100),
  ADD COLUMN customer_cost_center text NOT NULL DEFAULT '' CHECK (length(customer_cost_center) <= 100);
ALTER TABLE invoice
  ADD COLUMN customer_user text NOT NULL DEFAULT '' CHECK (length(customer_user) <= 100),
  ADD COLUMN customer_cost_center text NOT NULL DEFAULT '' CHECK (length(customer_cost_center) <= 100);
