-- Schnellbuchen: Kontoumsätze ohne Beleg direkt auf ein Konto buchen, mit Regeln auch selbsttätig

ALTER TABLE journal_entry DROP CONSTRAINT journal_entry_source_type_check;
ALTER TABLE journal_entry
  ADD CONSTRAINT journal_entry_source_type_check CHECK (source_type IN ('invoice', 'supplier_invoice', 'payment', 'manual', 'reversal', 'depreciation', 'bank'));

CREATE TABLE booking_rule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  -- Merkmale des Umsatzes; alle angegebenen müssen zutreffen
  direction text NOT NULL CHECK (direction IN ('in', 'out')),
  counterparty text NOT NULL DEFAULT '' CHECK (length(counterparty) <= 200),
  purpose text NOT NULL DEFAULT '' CHECK (length(purpose) <= 200),
  iban text NOT NULL DEFAULT '' CHECK (iban ~ '^([A-Z]{2}[0-9]{2}[A-Z0-9]{10,30})?$'),
  amount_min numeric(14,2) CHECK (amount_min >= 0),
  amount_max numeric(14,2) CHECK (amount_max >= amount_min),
  -- Buchung
  account_id uuid NOT NULL,
  tax_key text NOT NULL DEFAULT '',
  cost_center_id uuid,
  text text NOT NULL DEFAULT '' CHECK (length(text) <= 200),
  -- true: bucht ohne Rückfrage, false: nur Vorschlag
  auto boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  created_by_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name),
  CHECK (counterparty <> '' OR purpose <> '' OR iban <> ''),
  FOREIGN KEY (tenant_id, account_id) REFERENCES ledger_account (tenant_id, id),
  FOREIGN KEY (tenant_id, cost_center_id) REFERENCES cost_center (tenant_id, id)
);

ALTER TABLE bank_transaction
  -- ohne Zutun gebucht; die Regel bleibt nachvollziehbar, solange es sie gibt
  ADD COLUMN booked_auto boolean NOT NULL DEFAULT false,
  ADD COLUMN booking_rule_id uuid,
  ADD FOREIGN KEY (tenant_id, booking_rule_id) REFERENCES booking_rule (tenant_id, id) ON DELETE SET NULL (booking_rule_id);
ALTER TABLE finance_settings ADD COLUMN auto_booking boolean NOT NULL DEFAULT false;

CREATE TRIGGER booking_rule_touch BEFORE UPDATE ON booking_rule FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER booking_rule_audit AFTER INSERT OR UPDATE OR DELETE ON booking_rule FOR EACH ROW EXECUTE FUNCTION audit_row();
ALTER TABLE booking_rule ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_all ON booking_rule USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT, UPDATE, DELETE ON booking_rule TO nexora_app;
