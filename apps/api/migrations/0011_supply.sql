-- Einkauf und Lager: Lagerorte, Bestandsjournal, Serien und Chargen, Bestellung, Wareneingang, Reservierung,
-- Lieferung, Inventur, Material am Serviceauftrag, Prüfung von Eingangsrechnungen.

-- Fachliche Fehlercodes der Trigger, in errors.ts übersetzt:
--   NX111 Bestand reicht nicht, NX112 Exemplar nicht am angegebenen Ort, NX113 Exemplar bereits im Bestand,
--   NX114 Beleg ist abgeschlossen, NX115 Serien- oder Chargenangabe fehlt, NX116 Artikel hat bereits Lagerbewegungen

-- ── Stammdaten ──
CREATE TABLE stock_location (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  code text NOT NULL CHECK (code ~ '^[A-Za-z0-9._/-]{1,30}$'),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  kind text NOT NULL CHECK (kind IN ('warehouse', 'bin', 'vehicle', 'workshop', 'transit', 'quarantine')),
  -- nach dem Anlegen unveränderlich, dadurch entstehen keine Kreise
  parent_id uuid,
  -- Person, die das Fahrzeug- oder Technikerlager führt
  user_id uuid,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code),
  CHECK ((kind = 'bin') = (parent_id IS NOT NULL)),
  CHECK (user_id IS NULL OR kind = 'vehicle'),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES stock_location (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX stock_location_parent_idx ON stock_location (tenant_id, parent_id);
CREATE INDEX stock_location_user_idx ON stock_location (tenant_id, user_id);

-- Genau eine Zeile je Mandant
CREATE TABLE supply_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES tenant,
  -- Bestellungen ab diesem Nettowert brauchen eine Freigabe; NULL = nie
  approval_limit numeric(14,2) CHECK (approval_limit >= 0),
  over_delivery_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (over_delivery_percent BETWEEN 0 AND 100),
  -- Rechnungspreis: beide Grenzen müssen eingehalten sein
  price_tolerance_percent numeric(5,2) NOT NULL DEFAULT 2 CHECK (price_tolerance_percent BETWEEN 0 AND 100),
  price_tolerance_amount numeric(14,2) NOT NULL DEFAULT 5 CHECK (price_tolerance_amount >= 0),
  default_location_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, default_location_id) REFERENCES stock_location (tenant_id, id)
);
CREATE INDEX supply_settings_location_idx ON supply_settings (tenant_id, default_location_id);

CREATE TABLE product_supplier (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  product_id uuid NOT NULL,
  supplier_id uuid NOT NULL,
  supplier_number text NOT NULL DEFAULT '',
  price numeric(14,4) NOT NULL DEFAULT 0 CHECK (price >= 0),
  minimum_quantity numeric(14,3) NOT NULL DEFAULT 1 CHECK (minimum_quantity > 0),
  -- Bestellmengen werden auf ein Vielfaches der Verpackungseinheit aufgerundet
  pack_size numeric(14,3) NOT NULL DEFAULT 1 CHECK (pack_size > 0),
  lead_days integer NOT NULL DEFAULT 0 CHECK (lead_days BETWEEN 0 AND 730),
  preferred boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, product_id, supplier_id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES business_partner (tenant_id, id)
);
CREATE UNIQUE INDEX product_supplier_one_preferred ON product_supplier (tenant_id, product_id) WHERE preferred;
CREATE INDEX product_supplier_supplier_idx ON product_supplier (tenant_id, supplier_id);

-- Disposition je Artikel, getrennt vom Artikelstamm des Vertriebs
CREATE TABLE product_planning (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  product_id uuid NOT NULL,
  minimum_stock numeric(14,3) NOT NULL DEFAULT 0 CHECK (minimum_stock >= 0),
  target_stock numeric(14,3) NOT NULL DEFAULT 0,
  location_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, product_id),
  CHECK (target_stock >= minimum_stock),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES stock_location (tenant_id, id)
);
CREATE INDEX product_planning_location_idx ON product_planning (tenant_id, location_id);

-- ── Exemplare und Chargen ──
CREATE TABLE stock_batch (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  product_id uuid NOT NULL,
  number text NOT NULL CHECK (length(trim(number)) BETWEEN 1 AND 100),
  expires_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, product_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id)
);
CREATE UNIQUE INDEX stock_batch_number_idx ON stock_batch (tenant_id, product_id, upper(regexp_replace(number, '\s', '', 'g')));

-- Ein Exemplar behält seine Nummer für immer. Ort, Zustand und Status folgen allein aus dem Journal.
CREATE TABLE stock_serial (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  product_id uuid NOT NULL,
  number text NOT NULL CHECK (length(trim(number)) BETWEEN 1 AND 100),
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'in_stock', 'delivered', 'installed', 'consumed', 'lost', 'scrapped', 'returned_supplier', 'voided')),
  location_id uuid,
  state text CHECK (state IN ('available', 'reserved', 'blocked', 'defective')),
  -- Fremdeigentum; NULL = eigener Bestand
  owner_id uuid,
  -- Kunde, bei dem sich das Exemplar befindet
  partner_id uuid,
  -- eigene Kosten beim Zugang, nie für Kunden
  unit_cost numeric(14,4) CHECK (unit_cost >= 0),
  warranty_until date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, product_id, id),
  CHECK ((status = 'in_stock') = (location_id IS NOT NULL)),
  CHECK ((location_id IS NULL) = (state IS NULL)),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES stock_location (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id)
);
CREATE UNIQUE INDEX stock_serial_number_idx ON stock_serial (tenant_id, product_id, upper(regexp_replace(number, '\s', '', 'g')));
CREATE INDEX stock_serial_location_idx ON stock_serial (tenant_id, location_id, state);
CREATE INDEX stock_serial_partner_idx ON stock_serial (tenant_id, partner_id);
CREATE INDEX stock_serial_owner_idx ON stock_serial (tenant_id, owner_id);
CREATE INDEX stock_serial_trgm_idx ON stock_serial USING gin (lower(number) gin_trgm_ops);

-- ── Bestandsjournal: nur anfügen; Korrektur ist eine Gegenbewegung ──
CREATE TABLE stock_movement (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  tenant_id uuid NOT NULL REFERENCES tenant,
  kind text NOT NULL,
  product_id uuid NOT NULL,
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit text NOT NULL,
  from_location_id uuid,
  from_state text CHECK (from_state IN ('available', 'reserved', 'blocked', 'defective')),
  to_location_id uuid,
  to_state text CHECK (to_state IN ('available', 'reserved', 'blocked', 'defective')),
  owner_id uuid,
  serial_id uuid,
  batch_id uuid,
  -- Kunde der Bewegung (Lieferung, Einbau, Retoure)
  partner_id uuid,
  -- Kostenbasis je Einheit und ihre Herkunft. Bewusst keine Bestandsbewertung.
  unit_cost numeric(14,4) CHECK (unit_cost >= 0),
  cost_basis text NOT NULL DEFAULT 'none' CHECK (cost_basis IN ('document', 'serial', 'batch', 'last_receipt', 'list_price', 'manual', 'none')),
  document_type text NOT NULL CHECK (document_type ~ '^[a-z_]{3,40}$'),
  document_id uuid NOT NULL,
  document_item_id uuid,
  cost_center_id uuid,
  reason text NOT NULL DEFAULT '',
  -- Entnahme, zu der diese Rückgabe gehört
  origin_id uuid,
  reverses_id uuid,
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  UNIQUE (tenant_id, reverses_id),
  CHECK ((from_location_id IS NULL) = (from_state IS NULL)),
  CHECK ((to_location_id IS NULL) = (to_state IS NULL)),
  CHECK (from_location_id IS DISTINCT FROM to_location_id OR from_state IS DISTINCT FROM to_state),
  CHECK (serial_id IS NULL OR quantity = 1),
  CHECK (CASE
    WHEN kind IN ('receipt', 'opening', 'delivery_return', 'issue_return', 'inventory_gain', 'custody_in') THEN from_location_id IS NULL AND to_location_id IS NOT NULL
    WHEN kind IN ('delivery', 'issue_service', 'issue_consumable', 'issue_warranty', 'loss', 'scrap', 'supplier_return', 'inventory_loss', 'custody_out') THEN from_location_id IS NOT NULL AND to_location_id IS NULL
    WHEN kind IN ('transfer', 'state_change', 'reserve', 'release') THEN from_location_id IS NOT NULL AND to_location_id IS NOT NULL
    WHEN kind = 'reversal' THEN reverses_id IS NOT NULL
    ELSE false END),
  CHECK (kind NOT IN ('loss', 'scrap', 'inventory_gain', 'inventory_loss', 'reversal', 'opening') OR length(trim(reason)) > 0),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
  FOREIGN KEY (tenant_id, from_location_id) REFERENCES stock_location (tenant_id, id),
  FOREIGN KEY (tenant_id, to_location_id) REFERENCES stock_location (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id, serial_id) REFERENCES stock_serial (tenant_id, product_id, id),
  FOREIGN KEY (tenant_id, product_id, batch_id) REFERENCES stock_batch (tenant_id, product_id, id),
  FOREIGN KEY (tenant_id, cost_center_id) REFERENCES cost_center (tenant_id, id),
  FOREIGN KEY (tenant_id, origin_id) REFERENCES stock_movement (tenant_id, id),
  FOREIGN KEY (tenant_id, reverses_id) REFERENCES stock_movement (tenant_id, id)
);
CREATE INDEX stock_movement_product_idx ON stock_movement (tenant_id, product_id, seq DESC);
CREATE INDEX stock_movement_serial_idx ON stock_movement (tenant_id, serial_id, seq) WHERE serial_id IS NOT NULL;
CREATE INDEX stock_movement_batch_idx ON stock_movement (tenant_id, batch_id) WHERE batch_id IS NOT NULL;
CREATE INDEX stock_movement_document_idx ON stock_movement (tenant_id, document_type, document_id);
CREATE INDEX stock_movement_origin_idx ON stock_movement (tenant_id, origin_id) WHERE origin_id IS NOT NULL;
CREATE INDEX stock_movement_partner_idx ON stock_movement (tenant_id, partner_id) WHERE partner_id IS NOT NULL;

-- Saldo je Artikel, Ort, Zustand, Eigentümer und Charge. Nur der Journal-Trigger schreibt ihn.
CREATE TABLE stock_balance (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  product_id uuid NOT NULL,
  location_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('available', 'reserved', 'blocked', 'defective')),
  owner_id uuid,
  batch_id uuid,
  quantity numeric(14,3) NOT NULL CHECK (quantity >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE NULLS NOT DISTINCT (tenant_id, product_id, location_id, state, owner_id, batch_id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES stock_location (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id, batch_id) REFERENCES stock_batch (tenant_id, product_id, id)
);
CREATE INDEX stock_balance_location_idx ON stock_balance (tenant_id, location_id);

CREATE FUNCTION apply_stock_movement() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_tracking text;
  v_stocked boolean;
  s stock_serial;
BEGIN
  SELECT tracking, stocked INTO v_tracking, v_stocked FROM product WHERE tenant_id = NEW.tenant_id AND id = NEW.product_id;
  IF NOT v_stocked THEN RAISE EXCEPTION 'product is not stocked' USING ERRCODE = 'foreign_key_violation'; END IF;
  IF (v_tracking = 'serial') <> (NEW.serial_id IS NOT NULL) OR (v_tracking = 'batch') <> (NEW.batch_id IS NOT NULL) THEN
    RAISE EXCEPTION 'serial or batch required' USING ERRCODE = 'NX115';
  END IF;
  IF NEW.to_location_id IS NOT NULL AND NEW.kind <> 'reversal'
     AND NOT (SELECT active FROM stock_location WHERE tenant_id = NEW.tenant_id AND id = NEW.to_location_id) THEN
    RAISE EXCEPTION 'location is inactive' USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF NEW.serial_id IS NOT NULL THEN
    SELECT * INTO s FROM stock_serial WHERE tenant_id = NEW.tenant_id AND id = NEW.serial_id FOR UPDATE;
    IF NEW.from_location_id IS NULL AND s.location_id IS NOT NULL THEN
      RAISE EXCEPTION 'serial is already in stock' USING ERRCODE = 'NX113';
    END IF;
    IF NEW.from_location_id IS NOT NULL AND (s.location_id IS DISTINCT FROM NEW.from_location_id OR s.state IS DISTINCT FROM NEW.from_state OR s.owner_id IS DISTINCT FROM NEW.owner_id) THEN
      RAISE EXCEPTION 'serial is not at this location' USING ERRCODE = 'NX112';
    END IF;
    UPDATE stock_serial SET
      location_id = NEW.to_location_id, state = NEW.to_state, owner_id = NEW.owner_id,
      partner_id = CASE WHEN NEW.to_location_id IS NULL THEN NEW.partner_id END,
      unit_cost = CASE WHEN NEW.from_location_id IS NULL AND NEW.kind IN ('receipt', 'opening', 'inventory_gain') THEN NEW.unit_cost ELSE unit_cost END,
      status = CASE WHEN NEW.to_location_id IS NOT NULL THEN 'in_stock' ELSE CASE NEW.kind
        WHEN 'delivery' THEN 'delivered' WHEN 'custody_out' THEN 'delivered' WHEN 'issue_service' THEN 'installed' WHEN 'issue_warranty' THEN 'installed'
        WHEN 'issue_consumable' THEN 'consumed' WHEN 'scrap' THEN 'scrapped' WHEN 'supplier_return' THEN 'returned_supplier' WHEN 'reversal' THEN 'voided' ELSE 'lost' END END
    WHERE tenant_id = NEW.tenant_id AND id = NEW.serial_id;
  END IF;

  -- Die Zeilensperre des UPDATE reiht gleichzeitige Abgänge ein; die Bedingung sieht danach den aktuellen Stand
  IF NEW.from_location_id IS NOT NULL THEN
    UPDATE stock_balance SET quantity = quantity - NEW.quantity, updated_at = now()
    WHERE tenant_id = NEW.tenant_id AND product_id = NEW.product_id AND location_id = NEW.from_location_id AND state = NEW.from_state
      AND owner_id IS NOT DISTINCT FROM NEW.owner_id AND batch_id IS NOT DISTINCT FROM NEW.batch_id AND quantity >= NEW.quantity;
    IF NOT FOUND THEN RAISE EXCEPTION 'insufficient stock' USING ERRCODE = 'NX111'; END IF;
  END IF;
  IF NEW.to_location_id IS NOT NULL THEN
    INSERT INTO stock_balance (tenant_id, product_id, location_id, state, owner_id, batch_id, quantity)
    VALUES (NEW.tenant_id, NEW.product_id, NEW.to_location_id, NEW.to_state, NEW.owner_id, NEW.batch_id, NEW.quantity)
    ON CONFLICT (tenant_id, product_id, location_id, state, owner_id, batch_id)
    DO UPDATE SET quantity = stock_balance.quantity + EXCLUDED.quantity, updated_at = now();
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER stock_movement_apply AFTER INSERT ON stock_movement FOR EACH ROW EXECUTE FUNCTION apply_stock_movement();
CREATE TRIGGER stock_movement_stamp BEFORE INSERT ON stock_movement FOR EACH ROW EXECUTE FUNCTION stamp_creator();
-- Material am Serviceauftrag: nach der Fertigstellung erst wieder öffnen
CREATE FUNCTION check_movement_order() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE s text;
BEGIN
  SELECT status INTO s FROM service_order WHERE tenant_id = NEW.tenant_id AND id = NEW.document_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown order' USING ERRCODE = 'foreign_key_violation'; END IF;
  IF s IN ('completed', 'closed', 'cancelled') THEN RAISE EXCEPTION 'order is completed' USING ERRCODE = 'NX005'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_movement_order BEFORE INSERT ON stock_movement FOR EACH ROW WHEN (NEW.document_type = 'service_order') EXECUTE FUNCTION check_movement_order();

CREATE FUNCTION guard_serial() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.number <> OLD.number OR NEW.product_id <> OLD.product_id THEN RAISE EXCEPTION 'serial identity is immutable' USING ERRCODE = 'NX114'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_serial_guard BEFORE UPDATE ON stock_serial FOR EACH ROW EXECUTE FUNCTION guard_serial();

-- Serienpflicht und Lagerführung stehen fest, sobald es Bewegungen gibt: sonst passten Saldo und Exemplare nicht mehr zusammen
CREATE FUNCTION guard_stocked_product() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM stock_movement WHERE tenant_id = OLD.tenant_id AND product_id = OLD.id) THEN
    RAISE EXCEPTION 'product has stock movements' USING ERRCODE = 'NX116';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER product_stock_guard BEFORE UPDATE ON product FOR EACH ROW
  WHEN (OLD.tracking <> NEW.tracking OR OLD.stocked <> NEW.stocked OR OLD.unit <> NEW.unit) EXECUTE FUNCTION guard_stocked_product();

-- Abweichung zwischen Journal und Saldo; muss immer leer sein
CREATE VIEW stock_reconciliation WITH (security_invoker = true) AS
  WITH journal AS (
    SELECT tenant_id, product_id, location_id, state, owner_id, batch_id, sum(quantity) AS quantity FROM (
      SELECT tenant_id, product_id, to_location_id AS location_id, to_state AS state, owner_id, batch_id, quantity FROM stock_movement WHERE to_location_id IS NOT NULL
      UNION ALL
      SELECT tenant_id, product_id, from_location_id, from_state, owner_id, batch_id, -quantity FROM stock_movement WHERE from_location_id IS NOT NULL) m
    GROUP BY 1, 2, 3, 4, 5, 6)
  SELECT coalesce(j.tenant_id, b.tenant_id) AS tenant_id, coalesce(j.product_id, b.product_id) AS product_id, coalesce(j.location_id, b.location_id) AS location_id, coalesce(j.state, b.state) AS state,
         coalesce(j.quantity, 0) AS journal, coalesce(b.quantity, 0) AS balance
  FROM journal j FULL JOIN stock_balance b ON b.tenant_id = j.tenant_id AND b.product_id = j.product_id AND b.location_id = j.location_id AND b.state = j.state
    AND coalesce(b.owner_id::text, '') = coalesce(j.owner_id::text, '') AND coalesce(b.batch_id::text, '') = coalesce(j.batch_id::text, '')
  WHERE coalesce(j.quantity, 0) <> coalesce(b.quantity, 0);

-- Beleg für Umlagerung, Zustandswechsel, Anfangsbestand, Verlust und Fremdeigentum
CREATE TABLE stock_document (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('transfer', 'state_change', 'opening', 'loss', 'scrap', 'custody_in', 'custody_out', 'reversal')),
  reason text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number)
);

-- Befehle mit der UUID des Aufrufers: Wiederholungen nach Verbindungsabbruch wirken genau einmal
CREATE TABLE supply_operation (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL REFERENCES tenant,
  user_id uuid NOT NULL,
  action text NOT NULL,
  payload jsonb NOT NULL,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX supply_operation_user_idx ON supply_operation (tenant_id, user_id, created_at);

-- ── Einkauf ──
CREATE TABLE purchase_order (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  -- eine geänderte, bereits gesendete Bestellung erhält die nächste Fassung
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  supplier_id uuid NOT NULL,
  contact_id uuid,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approval', 'approved', 'ordered', 'completed', 'cancelled')),
  order_date date NOT NULL,
  expected_on date,
  payment_term_id uuid,
  currency char(3) NOT NULL DEFAULT 'EUR',
  -- erscheint auf der Bestellung
  note text NOT NULL DEFAULT '',
  internal_note text NOT NULL DEFAULT '',
  net_total numeric(14,2) NOT NULL DEFAULT 0,
  -- Direktlieferung vom Lieferanten an einen Kunden
  ship_partner_id uuid,
  ship_site_id uuid,
  sales_document_id uuid,
  created_by uuid,
  created_by_name text NOT NULL DEFAULT '',
  approved_by_name text NOT NULL DEFAULT '',
  approved_at timestamptz,
  approval_note text NOT NULL DEFAULT '',
  -- none: unter der Freigabegrenze · self: eigene Bestellung freigegeben · other: Freigabe durch eine andere Person
  approval_kind text CHECK (approval_kind IN ('none', 'self', 'other')),
  ordered_at timestamptz,
  confirmation_number text NOT NULL DEFAULT '',
  confirmed_on date,
  announced_on date,
  cancel_reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  CHECK ((status IN ('approved', 'ordered', 'completed')) <= (approval_kind IS NOT NULL)),
  CHECK (ship_site_id IS NULL OR ship_partner_id IS NOT NULL),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id, contact_id) REFERENCES contact (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, payment_term_id) REFERENCES payment_term (tenant_id, id),
  FOREIGN KEY (tenant_id, ship_partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, ship_partner_id, ship_site_id) REFERENCES site (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, ship_partner_id, sales_document_id) REFERENCES sales_document (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES membership (tenant_id, user_id)
);
CREATE INDEX purchase_order_supplier_idx ON purchase_order (tenant_id, supplier_id, order_date DESC);
CREATE INDEX purchase_order_status_idx ON purchase_order (tenant_id, status, expected_on);
CREATE INDEX purchase_order_ship_idx ON purchase_order (tenant_id, ship_partner_id, sales_document_id) WHERE ship_partner_id IS NOT NULL;

CREATE TABLE purchase_order_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  order_id uuid NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  product_id uuid,
  supplier_number text NOT NULL DEFAULT '',
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit text NOT NULL CHECK (length(trim(unit)) BETWEEN 1 AND 20),
  unit_price numeric(14,4) NOT NULL CHECK (unit_price >= 0),
  discount_percent numeric(5,2) NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
  net_amount numeric(14,2) NOT NULL,
  tax_class text NOT NULL DEFAULT 'standard' CHECK (tax_class IN ('standard', 'reduced', 'exempt')),
  expected_on date,
  confirmed_quantity numeric(14,3) CHECK (confirmed_quantity >= 0),
  confirmed_on date,
  confirmed_price numeric(14,4) CHECK (confirmed_price >= 0),
  -- begründet nicht mehr erwartete Restmenge
  closed_quantity numeric(14,3) NOT NULL DEFAULT 0 CHECK (closed_quantity >= 0),
  close_reason text NOT NULL DEFAULT '',
  sales_item_id uuid,
  cost_center_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, order_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES purchase_order (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
  FOREIGN KEY (tenant_id, sales_item_id) REFERENCES sales_item (tenant_id, id),
  FOREIGN KEY (tenant_id, cost_center_id) REFERENCES cost_center (tenant_id, id)
);
CREATE INDEX purchase_order_item_order_idx ON purchase_order_item (tenant_id, order_id, position);
CREATE INDEX purchase_order_item_product_idx ON purchase_order_item (tenant_id, product_id);
CREATE INDEX purchase_order_item_sales_idx ON purchase_order_item (tenant_id, sales_item_id) WHERE sales_item_id IS NOT NULL;

-- Positionen stehen fest, sobald die Bestellung den Entwurf verlässt; danach nur Bestätigung und Restmenge
CREATE FUNCTION guard_purchase_item() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r jsonb := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  free text[] := '{confirmed_quantity,confirmed_on,confirmed_price,closed_quantity,close_reason,version,updated_at}';
BEGIN
  IF (SELECT status FROM purchase_order WHERE id = (r ->> 'order_id')::uuid) <> 'draft'
     AND (TG_OP <> 'UPDATE' OR to_jsonb(NEW) - free <> to_jsonb(OLD) - free) THEN
    RAISE EXCEPTION 'purchase order is final' USING ERRCODE = 'NX114';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER purchase_order_item_guard BEFORE INSERT OR UPDATE OR DELETE ON purchase_order_item FOR EACH ROW EXECUTE FUNCTION guard_purchase_item();

CREATE TABLE purchase_request (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  product_id uuid,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit text NOT NULL DEFAULT 'Stück' CHECK (length(trim(unit)) BETWEEN 1 AND 20),
  needed_on date,
  supplier_id uuid,
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'minimum_stock', 'sales_order', 'service_order')),
  sales_item_id uuid,
  service_order_id uuid,
  note text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'ordered', 'cancelled')),
  -- Bestellposition, die den Bedarf deckt
  order_item_id uuid,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (order_item_id IS NULL OR status = 'ordered'),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, sales_item_id) REFERENCES sales_item (tenant_id, id),
  FOREIGN KEY (tenant_id, service_order_id) REFERENCES service_order (tenant_id, id),
  FOREIGN KEY (tenant_id, order_item_id) REFERENCES purchase_order_item (tenant_id, id)
);
CREATE INDEX purchase_request_status_idx ON purchase_request (tenant_id, status, needed_on);
CREATE INDEX purchase_request_product_idx ON purchase_request (tenant_id, product_id);
CREATE INDEX purchase_request_supplier_idx ON purchase_request (tenant_id, supplier_id);
CREATE INDEX purchase_request_sales_idx ON purchase_request (tenant_id, sales_item_id) WHERE sales_item_id IS NOT NULL;
CREATE INDEX purchase_request_service_idx ON purchase_request (tenant_id, service_order_id) WHERE service_order_id IS NOT NULL;
CREATE INDEX purchase_request_item_idx ON purchase_request (tenant_id, order_item_id) WHERE order_item_id IS NOT NULL;

-- Wareneingang, Rücksendung an den Lieferanten und Storno; Mengen sind immer positiv, die Art bestimmt die Richtung
CREATE TABLE goods_receipt (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  kind text NOT NULL DEFAULT 'receipt' CHECK (kind IN ('receipt', 'return', 'reversal')),
  order_id uuid NOT NULL,
  reverses_id uuid,
  -- Rücksendung: der Lieferant liefert Ersatz, die Menge ist wieder offen
  replacement boolean NOT NULL DEFAULT false,
  supplier_note text NOT NULL DEFAULT '',
  delivered_on date NOT NULL,
  note text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, order_id, id),
  UNIQUE (tenant_id, number),
  UNIQUE (tenant_id, reverses_id),
  CHECK ((kind = 'reversal') = (reverses_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, order_id) REFERENCES purchase_order (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id, reverses_id) REFERENCES goods_receipt (tenant_id, order_id, id)
);
CREATE INDEX goods_receipt_order_idx ON goods_receipt (tenant_id, order_id, delivered_on);

CREATE TABLE goods_receipt_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  order_id uuid NOT NULL,
  receipt_id uuid NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  order_item_id uuid NOT NULL,
  product_id uuid,
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  condition text NOT NULL DEFAULT 'ok' CHECK (condition IN ('ok', 'damaged', 'wrong')),
  location_id uuid,
  batch_id uuid,
  unit_cost numeric(14,4),
  -- Begründung bei Überlieferung oder Rücksendung
  reason text NOT NULL DEFAULT '',
  inspection text NOT NULL DEFAULT 'none' CHECK (inspection IN ('none', 'pending', 'passed', 'failed')),
  inspection_note text NOT NULL DEFAULT '',
  inspected_by_name text NOT NULL DEFAULT '',
  inspected_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id, receipt_id) REFERENCES goods_receipt (tenant_id, order_id, id),
  FOREIGN KEY (tenant_id, order_id, order_item_id) REFERENCES purchase_order_item (tenant_id, order_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES stock_location (tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES stock_batch (tenant_id, id)
);
CREATE INDEX goods_receipt_item_receipt_idx ON goods_receipt_item (tenant_id, order_id, receipt_id);
CREATE INDEX goods_receipt_item_order_idx ON goods_receipt_item (tenant_id, order_id, order_item_id);
CREATE INDEX goods_receipt_item_inspection_idx ON goods_receipt_item (tenant_id, created_at) WHERE inspection = 'pending';

-- Fortschritt je Bestellposition: geliefert, zurückgesendet, noch offen
CREATE VIEW purchase_order_item_progress WITH (security_invoker = true) AS
  SELECT i.tenant_id, i.id, i.order_id, x.received, x.returned, greatest(i.quantity - x.received + x.replaced - i.closed_quantity, 0) AS open
  FROM purchase_order_item i CROSS JOIN LATERAL (
    SELECT coalesce(sum(CASE r.kind WHEN 'receipt' THEN g.quantity WHEN 'reversal' THEN -g.quantity ELSE 0 END), 0) AS received,
           coalesce(sum(g.quantity) FILTER (WHERE r.kind = 'return'), 0) AS returned,
           coalesce(sum(g.quantity) FILTER (WHERE r.kind = 'return' AND r.replacement), 0) AS replaced
    FROM goods_receipt_item g JOIN goods_receipt r ON r.id = g.receipt_id
    WHERE g.tenant_id = i.tenant_id AND g.order_id = i.order_id AND g.order_item_id = i.id) x;

-- ── Reservierung: konkret an Ort, Charge oder Exemplar gebunden ──
CREATE TABLE stock_reservation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  product_id uuid NOT NULL,
  location_id uuid NOT NULL,
  serial_id uuid,
  batch_id uuid,
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  -- noch reserviert; Rest ist verbraucht oder freigegeben
  open_quantity numeric(14,3) NOT NULL,
  sales_item_id uuid,
  service_order_id uuid,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  CHECK (open_quantity BETWEEN 0 AND quantity),
  CHECK ((sales_item_id IS NULL) <> (service_order_id IS NULL)),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES stock_location (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id, serial_id) REFERENCES stock_serial (tenant_id, product_id, id),
  FOREIGN KEY (tenant_id, product_id, batch_id) REFERENCES stock_batch (tenant_id, product_id, id),
  FOREIGN KEY (tenant_id, partner_id, sales_item_id) REFERENCES sales_item (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, service_order_id) REFERENCES service_order (tenant_id, partner_id, id)
);
CREATE INDEX stock_reservation_product_idx ON stock_reservation (tenant_id, product_id) WHERE open_quantity > 0;
CREATE INDEX stock_reservation_sales_idx ON stock_reservation (tenant_id, partner_id, sales_item_id) WHERE sales_item_id IS NOT NULL;
CREATE INDEX stock_reservation_service_idx ON stock_reservation (tenant_id, partner_id, service_order_id) WHERE service_order_id IS NOT NULL;
CREATE UNIQUE INDEX stock_reservation_serial_idx ON stock_reservation (tenant_id, serial_id) WHERE open_quantity > 0 AND serial_id IS NOT NULL;

-- ── Lieferung an Kunden und Retoure ──
CREATE TABLE delivery (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  kind text NOT NULL DEFAULT 'delivery' CHECK (kind IN ('delivery', 'return')),
  partner_id uuid NOT NULL,
  site_id uuid,
  contact_id uuid,
  sales_document_id uuid,
  -- Direktlieferung: Wareneingang, aus dem sie entstand
  receipt_id uuid,
  -- Retoure: ursprüngliche Lieferung
  returns_id uuid,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'picked', 'posted', 'cancelled')),
  -- Anschrift zum Zeitpunkt der Buchung
  address text NOT NULL DEFAULT '',
  -- erscheint auf dem Lieferschein
  note text NOT NULL DEFAULT '',
  internal_note text NOT NULL DEFAULT '',
  shipping text NOT NULL DEFAULT 'own' CHECK (shipping IN ('own', 'carrier', 'pickup', 'direct')),
  carrier text NOT NULL DEFAULT '',
  tracking_number text NOT NULL DEFAULT '',
  packages integer CHECK (packages BETWEEN 1 AND 9999),
  -- Retoure: Ersatz wird geliefert, die Menge ist wieder offen
  replacement boolean NOT NULL DEFAULT false,
  -- Retoure: Betrag gutschreiben oder offene Abrechnung kürzen
  credit boolean NOT NULL DEFAULT true,
  reason text NOT NULL DEFAULT '',
  delivered_on date,
  posted_at timestamptz,
  posted_by_name text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, id),
  UNIQUE (tenant_id, number),
  CHECK ((kind = 'return') = (returns_id IS NOT NULL)),
  CHECK ((status = 'posted') = (posted_at IS NOT NULL)),
  FOREIGN KEY (tenant_id, partner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, site_id) REFERENCES site (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, contact_id) REFERENCES contact (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, sales_document_id) REFERENCES sales_document (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, receipt_id) REFERENCES goods_receipt (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, returns_id) REFERENCES delivery (tenant_id, partner_id, id)
);
CREATE INDEX delivery_partner_idx ON delivery (tenant_id, partner_id, created_at DESC);
CREATE INDEX delivery_sales_idx ON delivery (tenant_id, partner_id, sales_document_id);
CREATE INDEX delivery_returns_idx ON delivery (tenant_id, partner_id, returns_id) WHERE returns_id IS NOT NULL;
CREATE INDEX delivery_status_idx ON delivery (tenant_id, status, created_at DESC);

CREATE TABLE delivery_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  delivery_id uuid NOT NULL,
  position integer NOT NULL CHECK (position > 0),
  sales_item_id uuid,
  returns_item_id uuid,
  product_id uuid NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit text NOT NULL,
  location_id uuid NOT NULL,
  batch_id uuid,
  -- Retoure: Zustand bei der Einlagerung
  state text NOT NULL DEFAULT 'available' CHECK (state IN ('available', 'blocked', 'defective')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, delivery_id) REFERENCES delivery (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, sales_item_id) REFERENCES sales_item (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, partner_id, returns_item_id) REFERENCES delivery_item (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
  FOREIGN KEY (tenant_id, location_id) REFERENCES stock_location (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id, batch_id) REFERENCES stock_batch (tenant_id, product_id, id)
);
CREATE INDEX delivery_item_delivery_idx ON delivery_item (tenant_id, partner_id, delivery_id, position);
CREATE INDEX delivery_item_sales_idx ON delivery_item (tenant_id, partner_id, sales_item_id);
CREATE INDEX delivery_item_returns_idx ON delivery_item (tenant_id, partner_id, returns_item_id) WHERE returns_item_id IS NOT NULL;
CREATE INDEX delivery_item_product_idx ON delivery_item (tenant_id, product_id);

CREATE TABLE delivery_item_serial (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  item_id uuid NOT NULL,
  serial_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, item_id, serial_id),
  FOREIGN KEY (tenant_id, partner_id, item_id) REFERENCES delivery_item (tenant_id, partner_id, id),
  FOREIGN KEY (tenant_id, serial_id) REFERENCES stock_serial (tenant_id, id)
);
CREATE INDEX delivery_item_serial_item_idx ON delivery_item_serial (tenant_id, partner_id, item_id);
CREATE INDEX delivery_item_serial_idx ON delivery_item_serial (tenant_id, serial_id);

-- Einfacher Übergabenachweis; ausdrücklich keine qualifizierte elektronische Signatur
CREATE TABLE delivery_handover (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  delivery_id uuid NOT NULL,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  handed_over_at timestamptz NOT NULL,
  note text NOT NULL DEFAULT '',
  signature bytea CHECK (length(signature) <= 300000),
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, delivery_id),
  FOREIGN KEY (tenant_id, partner_id, delivery_id) REFERENCES delivery (tenant_id, partner_id, id)
);
CREATE INDEX delivery_handover_idx ON delivery_handover (tenant_id, partner_id, delivery_id);

-- Gebuchte Lieferungen bleiben; ergänzen lassen sich nur Versandangaben und interne Notiz
CREATE FUNCTION guard_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE free text[] := '{carrier,tracking_number,packages,internal_note,version,updated_at}';
BEGIN
  IF OLD.status IN ('posted', 'cancelled') AND to_jsonb(NEW) - free <> to_jsonb(OLD) - free THEN
    RAISE EXCEPTION 'delivery is final' USING ERRCODE = 'NX114';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER delivery_guard BEFORE UPDATE ON delivery FOR EACH ROW EXECUTE FUNCTION guard_delivery();
CREATE FUNCTION guard_delivery_part() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r jsonb := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  d uuid := coalesce((r ->> 'delivery_id')::uuid, (SELECT delivery_id FROM delivery_item WHERE id = (r ->> 'item_id')::uuid));
BEGIN
  IF (SELECT status FROM delivery WHERE id = d) IN ('posted', 'cancelled') THEN RAISE EXCEPTION 'delivery is final' USING ERRCODE = 'NX114'; END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER delivery_item_guard BEFORE INSERT OR UPDATE OR DELETE ON delivery_item FOR EACH ROW EXECUTE FUNCTION guard_delivery_part();
CREATE TRIGGER delivery_item_serial_guard BEFORE INSERT OR UPDATE OR DELETE ON delivery_item_serial FOR EACH ROW EXECUTE FUNCTION guard_delivery_part();

-- Gerät beim Kunden, das aus einem Exemplar entstand. Kommt es zurück und geht an einen anderen Kunden, entsteht eine neue Zuordnung.
CREATE TABLE serial_asset (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  partner_id uuid NOT NULL,
  serial_id uuid NOT NULL,
  ci_id uuid NOT NULL,
  ended_at timestamptz,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  FOREIGN KEY (tenant_id, serial_id) REFERENCES stock_serial (tenant_id, id),
  FOREIGN KEY (tenant_id, partner_id, ci_id) REFERENCES configuration_item (tenant_id, partner_id, id)
);
CREATE UNIQUE INDEX serial_asset_serial_idx ON serial_asset (tenant_id, serial_id) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX serial_asset_ci_idx ON serial_asset (tenant_id, ci_id) WHERE ended_at IS NULL;
CREATE INDEX serial_asset_partner_idx ON serial_asset (tenant_id, partner_id, ci_id);

-- ── Inventur ──
CREATE TABLE stock_count (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  number text NOT NULL,
  location_id uuid NOT NULL,
  count_day date NOT NULL,
  -- Zählende sehen die Sollmenge nicht
  blind boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'posted', 'cancelled')),
  note text NOT NULL DEFAULT '',
  posted_at timestamptz,
  posted_by_name text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  FOREIGN KEY (tenant_id, location_id) REFERENCES stock_location (tenant_id, id)
);
CREATE UNIQUE INDEX stock_count_one_open ON stock_count (tenant_id, location_id) WHERE status = 'open';

CREATE TABLE stock_count_item (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  count_id uuid NOT NULL,
  product_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'available' CHECK (state IN ('available', 'reserved', 'blocked', 'defective')),
  owner_id uuid,
  batch_id uuid,
  serial_id uuid,
  expected_quantity numeric(14,3) NOT NULL DEFAULT 0 CHECK (expected_quantity >= 0),
  counted_quantity numeric(14,3) CHECK (counted_quantity >= 0),
  reason text NOT NULL DEFAULT '',
  counted_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE NULLS NOT DISTINCT (tenant_id, count_id, product_id, state, owner_id, batch_id, serial_id),
  FOREIGN KEY (tenant_id, count_id) REFERENCES stock_count (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id) REFERENCES product (tenant_id, id),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES business_partner (tenant_id, id),
  FOREIGN KEY (tenant_id, product_id, batch_id) REFERENCES stock_batch (tenant_id, product_id, id),
  FOREIGN KEY (tenant_id, product_id, serial_id) REFERENCES stock_serial (tenant_id, product_id, id)
);
CREATE INDEX stock_count_item_product_idx ON stock_count_item (tenant_id, product_id);
CREATE FUNCTION guard_count() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  r jsonb := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
  -- in einer BEFORE-Prüfung steht in der Tabelle noch der alte Stand
  current text := (SELECT status FROM stock_count WHERE id = coalesce((r ->> 'count_id')::uuid, (r ->> 'id')::uuid));
BEGIN
  IF current <> 'open' THEN
    RAISE EXCEPTION 'stock count is final' USING ERRCODE = 'NX114';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER stock_count_guard BEFORE UPDATE ON stock_count FOR EACH ROW EXECUTE FUNCTION guard_count();
CREATE TRIGGER stock_count_item_guard BEFORE INSERT OR UPDATE OR DELETE ON stock_count_item FOR EACH ROW EXECUTE FUNCTION guard_count();

-- ── Festgeschriebene PDF-Belege ──
CREATE TABLE supply_pdf (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  document_type text NOT NULL CHECK (document_type IN ('purchase_order', 'delivery')),
  document_id uuid NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  number text NOT NULL,
  file bytea NOT NULL,
  size integer NOT NULL,
  sha256 text NOT NULL,
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, document_type, document_id, revision),
  CHECK (encode(sha256(file), 'hex') = sha256 AND length(file) = size)
);

-- ── Eingangsrechnungen: Bezug zur Bestellung, Prüfung, Originaldatei ──
-- Beträge von Gutschriften stehen positiv; die Art des Belegs bestimmt die Richtung.
ALTER TABLE supplier_invoice
  ADD COLUMN created_by uuid,
  ADD COLUMN created_by_name text NOT NULL DEFAULT '',
  ADD COLUMN approved_by_name text NOT NULL DEFAULT '',
  ADD COLUMN approved_at timestamptz,
  ADD COLUMN approval_kind text CHECK (approval_kind IN ('self', 'other')),
  -- Abweichungen, die bei der Freigabe bekannt waren
  ADD COLUMN deviations jsonb NOT NULL DEFAULT '[]';
ALTER TABLE supplier_invoice_item
  -- goods: Ware mit Wareneingang · service: Leistung · freight: Fracht und Nebenkosten
  ADD COLUMN category text NOT NULL DEFAULT 'service' CHECK (category IN ('goods', 'service', 'freight')),
  ADD COLUMN order_item_id uuid,
  ADD FOREIGN KEY (tenant_id, order_item_id) REFERENCES purchase_order_item (tenant_id, id);
CREATE INDEX supplier_invoice_item_order_idx ON supplier_invoice_item (tenant_id, order_item_id) WHERE order_item_id IS NOT NULL;

CREATE FUNCTION stamp_supply_creator() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  NEW.created_by := (SELECT user_id FROM membership WHERE tenant_id = NEW.tenant_id AND user_id = current_actor());
  NEW.created_by_name := coalesce((SELECT display_name FROM app_user WHERE id = current_actor()), 'System');
  RETURN NEW;
END $$;
CREATE TRIGGER supplier_invoice_stamp BEFORE INSERT ON supplier_invoice FOR EACH ROW EXECUTE FUNCTION stamp_supply_creator();
CREATE TRIGGER purchase_order_stamp BEFORE INSERT ON purchase_order FOR EACH ROW EXECUTE FUNCTION stamp_supply_creator();

-- Nach der Entscheidung stehen Belegdaten fest. Spalten anderer Module (z. B. Zahlung) bleiben änderbar.
CREATE FUNCTION guard_supplier_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('approved', 'rejected', 'cancelled') AND
     (NEW.status, NEW.number, NEW.kind, NEW.supplier_id, NEW.supplier_number, NEW.invoice_date, NEW.currency, NEW.net_total, NEW.tax_total, NEW.gross_total)
     IS DISTINCT FROM (OLD.status, OLD.number, OLD.kind, OLD.supplier_id, OLD.supplier_number, OLD.invoice_date, OLD.currency, OLD.net_total, OLD.tax_total, OLD.gross_total) THEN
    RAISE EXCEPTION 'supplier invoice is final' USING ERRCODE = 'NX114';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER supplier_invoice_guard BEFORE UPDATE ON supplier_invoice FOR EACH ROW EXECUTE FUNCTION guard_supplier_invoice();
CREATE FUNCTION guard_supplier_invoice_item() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE r jsonb := CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
BEGIN
  IF (SELECT status FROM supplier_invoice WHERE id = (r ->> 'invoice_id')::uuid) IN ('approved', 'rejected', 'cancelled') THEN
    RAISE EXCEPTION 'supplier invoice is final' USING ERRCODE = 'NX114';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER supplier_invoice_item_guard BEFORE INSERT OR UPDATE OR DELETE ON supplier_invoice_item FOR EACH ROW EXECUTE FUNCTION guard_supplier_invoice_item();

CREATE TABLE supplier_invoice_file (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant,
  invoice_id uuid NOT NULL,
  file_name text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL,
  sha256 text NOT NULL,
  storage text NOT NULL CHECK (storage IN ('local', 's3')),
  storage_key text NOT NULL,
  scan_status text NOT NULL CHECK (scan_status IN ('unscanned', 'pending', 'clean', 'infected')),
  scan_detail text NOT NULL DEFAULT '',
  created_by_name text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, invoice_id, sha256),
  FOREIGN KEY (tenant_id, invoice_id) REFERENCES supplier_invoice (tenant_id, id)
);
CREATE INDEX supplier_invoice_file_hash_idx ON supplier_invoice_file (tenant_id, sha256);

-- ── Listen für die Oberfläche; die Zeilenrechte der Tabellen gelten ──
CREATE VIEW stock_product_list WITH (security_invoker = true) AS
  SELECT p.id, p.tenant_id, p.number, p.name, p.unit, p.tracking, p.manufacturer, p.manufacturer_number, p.gtin, p.active,
         b.available, b.reserved, b.blocked, b.defective, o.on_order, coalesce(d.minimum_stock, 0) AS minimum_stock, coalesce(d.target_stock, 0) AS target_stock,
         coalesce(d.minimum_stock, 0) > b.available + o.on_order AS shortage
  FROM product p LEFT JOIN product_planning d ON d.tenant_id = p.tenant_id AND d.product_id = p.id
  CROSS JOIN LATERAL (
    SELECT coalesce(sum(quantity) FILTER (WHERE state = 'available'), 0) AS available, coalesce(sum(quantity) FILTER (WHERE state = 'reserved'), 0) AS reserved,
           coalesce(sum(quantity) FILTER (WHERE state = 'blocked'), 0) AS blocked, coalesce(sum(quantity) FILTER (WHERE state = 'defective'), 0) AS defective
    FROM stock_balance s WHERE s.tenant_id = p.tenant_id AND s.product_id = p.id AND s.owner_id IS NULL) b
  -- frei zulaufend: ohne Mengen, die schon einem Kundenauftrag gehören
  CROSS JOIN LATERAL (
    SELECT coalesce(sum(g.open), 0) AS on_order FROM purchase_order_item i JOIN purchase_order h ON h.id = i.order_id JOIN purchase_order_item_progress g ON g.id = i.id
    WHERE i.tenant_id = p.tenant_id AND i.product_id = p.id AND i.sales_item_id IS NULL AND h.ship_partner_id IS NULL AND h.status NOT IN ('completed', 'cancelled')) o
  WHERE p.stocked;

CREATE VIEW stock_movement_list WITH (security_invoker = true) AS
  SELECT m.id, m.seq, m.tenant_id, m.kind, m.product_id, p.number AS product_number, p.name AS product_name, m.quantity, m.unit,
         m.from_location_id, f.code AS from_code, m.from_state, m.to_location_id, t.code AS to_code, m.to_state, m.serial_id, s.number AS serial_number, b.number AS batch_number,
         m.partner_id, k.name AS partner_name, m.unit_cost, m.cost_basis, m.document_type, m.document_id, m.reason, m.reverses_id,
         coalesce(d.number, r.number, l.number, c.number, so.number, sd.number, '') AS document_number,
         EXISTS (SELECT 1 FROM stock_movement x WHERE x.tenant_id = m.tenant_id AND x.reverses_id = m.id) AS reversed, m.created_by_name, m.created_at
  FROM stock_movement m JOIN product p ON p.id = m.product_id LEFT JOIN stock_location f ON f.id = m.from_location_id LEFT JOIN stock_location t ON t.id = m.to_location_id
  LEFT JOIN stock_serial s ON s.id = m.serial_id LEFT JOIN stock_batch b ON b.id = m.batch_id LEFT JOIN business_partner k ON k.id = m.partner_id
  LEFT JOIN stock_document d ON m.document_type = 'stock_document' AND d.id = m.document_id LEFT JOIN goods_receipt r ON m.document_type = 'goods_receipt' AND r.id = m.document_id
  LEFT JOIN delivery l ON m.document_type = 'delivery' AND l.id = m.document_id LEFT JOIN stock_count c ON m.document_type = 'stock_count' AND c.id = m.document_id
  LEFT JOIN service_order so ON m.document_type = 'service_order' AND so.id = m.document_id LEFT JOIN sales_document sd ON m.document_type = 'order' AND sd.id = m.document_id;

CREATE VIEW stock_serial_list WITH (security_invoker = true) AS
  SELECT s.id, s.tenant_id, s.number, s.product_id, p.number AS product_number, p.name AS product_name, p.manufacturer, s.status, s.state, s.location_id, l.code AS location_code, l.name AS location_name,
         s.partner_id, k.name AS partner_name, s.owner_id, o.name AS owner_name, s.unit_cost, s.warranty_until, a.ci_id, i.number AS ci_number, s.created_at, s.updated_at
  FROM stock_serial s JOIN product p ON p.id = s.product_id LEFT JOIN stock_location l ON l.id = s.location_id LEFT JOIN business_partner k ON k.id = s.partner_id
  LEFT JOIN business_partner o ON o.id = s.owner_id LEFT JOIN serial_asset a ON a.tenant_id = s.tenant_id AND a.serial_id = s.id AND a.ended_at IS NULL LEFT JOIN configuration_item i ON i.id = a.ci_id
  WHERE s.status <> 'new';

CREATE VIEW purchase_order_list WITH (security_invoker = true) AS
  SELECT o.id, o.tenant_id, o.number, o.revision, o.supplier_id, b.name AS supplier_name, o.status, o.order_date, o.expected_on, o.confirmed_on, o.announced_on, o.net_total, o.currency,
         o.created_by_name, o.ship_partner_id IS NOT NULL AS direct, o.created_at, o.updated_at,
         x.items, x.open_items, CASE WHEN x.wanted > 0 THEN least(100, floor(100 * x.received / x.wanted))::int ELSE 0 END AS received_percent,
         o.status = 'ordered' AND x.due < (now() AT TIME ZONE 'Europe/Berlin')::date AS overdue
  FROM purchase_order o JOIN business_partner b ON b.id = o.supplier_id CROSS JOIN LATERAL (
    SELECT count(*)::int AS items, count(*) FILTER (WHERE g.open > 0)::int AS open_items, coalesce(sum(greatest(i.quantity - i.closed_quantity, 0)), 0) AS wanted,
           coalesce(sum(least(g.received, i.quantity)), 0) AS received, min(coalesce(i.confirmed_on, i.expected_on, o.expected_on)) FILTER (WHERE g.open > 0) AS due
    FROM purchase_order_item i JOIN purchase_order_item_progress g ON g.id = i.id WHERE i.tenant_id = o.tenant_id AND i.order_id = o.id) x;

CREATE VIEW purchase_request_list WITH (security_invoker = true) AS
  SELECT r.id, r.tenant_id, r.version, r.product_id, p.number AS product_number, r.name, r.quantity, r.unit, r.needed_on, r.supplier_id, b.name AS supplier_name, r.source, r.sales_item_id, r.service_order_id,
         coalesce(d.number, s.number, '') AS reference, d.id AS sales_document_id, r.note, r.status, i.order_id, h.number AS order_number, r.created_by_name, r.created_at
  FROM purchase_request r LEFT JOIN product p ON p.id = r.product_id LEFT JOIN business_partner b ON b.id = r.supplier_id
  LEFT JOIN sales_item k ON k.id = r.sales_item_id LEFT JOIN sales_document d ON d.id = k.document_id LEFT JOIN service_order s ON s.id = r.service_order_id
  LEFT JOIN purchase_order_item i ON i.id = r.order_item_id LEFT JOIN purchase_order h ON h.id = i.order_id;

CREATE VIEW goods_receipt_list WITH (security_invoker = true) AS
  SELECT r.id, r.tenant_id, r.number, r.kind, r.order_id, o.number AS order_number, o.supplier_id, b.name AS supplier_name, r.supplier_note, r.delivered_on, r.created_by_name, r.created_at,
         EXISTS (SELECT 1 FROM goods_receipt x WHERE x.tenant_id = r.tenant_id AND x.reverses_id = r.id) AS reversed,
         (SELECT count(*)::int FROM goods_receipt_item i WHERE i.tenant_id = r.tenant_id AND i.order_id = r.order_id AND i.receipt_id = r.id) AS items,
         (SELECT count(*)::int FROM goods_receipt_item i WHERE i.tenant_id = r.tenant_id AND i.order_id = r.order_id AND i.receipt_id = r.id AND i.inspection = 'pending') AS pending
  FROM goods_receipt r JOIN purchase_order o ON o.id = r.order_id JOIN business_partner b ON b.id = o.supplier_id;

CREATE VIEW delivery_list WITH (security_invoker = true) AS
  SELECT d.id, d.tenant_id, d.number, d.kind, d.status, d.partner_id, b.name AS partner_name, d.sales_document_id, s.number AS order_number, d.shipping, d.carrier, d.tracking_number, d.delivered_on, d.created_at,
         d.created_by_name, h.id IS NOT NULL AS handed_over, (SELECT count(*)::int FROM delivery_item i WHERE i.tenant_id = d.tenant_id AND i.partner_id = d.partner_id AND i.delivery_id = d.id) AS items
  FROM delivery d JOIN business_partner b ON b.id = d.partner_id LEFT JOIN sales_document s ON s.id = d.sales_document_id LEFT JOIN delivery_handover h ON h.tenant_id = d.tenant_id AND h.delivery_id = d.id;

-- Fortschritt je Kundenauftragsposition mit Lagerware
CREATE VIEW sales_item_supply WITH (security_invoker = true) AS
  SELECT i.id, i.tenant_id, i.partner_id, i.document_id, i.product_id, i.quantity AS ordered, x.delivered, x.returned, greatest(i.quantity - x.delivered + x.replaced, 0) AS open,
         (SELECT coalesce(sum(r.open_quantity), 0) FROM stock_reservation r WHERE r.tenant_id = i.tenant_id AND r.partner_id = i.partner_id AND r.sales_item_id = i.id) AS reserved,
         (SELECT coalesce(sum(g.open), 0) FROM purchase_order_item o JOIN purchase_order h ON h.id = o.order_id JOIN purchase_order_item_progress g ON g.id = o.id
          WHERE o.tenant_id = i.tenant_id AND o.sales_item_id = i.id AND h.status NOT IN ('completed', 'cancelled')) AS on_order,
         (SELECT coalesce(sum(q.quantity), 0) FROM purchase_request q WHERE q.tenant_id = i.tenant_id AND q.sales_item_id = i.id AND q.status = 'open') AS requested
  FROM sales_item i JOIN sales_document d ON d.id = i.document_id AND d.kind = 'order' JOIN product p ON p.id = i.product_id AND p.stocked CROSS JOIN LATERAL (
    SELECT coalesce(sum(t.quantity) FILTER (WHERE l.kind = 'delivery'), 0) AS delivered, coalesce(sum(t.quantity) FILTER (WHERE l.kind = 'return'), 0) AS returned,
           coalesce(sum(t.quantity) FILTER (WHERE l.kind = 'return' AND l.replacement), 0) AS replaced
    FROM delivery_item t JOIN delivery l ON l.id = t.delivery_id WHERE t.tenant_id = i.tenant_id AND t.partner_id = i.partner_id AND t.sales_item_id = i.id AND l.status = 'posted') x
  WHERE i.kind = 'item' AND (NOT i.optional OR i.selected);

CREATE VIEW fulfilment_list WITH (security_invoker = true) AS
  SELECT d.id, d.tenant_id, d.number, d.title, d.partner_id, b.name AS partner_name, d.status, d.document_date, d.delivery_date,
         count(*)::int AS items, count(*) FILTER (WHERE s.open > 0)::int AS open_items, bool_and(s.open <= s.reserved) AND bool_or(s.open > 0) AS ready,
         bool_or(s.open > s.reserved + s.on_order + s.requested) AS uncovered, floor(100 * sum(s.ordered - s.open) / sum(s.ordered))::int AS delivered_percent
  FROM sales_document d JOIN business_partner b ON b.id = d.partner_id JOIN sales_item_supply s ON s.tenant_id = d.tenant_id AND s.partner_id = d.partner_id AND s.document_id = d.id
  WHERE d.kind = 'order' GROUP BY d.id, b.name;

CREATE VIEW stock_count_list WITH (security_invoker = true) AS
  SELECT c.id, c.tenant_id, c.number, c.location_id, l.code AS location_code, l.name AS location_name, c.count_day, c.status, c.created_by_name, c.created_at, x.items, x.counted, x.differences
  FROM stock_count c JOIN stock_location l ON l.id = c.location_id CROSS JOIN LATERAL (
    SELECT count(*)::int AS items, count(counted_quantity)::int AS counted, count(*) FILTER (WHERE counted_quantity <> expected_quantity)::int AS differences
    FROM stock_count_item i WHERE i.tenant_id = c.tenant_id AND i.count_id = c.id) x;

CREATE VIEW supplier_invoice_list WITH (security_invoker = true) AS
  SELECT i.id, i.tenant_id, i.number, i.kind, i.supplier_id, b.name AS supplier_name, i.supplier_number, i.invoice_date, i.received_on, i.due_on, i.net_total, i.gross_total, i.currency, i.status, i.channel, i.created_at,
         EXISTS (SELECT 1 FROM supplier_invoice_file f WHERE f.tenant_id = i.tenant_id AND f.invoice_id = i.id) AS has_file,
         i.status IN ('received', 'review') AND i.due_on < (now() AT TIME ZONE 'Europe/Berlin')::date AS overdue
  FROM supplier_invoice i JOIN business_partner b ON b.id = i.supplier_id;

-- ── Audit, Versionen, Zeilenrechte; alles intern. Kunden lesen Lieferungen nur über die Portal-Endpunkte. ──
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_location','supply_settings','product_supplier','product_planning','stock_batch','stock_serial','purchase_order','purchase_order_item','purchase_request',
    'goods_receipt_item','stock_reservation','delivery','delivery_item','serial_asset','stock_count','stock_count_item'] LOOP
    EXECUTE format('CREATE TRIGGER %I_touch BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION touch_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['stock_location','supply_settings','product_supplier','product_planning','stock_batch','stock_serial','stock_balance','stock_document','purchase_order','purchase_order_item',
    'purchase_request','goods_receipt','goods_receipt_item','stock_reservation','delivery','delivery_item','delivery_item_serial','serial_asset','stock_count','stock_count_item'] LOOP
    EXECUTE format('CREATE TRIGGER %I_audit AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_row()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['stock_location','supply_settings','product_supplier','product_planning','stock_batch','stock_serial','stock_movement','stock_balance','stock_document','supply_operation',
    'purchase_order','purchase_order_item','purchase_request','goods_receipt','goods_receipt_item','stock_reservation','delivery','delivery_item','delivery_item_serial','delivery_handover',
    'serial_asset','stock_count','stock_count_item','supply_pdf','supplier_invoice_file'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY internal_all ON %I USING (tenant_id = current_tenant() AND current_partner() IS NULL)', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['stock_movement','stock_document','goods_receipt','delivery_handover','supply_pdf'] LOOP
    EXECUTE format('CREATE TRIGGER %I_immutable BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION forbid_change()', t, t);
    EXECUTE format('CREATE TRIGGER %I_no_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION forbid_change()', t, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['stock_document','purchase_request','goods_receipt','stock_reservation','delivery','delivery_handover','serial_asset','stock_count','supply_pdf','supplier_invoice_file'] LOOP
    EXECUTE format('CREATE TRIGGER %I_stamp BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION stamp_creator()', t, t);
  END LOOP;
END $$;
CREATE TRIGGER stock_movement_audit AFTER INSERT ON stock_movement FOR EACH ROW EXECUTE FUNCTION audit_row();
CREATE TRIGGER supply_operation_audit AFTER INSERT ON supply_operation FOR EACH ROW EXECUTE FUNCTION audit_row('payload', 'result');
CREATE TRIGGER delivery_handover_audit AFTER INSERT ON delivery_handover FOR EACH ROW EXECUTE FUNCTION audit_row('signature');
CREATE TRIGGER supply_pdf_audit AFTER INSERT ON supply_pdf FOR EACH ROW EXECUTE FUNCTION audit_row('file');
CREATE TRIGGER supplier_invoice_file_audit AFTER INSERT OR UPDATE OR DELETE ON supplier_invoice_file FOR EACH ROW EXECUTE FUNCTION audit_row('storage_key');

GRANT SELECT, INSERT, UPDATE ON stock_location, supply_settings, product_planning, stock_reservation, purchase_order, purchase_request, delivery, serial_asset, stock_count TO nexora_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON product_supplier, purchase_order_item, delivery_item, delivery_item_serial, stock_count_item TO nexora_app;
GRANT SELECT, INSERT ON stock_movement, stock_document, goods_receipt, goods_receipt_item, delivery_handover, supply_pdf, supplier_invoice_file, supply_operation, stock_batch, stock_serial TO nexora_app;
GRANT SELECT ON stock_balance TO nexora_app;
-- nur damit die Inventur Salden sperren kann; Mengen schreibt allein der Trigger
GRANT UPDATE (updated_at) ON stock_balance TO nexora_app;
-- Ort, Zustand und Status eines Exemplars ändert nur das Journal
GRANT UPDATE (warranty_until) ON stock_serial TO nexora_app;
GRANT UPDATE (inspection, inspection_note, inspected_by_name, inspected_at) ON goods_receipt_item TO nexora_app;
GRANT UPDATE (result) ON supply_operation TO nexora_app;
GRANT UPDATE (scan_status, scan_detail) ON supplier_invoice_file TO nexora_app;
GRANT SELECT ON stock_reconciliation, purchase_order_item_progress, sales_item_supply, stock_product_list, stock_movement_list, stock_serial_list, purchase_order_list, purchase_request_list,
  goods_receipt_list, delivery_list, fulfilment_list, stock_count_list, supplier_invoice_list TO nexora_app;

-- ── Grundeinstellungen je Mandant; auch beim Anlegen neuer Mandanten aufgerufen ──
CREATE FUNCTION provision_supply(p_tenant uuid) RETURNS void LANGUAGE sql AS $$
  INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) VALUES
    (p_tenant, 'purchase_order', 'BE-', 100001, 999999), (p_tenant, 'goods_receipt', 'WE-', 100001, 999999), (p_tenant, 'delivery', 'LS-', 100001, 999999),
    (p_tenant, 'stock_document', 'LB-', 100001, 999999), (p_tenant, 'stock_count', 'IN-', 100001, 999999);
  INSERT INTO stock_location (tenant_id, code, name, kind) VALUES
    (p_tenant, 'HL', 'Hauptlager', 'warehouse'), (p_tenant, 'QS', 'Quarantäne', 'quarantine'), (p_tenant, 'TR', 'Transit', 'transit'), (p_tenant, 'WS', 'Werkstatt', 'workshop');
  INSERT INTO supply_settings (tenant_id, approval_limit, default_location_id) SELECT p_tenant, 1000, id FROM stock_location WHERE tenant_id = p_tenant AND code = 'HL';
$$;
REVOKE EXECUTE ON FUNCTION provision_supply(uuid) FROM PUBLIC;
SELECT provision_supply(id) FROM tenant;
