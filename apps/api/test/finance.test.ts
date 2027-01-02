import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { addDays, decodeXml, localDay, parseXml, readEInvoice, writeCii, xmlAll, xmlText } from "@nexora/domain";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Principal } from "../src/db.ts";
import { addBillable, createSupplierInvoice, type Billable } from "../src/modules/erp.ts";
import { extractInvoiceXml } from "../src/modules/finance/inbound.ts";
import { checkPdf, checkXml } from "../src/modules/finance/validator.ts";
import { startTestSystem, type TestClient } from "./harness.ts";

let sys: Awaited<ReturnType<typeof startTestSystem>>;
let owner: TestClient, accounting: TestClient, technician: TestClient, other: TestClient, customer: TestClient, voss: TestClient;
let p: Principal, bakery: string, office: string, person: string, hoster: string, austria: string, account: string;
const today = localDay(Date.now(), "Europe/Berlin"), ago = (n: number) => addDays(today, -n);
const etag = (x: { version: number }) => ({ "if-match": `W/"${x.version}"` });
const F = "/api/v1/finance";

beforeAll(async () => {
  sys = await startTestSystem();
  [owner, accounting, technician, other, customer, voss] = await Promise.all(["inhaber@nordlicht.example", "buchhaltung@nordlicht.example", "technik@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example", "h.voss@voss-partner.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient, TestClient, TestClient, TestClient];
  const m = (await sys.owner.query("SELECT m.tenant_id, m.user_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@nordlicht.example'")).rows[0];
  p = { tenantId: m.tenant_id, userId: m.user_id, partnerId: null } as unknown as Principal;
  const id = async (name: string) => (await sys.owner.query("SELECT id FROM business_partner WHERE name = $1", [name])).rows[0].id as string;
  [bakery, office, person, hoster, austria] = await Promise.all(["Bäckerei Lindental GmbH", "Kanzlei Voss & Partner", "Tarek Yilmaz", "Serverwerk Hosting GmbH", "Alpen Distribution GmbH"].map(id)) as [string, string, string, string, string];
  account = (await sys.owner.query("SELECT id FROM bank_account")).rows[0].id;
  await sys.worker.drain();
}, 60_000);
afterAll(() => sys.stop());

let n = 0;
const billable = async (partnerId: string, more: Partial<Billable> = {}) => (await sys.db.asPrincipal(p, (c) => addBillable(c, p, {
  partnerId, source: { type: "service_order", id: randomUUID(), key: String(++n) }, name: `Leistung ${n}`, serviceFrom: ago(1), serviceTo: ago(1), quantity: "1", unit: "Std", unitCode: "HUR", unitPrice: "100", ...more }))).id;
const billableStatus = async (id: string) => (await sys.owner.query("SELECT status FROM billable_item WHERE id = $1", [id])).rows[0].status;
const draft = async (partnerId: string, billableItemIds: string[] = [], more: object = {}) => { const r = await accounting.call("POST", "/api/v1/invoices", { partnerId, billableItemIds, ...more }); expect(r.status, JSON.stringify(r.body)).toBe(201); return r.body; };
const issue = (inv: { id: string; version: number }) => accounting.call("POST", `/api/v1/invoices/${inv.id}/issue`, undefined, etag(inv));
const issued = async (partnerId: string, prices: string[], more: object = {}, patch?: object) => {
  let inv = await draft(partnerId, await Promise.all(prices.map((unitPrice) => billable(partnerId, { unitPrice }))), more);
  if (patch) inv = (await accounting.call("PATCH", `/api/v1/invoices/${inv.id}`, patch, etag(inv))).body;
  const r = await issue(inv);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
const invoiceOf = async (id: string) => (await accounting.get(`/api/v1/invoices/${id}`)).body;

describe("Entwurf, Testbeleg und offene Steuerfälle", () => {
  test("Testbeleg ist keine Rechnung und verbraucht nichts; ohne Steuermodus bleibt auch die Datenbank zu", async () => {
    const item = await billable(bakery), inv = await draft(bakery, [item]);
    expect(inv).toMatchObject({ status: "draft", number: null, taxModeMissing: false, issues: [], totals: { net: "100.00", tax: "19.00", gross: "119.00" } });
    await expect(sys.db.asPrincipal(p, (c) => c.query("UPDATE invoice SET status = 'issued', number = 'RE-X', invoice_date = '2001-01-01', issued_at = now(), pdf_file_id = (SELECT id FROM finance_file LIMIT 1), seller = '{}', buyer = '{}' WHERE id = $1", [inv.id]))).rejects.toMatchObject({ code: "NX121" });
    const range = async () => (await sys.owner.query("SELECT next_value FROM number_range WHERE object = 'invoice' AND tenant_id = $1", [p.tenantId])).rows[0].next_value;
    const before = await range(), posts = async () => (await sys.owner.query("SELECT count(*)::int AS n FROM open_item")).rows[0].n, open = await posts();
    const t = await accounting.call("POST", `/api/v1/invoices/${inv.id}/test-document`, undefined, etag(inv));
    expect(t).toMatchObject({ status: 201, body: { number: expect.stringMatching(/^TEST-\d+$/) } });
    expect(await range()).toBe(before);
    expect(await posts()).toBe(open);
    expect(await billableStatus(item)).toBe("drafted");
    const doc = await invoiceOf(t.body.id);
    expect(doc).toMatchObject({ status: "test", seal: null, openItem: null });
    const xml = parseXml(decodeXml((await accounting.raw("GET", `/api/v1/invoices/${t.body.id}/xml`)).rawPayload));
    expect(xmlAll(xml, "ExchangedDocument/IncludedNote/Content").map((x) => x.text)).toContain("ENTWURF/TEST – keine Rechnung");
    // Verwerfen gibt die Leistung zurück
    expect((await accounting.call("DELETE", `/api/v1/invoices/${inv.id}`, undefined, etag(await invoiceOf(inv.id)))).status).toBe(204);
    expect(await billableStatus(item)).toBe("open");
    expect((await invoiceOf(t.body.id)).status).toBe("test");
  });
  test("Eine offene steuerliche Einordnung verhindert das Festschreiben; mit Entscheidung geht es ohne weitere Freigabe", async () => {
    const inv = await draft(bakery, [await billable(bakery, { taxClass: "exempt" })]);
    expect(inv.items[0]).toMatchObject({ treatment: null, taxReason: "EXEMPT_BASIS" });
    expect((await issue(inv)).body.error.details[0].code).toBe("INVOICE_TAX_OPEN");
    expect((await accounting.call("PUT", `/api/v1/invoices/${inv.id}/items/${inv.items[0].id}/tax-decision`, { treatment: "exempt", reason: "kurz" }, etag(inv))).status).toBe(400);
    const decided = await accounting.call("PUT", `/api/v1/invoices/${inv.id}/items/${inv.items[0].id}/tax-decision`, { treatment: "exempt", reason: "Versicherungsvermittlung, geprüft", note: "Steuerfrei nach § 4 Nr. 11 UStG" }, etag(inv));
    expect(decided.body.items[0]).toMatchObject({ treatment: "exempt", taxManual: true, taxDecidedBy: "Robin Sommer", rate: "0.00" });
    expect((await issue(decided.body)).body).toMatchObject({ status: "issued", totals: { tax: "0.00" } });
  });
});

describe("Rechnungen", () => {
  test("Vorschau speichert nichts; Teilübernahme und Rückgabe beim Entfernen", async () => {
    const [a, b] = [await billable(office), await billable(office)];
    const preview = await accounting.call("POST", "/api/v1/invoices/preview", { partnerId: office, billableItemIds: [a, b] });
    expect(preview.body.totals.gross).toBe("238.00");
    expect((await accounting.get(`/api/v1/invoices/${preview.body.id}`)).status).toBe(404);
    expect(await billableStatus(a)).toBe("open");
    const inv = await draft(office, [a]);
    expect([await billableStatus(a), await billableStatus(b)]).toEqual(["drafted", "open"]);
    const removed = await accounting.call("DELETE", `/api/v1/invoices/${inv.id}/items/${inv.items[0].id}`, undefined, etag(inv));
    expect(removed.body.items).toEqual([]);
    expect(await billableStatus(a)).toBe("open");
    expect((await accounting.call("POST", "/api/v1/invoices", { partnerId: bakery, billableItemIds: [a] })).body.error.code).toBe("REFERENCE_INVALID");
  });
  test("dieselbe Leistung landet auch bei gleichzeitigen Entwürfen nur einmal in einer Rechnung", async () => {
    const id = await billable(office);
    const results = await Promise.all(Array.from({ length: 5 }, () => accounting.call("POST", "/api/v1/invoices", { partnerId: office, billableItemIds: [id] })));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409, 409]);
    const draftId = results.find((r) => r.status === 201)!.body.id;
    await expect(sys.db.asPrincipal(p, (c) => c.query("INSERT INTO invoice_item (tenant_id, invoice_id, partner_id, position, billable_item_id, name, quantity, unit, unit_price, net_amount) VALUES ($1,$2,$3,9,$4,'x',1,'x',1,1)", [p.tenantId, draftId, office, id]))).rejects.toMatchObject({ code: "23505" });
  });
  test("gemischte Sätze, Rabatt und Nullbetrag; ETag schützt vor stillem Überschreiben", async () => {
    const inv = await draft(bakery);
    const url = `/api/v1/invoices/${inv.id}`;
    const line = (body: object) => ({ unit: "Stück", quantity: "1", serviceFrom: ago(2), ...body });
    let r = await accounting.call("POST", `${url}/items`, line({ name: "Switch", quantity: "3", unitPrice: "33.3350" }), etag(inv));
    expect((await accounting.call("POST", `${url}/items`, line({ name: "Doppelt", unitPrice: "1" }), etag(inv))).status).toBe(412);
    expect((await accounting.call("POST", `${url}/items`, line({ name: "Ohne", unitPrice: "1" }))).status).toBe(428);
    r = await accounting.call("POST", `${url}/items`, line({ name: "Handbuch", unitPrice: "50", taxClass: "reduced" }), etag(r.body));
    r = await accounting.call("POST", `${url}/items`, line({ name: "Kulanz", unitPrice: "0" }), etag(r.body));
    expect((await accounting.call("POST", `${url}/items`, line({ name: "Negativ", unitPrice: "-5" }), etag(r.body))).body.error.details[0].target).toBe("unitPrice");
    r = await accounting.call("PATCH", url, { discountPercent: "10", title: "Gemischt", termsDiscountPercent: "2", discountDays: 10, netDays: 30 }, etag(r.body));
    expect(r.body.totals).toMatchObject({ lineTotal: "150.01", discount: "15.00", net: "135.01", tax: "20.25", gross: "155.26" });
    r = await accounting.call("PATCH", `${url}/items/${r.body.items[2].id}`, { position: 1 }, etag(r.body));
    expect(r.body.items.map((i: { name: string }) => i.name)).toEqual(["Kulanz", "Switch", "Handbuch"]);
    const done = await issue(r.body);
    expect(done.body).toMatchObject({ status: "issued", openItem: { open: "155.26", discountOn: addDays(today, 10), dueOn: addDays(today, 30) } });
    const received = readEInvoice(parseXml(decodeXml((await accounting.raw("GET", `${url}/xml`)).rawPayload)));
    expect(received).toMatchObject({ gross: "155.26", number: done.body.number, issues: [] });
    // Das XML im PDF ist dasselbe wie die abgelegte Datei
    expect(extractInvoiceXml((await accounting.raw("GET", `${url}/pdf`)).rawPayload)!.toString("utf8")).toBe((await accounting.raw("GET", `${url}/xml`)).body);
  });
  test("Festgeschriebenes ist unveränderlich, auch für die Eigentümerrolle", async () => {
    const inv = await issued(bakery, ["10"]), url = `/api/v1/invoices/${inv.id}`;
    expect((await accounting.call("PATCH", url, { title: "neu" }, etag(inv))).body.error.code).toBe("INVOICE_ISSUED");
    expect((await accounting.call("DELETE", url, undefined, etag(inv))).body.error.code).toBe("INVOICE_ISSUED");
    for (const sql of ["UPDATE invoice SET title = 'x' WHERE id = $1", "DELETE FROM invoice WHERE id = $1", "UPDATE invoice_item SET name = 'x' WHERE invoice_id = $1", "DELETE FROM invoice_tax WHERE invoice_id = $1", "UPDATE invoice_seal SET hash = 'x' WHERE invoice_id = $1"])
      await expect(sys.owner.query(sql, [inv.id]), sql).rejects.toThrow();
    await expect(sys.owner.query("UPDATE finance_file SET name = 'x'")).rejects.toThrow();
  });
  test("gleichzeitiges Festschreiben: lückenlose Nummern, geschlossene Siegelkette, Manipulation fällt auf", async () => {
    const drafts = await Promise.all(Array.from({ length: 6 }, async () => draft(office, [await billable(office, { unitPrice: "20" })])));
    const results = await Promise.all(drafts.map(issue));
    expect(results.map((r) => r.status)).toEqual(Array(6).fill(200));
    const numbers = results.map((r) => Number(r.body.number.slice(3))).sort((a, b) => a - b);
    expect(numbers.at(-1)! - numbers[0]!).toBe(5);
    expect((await issue(drafts[0])).body.error.code).toBe("INVOICE_ISSUED");
    const seals = await accounting.get(`${F}/seals`);
    expect(seals.body).toMatchObject({ ok: true, findings: [] });
    await sys.owner.query("ALTER TABLE invoice DISABLE TRIGGER invoice_guard");
    await sys.owner.query("UPDATE invoice SET title = 'manipuliert' WHERE id = $1", [drafts[0].id]);
    const found = await accounting.get(`${F}/seals`);
    expect(found.body).toMatchObject({ ok: false, findings: [{ code: "CONTENT_CHANGED" }] });
    await sys.owner.query("UPDATE invoice SET title = '' WHERE id = $1", [drafts[0].id]);
    await sys.owner.query("ALTER TABLE invoice ENABLE TRIGGER invoice_guard");
    expect((await accounting.get(`${F}/seals`)).body.ok).toBe(true);
  });
  test("Rechnungsdatum: nicht in der Zukunft, nicht vor dem letzten Beleg", async () => {
    const inv = await draft(bakery, [await billable(bakery)]);
    for (const date of [addDays(today, 1), ago(3)]) {
      const changed = (await accounting.call("PATCH", `/api/v1/invoices/${inv.id}`, { date }, etag(await invoiceOf(inv.id)))).body;
      expect((await issue(changed)).body.error.details[0]).toMatchObject({ target: "date", code: "INVOICE_DATE_ORDER" });
    }
  });
  test("Abschlag und Schlussrechnung: Entgelt und Steuer abgezogen, je Abschlag nur einmal", async () => {
    const advance = await issued(bakery, ["300"], { kind: "advance" });
    let final = await draft(bakery, [await billable(bakery, { unitPrice: "1000" })], { kind: "final" });
    expect((await accounting.get(`/api/v1/invoices/${final.id}/advances`)).body.value).toHaveLength(1);
    final = (await accounting.call("POST", `/api/v1/invoices/${final.id}/deductions`, { advanceIds: [advance.id] }, etag(final))).body;
    expect(final).toMatchObject({ totals: { net: "700.00", tax: "133.00", gross: "833.00" }, advances: [{ number: advance.number, net: "300.00", tax: "57.00", gross: "357.00" }] });
    const second = await draft(bakery, [await billable(bakery, { unitPrice: "1000" })], { kind: "final" });
    expect((await accounting.call("POST", `/api/v1/invoices/${second.id}/deductions`, { advanceIds: [advance.id] }, etag(second))).body.error.code).toBe("INVOICE_ADVANCE_USED");
    const done = (await issue(final)).body;
    expect((await accounting.call("POST", `/api/v1/invoices/${advance.id}/cancel`, { reason: "Test" }, etag(advance))).body.error.code).toBe("INVOICE_ADVANCE_USED");
    // Storno der Schlussrechnung gibt Abschlag und Leistung frei
    const cancelled = await accounting.call("POST", `/api/v1/invoices/${done.id}/cancel`, { reason: "Falsche Leistung" }, etag(done));
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(201);
    expect(cancelled.body).toMatchObject({ kind: "cancellation", number: expect.stringMatching(/^51\d{5}$/), totals: { gross: "-833.00" } });
    expect((await accounting.get(`/api/v1/invoices/${second.id}/advances`)).body.value).toHaveLength(1);
  });
  test("Storno: Folgebeleg, Verrechnung mit dem offenen Posten, neue Vorratszeile, kein zweites Storno", async () => {
    const item = await billable(office, { unitPrice: "250" }), inv = (await issue(await draft(office, [item]))).body;
    const r = await accounting.call("POST", `/api/v1/invoices/${inv.id}/cancel`, { reason: "Falscher Empfänger" }, etag(inv));
    expect(r.body).toMatchObject({ status: "issued", correctionReason: "Falscher Empfänger", totals: { gross: "-297.50" }, openItem: { open: "0.00" } });
    expect((await invoiceOf(inv.id)).openItem.open).toBe("0.00");
    expect(await billableStatus(item)).toBe("invoiced");
    const { rows } = await sys.owner.query("SELECT id, status, net_amount FROM billable_item WHERE source_type = 'invoice_cancellation' AND source_id = $1", [item]);
    expect(rows).toMatchObject([{ status: "open", net_amount: "250.00" }]);
    expect((await accounting.call("POST", `/api/v1/invoices/${inv.id}/cancel`, { reason: "Nochmal" }, etag(inv))).body.error.code).toBe("INVOICE_CANCELLED");
    // Neue Rechnung aus der neuen Zeile; erneutes Storno funktioniert ebenso
    const again = (await issue(await draft(office, [rows[0].id]))).body;
    expect((await accounting.call("POST", `/api/v1/invoices/${again.id}/cancel`, { reason: "Testfall" }, etag(again))).status).toBe(201);
    expect((await accounting.get(`${F}/seals`)).body.ok).toBe(true);
  });
  test("Herkunft mit Adresse und Stand in der Liste: offen, teilweise, überfällig, bezahlt, storniert", async () => {
    const order = (await sys.owner.query("SELECT id, number FROM service_order WHERE tenant_id = $1 LIMIT 1", [p.tenantId])).rows[0];
    const reference = { type: "service_order", id: order.id as string, label: order.number as string }, item = await billable(office, { reference } as never);
    const group = (await accounting.get(`${F}/billables?referenceId=${order.id}`)).body.value.find((g: { items: { id: string }[] }) => g.items.some((i) => i.id === item));
    expect(group.route).toBe(`orders/${order.id}`);
    // Der Bezug kommt aus der Leistung, auch ohne Angabe am Kopf
    const inv = await draft(office, [item]);
    expect(inv.sources).toEqual([{ ...reference, route: `orders/${order.id}` }]);
    const state = async (id: string) => (await accounting.get(`/odata/v4/Invoices(${id})?$select=State`)).body.State;
    expect(await state(inv.id)).toBe("draft");
    const done = (await issue(inv)).body, pay = (amount: string) => accounting.call("POST", `${F}/payments`, { partnerId: office, paidOn: today, amount, allocations: [{ openItemId: done.openItem.id, amount }] });
    expect(await state(inv.id)).toBe("open");
    expect((await pay("19.00")).status).toBe(201);
    expect(await state(inv.id)).toBe("partial");
    await sys.owner.query("UPDATE open_item SET due_on = $2 WHERE id = $1", [done.openItem.id, ago(1)]);
    expect(await state(inv.id)).toBe("overdue");
    const listed = await accounting.get(`/odata/v4/Invoices?$select=ID&$filter=${encodeURIComponent("State eq 'overdue' and Status eq 'issued'")}`);
    expect(listed.body.value.map((x: { ID: string }) => x.ID)).toContain(inv.id);
    expect((await pay("100.00")).status).toBe(201);
    expect(await state(inv.id)).toBe("paid");
    const gone = await issued(office, ["10"]), cancelled = await accounting.call("POST", `/api/v1/invoices/${gone.id}/cancel`, { reason: "Testfall" }, etag(gone));
    expect([await state(gone.id), await state(cancelled.body.id)]).toEqual(["cancelled", "issued"]);
  });
  test("Rechnungskorrektur: Teilbetrag, danach höchstens der Rest", async () => {
    const inv = await issued(office, ["100", "40"]);
    let c = (await accounting.call("POST", `/api/v1/invoices/${inv.id}/correction`, { reason: "Position zu viel" })).body;
    c = (await accounting.call("DELETE", `/api/v1/invoices/${c.id}/items/${c.items[0].id}`, undefined, etag(c))).body;
    const small = c.items[0].netAmount;
    expect((await issue(c)).body).toMatchObject({ kind: "correction", totals: { net: small } });
    const over = (await accounting.call("POST", `/api/v1/invoices/${inv.id}/correction`, { reason: "Alles nochmal" })).body;
    expect((await accounting.call("POST", `/api/v1/invoices/${inv.id}/cancel`, { reason: "Rest" }, etag(inv))).body.error.code).toBe("INVOICE_CORRECTION_OPEN");
    expect((await issue(over)).body.error.code).toBe("INVOICE_OVERCORRECTED");
    await accounting.call("DELETE", `/api/v1/invoices/${over.id}`, undefined, etag(await invoiceOf(over.id)));
    const storno = await accounting.call("POST", `/api/v1/invoices/${inv.id}/cancel`, { reason: "Rest" }, etag(inv));
    expect(storno.status, JSON.stringify(storno.body)).toBe(201);
    expect((await invoiceOf(inv.id)).openItem.open).toBe("0.00");
  });
  test("Bauleistung am Artikel: Rechnung an ein Unternehmen wartet auf eine begründete Steuerentscheidung", async () => {
    const product = async (body: object) => owner.call("POST", "/odata/v4/Products", { Name: "Netzwerkdose fest verlegt", ...body });
    expect((await product({ Kind: "goods", Construction: true })).status).toBe(422);
    const created = await product({ Kind: "service", Construction: true });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    let inv = await draft(bakery, [await billable(bakery, { productId: created.body.ID }), await billable(bakery)]);
    const of = (x: typeof inv) => x.items.find((i: { supply: string }) => i.supply === "construction");
    expect(of(inv)).toMatchObject({ treatment: null, taxReason: "CONSTRUCTION" });
    expect(inv.items.filter((i: { treatment: string | null }) => i.treatment === "standard")).toHaveLength(1);
    expect((await issue(inv)).status).not.toBe(200);
    inv = (await accounting.call("PUT", `/api/v1/invoices/${inv.id}/items/${of(inv).id}/tax-decision`, { treatment: "reverse_charge_domestic", reason: "Nachweis USt 1 TG liegt vor" }, etag(inv))).body;
    expect(of(inv)).toMatchObject({ treatment: "reverse_charge_domestic", rate: "0.00", taxManual: true });
    expect(inv.totals).toMatchObject({ net: "200.00", tax: "19.00" });
    expect((await accounting.call("DELETE", `/api/v1/invoices/${inv.id}`, undefined, etag(inv))).status).toBe(204);
  });
  test("EU-Dienstleistung verlangt bestätigte USt-IdNr.; die Entscheidung steht mit Regel und Quelle am Beleg", async () => {
    let inv = await draft(austria, [await billable(austria)]);
    expect(inv.items[0]).toMatchObject({ treatment: null, taxReason: "VAT_ID_UNCHECKED" });
    const before = (await accounting.get(`${F}/partners/${austria}`)).body;
    const saved = await accounting.call("PUT", `${F}/partners/${austria}`, { vatStatus: "confirmed", vatCheckedOn: ago(1), vatNote: "Testbestätigung" }, etag(before));
    expect(saved.body).toMatchObject({ vatCheckedId: "ATU12345678", vatCurrent: true });
    expect((await accounting.call("PUT", `${F}/partners/${austria}`, { evidence: "x" }, etag(before))).status).toBe(412);
    inv = (await accounting.call("PATCH", `/api/v1/invoices/${inv.id}`, { title: "Beratung" }, etag(inv))).body;
    expect(inv.items[0]).toMatchObject({ treatment: "eu_service", category: "AE", taxSource: expect.stringContaining("UStG") });
    // Eigene USt-IdNr. fehlt im Mandanten: nicht festschreibbar
    expect(inv.issues.map((i: { code: string }) => i.code)).toContain("INVOICE_SELLER_VAT_ID");
    expect(inv.issues[0].message).toMatch(/\S+ /);
    // Geänderte Nummer beim Partner entwertet die Prüfung
    await sys.owner.query("UPDATE business_partner SET vat_id = 'ATU87654321' WHERE id = $1", [austria]);
    inv = (await accounting.call("PATCH", `/api/v1/invoices/${inv.id}`, { title: "Beratung 2" }, etag(inv))).body;
    expect(inv.items[0].taxReason).toBe("VAT_ID_UNCHECKED");
    await sys.owner.query("UPDATE business_partner SET vat_id = 'ATU12345678' WHERE id = $1", [austria]);
  });
  test("Leistung vor dem ersten Steuermodus: Entwurf nennt die Lücke und rechnet sich nach dem Festlegen selbst neu", async () => {
    const earlier = `${Number(today.slice(0, 4)) - 1}-12-20`, period = (validFrom: string) => other.call("POST", `${F}/tax-periods`, { validFrom, scheme: "regular", accounting: "accrual" });
    const partner = (await other.get("/odata/v4/BusinessPartners")).body.value[0].ID;
    let inv = (await other.call("POST", "/api/v1/invoices", { partnerId: partner })).body;
    inv = (await other.call("POST", `/api/v1/invoices/${inv.id}/items`, { name: "Maus", quantity: "2", unit: "Stück", unitPrice: "50", serviceFrom: earlier }, etag(inv))).body;
    expect((await period(today)).status).toBe(201);
    const at = async () => (await other.get(`/api/v1/invoices/${inv.id}`)).body;
    expect(await at()).toMatchObject({ taxModeMissing: true, taxMode: { day: earlier, validFrom: `${earlier.slice(0, 4)}-01-01`, scheme: "regular", accounting: "accrual" }, items: [{ treatment: null, taxReason: "SCHEME_MISSING" }] });
    expect((await period(`${earlier.slice(0, 4)}-01-01`)).status).toBe(201);
    expect(await at()).toMatchObject({ taxModeMissing: false, taxMode: null, totals: { net: "100.00", tax: "19.00" }, items: [{ treatment: "standard" }] });
    // Ohne Zeitraum ist der Fall wieder offen
    for (const x of (await other.get(`${F}/settings`)).body.periods) expect((await other.call("DELETE", `${F}/tax-periods/${x.id}`)).status).toBe(204);
    inv = await at();
    expect(inv.items[0].taxReason).toBe("SCHEME_MISSING");
    expect((await other.call("DELETE", `/api/v1/invoices/${inv.id}`, undefined, etag(inv))).status).toBeLessThan(300);
  });
  test("Kleinunternehmer im anderen Mandanten: Hinweistext ohne Steuer, Schwelle nur als Hinweis", async () => {
    expect((await other.call("POST", `${F}/tax-periods`, { validFrom: "2025-01-01", scheme: "small_business", accounting: "cash" })).status).toBe(201);
    const s = (await other.get(`${F}/settings`)).body;
    await other.call("PATCH", `${F}/settings`, { priorTurnover: "26000.00" }, etag(s.settings));
    expect((await other.get(`${F}/settings`)).body.smallBusiness).toMatchObject({ previousTurnover: "26000.00", currentTurnover: "0" });
    const partner = (await other.get("/odata/v4/BusinessPartners")).body.value[0].ID;
    let inv = (await other.call("POST", "/api/v1/invoices", { partnerId: partner })).body;
    inv = (await other.call("POST", `/api/v1/invoices/${inv.id}/items`, { name: "Beratung", quantity: "1", unit: "Std", unitPrice: "80", serviceFrom: today }, etag(inv))).body;
    expect(inv).toMatchObject({ totals: { tax: "0.00", gross: "80.00" }, items: [{ treatment: "small_business" }], notes: [expect.stringContaining("§ 19")] });
  });
  test("Rechte und Mandantentrennung", async () => {
    const inv = await issued(bakery, ["15"]);
    expect((await technician.get(`/api/v1/invoices/${inv.id}`)).status).toBe(403);
    expect((await technician.get(`${F}/overview`)).status).toBe(403);
    expect((await other.get(`/api/v1/invoices/${inv.id}`)).status).toBe(404);
    expect((await other.get(`/api/v1/invoices/${inv.id}/pdf`)).status).toBe(404);
    expect((await customer.get(`/api/v1/invoices/${inv.id}`)).status).toBe(403);
    expect((await customer.get("/odata/v4/Invoices")).status).toBe(403);
    expect((await accounting.get(`/odata/v4/Invoices?$expand=Partner($select=ID,Name),OpenItem&$filter=Number eq '${inv.number}'`)).body.value[0]).toMatchObject({ Number: inv.number, OpenItem: { OpenAmount: 17.85 } });
  });
});

describe("Kundenportal", () => {
  test("nur eigene festgeschriebene Belege, ohne interne Angaben", async () => {
    const own = await issued(bakery, ["70"], {}, { internalNote: "Vertraulich: Marge prüfen" }), foreign = await issued(office, ["70"]), open = await draft(bakery, [await billable(bakery)]);
    const list = (await customer.get("/api/v1/portal/invoices")).body.value;
    expect(list.map((x: { id: string }) => x.id)).toContain(own.id);
    expect(list.map((x: { id: string }) => x.id)).not.toContain(open.id);
    const detail = await customer.get(`/api/v1/portal/invoices/${own.id}`);
    expect(detail.body).toMatchObject({ number: own.number, open: "83.30", items: [{ net: "70.00", taxRate: "19.00" }] });
    expect(JSON.stringify(detail.body)).not.toMatch(/Vertraulich|dunning|internal|costCenter|taxReason/i);
    for (const id of [foreign.id, open.id]) for (const x of ["", "/pdf", "/xml"]) expect((await customer.get(`/api/v1/portal/invoices/${id}${x}`)).status, x).toBe(404);
    expect((await customer.raw("GET", `/api/v1/portal/invoices/${own.id}/pdf`)).rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    expect((await voss.get(`/api/v1/portal/invoices/${foreign.id}`)).status).toBe(200);
    const items = (await customer.get("/api/v1/portal/open-items")).body;
    expect(items.value.some((x: { number: string }) => x.number === own.number)).toBe(true);
    expect((await accounting.get("/api/v1/portal/invoices")).status).toBe(403);
    await sys.db.asPrincipal({ ...p, partnerId: bakery }, async (c) => { for (const t of ["invoice", "invoice_item", "finance_file", "open_item", "payment"]) expect((await c.query(`SELECT 1 FROM ${t}`)).rowCount, t).toBe(0); });
  });
});

test("Kundenportal: Zahlungsstand, Bankverbindung und Folgebelege, aber keine Ausbuchung und kein Mahnvermerk", async () => {
  const P = "/api/v1/portal/invoices", inv = await issued(bakery, ["100"]), item = inv.openItem.id;
  const state = async (id = inv.id) => (await customer.get(P)).body.value.find((x: { id: string }) => x.id === id);
  const pay = async (amount: string, more: object = {}) => { const r = await accounting.call("POST", `${F}/payments`, { partnerId: bakery, paidOn: today, amount, allocations: [{ openItemId: item, amount, ...more }] }); expect(r.status, JSON.stringify(r.body)).toBe(201); };
  expect(await state()).toMatchObject({ state: "open", open: "119.00", hasPdf: true });
  const first = (await customer.get(`${P}/${inv.id}`)).body;
  expect(first).toMatchObject({ paymentMethod: "transfer", bank: { iban: expect.stringMatching(/^DE\d{20}$/) }, payments: [], corrections: [], corrects: null });
  await sys.owner.query("UPDATE open_item SET due_on = $2 WHERE id = $1", [item, ago(3)]);
  expect((await state()).state).toBe("overdue");
  expect((await customer.get("/api/v1/portal/open-items")).body.value.find((x: { invoiceId: string }) => x.invoiceId === inv.id)).toMatchObject({ state: "overdue" });
  await sys.owner.query("UPDATE open_item SET due_on = $2 WHERE id = $1", [item, addDays(today, 5)]);
  await pay("50.00");
  expect(await state()).toMatchObject({ state: "partial", open: "69.00" });
  await pay("68.00", { writeOff: "1.00", note: "Kulanz nur intern" });
  expect(await state()).toMatchObject({ state: "settled", open: "0.00" });
  const paid = (await customer.get(`${P}/${inv.id}`)).body;
  expect(paid.payments.map((x: { amount: string }) => x.amount)).toEqual(["50.00", "68.00"]);
  expect(Object.keys(paid.payments[0]).sort()).toEqual(["amount", "discount", "kind", "paidOn"]);
  expect(JSON.stringify(paid)).not.toMatch(/Kulanz|writeOff|dunning|reason/i);

  const wrong = await issued(bakery, ["10"]);
  const cancel = await accounting.call("POST", `/api/v1/invoices/${wrong.id}/cancel`, { reason: "Falscher Kunde" }, etag(wrong));
  expect(cancel.status, JSON.stringify(cancel.body)).toBeLessThan(300);
  const [follow] = (await customer.get(`${P}/${wrong.id}`)).body.corrections;
  expect(follow.kind).toBe("cancellation");
  expect((await customer.get(`${P}/${follow.id}`)).body).toMatchObject({ correctsId: wrong.id, corrects: wrong.number });
  expect((await voss.get(`${P}/${follow.id}`)).status).toBe(404);
});

const camt = (entries: { amount: string; text: string; name?: string; e2e?: string }[], id = "A1") => {
  const total = entries.reduce((a, e) => a + Math.round(Number(e.amount) * 100), 100_000);
  const bal = (code: string, cents: number) => `<Bal><Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${(cents / 100).toFixed(2)}</Amt><CdtDbtInd>CRDT</CdtDbtInd></Bal>`;
  return Buffer.from(`<?xml version="1.0"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt><Stmt><Id>${id}</Id><Acct><Id><IBAN>DE02120300000000202051</IBAN></Id></Acct>${bal("OPBD", 100_000)}${bal("CLBD", total)}${entries.map((e) => {
    const out = e.amount.startsWith("-"), role = out ? "Cdtr" : "Dbtr";
    return `<Ntry><Amt Ccy="EUR">${e.amount.replace("-", "")}</Amt><CdtDbtInd>${out ? "DBIT" : "CRDT"}</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts><BookgDt><Dt>${today}</Dt></BookgDt><ValDt><Dt>${today}</Dt></ValDt><NtryDtls><TxDtls><Refs><EndToEndId>${e.e2e ?? "NOTPROVIDED"}</EndToEndId></Refs><RltdPties><${role}><Pty><Nm>${e.name ?? "Unbekannt"}</Nm></Pty></${role}></RltdPties><RmtInf><Ustrd>${e.text}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`;
  }).join("")}</Stmt></BkToCstmrStmt></Document>`);
};
const importFile = (content: Buffer, name = "auszug.xml") => accounting.raw("POST", `${F}/bank-accounts/${account}/statements?fileName=${name}`, { payload: content, headers: { "content-type": "application/octet-stream" } });
const transaction = async (text: string) => (await accounting.get(`${F}/bank-transactions`)).body.value.find((t: { purpose: string }) => t.purpose.includes(text));
const openOf = async (id: string) => (await sys.owner.query("SELECT open_amount FROM open_item WHERE id = $1", [id])).rows[0].open_amount;

describe("Zahlungen und Bank", () => {
  test("CAMT-Import: Vorschlag, Zuordnung unter Sperre, Wiederholung ohne Doppel", async () => {
    const inv = await issued(office, ["500"]);
    const file = camt([{ amount: "595.00", text: `Zahlung ${inv.number}`, name: "Kanzlei Voss" }, { amount: "-12.50", text: "Kontofuehrung" }, { amount: "-12.50", text: "Kontofuehrung" }]);
    expect((await importFile(file)).json()).toMatchObject({ entries: 3, created: 3, skipped: 0 });
    expect((await importFile(file)).json()).toMatchObject({ entries: 3, created: 0, skipped: 3 });
    expect((await importFile(Buffer.from(file.toString().replace("DE02120300000000202051", "DE89370400440532013000")))).json().error.code).toBe("BANK_ACCOUNT_MISMATCH");
    expect((await importFile(Buffer.from(file.toString().replace("595.00", "595.01")))).json().error.code).toBe("BANK_BALANCE");
    expect((await importFile(Buffer.from('<!DOCTYPE x [<!ENTITY a "b">]><x>&a;</x>'))).json().error.code).toBe("XML_DOCTYPE");
    const t = await transaction(inv.number);
    expect(t.suggestions[0]).toMatchObject({ number: inv.number, amount: "595.00", partnerId: office });
    const assign = () => accounting.call("POST", `${F}/bank-transactions/${t.id}/assign`, { allocations: [{ openItemId: t.suggestions[0].itemId, amount: "595.00" }] }, etag(t));
    const results = await Promise.all([assign(), assign(), assign()]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 412, 412]);
    expect(await openOf(t.suggestions[0].itemId)).toBe("0.00");
    await expect(sys.db.asPrincipal(p, (c) => c.query("UPDATE open_item SET open_amount = 5 WHERE id = $1", [t.suggestions[0].itemId]))).rejects.toMatchObject({ code: "NX123" });
  });
  test("gleichzeitige Zahlungen auf denselben Posten überzahlen ihn nie", async () => {
    const item = (await issued(office, ["100"])).openItem.id;
    const pay = () => accounting.call("POST", `${F}/payments`, { partnerId: office, paidOn: today, amount: "80.00", allocations: [{ openItemId: item, amount: "80.00" }] });
    const results = await Promise.all([pay(), pay(), pay()]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await openOf(item)).toBe("39.00");
  });
  test("Skonto nur in der Frist, sonst mit Begründung; Ausbuchung braucht eine Begründung", async () => {
    const inv = await issued(bakery, ["100"], {}, { netDays: 30, discountDays: 10, termsDiscountPercent: "2" }), item = inv.openItem.id;
    const pay = (allocation: object, amount = "116.62") => accounting.call("POST", `${F}/payments`, { partnerId: bakery, paidOn: today, amount, allocations: [{ openItemId: item, amount, ...allocation }] });
    expect((await pay({ discount: "5.00" }, "114.00")).body.error.details[0].code).toBe("DISCOUNT_REASON");
    expect((await pay({ writeOff: "2.38" })).body.error.details[0].code).toBe("WRITE_OFF_REASON");
    expect((await pay({ discount: "2.38" })).status).toBe(201);
    expect(await openOf(item)).toBe("0.00");
  });
  test("Überzahlung wird Guthaben, Verrechnung, Rückzahlung; Rücklastschrift öffnet den Posten wieder", async () => {
    const a = await issued(person, ["100"]), b = await issued(person, ["50"]);
    const over = await accounting.call("POST", `${F}/payments`, { partnerId: person, paidOn: today, amount: "200.00", allocations: [{ openItemId: a.openItem.id, amount: "119.00" }], onAccount: true });
    expect(over.status, JSON.stringify(over.body)).toBe(201);
    const items = async () => (await accounting.get(`${F}/open-items?partnerId=${person}`)).body.value;
    const credit = (await items()).find((x: { kind: string }) => x.kind === "on_account");
    expect(credit.open).toBe("-81.00");
    expect((await accounting.call("POST", `${F}/clearings`, { debitItemId: b.openItem.id, creditItemId: credit.id })).status).toBe(201);
    expect(await openOf(credit.id)).toBe("-21.50");
    expect((await accounting.call("POST", `${F}/payments`, { kind: "refund", partnerId: person, paidOn: today, amount: "-21.50", allocations: [{ openItemId: credit.id, amount: "-21.50" }] })).status).toBe(201);
    expect(await openOf(credit.id)).toBe("0.00");
    // Verbrauchtes Guthaben kann nicht zurückgegeben werden
    expect((await accounting.call("POST", `${F}/payments/${over.body.id}/chargeback`, { returnedOn: today, reason: "Rückgabe" })).body.error.code).toBe("ALLOCATION_INVALID");
    const c = await issued(person, ["10"]);
    const paid = (await accounting.call("POST", `${F}/payments`, { partnerId: person, paidOn: today, amount: "11.90", allocations: [{ openItemId: c.openItem.id, amount: "11.90" }] })).body.id;
    expect((await accounting.call("POST", `${F}/payments/${paid}/chargeback`, { returnedOn: today, fee: "3.00", reason: "Konto erloschen" })).status).toBe(201);
    expect(await openOf(c.openItem.id)).toBe("11.90");
    expect((await accounting.call("POST", `${F}/payments/${paid}/chargeback`, { returnedOn: today, reason: "Doppelt" })).status).toBe(409);
    // Falsch zugeordnet: aufheben, die Zahlung bleibt
    const wrong = (await accounting.call("POST", `${F}/payments`, { partnerId: person, paidOn: today, amount: "11.90", allocations: [{ openItemId: c.openItem.id, amount: "11.90" }] })).body.id;
    expect((await accounting.call("POST", `${F}/payments/${wrong}/release`, { reason: "Falsch zugeordnet" })).status).toBe(204);
    expect(await openOf(c.openItem.id)).toBe("11.90");
    expect((await accounting.call("POST", `${F}/payments/${wrong}/allocations`, { allocations: [{ openItemId: c.openItem.id, amount: "11.90" }] })).status).toBe(204);
  });
  test("Kreditoren: Freigabe erzeugt den Posten, Zahllauf die Datei, danach ist die Freigabe fest", async () => {
    const invoice = await sys.db.asPrincipal(p, async (c) => {
      const x = await createSupplierInvoice(c, p, { supplierId: hoster, supplierNumber: "T-1", invoiceDate: ago(5), receivedOn: ago(4), dueOn: addDays(today, 5), netTotal: "100.00", taxTotal: "19.00", grossTotal: "119.00", channel: "manual", items: [{ name: "Hosting", quantity: "1", unitPrice: "100", netAmount: "100.00", taxRate: "19" }] });
      expect((await c.query("SELECT 1 FROM open_item WHERE supplier_invoice_id = $1", [x.id])).rowCount).toBe(0);
      await c.query("UPDATE supplier_invoice SET status = 'approved' WHERE id = $1", [x.id]);
      return x;
    });
    const item = (await accounting.get(`${F}/open-items?side=payable`)).body.value.find((x: { supplierNumber: string }) => x.supplierNumber === "T-1");
    expect(item.open).toBe("119.00");
    const body = { kind: "transfer", bankAccountId: account, executionOn: addDays(today, 1), items: [{ openItemId: item.id }] };
    const run = (await accounting.call("POST", `${F}/payment-runs`, body)).body;
    expect(run).toMatchObject({ status: "draft", total: "119.00", items: [{ iban: "DE89370400440532013000" }] });
    expect((await accounting.call("POST", `${F}/payment-runs`, body)).status).toBe(409);
    // Der Einkauf hält Freigaben schon selbst fest; NX126 bleibt als zweite Sicherung im Finanzmodul
    await expect(sys.db.asPrincipal(p, (c) => c.query("UPDATE supplier_invoice SET status = 'review' WHERE id = $1", [invoice.id]))).rejects.toMatchObject({ code: "NX114" });
    expect((await accounting.call("POST", `${F}/payment-runs/${run.id}/export`, undefined, etag(run))).body.status).toBe("exported");
    const xml = parseXml((await accounting.raw("GET", `${F}/payment-runs/${run.id}/file`)).body);
    expect(xml.ns).toBe("urn:iso:std:iso:20022:tech:xsd:pain.001.001.09");
    expect(xmlText(xml, "CstmrCdtTrfInitn/GrpHdr/CtrlSum")).toBe("119.00");
    // Der Umsatz findet über die Ende-zu-Ende-Kennung zurück
    await importFile(camt([{ amount: "-119.00", text: "Sammler", e2e: run.items[0].endToEndId }], "A2"));
    const t = await transaction("Sammler");
    expect(t.suggestions[0]).toMatchObject({ itemId: item.id, reasons: expect.arrayContaining(["end_to_end"]) });
    expect((await accounting.call("POST", `${F}/bank-transactions/${t.id}/assign`, { allocations: [{ openItemId: item.id, amount: "119.00" }] }, etag(t))).status).toBe(201);
    expect(await openOf(item.id)).toBe("0.00");
  });
  test("Lastschrift nur mit Gläubiger-ID und aktivem Mandat", async () => {
    const inv = await issued(bakery, ["60"]), body = { kind: "direct_debit", scheme: "CORE", bankAccountId: account, executionOn: addDays(today, 5), items: [{ openItemId: inv.openItem.id }] };
    expect((await accounting.call("POST", `${F}/payment-runs`, body)).body.error.code).toBe("CREDITOR_ID_MISSING");
    const s = (await accounting.get(`${F}/settings`)).body.settings;
    expect((await accounting.call("PATCH", `${F}/settings`, { creditorId: "DE00ZZZ09999999999" }, etag(s))).status).toBe(422);
    expect((await accounting.call("PATCH", `${F}/settings`, { creditorId: "DE98 ZZZ0 9999 9999 99" }, etag(s))).status).toBe(204);
    expect((await accounting.call("POST", `${F}/payment-runs`, body)).body.error.code).toBe("MANDATE_MISSING");
    expect((await accounting.call("POST", `${F}/partners/${bakery}/mandates`, { reference: "M-1", scheme: "CORE", signedOn: ago(10), holder: "Bäckerei Lindental GmbH", iban: "DE89 3704 0044 0532 0130 00" })).status).toBe(201);
    const run = (await accounting.call("POST", `${F}/payment-runs`, body)).body;
    expect(run.items[0]).toMatchObject({ sequence: "FRST", mandateReference: "M-1" });
    const done = (await accounting.call("POST", `${F}/payment-runs/${run.id}/export`, undefined, etag(run))).body;
    expect((await accounting.raw("GET", `${F}/payment-runs/${run.id}/file`)).body).toContain("Baeckerei Lindental GmbH");
    expect((await accounting.call("POST", `${F}/payment-runs/${run.id}/cancel`, { reason: "Nicht eingereicht" }, etag(done))).status).toBe(204);
  });
});

test("Mahnwesen: Vorschlag, Zinsen nach Partnerart, Sperre, Freigabe je Stufe, Veraltetes wird abgelehnt", async () => {
  const s = (await accounting.get(`${F}/settings`)).body.settings;
  await accounting.call("PATCH", `${F}/settings`, { dunningInterest: true }, etag(s));
  const run = (await accounting.call("POST", `${F}/dunning-runs`)).body;
  const by = (name: string) => run.notices.find((x: { partnerName: string }) => x.partnerName === name);
  // Demodaten: Kanzlei seit 44 Tagen, Privatperson seit 26 Tagen überfällig
  expect(by("Kanzlei Voss & Partner")).toMatchObject({ consumer: false, level: 1, items: [{ open: "1008.80", interestFrom: ago(13) }] });
  // Zum 1. Januar und 1. Juli beginnt ein neuer Abschnitt, weil sich der Basiszins ändern kann
  expect(by("Kanzlei Voss & Partner").items[0].periods.reduce((n: number, x: { days: number }) => n + x.days, 0)).toBe(14);
  // 1008,80 × (Basiszins + 9 %) × Tage / 365, je Abschnitt gerundet; der Basiszins hängt vom Tag des Testlaufs ab
  const BASE: Record<string, number> = { "2026-2": 1.52, "2027-1": 2.02 }, half = (day: string) => `${day.slice(0, 4)}-${day.slice(5, 7) < "07" ? 1 : 2}`;
  const expected = by("Kanzlei Voss & Partner").items[0].periods.reduce((n: number, x: { from: string; days: number }) => n + Math.round(1008.8 * (BASE[half(x.from)]! + 9) * x.days / 365) / 100, 0);
  expect(Number(by("Kanzlei Voss & Partner").interestTotal)).toBeCloseTo(expected, 2);
  expect(by("Tarek Yilmaz")).toMatchObject({ consumer: true, interestTotal: "0.00" });
  expect((await accounting.call("POST", `${F}/dunning-runs`)).status).toBe(409);
  // Die Mahnung steht im Belegfluss der gemahnten Rechnung
  const { invoiceId } = (await sys.owner.query('SELECT invoice_id AS "invoiceId" FROM open_item WHERE id = $1', [by("Kanzlei Voss & Partner").items[0].openItemId])).rows[0];
  expect((await accounting.get(`/api/v1/document-flow/invoice/${invoiceId}`)).body.nodes).toContainEqual(expect.objectContaining({ depth: 1, type: "dunning", id: by("Kanzlei Voss & Partner").id, number: run.number, status: "proposed", route: "finance/dunning" }));
  const pdf = (id: string) => accounting.raw("GET", `${F}/dunning-notices/${id}/pdf`);
  expect((await pdf(by("Tarek Yilmaz").id)).statusCode).toBe(200);
  // Zahlung nach dem Vorschlag macht ihn ungültig
  const item = by("Tarek Yilmaz").items[0];
  const paid = (await accounting.call("POST", `${F}/payments`, { partnerId: person, paidOn: today, amount: "10.00", allocations: [{ openItemId: item.openItemId, amount: "10.00" }] })).body.id;
  expect((await accounting.call("POST", `${F}/dunning-runs/${run.id}/release`, { send: false }, etag(run))).body.error.code).toBe("DUNNING_OUTDATED");
  await accounting.call("POST", `${F}/payments/${paid}/release`, { reason: "Falscher Posten" });
  await accounting.call("PATCH", `${F}/dunning-notices/${by("Tarek Yilmaz").id}`, { selected: false }, etag(by("Tarek Yilmaz")));
  expect((await accounting.call("POST", `${F}/dunning-runs/${run.id}/release`, { send: true }, etag(run))).body.error.code).toBe("MAIL_OFF");
  const done = (await accounting.call("POST", `${F}/dunning-runs/${run.id}/release`, { send: false }, etag(run))).body;
  expect(done).toMatchObject({ status: "released", releasedBy: "Robin Sommer" });
  const { rows } = await sys.owner.query("SELECT b.name, o.dunning_level, o.version, o.id FROM open_item o JOIN business_partner b ON b.id = o.partner_id WHERE o.due_on < $1 AND o.open_amount > 0 AND o.side = 'receivable' ORDER BY b.name", [today]);
  expect(rows.map((r) => [r.name, r.dunning_level])).toEqual([["Kanzlei Voss & Partner", 1], ["Tarek Yilmaz", 0]]);
  // Frist der ersten Stufe läuft noch; der ausgenommene Posten wird gesperrt
  expect((await accounting.call("PATCH", `${F}/open-items/${rows[1].id}`, { dunningBlocked: true }, etag(rows[1]))).status).toBe(422);
  expect((await accounting.call("PATCH", `${F}/open-items/${rows[1].id}`, { dunningBlocked: true, dunningNote: "Reklamation" }, etag(rows[1]))).status).toBe(204);
  expect((await accounting.call("POST", `${F}/dunning-runs`)).body.error.code).toBe("DUNNING_NOTHING_DUE");
});

test("E-Mail: Rechnung geht nur bei eingerichtetem Versand hinaus und trägt den Beleg als Anhang", async () => {
  const inv = await issued(bakery, ["33"]), send = () => accounting.call("POST", `/api/v1/invoices/${inv.id}/send`, {});
  expect((await send()).body.error.code).toBe("MAIL_OFF");
  await sys.owner.query("UPDATE mail_settings SET mode = 'record', from_name = 'Nordlicht', from_address = 'rechnung@nordlicht.example', bound_origin = $2 WHERE tenant_id = $1", [p.tenantId, sys.config.publicUrl.origin]);
  expect((await send()).body).toEqual({ status: "recorded", recipient: "info@lindental.example" });
  const { rows } = await sys.owner.query("SELECT m.subject, m.body, f.name FROM mail_file x JOIN mail_outbound m ON m.id = x.mail_id JOIN finance_file f ON f.id = x.file_id WHERE x.invoice_id = $1", [inv.id]);
  expect(rows).toEqual([{ subject: `Rechnung ${inv.number} von Nordlicht IT-Service GmbH`, body: expect.stringContaining("39,27 €"), name: `Rechnung ${inv.number}.pdf` }]);
  // Mehrere auf einmal: Was schon hinausging, geht nicht ein zweites Mal; nur Aufgezeichnetes zählt nicht als gesendet
  const unsent = async () => { const r = await accounting.call("POST", `/api/v1/invoices/${inv.id}/send`, { onlyUnsent: true }); return r.body.error?.code ?? r.body.status; };
  expect(await unsent()).toBe("recorded");
  await sys.owner.query("UPDATE mail_outbound SET status = 'sent' WHERE id IN (SELECT mail_id FROM mail_file WHERE invoice_id = $1)", [inv.id]);
  expect(await unsent()).toBe("INVOICE_SENT");
  expect((await send()).body.status).toBe("recorded"); // einzeln bleibt es möglich
  await sys.owner.query("UPDATE mail_settings SET mode = 'off' WHERE tenant_id = $1", [p.tenantId]);
});

describe("Empfang von E-Rechnungen", () => {
  const party = { street: "Weg 1", postalCode: "60326", city: "Frankfurt", country: "DE" };
  const cii = (number: string) => writeCii({
    profile: "zugferd", number, typeCode: "380", date: ago(3), dueOn: addDays(today, 10), currency: "EUR", buyerReference: "K-1", orderReference: "", notes: [], preceding: [], seller: { name: "Serverwerk Hosting GmbH", ...party, vatId: "DE136695976", taxNumber: "", email: "a@b.example" },
    buyer: { name: "Nordlicht IT-Service GmbH", ...party, vatId: "", email: "" }, shipTo: null, payment: { method: "transfer", iban: "DE89370400440532013000", bic: "", holder: "Serverwerk Hosting GmbH", creditorId: "", mandateReference: "", debtorIban: "" }, termsText: "", discount: null, discountPercent: "0",
    lines: [{ name: "Hosting", description: "", articleNumber: "", quantity: "2.000", unitCode: "MON", unitPrice: "50.0000", discountPercent: "0", netAmount: "100.00", serviceFrom: ago(30), serviceTo: ago(1), category: "S", rate: "19.00" }],
    exemptionReasons: {}, totals: { lineTotal: "100.00", discount: "0.00", net: "100.00", tax: "19.00", gross: "119.00", groups: [{ category: "S", rate: "19.00", lineTotal: "100.00", discount: "0.00", base: "100.00", tax: "19.00" }] },
  } as Parameters<typeof writeCii>[0]);
  const upload = (content: Buffer | string, name = "rechnung.xml") => accounting.raw("POST", `${F}/einvoices?fileName=${name}`, { payload: content, headers: { "content-type": "application/octet-stream" } });
  test("Upload, Dublette, Übernahme als Eingangsrechnung; Original bleibt bitgleich", async () => {
    const xml = cii("SW-77"), first = await upload(xml);
    expect(first.statusCode, first.body).toBe(201);
    expect((await upload(xml)).statusCode).toBe(200);
    const id = first.json().id, e = (await accounting.get(`${F}/einvoices/${id}`)).body;
    expect(e).toMatchObject({ status: "new", supplierId: hoster, gross: "119.00", syntax: "cii", issues: [], content: { lines: [{ name: "Hosting" }] }, checks: [] });
    const original = await accounting.raw("GET", `${F}/einvoices/${id}/original`);
    expect(original.body).toBe(xml);
    expect(original.headers["content-disposition"]).toMatch(/^attachment/);
    const done = await accounting.call("POST", `${F}/einvoices/${id}/accept`, { supplierId: hoster }, etag(e));
    expect(done.status, JSON.stringify(done.body)).toBe(201);
    const { rows } = await sys.owner.query("SELECT s.status, s.channel, s.gross_total, i.quantity, i.unit FROM supplier_invoice s JOIN supplier_invoice_item i ON i.invoice_id = s.id WHERE s.id = $1", [done.body.id]);
    expect(rows).toEqual([{ status: "received", channel: "e_invoice", gross_total: "119.00", quantity: "2.000", unit: "Monat" }]);
    // Gleiche Rechnungsnummer in anderer Datei
    const second = (await upload(`${xml}\n`)).json().id, dup = (await accounting.get(`${F}/einvoices/${second}`)).body;
    expect(dup.duplicateOf).toBe(done.body.number);
    expect((await accounting.call("POST", `${F}/einvoices/${second}/accept`, { supplierId: hoster }, etag(dup))).body.error.code).toBe("EINVOICE_DUPLICATE");
    expect((await accounting.call("POST", `${F}/einvoices/${second}/reject`, { reason: "Doppelt gesendet" }, etag(dup))).status).toBe(204);
  });
  test("ZUGFeRD-PDF wird gelesen; Angriffe und fremde Formate werden abgewiesen", async () => {
    const inv = await issued(bakery, ["77"]), pdf = (await accounting.raw("GET", `/api/v1/invoices/${inv.id}/pdf`)).rawPayload;
    const r = await upload(pdf, "beleg.pdf");
    expect(r.statusCode, r.body).toBe(201);
    expect((await accounting.get(`${F}/einvoices/${r.json().id}`)).body).toMatchObject({ container: "pdf", number: inv.number });
    const bomb = `<!DOCTYPE a [<!ENTITY x "aaaaaaaaaa"><!ENTITY y "&x;&x;&x;">]><a>&y;</a>`, xxe = `<?xml version="1.0"?><!DOCTYPE a SYSTEM "file:///etc/passwd"><a/>`;
    for (const x of [bomb, xxe]) expect((await upload(x)).json().error.code).toBe("XML_DOCTYPE");
    expect((await upload("<a/>")).json().error.code).toBe("EINVOICE_FORMAT");
    expect((await upload("kein xml")).json().error.code).toBe("XML_INVALID");
    expect((await upload(Buffer.from("%PDF-1.4 leer"))).json().error.code).toBe("EINVOICE_NONE");
    expect((await technician.raw("POST", `${F}/einvoices?fileName=x`, { payload: "x", headers: { "content-type": "application/octet-stream" } })).statusCode).toBe(403);
  });
});

test("E-Rechnung aus der Prüfablage: Anhang wird übernommen, defekte Datei benannt", async () => {
  const xml = (await accounting.raw("GET", `/api/v1/invoices/${(await issued(bakery, ["88"])).id}/xml`)).body as string;
  const part = (name: string, content: string) => `--b\r\nContent-Type: application/xml; name="${name}"\r\nContent-Disposition: attachment; filename="${name}"\r\nContent-Transfer-Encoding: base64\r\n\r\n${Buffer.from(content).toString("base64")}\r\n`;
  const raw = Buffer.from(`From: lieferant@example.org\r\nTo: rechnung@nordlicht.example\r\nSubject: Rechnung\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nAnbei\r\n${part("gut.xml", xml)}${part("kaputt.xml", "<a>")}--b--\r\n`);
  const key = randomUUID();
  await writeFile(join(sys.files, key), raw);
  const id = (await sys.owner.query("INSERT INTO mail_inbound (tenant_id, message_ref, from_address, status, raw_storage, raw_key) VALUES ($1,'x@example.org','lieferant@example.org','review','local',$2) RETURNING id", [p.tenantId, key])).rows[0].id;
  expect((await accounting.call("POST", `${F}/einvoices/from-mail/${id}`)).status).toBe(403);
  const r = await owner.call("POST", `${F}/einvoices/from-mail/${id}`);
  expect(r.body.value).toEqual([{ fileName: "gut.xml", id: expect.any(String), created: true }, { fileName: "kaputt.xml", error: "XML_INVALID" }]);
  expect((await owner.call("POST", `${F}/einvoices/from-mail/${id}`)).body.value[0]).toMatchObject({ created: false });
});

// Läuft nur, wo infra/einvoice/fetch-validators.sh die Prüfwerkzeuge abgelegt hat; sonst als übersprungen sichtbar
const tools = process.env.EINVOICE_TOOLS_DIR;
test.skipIf(!tools)("Offizielle Prüfung: KoSIT-Validator und veraPDF nehmen Belege an und erkennen einen Fehler", async () => {
  const einvoiceTools = { directory: tools!, java: process.env.EINVOICE_JAVA ?? "java" };
  const x = await issued(office, ["100"], {}, { discountPercent: "5" });
  const files = async (id: string) => ({ xml: (await accounting.raw("GET", `/api/v1/invoices/${id}/xml`)).rawPayload, pdf: (await accounting.raw("GET", `/api/v1/invoices/${id}/pdf`)).rawPayload });
  const f = await files(x.id);
  expect(await checkXml(einvoiceTools, f.xml)).toMatchObject({ result: "accepted", messages: [] });
  expect(await checkPdf(einvoiceTools, f.pdf)).toMatchObject({ result: "accepted", messages: [] });
  const wrong = await checkXml(einvoiceTools, Buffer.from(f.xml.toString().replace(/(<ram:GrandTotalAmount>)[^<]+/, "$1999.99")));
  expect(wrong).toMatchObject({ result: "rejected", messages: expect.arrayContaining([expect.objectContaining({ code: "BR-CO-15" })]) });
  // Gleicher Weg wie im Betrieb: Aufgabe nach dem Festschreiben, Protokoll am Beleg
  sys.config.einvoiceTools = einvoiceTools;
  const y = await issued(office, ["10"]);
  await sys.worker.drain();
  delete sys.config.einvoiceTools;
  expect((await invoiceOf(y.id)).checks).toEqual(expect.arrayContaining([expect.objectContaining({ target: "xml", result: "accepted" }), expect.objectContaining({ target: "pdf", result: "accepted" })]));
}, 300_000);

describe("Buchführung", () => {
  // Vorjahr eingeschlossen: Anfang Januar liegen die Belege des Testlaufs noch im alten Jahr
  const ledgerFrom = `${Number(today.slice(0, 4)) - 1}-01-01`;
  const balances = async () => Object.fromEntries((await accounting.get(`${F}/ledger/balances?from=${ledgerFrom}&to=${today}`)).body.value.map((b: { number: string; closing: string }) => [b.number, b.closing]));
  test("Einschalten bucht nach; Salden stimmen mit den offenen Posten überein; Export und Abschluss", async () => {
    const s = (await accounting.get(`${F}/settings`)).body.settings, from = ledgerFrom;
    expect((await accounting.call("POST", `${F}/ledger/journal`, { postedOn: today, text: "x", lines: [] })).status).toBe(400);
    const on = await accounting.call("POST", `${F}/ledger/activate`, { chart: "SKR03", from }, etag(s));
    expect(on.status, JSON.stringify(on.body)).toBe(204);
    await sys.worker.drain();
    const open = async (side: string) => (await sys.owner.query("SELECT sum(open_amount)::text AS n FROM open_item WHERE side = $1 AND tenant_id = $2", [side, p.tenantId])).rows[0].n;
    let b = await balances();
    expect(b["1400"]).toBe(await open("receivable"));
    expect(`-${b["1600"]}`.replace("--", "")).toBe(await open("payable"));
    const sums = (await sys.owner.query("SELECT sum(debit) = sum(credit) AS ok, count(*)::int AS n FROM journal_line")).rows[0];
    expect(sums.ok).toBe(true);
    expect(sums.n).toBeGreaterThan(50);
    // Laufender Betrieb bucht mit; Umsatzsteuer laut Konten = laut Belegen abzüglich Skonto
    const inv = await issued(bakery, ["100"], {}, { netDays: 30, discountDays: 10, termsDiscountPercent: "2" }), before = await balances();
    await accounting.call("POST", `${F}/payments`, { partnerId: bakery, paidOn: today, amount: "116.62", allocations: [{ openItemId: inv.openItem.id, amount: "116.62", discount: "2.38" }] });
    b = await balances();
    const change = (k: string) => (Number(b[k] ?? 0) - Number(before[k] ?? 0)).toFixed(2);
    expect([change("1200"), change("1400"), change("8736"), change("1776")]).toEqual(["116.62", "-119.00", "2.00", "0.38"]);
    expect(b["1400"]).toBe(await open("receivable"));
    // Die Rechnung nennt ihre Buchung und die ihrer Zahlung
    expect(await invoiceOf(inv.id)).toMatchObject({ ledger: true, entries: [{ source: "invoice", total: "119.00" }, { source: "payment" }] });

    const settings = (await accounting.get(`${F}/settings`)).body, bank = settings.accounts.find((a: { role: string }) => a.role === "bank"), fee = settings.accounts.find((a: { role: string }) => a.role === "bank_fee");
    const manual = (debit: string, credit: string, postedOn = today) => accounting.call("POST", `${F}/ledger/journal`, { postedOn, text: "Kontoführung", lines: [{ accountId: fee.id, debit, credit: "0" }, { accountId: bank.id, debit: "0", credit }] });
    expect((await manual("5.00", "4.99")).body.error.code).toBe("JOURNAL_UNBALANCED");
    const entry = await manual("5.00", "5.00");
    expect(entry.status).toBe(201);
    expect((await accounting.call("POST", `${F}/ledger/journal/${entry.body.id}/reverse`, { postedOn: today, reason: "Falsches Konto" })).status).toBe(201);
    expect((await accounting.call("POST", `${F}/ledger/journal/${entry.body.id}/reverse`, { postedOn: today, reason: "Nochmal" })).status).toBe(409);
    await expect(sys.owner.query("UPDATE journal_line SET debit = 1")).rejects.toThrow();
    await expect(sys.db.asPrincipal(p, (c) => c.query("INSERT INTO journal_entry (tenant_id, entry_no, posted_on, source_type, text, created_by_name) VALUES ($1, 999999, $2, 'manual', 'leer', 'x')", [p.tenantId, today]))).rejects.toMatchObject({ code: "NX124" });

    const month = (await accounting.get(`${F}/ledger/periods`)).body.value.at(-1);
    expect((await accounting.call("PUT", `${F}/ledger/periods/${month.id}`, { status: "closed" }, etag(month))).status).toBe(204);
    expect((await manual("1.00", "1.00", month.month)).body.error.code).toBe("PERIOD_CLOSED");

    // DATEV nimmt je Stapel nur ein Wirtschaftsjahr; im Januar stehen die Belege des Testlaufs noch im alten
    const query = today.slice(5, 7) === "01" ? `from=${from}&to=${from.slice(0, 4)}-12-31` : `from=${today.slice(0, 4)}-01-01&to=${today}`;
    expect((await accounting.get(`${F}/exports/datev?${query}`)).body.error.code).toBe("DATEV_NUMBERS");
    await accounting.call("PATCH", `${F}/settings`, { consultantNumber: "1001", clientNumber: "1" }, etag(settings.settings));
    const extf = await accounting.raw("GET", `${F}/exports/datev?${query}`);
    const lines = extf.rawPayload.toString("latin1").split("\r\n");
    expect(lines[0]).toMatch(/^"EXTF";700;21;"Buchungsstapel";13;\d{17};/);
    expect(lines.length).toBeGreaterThan(30);
    const zip = (await accounting.raw("GET", `${F}/exports/audit?${query}`)).rawPayload;
    expect(zip.subarray(0, 4).toString("latin1")).toBe("PK\x03\x04");
    expect(zip.includes("belege/Rechnung 4100001.pdf")).toBe(true);
    expect(zip.includes("pruefsummen.csv")).toBe(true);
  }, 60_000);
  test("Ist-Versteuerung: Steuer wird erst mit der Zahlung fällig", async () => {
    // Wechsel nur ab einem Tag ohne festgeschriebene Rechnungen
    expect((await accounting.call("POST", `${F}/tax-periods`, { validFrom: today, scheme: "regular", accounting: "cash" })).body.error.code).toBe("TAX_PERIOD_USED");
    await sys.owner.query("INSERT INTO tax_period (tenant_id, valid_from, scheme, accounting) VALUES ($1,$2,'regular','cash')", [p.tenantId, today]);
    const before = await balances(), inv = await issued(office, ["100"]);
    const value = async (k: string) => (Number((await balances())[k] ?? 0) - Number(before[k] ?? 0)).toFixed(2);
    expect([await value("1766"), await value("1776")]).toEqual(["-19.00", "0.00"]);
    await accounting.call("POST", `${F}/payments`, { partnerId: office, paidOn: today, amount: "59.50", allocations: [{ openItemId: inv.openItem.id, amount: "59.50" }] });
    expect([await value("1766"), await value("1776")]).toEqual(["-9.50", "-9.50"]);
  });
});

test("Übersicht rechnet aus Belegen", async () => {
  const o = (await accounting.get(`${F}/overview`)).body;
  expect(o.weeks).toHaveLength(12);
  expect(o.revenue).toHaveLength(12);
  const { rows } = await sys.owner.query("SELECT sum(net_total)::text AS n FROM invoice WHERE status = 'issued' AND tenant_id = $1 AND invoice_date >= date_trunc('month', $2::date)", [p.tenantId, today]);
  expect(o.revenue.at(-1).net).toBe(rows[0].n);
});

test("PDF-Sammlung: nur festgeschriebene Rechnungen des Mandanten, höchstens 100, mit Eintrag im Protokoll", async () => {
  const a = await issued(bakery, ["11"]), b = await issued(bakery, ["12"]), url = (...ids: string[]) => `${F}/exports/invoices?ids=${ids.join(",")}`;
  const draft = (await sys.owner.query("SELECT id FROM invoice WHERE status = 'draft' LIMIT 1")).rows[0]?.id as string | undefined;
  const zip = await accounting.raw("GET", url(a.id, b.id, ...(draft ? [draft] : [])));
  expect([zip.statusCode, zip.headers["content-type"], zip.headers["content-disposition"]]).toEqual([200, "application/zip", expect.stringMatching(/Rechnungen_\d{4}-\d\d-\d\d\.zip/)]);
  // Eintrag im Inhaltsverzeichnis der ZIP-Datei: Kennung, 42 Byte Kopf, Name
  const names = zip.rawPayload.toString("latin1").split("PK\u0001\u0002").slice(1).map((entry) => entry.slice(42, entry.indexOf(".pdf") + 4));
  expect(names).toEqual([`Rechnung ${a.number}.pdf`, `Rechnung ${b.number}.pdf`]);
  expect((await sys.owner.query("SELECT changes FROM audit_event WHERE action = 'export' AND entity = 'invoice' ORDER BY seq DESC LIMIT 1")).rows[0].changes).toEqual({ files: { new: 2 } });
  if (draft) expect((await accounting.get(url(draft))).status).toBe(404);
  expect((await accounting.get(url(...Array.from({ length: 101 }, () => a.id)))).status).toBe(400);
  expect((await technician.get(url(a.id))).status).toBe(403);
  expect((await other.get(url(a.id))).status).toBe(404);
});

test("Eigener Kreis für Storno und Korrektur; gleichzeitig festgeschrieben, bleibt die Kette ganz. Ein Wechsel des Kreises ist keine Lücke, eine fehlende Nummer schon", async () => {
  const seals = async () => (await accounting.get(`${F}/seals`)).body, first = [await issued(office, ["10"]), await issued(office, ["10"]), await issued(office, ["10"])];
  const drafts = await Promise.all([1, 2, 3].map(async () => draft(office, [await billable(office)])));
  const done = await Promise.all([...drafts.map((d) => issue(d)), ...first.map((x) => accounting.call("POST", `/api/v1/invoices/${x.id}/cancel`, { reason: "Falscher Empfänger" }, etag(x)))]);
  expect(done.map((r) => r.status)).toEqual([200, 200, 200, 201, 201, 201]);
  expect(done.map((r) => r.body.number.slice(0, 2))).toEqual(["41", "41", "41", "51", "51", "51"]);
  expect(await seals()).toMatchObject({ ok: true, findings: [] });
  const range = (prefix: string, next: number) => sys.owner.query("UPDATE number_range SET prefix = $2, next_value = $3 WHERE object = 'invoice' AND tenant_id = $1", [p.tenantId, prefix, next]);
  const kept = (await sys.owner.query("SELECT next_value::int AS n FROM number_range WHERE object = 'invoice' AND tenant_id = $1", [p.tenantId])).rows[0].n as number;
  await range("RE-", 100001);
  expect([(await issued(office, ["10"])).number, (await issued(office, ["10"])).number]).toEqual(["RE-100001", "RE-100002"]);
  await range("", kept);
  expect((await issued(office, ["10"])).number).toBe(String(kept));
  expect(await seals()).toMatchObject({ ok: true, findings: [] });
  await range("", kept + 2);
  await issued(office, ["10"]);
  expect((await seals()).findings).toEqual([{ number: String(kept + 2), code: "NUMBER_GAP" }]);
});
