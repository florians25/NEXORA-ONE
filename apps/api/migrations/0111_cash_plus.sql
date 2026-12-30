-- Kasse: Rückgabe einzelner Positionen, Bon per E-Mail, QR-Code des Betriebs auf dem Bon, PIN zum schnellen Entsperren.

ALTER TABLE cash_register
  -- eigene Adresse als QR-Code auf dem Bon, etwa Webseite oder Bewertung; '' = keiner
  ADD COLUMN receipt_link text NOT NULL DEFAULT '' CHECK (receipt_link = '' OR (length(receipt_link) <= 300 AND receipt_link ~ '^https?://[^\s]+$')),
  ADD COLUMN receipt_link_text text NOT NULL DEFAULT '' CHECK (length(receipt_link_text) <= 80);

-- Rückgabe: Ein Verkauf kann mehrere haben, jede nennt den Verkauf und je Zeile die zurückgegebene Position
ALTER TABLE cash_receipt DROP CONSTRAINT cash_receipt_kind_check,
  ADD CONSTRAINT cash_receipt_kind_check CHECK (kind IN ('sale', 'invoice_payment', 'void', 'return', 'opening', 'deposit', 'withdrawal', 'difference')),
  ADD COLUMN returns_id uuid,
  ADD CHECK ((kind = 'return') = (returns_id IS NOT NULL)),
  ADD FOREIGN KEY (tenant_id, returns_id) REFERENCES cash_receipt (tenant_id, id);
CREATE INDEX cash_receipt_returns_idx ON cash_receipt (tenant_id, returns_id) WHERE returns_id IS NOT NULL;
ALTER TABLE cash_receipt_line ADD COLUMN returns_position smallint CHECK (returns_position > 0);

-- Menge, Verkauf und Zustand prüft auch die Datenbank: Zurück kommt nie mehr, als verkauft wurde
CREATE FUNCTION guard_cash_return() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_sale uuid; v_sold numeric; v_back numeric;
BEGIN
  SELECT returns_id INTO v_sale FROM cash_receipt WHERE tenant_id = NEW.tenant_id AND id = NEW.receipt_id;
  IF (v_sale IS NULL) <> (NEW.returns_position IS NULL) THEN RAISE EXCEPTION 'return line without sale' USING ERRCODE = 'NX156'; END IF;
  IF v_sale IS NULL THEN RETURN NEW; END IF;
  SELECT l.quantity INTO v_sold FROM cash_receipt_line l JOIN cash_receipt r ON r.id = l.receipt_id
    WHERE l.tenant_id = NEW.tenant_id AND l.receipt_id = v_sale AND l.position = NEW.returns_position AND r.kind = 'sale' AND r.status = 'finished';
  SELECT coalesce(-sum(l.quantity), 0) INTO v_back FROM cash_receipt_line l JOIN cash_receipt r ON r.id = l.receipt_id
    WHERE l.tenant_id = NEW.tenant_id AND r.returns_id = v_sale AND l.returns_position = NEW.returns_position;
  IF v_sold IS NULL OR NEW.quantity >= 0 OR v_back - NEW.quantity > v_sold THEN RAISE EXCEPTION 'more returned than sold' USING ERRCODE = 'NX156'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cash_receipt_line_return BEFORE INSERT ON cash_receipt_line FOR EACH ROW EXECUTE FUNCTION guard_cash_return();

-- Versandter Bon: genau die Datei, die der Kunde bekam
CREATE TABLE cash_receipt_mail (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  receipt_id uuid NOT NULL,
  mail_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  file bytea NOT NULL,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, mail_id),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES cash_receipt (tenant_id, id),
  FOREIGN KEY (tenant_id, mail_id) REFERENCES mail_outbound (tenant_id, id)
);
CREATE INDEX cash_receipt_mail_receipt_idx ON cash_receipt_mail (tenant_id, receipt_id);
CREATE TRIGGER cash_receipt_mail_immutable BEFORE UPDATE OR DELETE ON cash_receipt_mail FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER cash_receipt_mail_no_truncate BEFORE TRUNCATE ON cash_receipt_mail FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
CREATE TRIGGER cash_receipt_mail_stamp BEFORE INSERT ON cash_receipt_mail FOR EACH ROW EXECUTE FUNCTION stamp_creator();
CREATE TRIGGER cash_receipt_mail_audit AFTER INSERT ON cash_receipt_mail FOR EACH ROW EXECUTE FUNCTION audit_row('file');

-- Kurze PIN je Person, nur zum Entsperren eines schon angemeldeten Geräts. Gespeichert ist nur die Prüfsumme.
CREATE TABLE cash_pin (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL,
  pin_hash text NOT NULL CHECK (pin_hash <> ''),
  -- falsche Eingaben in Folge; ab fünf hilft nur noch die Anmeldung
  failed smallint NOT NULL DEFAULT 0 CHECK (failed BETWEEN 0 AND 5),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, user_id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id) ON DELETE CASCADE
);
CREATE TRIGGER cash_pin_touch BEFORE UPDATE ON cash_pin FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER cash_pin_audit AFTER INSERT OR UPDATE OR DELETE ON cash_pin FOR EACH ROW EXECUTE FUNCTION audit_row('pin_hash');

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['cash_receipt_mail', 'cash_pin'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
CREATE POLICY internal_all ON cash_receipt_mail USING (tenant_id = current_tenant() AND current_partner() IS NULL);
-- Eine PIN sieht und ändert nur ihre Person
CREATE POLICY own_pin ON cash_pin USING (tenant_id = current_tenant() AND current_partner() IS NULL AND user_id = current_actor());
GRANT SELECT, INSERT ON cash_receipt_mail TO nexora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON cash_pin TO nexora_app;

-- E-Mails mit Bon unterliegen nicht der Löschfrist des Postausgangs
CREATE OR REPLACE FUNCTION retention_due(p_area text, p_before timestamptz) RETURNS TABLE (id uuid, created_at timestamptz) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  -- E-Mails mit Belegen, wartende und durch Löschsperren geschützte bleiben
  SELECT m.id, m.created_at FROM mail_outbound m
   WHERE p_area = 'mail_outbound' AND m.tenant_id = current_tenant() AND current_partner() IS NULL AND m.created_at < p_before
     AND m.status <> 'queued' AND m.sales_file_id IS NULL AND NOT EXISTS (SELECT 1 FROM mail_file f WHERE f.tenant_id = m.tenant_id AND f.mail_id = m.id)
     AND NOT EXISTS (SELECT 1 FROM supply_mail f WHERE f.tenant_id = m.tenant_id AND f.mail_id = m.id)
     AND NOT EXISTS (SELECT 1 FROM service_report_mail f WHERE f.tenant_id = m.tenant_id AND f.mail_id = m.id)
     AND NOT EXISTS (SELECT 1 FROM time_sheet f WHERE f.tenant_id = m.tenant_id AND f.mail_id = m.id)
     AND NOT EXISTS (SELECT 1 FROM cash_receipt_mail f WHERE f.tenant_id = m.tenant_id AND f.mail_id = m.id)
     AND NOT doc_on_hold(m.tenant_id, NULL, m.partner_id, NULL)
  UNION ALL
  -- Unentschiedene Eingänge bleiben; übernommene erst, wenn das Ticket ebenso lange abgeschlossen ist (sie bestimmen die Empfänger von Antworten)
  SELECT i.id, i.created_at FROM mail_inbound i LEFT JOIN task t ON t.tenant_id = i.tenant_id AND t.id = i.task_id
   WHERE p_area = 'mail_inbound' AND i.tenant_id = current_tenant() AND current_partner() IS NULL AND i.created_at < p_before
     AND (i.status IN ('ignored', 'discarded') OR (i.status = 'accepted' AND (t.id IS NULL OR (t.status IN ('closed', 'rejected', 'cancelled') AND t.updated_at < p_before))))
     AND NOT doc_on_hold(i.tenant_id, NULL, i.partner_id, NULL)
  UNION ALL
  SELECT n.id, n.created_at FROM notification n
   WHERE p_area = 'notification' AND n.tenant_id = current_tenant() AND current_partner() IS NULL AND n.created_at < p_before
  UNION ALL
  SELECT j.id, j.finished_at FROM job j
   WHERE p_area = 'job' AND j.tenant_id = current_tenant() AND current_partner() IS NULL AND j.status IN ('done', 'discarded') AND j.finished_at < p_before
  UNION ALL
  -- Anrufe zu laufenden Tickets und offene Rückrufe bleiben
  SELECT s.id, s.created_at FROM service_call s LEFT JOIN task t ON t.tenant_id = s.tenant_id AND t.id = s.task_id
   WHERE p_area = 'service_call' AND s.tenant_id = current_tenant() AND current_partner() IS NULL AND s.created_at < p_before
     AND (t.id IS NULL OR t.status IN ('closed', 'rejected', 'cancelled')) AND NOT doc_on_hold(s.tenant_id, NULL, s.partner_id, NULL)
  UNION ALL
  SELECT f.id, f.closed_at FROM follow_up f
   WHERE p_area = 'service_call' AND f.tenant_id = current_tenant() AND current_partner() IS NULL AND f.closed_at < p_before AND NOT doc_on_hold(f.tenant_id, NULL, f.partner_id, NULL)
$$;
