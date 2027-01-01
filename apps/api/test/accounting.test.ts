import { addDays, addMonths, localDay } from "@nexora/domain";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Principal } from "../src/db.ts";
import { createSupplierInvoice } from "../src/modules/erp.ts";
import { startTestSystem, type TestClient } from "./harness.ts";

let sys: Awaited<ReturnType<typeof startTestSystem>>;
let owner: TestClient, accounting: TestClient, technician: TestClient, other: TestClient, customer: TestClient, p: Principal, hoster: string;
const today = localDay(Date.now(), "Europe/Berlin"), F = "/api/v1/finance", L = `${F}/ledger`, A = `${F}/fixed-assets`;
const month = `${today.slice(0, 7)}-01`, from = addMonths(month, -6), all = `from=${from}&to=${today}`;
const etag = (x: { version: number }) => ({ "if-match": `W/"${x.version}"` });
const code = (r: { body: { error: { code: string; details?: { code: string; target: string }[] } } }) => r.body.error.details?.[0]?.code ?? r.body.error.code;
type Account = { id: string; version: number; number: string; role: string; reportGroup: string; closing: string };
const accounts = async () => (await accounting.get(`${L}/accounts?${all}`)).body.value as Account[];
const account = async (number: string) => (await accounts()).find((a) => a.number === number)!;
const entry = (lines: object[], more: object = {}) => accounting.call("POST", `${L}/journal`, { postedOn: today, text: "Test", lines, ...more });
let n = 0;
async function purchase(net: string, tax: string, gross: string, approve = true, name = "Hosting") {
  const { id } = await sys.db.asPrincipal(p, (c) => createSupplierInvoice(c, p, { supplierId: hoster, supplierNumber: `T-${++n}`, invoiceDate: today, receivedOn: today, netTotal: net, taxTotal: tax, grossTotal: gross, channel: "manual", items: [{ name, quantity: "1", unitPrice: net, netAmount: net, taxRate: "19" }] }));
  if (approve) { await sys.db.asPrincipal(p, (c) => c.query("UPDATE supplier_invoice SET status = 'approved' WHERE id = $1", [id])); await sys.worker.drain(); }
  return id;
}

beforeAll(async () => {
  sys = await startTestSystem();
  [owner, accounting, technician, other, customer] = await Promise.all(["inhaber@nordlicht.example", "buchhaltung@nordlicht.example", "technik@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
  const m = (await sys.owner.query("SELECT m.tenant_id, m.user_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@nordlicht.example'")).rows[0];
  p = { tenantId: m.tenant_id, userId: m.user_id, partnerId: null } as unknown as Principal;
  hoster = (await sys.owner.query("SELECT id FROM business_partner WHERE name = 'Serverwerk Hosting GmbH'")).rows[0].id;
  await sys.worker.drain();
}, 60_000);
afterAll(() => sys.stop());

test("Ohne Buchführung: Anlagen lassen sich führen und abschreiben, gebucht wird nichts", async () => {
  expect(code(await accounting.get(`${L}/reports/result?${all}`))).toBe("LEDGER_OFF");
  const a = await accounting.call("POST", A, { name: "Besprechungstisch", purchasedOn: from, inServiceOn: from, cost: "600.00", method: "linear", months: 12 });
  expect(a.status, JSON.stringify(a.body)).toBe(201);
  expect(a.body).toMatchObject({ number: "3600001", bookValue: "600.00", depreciated: "0.00" });
  const run = await accounting.call("POST", `${A}/depreciation`, { month: addMonths(month, -5).slice(0, 7) });
  expect(run.body).toMatchObject({ count: 1, total: "100.00", entryId: null });
});

describe("Mit Buchführung", () => {
  beforeAll(async () => {
    const s = (await accounting.get(`${F}/settings`)).body.settings;
    expect((await accounting.call("POST", `${L}/activate`, { chart: "SKR03", from }, etag(s))).status).toBe(204);
    await sys.worker.drain();
  });

  test("Kontenplan: Vorschläge, Auswertungszeile, Sperren", async () => {
    expect((await accounting.get(`${L}/accounts/suggestions`)).body.value).toEqual([]);
    const rent = await account("4210");
    expect(rent).toMatchObject({ reportGroup: "rooms", closing: "0.00" });
    expect(await accounting.call("PATCH", `${L}/accounts/${rent.id}`, { reportGroup: "cash" }, etag(rent))).toMatchObject({ status: 422 });
    expect((await accounting.call("PATCH", `${L}/accounts/${rent.id}`, { name: "Büromiete" })).status).toBe(428);
    expect((await accounting.call("PATCH", `${L}/accounts/${rent.id}`, { name: "Büromiete", costCenterRequired: true }, etag(rent))).status).toBe(204);
    expect((await accounting.call("PATCH", `${L}/accounts/${rent.id}`, { name: "Alt" }, etag(rent))).status).toBe(412);
    const bank = await account("1200");
    expect(code(await accounting.call("PATCH", `${L}/accounts/${bank.id}`, { active: false }, etag(bank)))).toBe("ACCOUNT_IN_USE");
    const own = await accounting.call("POST", `${L}/accounts`, { number: "4999", name: "Versuch", type: "expense", reportGroup: "marketing", taxKey: "input_19" });
    expect(own.status).toBe(201);
    const x = await account("4999");
    expect((await accounting.call("PATCH", `${L}/accounts/${x.id}`, { active: false }, etag(x))).status).toBe(204);
    expect(code(await entry([{ accountId: x.id, debit: "1.00", credit: "0" }, { accountId: bank.id, debit: "0", credit: "1.00" }]))).toBe("ACCOUNT_INACTIVE");
  });

  test("Mehrzeilige Buchung mit Steuerschlüssel, Kostenstelle und Vorschau; Kontoblatt führt den Saldo mit", async () => {
    const [ads, rent, bank, payable, input] = await Promise.all(["4600", "4210", "1200", "1600", "1576"].map(account)) as [Account, Account, Account, Account, Account];
    const center = (await sys.owner.query("SELECT id FROM cost_center WHERE tenant_id = $1 LIMIT 1", [p.tenantId])).rows[0]?.id ?? (await sys.owner.query("INSERT INTO cost_center (tenant_id, code, name) VALUES ($1,'T1','Test') RETURNING id", [p.tenantId])).rows[0].id;
    const lines = [{ accountId: ads.id, debit: "119.00", credit: "0", taxKey: "input_19" }, { accountId: rent.id, debit: "500.00", credit: "0", costCenterId: center }, { accountId: bank.id, debit: "0", credit: "619.00" }];
    expect(code(await entry([{ ...lines[1]!, costCenterId: null }, { accountId: bank.id, debit: "0", credit: "500.00" }]))).toBe("COST_CENTER_REQUIRED");
    expect(code(await entry([lines[1]!, { accountId: payable.id, debit: "0", credit: "500.00" }]))).toBe("PARTNER_REQUIRED");
    expect(code(await entry([{ accountId: bank.id, debit: "1.00", credit: "0", taxKey: "input_19" }, { accountId: bank.id, debit: "0", credit: "1.00" }]))).toBe("TAX_KEY_ACCOUNT");
    const preview = await accounting.call("POST", `${L}/journal/preview`, { postedOn: today, text: "x", lines: lines.slice(0, 2) });
    expect(preview.body).toMatchObject({ debit: "619.00", credit: "0.00", difference: "619.00", lines: [{ number: "4600", debit: "100.00" }, { number: "1576", debit: "19.00" }, { number: "4210", debit: "500.00" }] });
    const before = (await account("1576")).closing, made = await entry(lines, { document: "Beleg 7", documentDate: addDays(today, -3), note: "Werbung und Miete" });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const e = (await accounting.get(`${L}/journal/${made.body.id}`)).body;
    expect(e).toMatchObject({ source: "manual", total: "619.00", documentDate: addDays(today, -3), note: "Werbung und Miete", reversible: true, lines: [{ account: "4600", taxKey: "input_19", debit: "100.00" }, { account: "1576", debit: "19.00" }, { account: "4210" }, { account: "1200", credit: "619.00" }] });
    expect(Number((await account("1576")).closing) - Number(before)).toBeCloseTo(19);
    const sheet = (await accounting.get(`${L}/accounts/${ads.id}/statement?${all}`)).body;
    expect(sheet).toMatchObject({ opening: "0.00", closing: "100.00", value: [{ counter: "1200", document: "Beleg 7", balance: "100.00" }], months: [{ debit: "100.00" }] });
    const csv = (await accounting.raw("GET", `${L}/accounts/${ads.id}/statement?${all}&format=csv`)).rawPayload.toString("utf8");
    expect(csv).toContain("100,00");
    expect((await accounting.raw("GET", `${L}/accounts/${ads.id}/statement?${all}&format=xlsx`)).rawPayload.subarray(0, 2).toString()).toBe("PK");
    expect(input.role).toBe("input_19");
  });

  test("Personenkonto stimmt mit den offenen Posten des Partners überein", async () => {
    const receivable = await account("1400"), sheet = (await accounting.get(`${L}/accounts/${receivable.id}/statement?${all}`)).body;
    expect(sheet.partners.length).toBeGreaterThan(0);
    for (const b of sheet.partners as { id: string; balance: string }[]) {
      expect((await sys.owner.query("SELECT sum(open_amount)::text AS n FROM open_item WHERE side = 'receivable' AND partner_id = $1", [b.id])).rows[0].n).toBe(b.balance);
      expect((await accounting.get(`${L}/accounts/${receivable.id}/statement?${all}&partnerId=${b.id}`)).body.closing).toBe(b.balance);
    }
  });

  test("Kontierung: Vorgabe je Lieferant, eigene Angabe, nach der Freigabe Storno und Neubuchung", async () => {
    const [software, telephone, collective] = await Promise.all(["4806", "4920", "4900"].map(account)) as [Account, Account, Account];
    const id = await purchase("100.00", "19.00", "119.00", false), url = `${F}/supplier-invoices/${id}/accounts`;
    let x = (await accounting.get(url)).body;
    expect(x.items).toMatchObject([{ origin: "collective", account: "4900" }]);
    const supplier = (await accounting.get(`${L}/defaults`)).body.suppliers.find((s: { id: string }) => s.id === hoster);
    expect((await accounting.call("PUT", `${L}/defaults/supplier/${hoster}`, { accountId: software.id }, etag(supplier))).status).toBe(204);
    x = (await accounting.get(url)).body;
    expect(x.items).toMatchObject([{ origin: "supplier", account: "4806" }]);
    await sys.db.asPrincipal(p, (c) => c.query("UPDATE supplier_invoice SET status = 'approved' WHERE id = $1", [id]));
    await sys.worker.drain();
    const booked = async () => (await sys.owner.query("SELECT a.number, sum(l.debit - l.credit)::text AS n FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id JOIN ledger_account a ON a.id = l.account_id WHERE coalesce((SELECT o.source_id FROM journal_entry o WHERE o.id = e.reverses_id), e.source_id) = $1 GROUP BY a.number HAVING sum(l.debit - l.credit) <> 0 ORDER BY a.number", [id])).rows.map((r) => [r.number, r.n]);
    expect(await booked()).toEqual([["1576", "19.00"], ["1600", "-119.00"], ["4806", "100.00"]]);
    x = (await accounting.get(url)).body;
    expect((await accounting.call("PUT", url, { items: [{ id: x.items[0].id, accountId: telephone.id }] })).status).toBe(428);
    const changed = await accounting.call("PUT", url, { items: [{ id: x.items[0].id, accountId: telephone.id }] }, etag(x));
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.entries.map((e: { reversed: boolean }) => e.reversed)).toEqual([true, false]);
    expect(await booked()).toEqual([["1576", "19.00"], ["1600", "-119.00"], ["4920", "100.00"]]);
    expect((await accounting.call("PUT", url, { items: [{ id: x.items[0].id, accountId: null }] }, etag(x))).status).toBe(412);
    // Zurück auf die Vorgabe
    const back = await accounting.call("PUT", url, { items: [{ id: x.items[0].id, accountId: null }] }, etag(changed.body));
    expect(back.body.items).toMatchObject([{ origin: "supplier" }]);
    expect(await booked()).toEqual([["1576", "19.00"], ["1600", "-119.00"], ["4806", "100.00"]]);
    expect(collective.role).toBe("purchase");
    // Ändert der Einkauf die Rechnung, bleibt die Kontierung gleicher Positionen erhalten
    const open = await purchase("50.00", "9.50", "59.50", false, "Leitung"), y = (await accounting.get(`${F}/supplier-invoices/${open}/accounts`)).body;
    await accounting.call("PUT", `${F}/supplier-invoices/${open}/accounts`, { items: [{ id: y.items[0].id, accountId: telephone.id }] }, etag(y));
    const v = (await owner.get(`/api/v1/supplier-invoices/${open}`)).body;
    const put = await owner.call("PUT", `/api/v1/supplier-invoices/${open}`, { supplierId: hoster, supplierNumber: v.supplierNumber, invoiceDate: today, receivedOn: today, netTotal: "60.00", taxTotal: "11.40", grossTotal: "71.40", items: [{ name: "Leitung", quantity: "1", unitPrice: "60", netAmount: "60.00", taxRate: "19" }] }, etag(v));
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect((await accounting.get(`${F}/supplier-invoices/${open}/accounts`)).body.items).toMatchObject([{ origin: "item", account: "4920" }]);
  });

  test("Wiederkehrende Buchung: jeder Termin genau einmal, nie von selbst", async () => {
    const [rent, bank] = await Promise.all(["4240", "1200"].map(account)) as [Account, Account], startOn = addMonths(month, -1);
    const body = { name: "Strom Abschlag", text: "Abschlag Strom", intervalMonths: 1, startOn, lines: [{ accountId: rent.id, debit: "238.00", credit: "0", taxKey: "input_19" }, { accountId: bank.id, debit: "0", credit: "238.00" }] };
    expect((await accounting.call("POST", `${L}/templates`, { ...body, startOn: null })).status).toBe(422);
    const t = (await accounting.call("POST", `${L}/templates`, body)).body;
    expect(t).toMatchObject({ nextOn: startOn, due: true });
    const one = await accounting.call("POST", `${L}/templates/${t.id}/post`, undefined, etag(t));
    expect(one.body.template).toMatchObject({ runs: 1, nextOn: month, due: true });
    expect((await accounting.call("POST", `${L}/templates/${t.id}/post`, undefined, etag(t))).status).toBe(412);
    const two = await accounting.call("POST", `${L}/templates/${t.id}/post`, undefined, etag(one.body.template));
    expect(two.status).toBe(201);
    expect(code(await accounting.call("POST", `${L}/templates/${t.id}/post`, undefined, etag(two.body.template)))).toBe("POSTING_NOT_DUE");
    expect((await account("4240")).closing).toBe("400.00");
    expect((await accounting.call("DELETE", `${L}/templates/${t.id}`, undefined, etag(two.body.template))).status).toBe(204);
    expect((await accounting.get(`${L}/journal/${two.body.id}`)).body).toMatchObject({ source: "manual", sourceLabel: null });
  });

  test("Auswertungen: Ergebnis und Vermögen gehen auf, Vergleich und Monate stimmen mit der Summe überein", async () => {
    const r = (await accounting.get(`${L}/reports/result?${all}&compare=months`)).body, revenue = r.rows[0].values as string[];
    expect(r.columns.at(-1).key).toBe("total");
    expect(revenue.slice(0, -1).reduce((a, v) => a + Math.round(Number(v) * 100), 0)).toBe(Math.round(Number(revenue.at(-1)) * 100));
    const b = (await accounting.get(`${L}/reports/balance?day=${today}`)).body;
    expect(b.assetTotal).toEqual(b.liabilityTotal);
    expect(b.liabilities.at(-1)).toMatchObject({ key: "current_result", values: [r.rows.at(-1).values.at(-1), from.slice(0, 4) === today.slice(0, 4) ? "0.00" : expect.any(String)] });
    for (const compare of ["none", "previous", "year"]) expect((await accounting.get(`${L}/reports/result?${all}&compare=${compare}`)).status).toBe(200);
    expect((await accounting.raw("GET", `${L}/reports/result?${all}&format=csv`)).rawPayload.toString("utf8")).toContain("Vorläufiges Ergebnis");
    expect((await accounting.raw("GET", `${L}/reports/balance?day=${today}&format=xlsx`)).rawPayload.subarray(0, 2).toString()).toBe("PK");
  });

  test("Umsatzsteuer: Zahlen folgen den Steuerkonten; spätere Änderung nach der Abgabe fällt auf", async () => {
    const to = addDays(addMonths(month, 1), -1), url = `${L}/vat?from=${month}&to=${to}`, v = (await accounting.get(url)).body;
    const tax = (await sys.owner.query("SELECT coalesce(sum(l.credit - l.debit), 0)::text AS n FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id JOIN ledger_account a ON a.id = l.account_id WHERE a.role IN ('tax_19','tax_7','input_19','input_7') AND e.posted_on BETWEEN $1 AND $2", [month, to])).rows[0].n;
    expect(Number(v.payable)).toBeCloseTo(Number(tax));
    expect((await accounting.call("POST", `${L}/vat/returns`, { from: month, to: addDays(to, -1), submittedOn: today, payable: v.payable })).status).toBe(422);
    expect((await accounting.call("POST", `${L}/vat/returns`, { from: month, to, submittedOn: today, payable: v.payable, reference: "Kanzlei" })).status).toBe(201);
    expect((await accounting.get(url)).body).toMatchObject({ change: "0.00", returns: [{ reference: "Kanzlei" }] });
    const [ads, bank] = await Promise.all(["4600", "1200"].map(account)) as [Account, Account];
    await entry([{ accountId: ads.id, debit: "11.90", credit: "0", taxKey: "input_19" }, { accountId: bank.id, debit: "0", credit: "11.90" }]);
    expect((await accounting.get(url)).body.change).toBe("-1.90");
    await expect(sys.owner.query("UPDATE vat_return SET payable = 0")).rejects.toThrow();
  });

  test("Anlage aus Rechnungsposition: Lauf holt Monate nach, Rücknahme, Abgang bucht den Restwert aus", async () => {
    const [equipment, expense, loss] = await Promise.all(["0410", "4830", "2310"].map(account)) as [Account, Account, Account];
    const id = await purchase("1200.00", "228.00", "1428.00"), c = (await accounting.get(`${F}/supplier-invoices/${id}/accounts`)).body;
    expect((await accounting.call("PUT", `${F}/supplier-invoices/${id}/accounts`, { items: [{ id: c.items[0].id, accountId: equipment.id }] }, etag(c))).status).toBe(200);
    const candidate = (await accounting.get(A)).body.candidates.find((x: { invoiceId: string }) => x.invoiceId === id);
    expect(candidate).toMatchObject({ netAmount: "1200.00", accountId: equipment.id });
    const table = (await accounting.get(A)).body.value[0], start = addMonths(month, -3);
    expect(code(await accounting.call("POST", `${A}/depreciation`, { month: month.slice(0, 7) }))).toBe("ASSET_ACCOUNTS");
    // Nach der ersten Abschreibung stehen die Grundlagen fest; das Abschreibungskonto darf noch folgen, das Anlagekonto nicht
    expect(code(await accounting.call("PATCH", `${A}/${table.id}`, { cost: "700.00" }, etag(table)))).toBe("ASSET_DEPRECIATED");
    const made = await accounting.call("POST", A, { name: "Server", purchasedOn: start, inServiceOn: start, cost: candidate.netAmount, residual: "0.00", method: "linear", months: 24, assetAccountId: equipment.id, expenseAccountId: expense.id, invoiceItemId: candidate.id });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect((await accounting.get(`${F}/supplier-invoices/${id}/accounts`)).body.items[0]).toMatchObject({ assetNumber: made.body.number, fixedAsset: true });
    expect((await accounting.get(`/api/v1/document-flow/supplier_invoice/${id}`)).body.nodes).toContainEqual(expect.objectContaining({ depth: 1, type: "fixed_asset", id: made.body.id, number: made.body.number, title: "Server" }));
    expect(code(await accounting.call("POST", A, { name: "Doppelt", purchasedOn: start, inServiceOn: start, cost: "1.00", method: "none", invoiceItemId: candidate.id }))).toBe("DUPLICATE");
    // Der Tisch ohne Konto wird für diesen Test ausgemustert
    await sys.owner.query("ALTER TABLE fixed_asset DISABLE TRIGGER fixed_asset_guard");
    await sys.owner.query("UPDATE fixed_asset SET asset_account_id = $2, expense_account_id = $3 WHERE id = $1", [table.id, equipment.id, expense.id]);
    await sys.owner.query("ALTER TABLE fixed_asset ENABLE TRIGGER fixed_asset_guard");
    const preview = (await accounting.get(`${A}/depreciation?month=${month.slice(0, 7)}`)).body;
    expect(preview.value.map((x: { name: string; amount: string }) => [x.name, x.amount])).toEqual([["Besprechungstisch", "250.00"], ["Server", "200.00"]]);
    const run = await accounting.call("POST", `${A}/depreciation`, { month: month.slice(0, 7) });
    expect(run.body).toMatchObject({ count: 2, total: "450.00", entryId: expect.any(String) });
    expect((await accounting.get(`${L}/journal/${run.body.entryId}`)).body).toMatchObject({ source: "depreciation", reversible: false, lines: [{ account: "4830", debit: "450.00" }, { account: "0410", credit: "450.00" }] });
    expect(code(await accounting.call("POST", `${A}/depreciation`, { month: month.slice(0, 7) }))).toBe("DEPRECIATION_ORDER");
    expect(code(await accounting.call("POST", `${L}/journal/${run.body.entryId}/reverse`, { postedOn: today, reason: "geht nicht" }))).toBe("JOURNAL_SOURCE");
    const r = (await accounting.get(A)).body.runs.find((x: { id: string }) => x.id === run.body.id);
    expect((await accounting.call("POST", `${A}/depreciation/${r.id}/reverse`, { reason: "Falscher Monat" }, etag(r))).status).toBe(204);
    expect((await accounting.get(`${A}/${made.body.id}`)).body).toMatchObject({ depreciated: "0.00", bookValue: "1200.00" });
    // Abgang: 4 Monate Abschreibung, Rest ausgebucht
    const server = (await accounting.get(`${A}/${made.body.id}`)).body;
    expect((await accounting.call("POST", `${A}/${server.id}/dispose`, { disposedOn: today, reason: "Verkauft" }, etag(server))).status).toBe(422);
    const gone = await accounting.call("POST", `${A}/${server.id}/dispose`, { disposedOn: today, reason: "Verkauft", residualAccountId: loss.id }, etag(server));
    expect(gone.body, JSON.stringify(gone.body)).toMatchObject({ status: "disposed", bookValue: "0.00", writtenOff: "1000.00" });
    expect((await accounting.get(`${L}/journal/${gone.body.disposalEntryId}`)).body.total).toBe("1200.00");
    expect(code(await accounting.call("PATCH", `${A}/${server.id}`, { name: "Neu" }, etag(gone.body)))).toBe("ASSET_DISPOSED");
  });

  test("Abschluss: Prüfliste nennt offene Punkte, Fehler verlangen eine Begründung", async () => {
    // In den ersten Tagen eines Monats liegen die Kontoumsätze des Testlaufs noch im alten
    await sys.owner.query("UPDATE bank_transaction SET booked_on = $2 WHERE tenant_id = $1 AND status = 'open'", [p.tenantId, today]);
    const period = (await accounting.get(`${L}/periods`)).body.value.find((x: { month: string }) => x.month === month), x = (await accounting.get(`${L}/periods/${period.id}`)).body;
    const by = Object.fromEntries(x.checks.map((k: { key: string; count: number }) => [k.key, k.count]));
    expect(by).toMatchObject({ unposted: 0, receivables: 0, payables: 0, recurring: 0 });
    expect(by.bank).toBeGreaterThan(0);
    expect((await accounting.call("PUT", `${L}/periods/${period.id}`, { status: "closed" }, etag(x))).body.error.code).toBe("CLOSE_REASON");
    expect((await accounting.call("PUT", `${L}/periods/${period.id}`, { status: "closed", note: "Umsätze folgen" }, etag(x))).status).toBe(204);
    expect((await accounting.get(`${L}/periods/${period.id}`)).body).toMatchObject({ status: "closed", closeNote: "Umsätze folgen" });
    const list = (await accounting.get(`${L}/coding`)).body.value;
    expect(Array.isArray(list)).toBe(true);
  });

  test("Rechte und Mandanten: Technik, Kunde und fremder Mandant kommen nicht heran", async () => {
    const urls = [`${L}/accounts?${all}`, `${L}/templates`, `${L}/reports/result?${all}`, `${L}/vat?from=${month}&to=${today}`, A, `${L}/coding`, `${L}/defaults`];
    for (const url of urls) for (const c of [technician, customer]) expect([url, (await c.get(url)).status]).toEqual([url, 403]);
    const own = (await accounting.get(A)).body.value[0], bank = await account("1200"), e = (await accounting.get(`${L}/journal?${all}`)).body.value[0];
    for (const url of [`${A}/${own.id}`, `${L}/accounts/${bank.id}/statement?${all}`, `${L}/journal/${e.entryId}`]) expect([url, (await other.get(url)).status]).toEqual([url, 404]);
  });
});
