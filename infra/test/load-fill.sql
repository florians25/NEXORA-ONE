-- Füllt eine WEGWERF-Datenbank mit Demodaten für den Lasttest auf (infra/test/load.mjs): vervielfältigt vorhandene Demosätze.
-- Als Superuser ausführen: psql … -v ON_ERROR_STOP=1 -v factor=1 -f infra/test/load-fill.sql
-- factor=1 ergibt 500 Partner, 20 000 Tickets mit 40 000 Nachrichten, 5 000 Aufträge mit Terminen und 10 000 Rechnungen.
-- Trigger ruhen dabei: Protokoll und Siegelkette passen danach nicht mehr zu den Belegen. Nie in einer echten Installation verwenden.
\set ON_ERROR_STOP on
BEGIN;
SELECT 1 / (CASE WHEN EXISTS (SELECT 1 FROM app_user WHERE email = 'inhaber@nordlicht.example') AND (SELECT count(*) FROM task) < 5000 THEN 1 ELSE 0 END) AS nur_mit_demodaten;
SET LOCAL session_replication_role = replica;
CREATE TEMP TABLE demo ON COMMIT DROP AS SELECT m.tenant_id AS tenant, m.user_id AS person FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@nordlicht.example';
CREATE TEMP TABLE staff ON COMMIT DROP AS SELECT row_number() OVER (ORDER BY m.user_id) - 1 AS n, m.user_id AS id, u.display_name AS name FROM membership m JOIN app_user u ON u.id = m.user_id, demo WHERE m.tenant_id = demo.tenant AND m.partner_id IS NULL;

INSERT INTO business_partner SELECT r.* FROM demo, (SELECT p.* FROM business_partner p, demo WHERE p.tenant_id = demo.tenant AND p.is_customer ORDER BY p.number LIMIT 1) p, generate_series(1, 500 * :factor) i,
  jsonb_populate_record(NULL::business_partner, to_jsonb(p) || jsonb_build_object('id', gen_random_uuid(), 'number', 'L-' || i, 'customer_number', 'LK-' || i, 'name', 'Lastkunde ' || i || ' ' || (ARRAY['Bau','Handel','Praxis','Kanzlei','Technik'])[1 + i % 5] || ' GmbH', 'email', 'last' || i || '@example.org')) r;
-- Jeder zehnte Satz bleibt beim Kunden mit Portalzugang, der Rest verteilt sich
CREATE TEMP TABLE customer ON COMMIT DROP AS SELECT row_number() OVER (ORDER BY number) - 1 AS n, id FROM business_partner, demo WHERE tenant_id = demo.tenant AND number LIKE 'L-%';
CREATE TEMP TABLE portal ON COMMIT DROP AS SELECT m.partner_id AS id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'jonas@lindental.example';
CREATE FUNCTION pg_temp.partner(i bigint) RETURNS uuid LANGUAGE sql AS $$ SELECT CASE WHEN i % 10 = 0 THEN (SELECT id FROM portal) ELSE (SELECT id FROM customer WHERE n = i % (SELECT count(*) FROM customer)) END $$;

CREATE TEMP TABLE t ON COMMIT DROP AS SELECT i, gen_random_uuid() AS id, pg_temp.partner(i) AS partner, now() - i * interval '30 minutes' AS at, CASE WHEN i % 12 = 0 THEN (ARRAY['new','in_progress'])[1 + i % 2] ELSE 'closed' END AS status FROM generate_series(1, 20000 * :factor) i;
INSERT INTO task SELECT r.* FROM (SELECT x.* FROM task x, demo WHERE x.tenant_id = demo.tenant AND x.type = 'incident' ORDER BY number LIMIT 1) x, t LEFT JOIN staff s ON s.n = t.i % (SELECT count(*) FROM staff),
  jsonb_populate_record(NULL::task, to_jsonb(x) || jsonb_build_object('id', t.id, 'number', 'LT-' || t.i, 'partner_id', t.partner, 'site_id', NULL, 'contact_id', NULL, 'assignee_id', CASE WHEN t.i % 3 > 0 THEN s.id END, 'status', t.status,
    'title', (ARRAY['Drucker druckt nicht','VPN bricht ab','Rechner startet nicht','Postfach voll','Neuer Arbeitsplatz'])[1 + t.i % 5] || ' ' || t.i, 'created_at', t.at, 'updated_at', t.at, 'closed_at', CASE WHEN t.status = 'closed' THEN t.at + interval '1 day' END, 'resolved_at', CASE WHEN t.status = 'closed' THEN t.at + interval '5 hours' END)) r;
INSERT INTO incident (id, tenant_id, partner_id) SELECT t.id, demo.tenant, t.partner FROM t, demo;
INSERT INTO task_message (tenant_id, partner_id, task_id, visibility, body, from_customer, author_id, author_name, created_at)
  SELECT demo.tenant, t.partner, t.id, CASE WHEN k = 1 THEN 'public' ELSE 'internal' END, 'Rückmeldung ' || k || ' zu Vorgang ' || t.i, false, demo.person, 'Lasttest', t.at + k * interval '1 hour' FROM t, demo, generate_series(1, 2) k;
INSERT INTO sla_clock (tenant_id, partner_id, task_id, policy_id, target, target_minutes, started_at, due_at, stopped_at)
  SELECT demo.tenant, t.partner, t.id, p.id, k.target, 480, t.at, t.at + interval '8 hours', CASE WHEN t.status = 'closed' THEN t.at + interval '5 hours' ELSE t.at + interval '6 hours' END
    FROM t, demo, (SELECT p.id FROM sla_policy p, demo WHERE p.tenant_id = demo.tenant LIMIT 1) p, (VALUES ('response'), ('resolution')) k(target);

CREATE TEMP TABLE o ON COMMIT DROP AS SELECT i, gen_random_uuid() AS id, gen_random_uuid() AS visit, pg_temp.partner(i) AS partner, date_trunc('day', now()) + (i % 365 - 330) * interval '1 day' + (7 + i % 8) * interval '1 hour' AS at FROM generate_series(1, 5000 * :factor) i;
INSERT INTO service_order SELECT r.* FROM (SELECT x.* FROM service_order x, demo WHERE x.tenant_id = demo.tenant ORDER BY number LIMIT 1) x, o,
  jsonb_populate_record(NULL::service_order, to_jsonb(x) || jsonb_build_object('id', o.id, 'number', 'LA-' || o.i, 'partner_id', o.partner, 'site_id', NULL, 'contact_id', NULL, 'task_id', NULL, 'plan_id', NULL, 'plan_day', NULL, 'title', 'Einsatz ' || o.i, 'status', CASE WHEN o.at < now() THEN 'closed' WHEN o.i % 40 = 0 THEN 'new' ELSE 'scheduled' END, 'created_at', o.at - interval '5 days')) r;
INSERT INTO appointment (id, tenant_id, partner_id, order_id, starts_at, ends_at) SELECT o.visit, demo.tenant, o.partner, o.id, o.at, o.at + interval '1 hour' FROM o, demo WHERE o.at < now() OR o.i % 40 > 0;
INSERT INTO appointment_technician (tenant_id, partner_id, appointment_id, user_id, user_name) SELECT demo.tenant, o.partner, o.visit, s.id, s.name FROM demo, o JOIN staff s ON s.n = o.i % (SELECT count(*) FROM staff) WHERE o.at < now() OR o.i % 40 > 0;

CREATE TEMP TABLE v ON COMMIT DROP AS SELECT i, gen_random_uuid() AS id, pg_temp.partner(i) AS partner, current_date - (i / 14)::int AS day FROM generate_series(1, 10000 * :factor) i;
CREATE TEMP TABLE sample ON COMMIT DROP AS SELECT x.* FROM invoice x JOIN open_item n ON n.invoice_id = x.id, demo WHERE x.tenant_id = demo.tenant AND x.status = 'issued' ORDER BY x.number LIMIT 1;
INSERT INTO invoice SELECT r.* FROM (SELECT x.* FROM invoice x WHERE x.id = (SELECT id FROM sample)) x, v,
  jsonb_populate_record(NULL::invoice, to_jsonb(x) || jsonb_build_object('id', v.id, 'number', 'LR-' || v.i, 'partner_id', v.partner, 'title', 'Leistung ' || v.i, 'invoice_date', v.day, 'due_on', v.day + 14, 'reference_id', NULL, 'created_at', v.day)) r;
INSERT INTO invoice_item SELECT r.* FROM invoice_item x, v, jsonb_populate_record(NULL::invoice_item, to_jsonb(x) || jsonb_build_object('id', gen_random_uuid(), 'invoice_id', v.id, 'partner_id', v.partner, 'billable_item_id', NULL)) r WHERE x.invoice_id = (SELECT id FROM sample);
INSERT INTO open_item SELECT r.* FROM (SELECT x.* FROM open_item x WHERE x.invoice_id = (SELECT id FROM sample)) x, v,
  jsonb_populate_record(NULL::open_item, to_jsonb(x) || jsonb_build_object('id', gen_random_uuid(), 'invoice_id', v.id, 'partner_id', v.partner, 'number', 'LR-' || v.i, 'document_date', v.day, 'due_on', v.day + 14, 'open_amount', CASE WHEN v.i <= 300 THEN x.amount ELSE 0 END, 'settled_at', CASE WHEN v.i > 300 THEN v.day + 10 END)) r;
COMMIT;
ANALYZE;
SELECT (SELECT count(*) FROM business_partner) AS partner, (SELECT count(*) FROM task) AS tickets, (SELECT count(*) FROM task_message) AS nachrichten, (SELECT count(*) FROM service_order) AS auftraege, (SELECT count(*) FROM invoice) AS rechnungen;
