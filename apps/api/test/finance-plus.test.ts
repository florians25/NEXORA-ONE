import { randomUUID } from "node:crypto";
import { addDays, addMonths, localDay } from "@nexora/domain";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Principal } from "../src/db.ts";
import { addBillable, createSupplierInvoice } from "../src/modules/erp.ts";
import { cancelBillables } from "../src/modules/contracts/billing.ts";
import { creditBillable } from "../src/modules/supply/core.ts";
import { checkXml } from "../src/modules/finance/validator.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const R = "/api/v1", F = `${R}/finance`, today = localDay(Date.now(), "Europe/Berlin"), start = addMonths(`${today.slice(0, 7)}-01`, -4);
let sys: TestSystem, owner: TestClient, books: TestClient, tech: TestClient, mara: TestClient, other: TestClient, p: Principal, bakery: string, austria: string;
const etag = (x: { version: number }) => ({ "if-match": `W/"${x.version}"` });
const ok = async (r: Promise<{ status: number; body: Json }>, status = 200): Promise<Json> => { const x = await r; expect(x.status, JSON.stringify(x.body)).toBe(status); return x.body; };
const code = async (r: Promise<{ status: number; body: Json }>) => { const { status, body } = await r; return [status, body?.error?.details?.[0]?.code ?? body?.error?.code]; };
const rows = async (sql: string, values: unknown[] = []) => (await sys.owner.query(sql, values)).rows as Json[];

beforeAll(async () => {
  sys = await startTestSystem();
  [owner, books, tech, mara, other] = await Promise.all(["inhaber@nordlicht.example", "buchhaltung@nordlicht.example", "technik@nordlicht.example", "mara@lindental.example", "inhaber@suedwind.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
  const [m] = await rows("SELECT m.tenant_id, m.user_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@nordlicht.example'");
  p = { tenantId: m.tenant_id, userId: m.user_id, partnerId: null } as unknown as Principal;
  const id = async (name: string) => (await rows("SELECT id FROM business_partner WHERE name = $1", [name]))[0].id as string;
  [bakery, austria] = [await id("Bäckerei Lindental GmbH"), await id("Alpen Distribution GmbH")];
  await sys.worker.drain();
  await ok(books.call("POST", `${F}/ledger/activate`, { chart: "SKR03", from: start }, etag((await books.get(`${F}/settings`)).body.settings)), 204);
}, 60_000);
afterAll(() => sys?.stop());

let n = 0;
const bill = async (net: string, more: object = {}) => {
  const day = addDays(start, 40), { id } = await sys.db.asPrincipal(p, (c) => createSupplierInvoice(c, p, { supplierId: austria, supplierNumber: `AT-${++n}`, invoiceDate: day, receivedOn: day, netTotal: net, taxTotal: "0.00", grossTotal: net, channel: "manual", items: [{ name: "Lizenz", quantity: "1", unitPrice: net, netAmount: net, taxRate: "0" }], ...more }));
  return id;
};
const approve = async (id: string) => { await sys.db.asPrincipal(p, (c) => c.query("UPDATE supplier_invoice SET status = 'approved' WHERE id = $1", [id])); await sys.worker.drain(); };
const state = async (id: string) => ok(books.get(`${F}/supplier-invoices/${id}/recipient-tax`));
const decide = async (id: string, recipientTax: string, who = books) => who.call("PUT", `${F}/supplier-invoices/${id}/recipient-tax`, { recipientTax }, etag(await state(id)));
/** Salden der Steuerkonten aus allen Buchungen einer Rechnung samt Stornos und Zahlungen */
const taxOf = async (id: string) => Object.fromEntries((await rows(
  `SELECT a.role, sum(l.credit - l.debit)::text AS n FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id LEFT JOIN journal_entry o ON o.id = e.reverses_id JOIN ledger_account a ON a.id = l.account_id
   WHERE (coalesce(o.source_id, e.source_id) = $1 OR e.source_id IN (SELECT x.payment_id FROM payment_allocation x JOIN open_item i ON i.id = x.open_item_id WHERE i.supplier_invoice_id = $1)) AND a.role ~ '13b|acquisition' GROUP BY 1 HAVING sum(l.credit - l.debit) <> 0 ORDER BY 1`, [id])).map((r) => [r.role, r.n]));

describe("Steuerschuld des Empfängers bei Eingangsrechnungen", () => {
  test("ohne Freigabe der Steuerberatung wird nichts gebucht, „keine Steuerschuld“ geht immer", async () => {
    const id = await bill("100.00"), url = `${F}/ledger/reverse-charge?from=${start}&to=${today}`;
    expect(await state(id)).toMatchObject({ recipientTax: "", suggestion: "in_eu_service", country: "AT", possible: true, released: [] });
    expect(await code(decide(id, "in_eu_service"))).toEqual([409, "FINANCE_LOCKED"]);
    await ok(owner.call("POST", `${F}/release`, { advisorName: "Test-Steuerberatung", approvedOn: today, scope: "Testfreigabe für automatisierte Prüfungen", scheme: "regular", accounting: "accrual", treatments: ["standard", "in_eu_service", "in_eu_acquisition"], confirmed: true }), 201);
    expect(await code(decide(id, "in_domestic"))).toEqual([409, "FINANCE_SCOPE"]);
    const listed = async () => (await ok(books.get(url))).value.some((x: Json) => x.id === id);
    expect(await listed()).toBe(true);
    expect(await ok(decide(id, "none"))).toMatchObject({ recipientTax: "none", decidedBy: expect.any(String) });
    expect(await listed()).toBe(false);
    expect((await decide(id, "none", tech)).status).toBe(403);
    expect((await other.get(`${F}/supplier-invoices/${id}/recipient-tax`)).status).toBe(404);
    expect((await books.call("PUT", `${F}/supplier-invoices/${id}/recipient-tax`, { recipientTax: "none" })).status).toBe(428);
  });

  test("Freigabe bucht Steuer und Vorsteuer in den Monat der Leistung; Wechsel storniert; Zahlen getrennt nach Fall", async () => {
    const performed = addDays(start, 20), id = await bill("100.00", { serviceFrom: start, serviceTo: performed });
    await ok(decide(id, "in_eu_service"));
    expect(await taxOf(id)).toEqual({});
    await approve(id);
    expect(await taxOf(id)).toEqual({ input_13b: "-19.00", tax_13b: "19.00" });
    expect(await rows("SELECT posted_on::text AS day, document_date::text AS document FROM journal_entry WHERE source_id = $1 AND source_key LIKE 'tax/%'", [id])).toEqual([{ day: performed, document: addDays(start, 40) }]);
    const vat = await ok(books.get(`${F}/ledger/vat?from=${start}&to=${addDays(addMonths(start, 1), -1)}`));
    expect(vat).toMatchObject({ own: [{ key: "in_eu_service", base: "100.00", tax: "19.00" }], input: expect.arrayContaining([{ key: "input_13b", tax: "19.00" }]) });
    await sys.db.asPrincipal(p, (c) => c.query("UPDATE supplier_invoice SET updated_at = now() WHERE id = $1", [id]));
    await ok(decide(id, "in_eu_acquisition"));
    expect(await taxOf(id)).toEqual({ input_acquisition: "-19.00", tax_acquisition: "19.00" });
    await ok(decide(id, "none"));
    expect(await taxOf(id)).toEqual({});
    const s = await ok(books.get(`${R}/supplier-invoices/${id}`));
    expect(s.recipientTax).toBe("none");
  });

  test("Skonto mindert beide Seiten; danach ist die Entscheidung fest", async () => {
    const id = await bill("1000.00", { serviceTo: addDays(start, 30), serviceFrom: start });
    await ok(decide(id, "in_eu_service"));
    await approve(id);
    const [item] = await rows("SELECT id, version, partner_id FROM open_item WHERE supplier_invoice_id = $1", [id]), [bank] = await rows("SELECT id FROM bank_account WHERE tenant_id = $1", [p.tenantId]);
    await ok(books.call("POST", `${F}/payments`, { kind: "payment", partnerId: item.partner_id, bankAccountId: bank.id, paidOn: today, amount: "-980.00", allocations: [{ openItemId: item.id, amount: "980.00", discount: "20.00", note: "Vereinbart" }] }), 201);
    expect(await taxOf(id)).toEqual({ input_13b: "-186.20", tax_13b: "186.20" });
    expect(await code(decide(id, "none"))).toEqual([409, "DOCUMENT_IN_USE"]);
  });

  test("Kleinunternehmer: die geschuldete Steuer bleibt Aufwand und erscheint in der Voranmeldung", async () => {
    const [period] = await rows("SELECT id FROM tax_period WHERE tenant_id = $1 ORDER BY valid_from DESC LIMIT 1", [p.tenantId]), url = `${F}/ledger/vat?from=${addMonths(start, 2)}&to=${addDays(addMonths(start, 3), -1)}`;
    await sys.owner.query("ALTER TABLE tax_period DISABLE TRIGGER USER");
    await sys.owner.query("UPDATE tax_period SET scheme = 'small_business' WHERE id = $1", [period.id]);
    try {
      expect(await code(books.get(url))).toEqual([409, "VAT_SMALL_BUSINESS"]);
      const day = addDays(start, 65), id = await bill("50.00", { invoiceDate: day, receivedOn: day });
      await sys.owner.query("UPDATE supplier_invoice SET recipient_tax = 'in_eu_service' WHERE id = $1", [id]);
      await approve(id);
      expect(await rows("SELECT a.role, l.debit::text, l.credit::text FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id JOIN ledger_account a ON a.id = l.account_id WHERE e.source_id = $1 AND e.source_key LIKE 'tax/%' ORDER BY l.position", [id]))
        .toEqual([{ role: "purchase", debit: "9.50", credit: "0.00" }, { role: "tax_13b", debit: "0.00", credit: "9.50" }]);
      // Der Monat enthält noch reguläre Demobuchungen; aus der eigenen Steuer darf keine Vorsteuer entstehen
      const vat = await ok(books.get(url));
      expect(vat.own).toMatchObject([{ key: "in_eu_service", base: "50.00", tax: "9.50" }]);
      expect(vat.input.filter((x: Json) => x.key === "input_13b" && Number(x.tax) !== 0)).toEqual([]);
    } finally { await sys.owner.query("UPDATE tax_period SET scheme = 'regular' WHERE id = $1", [period.id]); await sys.owner.query("ALTER TABLE tax_period ENABLE TRIGGER USER"); }
  });

  test("Rechnung mit ausgewiesener Steuer: keine Steuerschuld möglich", async () => {
    const id = await bill("100.00", { taxTotal: "19.00", grossTotal: "119.00" });
    expect((await state(id)).possible).toBe(false);
    expect(await code(decide(id, "in_eu_service"))).toEqual([409, "RECIPIENT_TAX_NONE"]);
  });
});

describe("Teilmengen im Fakturavorrat", () => {
  const add = async (quantity: string, more: object = {}) => (await sys.db.asPrincipal(p, (c) => addBillable(c, p, { partnerId: bakery, source: { type: "service_order", id: randomUUID() }, name: `Leistung ${++n}`, serviceFrom: start, serviceTo: start, quantity, unit: "Std", unitCode: "HUR", unitPrice: "99.99", discountPercent: "3", costAmount: "100.00", ...more }))).id;
  const version = async (id: string) => (await rows("SELECT version FROM billable_item WHERE id = $1", [id]))[0] as { version: number };
  const parts = (id: string) => rows("SELECT id, quantity::text AS q, net_amount::text AS net, cost_amount::text AS cost, status FROM billable_item WHERE id = $1 OR split_from = $1 ORDER BY split_from IS NOT NULL, source_key", [id]);
  const split = async (id: string, quantity: string) => books.call("POST", `${F}/billables/${id}/split`, { quantity }, etag(await version(id)));
  test("Teilen, Teil berechnen, Rest offen; Beträge gehen auf, Rücknahme der Leistung ist gesperrt", async () => {
    const id = await add("10");
    for (const q of ["0", "10", "11"]) expect(await code(split(id, q))).toEqual([422, "BILLABLE_SPLIT"]);
    expect((await books.call("POST", `${F}/billables/${id}/split`, { quantity: "3" })).status).toBe(428);
    expect((await split(id, "3")).status).toBe(204);
    const [a, b] = await parts(id);
    expect([a, b]).toMatchObject([{ q: "3.000", net: "290.97", cost: "30.00", status: "open" }, { q: "7.000", net: "678.93", cost: "70.00", status: "open" }]);
    // Auch der Rest lässt sich teilen und wieder zusammenführen
    expect((await split(b.id, "2")).status).toBe(204);
    expect((await parts(id)).map((x) => x.q)).toEqual(["3.000", "2.000", "5.000"]);
    const inv = await ok(books.call("POST", `${R}/invoices`, { partnerId: bakery, billableItemIds: [id] }), 201);
    expect(inv.totals.net).toBe("290.97");
    expect((await split(id, "1")).status).toBe(409);
    expect((await books.call("POST", `${F}/billables/${b.id}/join`, undefined, etag(await version(b.id)))).status).toBe(204);
    expect((await parts(id)).map((x) => [x.q, x.net, x.cost, x.status])).toEqual([["3.000", "290.97", "30.00", "drafted"], ["7.000", "678.93", "70.00", "open"], ["5.000", expect.any(String), "50.00", "cancelled"]]);
    expect((await rows("SELECT billable_state($1) AS s", [id]))[0].s).toBe("open");
    await expect(sys.db.asPrincipal(p, (c) => cancelBillables(c, [id]))).rejects.toMatchObject({ code: "ALREADY_INVOICED" });
    // Entwurf verworfen: die Leistung lässt sich als Ganzes zurücknehmen
    await ok(books.call("DELETE", `${R}/invoices/${inv.id}`, undefined, etag(inv)), 204);
    await sys.db.asPrincipal(p, (c) => cancelBillables(c, [id]));
    expect(new Set((await parts(id)).map((x) => x.status))).toEqual(new Set(["cancelled"]));
  });
  test("Retoure kürzt zuerst den offenen Rest und schreibt nur das Berechnete gut", async () => {
    const source = { type: "delivery_item", id: randomUUID() }, id = await add("5", { source, unitPrice: "10", discountPercent: "0" });
    expect((await split(id, "4")).status).toBe(204);
    await ok(books.call("POST", `${R}/invoices`, { partnerId: bakery, billableItemIds: [id] }), 201);
    const counter = { type: "delivery_item", id: randomUUID() };
    expect(await sys.db.asPrincipal(p, (c) => creditBillable(c, p, source, counter, "3", today))).toBe("credited");
    expect((await parts(id)).map((x) => [x.q, x.status])).toEqual([["4.000", "drafted"], ["1.000", "cancelled"]]);
    expect(await rows("SELECT quantity::text AS q, net_amount::text AS net FROM billable_item WHERE source_id = $1", [counter.id])).toEqual([{ q: "-2.000", net: "-20.00" }]);
  });
  test("Rechte und Mandant", async () => {
    const id = await add("2");
    expect((await tech.call("POST", `${F}/billables/${id}/split`, { quantity: "1" }, etag(await version(id)))).status).toBe(403);
    expect((await other.call("POST", `${F}/billables/${id}/split`, { quantity: "1" }, etag(await version(id)))).status).toBe(404);
  });
});

test("Kontoauszug: im Portal nur der eigene, in der Buchhaltung je Kunde", async () => {
  const own = await mara.raw("GET", `${R}/portal/open-items/pdf`), staff = await books.raw("GET", `${F}/partners/${bakery}/statement`);
  for (const r of [own, staff]) { expect(r.statusCode, r.body).toBe(200); expect(r.headers["content-type"]).toBe("application/pdf"); expect(r.rawPayload.subarray(0, 5).toString()).toBe("%PDF-"); }
  expect(decodeURIComponent(String(own.headers["content-disposition"]))).toMatch(new RegExp(`Kontoauszug \\d+ ${today}\\.pdf`));
  expect((await books.raw("GET", `${R}/portal/open-items/pdf`)).statusCode).toBe(403);
  expect((await mara.raw("GET", `${F}/partners/${bakery}/statement`)).statusCode).toBe(403);
  expect((await tech.raw("GET", `${F}/partners/${bakery}/statement`)).statusCode).toBe(403);
  expect((await other.raw("GET", `${F}/partners/${bakery}/statement`)).statusCode).not.toBe(200);
});

const ubl = (number: string, order: string, lines: { id: string; name: string; quantity: string; price: string; net: string }[], net: string, tax: string, gross: string) => `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
<cbc:CustomizationID>urn:cen.eu:en16931:2017</cbc:CustomizationID><cbc:ID>${number}</cbc:ID><cbc:IssueDate>${today}</cbc:IssueDate><cbc:DueDate>${addDays(today, 14)}</cbc:DueDate><cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode><cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>
<cac:OrderReference><cbc:ID>${order}</cbc:ID></cac:OrderReference>
<cac:AccountingSupplierParty><cac:Party><cac:PostalAddress><cbc:StreetName>Ring 1</cbc:StreetName><cbc:CityName>Köln</cbc:CityName><cbc:PostalZone>50667</cbc:PostalZone><cac:Country><cbc:IdentificationCode>DE</cbc:IdentificationCode></cac:Country></cac:PostalAddress><cac:PartyTaxScheme><cbc:CompanyID>DE136695976</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme><cac:PartyLegalEntity><cbc:RegistrationName>Alpen Distribution GmbH</cbc:RegistrationName></cac:PartyLegalEntity></cac:Party></cac:AccountingSupplierParty>
<cac:AccountingCustomerParty><cac:Party><cac:PostalAddress><cbc:CityName>Frankfurt</cbc:CityName><cbc:PostalZone>60326</cbc:PostalZone><cac:Country><cbc:IdentificationCode>DE</cbc:IdentificationCode></cac:Country></cac:PostalAddress><cac:PartyLegalEntity><cbc:RegistrationName>Nordlicht IT-Service GmbH</cbc:RegistrationName></cac:PartyLegalEntity></cac:Party></cac:AccountingCustomerParty>
<cac:TaxTotal><cbc:TaxAmount currencyID="EUR">${tax}</cbc:TaxAmount><cac:TaxSubtotal><cbc:TaxableAmount currencyID="EUR">${net}</cbc:TaxableAmount><cbc:TaxAmount currencyID="EUR">${tax}</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>19</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal></cac:TaxTotal>
<cac:LegalMonetaryTotal><cbc:LineExtensionAmount currencyID="EUR">${net}</cbc:LineExtensionAmount><cbc:TaxExclusiveAmount currencyID="EUR">${net}</cbc:TaxExclusiveAmount><cbc:TaxInclusiveAmount currencyID="EUR">${gross}</cbc:TaxInclusiveAmount><cbc:PayableAmount currencyID="EUR">${gross}</cbc:PayableAmount></cac:LegalMonetaryTotal>
${lines.map((l, i) => `<cac:InvoiceLine><cbc:ID>${i + 1}</cbc:ID><cbc:InvoicedQuantity unitCode="H87">${l.quantity}</cbc:InvoicedQuantity><cbc:LineExtensionAmount currencyID="EUR">${l.net}</cbc:LineExtensionAmount><cac:Item><cbc:Name>${l.name}</cbc:Name>${l.id ? `<cac:SellersItemIdentification><cbc:ID>${l.id}</cbc:ID></cac:SellersItemIdentification>` : ""}<cac:ClassifiedTaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>19</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:ClassifiedTaxCategory></cac:Item><cac:Price><cbc:PriceAmount currencyID="EUR">${l.price}</cbc:PriceAmount></cac:Price></cac:InvoiceLine>`).join("\n")}
</Invoice>`;

test("E-Rechnung übernimmt den Bezug zur Bestellung; Abgleich und Belegfluss stimmen", async () => {
  const items = [{ name: "Dockingstation", supplierNumber: "AL-77", quantity: "2", unitPrice: "80" }, { name: "Netzteil", quantity: "1", unitPrice: "20" }];
  const po = await ok(owner.call("POST", `${R}/purchase/orders`, { supplierId: austria, items }), 201), any = { "if-match": "*" };
  if ((await ok(owner.call("POST", `${R}/purchase/orders/${po.id}/submit`, {}, any))).status === "approval") await ok(owner.call("POST", `${R}/purchase/orders/${po.id}/approve`, {}, any));
  await ok(owner.call("POST", `${R}/purchase/orders/${po.id}/order`, {}, any));
  const order = await ok(owner.get(`${R}/purchase/orders/${po.id}`));
  const xml = ubl("UBL-1", order.number, [{ id: "al 77", name: "Dock", quantity: "2", price: "80", net: "160.00" }, { id: "", name: "Netzteil", quantity: "1", price: "20", net: "20.00" }, { id: "", name: "Versand", quantity: "1", price: "5", net: "5.00" }], "185.00", "35.15", "220.15");
  const up = await books.raw("POST", `${F}/einvoices?fileName=ubl.xml`, { payload: xml, headers: { "content-type": "application/octet-stream" } });
  expect(up.statusCode, up.body).toBe(201);
  const e = await ok(books.get(`${F}/einvoices/${up.json().id}`)), made = await ok(books.call("POST", `${F}/einvoices/${e.id}/accept`, { supplierId: austria }, etag(e)), 201);
  expect(made).toMatchObject({ matched: 2, lines: 3 });
  const inv = await ok(books.get(`${R}/supplier-invoices/${made.id}`));
  expect(inv.items.map((x: Json) => x.orderItemId)).toEqual([order.items[0].id, order.items[1].id, null]);
  expect((await rows("SELECT 1 FROM document_flow WHERE from_type = 'purchase_order' AND from_id = $1 AND to_id = $2", [po.id, made.id])).length).toBe(1);
});

const tools = process.env.EINVOICE_TOOLS_DIR;
test.skipIf(!tools)("KoSIT prüft auch UBL: gültig angenommen, falsche Summe abgelehnt", async () => {
  const run = (gross: string) => checkXml({ directory: tools!, java: process.env.EINVOICE_JAVA ?? "java" }, Buffer.from(ubl("UBL-2", "BE-1", [{ id: "1", name: "Dock", quantity: "2", price: "80", net: "160.00" }], "160.00", "30.40", gross)));
  expect(await run("190.40")).toMatchObject({ result: "accepted", messages: [] });
  expect(await run("191.40")).toMatchObject({ result: "rejected" });
}, 60_000);
