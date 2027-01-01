-- Werbetexte und Coupons auf dem Kassenbon. Ein Coupon ist ein Preisnachlass beim nächsten Einkauf, kein Gutschein mit Guthaben.

CREATE TABLE cash_coupon (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  kind text NOT NULL CHECK (kind IN ('advert', 'coupon')),
  title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 60),
  text text NOT NULL DEFAULT '' CHECK (length(text) <= 500),
  -- Nachlass mit Steuer: entweder Prozent oder Betrag
  percent numeric(5,2) CHECK (percent > 0 AND percent <= 100),
  amount numeric(14,2) CHECK (amount > 0),
  -- Bedingungen beim Einlösen
  minimum_gross numeric(14,2) NOT NULL DEFAULT 0 CHECK (minimum_gross >= 0),
  group_id uuid,
  excludes_reduced boolean NOT NULL DEFAULT false,
  -- Einmalig: jeder Bon trägt einen eigenen Code. Sonst gilt der gemeinsame Code beliebig oft, auch von Flyer oder Aushang.
  single_use boolean NOT NULL DEFAULT true,
  code text CHECK (code ~ '^[A-Z][A-Z0-9]{3,15}$'),
  valid_days integer CHECK (valid_days BETWEEN 1 AND 1095),
  valid_to date,
  -- Druck auf Verkaufsbons; ohne Zeitraum erscheint nichts auf dem Bon
  print_from date,
  print_to date,
  print_minimum numeric(14,2) NOT NULL DEFAULT 0 CHECK (print_minimum >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended', 'blocked')),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, group_id) REFERENCES product_group (tenant_id, id),
  CHECK ((print_from IS NULL) = (print_to IS NULL) AND (print_to IS NULL OR print_to >= print_from)),
  CHECK (CASE kind
    WHEN 'advert' THEN num_nonnulls(percent, amount, group_id, code, valid_days, valid_to) = 0 AND minimum_gross = 0 AND print_from IS NOT NULL
    ELSE num_nonnulls(percent, amount) = 1 AND num_nonnulls(valid_days, valid_to) = 1 AND (amount IS NULL OR minimum_gross >= amount) AND single_use = (code IS NULL) AND (single_use OR valid_to IS NOT NULL) END)
);
CREATE INDEX cash_coupon_print_idx ON cash_coupon (tenant_id, print_to) WHERE status = 'active' AND print_to IS NOT NULL;

-- Was gedruckt wurde: Wortlaut und Code stehen fest, damit jeder Nachdruck gleich aussieht
CREATE TABLE cash_coupon_print (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  coupon_id uuid NOT NULL,
  -- leer: einzeln ausgegeben, nicht auf einem Bon
  receipt_id uuid,
  title text NOT NULL,
  text text NOT NULL DEFAULT '',
  code text,
  valid_to date,
  training boolean NOT NULL DEFAULT false,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, receipt_id, coupon_id),
  FOREIGN KEY (tenant_id, coupon_id) REFERENCES cash_coupon (tenant_id, id),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES cash_receipt (tenant_id, id),
  CHECK ((code IS NULL) = (valid_to IS NULL))
);
CREATE UNIQUE INDEX cash_coupon_print_code_key ON cash_coupon_print (tenant_id, code) WHERE code ~ '^97[0-9]{14}$';
CREATE INDEX cash_coupon_print_coupon_idx ON cash_coupon_print (tenant_id, coupon_id);

-- Einlösung: höchstens ein Coupon je Beleg. Ist der Beleg storniert, zählt sie nicht mehr.
CREATE TABLE cash_coupon_use (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  coupon_id uuid NOT NULL,
  print_id uuid,
  receipt_id uuid NOT NULL,
  title text NOT NULL,
  hint text NOT NULL,
  -- gewährter Nachlass mit Steuer
  amount numeric(14,2) NOT NULL CHECK (amount >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, receipt_id),
  FOREIGN KEY (tenant_id, coupon_id) REFERENCES cash_coupon (tenant_id, id),
  FOREIGN KEY (tenant_id, print_id) REFERENCES cash_coupon_print (tenant_id, id),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES cash_receipt (tenant_id, id)
);
CREATE INDEX cash_coupon_use_coupon_idx ON cash_coupon_use (tenant_id, coupon_id);
CREATE INDEX cash_coupon_use_print_idx ON cash_coupon_use (tenant_id, print_id) WHERE print_id IS NOT NULL;

-- Gedruckte Zusagen gelten: Sobald ein Coupon ausgegeben oder eingelöst ist, bleiben Wert und Bedingungen; die Gültigkeit lässt sich nur verlängern.
CREATE FUNCTION guard_cash_coupon() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ((NEW.kind, NEW.percent, NEW.amount, NEW.minimum_gross, NEW.group_id, NEW.excludes_reduced, NEW.single_use, NEW.code, NEW.valid_days) IS DISTINCT FROM (OLD.kind, OLD.percent, OLD.amount, OLD.minimum_gross, OLD.group_id, OLD.excludes_reduced, OLD.single_use, OLD.code, OLD.valid_days) OR NEW.valid_to < OLD.valid_to)
    AND (EXISTS (SELECT 1 FROM cash_coupon_print WHERE coupon_id = OLD.id) OR EXISTS (SELECT 1 FROM cash_coupon_use WHERE coupon_id = OLD.id)) THEN RAISE EXCEPTION 'printed coupon is fixed' USING ERRCODE = 'NX159'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cash_coupon_guard BEFORE UPDATE ON cash_coupon FOR EACH ROW EXECUTE FUNCTION guard_cash_coupon();
CREATE TRIGGER cash_coupon_touch BEFORE UPDATE ON cash_coupon FOR EACH ROW EXECUTE FUNCTION touch_row();
CREATE TRIGGER cash_coupon_print_immutable BEFORE UPDATE OR DELETE ON cash_coupon_print FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER cash_coupon_use_immutable BEFORE UPDATE OR DELETE ON cash_coupon_use FOR EACH ROW EXECUTE FUNCTION forbid_change();
CREATE TRIGGER cash_coupon_audit AFTER INSERT OR UPDATE OR DELETE ON cash_coupon FOR EACH ROW EXECUTE FUNCTION audit_row();
-- Der Code ist Geld wert und steht deshalb nicht im Protokoll
CREATE TRIGGER cash_coupon_print_audit AFTER INSERT ON cash_coupon_print FOR EACH ROW EXECUTE FUNCTION audit_row('code');
CREATE TRIGGER cash_coupon_use_audit AFTER INSERT ON cash_coupon_use FOR EACH ROW EXECUTE FUNCTION audit_row();
ALTER TABLE cash_coupon ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_coupon_print ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_coupon_use ENABLE ROW LEVEL SECURITY;
CREATE POLICY internal_all ON cash_coupon USING (tenant_id = current_tenant() AND current_partner() IS NULL);
CREATE POLICY internal_all ON cash_coupon_print USING (tenant_id = current_tenant() AND current_partner() IS NULL);
CREATE POLICY internal_all ON cash_coupon_use USING (tenant_id = current_tenant() AND current_partner() IS NULL);
GRANT SELECT, INSERT, UPDATE, DELETE ON cash_coupon TO nexora_app;
GRANT SELECT, INSERT ON cash_coupon_print, cash_coupon_use TO nexora_app;

-- Coupons unter dem Bon oder nach dem Schnitt als eigener Zettel
ALTER TABLE cash_register ADD COLUMN coupon_cut boolean NOT NULL DEFAULT false;
