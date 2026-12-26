-- Angaben für den RMA-Begleitschein: alles, was der Hersteller zur Bearbeitung ohne Rückfrage braucht
ALTER TABLE repair_rma
  ADD COLUMN claim text CHECK (claim IN ('warranty', 'guarantee', 'contract', 'paid')),
  -- gewünschte Regelung
  ADD COLUMN wish text CHECK (wish IN ('repair', 'replace', 'credit', 'quote')),
  ADD COLUMN article_number text NOT NULL DEFAULT '',
  -- Rechnung, Lieferschein oder Bestellung, mit der gekauft wurde
  ADD COLUMN purchase_reference text NOT NULL DEFAULT '',
  ADD COLUMN purchased_on date,
  ADD COLUMN warranty_until date,
  ADD COLUMN fault_pattern text CHECK (fault_pattern IN ('permanent', 'sporadic')),
  -- eigene Prüfungen vor dem Versand
  ADD COLUMN tests text NOT NULL DEFAULT '',
  ADD COLUMN accessories text NOT NULL DEFAULT '',
  ADD COLUMN condition text NOT NULL DEFAULT '',
  -- none: kein Datenträger, removed: ausgebaut, erased: gelöscht, kept: Daten bleiben erhalten
  ADD COLUMN data_state text CHECK (data_state IN ('none', 'removed', 'erased', 'kept')),
  ADD COLUMN packages smallint NOT NULL DEFAULT 1 CHECK (packages BETWEEN 1 AND 99);
