import { randomUUID } from "node:crypto";
import { add, addDays, localDay } from "@nexora/domain";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

// Durchgängiger Geschäftsvorfall über alle ERP-Module, nur über die öffentliche API: Angebot → Annahme im Portal → Auftrag → Bestellung → Wareneingang → Teillieferungen → Rechnung → Zahlung
const O = "/odata/v4", R = "/api/v1", today = localDay(Date.now(), "Europe/Berlin"), any = { "if-match": "*" };
let sys: TestSystem;
let owner: TestClient, sales: TestClient, books: TestClient, mara: TestClient, voss: TestClient;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ok = async (call: Promise<{ status: number; body: any }>, status = 200) => { const r = await call; expect(r.status, JSON.stringify(r.body).slice(0, 400)).toBe(status); return r.body; };
const tag = (x: { version: number }) => ({ "if-match": `W/"${x.version}"` });

beforeAll(async () => {
  sys = await startTestSystem();
  [owner, sales, books, mara, voss] = await Promise.all(["inhaber@nordlicht.example", "vertrieb@nordlicht.example", "buchhaltung@nordlicht.example", "mara@lindental.example", "h.voss@voss-partner.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
}, 60_000);
afterAll(() => sys?.stop());

test("vom Angebot bis zur bezahlten Rechnung mit lückenlosem Belegfluss", async () => {
  const find = async (set: string, name: string) => (await ok(owner.get(`${O}/${set}?$filter=startswith(Name,'${name}')`))).value[0].ID as string;
  const bakery = await find("BusinessPartners", "Bäckerei"), supplier = await find("BusinessPartners", "Alpen");
  const product = (await ok(owner.call("POST", `${O}/Products`, { Kind: "goods", Name: "Prüf-Router", Unit: "Stück", SalesPrice: "200", PurchasePrice: "120", Stocked: true }), 201)).ID as string;

  // Angebot und Annahme durch den Kunden
  const created = await ok(sales.call("POST", `${O}/SalesDocuments`, { PartnerID: bakery, Title: "Router für zwei Filialen" }), 201);
  const { document: draft } = await ok(sales.call("PUT", `${R}/sales/documents/${created.ID}/items`, {
    items: [{ kind: "item", productId: product, name: "Prüf-Router", quantity: "3", unitPrice: "200" }, { kind: "item", name: "Einrichtung", quantity: "2", unit: "Std", unitCode: "HUR", unitPrice: "90" }],
  }, { "if-match": created["@odata.etag"] }));
  expect((await mara.get(`${R}/portal/quotes/${draft.id}`)).status).toBe(404);
  const { document: quote } = await ok(sales.call("POST", `${R}/sales/documents/${draft.id}/send`, {}, tag(draft)));
  const seen = await ok(mara.get(`${R}/portal/quotes/${quote.id}`));
  expect(seen).toMatchObject({ net: "780.00", tax: "148.20", gross: "928.20", decidable: true });
  expect((await voss.get(`${R}/portal/quotes/${quote.id}`)).status).toBe(404);
  await ok(mara.call("POST", `${R}/portal/quotes/${quote.id}/decision`, { decision: "accept", name: "Mara Lindental", sha256: seen.sha256 }));

  const accepted = await ok(sales.get(`${R}/sales/documents/${quote.id}`));
  await ok(sales.call("POST", `${R}/sales/documents/${quote.id}/order`, {}, tag(accepted)));
  const order = await ok(sales.get(`${R}/sales/documents/${(await ok(sales.get(`${R}/sales/documents/${quote.id}`))).orders[0].id}`));
  const [goods, work] = order.items as { id: string }[];

  // Beschaffung für den Auftrag, der Einkaufspreis steht am Bestellbeleg
  const { ids } = await ok(owner.call("POST", `${R}/purchase/requests`, { items: [{ productId: product, quantity: "3", salesItemId: goods!.id, supplierId: supplier }] }), 201);
  const po = (await ok(owner.call("POST", `${R}/purchase/requests/order`, { operationId: randomUUID(), ids }), 201)).orders[0].id as string;
  await ok(owner.call("POST", `${R}/purchase/orders/${po}/submit`, {}, any));
  await ok(owner.call("POST", `${R}/purchase/orders/${po}/order`, {}, any));
  const poItem = (await ok(owner.get(`${R}/purchase/orders/${po}`))).items[0].id;
  await ok(owner.call("POST", `${R}/purchase/orders/${po}/receipts`, { operationId: randomUUID(), items: [{ orderItemId: poItem, quantity: "3" }] }), 201);

  // Zwei Teillieferungen; der Auftrag kennt den Stand
  const location = (await ok(owner.get(`${R}/stock/products/${product}`))).balances[0].locationId;
  const deliver = async (quantity: string) => {
    const d = await ok(owner.call("POST", `${R}/deliveries`, { salesDocumentId: order.id, items: [{ salesItemId: goods!.id, quantity, locationId: location }] }), 201);
    await ok(owner.call("POST", `${R}/deliveries/${d.id}/post`, {}, any));
    return d.id as string;
  };
  const first = await deliver("2");
  const state = async () => ok(sales.get(`${R}/sales/documents/${order.id}`));
  expect((await state()).items[0]).toMatchObject({ delivered: "2.000" });
  expect((await sales.call("POST", `${R}/sales/documents/${order.id}/status`, { status: "completed", reason: "" }, tag(await state()))).status).toBe(409);
  await deliver("1");
  // Mehr als bestellt geht nicht hinaus
  const more = await owner.call("POST", `${R}/deliveries`, { salesDocumentId: order.id, items: [{ salesItemId: goods!.id, quantity: "1", locationId: location }] });
  expect(more.status).toBe(422);
  await ok(sales.call("POST", `${R}/sales/documents/${order.id}/transfers`, { items: [{ id: work!.id, quantity: "2" }], serviceFrom: today, serviceTo: today }, tag(await state())));

  // Eine Rechnung über beide Lieferungen und die Einrichtung
  const bundle = (await ok(books.get(`${R}/finance/billables`))).value.find((b: { referenceId: string }) => b.referenceId === order.id);
  expect(bundle.items.map((i: { netAmount: string }) => i.netAmount).sort()).toEqual(["180.00", "200.00", "400.00"]);
  const invoice = await ok(books.call("POST", `${R}/invoices`, { partnerId: bakery, billableItemIds: bundle.items.map((i: { id: string }) => i.id) }), 201);
  expect(invoice.totals).toMatchObject({ net: seen.net, tax: seen.tax, gross: seen.gross });
  expect((await books.call("POST", `${R}/invoices/${invoice.id}/issue`, undefined, tag(invoice))).body.error.code).toBe("FINANCE_LOCKED");
  await ok(owner.call("POST", `${R}/finance/release`, { advisorName: "Test-Steuerberatung", approvedOn: addDays(today, -10), scope: "Testfreigabe für automatisierte Prüfungen", scheme: "regular", accounting: "accrual", treatments: ["standard", "reduced"], confirmed: true }), 201);
  const final = await ok(books.call("POST", `${R}/invoices/${invoice.id}/issue`, undefined, tag(invoice)));

  // Teilzahlung und Rest
  const pay = (amount: string) => books.call("POST", `${R}/finance/payments`, { partnerId: bakery, paidOn: today, amount, allocations: [{ openItemId: final.openItem.id, amount }] });
  await ok(pay("500.00"), 201);
  expect((await ok(books.get(`${R}/invoices/${invoice.id}`))).openItem.open).toBe("428.20");
  await ok(pay("428.20"), 201);
  const paid = await ok(books.get(`${R}/invoices/${invoice.id}`));
  expect(paid.openItem.open).toBe("0.00");
  expect(paid.payments.reduce((sum: string, x: { amount: string }) => add(sum, x.amount), "0")).toBe(seen.gross);

  // Belegfluss: vom Angebot aus alle Nachfolger, von der Rechnung aus der Weg zurück
  type Flow = { nodes: { type: string; depth: number; number: string; readable: boolean }[] };
  const flow = async (who: TestClient, type: string, id: string) => (await ok(who.get(`${R}/document-flow/${type}/${id}`)) as Flow).nodes;
  const types = (nodes: Flow["nodes"]) => nodes.map((n) => `${n.depth}:${n.type}`);
  expect(types(await flow(owner, "quote", quote.id))).toEqual(expect.arrayContaining(["0:quote", "1:order", "2:purchase_order", "2:delivery", "3:goods_receipt"]));
  const back = await flow(owner, "invoice", invoice.id);
  expect(back.every((n) => n.readable && n.number)).toBe(true);
  expect(types(back)).toEqual(expect.arrayContaining(["-1:delivery", "-1:order", "-2:quote", "0:invoice"]));
  expect(types(await flow(owner, "delivery", first))).toEqual(expect.arrayContaining(["-1:order", "1:invoice"]));
  await ok(sales.call("POST", `${R}/sales/documents/${order.id}/status`, { status: "completed", reason: "" }, tag(await state())));
}, 60_000);
