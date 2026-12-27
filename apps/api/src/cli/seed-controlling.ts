import { addDays, addMonths, localDay, monthEnd, startOfDay, TAX_RULES_VERSION } from "@nexora/domain";
import type { Database, Principal } from "../db.ts";
import { postRun, saveCycle, saveStatistic } from "../modules/controlling/allocations.ts";
import { addBillable, createSupplierInvoice, type Billable } from "../modules/erp.ts";
import { createDraft, issueInvoice } from "../modules/finance/invoices.ts";

/** Erfundene Kostenstellen, Umlagen, Planwerte, Kalkulationen und Berichte für den Demo-Mandanten */
export async function seedControlling(db: Database, p: Principal, technician: string, partners: string[], create: (p: Principal, body: object, set?: string) => Promise<string>) {
  const today = localDay(Date.now(), "Europe/Berlin"), year = Number(today.slice(0, 4)), next = `${addDays(`${today.slice(0, 7)}-01`, 40).slice(0, 7)}-01`;
  for (const [Name, Amount, IntervalMonths, day, CostType, TaxPercent] of [["Büromiete", "1190.00", 1, 0, "overhead", "19"], ["Gehälter und Abgaben", "9800.00", 1, 26, "personnel", "0"], ["Betriebshaftpflicht", "642.60", 12, 14, "overhead", "0"]] as const)
    await create(p, { Name, Amount, IntervalMonths, FirstOn: addDays(next, day), CostType, TaxPercent, Note: "Demodaten" }, "RecurringCosts");
  const [, lawyers, , , hoster] = partners as [string, string, string, string, string], first = (n: number) => addMonths(`${today.slice(0, 7)}-01`, n), from = first(-3), to = monthEnd(first(-1));
  const center = async (code: string, name: string, kind: "main" | "auxiliary", parentId: string | null, responsibleId: string | null) => db.asPrincipal(p, async (c) => (await c.query(
    "INSERT INTO cost_center (tenant_id, code, name, kind, parent_id, responsible_id, valid_from) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id", [p.tenantId, code, name, kind, parentId, responsibleId, first(-24)])).rows[0].id as string);
  const office = await center("100", "Verwaltung", "auxiliary", null, p.userId), service = await center("200", "Service", "auxiliary", null, technician), sales = await center("300", "Vertrieb", "main", null, p.userId);
  const field = await center("210", "Vor-Ort-Service", "main", service, technician), managed = await center("220", "Betreuung und Betrieb", "main", service, technician);

  await db.asPrincipal(p, async (c) => {
    await c.query("UPDATE cost_center SET parent_id = $1, kind = 'auxiliary' WHERE code IN ('INT-100', 'INT-200')", [office]);
    await c.query("UPDATE project SET cost_center_id = $1 WHERE partner_id IS NOT NULL AND NOT template", [field]);
    // Gemeinkosten des letzten Quartals, taggenau auf die Monate verteilt
    const item = (name: string, amount: string, costCenterId: string | null) => ({ name, quantity: "1", unitPrice: amount, netAmount: amount, taxRate: "19", costCenterId, serviceFrom: from, serviceTo: to });
    const { id } = await createSupplierInvoice(c, p, { supplierId: hoster, supplierNumber: "SW-QUARTAL", invoiceDate: to, receivedOn: to, dueOn: addDays(to, 60), netTotal: "2130.00", taxTotal: "404.70", grossTotal: "2534.70", channel: "manual",
      items: [item("Telefonie, Internet und Büroserver", "960.00", office), item("Ticketsystem und Fernwartung", "720.00", service), item("Kundenverwaltung im Vertrieb", "360.00", sales), item("Reserveserver", "90.00", null)] });
    await c.query("UPDATE supplier_invoice SET status = 'approved' WHERE id = $1", [id]);
    // Interne Zeit mit Rohabschnitt in den frühen Morgenstunden
    const activity = (await c.query("SELECT id FROM activity_type WHERE active ORDER BY billable, lower(name) LIMIT 1")).rows[0].id as string;
    for (const [month, userId, costCenterId, minutes, description] of [[-3, p.userId, office, 240, "Buchhaltung vorbereiten"], [-2, p.userId, office, 300, "Buchhaltung vorbereiten"], [-1, p.userId, office, 270, "Buchhaltung vorbereiten"], [-2, technician, service, 120, "Lager und Werkzeug prüfen"], [-1, technician, service, 150, "Einsatzplanung verbessern"]] as const) {
      const day = addDays(first(month), 9), start = new Date(startOfDay(day, "Europe/Berlin") + 3_600_000);
      const entry = (await c.query("INSERT INTO time_entry (tenant_id, user_id, cost_center_id, activity_type_id, description, billable, status, source, day, work_seconds) VALUES ($1,$2,$3,$4,$5,false,'recorded','manual',$6,$7) RETURNING id", [p.tenantId, userId, costCenterId, activity, description, day, minutes * 60])).rows[0].id;
      await c.query("INSERT INTO time_segment (tenant_id, user_id, entry_id, kind, started_at, ended_at, end_received_at) VALUES ($1,$2,$3,'work',$4,$5,now())", [p.tenantId, userId, entry, start, new Date(start.getTime() + minutes * 60_000)]);
    }
  });
  // Quartalsrechnung mit Artikeln und Kostenstellen; Freigabe wie in seed-finance nur als Demo-Eintrag und danach widerrufen
  await db.asPrincipal(p, (c) => c.query("INSERT INTO finance_release (tenant_id, advisor_name, approved_on, scope, scheme, accounting, treatments, rules_version, entered_by, entered_by_name) VALUES ($1,'Demo-Eintrag, keine echte Kanzlei',$2,'Demodaten: nur für erfundene Beispielrechnungen dieses Mandanten.','regular','accrual','{standard,reduced}',$3,$4,'Kim Petersen')", [p.tenantId, addDays(today, -200), TAX_RULES_VERSION, p.userId]));
  await db.asPrincipal(p, async (c) => {
    const ids: string[] = [];
    let n = 0;
    for (const [article, quantity, unit, unitCode, costCenterId] of [["Technikerstunde", "14", "Stunde", "HUR", field], ["IT-Beratung", "9", "Stunde", "HUR", sales], ["Server-Überwachung", "9", "Monat", "MON", managed], ["Datensicherung Cloud 500 GB", "6", "Monat", "MON", managed], ["Office-Paket Business", "30", "Monat", "MON", managed]] as const) {
      const product = (await c.query("SELECT id, name, sales_price::text AS price FROM product WHERE name = $1", [article])).rows[0];
      const line: Billable = { partnerId: lawyers, source: { type: "service_order", id: `0f000000-0000-4000-8000-${String(900 + ++n).padStart(12, "0")}` }, name: product.name, productId: product.id, costCenterId, serviceFrom: from, serviceTo: to, quantity, unit, unitCode, unitPrice: product.price };
      ids.push((await addBillable(c, p, line)).id);
    }
    const id = await createDraft(c, p, { partnerId: lawyers, title: "Betreuung im letzten Quartal", billableItemIds: ids });
    await issueInvoice(c, p, id, {});
  });
  await db.asPrincipal(p, (c) => c.query("UPDATE finance_release SET revoked_at = now(), revoked_by_name = 'Kim Petersen', revoke_reason = 'Demodaten abgeschlossen. Vor eigener Nutzung die Freigabe der eigenen Steuerberatung eintragen.' WHERE revoked_at IS NULL"));

  await db.asPrincipal(p, async (c) => {
    const since = from.slice(0, 7), heads = await saveStatistic(c, p, { name: "Kopfzahl", unit: "Personen", values: [[field, "2"], [managed, "1"], [sales, "0.5"], [service, "0.5"]].map(([costCenterId, value]) => ({ costCenterId: costCenterId!, validFrom: since, value: value! })) }, null);
    const cycle = { percent: "100", validFrom: since, validTo: null, active: true };
    await saveCycle(c, p, { ...cycle, name: "Verwaltung nach Kopfzahl", position: 10, senderId: office, basis: "statistic", statisticId: heads, note: "Demodaten", receivers: [field, managed, sales, service].map((costCenterId) => ({ costCenterId, percent: null })) }, null);
    await saveCycle(c, p, { ...cycle, name: "Serviceleitung auf Teams", position: 20, senderId: service, basis: "percent", statisticId: null, note: "Demodaten", receivers: [{ costCenterId: field, percent: "60" }, { costCenterId: managed, percent: "40" }] }, null);
    await c.query(`INSERT INTO ctl_rate_scheme (tenant_id, name, salary, social, workdays, vacation, sick, holidays, hours_per_day, productive, overhead, profit, note) VALUES
      ($1, 'Technik', 46800, 21.5, 261, 28, 9, 10, 8, 72, 42, 12, 'Erfundene Beispielwerte. Bitte durch eigene Zahlen ersetzen.'), ($1, 'Beratung', 64000, 20, 261, 30, 7, 10, 8, 65, 42, 15, 'Erfundene Beispielwerte. Bitte durch eigene Zahlen ersetzen.')`, [p.tenantId]);
  });
  await db.asPrincipal(p, (c) => postRun(c, p, first(-2).slice(0, 7), null, "Demodaten"));
  await db.asPrincipal(p, async (c) => {
    const plan = (await c.query("INSERT INTO ctl_plan (tenant_id, year, revision, name) VALUES ($1,$2,1,'Jahresplan') RETURNING id", [p.tenantId, year])).rows[0].id;
    await c.query(`INSERT INTO ctl_plan_value (tenant_id, plan_id, month, metric, cost_center_id, amount) SELECT $1, $2, m, x.metric, z.id, x.amount FROM generate_series(1, 12) m,
      (VALUES ('revenue', '210', 2400), ('revenue', '220', 900), ('revenue', '', 1200), ('material', '', 900), ('external', '', 450), ('labour', '210', 700), ('labour', '', 400), ('overhead', '100', 300), ('overhead', '200', 220), ('overhead', '300', 80), ('labour_internal', '100', 300)) x(metric, code, amount) LEFT JOIN cost_center z ON z.code = x.code`, [p.tenantId, plan]);
    await c.query("UPDATE ctl_plan SET status = 'active', activated_by_name = 'Kim Petersen', activated_at = now() WHERE id = $1", [plan]);
    const report = async (name: string, kind: string, definition: object, shared: boolean) => c.query("INSERT INTO ctl_report (tenant_id, owner_id, name, kind, definition, shared) VALUES ($1,$2,$3,$4,$5,$6)", [p.tenantId, p.userId, name, kind, JSON.stringify(definition), shared]);
    await report("Kunden nach Deckungsbeitrag", "table", { basis: "service", preset: "last_12", from: null, to: null, group: ["partner"], metrics: ["revenue", "gross_profit", "labour", "contribution", "contribution_percent"], filters: {}, compare: "none", sort: "contribution", limit: 500 }, true);
    await report("Monatsübersicht für die Leitung", "monthly", {}, true);
  });
}
