-- Telefax und Internetadresse stehen im Kopf und im Fuß jedes Belegs; leer bleiben sie weg.
ALTER TABLE letterhead
  ADD COLUMN fax text NOT NULL DEFAULT '' CHECK (length(fax) <= 40),
  ADD COLUMN website text NOT NULL DEFAULT '' CHECK (length(website) <= 100);
