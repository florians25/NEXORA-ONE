import { randomUUID } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { addDays, addMonths, localDay, monthEnd, subtract, sumOf } from "@nexora/domain";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Principal } from "../src/db.ts";
import { addBillable, createSupplierInvoice, type Billable } from "../src/modules/erp.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

/* eslint-disable @typescript-eslint/no-explicit-any -- Antworten der API werden Feld für Feld geprüft */
let sys: TestSystem;
let owner: TestClient, books: TestClient, tech: TestClient, seller: TestClient, sued: TestClient, mara: TestClient;
let p: Principal, bakery: string, office: string, hoster: string;
const R = "/api/v1", C = `${R}/controlling`, O = "/odata/v4", any = { "if-match": "*" };
const today = localDay(Date.now(), "Europe/Berlin"), ago = (n: number) => addDays(today, -n), wide = `from=${addMonths(today, -24)}&to=${addDays(today, 60)}`;
const tag = (v: number) => ({ "if-match": `W/"${v}"` });

beforeAll(async () => {
  sys = await startTestSystem();
  [owner, books, tech, seller, sued, mara] = await Promise.all(["inhaber@nordlicht.example", "buchhaltung@nordlicht.example", "technik@nordlicht.example", "vertrieb@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient, TestClient, TestClient, TestClient];
  const m = (await sys.owner.query("SELECT m.tenant_id, m.user_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@nordlicht.example'")).rows[0];
  p = { tenantId: m.tenant_id, userId: m.user_id, membershipId: "", partnerId: null, permissions: new Set() };
  const id = async (name: string) => (await sys.owner.query("SELECT id FROM business_partner WHERE name LIKE $1", [`${name}%`])).rows[0].id as string;
  [bakery, office, hoster] = await Promise.all([id("Bäckerei"), id("Kanzlei"), id("Serverwerk")]) as [string, string, string];
  await sys.worker.drain();
}, 60_000);
afterAll(() => sys?.stop());

const ok = async (call: Promise<{ status: number; body: any }>, status = 200) => { const r = await call; expect([r.status, r.status === status ? "" : r.body]).toEqual([status, ""]); return r.body; };
const get = (url: string, who = owner) => ok(who.get(`${C}/${url}`));
const checks = async (range = wide): Promise<Record<string, any>> => Object.fromEntries(((await get(`reconciliation?${range}`)).value as any[]).map((x) => [x.key, x]));
const clean = async () => { const all = await checks(); for (const x of Object.values(all)) if (x.available) expect([x.key, x.difference], JSON.stringify(x)).toEqual([x.key, "0.00"]); return all; };
let n = 0;
const billable = async (partnerId: string, more: Partial<Billable> = {}) => (await sys.db.asPrincipal(p, (c) => addBillable(c, p, {
  partnerId, source: { type: "service_order", id: randomUUID(), key: String(++n) }, name: `Leistung ${n}`, serviceFrom: ago(1), serviceTo: ago(1), quantity: "1", unit: "Std", unitCode: "HUR", unitPrice: "100", ...more }))).id;
const issued = async (partnerId: string, lines: Partial<Billable>[], more: object = {}, patch?: object) => {
  const ids = await Promise.all(lines.map((l) => billable(partnerId, l)));
  let inv = await ok(books.call("POST", `${R}/invoices`, { partnerId, billableItemIds: ids, ...more }), 201);
  if (patch) inv = await ok(books.call("PATCH", `${R}/invoices/${inv.id}`, patch, tag(inv.version)));
  return ok(books.call("POST", `${R}/invoices/${inv.id}/issue`, undefined, tag(inv.version)));
};

describe("Kennzahlen", () => {
  test("Demodaten: alle Abgleiche gehen auf; Belegdatum entspricht der Finanzübersicht", async () => {
    const all = await clean();
    expect(Number(all.invoices.left)).toBeGreaterThan(0);
    expect(Number(all.projects.left)).toBeGreaterThan(0);
    const finance = await ok(owner.get(`${R}/finance/overview`)), first = `${finance.revenue[0].month}-01`.slice(0, 10), last = monthEnd(`${finance.revenue.at(-1).month}-01`.slice(0, 10));
    const c = await get(`cockpit?from=${first}&to=${last}&basis=booking`);
    expect(c.figures.revenue).toBe(sumOf(finance.revenue.map((m: any) => m.net)));
  });
  test("Rabatt, Anzahlung, Korrektur und Storno: Abgleich mit Rechnungen und Journal bleibt exakt", async () => {
    await ok(owner.call("POST", `${R}/finance/release`, { advisorName: "Test-Steuerberatung", approvedOn: ago(400), scope: "Testfreigabe für automatisierte Prüfungen", scheme: "regular", accounting: "accrual", treatments: ["standard", "reduced", "eu_service"], confirmed: true }), 201);
    const s = (await ok(books.get(`${R}/finance/settings`))).settings, january = `${today.slice(0, 4)}-01-01`;
    await ok(books.call("POST", `${R}/finance/ledger/activate`, { chart: "SKR03", from: january }, tag(s.version)), 204);
    const range = `from=${january}&to=${today}`, before = await get(`cockpit?${range}&basis=booking`);
    // 3 × 33,33 mit 7 % Belegrabatt: der Rundungsrest darf nicht verloren gehen
    const a = await issued(bakery, [{ unitPrice: "33.33" }, { unitPrice: "33.33" }, { unitPrice: "33.34" }], {}, { discountPercent: "7" });
    expect(a.totals.net).toBe("93.00");
    const advance = await issued(bakery, [{ unitPrice: "300" }], { kind: "advance" });
    const items = [await billable(bakery, { unitPrice: "1000" })];
    let final = await ok(books.call("POST", `${R}/invoices`, { partnerId: bakery, billableItemIds: items, kind: "final" }), 201);
    final = await ok(books.call("POST", `${R}/invoices/${final.id}/deductions`, { advanceIds: [advance.id] }, tag(final.version)));
    final = await ok(books.call("POST", `${R}/invoices/${final.id}/issue`, undefined, tag(final.version)));
    const b = await issued(office, [{ unitPrice: "100" }, { unitPrice: "40" }]);
    let credit = await ok(books.call("POST", `${R}/invoices/${b.id}/correction`, { reason: "Position zu viel" }), 201);
    credit = await ok(books.call("DELETE", `${R}/invoices/${credit.id}/items/${credit.items[0].id}`, undefined, tag(credit.version)));
    credit = await ok(books.call("POST", `${R}/invoices/${credit.id}/issue`, undefined, tag(credit.version)));
    const c = await issued(office, [{ unitPrice: "77" }]);
    await ok(books.call("POST", `${R}/invoices/${c.id}/cancel`, { reason: "Testfall" }, tag(c.version)), 201);
    await sys.worker.drain();
    const all = await clean();
    expect(all.journal.available, JSON.stringify(all.journal)).toBe(false);
    const year = (await checks(range)).journal;
    expect(year).toMatchObject({ available: true, difference: "0.00" });
    expect(Number(year.right)).toBeGreaterThan(0);
    // Umsatz nach Belegdatum: 93 + 300 + 700 + 140 − Korrektur + 77 − 77
    const after = await get(`cockpit?${range}&basis=booking`);
    expect(subtract(after.figures.revenue, before.figures.revenue)).toBe(sumOf(["93", "300", "700", "140", `-${credit.totals.net.replace("-", "")}`]));
    // Nach Leistungszeitraum fehlt die Anzahlung und die Schlussrechnung zählt voll
    const service = await get(`lines?${wide}&metric=revenue&partnerId=${bakery}`);
    const rows = (service.value as any[]).filter((l) => [a.id, advance.id, final.id].includes(l.docId));
    expect(sumOf(rows.map((l) => l.amount))).toBe("1093.00");
    expect((await get("cockpit?" + range)).figures.advance).toBe("0.00");
  });
  test("Leistungszeitraum über Monatsgrenzen: taggenau verteilt, die Summe bleibt der Belegbetrag", async () => {
    const from = "2025-01-15", to = "2025-04-14", inv = await issued(office, [{ unitPrice: "100", serviceFrom: from, serviceTo: to }]);
    const months = ["01", "02", "03", "04"].map((m) => `2025-${m}-01`);
    const parts = await Promise.all(months.map(async (m) => ((await get(`lines?from=${m}&to=${monthEnd(m)}&metric=revenue&partnerId=${office}`)).value as any[]).find((l) => l.docId === inv.id)));
    expect(sumOf(parts.map((l) => l.amount))).toBe("100.00");
    expect(parts.map((l) => l.amount)).toEqual(["18.89", "31.11", "34.44", "15.56"]);
    expect(parts[0].fullAmount).toBe("100.00");
    expect(((await get(`lines?from=2025-05-01&to=2025-05-31&metric=revenue&partnerId=${office}`)).value as any[]).some((l) => l.docId === inv.id)).toBe(false);
    const report = await ok(owner.call("POST", `${C}/reports/run`, { from: "2025-01-01", to: "2025-04-30", group: ["month"], metrics: ["revenue"], filters: { partnerId: office } }));
    expect(report.rows.map((r: any) => r.keys[0])).toEqual(["2025-01", "2025-02", "2025-03", "2025-04"]);
    expect(sumOf(report.rows.map((r: any) => r.figures.revenue))).toBe(report.total.figures.revenue);
  });
  test("Belegzeilen ergeben jede Kennzahl exakt, in beiden Zuordnungen und mit Filter", async () => {
    for (const basis of ["service", "booking"]) for (const filter of ["", `&partnerId=${bakery}`, "&partnerId=none"]) {
      const entity = filter.includes("none") ? null : filter ? await get(`entities/partner/${bakery}?${wide}&basis=${basis}`) : await get(`cockpit?${wide}&basis=${basis}`);
      for (const metric of ["revenue", "material", "external", "gross_profit", "labour", "contribution", "overhead", "labour_internal"]) {
        const lines = await get(`lines?${wide}&basis=${basis}&metric=${metric}${filter}`);
        expect(lines.count).toBeLessThanOrEqual(200);
        expect([metric, sumOf(lines.value.map((l: any) => l.amount))]).toEqual([metric, lines.total]);
        if (entity) expect([basis, filter, metric, lines.total]).toEqual([basis, filter, metric, entity.figures[metric]]);
      }
    }
  });
  test("Detailseiten übernehmen Projektbudget und Vertragsmarge unverändert", async () => {
    const project = (await sys.owner.query("SELECT project_id FROM ctl_fact WHERE project_id IS NOT NULL LIMIT 1")).rows[0].project_id, contract = (await sys.owner.query("SELECT id FROM contract WHERE status = 'active' AND monthly_value > 0 LIMIT 1")).rows[0].id;
    const a = await get(`entities/project/${project}?${wide}`), b = await ok(owner.get(`${R}/projects/${project}/budget`));
    expect(a.budget.total).toEqual(b.total);
    const k = await get(`entities/contract/${contract}?${wide}`);
    expect(k.margin).toMatchObject({ revenue: expect.any(String), labour: expect.any(String), afterLabour: { cost: expect.any(String) } });
    await ok(owner.get(`${C}/entities/user/${p.userId}?${wide}`));
    expect((await owner.get(`${C}/entities/project/${randomUUID()}?${wide}`)).status).toBe(404);
  });
  test("Kostensatz: Satz der Person vor Rolle vor allgemein, je Tag; ohne Satz erscheint ein Hinweis statt null Euro ohne Grund", async () => {
    const [q1] = (await sys.owner.query("INSERT INTO qualification (tenant_id, name) VALUES ($1, 'Leitstand') RETURNING id", [p.tenantId])).rows;
    const user = (await sys.owner.query("SELECT user_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'vertrieb@nordlicht.example'")).rows[0].user_id;
    await sys.owner.query("INSERT INTO user_qualification (tenant_id, user_id, qualification_id) VALUES ($1,$2,$3)", [p.tenantId, user, q1.id]);
    const role = await owner.call("POST", `${O}/InternalRates`, { QualificationID: q1.id, Rate: "80", ValidFrom: ago(100) });
    expect(role.status, JSON.stringify(role.body)).toBe(201);
    const own = await owner.call("POST", `${O}/InternalRates`, { UserID: user, Rate: "95.5", ValidFrom: ago(50) });
    expect(own.status).toBe(201);
    const rate = async (day: string) => (await sys.owner.query("SELECT rate FROM internal_rate_span WHERE user_id = $1 AND daterange(valid_from, valid_to, '[]') @> $2::date", [user, day])).rows.map((r) => r.rate);
    expect([await rate(ago(200)), await rate(ago(80)), await rate(ago(10))]).toEqual([["52.0000"], ["80.0000"], ["95.5000"]]);
    expect((await owner.call("POST", `${O}/InternalRates`, { UserID: user, QualificationID: q1.id, Rate: "1", ValidFrom: today })).status).toBeGreaterThanOrEqual(400);
    expect(await rate("1990-01-01")).toEqual([]);
  });
});

describe("Eingangsrechnung und Kostenaufteilung", () => {
  const facts = async (invoiceId: string) => (await sys.db.asPrincipal(p, (c) => c.query("SELECT measure, amount::text, partner_id, project_id FROM ctl_fact WHERE doc_type = 'supplier_invoice' AND doc_id = $1 ORDER BY ctl_fact.amount", [invoiceId]))).rows;
  const post = (url: string, body: object = {}, who = owner, headers: Record<string, string> = any) => who.call("POST", `${R}/${url}`, body, headers);
  const view = (id: string, who = owner) => ok(who.get(`${R}/supplier-invoices/${id}`));
  const line = (name: string, netAmount: string, more: object = {}) => ({ name, quantity: "1", unitPrice: netAmount, netAmount, taxRate: "19", ...more });
  const body = (number: string, stocked: string) => ({ supplierId: hoster, supplierNumber: number, invoiceDate: ago(3), receivedOn: ago(2), netTotal: "350.00", taxTotal: "66.50", grossTotal: "416.50",
    items: [line("Rechenzentrum", "100.00"), line("Beratung", "200.00"), line("Ware", "50.00", { category: "goods", productId: stocked })] });

  test("Entwurf an der Rechnung, Freigabe beider, Rest zählt weiter, Lagerware nie, Rücknahme", async () => {
    const stocked = (await sys.owner.query("SELECT id FROM product WHERE stocked AND tenant_id = $1 LIMIT 1", [p.tenantId])).rows[0].id as string;
    const { id } = await ok(post("supplier-invoices", body("AUFTEILUNG-1", stocked)), 201);
    const [host, advice, goods] = (await view(id)).costs as any[];
    expect([host.state, advice.state, goods.state]).toEqual(["none", "none", "stock"]);
    const split = (itemId: string, amount?: string, who = owner) => post("cost-allocations", { itemId, method: "count", basis: "Nutzung", lines: [{ partnerId: bakery }], ...(amount ? { amount } : {}) }, who);
    expect((await split(goods.itemId)).body.error.code).toBe("ALLOCATION_STOCKED");
    expect((await split(host.itemId, undefined, tech)).status).toBe(403);
    expect((await tech.get(`${R}/supplier-invoices/${id}`)).status).toBe(403);
    expect((await sued.get(`${R}/supplier-invoices/${id}`)).status).toBe(404);
    const draft = await ok(split(host.itemId, "60.00"), 201);
    const before = await view(id);
    expect(before.costs[0]).toMatchObject({ state: "draft", cost: "100.00", allocated: "0.00", drafted: "60.00", open: "100.00", drafts: [{ id: draft.id, total: "60.00" }] });
    // Entwürfe blockieren eine Änderung der Rechnung und gelten nicht vor ihrer Freigabe
    expect((await owner.call("PUT", `${R}/supplier-invoices/${id}`, body("AUFTEILUNG-1", stocked), any)).body.error.code).toBe("ALLOCATION_DRAFT");
    expect((await post(`cost-allocations/${draft.id}/approve`)).body.error.code).toBe("ALLOCATION_MISMATCH");
    expect(await facts(id)).toEqual([]);
    await ok(post(`supplier-invoices/${id}/approve`, { note: "geprüft" }));
    expect(await facts(id)).toMatchObject([{ measure: "overhead", amount: "100.00" }, { measure: "overhead", amount: "200.00" }]);
    await ok(post(`cost-allocations/${draft.id}/approve`, {}, owner, tag(before.costs[0].drafts[0].version)), 204);
    expect((await view(id)).costs[0]).toMatchObject({ state: "partial", allocated: "60.00", open: "40.00", drafts: [] });
    expect(await facts(id)).toMatchObject([{ measure: "overhead", amount: "40.00" }, { measure: "external", amount: "60.00", partner_id: bakery }, { measure: "overhead", amount: "200.00" }]);
    const rest = await ok(split(host.itemId), 201);
    await ok(post(`cost-allocations/${rest.id}/approve`), 204);
    expect((await view(id)).costs[0].state).toBe("done");
    expect(await facts(id)).toMatchObject([{ measure: "external", amount: "40.00" }, { measure: "external", amount: "60.00" }, { measure: "overhead", amount: "200.00" }]);
    await ok(post(`cost-allocations/${rest.id}/reverse`, { reason: "Falscher Kunde" }), 204);
    expect(await facts(id)).toMatchObject([{ amount: "40.00", measure: "overhead" }, { amount: "60.00" }, { amount: "200.00" }]);
    const list = (await ok(owner.get(`${R}/cost-allocations/items?q=AUFTEILUNG-1`))).value as any[];
    expect(list.map((x) => x.name).sort()).toEqual(["Beratung", "Rechenzentrum"]);
    await clean();
  });
  test("Zurückweisen verwirft die Entwürfe", async () => {
    const stocked = (await sys.owner.query("SELECT id FROM product WHERE stocked AND tenant_id = $1 LIMIT 1", [p.tenantId])).rows[0].id as string;
    const { id } = await ok(post("supplier-invoices", body("AUFTEILUNG-2", stocked)), 201), item = (await view(id)).costs[0].itemId;
    const draft = await ok(post("cost-allocations", { itemId: item, method: "count", basis: "Nutzung", lines: [{ partnerId: bakery }] }), 201);
    await ok(post(`supplier-invoices/${id}/reject`, { note: "Nicht bestellt" }));
    expect((await view(id)).costs).toEqual([]);
    expect((await sys.owner.query("SELECT 1 FROM cost_allocation WHERE id = $1", [draft.id])).rowCount).toBe(0);
  });
});

describe("Rechte", () => {
  test("Kunden, Technik und Vertrieb sehen nichts; Fremdmandant sieht nur Eigenes", async () => {
    const urls = [`cockpit?${wide}`, `lines?${wide}&metric=revenue`, `utilisation?${wide}`, "recurring", "cashflow", "unbilled", `reconciliation?${wide}`, "options", "plans", "reports", "catalog", "recipients", "monthly.pdf?month=2026-01", `entities/partner/${bakery}?${wide}`];
    for (const who of [mara, tech, seller]) for (const url of urls) expect([url, (await who.get(`${C}/${url}`)).status]).toEqual([url, 403]);
    expect((await sued.get(`${C}/entities/partner/${bakery}?${wide}`)).status).toBe(404);
    expect((await get(`cockpit?${wide}`, sued)).figures.revenue).toBe("0.00");
    expect((await get(`lines?${wide}&metric=revenue&partnerId=${bakery}`, sued)).count).toBe(0);
    // Auch ohne Rechteprüfung der Anwendung bleibt die Faktensicht für Kunden ohne Kosten
    await sys.db.asPrincipal({ ...p, userId: randomUUID(), partnerId: bakery }, async (c) => {
      expect((await c.query("SELECT DISTINCT measure FROM ctl_fact WHERE measure NOT IN ('revenue', 'advance') OR partner_id <> $1", [bakery])).rows).toEqual([]);
      for (const t of ["ctl_settings", "ctl_plan", "ctl_plan_value", "ctl_recurring_cost", "ctl_report", "ctl_report_schedule", "ctl_report_file"]) expect([t, (await c.query(`SELECT 1 FROM ${t}`)).rowCount]).toEqual([t, 0]);
    });
  });
  test("Kosten und Namen einzelner Personen verlangen eigene Rechte", async () => {
    // Buchhaltung: Sätze ja, Personen nein
    expect((await books.get(`${C}/lines?${wide}&metric=hours&userId=${p.userId}`)).status).toBe(403);
    expect((await books.get(`${C}/entities/user/${p.userId}?${wide}`)).status).toBe(403);
    expect((await books.call("POST", `${C}/reports/run`, { preset: "year", group: ["user"], metrics: ["hours"] })).status).toBe(403);
    expect((await get(`utilisation?${wide}`, books)).people).toBeNull();
    expect((await get("options", books)).people).toEqual([]);
    const lines = await get(`lines?${wide}&metric=labour`, books);
    expect(lines.value.every((l: any) => l.person === null && l.label === "")).toBe(true);
    // Nur controlling.read: Zeiten erscheinen je Beleg zusammengefasst, die Summe bleibt gleich
    await sys.owner.query("UPDATE role SET permissions = array_append(permissions, 'controlling.read') WHERE tenant_id = $1 AND key = 'sales'", [p.tenantId]);
    const plain = await sys.login("vertrieb@nordlicht.example"), grouped = await get(`lines?${wide}&metric=labour`, plain);
    expect(grouped.total).toBe(lines.total);
    expect(grouped.count).toBeLessThan(lines.count);
    expect((await plain.get(`${O}/InternalRates`)).status).toBe(403);
    expect((await plain.call("PATCH", `${C}/settings`, { weeks: 8 }, any)).status).toBe(403);
    expect((await plain.call("POST", `${C}/plans`, { year: 2030, name: "x" })).status).toBe(403);
    await sys.owner.query("UPDATE role SET permissions = array_remove(permissions, 'controlling.read') WHERE tenant_id = $1 AND key = 'sales'", [p.tenantId]);
  });
});

describe("Pläne", () => {
  test("Entwurf, Freigabe, neue Fassung; freigegebene Werte sind auch in der Datenbank fest", async () => {
    const { id } = await ok(books.call("POST", `${C}/plans`, { year: 2024, name: "Plan" }), 201), month = (metric: string, amount: string, m = 3, costCenterId: string | null = null) => ({ month: m, metric, costCenterId, amount });
    const center = (await owner.get(`${O}/CostCenters?$top=1`)).body.value[0].ID;
    const body = { name: "Plan 2024", values: [month("revenue", "1000"), month("material", "200.50"), month("labour", "300"), month("overhead", "80", 3, center)] };
    expect((await books.call("PUT", `${C}/plans/${id}`, body)).status).toBe(428);
    let plan = await get(`plans/${id}`);
    expect((await books.call("PUT", `${C}/plans/${id}`, body, { "if-match": 'W/"99"' })).status).toBe(412);
    await ok(books.call("PUT", `${C}/plans/${id}`, body, { "if-match": plan.etag }), 204);
    expect((await get("cockpit?from=2024-03-01&to=2024-03-31")).plan).toBeNull();
    plan = await get(`plans/${id}`);
    await ok(books.call("POST", `${C}/plans/${id}/activate`, {}, { "if-match": plan.etag }), 204);
    expect((await get("cockpit?from=2024-03-01&to=2024-03-31")).plan.figures).toEqual({ revenue: "1000.00", material: "200.50", external: "0.00", labour: "300.00", overhead: "80.00", labour_internal: "0.00", gross_profit: "799.50", contribution: "499.50" });
    expect((await get("cockpit?from=2024-03-01&to=2024-03-30")).plan).toBeNull();
    plan = await get(`plans/${id}`);
    expect((await books.call("PUT", `${C}/plans/${id}`, body, { "if-match": plan.etag })).body.error.code).toBe("CTL_PLAN_FINAL");
    expect((await books.call("DELETE", `${C}/plans/${id}`, undefined, any)).body.error.code).toBe("CTL_PLAN_FINAL");
    await expect(sys.db.asPrincipal(p, (c) => c.query("UPDATE ctl_plan_value SET amount = 1 WHERE plan_id = $1", [id]))).rejects.toMatchObject({ code: "NX211" });
    const next = await ok(books.call("POST", `${C}/plans`, { year: 2024, name: "Zweite Fassung", copyFrom: id }), 201);
    expect(next.revision).toBe(2);
    expect((await get(`plans/${next.id}`)).values).toHaveLength(4);
    await ok(books.call("POST", `${C}/plans/${next.id}/activate`, {}, any), 204);
    expect((await get(`plans/${id}`)).status).toBe("archived");
    const drop = await ok(books.call("POST", `${C}/plans`, { year: 2024, name: "Weg", copyFrom: id }), 201);
    await ok(books.call("DELETE", `${C}/plans/${drop.id}`, undefined, any), 204);
  });
});

describe("Vorschau", () => {
  test("Cashflow: offene Posten wie in den Finanzen, Annahmen änderbar, wiederkehrende Kosten zählen", async () => {
    const patch = (body: object) => ok(books.call("PATCH", `${C}/settings`, body, any), 204);
    expect((await books.call("PATCH", `${C}/settings`, { delayDays: 3 })).status).toBe(428);
    expect((await books.call("PATCH", `${C}/settings`, { openingBalance: "5" }, any)).status).toBe(422);
    await patch({ delayDays: 0, oldPercent: "100", weeks: 26, openingBalance: "1000", openingOn: today });
    const x = await get("cashflow"), firm = (sign: number) => sumOf(x.lines.filter((l: any) => ["receivable", "receivable_old", "payable"].includes(l.source) && Math.sign(Number(l.amount)) === sign).map((l: any) => l.amount));
    const until = addDays(x.weeks.at(-1).week, 6);
    const open = async (side: string) => (await sys.owner.query("SELECT coalesce(sum(open_amount), 0)::numeric(14,2) AS v FROM open_item WHERE tenant_id = $1 AND side = $2 AND NOT payment_blocked AND due_on <= $3", [p.tenantId, side, until])).rows[0].v;
    expect(subtract(firm(1), "0")).toBe(await open("receivable"));
    expect(subtract("0", firm(-1))).toBe(await open("payable"));
    expect(x.weeks.at(-1).balance).toBe(sumOf(["1000", ...x.lines.map((l: any) => l.amount)]));
    const rent = x.lines.filter((l: any) => l.label === "Büromiete");
    expect(rent.length).toBeGreaterThanOrEqual(5);
    expect(rent.every((l: any) => l.amount === "-1190.00" && l.certainty === "planned")).toBe(true);
    // Skeptischer rechnen: weniger aus Altforderungen, Abzug wird ausgewiesen
    await patch({ oldPercent: "0" });
    const y = await get("cashflow");
    expect(y.lines.some((l: any) => l.source === "receivable_old")).toBe(false);
    expect((await books.call("POST", `${O}/RecurringCosts`, { Name: "Falsch", Amount: "0", FirstOn: today })).status).toBe(422);
    expect((await books.call("POST", `${O}/RecurringCosts`, { Name: "Falsch", Amount: "5", IntervalMonths: 5, FirstOn: today })).status).toBe(422);
  });
  test("Wiederkehrender Umsatz entspricht den Vertragswerten; Bewegungen gehen auf", async () => {
    const r = await get("recurring?months=24"), sum = (await sys.owner.query("SELECT coalesce(sum(monthly_value), 0)::numeric(14,2) AS v FROM contract WHERE tenant_id = $1 AND status NOT IN ('draft', 'cancelled', 'ended') AND start_date <= $2", [p.tenantId, today])).rows[0].v;
    expect(r.mrr).toBe(sum);
    expect(Number(r.mrr)).toBeGreaterThan(0);
    r.months.forEach((m: any, i: number) => { expect(sumOf([m.start, m.new, m.expansion, m.contraction, m.churn])).toBe(m.end); if (i) expect(m.start).toBe(r.months[i - 1].end); });
  });
  test("Auslastung: Kapazität aus Arbeitszeit, Abwesenheit senkt sie", async () => {
    const from = `${addMonths(today, -2).slice(0, 7)}-01`, to = monthEnd(from), url = `utilisation?from=${from}&to=${to}&compare=previous`, a = await get(url);
    expect(a.people.length).toBe(a.count);
    expect(a.people.reduce((s: number, u: any) => s + u.capacity, 0)).toBe(a.team.capacity);
    const one = a.people.find((u: any) => u.capacity > 0);
    await sys.owner.query("INSERT INTO absence (tenant_id, user_id, first_day, last_day) VALUES ($1,$2,$3,$4)", [p.tenantId, one.id, from, to]);
    expect((await get(url)).people.find((u: any) => u.id === one.id).capacity).toBe(0);
  });
  test("Nicht fakturiert: Fakturavorrat stimmt mit den offenen Leistungen überein", async () => {
    await billable(office, { unitPrice: "12.34" });
    const x = await get("unbilled"), v = (await sys.owner.query("SELECT sum(net_amount) FILTER (WHERE status = 'open')::numeric(14,2) AS o FROM billable_item WHERE tenant_id = $1", [p.tenantId])).rows[0].o;
    expect(x.total.open).toBe(v);
  });
});

/** Einziger Zweck: eigenes XLSX wieder lesen */
function unzip(b: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  for (let at = b.indexOf("PK\u0001\u0002"); at >= 0; at = b.indexOf("PK\u0001\u0002", at + 4)) {
    const method = b.readUInt16LE(at + 10), size = b.readUInt32LE(at + 20), len = b.readUInt16LE(at + 28), local = b.readUInt32LE(at + 42), start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28), raw = b.subarray(start, start + size);
    out[b.toString("utf8", at + 46, at + 46 + len)] = (method ? inflateRawSync(raw) : raw).toString("utf8");
  }
  return out;
}
describe("Berichte", () => {
  const definition = { preset: "last_12", group: ["partner"], metrics: ["revenue", "contribution", "contribution_percent", "hours"], compare: "year", basis: "booking", sort: "revenue" };
  test("Vergleich, Summe und Export; Formeln in Namen werden entschärft, negative Zahlen bleiben Zahlen", async () => {
    const evil = (await ok(owner.call("POST", `${O}/BusinessPartners`, { Name: '=HYPERLINK("http://x.example";"Klick")', IsCustomer: true, Sites: [{ Name: "Sitz", Street: "Weg 1", PostalCode: "10115", City: "Berlin", FederalState: "DE-BE", Country: "DE", IsPrimary: true, IsBilling: true }] }), 201)).ID;
    await issued(evil, [{ unitPrice: "50" }]);
    const bad = await ok(sys.db.asPrincipal(p, async (c) => ({ status: 200, body: await createSupplierInvoice(c, p, { supplierId: hoster, supplierNumber: "CTL-1", invoiceDate: ago(3), receivedOn: ago(3), netTotal: "80", taxTotal: "0", grossTotal: "80", channel: "manual", items: [{ name: "Lizenz", quantity: "1", unitPrice: "80", netAmount: "80", taxRate: "19", serviceFrom: ago(3), serviceTo: ago(3) }] }) })));
    await sys.owner.query("UPDATE supplier_invoice SET status = 'approved' WHERE id = $1", [bad.id]);
    const r = await ok(owner.call("POST", `${C}/reports/run`, definition));
    expect(sumOf(r.rows.map((x: any) => x.figures.revenue))).toBe(r.total.figures.revenue);
    const file = async (format: string, d: object = definition) => owner.raw("GET", `${C}/reports/export?format=${format}&name=Test&definition=${encodeURIComponent(JSON.stringify(d))}`);
    const csv = (await file("csv")).rawPayload.toString("utf8");
    expect(csv.startsWith("\ufeff")).toBe(true);
    expect(csv).toContain(`"'=HYPERLINK(""http://x.example"";""Klick"")"`);
    const cost = (await file("csv", { preset: "last_12", group: ["partner"], metrics: ["contribution", "overhead", "revenue"], sort: "contribution" })).rawPayload.toString("utf8");
    expect(cost).toMatch(/;\d+,\d\d/);
    expect(cost).not.toMatch(/;'-?\d/);
    const x = await file("xlsx"), parts = unzip(x.rawPayload);
    expect(x.headers["content-type"]).toContain("spreadsheetml");
    expect(Object.keys(parts)).toHaveLength(6);
    expect(parts["xl/worksheets/sheet1.xml"]).toContain('<is><t xml:space="preserve">=HYPERLINK(&quot;');
    expect(parts["xl/worksheets/sheet1.xml"]).not.toContain("<f>");
    expect(parts["xl/worksheets/sheet1.xml"]).toContain(`<v>${r.total.figures.revenue}</v>`);
    for (const pdf of [await file("pdf"), await owner.raw("GET", `${C}/monthly.pdf?month=${today.slice(0, 7)}`)]) { expect(pdf.statusCode).toBe(200); expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-"); }
    for (const d of ["{", '{"metrics":["x"]}', "[]"]) expect((await owner.raw("GET", `${C}/reports/export?format=csv&definition=${encodeURIComponent(d)}`)).statusCode).toBe(422);
  });
  test("Gespeichert und geteilt: nur Eigene ändern, fehlende Rechte blenden aus, Zeitplan nur an Berechtigte", async () => {
    const { id } = await ok(owner.call("POST", `${C}/reports`, { name: "Personenstunden", kind: "table", definition: { preset: "month", group: ["user"], metrics: ["hours"] }, shared: true }), 201);
    const list = async (who: TestClient) => (await get("reports", who)).value as any[];
    expect((await list(books)).some((r) => r.id === id)).toBe(false);
    const own = await ok(books.call("POST", `${C}/reports`, { name: "Kunden", kind: "table", definition: { preset: "month", group: ["partner"], metrics: ["revenue"] }, shared: false }), 201);
    expect((await list(owner)).some((r) => r.id === own.id)).toBe(false);
    const etag = async () => ({ "if-match": (await list(books)).find((r) => r.id === own.id).etag });
    const schedule = { frequency: "weekly", day: new Date(`${today}T00:00:00Z`).getUTCDay() || 7, format: "csv", active: true, recipients: [p.userId] };
    expect((await books.call("PUT", `${C}/reports/${own.id}/schedule`, schedule, await etag())).body.error.code).toBe("CTL_SCHEDULE_SHARED");
    const body = { name: "Kunden", kind: "table", definition: { preset: "month", group: ["partner"], metrics: ["revenue"] }, shared: true };
    expect((await books.call("PUT", `${C}/reports/${own.id}`, body)).status).toBe(428);
    await ok(books.call("PUT", `${C}/reports/${own.id}`, body, await etag()), 204);
    expect((await owner.call("PUT", `${C}/reports/${own.id}`, body, any)).status).toBe(403);
    const user = async (mail: string) => (await sys.owner.query("SELECT id FROM app_user WHERE email = $1", [mail])).rows[0].id;
    for (const mail of ["technik@nordlicht.example", "mara@lindental.example", "inhaber@suedwind.example"])
      expect([mail, (await books.call("PUT", `${C}/reports/${own.id}/schedule`, { ...schedule, recipients: [await user(mail)] }, any)).body.error.code]).toEqual([mail, "CTL_RECIPIENT"]);
    const books1 = await user("buchhaltung@nordlicht.example");
    await ok(books.call("PUT", `${C}/reports/${own.id}/schedule`, { ...schedule, recipients: [p.userId, books1] }, await etag()), 204);
    expect((await books.call("PUT", `${C}/reports/${own.id}`, { ...body, shared: false }, any)).body.error.code).toBe("CTL_SCHEDULE_SHARED");
    // Fällig: genau eine Datei je Person, auch bei wiederholter Planung; wer das Recht verliert, erhält nichts
    const run = async () => { await sys.db.pool.query("SELECT schedule_controlling_jobs()"); await sys.worker.drain(); };
    await sys.owner.query("UPDATE mail_settings SET mode = 'record', bound_origin = 'http://localhost:3000', from_address = 'service@nordlicht.example' WHERE tenant_id = $1", [p.tenantId]);
    await sys.owner.query("UPDATE ctl_report_schedule SET active_from = $1", [ago(8)]);
    await sys.owner.query("UPDATE role SET permissions = array_remove(permissions, 'controlling.read') WHERE tenant_id = $1 AND key = 'accounting'", [p.tenantId]);
    await run(); await run();
    await sys.owner.query("UPDATE role SET permissions = array_append(permissions, 'controlling.read') WHERE tenant_id = $1 AND key = 'accounting'", [p.tenantId]);
    expect((await sys.owner.query("SELECT status, last_error FROM job WHERE kind = 'controlling.report' AND status <> 'done'")).rows).toEqual([]);
    const files = (await sys.owner.query("SELECT id, user_id FROM ctl_report_file WHERE report_id = $1", [own.id])).rows;
    expect(files.map((f) => f.user_id)).toEqual([p.userId]);
    expect((await owner.raw("GET", `${C}/report-files/${files[0].id}`)).statusCode).toBe(200);
    expect((await books.raw("GET", `${C}/report-files/${files[0].id}`)).statusCode).toBe(404);
    const note = (await sys.owner.query("SELECT data FROM notification WHERE event = 'report_ready'")).rows;
    expect(note).toEqual([{ data: { title: "Kunden", fileId: files[0].id, route: "controlling/reports" } }]);
    // Die Mail trägt nur Name, Termin und Link, nie Zahlen oder den Bericht selbst
    const mails = (await sys.owner.query("SELECT recipient, body, status FROM mail_outbound WHERE template = 'staff_report'")).rows;
    expect(mails).toEqual([{ recipient: "inhaber@nordlicht.example", status: "recorded", body: expect.stringContaining("/#/controlling/reports") }]);
    expect(mails[0].body).not.toMatch(/\d+,\d\d/);
    await ok(books.call("DELETE", `${C}/reports/${own.id}`, undefined, any), 204);
  });
});
