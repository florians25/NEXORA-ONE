import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addMonths, localDay, monthEnd, monthsOf } from "@nexora/domain";
import { buildApp } from "../app.ts";
import { hashPassword } from "../crypto.ts";
import { Database, type Client, type Principal } from "../db.ts";
import { postRun } from "../modules/controlling/allocations.ts";
import { addMembership, createTenant } from "../modules/provisioning.ts";
import { migrate } from "./migrate.ts";
import { asOwner } from "./owner.ts";

// Nur für die Entwicklung: füllt eine leere Datenbank mit fünf erfundenen Jahren eines Betriebs mit 15 Personen und misst die Controllingseiten über die API.
// Aufruf: node --env-file=.env apps/api/src/cli/controlling-load.ts <datenbank> [Durchläufe]
// Der Name muss ausdrücklich genannt werden und auf „_last“ enden; Zugang und Server kommen aus DATABASE_URL und MIGRATION_DATABASE_URL.

const NAME = "Lasttest Controlling", EMAIL = "last@nexora.example", target = process.argv[2] ?? "", rounds = Number(process.argv[3] ?? 3);
if (process.env.NODE_ENV === "production") throw new Error("Nur für die Entwicklung");
if (!/^[a-z0-9_]+_last$/.test(target) || !(rounds >= 1 && rounds <= 20)) throw new Error("Aufruf: controlling-load.ts <datenbank mit Endung _last> [Durchläufe 1–20]");
const urlOf = (key: string) => { const value = process.env[key]; if (!value) throw new Error(`${key} fehlt`); const url = new URL(value); url.pathname = `/${target}`; return url.href; };
const ownerUrl = urlOf("MIGRATION_DATABASE_URL"), appUrl = urlOf("DATABASE_URL"), today = localDay(Date.now(), "Europe/Berlin"), first = addMonths(`${today.slice(0, 7)}-01`, -59);

/** Tabellen in Einfügereihenfolge. $1 Mandant, $2 erster Tag, $3 heute; Zufall mit festem Startwert, damit Messungen vergleichbar bleiben. */
const FILL: [table: string, sql: string][] = [
  ["cost_center", `INSERT INTO cost_center (tenant_id, code, name, kind, valid_from) SELECT $1, code, name, kind, $2::date FROM (VALUES ('100','Verwaltung','auxiliary'),('200','Serviceleitung','auxiliary'),('210','Vor-Ort-Service','main'),('220','Betreuung','main'),('230','Projekte','main')) v(code, name, kind)`],
  ["product_group", `INSERT INTO product_group (tenant_id, name) SELECT $1, 'Gruppe ' || g FROM generate_series(1, 6) g`],
  ["product", `INSERT INTO product (tenant_id, number, kind, name, group_id, sales_price, purchase_price, stocked)
    SELECT $1, 'L-' || g, CASE WHEN g <= 10 THEN 'service' WHEN g <= 90 THEN 'goods' ELSE 'license' END, 'Artikel ' || g, (SELECT id FROM product_group WHERE tenant_id = $1 AND name = 'Gruppe ' || (1 + g % 6)), 40 + g, 20 + g / 2, g > 10 AND g <= 90 FROM generate_series(1, 120) g`],
  ["business_partner", `INSERT INTO business_partner (tenant_id, number, kind, is_customer, is_supplier, name) SELECT $1, 'L-' || g, 'company', g <= 200, g > 200, CASE WHEN g <= 200 THEN 'Kunde ' ELSE 'Lieferant ' END || g FROM generate_series(1, 230) g`],
  ["internal_rate", `INSERT INTO internal_rate (tenant_id, user_id, rate, valid_from) SELECT $1, m.user_id, 45 + y * 2, ($2::date + (y || ' years')::interval)::date FROM membership m, generate_series(0, 4) y WHERE m.tenant_id = $1`],
  ["activity_type", `UPDATE activity_type SET product_id = (SELECT id FROM l_product WHERE n = 1) WHERE tenant_id = $1 AND billable`],
  ["contract", `INSERT INTO contract (tenant_id, partner_id, number, kind, title, status, start_date, billing_from) SELECT $1, p.id, 'L-' || g, 'managed_services', 'Betreuung ' || g, 'active', s.day, s.day
    FROM generate_series(1, 250) g JOIN l_partner p ON p.n = 1 + g % 160 CROSS JOIN LATERAL (SELECT ($2::date + ((g % 48) || ' months')::interval)::date AS day) s`],
  ["contract_item", `INSERT INTO contract_item (tenant_id, partner_id, contract_id, position, product_id, name, valid_from, interval_months, timing, alignment, proration, planned_cost, supplier_id)
    SELECT $1, k.partner_id, k.id, i, a.id, a.name, k.start_date, 1, 'advance', 'calendar', 'daily', CASE WHEN i = 2 THEN 25 END, CASE WHEN i = 2 THEN s.id END
    FROM contract k CROSS JOIN generate_series(1, 2) i JOIN l_product a ON a.n = 90 + 1 + (hashtext(k.number || i) & 1023) % 30 JOIN l_partner s ON s.n = 201 + (hashtext(k.number) & 1023) % 30 WHERE k.tenant_id = $1`],
  ["contract_item_version", `INSERT INTO contract_item_version (tenant_id, partner_id, contract_id, item_id, valid_from, quantity, unit_price) SELECT $1, partner_id, contract_id, id, valid_from, 1 + position, 90 FROM contract_item WHERE tenant_id = $1`],
  ["project", `INSERT INTO project (tenant_id, number, title, partner_id, status, billing_type, start_date, due_date, planned_end)
    SELECT $1, 'L-' || g, 'Projekt ' || g, p.id, CASE WHEN g > 85 THEN 'active' ELSE 'completed' END, 'fixed', s.day, s.day + 120, s.day + 110 FROM generate_series(1, 100) g JOIN l_partner p ON p.n = 1 + g % 150 CROSS JOIN LATERAL (SELECT $2::date + g * 17 AS day) s`],
  ["project_item", `INSERT INTO project_item (tenant_id, project_id, kind, position, name, effort_minutes, duration_days, start_date, end_date, status) SELECT $1, id, 'task', i, 'Aufgabe ' || i, 1200, 10, start_date, start_date + 10, CASE WHEN status = 'active' AND i > 3 THEN 'open' ELSE 'done' END FROM project, generate_series(1, 6) i WHERE tenant_id = $1`],
  ["project_budget", `INSERT INTO project_budget (tenant_id, project_id, item_id, minutes, labour, material, external, revenue) SELECT $1, project_id, id, 1200, 1000, 300, 200, 2200 FROM project_item WHERE tenant_id = $1`],
  ["project_cost", `INSERT INTO project_cost (tenant_id, project_id, kind, name, amount, day) SELECT $1, id, CASE WHEN i % 2 = 0 THEN 'material' ELSE 'external' END, 'Nebenkosten ' || i, 20 + i, start_date + i * 9 FROM project, generate_series(1, 5) i WHERE tenant_id = $1`],
  ["service_order", `INSERT INTO service_order (tenant_id, number, type, partner_id, title, status, completed_at, closed_at, created_at)
    SELECT $1, 'L-' || g, CASE WHEN g % 3 = 0 THEN 'onsite' ELSE 'remote' END, p.id, 'Einsatz ' || g, 'closed', d.at, d.at, d.at FROM (SELECT g, 1 + floor(random() * 200)::int AS n FROM generate_series(1, 20000) g) x JOIN l_partner p ON p.n = x.n CROSS JOIN LATERAL (SELECT $2::date + (g * ($3::date - $2::date)::numeric / 20000)::int + time '08:00' AS at) d`],
  ["project_link", `INSERT INTO project_link (tenant_id, project_id, partner_id, order_id) SELECT DISTINCT ON (o.id) $1, j.id, j.partner_id, o.id FROM project j JOIN service_order o ON o.tenant_id = j.tenant_id AND o.partner_id = j.partner_id AND o.created_at::date BETWEEN j.start_date AND j.due_date AND o.type = 'onsite' WHERE j.tenant_id = $1`],
  ["time_entry", `INSERT INTO time_entry (tenant_id, user_id, partner_id, order_id, project_id, cost_center_id, activity_type_id, product_id, description, billable, status, source, day, work_seconds, billable_minutes)
    SELECT $1, u.user_id, CASE x.what WHEN 'order' THEN o.partner_id WHEN 'project' THEN j.partner_id END, CASE WHEN x.what = 'order' THEN o.id END, CASE WHEN x.what = 'project' THEN j.id END, CASE WHEN x.what = 'intern' THEN z.id END,
      CASE WHEN x.what = 'intern' THEN a.internal ELSE a.customer END, CASE WHEN x.what <> 'intern' AND x.day > $2::date + 900 THEN (SELECT id FROM l_product WHERE n = 1) END, 'Arbeit', x.what <> 'intern', CASE WHEN x.day > $3::date - 5 THEN 'recorded' ELSE 'released' END, 'manual', x.day, x.seconds, CASE WHEN x.day > $3::date - 5 THEN NULL WHEN x.what = 'intern' THEN 0 ELSE x.seconds / 60 END
    FROM (SELECT p, d::date AS day, 900 + 900 * floor(random() * 8)::int AS seconds, CASE WHEN r < 0.15 THEN 'intern' WHEN r < 0.25 THEN 'project' ELSE 'order' END AS what, greatest(1, least(20000, (((d::date - $2::date) * 20000.0 / ($3::date - $2::date))::int + floor(random() * 90)::int - 60))) AS o, 1 + floor(random() * 100)::int AS j
        FROM (SELECT p, d, random() AS r FROM generate_series(1, 15) p, generate_series($2::date, $3::date - 1, interval '1 day') d, generate_series(1, 7) s WHERE extract(isodow FROM d) < 6 AND hashtext(p || '/' || d) % 100 NOT BETWEEN 0 AND 5) q) x
      JOIN l_user u ON u.n = x.p LEFT JOIN l_order o ON x.what = 'order' AND o.n = x.o LEFT JOIN l_project j ON x.what = 'project' AND j.n = x.j LEFT JOIN l_center z ON x.what = 'intern' AND z.n = 1 + x.p % 5
      CROSS JOIN (SELECT (array_agg(id) FILTER (WHERE billable))[1] AS customer, (array_agg(id) FILTER (WHERE NOT billable))[1] AS internal FROM activity_type WHERE tenant_id = $1) a`],
  ["service_settlement", `INSERT INTO service_settlement (tenant_id, partner_id, source_type, source_id, generation, day, order_id, state, contract_id, minutes)
    SELECT $1, e.partner_id, 'time_entry', e.id, 1, e.day, e.order_id, CASE WHEN k.id IS NULL THEN 'uncovered' ELSE 'included' END, k.id, e.billable_minutes
    FROM time_entry e LEFT JOIN (SELECT DISTINCT ON (partner_id) partner_id, id, start_date FROM contract WHERE tenant_id = $1 ORDER BY partner_id, start_date) k ON k.partner_id = e.partner_id AND k.start_date <= e.day AND hashtext(e.order_id::text) % 2 = 0
    WHERE e.tenant_id = $1 AND e.order_id IS NOT NULL AND e.status = 'released'`],
  ["billable_item", `INSERT INTO billable_item (tenant_id, partner_id, source_type, source_id, source_key, reference_type, reference_id, product_id, name, service_from, service_to, quantity, unit, unit_code, unit_price, net_amount, cost_amount, status)
    SELECT $1, e.partner_id, 'time_entry', min(e.id::text)::uuid, '', 'service_order', e.order_id, (SELECT id FROM l_product WHERE n = 1), 'Technikerstunde', min(e.day), max(e.day), sum(e.billable_minutes) / 60.0, 'Stunde', 'HUR', 98, round(sum(e.billable_minutes) / 60.0 * 98, 2), 0, CASE WHEN max(e.day) >= date_trunc('month', $3::date) THEN 'open' ELSE 'invoiced' END
    FROM time_entry e JOIN service_settlement s ON s.tenant_id = e.tenant_id AND s.source_id = e.id AND s.state = 'uncovered' WHERE e.tenant_id = $1 GROUP BY e.partner_id, e.order_id
    UNION ALL SELECT $1, i.partner_id, 'contract_item', i.id, m::date || '/r1/' || m::date, 'contract', i.contract_id, i.product_id, i.name, m::date, (m + interval '1 month - 1 day')::date, 1 + i.position, 'pauschal', 'LS', 90, (1 + i.position) * 90, i.planned_cost, 'invoiced'
      FROM contract_item i CROSS JOIN LATERAL generate_series(i.valid_from, $3::date, interval '1 month') m WHERE i.tenant_id = $1`],
  ["billing_run", `INSERT INTO billing_run (tenant_id, number, as_of) VALUES ($1, 'L-1', $3::date)`],
  ["billing_run_line", `INSERT INTO billing_run_line (tenant_id, run_id, partner_id, contract_id, item_id, kind, period_key, revision, section_from, section_to, name, quantity, unit_price, amount, settlement, status, billable_id)
    SELECT $1, (SELECT id FROM billing_run WHERE tenant_id = $1 LIMIT 1), b.partner_id, b.reference_id, b.source_id, 'regular', b.service_from, 1, b.service_from, b.service_to, b.name, b.quantity, b.unit_price, b.net_amount, 'invoice', 'done', b.id FROM billable_item b WHERE b.tenant_id = $1 AND b.source_type = 'contract_item'`],
  ["invoice", `INSERT INTO invoice (tenant_id, number, kind, status, partner_id, title, invoice_date, service_from, service_to, due_on, net_total, tax_total, gross_total, line_total, pdf_file_id, issued_at, seller, buyer)
    SELECT $1, 'L-' || row_number() OVER (ORDER BY month, partner_id), 'invoice', 'issued', partner_id, 'Leistungen', least(month + 34, $3::date), month, (month + interval '1 month - 1 day')::date, least(month + 34, $3::date) + 14, net, tax, net + tax, net, (SELECT id FROM finance_file WHERE tenant_id = $1 LIMIT 1), now(), '{}', '{}'
    FROM (SELECT partner_id, date_trunc('month', service_to)::date AS month, sum(net_amount) AS net, round(sum(net_amount) * 0.19, 2) AS tax FROM billable_item WHERE tenant_id = $1 AND status = 'invoiced' GROUP BY 1, 2) x`],
  ["invoice_item", `INSERT INTO invoice_item (tenant_id, invoice_id, partner_id, position, billable_item_id, product_id, name, quantity, unit, unit_code, unit_price, net_amount, service_from, service_to, treatment, tax_category, tax_rate)
    SELECT $1, i.id, i.partner_id, row_number() OVER (PARTITION BY i.id ORDER BY b.id), b.id, b.product_id, b.name, b.quantity, b.unit, b.unit_code, b.unit_price, b.net_amount, b.service_from, b.service_to, 'standard', 'S', 19
    FROM invoice i JOIN billable_item b ON b.tenant_id = i.tenant_id AND b.partner_id = i.partner_id AND b.status = 'invoiced' AND date_trunc('month', b.service_to)::date = i.service_from WHERE i.tenant_id = $1`],
  ["invoice_tax", `INSERT INTO invoice_tax (tenant_id, invoice_id, category, rate, line_total, discount, base, tax) SELECT $1, id, 'S', 19, net_total, 0, net_total, tax_total FROM invoice WHERE tenant_id = $1`],
  ["supplier_invoice", `INSERT INTO supplier_invoice (tenant_id, number, supplier_id, supplier_number, invoice_date, received_on, due_on, net_total, tax_total, gross_total, status, approved_at, approved_by_name, approval_kind)
    SELECT $1, 'LE-' || g, p.id, 'R-' || g, d.day, d.day, d.day + 14, 0, 0, 0, s.status, CASE WHEN s.status = 'approved' THEN now() END, 'Lasttest', CASE WHEN s.status = 'approved' THEN 'other' END
    FROM generate_series(1, 7500) g JOIN l_partner p ON p.n = 201 + g % 30 CROSS JOIN LATERAL (SELECT $2::date + (g * ($3::date - $2::date)::numeric / 7500)::int AS day) d CROSS JOIN LATERAL (SELECT CASE WHEN g > 7480 THEN 'review' ELSE 'approved' END AS status) s`],
  ["supplier_invoice_item", `INSERT INTO supplier_invoice_item (tenant_id, invoice_id, position, product_id, cost_center_id, name, quantity, unit_price, net_amount, tax_rate, category)
    SELECT $1, h.id, i, CASE WHEN i = 2 THEN a.id END, CASE WHEN i = 1 THEN z.id END, 'Position ' || i, 1, x.amount, x.amount, 19, CASE WHEN i = 2 THEN 'goods' ELSE 'service' END
    FROM supplier_invoice h CROSS JOIN generate_series(1, 2) i CROSS JOIN LATERAL (SELECT 30 + (hashtext(h.number || i) & 65535) % 400 AS amount, (hashtext(h.number) & 65535) AS r) x JOIN l_product a ON a.n = 11 + x.r % 110 JOIN l_center z ON z.n = 1 + x.r % 5 WHERE h.tenant_id = $1`],
  ["supplier_total", `UPDATE supplier_invoice h SET net_total = x.net, tax_total = round(x.net * 0.19, 2), gross_total = x.net + round(x.net * 0.19, 2) FROM (SELECT invoice_id, sum(net_amount) AS net FROM supplier_invoice_item WHERE tenant_id = $1 GROUP BY 1) x WHERE x.invoice_id = h.id`],
  ["cost_allocation", `INSERT INTO cost_allocation (tenant_id, invoice_item_id, method, total, status, approved_at, approved_by_name) SELECT $1, i.id, 'count', i.net_amount, 'approved', now(), 'Lasttest' FROM supplier_invoice_item i JOIN supplier_invoice h ON h.id = i.invoice_id AND h.status = 'approved' WHERE i.tenant_id = $1 AND i.position = 1 AND hashtext(i.id::text) % 5 < 2`],
  ["cost_allocation_line", `INSERT INTO cost_allocation_line (tenant_id, allocation_id, position, partner_id, contract_id, contract_item_id, amount, service_from, service_to)
    SELECT $1, a.id, s, k.partner_id, k.contract_id, k.id, CASE WHEN s = 1 THEN round(a.total / 2, 2) ELSE a.total - round(a.total / 2, 2) END, date_trunc('month', h.invoice_date)::date, (date_trunc('month', h.invoice_date) + interval '1 month - 1 day')::date
    FROM cost_allocation a JOIN supplier_invoice_item i ON i.id = a.invoice_item_id JOIN supplier_invoice h ON h.id = i.invoice_id CROSS JOIN generate_series(1, 2) s JOIN l_contract_item k ON k.n = 1 + ((hashtext(a.id::text) & 65535) * s) % 500 WHERE a.tenant_id = $1`],
  ["stock_location", `INSERT INTO stock_location (tenant_id, code, name, kind) VALUES ($1, 'LAST', 'Lager', 'warehouse')`],
  ["stock_movement", `INSERT INTO stock_movement (tenant_id, kind, product_id, quantity, unit, from_location_id, from_state, to_location_id, to_state, partner_id, unit_cost, cost_basis, document_type, document_id, idempotency_key, created_at)
    SELECT $1, CASE WHEN x.inbound THEN 'receipt' ELSE 'issue_service' END, a.id, 1 + g % 3, 'Stück', CASE WHEN NOT x.inbound THEN l.id END, CASE WHEN NOT x.inbound THEN 'available' END, CASE WHEN x.inbound THEN l.id END, CASE WHEN x.inbound THEN 'available' END, CASE WHEN NOT x.inbound THEN o.partner_id END, 30 + g % 90, 'document', CASE WHEN x.inbound THEN 'goods_receipt' ELSE 'service_order' END, o.id, 'last-' || g, o.created_at
    FROM generate_series(1, 15000) g CROSS JOIN LATERAL (SELECT g % 3 = 0 AS inbound) x JOIN l_product a ON a.n = 11 + g % 80 JOIN l_order o ON o.n = 1 + g CROSS JOIN (SELECT id FROM stock_location WHERE tenant_id = $1 AND code = 'LAST') l`],
  ["sales_document", `INSERT INTO sales_document (tenant_id, kind, number, partner_id, status, title, document_date, delivery_date) SELECT $1, 'order', 'L-' || g, p.id, CASE WHEN g > 1940 THEN 'open' ELSE 'completed' END, 'Auftrag ' || g, d.day, d.day + 40 FROM generate_series(1, 2000) g JOIN l_partner p ON p.n = 1 + g % 200 CROSS JOIN LATERAL (SELECT $2::date + (g * ($3::date - $2::date)::numeric / 2000)::int AS day) d`],
  ["sales_item", `INSERT INTO sales_item (tenant_id, partner_id, document_id, position, product_id, name, quantity, unit_price, net_amount, unit_cost) SELECT $1, d.partner_id, d.id, i, a.id, a.name, 2, 200, 400, 120 FROM sales_document d CROSS JOIN generate_series(1, 4) i JOIN l_product a ON a.n = 1 + (hashtext(d.number || i) & 65535) % 120 WHERE d.tenant_id = $1`],
  ["purchase_order", `INSERT INTO purchase_order (tenant_id, number, supplier_id, status, order_date, expected_on, approval_kind, approved_at, ordered_at) SELECT $1, 'L-' || g, p.id, CASE WHEN g > 960 THEN 'ordered' ELSE 'completed' END, d.day, d.day + 20, 'other', now(), now() FROM generate_series(1, 1000) g JOIN l_partner p ON p.n = 201 + g % 30 CROSS JOIN LATERAL (SELECT $2::date + (g * ($3::date - $2::date)::numeric / 1000)::int AS day) d`],
  ["purchase_order_item", `INSERT INTO purchase_order_item (tenant_id, order_id, position, product_id, name, quantity, unit, unit_price, net_amount) SELECT $1, h.id, i, a.id, a.name, 4, 'Stück', 60, 240 FROM purchase_order h CROSS JOIN generate_series(1, 3) i JOIN l_product a ON a.n = 11 + (hashtext(h.number || i) & 65535) % 110 WHERE h.tenant_id = $1`],
  ["opportunity", `INSERT INTO opportunity (tenant_id, number, partner_id, title, stage_id, probability, expected_value, expected_on) SELECT $1, 'L-' || g, p.id, 'Chance ' || g, (SELECT id FROM pipeline_stage WHERE tenant_id = $1 ORDER BY position LIMIT 1), 10 + g % 80, 1000 + g * 50, $3::date + g FROM generate_series(1, 60) g JOIN l_partner p ON p.n = g`],
  ["open_item", `INSERT INTO open_item (tenant_id, side, partner_id, invoice_id, supplier_invoice_id, number, document_date, due_on, amount, open_amount, settled_at)
    SELECT $1, 'receivable', partner_id, id, NULL::uuid, number, invoice_date, due_on, gross_total, CASE WHEN due_on > $3::date - 20 THEN gross_total ELSE 0 END, CASE WHEN due_on > $3::date - 20 THEN NULL ELSE now() END FROM invoice WHERE tenant_id = $1
    UNION ALL SELECT $1, 'payable', supplier_id, NULL, id, number, invoice_date, due_on, gross_total, CASE WHEN due_on > $3::date THEN gross_total ELSE 0 END, CASE WHEN due_on > $3::date THEN NULL ELSE now() END FROM supplier_invoice WHERE tenant_id = $1 AND status = 'approved'`],
  ["ledger_account", `INSERT INTO ledger_account (tenant_id, number, name, type) SELECT $1, number, name, type FROM (VALUES ('1400','Forderungen','asset'),('8400','Erlöse','revenue'),('1776','Umsatzsteuer','liability')) v(number, name, type)`],
  ["finance_settings", `UPDATE finance_settings SET ledger_chart = 'SKR03', ledger_from = $2::date WHERE tenant_id = $1`],
  ["journal_entry", `INSERT INTO journal_entry (tenant_id, entry_no, posted_on, source_type, source_id, document, text, created_by_name) SELECT $1, row_number() OVER (ORDER BY invoice_date, id), invoice_date, 'invoice', id, number, 'Rechnung', 'Lasttest' FROM invoice WHERE tenant_id = $1`],
  ["journal_line", `INSERT INTO journal_line (tenant_id, entry_id, position, account_id, debit, credit) SELECT $1, e.id, v.pos, a.id, CASE WHEN v.pos = 1 THEN i.gross_total ELSE 0 END, CASE v.pos WHEN 2 THEN i.net_total WHEN 3 THEN i.tax_total ELSE 0 END
    FROM journal_entry e JOIN invoice i ON i.id = e.source_id CROSS JOIN (VALUES (1, '1400'), (2, '8400'), (3, '1776')) v(pos, number) JOIN ledger_account a ON a.tenant_id = e.tenant_id AND a.number = v.number WHERE e.tenant_id = $1`],
  ["ctl_plan", `INSERT INTO ctl_plan (tenant_id, year, revision, name, status, activated_at, activated_by_name) SELECT $1, y, 1, 'Plan ' || y, 'active', now(), 'Lasttest' FROM generate_series(extract(year FROM $2::date)::int, extract(year FROM $3::date)::int + 1) y`],
  ["ctl_plan_value", `INSERT INTO ctl_plan_value (tenant_id, plan_id, month, metric, cost_center_id, amount) SELECT $1, p.id, m, k.metric, z.id, k.amount FROM ctl_plan p, generate_series(1, 12) m, (VALUES ('revenue', 22000), ('material', 3000), ('external', 1500), ('labour', 7000), ('overhead', 2500), ('labour_internal', 1200)) k(metric, amount), l_center z WHERE p.tenant_id = $1`],
  ["ctl_recurring_cost", `INSERT INTO ctl_recurring_cost (tenant_id, name, amount, interval_months, first_on, cost_type, tax_percent) SELECT $1, name, amount, months, $2::date, kind, tax FROM (VALUES ('Miete', 3570, 1, 'overhead', 19), ('Gehälter', 68000, 1, 'personnel', 0), ('Fahrzeuge', 2380, 1, 'overhead', 19), ('Versicherung', 4800, 12, 'overhead', 0), ('Tilgung', 900, 1, 'none', 0)) v(name, amount, months, kind, tax)`],
  ["ctl_alloc_cycle", `INSERT INTO ctl_alloc_cycle (tenant_id, name, position, sender_id, percent, basis, valid_from) SELECT $1, name, pos, z.id, 100, basis, $2::date FROM (VALUES ('Verwaltung', 10, 1, 'hours'), ('Serviceleitung', 20, 2, 'percent')) v(name, pos, sender, basis) JOIN l_center z ON z.n = v.sender`],
  ["ctl_alloc_receiver", `INSERT INTO ctl_alloc_receiver (tenant_id, cycle_id, cost_center_id, percent) SELECT $1, y.id, z.id, CASE WHEN y.basis = 'percent' THEN (ARRAY[NULL, NULL, 50, 30, 20])[z.n] END FROM ctl_alloc_cycle y JOIN l_center z ON z.n > CASE WHEN y.basis = 'percent' THEN 2 ELSE 1 END WHERE y.tenant_id = $1`],
];
/** Laufende Nummern für das Verknüpfen; entstehen, sobald ihre Tabelle gefüllt ist */
const NUMBERED: Record<string, string> = {
  product: "CREATE TEMP TABLE l_product AS SELECT id, name, substr(number, 3)::int AS n FROM product WHERE tenant_id = $1", business_partner: "CREATE TEMP TABLE l_partner AS SELECT id, substr(number, 3)::int AS n FROM business_partner WHERE tenant_id = $1",
  cost_center: "CREATE TEMP TABLE l_center AS SELECT id, row_number() OVER (ORDER BY code)::int AS n FROM cost_center WHERE tenant_id = $1", project: "CREATE TEMP TABLE l_project AS SELECT id, partner_id, substr(number, 3)::int AS n FROM project WHERE tenant_id = $1",
  service_order: "CREATE TEMP TABLE l_order AS SELECT id, partner_id, created_at, substr(number, 3)::int AS n FROM service_order WHERE tenant_id = $1", contract_item: "CREATE TEMP TABLE l_contract_item AS SELECT id, contract_id, partner_id, row_number() OVER (ORDER BY contract_id, position)::int AS n FROM contract_item WHERE tenant_id = $1",
};
const HEAVY = ["time_entry", "service_order", "service_settlement", "billable_item", "invoice", "invoice_item", "supplier_invoice", "supplier_invoice_item", "cost_allocation_line", "stock_movement", "journal_line", "sales_item"];

async function fill(c: Client, password: string): Promise<string> {
  if ((await c.query("SELECT 1 FROM tenant LIMIT 1")).rowCount) throw new Error(`${target} enthält bereits Daten`);
  const tenant = await createTenant(c, NAME), role = (await c.query("SELECT id FROM role WHERE tenant_id = $1 AND key = 'owner'", [tenant])).rows[0].id as string, users: string[] = [];
  for (let n = 1; n <= 15; n++) {
    users.push((await c.query("INSERT INTO app_user (email, display_name, password_hash) VALUES ($1, $2, $3) RETURNING id", [n === 1 ? EMAIL : `last${n}@nexora.example`, `Person ${n}`, password])).rows[0].id);
    await addMembership(c, tenant, users.at(-1)!, [role], null);
  }
  // Kennung und Tage stammen aus diesem Programm; als Literale, weil CREATE TABLE AS keine Parameter kennt
  const bound = (sql: string) => [`'${tenant}'::uuid`, `'${first}'`, `'${today}'`].reduce((text, value, i) => text.replaceAll(`$${i + 1}`, value), sql);
  await c.query("SELECT setseed(0.42)");
  await c.query("CREATE TEMP TABLE l_user AS SELECT id AS user_id, n::int FROM unnest($1::uuid[]) WITH ORDINALITY u(id, n)", [users]);
  await c.query("INSERT INTO finance_file (tenant_id, name, mime, content, size, sha256) VALUES ($1, 'last.pdf', 'application/pdf', '', 0, encode(sha256(''), 'hex'))", [tenant]);
  // Eigene Trigger (Audit, Festschreibung, Nummern) ruhen beim Befüllen; Prüf- und Fremdschlüsselregeln gelten weiter
  const tables = [...new Set(FILL.map(([t]) => t))].filter((t) => t !== "supplier_total");
  for (const t of tables) await c.query(`ALTER TABLE ${t} DISABLE TRIGGER USER`);
  for (const [table, sql] of FILL) {
    try { await c.query(bound(sql)); } catch (e) { throw new Error(`${table}: ${(e as Error).message}`, { cause: e }); }
    if (NUMBERED[table]) { await c.query(bound(NUMBERED[table])); await c.query(`ANALYZE l_${table === "business_partner" ? "partner" : table === "cost_center" ? "center" : table === "service_order" ? "order" : table}`); }
    if (HEAVY.includes(table)) await c.query(`ANALYZE ${table}`);
  }
  await c.query("SET CONSTRAINTS ALL IMMEDIATE");
  for (const t of tables) await c.query(`ALTER TABLE ${t} ENABLE TRIGGER USER`);
  return tenant;
}

/** Grenzwerte in Millisekunden für den mittleren von mehreren Aufrufen, dokumentiert in docs/module/controlling.md */
function requests(ids: Record<"partner" | "contract" | "project" | "center", string>): [name: string, url: string, limit: number][] {
  const month = addMonths(first, 58).slice(0, 7), one = `from=${month}-01&to=${monthEnd(`${month}-01`)}`, year = `from=${addMonths(first, 47)}&to=${monthEnd(`${month}-01`)}`, all = `from=${first}&to=${monthEnd(`${month}-01`)}`, y = today.slice(0, 4);
  return [
    ["Cockpit, ein Monat", `cockpit?${one}`, 4000], ["Cockpit, zwölf Monate", `cockpit?${year}`, 4000], ["Cockpit, fünf Jahre", `cockpit?${all}`, 6000],
    ["Ergebnisrechnung, zwölf Monate je Monat", `result?${year}&column=month`, 2000], ["Ergebnisrechnung, zwölf Monate je Kostenstelle", `result?${year}&column=cost_center`, 2000], ["Ergebnisrechnung, zwölf Monate je Artikel", `result?${year}&column=product`, 2000], ["Ergebnisrechnung, fünf Jahre je Kunde", `result?${all}&column=partner`, 2500],
    ["Kostenstellen, ein Monat", `cost-centers?month=${month}`, 1000], ["Kostenstellenblatt", `cost-centers/${ids.center}?month=${month}`, 2000], ["Umlage, ein Monat", `allocations?month=${month}`, 1000], ["Umlage im Plan, ein Jahr", `allocations/plan?year=${y}`, 500],
    ["Prognose, laufendes Jahr", `forecast?year=${y}`, 4000], ["Prognose, laufende Projekte", "forecast/projects", 1000], ["ABC-Analyse, zwölf Monate", `abc?${year}`, 1000], ["Belege zum Umsatz, zwölf Monate", `lines?${year}&metric=revenue`, 1000], ["Belege zu Personalkosten, fünf Jahre", `lines?${all}&metric=labour`, 1500],
    ["Kundenblatt, zwölf Monate", `entities/partner/${ids.partner}?${year}`, 2000], ["Vertragsblatt, zwölf Monate", `entities/contract/${ids.contract}?${year}`, 1500], ["Projektblatt, zwölf Monate", `entities/project/${ids.project}?${year}`, 1500],
    ["Auslastung, zwölf Monate", `utilisation?${year}`, 500], ["Wiederkehrender Umsatz", "recurring", 1000], ["Cashflow", "cashflow", 1500], ["Nicht fakturiert", "unbilled", 1500], ["Abgleich, zwölf Monate", `reconciliation?${year}`, 5000],
  ];
}

const secret = randomBytes(18).toString("base64url"), hashed = await hashPassword(secret), at = Date.now();
await migrate(ownerUrl);
const known = await asOwner(ownerUrl, async (c) => {
  const { rows } = await c.query("SELECT id, name FROM tenant");
  if (rows.some((r) => r.name !== NAME)) throw new Error(`${target} enthält fremde Mandanten; bitte eine eigene leere Datenbank nennen`);
  if (rows[0]) await c.query("UPDATE app_user SET password_hash = $1 WHERE email = $2", [hashed, EMAIL]);
  return rows[0]?.id as string | undefined;
});
const tenantId = known ?? await asOwner(ownerUrl, (c) => fill(c, hashed)), db = new Database(appUrl), files = await mkdtemp(join(tmpdir(), "nexora-last-"));
await db.assertSafeRole();
const app = await buildApp({ databaseUrl: appUrl, encryptionKey: randomBytes(32), publicUrl: new URL("http://localhost"), host: "127.0.0.1", port: 0, trustProxy: false, webDist: undefined, logLevel: "silent", storage: { directory: files, maxBytes: 1024 } }, db);
try {
  const userId = await asOwner(ownerUrl, async (c) => (await c.query("SELECT id FROM app_user WHERE email = $1", [EMAIL])).rows[0].id as string), p: Principal = { tenantId, userId, membershipId: "", partnerId: null, permissions: new Set(["controlling.read", "controlling.write"]) };
  if (!known) {
    for (const month of monthsOf({ from: first, to: monthEnd(addMonths(first, 58)) })) await db.asPrincipal(p, (c) => postRun(c, p, month, null, "Lasttest"));
    await asOwner(ownerUrl, async (c) => { for (const { relname } of (await c.query("SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND pg_get_userbyid(relowner) = current_user")).rows) await c.query(`ANALYZE ${relname}`); });
    console.log(`Bestand in ${Math.round((Date.now() - at) / 1000)} s erzeugt`);
  }
  const { counts, ids } = await db.asPrincipal(p, async (c) => ({
    counts: (await c.query(`SELECT ${HEAVY.map((t) => `(SELECT count(*)::int FROM ${t}) AS ${t}`).join(", ")}, (SELECT count(*)::int FROM ctl_alloc_run) AS ctl_alloc_run`)).rows[0] as Record<string, number>,
    ids: (await c.query("SELECT (SELECT id FROM business_partner WHERE number = 'L-2') AS partner, (SELECT id FROM contract WHERE number = 'L-1') AS contract, (SELECT id FROM project WHERE number = 'L-90') AS project, (SELECT id FROM cost_center WHERE code = '210') AS center")).rows[0],
  }));
  console.log(Object.entries(counts).map(([k, n]) => `${k} ${n}`).join(", "));
  const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: EMAIL, password: secret } }), cookie = login.cookies.map((x) => `${x.name}=${x.value}`).join("; ");
  if (login.statusCode !== 200) throw new Error(`Anmeldung: ${login.statusCode}`);
  let slow = 0;
  for (const [name, url, limit] of requests(ids)) {
    const times: number[] = [];
    let failed = "";
    for (let i = 0; i < rounds; i++) {
      const start = performance.now(), r = await app.inject({ method: "GET", url: `/api/v1/controlling/${url}`, headers: { cookie } });
      times.push(performance.now() - start);
      if (r.statusCode !== 200) { failed = `Status ${r.statusCode} ${r.body.slice(0, 120)}`; break; }
    }
    const value = Math.round(times.sort((a, b) => a - b)[Math.floor(times.length / 2)]!), ok = !failed && value <= limit;
    if (!ok) slow++;
    console.log(`${ok ? "ok      " : "ZU LANGSAM"} ${name}: ${value} ms (Grenze ${limit} ms)${failed && ` ${failed}`}`);
  }
  console.log(slow ? `${slow} Grenzwerte überschritten` : "Alle Grenzwerte eingehalten");
  process.exitCode = slow ? 1 : 0;
} finally {
  await app.close();
  await db.pool.end();
  await rm(files, { recursive: true, force: true });
}
