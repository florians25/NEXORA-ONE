-- Nummern ohne Kürzel: Jede Belegart hat ihren eigenen Bereich, sodass eine Nummer auch ohne Buchstaben eindeutig ist.
-- Belege tragen sieben Stellen, die ersten beiden nennen die Art; Artikel sechs Stellen ab 412001.
-- Vergebene Nummern bleiben, wie sie sind. Debitoren, Kreditoren und Buchungsjournal waren schon ohne Kürzel.
-- Testrechnungen behalten TEST-, damit niemand sie mit einer echten Rechnung verwechselt.
CREATE FUNCTION number_range_plan() RETURNS TABLE (object text, old_prefix text, first_value bigint, last_value bigint) LANGUAGE sql IMMUTABLE AS $$
  VALUES
    ('product', 'ART-', 412001, 499999), ('partner', 'GP-', 200001, 299999),
    -- Service
    ('incident', 'INC-', 1000001, 1099999), ('request', 'REQ-', 1100001, 1199999), ('problem', 'PRB-', 1200001, 1299999), ('change', 'CHG-', 1300001, 1399999), ('major', 'MI-', 1400001, 1499999),
    ('service_order', 'SA-', 1500001, 1599999), ('repair', 'RA-', 1600001, 1699999), ('kb', 'KB-', 1700001, 1799999), ('claim', 'REK-', 1800001, 1899999),
    -- Vertrieb
    ('lead', 'LE-', 2000001, 2099999), ('opportunity', 'CH-', 2100001, 2199999), ('quote', 'AN-', 2200001, 2299999), ('estimate', 'KV-', 2300001, 2399999), ('sales_order', 'KA-', 2400001, 2499999),
    ('delivery', 'LS-', 2500001, 2599999), ('contract', 'VT-', 2600001, 2699999), ('billing_run', 'AL-', 2700001, 2799999), ('project', 'PR-', 2800001, 2899999),
    -- Finanzen
    ('invoice', 'RE-', 3000001, 3099999), ('dunning', 'MA-', 3200001, 3299999), ('receipt', 'BL-', 3300001, 3399999), ('supplier_invoice', 'ER-', 3400001, 3499999), ('payment_run', 'ZL-', 3500001, 3599999), ('fixed_asset', 'ANL-', 3600001, 3699999),
    -- Einkauf und Lager
    ('purchase_order', 'BE-', 4000001, 4099999), ('supplier_inquiry', 'AF-', 4100001, 4199999), ('purchase_agreement', 'RV-', 4200001, 4299999), ('inbound_delivery', 'AL-', 4300001, 4399999), ('goods_receipt', 'WE-', 4400001, 4499999),
    ('stock_document', 'LB-', 4500001, 4599999), ('stock_count', 'IN-', 4600001, 4699999),
    -- Geräte
    ('ci', 'CI-', 5000001, 5099999), ('ci_count', 'IV-', 5100001, 5199999), ('ci_protocol', 'UP-', 5200001, 5299999), ('license', 'LIZ-', 5300001, 5399999),
    -- Dokumente und Datenschutz
    ('document', 'DOK-', 6000001, 6099999), ('doc_deletion', 'LL-', 6100001, 6199999), ('doc_request', 'DSA-', 6200001, 6299999), ('doc_incident', 'DSV-', 6300001, 6399999)
$$;

-- Neue Mandanten erhalten ihre Bereiche aus den Anlagefunktionen der Module; hier greift für alle derselbe Plan.
CREATE FUNCTION plan_number_range() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  x record;
BEGIN
  SELECT * INTO x FROM number_range_plan() n WHERE n.object = NEW.object AND n.old_prefix = NEW.prefix;
  IF FOUND THEN
    NEW.prefix := ''; NEW.next_value := x.first_value; NEW.max_value := x.last_value;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER number_range_plan BEFORE INSERT ON number_range FOR EACH ROW EXECUTE FUNCTION plan_number_range();

-- Selbst gewählte Kürzel bleiben unberührt.
UPDATE number_range r SET prefix = '', next_value = n.first_value, max_value = n.last_value FROM number_range_plan() n WHERE n.object = r.object AND n.old_prefix = r.prefix;

-- Artikel sind Stammdaten: Auch vorhandene erhalten eine sechsstellige Nummer. Die alte bleibt auffindbar, damit gedruckte Etiketten weiter gelten.
-- Festgeschriebene Belege nennen weiterhin die Nummer, mit der sie gedruckt wurden.
ALTER TABLE product ADD COLUMN previous_number text NOT NULL DEFAULT '' CHECK (length(previous_number) <= 50);
CREATE INDEX product_previous_number_idx ON product (tenant_id, lower(previous_number)) WHERE previous_number <> '';
UPDATE product p SET previous_number = p.number, number = x.fresh
FROM (SELECT o.id, (n.first_value - 1 + row_number() OVER (PARTITION BY o.tenant_id ORDER BY o.number))::text AS fresh FROM product o CROSS JOIN number_range_plan() n
      WHERE n.object = 'product' AND o.number ~ '^ART-[0-9]{6}$'
        AND EXISTS (SELECT 1 FROM number_range r WHERE r.tenant_id = o.tenant_id AND r.object = 'product' AND r.prefix = '')
        AND NOT EXISTS (SELECT 1 FROM product q WHERE q.tenant_id = o.tenant_id AND q.number ~ '^4[0-9]{5}$')) x
WHERE x.id = p.id;
UPDATE number_range r SET next_value = greatest(r.next_value, x.highest + 1)
FROM (SELECT tenant_id, max(number::bigint) AS highest FROM product WHERE number ~ '^4[0-9]{5}$' AND number::int BETWEEN 412001 AND 499998 GROUP BY tenant_id) x
WHERE r.tenant_id = x.tenant_id AND r.object = 'product' AND r.prefix = '';
