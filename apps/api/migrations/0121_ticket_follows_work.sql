-- Tickets folgen den Reparaturen und Serviceaufträgen, die zu ihnen gehören; jede Regel ist einzeln abschaltbar.
ALTER TABLE itsm_settings
  ADD COLUMN work_progress boolean NOT NULL DEFAULT true, -- Arbeit beginnt: Ticket in Bearbeitung
  ADD COLUMN work_waiting boolean NOT NULL DEFAULT true,  -- Arbeit wartet: Ticket wartet
  ADD COLUMN work_resolve boolean NOT NULL DEFAULT true,  -- letzte Arbeit fertig: Ticket gelöst
  ADD COLUMN work_warn boolean NOT NULL DEFAULT true;     -- Hinweis beim Lösen mit offener Arbeit

-- Wann eine neue Reparatur von selbst ein Ticket bekommt; bei der Annahme lässt sich davon abweichen
ALTER TABLE repair_settings ADD COLUMN intake_ticket text NOT NULL DEFAULT 'company' CHECK (intake_ticket IN ('company', 'always', 'never'));
