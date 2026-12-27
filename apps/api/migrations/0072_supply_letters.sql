-- Rahmenvereinbarungen per E-Mail, Storno an den Lieferanten; Lieferungen ohne vorherigen Kundenauftrag
ALTER TABLE supply_mail
  ADD COLUMN agreement_id uuid,
  -- 'cancelled' teilt mit, dass der zuvor versendete Beleg nicht mehr gilt; solche Nachrichten haben keinen Anhang
  ADD COLUMN kind text NOT NULL DEFAULT 'document' CHECK (kind IN ('document', 'cancelled')),
  DROP CONSTRAINT supply_mail_check,
  ADD CONSTRAINT supply_mail_check CHECK (num_nonnulls(order_id, invitation_id, agreement_id) = 1 AND (kind = 'document' OR agreement_id IS NULL)),
  ADD FOREIGN KEY (tenant_id, agreement_id) REFERENCES purchase_agreement (tenant_id, id);
CREATE INDEX supply_mail_agreement_idx ON supply_mail (tenant_id, agreement_id, created_at DESC);
-- Aufträge, die eine Lieferung ohne vorherigen Auftrag im Hintergrund angelegt hat
ALTER TABLE sales_document ADD COLUMN from_delivery boolean NOT NULL DEFAULT false CHECK (NOT from_delivery OR kind = 'order');
-- Vom System abgeschlossen, weil alles geliefert und übergeben ist; eine Ersatzlieferung öffnet solche Aufträge wieder
ALTER TABLE sales_document ADD COLUMN auto_completed boolean NOT NULL DEFAULT false;
-- Das Kennzeichen wechselt zusammen mit dem Status, auch an abgeschlossenen Aufträgen
CREATE OR REPLACE FUNCTION guard_sales_document() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  -- jederzeit änderbar: Organisation und Nachverfolgung, nicht der Inhalt
  loose text[] := ARRAY['status', 'status_note', 'internal_note', 'owner_id', 'follow_up_on', 'opportunity_id', 'sent_at', 'decided_at', 'auto_completed', 'updated_at', 'version'];
  editable boolean := CASE OLD.kind WHEN 'quote' THEN OLD.status = 'draft' ELSE OLD.status = 'open' END;
BEGIN
  IF (NEW.kind, NEW.number, NEW.revision, NEW.root_id, NEW.partner_id) IS DISTINCT FROM (OLD.kind, OLD.number, OLD.revision, OLD.root_id, OLD.partner_id) THEN
    RAISE EXCEPTION 'identity of a sales document is fixed' USING ERRCODE = 'NX101';
  END IF;
  -- Mit der Annahme ändert sich die Summe um die gewählten optionalen Positionen
  IF OLD.kind = 'quote' AND OLD.status = 'sent' AND NEW.status = 'accepted' THEN loose := loose || 'net_total'::text; END IF;
  IF NOT editable AND to_jsonb(NEW) - loose IS DISTINCT FROM to_jsonb(OLD) - loose THEN
    RAISE EXCEPTION 'sales document is locked' USING ERRCODE = 'NX101';
  END IF;
  IF OLD.kind = 'order' AND NEW.discount_percent <> OLD.discount_percent
     AND EXISTS (SELECT 1 FROM sales_transfer WHERE tenant_id = OLD.tenant_id AND partner_id = OLD.partner_id AND document_id = OLD.id AND withdrawn_at IS NULL) THEN
    RAISE EXCEPTION 'discount is fixed after billing started' USING ERRCODE = 'NX101';
  END IF;
  IF NEW.status <> OLD.status AND NOT (CASE OLD.kind
      WHEN 'quote' THEN CASE OLD.status WHEN 'draft' THEN NEW.status = 'sent' WHEN 'sent' THEN NEW.status IN ('accepted', 'rejected', 'expired', 'superseded')
                                        WHEN 'expired' THEN NEW.status = 'superseded' WHEN 'rejected' THEN NEW.status = 'superseded' ELSE false END
      ELSE CASE OLD.status WHEN 'open' THEN NEW.status IN ('completed', 'cancelled') WHEN 'completed' THEN NEW.status = 'open' ELSE false END END) THEN
    RAISE EXCEPTION 'invalid transition % -> %', OLD.status, NEW.status USING ERRCODE = 'NX103';
  END IF;
  IF OLD.kind = 'order' AND NEW.status = 'cancelled' AND OLD.status <> 'cancelled'
     AND EXISTS (SELECT 1 FROM sales_item_progress p WHERE p.document_id = OLD.id AND p.tenant_id = OLD.tenant_id AND (p.scheduled > 0 OR p.delivered > 0 OR p.billed_amount > 0 OR p.billed_quantity > 0 OR p.billed_percent > 0)) THEN
    RAISE EXCEPTION 'order has successors' USING ERRCODE = 'NX103';
  END IF;
  RETURN NEW;
END $$;
