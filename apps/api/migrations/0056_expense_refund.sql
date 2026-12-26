-- Erstattung privat ausgelegter Belege. Hält fest, wer wann welchen Betrag zurückbekam; gebucht wird im Journal.
CREATE TABLE expense_refund (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL,
  paid_on date NOT NULL,
  method text NOT NULL CHECK (method IN ('transfer', 'cash', 'payroll')),
  total numeric(15,2) NOT NULL CHECK (total > 0),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  withdrawn_at timestamptz,
  withdrawn_reason text NOT NULL DEFAULT '' CHECK (length(withdrawn_reason) <= 1000),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  CHECK ((withdrawn_at IS NULL) = (withdrawn_reason = '')),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);
CREATE TABLE expense_refund_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  refund_id uuid NOT NULL,
  receipt_id uuid NOT NULL,
  amount numeric(15,2) NOT NULL CHECK (amount > 0),
  -- false nach Rücknahme der Erstattung; der Beleg ist dann wieder offen
  active boolean NOT NULL DEFAULT true,
  FOREIGN KEY (tenant_id, refund_id) REFERENCES expense_refund (tenant_id, id),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES receipt (tenant_id, id)
);
CREATE UNIQUE INDEX expense_refund_item_once_idx ON expense_refund_item (tenant_id, receipt_id) WHERE active;
CREATE INDEX expense_refund_item_refund_idx ON expense_refund_item (tenant_id, refund_id);
CREATE INDEX expense_refund_user_idx ON expense_refund (tenant_id, user_id, paid_on DESC);

-- Unveränderlich bis auf die einmalige Rücknahme
CREATE FUNCTION guard_expense_refund() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.withdrawn_at IS NOT NULL OR NEW.withdrawn_at IS NULL
     OR (to_jsonb(NEW) - 'withdrawn_at' - 'withdrawn_reason') <> (to_jsonb(OLD) - 'withdrawn_at' - 'withdrawn_reason') THEN
    RAISE EXCEPTION 'Eine Erstattung ist unveränderlich' USING ERRCODE = '23514';
  END IF;
  UPDATE expense_refund_item SET active = false WHERE tenant_id = NEW.tenant_id AND refund_id = NEW.id;
  RETURN NEW;
END $$;
CREATE TRIGGER expense_refund_guard BEFORE UPDATE ON expense_refund FOR EACH ROW EXECUTE FUNCTION guard_expense_refund();
CREATE FUNCTION guard_expense_refund_item() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT OLD.active OR NEW.active OR (to_jsonb(NEW) - 'active') <> (to_jsonb(OLD) - 'active') THEN RAISE EXCEPTION 'Eine Erstattung ist unveränderlich' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER expense_refund_item_guard BEFORE UPDATE ON expense_refund_item FOR EACH ROW EXECUTE FUNCTION guard_expense_refund_item();
CREATE TRIGGER expense_refund_stamp BEFORE INSERT ON expense_refund FOR EACH ROW EXECUTE FUNCTION stamp_creator();
CREATE TRIGGER expense_refund_audit AFTER INSERT OR UPDATE OR DELETE ON expense_refund FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER expense_refund_item_audit AFTER INSERT OR UPDATE OR DELETE ON expense_refund_item FOR EACH ROW EXECUTE FUNCTION audit_row();
ALTER TABLE expense_refund ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_refund_item ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_all ON expense_refund USING (tenant_id = current_tenant() AND current_partner() IS NULL);
CREATE POLICY internal_all ON expense_refund_item USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT ON expense_refund, expense_refund_item TO nexora_app;
GRANT UPDATE (withdrawn_at, withdrawn_reason) ON expense_refund TO nexora_app;
GRANT UPDATE (active) ON expense_refund_item TO nexora_app;
