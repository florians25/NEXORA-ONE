import { addDays, decodeXml, localDay, parseXml, readEInvoice, writeCii, writeUbl, xmlAll, xmlText } from "@nexora/domain";
import { afterAll, beforeAll, expect, test } from "vitest";
import { ublCases } from "../../../packages/domain/test/ubl-cases.ts";
import { checkXml } from "../src/modules/finance/validator.ts";
import { startTestSystem, type TestClient } from "./harness.ts";

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
let sys: Awaited<ReturnType<typeof startTestSystem>>, owner: TestClient, books: TestClient, customer: TestClient, bakery: string;
const F = "/api/v1/finance", I = "/api/v1/invoices", today = localDay(Date.now(), "Europe/Berlin"), etag = (x: Json) => ({ "if-match": `W/"${x.version}"` });
const ok = async (r: Promise<{ status: number; body: Json }>, status = 200) => { const x = await r; expect(x.status, JSON.stringify(x.body)).toBe(status); return x.body; };
const tools = process.env.EINVOICE_TOOLS_DIR, kosit = (xml: Buffer) => checkXml({ directory: tools!, java: process.env.EINVOICE_JAVA ?? "java" }, xml);

beforeAll(async () => {
  sys = await startTestSystem();
  [owner, books, customer] = await Promise.all(["inhaber@nordlicht.example", "buchhaltung@nordlicht.example", "mara@lindental.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient];
  bakery = (await sys.owner.query("SELECT id FROM business_partner WHERE name = 'Bäckerei Lindental GmbH'")).rows[0].id;
  await ok(owner.call("POST", `${F}/release`, { advisorName: "Test-Steuerberatung", approvedOn: addDays(today, -100), scope: "Testfreigabe", scheme: "regular", accounting: "accrual", treatments: ["standard", "reduced"], confirmed: true }), 201);
  await sys.worker.drain();
}, 60_000);
afterAll(() => sys.stop());

const format = async (invoiceFormat: string | null) => { const f = await ok(books.get(`${F}/partners/${bakery}`)); return books.call("PUT", `${F}/partners/${bakery}`, { invoiceFormat }, etag(f)); };
const draft = async (lines: Json[], more: Json = {}, patch: Json = {}) => {
  let inv = await ok(books.call("POST", I, { partnerId: bakery, ...more }), 201);
  for (const l of lines) inv = await ok(books.call("POST", `${I}/${inv.id}/items`, { unit: "Stück", quantity: "1", serviceFrom: today, ...l }, etag(inv)));
  return ok(books.call("PATCH", `${I}/${inv.id}`, { buyerReference: "04011000-1234512345-06", ...patch }, etag(inv)));
};
const xmlOf = async (id: string) => (await books.raw("GET", `${I}/${id}/xml`)).rawPayload;
let first: Json;

test("Einstellung je Kunde: nur bekannte Formate; der Entwurf übernimmt UBL", async () => {
  expect((await format("ubl")).status).toBe(400);
  await ok(format("xrechnung_ubl"));
  expect((await ok(books.get(`${F}/partners/${bakery}`))).invoiceFormat).toBe("xrechnung_ubl");
  const inv = await draft([{ name: "Switch", quantity: "3", unitPrice: "33.3350" }, { name: "Handbuch", unitPrice: "50", taxClass: "reduced" }, { name: "Kulanz", unitPrice: "0" }], {}, { discountPercent: "10", termsDiscountPercent: "2", discountDays: 10, netDays: 30 });
  expect(inv).toMatchObject({ format: "xrechnung_ubl", issues: [] });
  expect(parseXml(decodeXml(await xmlOf(inv.id))).name).toBe("Invoice");
  first = await ok(books.call("POST", `${I}/${inv.id}/issue`, undefined, etag(inv)));
});

test("Festschreiben archiviert genau die UBL-Datei; Portal, Mail und Folgebeleg nutzen sie, ein Formatwechsel ändert nichts", async () => {
  const xml = await xmlOf(first.id), root = parseXml(decodeXml(xml));
  expect([root.name, xmlText(root, "CustomizationID")]).toEqual(["Invoice", "urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0"]);
  expect(readEInvoice(root)).toMatchObject({ syntax: "ubl", number: first.number, net: "135.01", tax: "20.25", gross: "155.26", issues: [] });
  // Das PDF ist nur Ansicht und trägt keine zweite Rechnungsdatei
  expect((await books.raw("GET", `${I}/${first.id}/pdf`)).rawPayload.includes("factur-x.xml")).toBe(false);
  await ok(format("zugferd"));
  expect((await xmlOf(first.id)).equals(xml)).toBe(true);
  expect((await ok(books.get(`${I}/${first.id}`))).format).toBe("xrechnung_ubl");
  expect((await books.call("PATCH", `${I}/${first.id}`, { format: "xrechnung" }, etag(first))).status).toBe(409);
  await expect(sys.owner.query("UPDATE invoice SET format = 'xrechnung' WHERE id = $1", [first.id])).rejects.toThrow();
  expect((await customer.raw("GET", `/api/v1/portal/invoices/${first.id}/xml`)).rawPayload.equals(xml)).toBe(true);
  await sys.owner.query("UPDATE mail_settings SET mode = 'record', from_name = 'Nordlicht', from_address = 'rechnung@nordlicht.example', bound_origin = $1", [sys.config.publicUrl.origin]);
  await ok(books.call("POST", `${I}/${first.id}/send`, { recipient: "eingang@lindental.example" }));
  const sent = (await sys.owner.query("SELECT f.mime, f.content FROM mail_file m JOIN finance_file f ON f.id = m.file_id WHERE m.invoice_id = $1 ORDER BY f.mime", [first.id])).rows;
  expect(sent.map((x) => x.mime)).toEqual(["application/pdf", "application/xml"]);
  expect(sent[1].content.equals(xml)).toBe(true);
  const storno = await ok(books.call("POST", `${I}/${first.id}/cancel`, { reason: "Falscher Empfänger" }, etag(first)), 201), follow = parseXml(decodeXml(await xmlOf(storno.id)));
  expect([follow.name, xmlText(follow, "InvoiceTypeCode"), xmlAll(follow, "BillingReference/InvoiceDocumentReference/ID")[0]?.text]).toEqual(["Invoice", "384", first.number]);
  expect(await ok(books.get(`${F}/seals`))).toMatchObject({ ok: true, findings: [] });
});

// Läuft nur, wo infra/einvoice/fetch-validators.sh die Prüfwerkzeuge abgelegt hat; sonst als übersprungen sichtbar
test.skipIf(!tools)("KoSIT nimmt die festgeschriebene Rechnung an und lehnt eine verfälschte ab", async () => {
  const xml = await xmlOf(first.id);
  expect(await kosit(xml)).toMatchObject({ result: "accepted", messages: [] });
  const wrong = await kosit(Buffer.from(xml.toString().replace(/(<cbc:TaxInclusiveAmount[^>]*>)[^<]+/, "$1999.99")));
  expect(wrong).toMatchObject({ result: "rejected", messages: expect.arrayContaining([expect.objectContaining({ code: "BR-CO-15" })]) });
}, 120_000);
test.skipIf(!tools).each(ublCases.map((x) => [x.name, x] as const))("KoSIT nimmt an: %s", async (_name, { invoice }) => {
  expect(await kosit(Buffer.from(writeUbl(invoice)))).toMatchObject({ result: "accepted", messages: [] });
}, 120_000);
// Der Satz in der Steueraufstellung fehlte in der CII-Fassung: XRechnung verlangt ihn auch bei nicht steuerbaren Umsätzen
test.skipIf(!tools)("KoSIT nimmt nicht steuerbare Umsätze auch in der CII-Fassung an", async () => {
  expect(await kosit(Buffer.from(writeCii(ublCases.find((x) => x.name === "nicht steuerbar")!.invoice)))).toMatchObject({ result: "accepted", messages: [] });
}, 120_000);
