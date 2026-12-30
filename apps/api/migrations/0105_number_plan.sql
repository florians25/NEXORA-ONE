-- Nummernkreise nach Vorgabe des Betriebs: Störung 80, Reparatur 70, Angebot 30, Auftrag 20, Lieferung 35, Rechnung 41, Bestellung 45,
-- Rechnungskorrektur und Storno 51 (eigener Kreis), Vertrag 90. Wer bisher auf einer dieser Ziffern lag, weicht auf einen nie benutzten Bereich aus:
-- Interessent 29, Zahllauf 38, Lagerbeleg 47, Lieferantenanfrage 48, Kundeninventur 54.
-- Vergebene Nummern bleiben. Hat ein Bereich schon Nummern einer anderen Art ausgegeben, beginnt die neue Art dahinter: Keine Nummer steht für zwei Belege.
CREATE TEMP TABLE range_before ON COMMIT DROP AS
  SELECT r.tenant_id, r.object, r.next_value, n.first_value FROM number_range r JOIN number_range_plan() n ON n.object = r.object
  WHERE r.prefix = '' AND r.next_value BETWEEN n.first_value AND n.last_value + 1;

CREATE OR REPLACE FUNCTION number_range_plan() RETURNS TABLE (object text, old_prefix text, first_value bigint, last_value bigint) LANGUAGE sql IMMUTABLE AS $$
  VALUES
    ('product', 'ART-', 412001, 499999), ('partner', 'GP-', 200001, 299999),
    -- Service
    ('incident', 'INC-', 8000001, 8099999), ('request', 'REQ-', 1100001, 1199999), ('problem', 'PRB-', 1200001, 1299999), ('change', 'CHG-', 1300001, 1399999), ('major', 'MI-', 1400001, 1499999),
    ('service_order', 'SA-', 1500001, 1599999), ('repair', 'RA-', 7000001, 7099999), ('kb', 'KB-', 1700001, 1799999), ('claim', 'REK-', 1800001, 1899999),
    -- Vertrieb
    ('sales_order', 'KA-', 2000001, 2099999), ('opportunity', 'CH-', 2100001, 2199999), ('estimate', 'KV-', 2300001, 2399999), ('billing_run', 'AL-', 2700001, 2799999), ('project', 'PR-', 2800001, 2899999),
    ('lead', 'LE-', 2900001, 2999999), ('quote', 'AN-', 3000001, 3099999), ('delivery', 'LS-', 3500001, 3599999), ('contract', 'VT-', 9000001, 9099999),
    -- Finanzen
    ('invoice', 'RE-', 4100001, 4199999), ('invoice_credit', 'KO-', 5100001, 5199999), ('dunning', 'MA-', 3200001, 3299999), ('receipt', 'BL-', 3300001, 3399999), ('supplier_invoice', 'ER-', 3400001, 3499999),
    ('fixed_asset', 'ANL-', 3600001, 3699999), ('payment_run', 'ZL-', 3800001, 3899999),
    -- Einkauf und Lager
    ('purchase_agreement', 'RV-', 4200001, 4299999), ('inbound_delivery', 'AL-', 4300001, 4399999), ('goods_receipt', 'WE-', 4400001, 4499999), ('purchase_order', 'BE-', 4500001, 4599999),
    ('stock_count', 'IN-', 4600001, 4699999), ('stock_document', 'LB-', 4700001, 4799999), ('supplier_inquiry', 'AF-', 4800001, 4899999),
    -- Geräte
    ('ci', 'CI-', 5000001, 5099999), ('ci_protocol', 'UP-', 5200001, 5299999), ('license', 'LIZ-', 5300001, 5399999), ('ci_count', 'IV-', 5400001, 5499999),
    -- Dokumente und Datenschutz
    ('document', 'DOK-', 6000001, 6099999), ('doc_deletion', 'LL-', 6100001, 6199999), ('doc_request', 'DSA-', 6200001, 6299999), ('doc_incident', 'DSV-', 6300001, 6399999)
$$;

-- Selbst gewählte Kürzel und Bereiche bleiben unberührt.
UPDATE number_range r SET max_value = n.last_value,
  next_value = coalesce((SELECT o.next_value FROM range_before o WHERE o.tenant_id = r.tenant_id AND o.first_value = n.first_value), n.first_value)
FROM range_before b JOIN number_range_plan() n ON n.object = b.object
WHERE r.tenant_id = b.tenant_id AND r.object = b.object AND n.first_value <> b.first_value;

INSERT INTO number_range (tenant_id, object, prefix, next_value, max_value) SELECT tenant_id, 'invoice_credit', 'KO-', 100001, 999999 FROM number_range WHERE object = 'invoice';
UPDATE number_range r SET next_value = o.next_value FROM range_before o WHERE o.tenant_id = r.tenant_id AND r.object = 'invoice_credit' AND o.first_value = r.next_value;
