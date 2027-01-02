import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { activateAgreement } from "../src/modules/supply/agreements.ts";
import { round } from "@nexora/domain";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem;
let nord: TestClient, sued: TestClient, mara: TestClient, voss: TestClient, tech: TestClient, books: TestClient;
let tenant: string, bakery: string, office: string, supplier: string, main: string, quarantine: string, van: string;
const O = "/odata/v4", R = "/api/v1", any = { "if-match": "*" };
const one = async (sql: string, values: unknown[] = []) => (await sys.owner.query(sql, values)).rows[0];

beforeAll(async () => {
  sys = await startTestSystem();
  [nord, sued, mara, voss, tech, books] = await Promise.all(["inhaber@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example",
    "h.voss@voss-partner.example", "technik@nordlicht.example", "buchhaltung@nordlicht.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient, TestClient];
  const partner = (name: string) => one("SELECT id, tenant_id FROM business_partner WHERE name LIKE $1", [`${name}%`]);
  ({ id: bakery, tenant_id: tenant } = await partner("Bäckerei"));
  office = (await partner("Kanzlei")).id; supplier = (await partner("Alpen Distribution")).id;
  const at = async (kind: string) => (await one("SELECT id FROM stock_location WHERE tenant_id = $1 AND kind = $2 ORDER BY code LIMIT 1", [tenant, kind])).id;
  main = await at("warehouse"); quarantine = await at("quarantine");
  van = await at("vehicle");
});
afterAll(() => sys?.stop());
// Nach jedem Test: der Saldo entspricht dem Journal, über alle Mandanten
afterEach(async () => { expect((await sys.owner.query("SELECT * FROM stock_reconciliation")).rows).toEqual([]); });

let count = 0;
interface Row { id: string; number: string; matchId?: string | null; ciId?: string | null; ciNumber?: string }
const product = async (tracking = "none", more: Record<string, unknown> = {}) => {
  const row = { tenant_id: tenant, number: `T-${++count}`, kind: "goods", name: `Testartikel ${count}`, unit: "Stück", stocked: true, tracking, sales_price: "150.00", purchase_price: "80", ...more };
  const keys = Object.keys(row);
  return (await one(`INSERT INTO product (${keys.join(",")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, Object.values(row))).id as string;
};
const sale = async (partner: string, items: { product: string; quantity: string; price?: string; discount?: string }[], more: { discount?: string } = {}) => {
  const doc = (await one("INSERT INTO sales_document (tenant_id, kind, number, partner_id, status, title, document_date, discount_percent) VALUES ($1,'order',$2,$3,'open','Testauftrag',(now() AT TIME ZONE 'Europe/Berlin')::date,$4) RETURNING id", [tenant, `KT-${++count}`, partner, more.discount ?? "0"])).id as string;
  const ids: string[] = [];
  for (const [i, x] of items.entries())
    ids.push((await one("INSERT INTO sales_item (tenant_id, partner_id, document_id, position, product_id, name, quantity, unit_price, discount_percent) VALUES ($1,$2,$3,$4,$5,'Position',$6,$7,$8) RETURNING id", [tenant, partner, doc, i + 1, x.product, x.quantity, x.price ?? "150", x.discount ?? "0"])).id);
  return { doc, items: ids };
};
const ok = async (call: Promise<{ status: number; body: unknown }>, status = 201) => {
  const res = await call;
  if (res.status !== status) throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return res.body as any;
};
const code = async (call: Promise<{ status: number; body: { error?: { code: string } } }>) => { const r = await call; return [r.status, r.body.error?.code]; };
const act = (who: TestClient, path: string, body: object = {}) => who.call("POST", `${R}/${path}`, body, any);
const opening = (id: string, quantity: string, more: object = {}, who = nord) => who.call("POST", `${R}/stock/postings`, { operationId: randomUUID(), kind: "opening", productId: id, quantity, toLocationId: main, reason: "Anfangsbestand", ...more });
const three = (value: string) => round(value, 3);
const stock = async (id: string) => {
  const b = await ok(nord.get(`${R}/stock/products/${id}`), 200);
  return { available: three(b.available), reserved: three(b.reserved), blocked: three(b.blocked), defective: three(b.defective) };
};
const placeOrder = async (items: object[], more: object = {}) => {
  const po = await ok(nord.call("POST", `${R}/purchase/orders`, { supplierId: supplier, items, ...more }));
  if ((await ok(act(nord, `purchase/orders/${po.id}/submit`), 200)).status === "approval") await ok(act(nord, `purchase/orders/${po.id}/approve`), 200);
  await ok(act(nord, `purchase/orders/${po.id}/order`), 200);
  return ok(nord.get(`${R}/purchase/orders/${po.id}`), 200);
};
const receive = (po: string, items: object[], more: object = {}, who = nord) => who.call("POST", `${R}/purchase/orders/${po}/receipts`, { operationId: randomUUID(), items, ...more });
const billable = async (type: string, id: string) => (await sys.owner.query("SELECT quantity::text, net_amount::text AS net, cost_amount::text AS cost, status FROM billable_item WHERE source_type = $1 AND source_id = $2", [type, id])).rows[0];

describe("Abnahmefall 13.3: fünf Geräte mit Seriennummer", () => {
  let item: string, doc: string, position: string, po: string, orderItem: string, first: string;
  test("Bestellung aus dem Kundenauftrag, zwei Wareneingänge, Rückstand", async () => {
    item = await product("serial");
    const s = await sale(bakery, [{ product: item, quantity: "5", price: "199.99", discount: "10" }]);
    doc = s.doc; position = s.items[0]!;
    const { ids } = await ok(nord.call("POST", `${R}/purchase/requests`, { items: [{ productId: item, quantity: "5", salesItemId: position, supplierId: supplier }] }));
    const { orders } = await ok(nord.call("POST", `${R}/purchase/requests/order`, { operationId: randomUUID(), ids }));
    po = orders[0].id;
    expect((await ok(act(nord, `purchase/orders/${po}/submit`), 200)).status).toBe("approved"); // 5 × 80 liegt unter der Freigabegrenze
    expect(await code(receive(po, [{ orderItemId: randomUUID(), quantity: "1" }]))).toEqual([409, "STATE_INVALID"]);
    await ok(act(nord, `purchase/orders/${po}/order`), 200);
    orderItem = (await ok(nord.get(`${R}/purchase/orders/${po}`), 200)).items[0].id;
    await ok(receive(po, [{ orderItemId: orderItem, quantity: "2", serials: ["SN-1", "SN-2"] }], { supplierNote: "LF-100" }));
    let view = await ok(nord.get(`${R}/purchase/orders/${po}`), 200);
    expect(view).toMatchObject({ status: "ordered", receivedPercent: 40, items: [{ received: "2.000", open: "3.000" }] });
    // Der Eingang ist sofort für den Auftrag reserviert
    expect(await stock(item)).toMatchObject({ available: "0.000", reserved: "2.000" });
    expect((await ok(nord.get(`${R}/fulfilment/${doc}`), 200)).items[0]).toMatchObject({ open: "5.000", reserved: "2.000", onOrder: "3.000", uncovered: "0.000" });

    // Teillieferung 1
    const d = await ok(act(nord, "deliveries", { salesDocumentId: doc }));
    first = d.id;
    await ok(act(nord, `deliveries/${first}/pick`, {}), 200);
    await ok(act(nord, `deliveries/${first}/post`), 200);
    expect((await ok(nord.get(`${R}/fulfilment/${doc}`), 200)).items[0]).toMatchObject({ delivered: "2.000", open: "3.000", reserved: "0.000" });

    await ok(receive(po, [{ orderItemId: orderItem, quantity: "3", serials: ["SN-3", "SN-4", "SN-5"] }], { supplierNote: "LF-101" }));
    view = await ok(nord.get(`${R}/purchase/orders/${po}`), 200);
    expect(view).toMatchObject({ status: "completed", receivedPercent: 100, items: [{ open: "0.000" }] });
    expect(view.receipts).toHaveLength(2);
  });
  test("Teillieferungen berechnen Preis und Rabatt der Auftragsposition mit den Kosten der Bewegung", async () => {
    const [i] = (await ok(nord.get(`${R}/deliveries/${first}`), 200)).items;
    expect(await billable("delivery_item", i.id)).toEqual({ quantity: "2.000", net: "359.98", cost: "160.00", status: "open" });
    const d = await ok(act(nord, "deliveries", { salesDocumentId: doc, items: [{ salesItemId: position, quantity: "1", locationId: main, serials: ["SN-4"] }] }));
    await ok(act(nord, `deliveries/${d.id}/post`), 200);
    expect((await ok(nord.get(`${R}/fulfilment/${doc}`), 200)).items[0]).toMatchObject({ delivered: "3.000", open: "2.000", reserved: "2.000" });
    expect(await code(act(nord, `deliveries/${d.id}/post`))).toEqual([409, "DOCUMENT_FINAL"]);
  });
  test("drei Geräte beim Kunden mit nachvollziehbarem Lebenslauf", async () => {
    const { value } = (await nord.get(`${O}/StockSerials?$filter=ProductID eq ${item} and Status eq 'delivered'&$orderby=Number`)).body;
    expect(value.map((s: { Number: string }) => s.Number)).toEqual(["SN-1", "SN-2", "SN-4"]);
    for (const s of value) await ok(nord.call("POST", `${R}/stock/serials/${s.ID}/asset`, { type: "workstation" }));
    expect(await code(nord.call("POST", `${R}/stock/serials/${value[0].ID}/asset`, {}))).toEqual([409, "DUPLICATE"]);
    const own = (await mara.get(`${O}/ConfigurationItems?$filter=startswith(SerialNumber,'SN-')`)).body.value;
    expect(own).toHaveLength(3);
    const record = await ok(nord.get(`${R}/stock/serials/${value[0].ID}`), 200);
    expect(record.movements.map((m: { kind: string }) => m.kind)).toEqual(["receipt", "reserve", "delivery"]);
    expect(record.links.map((l: { type: string }) => l.type).sort()).toEqual(["configuration_item", "delivery", "goods_receipt", "order", "purchase_order"]);
    const label = await nord.raw("GET", `${R}/labels/serials?ids=${value[0].ID}`);
    expect(label.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    expect((await ok(nord.get(`${R}/stock/find?code=sn-1`), 200)).value.map((x: { type: string }) => x.type).sort()).toEqual(["asset", "serial"]);
  });
  test("aus der Lieferung: vorhandenes Gerät verbinden, keines doppelt, Verweise in beide Richtungen", async () => {
    const p = await product("serial"), so = await sale(bakery, [{ product: p, quantity: "3" }]), serials3 = ["VB-1", "VB-2", "VB-3"];
    await ok(opening(p, "3", { serials: serials3, unitCost: "50" }));
    const d = await ok(nord.call("POST", `${R}/deliveries`, { salesDocumentId: so.doc, items: [{ salesItemId: so.items[0], quantity: "3", locationId: main, serials: serials3 }] }));
    expect((await nord.get(`${R}/deliveries/${d.id}/assets`)).status).toBe(404); // Entwurf
    await ok(act(nord, `deliveries/${d.id}/post`), 200);
    const known = (await ok(nord.call("POST", `${O}/ConfigurationItems`, { PartnerID: bakery, Name: "Kasse 1", Type: "workstation", SerialNumber: "vb-1" }))).ID;
    const other = (await ok(nord.call("POST", `${O}/ConfigurationItems`, { PartnerID: bakery, Name: "Kasse 9", Type: "workstation", SerialNumber: "XX-9" }))).ID;
    expect((await tech.get(`${R}/deliveries/${d.id}/assets`)).status).toBe(200);
    for (const who of [books, mara]) expect((await who.get(`${R}/deliveries/${d.id}/assets`)).status).toBe(403);
    expect((await sued.get(`${R}/deliveries/${d.id}/assets`)).status).toBe(404);
    const { serials, devices } = await ok(nord.get(`${R}/deliveries/${d.id}/assets`), 200);
    expect(serials.map((s: Row) => [s.number, s.matchId])).toEqual([["VB-1", known], ["VB-2", null], ["VB-3", null]]);
    expect(devices.map((x: Row) => x.id)).not.toContain(other);
    const [first, second, third] = serials, send = (items: object[]) => nord.call("POST", `${R}/deliveries/${d.id}/assets`, { items });
    // Alles oder nichts: das zweite Exemplar würde doppelt angelegt
    expect(await code(send([{ serialId: second.id }, { serialId: first.id }]))).toEqual([409, "ASSET_EXISTS"]);
    expect(await code(send([{ serialId: second.id, ciId: other }]))).toEqual([409, "ASSET_OTHER_SERIAL"]);
    expect(await code(send([{ serialId: second.id, ciId: known }]))).toEqual([409, "ASSET_OTHER_SERIAL"]);
    expect((await ok(nord.get(`${R}/deliveries/${d.id}/assets`), 200)).serials).toHaveLength(3);
    const made = await ok(send([{ serialId: first.id, ciId: known }, { serialId: second.id, name: "Kasse 2", type: "workstation" }]));
    expect(made.value[0].id).toBe(known);
    expect(await code(send([{ serialId: second.id }]))).toEqual([409, "DUPLICATE"]);
    expect((await ok(nord.get(`${R}/deliveries/${d.id}/assets`), 200)).serials.map((s: Row) => s.id)).toEqual([third.id]);
    // gleichzeitige Übernahme ergibt ein Gerät
    const twice = await Promise.all([1, 2].map(() => nord.call("POST", `${R}/stock/serials/${third.id}/asset`, {})));
    expect(twice.map((x) => x.status).sort()).toEqual([201, 409]);
    const view = await ok(nord.get(`${R}/deliveries/${d.id}`), 200);
    expect(view.items[0].serials.map((s: Row) => [s.ciId === known, Boolean(s.ciNumber)])).toEqual([[true, true], [false, true], [false, true]]);
    expect((await ok(nord.get(`${R}/stock/assets/${known}/origin`), 200)).value).toMatchObject([{ id: first.id, number: "VB-1", documentType: "delivery", documentId: d.id, documentNumber: view.number, endedAt: null }]);
    expect((await mara.get(`${R}/stock/assets/${known}/origin`)).status).toBe(403);
    expect((await ok(sued.get(`${R}/stock/assets/${known}/origin`), 200)).value).toEqual([]);
    // Zusammenhang am Stammsatz: nur direkt verbundene Vorgänge; das Gerät selbst taucht im Belegfluss der Lieferung nicht auf
    const flow = async (who: TestClient, type: string, id: string) => (await ok(who.get(`${R}/document-flow/${type}/${id}`), 200)).nodes.map((n: { depth: number; type: string; number: string }) => [n.depth, n.type, n.number]);
    const ticket = await ok(nord.call("POST", `${O}/Tickets`, { PartnerID: bakery, Type: "incident", Title: "Kasse druckt nicht", Description: "Test" }));
    await ok(nord.call("POST", `${O}/TicketItems`, { TicketID: ticket.ID, CiID: known }));
    expect(await flow(nord, "asset", known)).toEqual([[-1, "delivery", view.number], [-1, "serial", "VB-1"], [0, "asset", expect.any(String)], [1, "ticket", ticket.Number]]);
    expect(await flow(nord, "serial", first.id)).toEqual(expect.arrayContaining([[0, "serial", "VB-1"], [1, "delivery", view.number], [1, "asset", expect.any(String)]]));
    expect((await flow(nord, "delivery", d.id)).map((n: unknown[]) => n[1])).not.toContain("asset");
    expect((await sued.get(`${R}/document-flow/asset/${known}`)).status).toBe(404);
    // Abzurechnendes der Lieferung: Beträge nur mit Verkaufs- oder Rechnungsrecht, der Entwurf der Rechnung führt zurück
    expect(view.billables).toMatchObject([{ status: "open", quantity: "3.000" }]);
    expect((await ok(tech.get(`${R}/deliveries/${d.id}`), 200)).billables).toEqual([]);
    const invoice = await ok(nord.call("POST", `${R}/invoices`, { partnerId: bakery, billableItemIds: view.billables.map((b: Row) => b.id) }));
    expect((await ok(nord.get(`${R}/deliveries/${d.id}`), 200)).billables).toMatchObject([{ status: "drafted", invoiceId: invoice.id }]);
    // Schon der Entwurf der Lieferung und die Lieferantenanfrage stehen beim Auftrag
    const next = await sale(bakery, [{ product: p, quantity: "1" }]), draft = await ok(nord.call("POST", `${R}/deliveries`, { salesDocumentId: next.doc, items: [{ salesItemId: next.items[0], quantity: "1", locationId: main }] }));
    const inquiry = await ok(nord.call("POST", `${R}/purchase/inquiries`, { supplierIds: [supplier], source: { kind: "order", id: next.doc } }));
    expect((await flow(nord, "order", next.doc)).map((n: unknown[]) => n[1]).sort()).toEqual(["delivery", "order", "supplier_inquiry"]);
    expect((await flow(nord, "supplier_inquiry", inquiry.id)).slice(0, 1)).toMatchObject([[-1, "order", expect.any(String)]]);
    await ok(act(nord, `deliveries/${draft.id}/cancel`), 204);
    expect((await flow(nord, "order", next.doc)).map((n: unknown[]) => n[1])).not.toContain("delivery");
    expect((await mara.get(`${R}/document-flow/asset/${known}`)).status).toBe(403);
  });
  test("Seriennummern sind je Artikel eindeutig und nicht änderbar", async () => {
    const again = await placeOrder([{ productId: item, quantity: "2" }]);
    expect(await code(receive(again.id, [{ orderItemId: again.items[0].id, quantity: "1", serials: ["sn 1"] }]))).toEqual([201, undefined]); // andere Schreibweise ohne Bindestrich ist eine andere Nummer
    expect(await code(receive(again.id, [{ orderItemId: again.items[0].id, quantity: "1", serials: ["sn-1"] }]))).toEqual([409, "SERIAL_DUPLICATE"]);
    expect(await code(receive(again.id, [{ orderItemId: again.items[0].id, quantity: "2", serials: ["A", "a"], reason: "x" }]))).toEqual([422, "VALIDATION"]);
    await expect(sys.owner.query("UPDATE stock_serial SET number = 'X' WHERE number = 'SN-1'")).rejects.toThrow(/immutable/);
    await expect(sys.owner.query("UPDATE stock_movement SET quantity = 2")).rejects.toThrow(/append-only/);
    await expect(sys.owner.query("DELETE FROM stock_movement")).rejects.toThrow(/append-only/);
  });
});

describe("Bestand", () => {
  test("Umlagerung, Zustandswechsel, Verlust, Gegenbewegung; nie negativ", async () => {
    const p = await product();
    await ok(opening(p, "10"));
    const post = (more: object, who = tech) => who.call("POST", `${R}/stock/postings`, { operationId: randomUUID(), productId: p, fromLocationId: main, ...more });
    await ok(post({ kind: "transfer", quantity: "4", toLocationId: van }));
    expect(await code(post({ kind: "transfer", quantity: "6.001", toLocationId: van }))).toEqual([409, "STOCK_INSUFFICIENT"]);
    await ok(post({ kind: "state_change", quantity: "2", toState: "defective" }));
    expect(await code(post({ kind: "loss", quantity: "1" }))).toEqual([422, "VALIDATION"]);
    await ok(post({ kind: "loss", quantity: "1", reason: "Diebstahl" }));
    expect(await stock(p)).toEqual({ available: "7.000", reserved: "0.000", blocked: "0.000", defective: "2.000" });
    const [m] = (await nord.get(`${O}/StockMovements?$filter=ProductID eq ${p} and Kind eq 'loss'`)).body.value;
    const reverse = (operationId = randomUUID()) => nord.call("POST", `${R}/stock/movements/${m.ID}/reverse`, { operationId, reason: "Wiedergefunden" });
    await ok(reverse());
    expect(await code(reverse())).toEqual([409, "MOVEMENT_REVERSED"]);
    expect((await stock(p)).available).toBe("8.000");
    // Kosten sieht nur, wer Einkaufspreise sehen darf
    expect(m.UnitCost).toBe(80);
    expect((await tech.get(`${O}/StockMovements?$filter=ProductID eq ${p}`)).body.value[0]).not.toHaveProperty("UnitCost");
    await expect(sys.owner.query("UPDATE product SET stocked = false WHERE id = $1", [p])).rejects.toThrow(/stock movements/);
    expect(await code(nord.call("PATCH", `${O}/StockLocations(${van})`, { Active: false }, any))).toEqual([409, "IN_USE"]);
  });
  test("Wiederholung mit derselben operationId bucht einmal; anderer Inhalt wird abgelehnt", async () => {
    const p = await product(), operationId = randomUUID();
    const [a, b] = await Promise.all([ok(opening(p, "3", { operationId })), ok(opening(p, "3", { operationId }))]);
    expect(b).toEqual(a);
    expect((await stock(p)).available).toBe("3.000");
    expect(await code(opening(p, "4", { operationId }))).toEqual([409, "OPERATION_REUSED"]);
  });
  test("gleichzeitige Entnahmen überziehen den Bestand nicht", async () => {
    const p = await product(), s = await product("serial");
    await ok(opening(p, "5"));
    await ok(opening(s, "1", { serials: ["EINZEL"] }));
    const take = (more: object) => nord.call("POST", `${R}/stock/postings`, { operationId: randomUUID(), kind: "transfer", productId: p, quantity: "1", fromLocationId: main, toLocationId: van, ...more });
    const results = await Promise.all(Array.from({ length: 8 }, () => code(take({}))));
    expect(results.filter(([status]) => status === 201)).toHaveLength(5);
    expect(results.filter(([, c]) => c === "STOCK_INSUFFICIENT")).toHaveLength(3);
    const units = await Promise.all(Array.from({ length: 4 }, () => code(take({ productId: s, serials: ["EINZEL"] }))));
    expect(units.map(([status]) => status).sort()).toEqual([201, 409, 409, 409]);
  });
  test("Fremdeigentum zählt nicht zum eigenen Bestand", async () => {
    const p = await product("serial");
    const custody = (kind: string, place: object) => nord.call("POST", `${R}/stock/postings`, { operationId: randomUUID(), kind, productId: p, quantity: "1", serials: ["KUNDE-1"], ownerId: bakery, ...place });
    await ok(custody("custody_in", { toLocationId: main }));
    expect((await stock(p)).available).toBe("0.000");
    expect(await code(nord.call("POST", `${R}/stock/postings`, { operationId: randomUUID(), kind: "transfer", productId: p, quantity: "1", serials: ["KUNDE-1"], fromLocationId: main, toLocationId: van }))).toEqual([409, "SERIAL_ELSEWHERE"]);
    await ok(custody("custody_out", { fromLocationId: main }));
  });
  test("Inventur: verdeckt zählen, Differenz begründen, Bestandsänderung verlangt neue Zählung", async () => {
    const place = (await ok(nord.call("POST", `${O}/StockLocations`, { Code: `Z-${++count}`, Name: "Zählort", Kind: "warehouse" }))).ID;
    const p = await product(), s = await product("serial");
    await ok(opening(p, "10", { toLocationId: place }));
    await ok(opening(s, "2", { toLocationId: place, serials: ["Z1", "Z2"] }));
    const c = await ok(tech.call("POST", `${R}/stock/counts`, { locationId: place }));
    let list = await ok(tech.get(`${R}/stock/counts/${c.id}`), 200);
    expect(list.items).toHaveLength(3);
    expect(list.items.every((i: { expected: unknown }) => i.expected === null)).toBe(true);
    const save = (counted: object[]) => tech.call("PUT", `${R}/stock/counts/${c.id}/items`, { counted }, any);
    const line = (key: string) => list.items.find((i: { serial: string | null; productId: string }) => i.serial === key || (!i.serial && i.productId === key)).id;
    await ok(save([{ id: line(p), quantity: "8" }, { id: line("Z1"), quantity: "1" }]), 200);
    expect(await code(act(tech, `stock/counts/${c.id}/post`))).toEqual([409, "COUNT_INCOMPLETE"]);
    await ok(save([{ id: line("Z2"), quantity: "0", reason: "Fehlt" }]), 200);
    expect(await code(act(tech, `stock/counts/${c.id}/post`))).toEqual([422, "REASON_REQUIRED"]);
    await ok(save([{ id: line(p), quantity: "8", reason: "Schwund" }]), 200);
    await ok(opening(p, "1", { toLocationId: place }));
    expect(await code(act(tech, `stock/counts/${c.id}/post`))).toEqual([409, "COUNT_OUTDATED"]);
    list = await ok(tech.get(`${R}/stock/counts/${c.id}`), 200);
    expect(list.items.find((i: { productId: string }) => i.productId === p).counted).toBeNull();
    await ok(save([{ id: line(p), quantity: "9", reason: "Schwund" }]), 200);
    expect(await ok(act(tech, `stock/counts/${c.id}/post`), 200)).toEqual({ differences: 2, items: 3 });
    expect((await stock(p)).available).toBe("9.000");
    expect((await stock(s)).available).toBe("1.000");
    expect(await code(act(tech, `stock/counts/${c.id}/post`))).toEqual([409, "DOCUMENT_FINAL"]);
  });
});

describe("Einkauf", () => {
  test("Mindestbestand → Vorschlag → Bedarf → Bestellung in ganzen Verpackungseinheiten", async () => {
    const p = await product();
    await ok(nord.call("POST", `${O}/ProductSuppliers`, { ProductID: p, SupplierID: supplier, SupplierNumber: "AD-77", Price: "12.5", MinimumQuantity: "5", PackSize: "5", Preferred: true }));
    await ok(nord.call("PUT", `${R}/stock/products/${p}/planning`, { minimumStock: "4", targetStock: "12" }, { "if-match": 'W/"0"' }), 204);
    const suggestion = async () => (await ok(nord.get(`${R}/purchase/suggestions`), 200)).value.find((s: { productId: string }) => s.productId === p);
    expect(await suggestion()).toMatchObject({ quantity: "15.000", supplierId: supplier, price: "12.5000" });
    const { ids } = await ok(nord.call("POST", `${R}/purchase/requests`, { items: [{ productId: p, quantity: "12", source: "minimum_stock" }] }));
    expect(await suggestion()).toBeUndefined();
    const operationId = randomUUID(), collect = () => nord.call("POST", `${R}/purchase/requests/order`, { operationId, ids });
    const { orders } = await ok(collect());
    expect((await ok(collect())).orders).toEqual(orders);
    const po = await ok(nord.get(`${R}/purchase/orders/${orders[0].id}`), 200);
    expect(po).toMatchObject({ status: "draft", netTotal: "187.50", items: [{ quantity: "15.000", unitPrice: "12.5000", supplierNumber: "AD-77" }] });
    // Stornierung öffnet den Bedarf wieder
    await ok(act(nord, `purchase/orders/${po.id}/cancel`, { reason: "Doppelt" }), 200);
    expect((await nord.get(`${O}/PurchaseRequests(${ids[0]})`)).body.Status).toBe("open");
  });
  test("Positionen sichern: Bedarf und Kennung bleiben, Reihenfolge und Summen vom Server", async () => {
    const p = await product(), q = await product();
    await ok(nord.call("POST", `${O}/ProductSuppliers`, { ProductID: p, SupplierID: supplier, SupplierNumber: "AD-88", Price: "9.95", MinimumQuantity: "10", PackSize: "5" }));
    const { ids } = await ok(nord.call("POST", `${R}/purchase/requests`, { items: [{ productId: p, quantity: "12", supplierId: supplier }] }));
    const request = async () => (await nord.get(`${O}/PurchaseRequests(${ids[0]})`)).body.Status;
    const { orders } = await ok(nord.call("POST", `${R}/purchase/requests/order`, { operationId: randomUUID(), ids }));
    const url = `${R}/purchase/orders/${orders[0].id}`, read = () => ok(nord.get(url), 200);
    let po = await read();
    const [first] = po.items as { id: string }[], line = { id: first!.id, productId: p, name: "Testartikel", quantity: "20", unitPrice: "9.95" }, etag = { "if-match": `W/"${po.version}"` };
    const put = (items: object[], headers: Record<string, string> = any) => nord.call("PUT", `${url}/items`, { items }, headers);

    await ok(put([{ name: "Fracht", quantity: "1", unit: "pauschal", unitPrice: "15", taxClass: "exempt" }, line], etag), 200);
    po = await read();
    expect(po).toMatchObject({ netTotal: "214.00", totals: { net: "214.00", taxes: [{ rate: "19", net: "199.00", tax: "37.81" }], gross: "251.81" }, items: [{ name: "Fracht", position: 1 }, { id: first!.id, position: 2, quantity: "20.000" }] });
    expect(await request()).toBe("ordered");
    // Kopf ohne Positionen ändern lässt sie unberührt
    await ok(nord.call("PUT", url, { supplierId: supplier, note: "Bitte zusammen liefern" }, any), 200);
    expect(await read()).toMatchObject({ note: "Bitte zusammen liefern", items: [{ name: "Fracht" }, { id: first!.id }] });

    expect((await put([line], etag)).status).toBe(412);
    expect((await nord.call("PUT", `${url}/items`, { items: [line] })).status).toBe(428);
    expect((await sued.call("PUT", `${url}/items`, { items: [line] }, any)).status).toBe(404);
    expect((await tech.call("PUT", `${url}/items`, { items: [line] }, any)).status).toBe(403);
    expect(await code(put([{ ...line, id: randomUUID() }]))).toEqual([422, "VALIDATION"]);
    expect(await code(put([line, line]))).toEqual([422, "VALIDATION"]);
    expect((await put([line, { name: "", quantity: "1" }])).body.error.details).toMatchObject([{ target: "items/1/name", code: "REQUIRED" }]);
    expect((await read()).items).toHaveLength(2);

    // Ein Projekt zeigt auf die Position: Sie darf nicht verschwinden
    const project = (await one("INSERT INTO project (tenant_id, number, title, partner_id, billing_type, start_date) VALUES ($1,$2,'Testprojekt',$3,'time_material',(now() AT TIME ZONE 'Europe/Berlin')::date) RETURNING id", [tenant, `PT-${++count}`, bakery])).id;
    await one("INSERT INTO project_commitment (tenant_id, project_id, order_item_id) VALUES ($1,$2,$3)", [tenant, project, first!.id]);
    expect(await code(put([]))).toEqual([409, "PURCHASE_ITEM_USED"]);
    await one("DELETE FROM project_commitment WHERE order_item_id = $1", [first!.id]);
    // Entfernte Position: Der Bedarf ist wieder offen, leer lässt sich nichts abschließen
    await ok(put([]), 200);
    expect(await request()).toBe("open");
    expect(await code(act(nord, `purchase/orders/${po.id}/submit`))).toEqual([422, "VALIDATION"]);

    const calc = (items: object[], who = nord) => who.call("POST", `${R}/purchase/calculate`, { supplierId: supplier, day: "2026-07-01", items });
    expect(await ok(calc([{ productId: p, quantity: "12", unitPrice: "9.95", discountPercent: "10" }, { productId: q, quantity: "1", unitPrice: "0.3333", taxClass: "reduced" }]), 200))
      .toMatchObject({ nets: ["107.46", "0.33"], suggested: ["15.000", null], totals: { net: "107.79", gross: "128.23" } });
    expect((await calc([{ quantity: "0" }])).body.error.details).toMatchObject([{ target: "items/0/quantity" }]);
    expect((await calc([{ quantity: "1" }], tech)).status).toBe(403);

    await placeOrder([{ productId: p, quantity: "10", unitPrice: "9.50", discountPercent: "10" }]);
    const offers = (who = nord) => who.call("POST", `${R}/purchase/offers`, { supplierId: supplier, productIds: [p, q] });
    const { value } = await ok(offers(), 200), of = (id: string) => value.find((x: { productId: string }) => x.productId === id);
    expect(of(p)).toMatchObject({ source: "supplier", supplierNumber: "AD-88", unitPrice: "9.9500", quantity: "10.000", lastPrice: "8.5500" });
    expect(of(q)).toMatchObject({ source: "product", supplierNumber: "", unitPrice: "80.0000", quantity: "1", lastPrice: null });
    expect((await ok(offers(sued), 200)).value).toEqual([]);
    expect((await offers(tech)).status).toBe(403);
  });
  test("Direktlieferung: Positionen finden ihren Kundenauftrag selbst", async () => {
    const p = await product(), other = await product(), s = await sale(bakery, [{ product: p, quantity: "2" }]);
    const po = await ok(nord.call("POST", `${R}/purchase/orders`, { supplierId: supplier, shipPartnerId: bakery, salesDocumentId: s.doc }));
    const put = (items: object[]) => nord.call("PUT", `${R}/purchase/orders/${po.id}/items`, { items }, any);
    expect((await put([{ productId: p, quantity: "2" }, { productId: other, quantity: "1" }])).body.error.details).toMatchObject([{ target: "items/1/salesItemId", code: "NOT_IN_SALES_ORDER" }]);
    await ok(put([{ productId: p, quantity: "2" }]), 200);
    expect((await ok(nord.get(`${R}/purchase/orders/${po.id}`), 200)).items).toMatchObject([{ salesItemId: s.items[0] }]);
  });
  test("Freigabe über der Grenze, Selbstfreigabe vermerkt, Fassungen", async () => {
    const make = (price: string) => nord.call("POST", `${R}/purchase/orders`, { supplierId: supplier, items: [{ name: "Beratung", quantity: "1", unitPrice: price }] });
    const small = await ok(make("999.99")), large = await ok(make("1000"));
    expect((await ok(act(nord, `purchase/orders/${small.id}/submit`), 200)).status).toBe("approved");
    expect((await ok(act(nord, `purchase/orders/${large.id}/submit`), 200)).status).toBe("approval");
    expect(await code(act(nord, `purchase/orders/${large.id}/order`))).toEqual([409, "STATE_INVALID"]);
    expect((await act(tech, `purchase/orders/${large.id}/approve`)).status).toBe(403);
    await ok(act(nord, `purchase/orders/${large.id}/approve`), 200);
    expect((await ok(nord.get(`${R}/purchase/orders/${large.id}`), 200)).approvalKind).toBe("self");
    expect((await one("SELECT count(*)::int AS n FROM audit_event WHERE action = 'self_approval' AND entity_id = $1", [large.id])).n).toBe(1);
    await ok(act(nord, `purchase/orders/${large.id}/order`), 200);
    const pdf = () => nord.raw("GET", `${R}/purchase/orders/${large.id}/pdf`);
    expect((await pdf()).rawPayload.equals((await pdf()).rawPayload)).toBe(true);
    expect(await code(nord.call("PUT", `${R}/purchase/orders/${large.id}`, { supplierId: supplier, items: [{ name: "Beratung", quantity: "2", unitPrice: "1" }] }, any))).toEqual([409, "DOCUMENT_FINAL"]);
    await expect(sys.owner.query("UPDATE purchase_order_item SET quantity = 9 WHERE order_id = $1", [large.id])).rejects.toThrow(/final/);
    // Liste und Sammlung: Die Zeile kennt ihre Fassung für die Mehrfachaktion; Entwürfe und Freigegebenes haben noch kein festes PDF
    const row = (await ok(nord.get(`${O}/PurchaseOrders?$filter=ID eq ${small.id}`), 200)).value[0], zip = (...ids: string[]) => `${R}/purchase/exports/orders?ids=${ids.join(",")}`;
    expect(row.Version).toBe((await ok(nord.get(`${R}/purchase/orders/${small.id}`), 200)).version);
    const files = await nord.raw("GET", zip(small.id, large.id)), number = (await one("SELECT number FROM purchase_order WHERE id = $1", [large.id])).number as string;
    expect([files.statusCode, files.headers["content-type"], files.rawPayload.toString("latin1").split("PK\u0001\u0002").length - 1, files.rawPayload.includes(`${number}.pdf`)]).toEqual([200, "application/zip", 1, true]);
    expect([(await nord.get(zip(small.id))).status, (await sued.get(zip(large.id))).status, (await mara.get(zip(large.id))).status]).toEqual([404, 404, 403]);
    await ok(act(nord, `purchase/orders/${large.id}/revise`), 200);
    expect(await ok(nord.get(`${R}/purchase/orders/${large.id}`), 200)).toMatchObject({ revision: 2, status: "draft", approvalKind: null });
    expect((await nord.call("POST", `${R}/purchase/orders/${large.id}/submit`)).status).toBe(428);
  });
  test("Über- und Unterlieferung, Restmenge schließen, Storno des Wareneingangs", async () => {
    const p = await product(), po = await placeOrder([{ productId: p, quantity: "10" }]), line = po.items[0].id;
    const { id } = await ok(receive(po.id, [{ orderItemId: line, quantity: "4" }]));
    expect(await code(receive(po.id, [{ orderItemId: line, quantity: "7" }]))).toEqual([422, "OVER_DELIVERY"]);
    await ok(nord.call("POST", `${R}/purchase/receipts/${id}/reverse`, { operationId: randomUUID(), reason: "Falsche Bestellung" }));
    expect((await stock(p)).available).toBe("0.000");
    expect(await code(nord.call("POST", `${R}/purchase/receipts/${id}/reverse`, { operationId: randomUUID(), reason: "Nochmal" }))).toEqual([409, "MOVEMENT_REVERSED"]);
    await ok(receive(po.id, [{ orderItemId: line, quantity: "8" }]));
    expect(await code(act(nord, `purchase/orders/${po.id}/close-items`, { reason: " " }))).toEqual([422, "VALIDATION"]);
    expect((await ok(act(nord, `purchase/orders/${po.id}/close-items`, { reason: "Lieferant liefert Rest nicht" }), 200)).status).toBe("completed");
    const over = await placeOrder([{ productId: p, quantity: "10" }]);
    await ok(receive(over.id, [{ orderItemId: over.items[0].id, quantity: "11", reason: "Gratiszugabe" }]));
    expect((await stock(p)).available).toBe("19.000");
  });
  test("Quarantäne: prüfen, annehmen, ablehnen, an den Lieferanten zurück mit Ersatz", async () => {
    const p = await product("serial"), po = await placeOrder([{ productId: p, quantity: "2" }]), line = po.items[0].id;
    const { id } = await ok(receive(po.id, [{ orderItemId: line, quantity: "1", serials: ["Q1"], inspect: true }, { orderItemId: line, quantity: "1", serials: ["Q2"], condition: "damaged", reason: "Karton offen" }]));
    expect(await stock(p)).toMatchObject({ available: "0.000", blocked: "2.000" });
    const items = (await ok(tech.get(`${R}/purchase/receipts/${id}`), 200)).items;
    const inspect = (item: string, body: object) => tech.call("POST", `${R}/purchase/receipt-items/${item}/inspection`, body);
    await ok(inspect(items[0].id, { passed: true }), 204);
    expect(await code(inspect(items[0].id, { passed: true }))).toEqual([409, "STATE_INVALID"]);
    expect(await code(inspect(items[1].id, { passed: false }))).toEqual([422, "VALIDATION"]);
    await ok(inspect(items[1].id, { passed: false, note: "Display gebrochen" }), 204);
    expect(await stock(p)).toMatchObject({ available: "1.000", defective: "1.000" });
    const back = await ok(nord.call("POST", `${R}/purchase/orders/${po.id}/returns`, { operationId: randomUUID(), replacement: true, items: [{ orderItemId: line, quantity: "1", locationId: quarantine, state: "defective", serials: ["Q2"], reason: "Transportschaden" }] }));
    expect(back.number).toMatch(/^44/);
    expect(await ok(nord.get(`${R}/purchase/orders/${po.id}`), 200)).toMatchObject({ status: "ordered", items: [{ received: "2.000", returned: "1.000", open: "1.000" }] });
    await ok(receive(po.id, [{ orderItemId: line, quantity: "1", serials: ["Q3"] }]));
    expect((await ok(nord.get(`${R}/purchase/orders/${po.id}`), 200)).status).toBe("completed");
  });
  test("Direktlieferung: Eingang wird sofort Lieferung an den Kunden", async () => {
    const p = await product("serial"), s = await sale(office, [{ product: p, quantity: "1" }]);
    const po = await placeOrder([{ productId: p, quantity: "1", salesItemId: s.items[0] }], { shipPartnerId: office, salesDocumentId: s.doc });
    const r = await ok(receive(po.id, [{ orderItemId: po.items[0].id, quantity: "1", serials: ["DIREKT-1"] }]));
    expect(r.deliveryNumber).toMatch(/^35/);
    expect((await ok(nord.get(`${R}/fulfilment/${s.doc}`), 200)).items[0]).toMatchObject({ delivered: "1.000", open: "0.000" });
    expect((await stock(p)).available).toBe("0.000");
    expect((await nord.get(`${O}/StockSerials?$filter=Number eq 'DIREKT-1'`)).body.value[0]).toMatchObject({ Status: "delivered", PartnerID: office });
  });
  test("Chargen: getrennte Salden, Nummer ist Pflicht", async () => {
    const p = await product("batch"), po = await placeOrder([{ productId: p, quantity: "10" }]), line = po.items[0].id;
    expect(await code(receive(po.id, [{ orderItemId: line, quantity: "4" }]))).toEqual([422, "VALIDATION"]);
    await ok(receive(po.id, [{ orderItemId: line, quantity: "4", batch: { number: "C1", expiresOn: "2030-01-31" } }, { orderItemId: line, quantity: "6", batch: { number: "C2", expiresOn: "2029-01-31" } }]));
    const s = await sale(bakery, [{ product: p, quantity: "7" }]);
    expect(await ok(nord.call("POST", `${R}/fulfilment/${s.doc}/reserve`, { operationId: randomUUID() }), 200)).toMatchObject({ reserved: "7.000" });
    // Früheres Ablaufdatum zuerst
    expect((await ok(nord.get(`${R}/fulfilment/${s.doc}`), 200)).reservations.map((r: { batch: string; quantity: string }) => [r.batch, r.quantity])).toEqual(expect.arrayContaining([["C2", "6.000"], ["C1", "1.000"]]));
  });
});

describe("Lieferung und Retoure", () => {
  const delivered = async (quantity = "4", more = {}) => {
    const p = await product(), s = await sale(bakery, [{ product: p, quantity, price: "100" }], more);
    await ok(opening(p, "10"));
    await ok(nord.call("POST", `${R}/fulfilment/${s.doc}/reserve`, { operationId: randomUUID() }), 200);
    const { id } = await ok(act(nord, "deliveries", { salesDocumentId: s.doc }));
    await ok(act(nord, `deliveries/${id}/post`), 200);
    return { p, ...s, id, item: (await ok(nord.get(`${R}/deliveries/${id}`), 200)).items[0].id as string };
  };
  const giveBack = (d: { id: string; item: string }, quantity: string, more: object = {}) =>
    nord.call("POST", `${R}/deliveries/${d.id}/returns`, { operationId: randomUUID(), reason: "Falsch bestellt", items: [{ itemId: d.item, quantity, locationId: main, state: "available" }], ...more });

  test("Retoure kürzt den offenen Fakturavorrat anteilig und storniert ihn bei voller Rückgabe", async () => {
    const d = await delivered();
    await ok(giveBack(d, "1"));
    expect(await billable("delivery_item", d.item)).toEqual({ quantity: "3.000", net: "300.00", cost: "240.00", status: "open" });
    expect(await code(giveBack(d, "4"))).toEqual([422, "VALIDATION"]);
    await ok(giveBack(d, "3"));
    expect((await billable("delivery_item", d.item)).status).toBe("cancelled");
    expect((await stock(d.p)).available).toBe("10.000");
    expect((await ok(nord.get(`${R}/fulfilment/${d.doc}`), 200)).items[0]).toMatchObject({ delivered: "4.000", returned: "4.000", open: "0.000" });
  });
  test("bereits abgerechnet: negative Zeile; Ersatz öffnet die Menge wieder", async () => {
    const d = await delivered();
    await sys.owner.query("UPDATE billable_item SET status = 'invoiced' WHERE source_id = $1", [d.item]);
    const r = await ok(giveBack(d, "1", { replacement: true }));
    const line = (await ok(nord.get(`${R}/deliveries/${r.id}`), 200)).items[0].id;
    expect(await billable("delivery_item", line)).toEqual({ quantity: "-1.000", net: "-100.00", cost: "-80.00", status: "open" });
    expect(await billable("delivery_item", d.item)).toMatchObject({ quantity: "4.000", status: "invoiced" });
    expect((await ok(nord.get(`${R}/fulfilment/${d.doc}`), 200)).items[0].open).toBe("1.000");
  });
  test("Belegrabatt des Auftrags gilt für jede Teillieferung", async () => {
    const d = await delivered("2", { discount: "5" });
    expect((await billable("delivery_item", d.item)).net).toBe("190.00");
  });
  test("gleichzeitige Buchung derselben Lieferung und zweier Entwürfe liefert nur einmal aus", async () => {
    const p = await product(), s = await sale(bakery, [{ product: p, quantity: "3" }]);
    await ok(opening(p, "10"));
    const draft = () => ok(act(nord, "deliveries", { salesDocumentId: s.doc, items: [{ salesItemId: s.items[0], quantity: "3", locationId: main }] }));
    // Zwei gleichzeitige Entwürfe über dieselbe offene Menge: der zweite wird abgelehnt
    const [a, b] = await Promise.allSettled([draft(), draft()]), won = [a, b].filter((r) => r.status === "fulfilled").map((r) => r.value);
    expect(won).toHaveLength(1);
    const results = await Promise.all([won[0], won[0]].map((d) => code(act(nord, `deliveries/${d.id}/post`))));
    expect(results.filter(([status]) => status === 200)).toHaveLength(1);
    expect((await stock(p)).available).toBe("7.000");
    expect((await one("SELECT count(*)::int AS n FROM billable_item WHERE product_id = $1", [p])).n).toBe(1);
  });
  test("Reservierter Bestand ist für andere Aufträge gesperrt und lässt sich freigeben", async () => {
    const p = await product(), a = await sale(bakery, [{ product: p, quantity: "2" }]), b = await sale(office, [{ product: p, quantity: "2" }]);
    await ok(opening(p, "2"));
    const reserve = (doc: string) => ok(nord.call("POST", `${R}/fulfilment/${doc}/reserve`, { operationId: randomUUID() }), 200);
    expect(await reserve(a.doc)).toMatchObject({ reserved: "2.000", missing: "0.000" });
    expect(await reserve(b.doc)).toMatchObject({ missing: "2.000" });
    const d = await ok(act(nord, "deliveries", { salesDocumentId: b.doc, items: [{ salesItemId: b.items[0], quantity: "2", locationId: main }] }));
    expect(await code(act(nord, `deliveries/${d.id}/post`))).toEqual([409, "STOCK_INSUFFICIENT"]);
    const list = await nord.raw("GET", `${R}/deliveries/${d.id}/pick-list`);
    expect([list.statusCode, list.rawPayload.subarray(0, 4).toString()]).toEqual([200, "%PDF"]);
    expect((await mara.raw("GET", `${R}/deliveries/${d.id}/pick-list`)).statusCode).toBe(403);
    expect(await ok(act(nord, `fulfilment/${a.doc}/release`), 200)).toEqual({ released: 1 });
    await ok(act(nord, `deliveries/${d.id}/post`), 200);
  });
  test("Portal: nur eigene gebuchte Lieferungen, keine internen Angaben; Übergabe ergibt neue Fassung", async () => {
    const d = await delivered("1");
    const pdf = () => mara.raw("GET", `${R}/portal/deliveries/${d.id}/pdf`);
    const before = (await pdf()).rawPayload;
    await ok(nord.call("POST", `${R}/deliveries/${d.id}/handover`, { name: "Mara Lindental", handedOverAt: new Date().toISOString() }), 204);
    expect((await pdf()).rawPayload.equals(before)).toBe(false);
    const list = (await ok(mara.get(`${R}/portal/deliveries`), 200)).value, own = list.find((x: { id: string }) => x.id === d.id);
    expect(own.receiver).toBe("Mara Lindental");
    expect(Object.keys(own).sort()).toEqual(["carrier", "customerReference", "deliveredOn", "handedOverAt", "id", "items", "kind", "number", "orderNumber", "receiver", "shipping", "trackingNumber"]);
    expect((await ok(voss.get(`${R}/portal/deliveries`), 200)).value.map((x: { id: string }) => x.id)).not.toContain(d.id);
    expect((await voss.get(`${R}/portal/deliveries/${d.id}/pdf`)).status).toBe(404);
    // Noch Offenes erst, wenn der Kunde den Auftrag kennt; ohne Bestand, Preise und Lieferanten
    const partly = await sale(bakery, [{ product: d.p, quantity: "5" }]);
    const open = async (c = mara) => (await ok(c.get(`${R}/portal/deliveries`), 200)).outstanding.find((x: { id: string }) => x.id === partly.doc);
    expect(await open()).toBeUndefined();
    const part = await ok(act(nord, "deliveries", { salesDocumentId: partly.doc, items: [{ salesItemId: partly.items[0], quantity: "2", locationId: main }] }));
    await ok(act(nord, `deliveries/${part.id}/post`), 200);
    expect(await open()).toEqual({ id: partly.doc, number: expect.any(String), title: "Testauftrag", customerReference: "", orderedOn: expect.any(String), expectedOn: null, items: [{ name: "Position", unit: expect.any(String), ordered: "5.000", open: "3.000" }] });
    expect(await open(voss)).toBeUndefined();
    const draft = await ok(act(nord, "deliveries", { salesDocumentId: (await sale(bakery, [{ product: d.p, quantity: "1" }])).doc, items: undefined }).then(async (r) => r.status === 422 ? { status: 201, body: null } : r));
    expect(draft).toBeNull(); // ohne Reservierung entsteht kein leerer Entwurf
  });
});

describe("Material am Serviceauftrag", () => {
  const serviceOrder = async () => (await ok(nord.call("POST", `${O}/ServiceOrders`, { PartnerID: bakery, Title: "Gerät tauschen", Type: "onsite" }))).ID as string;
  const withdraw = (order: string, body: object, who = tech) => who.call("POST", `${R}/service-orders/${order}/material`, { operationId: randomUUID(), kind: "issue_service", ...body });

  test("aus dem Technikerbestand entnehmen, doppelte Übertragung, Rückgabe", async () => {
    const p = await product("serial"), order = await serviceOrder();
    await ok(opening(p, "2", { toLocationId: van, serials: ["M1", "M2"] }));
    const body = { operationId: randomUUID(), productId: p, quantity: "2", locationId: van, serials: ["M1", "M2"] };
    const [a, b] = await Promise.all([ok(withdraw(order, body)), ok(withdraw(order, body))]);
    expect(b).toEqual(a);
    const view = await ok(tech.get(`${R}/service-orders/${order}/material`), 200);
    expect(view.movements).toHaveLength(2);
    expect(view.ownLocationId).toBe(van);
    expect(view.movements[0]).not.toHaveProperty("unitCost");
    expect(await billable("stock_movement", a.movementIds[0])).toEqual({ quantity: "1.000", net: "150.00", cost: "80.00", status: "open" });
    const back = (more = {}) => tech.call("POST", `${R}/service-orders/${order}/material/return`, { operationId: randomUUID(), movementId: a.movementIds[0], quantity: "1", locationId: van, ...more });
    expect(await ok(back())).toMatchObject({ billing: "cancelled" });
    expect(await code(back())).toEqual([422, "VALIDATION"]);
    expect((await stock(p)).available).toBe("1.000");
    expect((await tech.call("POST", `${R}/service-orders/${order}/material`, { kind: "issue_service", ...body, operationId: randomUUID(), unitPrice: "1" })).status).toBe(403);
  });
  test("gemeldeter Bedarf steht am Auftrag, mit Bestellung und auch nach dem Verwerfen", async () => {
    const p = await product(), order = await serviceOrder(), other = await serviceOrder();
    const { ids } = await ok(nord.call("POST", `${R}/purchase/requests`, { items: [{ productId: p, quantity: "2", serviceOrderId: order, note: "Für Montag" }, { name: "Kabelkanal", quantity: "3", unit: "m", serviceOrderId: order }] }));
    const requests = async (id: string) => (await ok(tech.get(`${R}/service-orders/${id}/material`), 200)).requests as Record<string, unknown>[];
    expect(await requests(order)).toHaveLength(2);
    expect((await requests(order)).find((r) => r.id === ids[0])).toMatchObject({ quantity: "2.000", status: "open", note: "Für Montag", orderNumber: null, createdBy: "Kim Petersen" });
    expect(await requests(other)).toEqual([]);
    await ok(nord.call("POST", `${R}/purchase/requests/cancel`, { ids: [ids[1]] }), 200);
    expect((await requests(order)).map((r) => r.status).sort()).toEqual(["cancelled", "open"]);
  });
  test("Garantie und Verbrauch berechnen nichts; Leistungsnachweis enthält Material; danach gesperrt", async () => {
    const p = await product("none", { name: "Patchkabel Test" }), order = await serviceOrder();
    await ok(opening(p, "10", { toLocationId: van }));
    expect(await code(withdraw(order, { kind: "issue_warranty", productId: p, quantity: "1", locationId: van }))).toEqual([422, "VALIDATION"]);
    const w = await ok(withdraw(order, { kind: "issue_warranty", productId: p, quantity: "1", locationId: van, reason: "Garantiefall" }));
    await ok(withdraw(order, { kind: "loss", productId: p, quantity: "1", locationId: van, reason: "Beschädigt" }));
    await ok(withdraw(order, { productId: p, quantity: "3", locationId: van }));
    expect(await billable("stock_movement", w.movementIds[0])).toBeUndefined();
    const lines = await sys.db.asPrincipal(await principal(), async (c) => (await import("../src/modules/supply/deliveries.ts")).orderMaterial(c, order));
    expect(lines.map((l) => [l.description, l.quantity])).toEqual([["Patchkabel Test – Garantie", "1.000"], ["Patchkabel Test", "3.000"]]);
    expect((await nord.raw("GET", `${R}/service-orders/${order}/report-preview`)).statusCode).toBe(200);
    for (const body of [{ status: "in_progress" }, { status: "completed", workSummary: "Fertig" }]) await ok(nord.call("POST", `${R}/service-orders/${order}/status`, body, any), 204);
    expect(await code(withdraw(order, { productId: p, quantity: "1", locationId: van }))).toEqual([409, "ORDER_CLOSED"]);
  });
  test("Reservierung für den Auftrag wird bei der Entnahme verbraucht", async () => {
    const p = await product(), order = await serviceOrder();
    await ok(opening(p, "5"));
    expect(await ok(tech.call("POST", `${R}/service-orders/${order}/material/reserve`, { operationId: randomUUID(), productId: p, quantity: "3" }))).toMatchObject({ reserved: "3.000" });
    await ok(withdraw(order, { productId: p, quantity: "4", locationId: main }));
    expect(await stock(p)).toMatchObject({ available: "1.000", reserved: "0.000" });
  });
  const principal = async () => {
    const m = await one("SELECT m.id, m.user_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@nordlicht.example'");
    return { tenantId: tenant, userId: m.user_id, membershipId: m.id, partnerId: null, permissions: new Set<string>() };
  };
});

describe("Eingangsrechnungen", () => {
  const invoice = (items: object[], net: string, tax: string, gross: string, more: object = {}, who = nord) => who.call("POST", `${R}/supplier-invoices`, {
    supplierId: supplier, supplierNumber: `RE-${++count}`, invoiceDate: "2026-01-10", receivedOn: "2026-01-12", dueOn: "2026-02-10", netTotal: net, taxTotal: tax, grossTotal: gross, items, ...more });
  const view = (id: string) => ok(nord.get(`${R}/supplier-invoices/${id}`), 200);
  const codes = (v: { deviations: { code: string }[] }) => v.deviations.map((d) => d.code);

  test("Teilrechnungen zu Teilwareneingängen, Fracht, Abweichung nur mit Begründung", async () => {
    const p = await product(), po = await placeOrder([{ productId: p, quantity: "5" }]), line = po.items[0].id;
    await ok(receive(po.id, [{ orderItemId: line, quantity: "2" }]));
    const goods = (quantity: string, price: string, net: string) => ({ name: "Ware", category: "goods", orderItemId: line, productId: p, quantity, unitPrice: price, netAmount: net, taxRate: "19" });
    const a = await ok(invoice([goods("2", "80", "160.00"), { name: "Versand", category: "freight", quantity: "1", unitPrice: "4.90", netAmount: "4.90", taxRate: "19" }], "164.90", "31.33", "196.23"));
    expect(codes(await view(a.id))).toEqual([]);
    expect(await ok(act(nord, `supplier-invoices/${a.id}/approve`), 200)).toMatchObject({ status: "approved" });
    expect(await code(act(nord, `supplier-invoices/${a.id}/approve`))).toEqual([409, "DOCUMENT_FINAL"]);
    await expect(sys.owner.query("UPDATE supplier_invoice SET net_total = 1 WHERE id = $1", [a.id])).rejects.toThrow(/final/);
    await expect(sys.owner.query("DELETE FROM supplier_invoice_item WHERE invoice_id = $1", [a.id])).rejects.toThrow(/final/);

    const b = await ok(invoice([goods("3", "85", "255.00")], "255.00", "48.45", "303.45"));
    expect(codes(await view(b.id))).toEqual(["QUANTITY", "PRICE"]);
    await ok(receive(po.id, [{ orderItemId: line, quantity: "3" }]));
    expect(codes(await view(b.id))).toEqual(["PRICE"]);
    expect(await code(act(nord, `supplier-invoices/${b.id}/approve`))).toEqual([422, "DEVIATION_REASON"]);
    expect((await act(tech, `supplier-invoices/${b.id}/approve`)).status).toBe(403);
    await ok(act(books, `supplier-invoices/${b.id}/approve`, { note: "Preiserhöhung bestätigt" }), 200);
    expect(await view(b.id)).toMatchObject({ approvalKind: "other", approvedBy: "Robin Sommer", deviations: [{ code: "PRICE", position: 1 }] });
    expect((await ok(nord.get(`${R}/purchase/orders/${po.id}`), 200)).items[0].invoiced).toBe("5.000");

    const credit = await ok(invoice([goods("1", "80", "80.00")], "80.00", "15.20", "95.20", { kind: "credit_note", correctsId: a.id }));
    expect(await view(credit.id)).toMatchObject({ correctsNumber: a.number, deviations: [] });
  });
  test("Leistungsrechnung ohne Wareneingang, Dublette, rechnerische Prüfung", async () => {
    const service = { name: "Hosting", category: "service", quantity: "1", unitPrice: "50", netAmount: "50.00", taxRate: "19", serviceFrom: "2026-01-01", serviceTo: "2026-01-31" };
    const a = await ok(invoice([service], "50.00", "9.50", "59.50", { supplierNumber: "HOST-1" }));
    expect(codes(await view(a.id))).toEqual(["NO_ASSIGNMENT"]);
    expect(await code(invoice([service], "50.00", "9.50", "59.50", { supplierNumber: "HOST-1" }))).toEqual([409, "DUPLICATE"]);
    expect(await code(invoice([service], "50.00", "9.50", "60.00"))).toEqual([422, "VALIDATION"]);
    const wrong = await ok(invoice([service], "49.00", "9.50", "58.50"));
    expect(codes(await view(wrong.id))).toContain("NET_TOTAL");
    expect(await code(act(nord, `supplier-invoices/${wrong.id}/approve`, { note: "egal" }))).toEqual([422, "VALIDATION"]);
    await ok(act(nord, `supplier-invoices/${wrong.id}/reject`, { note: "Summe falsch" }), 200);
  });
  test("Originaldatei: Prüfsumme, Dublette, Download; fremder Mandant sieht nichts", async () => {
    const { id } = await ok(invoice([{ name: "X", quantity: "1", unitPrice: "1", netAmount: "1.00", taxRate: "0" }], "1.00", "0", "1.00"));
    const file = Buffer.from("%PDF-1.4\nTest\n%%EOF"), upload = (key = id) => nord.raw("POST", `${R}/supplier-invoices/${key}/files?fileName=Rechnung.pdf`, { payload: file, headers: { "content-type": "application/octet-stream", "content-length": String(file.length) } });
    const saved = await upload();
    expect(saved.statusCode).toBe(201);
    expect((await upload()).json().error.code).toBe("FILE_DUPLICATE");
    const url = `${R}/supplier-invoice-files/${saved.json().id}/content`;
    expect((await nord.raw("GET", url)).rawPayload.equals(file)).toBe(true);
    expect((await sued.get(url)).status).toBe(404);
    expect((await mara.get(url)).status).toBe(403);
  });
});

test("Rechte und Mandanten: fremde und externe Benutzer erreichen keine Bestandsdaten", async () => {
  const p = await product("serial");
  await ok(opening(p, "1", { serials: ["GEHEIM"] }));
  const serial = (await nord.get(`${O}/StockSerials?$filter=ProductID eq ${p}`)).body.value[0].ID;
  for (const set of ["StockProducts", "StockMovements", "StockSerials", "Deliveries", "PurchaseOrders", "PurchaseRequests", "GoodsReceipts", "Fulfilments", "SupplierInvoices", "ProductSuppliers", "StockCounts"]) {
    expect([set, (await mara.get(`${O}/${set}`)).status]).toEqual([set, 403]);
    expect([set, (await sued.get(`${O}/${set}`)).body.value.length]).toEqual([set, 0]);
  }
  expect((await sued.get(`${R}/stock/serials/${serial}`)).status).toBe(404);
  expect((await sued.get(`${R}/stock/products/${p}`)).status).toBe(404);
  expect(await code(opening(p, "1", { serials: ["X"] }, sued))).toEqual([409, "REFERENCE_INVALID"]);
  expect((await mara.get(`${R}/stock/find?code=GEHEIM`)).status).toBe(403);
  expect((await tech.get(`${O}/PurchaseOrders`)).status).toBe(403);
  expect((await tech.get(`${O}/StockSerials(${serial})`)).body).not.toHaveProperty("UnitCost");
});

describe("Kommissionierung mit Abweichungen", () => {
  const op = (who: TestClient, action: string, target: string, version: number, data: object, id = randomUUID()) => who.call("POST", `${R}/mobile/operations`, { id, action, target, ifMatch: `W/"${version}"`, data });
  const picking = async () => {
    const plain = await product(), serial = await product("serial"), batch = await product("batch"), key = count;
    await ok(opening(plain, "3")); await ok(opening(plain, "4", { toLocationId: van }));
    await ok(opening(serial, "3", { serials: [`K${key}-1`, `K${key}-2`, `K${key}-3`] })); await ok(opening(batch, "5", { batch: { number: `CH-${key}` } }));
    const s = await sale(bakery, [{ product: plain, quantity: "5" }, { product: serial, quantity: "2" }, { product: batch, quantity: "2" }]);
    const d = await ok(act(nord, "deliveries", { salesDocumentId: s.doc, items: [{ salesItemId: s.items[0], quantity: "5", locationId: main }, { salesItemId: s.items[1], quantity: "2", locationId: main }, { salesItemId: s.items[2], quantity: "2", locationId: main, batch: `CH-${key}` }] }));
    return { ...s, plain, serial, batch, id: d.id as string, sn: (n: number) => `K${key}-${n}`, view: () => ok(nord.get(`${R}/deliveries/${d.id}`), 200) };
  };

  test("Zwei Entnahmeorte, Fehlmenge mit Grund, Exemplare und Charge; der Rest bleibt am Auftrag offen", async () => {
    const x = await picking(), d = await x.view(), [a, b, c] = d.items.map((i: Row) => i.id) as [string, string, string], pick = (items: object[]) => op(tech, "delivery.pick", x.id, d.version, { items });
    expect(await code(pick([{ id: a, quantity: "5" }, { id: b, serials: [x.sn(1), x.sn(3)] }]))).toEqual([409, "STOCK_INSUFFICIENT"]); // im Lager liegen nur drei
    expect((await pick([{ id: a, quantity: "4" }])).body.error).toMatchObject({ code: "VALIDATION", details: [{ code: "REASON_REQUIRED" }] });
    expect((await pick([{ id: a, quantity: "3" }, { id: a, quantity: "3", locationId: van }])).body.error.details).toMatchObject([{ code: "QUANTITY_EXCEEDED" }]);
    expect(await code(pick([{ id: a, quantity: "3" , reason: "x" }, { id: b, serials: [x.sn(1), x.sn(3)], locationId: van }]))).toEqual([409, "SERIAL_ELSEWHERE"]);
    expect((await pick(d.items.map((i: Row) => ({ id: i.id, quantity: "0", reason: "nichts da" })))).body.error.code).toBe("VALIDATION");
    expect(await code(pick([{ id: randomUUID() }]))).toEqual([422, "VALIDATION"]);
    expect((await x.view()).status).toBe("draft");

    const items = [{ id: a, quantity: "3" }, { id: a, quantity: "2", locationId: van }, { id: b, quantity: "2", serials: [x.sn(1), x.sn(3)] }, { id: c, quantity: "1", reason: "Verpackung beschädigt" }], id = randomUUID();
    const first = await op(tech, "delivery.pick", x.id, d.version, { items }, id), again = await op(tech, "delivery.pick", x.id, d.version, { items }, id);
    expect(first).toMatchObject({ status: 200, body: { id: x.id, replayed: false } });
    expect(again.body).toEqual({ ...first.body, replayed: true });
    const picked = await x.view();
    expect(picked).toMatchObject({ status: "picked", internalNote: "Fehlmenge Position: 1 statt 2 Stück – Verpackung beschädigt" });
    expect(picked.items.map((i: { quantity: string; locationId: string; serials: Row[] }) => [three(i.quantity), i.locationId, i.serials.map((s) => s.number)])).toEqual([["3.000", main, []], ["2.000", van, []], ["2.000", main, [x.sn(1), x.sn(3)]], ["1.000", main, []]]);
    // Ein überholter Stand überschreibt nichts
    expect(await code(op(tech, "delivery.pick", x.id, d.version, {}))).toEqual([412, "CONFLICT_VERSION"]);
    expect(await code(op(books, "delivery.pick", x.id, picked.version, {}))).toEqual([403, "FORBIDDEN"]);
    expect(await code(op(sued, "delivery.pick", x.id, picked.version, {}))).toEqual([404, "NOT_FOUND"]);

    // Übergabe beim Kunden bucht und hält den Empfang fest, auch bei verlorener Antwort nur einmal
    const handover = { name: "Mara Lindental", handedOverAt: new Date(Date.now() - 60_000).toISOString() }, done = randomUUID();
    expect(await code(op(tech, "delivery.handover", x.id, picked.version, { ...handover, handedOverAt: new Date(Date.now() + 3_600_000).toISOString() }))).toEqual([422, "VALIDATION"]);
    for (const replayed of [false, true]) expect((await op(tech, "delivery.handover", x.id, picked.version, handover, done)).body).toMatchObject({ replayed });
    expect(await x.view()).toMatchObject({ status: "posted", receiver: "Mara Lindental", signed: false });
    expect(await stock(x.plain)).toMatchObject({ available: "2.000" });
    expect((await ok(nord.get(`${R}/fulfilment/${x.doc}`), 200)).items.map((i: { open: string }) => three(i.open))).toEqual(["0.000", "0.000", "1.000"]);
  });

  test("Zurückgelegtes eines anderen Auftrags bleibt liegen; Buchen mit Versandangaben", async () => {
    const x = await picking(), other = await sale(office, [{ product: x.serial, quantity: "3" }]);
    await ok(act(nord, `fulfilment/${other.doc}/reserve`, { operationId: randomUUID() }), 200);
    const d = await x.view(), items = d.items as Row[];
    expect(await code(op(tech, "delivery.pick", x.id, d.version, { items: [{ id: items[0]!.id, quantity: "3", reason: "Rest fehlt" }, { id: items[1]!.id, serials: [x.sn(1), x.sn(2)] }] }))).toEqual([409, "SERIAL_ELSEWHERE"]);
    const made = await op(tech, "delivery.pick", x.id, d.version, { items: [{ id: items[0]!.id, quantity: "3", reason: "Rest fehlt" }, { id: items[1]!.id, quantity: "0", reason: "vergeben" }] });
    expect(made.status).toBe(200);
    expect((await x.view()).items).toHaveLength(2);
    expect((await op(tech, "delivery.post", x.id, Number(/\d+/.exec(made.body.etag)![0]), { shipping: "carrier", carrier: "Paketdienst", trackingNumber: " 4711 ", packages: 2 })).status).toBe(200);
    expect(await x.view()).toMatchObject({ status: "posted", shipping: "carrier", carrier: "Paketdienst", trackingNumber: "4711", packages: 2 });
  });
});

describe("Teillieferungen, Liefersplit und Anlieferungen", () => {
  const reserve = (doc: string) => ok(nord.call("POST", `${R}/fulfilment/${doc}/reserve`, { operationId: randomUUID() }), 200);
  const plan = async (doc: string) => ok(nord.get(`${R}/fulfilment/${doc}`), 200);
  const view = (id: string) => ok(nord.get(`${R}/deliveries/${id}`), 200);
  const close = (doc: string, items: object[], reason = "Kunde verzichtet") => nord.call("POST", `${R}/fulfilment/${doc}/close`, { operationId: randomUUID(), reason, items });

  test("mehrere Teillieferungen nebeneinander: Menge genügt, Ort kommt aus Reservierung und freiem Bestand", async () => {
    const p = await product(), s = await sale(bakery, [{ product: p, quantity: "10" }]), [item] = s.items;
    await ok(opening(p, "4")); await reserve(s.doc);
    await ok(opening(p, "8", { toLocationId: van }));
    const create = (quantity: string, more: object = {}) => act(nord, "deliveries", { salesDocumentId: s.doc, items: [{ salesItemId: item, quantity }], ...more });
    const first = await ok(create("3", { plannedOn: "2027-01-11" }));
    // Eine verbleibende reservierte und vier freie aus dem Fahrzeug, je Ort eine Lieferung
    const second = await ok(create("5", { splitBy: "location" }));
    expect(second.deliveries).toHaveLength(2);
    const parts = (await Promise.all(second.deliveries.map((d: { id: string }) => view(d.id)))).flatMap((d) => d.items.map((i: { locationId: string; quantity: string }) => [i.locationId === main, i.quantity]));
    expect(parts.sort()).toEqual([[false, "4.000"], [true, "1.000"]]);
    expect((await plan(s.doc)).items[0]).toMatchObject({ open: "10.000", planned: "8.000", free: "2.000" });
    expect(await code(create("2.5"))).toEqual([422, "VALIDATION"]);
    await ok(act(nord, `deliveries/${first.id}/post`), 200);
    expect((await plan(s.doc)).items[0]).toMatchObject({ open: "7.000", planned: "5.000", delivered: "3.000" });
    expect((await view(first.id)).siblings).toHaveLength(2);
    // Mehr als im Lager liegt, lässt sich nicht einplanen
    const big = await sale(office, [{ product: p, quantity: "50" }]);
    expect((await act(nord, "deliveries", { salesDocumentId: big.doc, items: [{ salesItemId: big.items[0], quantity: "50" }] })).body.error.details[0]).toMatchObject({ code: "STOCK_INSUFFICIENT" });
    // Verplantes eines fremden Entwurfs zählt nicht als frei: 9 Stück im Lager, 5 davon in Entwürfen
    expect((await act(nord, "deliveries", { salesDocumentId: big.doc, items: [{ salesItemId: big.items[0], quantity: "5" }] })).status).toBe(422);
    await ok(act(nord, "deliveries", { salesDocumentId: big.doc, items: [{ salesItemId: big.items[0], quantity: "4" }] }));
    const row = (await ok(nord.get(`${O}/Fulfilments?$filter=ID eq ${s.doc}`), 200)).value[0];
    expect(row).toMatchObject({ Partial: true, CompleteOnly: false });
  });

  test("Liefersplit: Mengen und Exemplare wandern in eine eigene Lieferung, die Summe bleibt", async () => {
    const plain = await product(), serial = await product("serial"), s = await sale(bakery, [{ product: plain, quantity: "6", price: "10" }, { product: serial, quantity: "3" }]);
    await ok(opening(plain, "6")); await ok(opening(serial, "3", { serials: ["SP-1", "SP-2", "SP-3"] })); await reserve(s.doc);
    const d = await ok(act(nord, "deliveries", { salesDocumentId: s.doc })), before = await view(d.id), [a, b] = before.items;
    const split = (body: object, match = "*") => nord.call("POST", `${R}/deliveries/${d.id}/split`, body, { "if-match": match });
    expect(await code(split({ items: [{ itemId: a.id, quantity: "6" }, { itemId: b.id, quantity: "3" }] }))).toEqual([409, "SPLIT_EMPTY"]);
    expect(await code(split({ items: [{ itemId: a.id, quantity: "7" }] }))).toEqual([422, "VALIDATION"]);
    expect(await code(split({ items: [{ itemId: a.id, quantity: "1" }] }, 'W/"99"'))).toEqual([412, "CONFLICT_VERSION"]);
    const part = await ok(split({ plannedOn: "2027-02-01", items: [{ itemId: a.id, quantity: "2" }, { itemId: b.id, quantity: "1", serials: ["SP-2"] }] }));
    const [old, fresh] = [await view(d.id), await view(part.id)], shape = (x: { items: { quantity: string; serials: { number: string }[] }[] }) => x.items.map((i) => [i.quantity, i.serials.map((n) => n.number)]);
    expect(shape(old)).toEqual([["4.000", []], ["2.000", ["SP-1", "SP-3"]]]);
    expect(shape(fresh)).toEqual([["2.000", []], ["1.000", ["SP-2"]]]);
    expect(fresh).toMatchObject({ plannedOn: "2027-02-01", splitFromId: d.id, splitFromNumber: old.number, status: "draft" });
    for (const id of [part.id, d.id]) await ok(act(nord, `deliveries/${id}/post`), 200);
    expect((await plan(s.doc)).items.map((i: { open: string }) => i.open)).toEqual(["0.000", "0.000"]);
    expect(await code(split({ items: [{ itemId: old.items[0].id, quantity: "1" }] }))).toEqual([409, "DOCUMENT_FINAL"]);
    for (const who of [mara, books]) expect((await who.call("POST", `${R}/deliveries/${d.id}/split`, { items: [{ itemId: a.id, quantity: "1" }] }, any)).status).toBe(403);
    expect((await sued.call("POST", `${R}/deliveries/${d.id}/split`, { items: [{ itemId: a.id, quantity: "1" }] }, any)).status).toBe(404);
  });

  describe("Sammellieferung", () => {
    const two = async () => {
      const p = await product(), a = await sale(bakery, [{ product: p, quantity: "5", price: "100" }], { discount: "10" }), b = await sale(bakery, [{ product: p, quantity: "3", price: "50" }]);
      await sys.owner.query("UPDATE sales_document SET customer_reference = 'B-77' WHERE id = $1", [b.doc]);
      await ok(opening(p, "8")); await reserve(a.doc); await reserve(b.doc);
      const number = async (doc: string) => (await one("SELECT number FROM sales_document WHERE id = $1", [doc])).number as string;
      return { p, a, b, numbers: [await number(a.doc), await number(b.doc)] as [string, string] };
    };
    const collect = (a: { doc: string; items: string[] }, b: { items: string[] }, qa = "5", qb = "3", more: object = {}) => act(nord, "deliveries", { salesDocumentId: a.doc, items: [{ salesItemId: a.items[0], quantity: qa }, { salesItemId: b.items[0], quantity: qb }], ...more });

    test("ein Lieferschein für zwei Aufträge: Bestand, Fakturavorrat, Belegfluss und Portal je Auftrag", async () => {
      const { a, b, numbers } = await two();
      expect((await plan(a.doc)).companions).toContainEqual(expect.objectContaining({ id: b.doc, number: numbers[1], items: [expect.objectContaining({ id: b.items[0], free: "3.000" })] }));
      const d = await ok(collect(a, b)), both = numbers.join(", ");
      expect(await view(d.id)).toMatchObject({ orderNumber: both, orders: [{ id: a.doc }, { id: b.doc }], items: [{ orderId: a.doc }, { orderId: b.doc }] });
      // Beide Aufträge sehen dieselbe Lieferung, nichts ist doppelt einplanbar
      for (const x of [a, b]) {
        expect((await plan(x.doc)).deliveries.map((l: Row) => l.id)).toEqual([d.id]);
        expect((await plan(x.doc)).items[0].free).toBe("0.000");
        expect((await ok(nord.get(`${O}/Fulfilments?$filter=ID eq ${x.doc}`), 200)).value[0].OpenDeliveries).toBe(1);
      }
      expect((await ok(nord.get(`${O}/Deliveries?$filter=ID eq ${d.id}`), 200)).value[0].OrderNumber).toBe(both);
      await ok(act(nord, `deliveries/${d.id}/pick`), 200); await ok(act(nord, `deliveries/${d.id}/post`), 200);
      const items = (await view(d.id)).items as Row[];
      expect([await billable("delivery_item", items[0]!.id), await billable("delivery_item", items[1]!.id)]).toMatchObject([{ net: "450.00" }, { net: "150.00" }]);
      expect((await sys.owner.query("SELECT reference_id FROM billable_item WHERE source_id = ANY($1::uuid[]) ORDER BY net_amount DESC", [items.map((i) => i.id)])).rows.map((r) => r.reference_id)).toEqual([a.doc, b.doc]);
      for (const x of [a, b]) expect((await plan(x.doc)).items[0]).toMatchObject({ delivered: x === a ? "5.000" : "3.000", open: "0.000", reserved: "0.000" });
      const seen = (await ok(mara.get(`${R}/portal/deliveries`), 200)).value.find((x: Row) => x.id === d.id);
      expect(seen).toMatchObject({ orderNumber: both, customerReference: "B-77", items: [{ orderNumber: numbers[0] }, { orderNumber: numbers[1] }] });
      // Das PDF hängt im Dokumentenbestand an beiden Aufträgen
      const { objects } = await one("SELECT objects FROM doc_file WHERE ref_id = $1", [d.id]);
      expect([...objects].sort()).toEqual([d.id, a.doc, b.doc].sort());
      // Rückgabe nur aus dem zweiten Auftrag: Er wird wieder offen, der erste bleibt erledigt
      const back = await ok(act(nord, `deliveries/${d.id}/returns`, { operationId: randomUUID(), reason: "defekt", replacement: true, items: [{ itemId: items[1]!.id, quantity: "1", locationId: main }] }));
      expect((await view(back.id)).orderNumber).toBe(numbers[1]);
      expect([(await plan(a.doc)).items[0].open, (await plan(b.doc)).items[0].open]).toEqual(["0.000", "1.000"]);
    });

    test("teilen, Fehlmenge und Ändern halten den führenden Auftrag aktuell; nur komplett gilt je Auftrag", async () => {
      const { a, b, numbers } = await two(), rule = async (doc: string, on: boolean) => ok(nord.call("PUT", `${R}/fulfilment/${doc}/rule`, { completeOnly: on }, { "if-match": `W/"${(await plan(doc)).ruleVersion}"` }), 200);
      await rule(b.doc, true);
      expect(await code(collect(a, b, "5", "2"))).toEqual([409, "COMPLETE_ONLY"]);
      const d = await ok(collect(a, b, "2", "3")), lines = (await view(d.id)).items as Row[];
      expect(await code(act(nord, `deliveries/${d.id}/split`, { items: [{ itemId: lines[1]!.id, quantity: "1" }] }))).toEqual([409, "COMPLETE_ONLY"]);
      // Der ganze Auftrag darf in eine eigene Lieferung
      const own = await ok(act(nord, `deliveries/${d.id}/split`, { items: [{ itemId: lines[1]!.id, quantity: "3" }] }));
      expect([await view(own.id), await view(d.id)]).toMatchObject([{ salesDocumentId: b.doc, orderNumber: numbers[1] }, { salesDocumentId: a.doc, orderNumber: numbers[0] }]);
      await ok(act(nord, `deliveries/${own.id}/cancel`), 204);
      // Aus dem Entwurf des ersten Auftrags wird einer des zweiten
      const changed = await view(d.id);
      await ok(nord.call("PUT", `${R}/deliveries/${d.id}`, { items: [{ salesItemId: b.items[0], quantity: "3" }] }, { "if-match": `W/"${changed.version}"` }), 200);
      expect(await view(d.id)).toMatchObject({ salesDocumentId: b.doc, orders: [{ id: b.doc }] });
      await rule(b.doc, false);
      const mixed = await ok(collect(a, { items: a.items }, "1", "1")); expect((await view(mixed.id)).orders).toHaveLength(1);
    });

    test("fremder Kunde, abgeschlossener Auftrag und gleichzeitiges Buchen", async () => {
      const { p, a, b } = await two(), other = await sale(office, [{ product: p, quantity: "1" }]);
      expect((await collect(a, other, "1", "1")).body.error.details[0]).toMatchObject({ target: "items/1/salesItemId", code: "REFERENCE_INVALID" });
      expect((await plan(a.doc)).companions.map((x: Row) => x.id)).not.toContain(other.doc);
      // Zwei Lieferungen mit denselben Aufträgen in umgekehrter Reihenfolge blockieren sich nicht
      const first = await ok(collect(a, b, "2", "1")), second = await ok(collect(b, a, "2", "3"));
      const done = await Promise.all([act(nord, `deliveries/${first.id}/post`), act(nord, `deliveries/${second.id}/post`)]);
      expect(done.map((r) => r.status)).toEqual([200, 200]);
      const c = await two(); await sys.owner.query("UPDATE sales_document SET status = 'cancelled' WHERE id = $1", [c.b.doc]);
      expect(await code(collect(c.a, c.b))).toEqual([409, "STATE_INVALID"]);
    });
  });

  test("Restmenge schließen gibt Reserviertes frei, sperrt Verplantes und lässt sich zurücknehmen", async () => {
    const p = await product(), s = await sale(bakery, [{ product: p, quantity: "5" }]), [item] = s.items;
    await ok(opening(p, "5")); await reserve(s.doc);
    const d = await ok(act(nord, "deliveries", { salesDocumentId: s.doc, items: [{ salesItemId: item, quantity: "2" }] }));
    expect(await code(close(s.doc, [{ salesItemId: item, quantity: "4" }]))).toEqual([422, "VALIDATION"]);
    expect(await code(close(s.doc, [{ salesItemId: item, quantity: "3" }], " "))).toEqual([422, "VALIDATION"]);
    await ok(close(s.doc, [{ salesItemId: item, quantity: "3" }]), 200);
    expect((await stock(p)).available).toBe("3.000");
    await ok(act(nord, `deliveries/${d.id}/post`), 200);
    expect((await plan(s.doc)).items[0]).toMatchObject({ open: "0.000", closed: "3.000", delivered: "2.000" });
    expect((await one("SELECT sum(quantity)::text AS q FROM billable_item WHERE product_id = $1", [p])).q).toBe("2.000");
    const reopen = () => nord.call("POST", `${R}/fulfilment/${s.doc}/reopen`, { operationId: randomUUID(), salesItemId: item, reason: "Doch gewünscht" });
    expect(await ok(reopen(), 200)).toEqual({ reopened: "3.000" });
    expect(await code(reopen())).toEqual([409, "STATE_INVALID"]);
    expect((await plan(s.doc)).items[0].open).toBe("3.000");
    await expect(sys.owner.query("DELETE FROM delivery_closure")).rejects.toThrow();
  });

  test("nur komplett liefern: keine Teilmenge, kein Split, auch nicht nach einer Fehlmenge", async () => {
    const p = await product(), s = await sale(bakery, [{ product: p, quantity: "4" }]), [item] = s.items;
    await ok(opening(p, "4"));
    const rule = (completeOnly: boolean, match: number) => nord.call("PUT", `${R}/fulfilment/${s.doc}/rule`, { completeOnly }, { "if-match": `W/"${match}"` });
    expect(await ok(rule(true, 0), 200)).toEqual({ ruleVersion: 1, completeOnly: true });
    expect(await code(rule(false, 0))).toEqual([412, "CONFLICT_VERSION"]);
    const create = (quantity: string) => act(nord, "deliveries", { salesDocumentId: s.doc, items: [{ salesItemId: item, quantity }] });
    expect(await code(create("3"))).toEqual([409, "COMPLETE_ONLY"]);
    const d = await ok(create("4")), line = (await view(d.id)).items[0].id;
    expect(await code(act(nord, `deliveries/${d.id}/split`, { items: [{ itemId: line, quantity: "1" }] }))).toEqual([409, "COMPLETE_ONLY"]);
    await ok(act(nord, `deliveries/${d.id}/pick`, { items: [{ id: line, quantity: "3", reason: "Eines fehlt" }] }), 200);
    expect(await code(act(nord, `deliveries/${d.id}/post`))).toEqual([409, "COMPLETE_ONLY"]);
    await ok(rule(false, 1), 200);
    await ok(act(nord, `deliveries/${d.id}/post`), 200);
  });

  test("Anlieferung ankündigen, teilen, vereinnahmen; Storno des Eingangs öffnet sie wieder", async () => {
    const p = await product(), s = await sale(bakery, [{ product: p, quantity: "10" }]);
    const po = await placeOrder([{ productId: p, quantity: "10", salesItemId: s.items[0] }]), line = po.items[0].id;
    const announce = (body: object, who = nord) => who.call("POST", `${R}/purchase/orders/${po.id}/inbound`, body), get = (id: string) => ok(nord.get(`${R}/purchase/inbound/${id}`), 200);
    const a = await ok(announce({ expectedOn: "2027-01-05", supplierNote: "LS-77", items: [{ orderItemId: line, quantity: "7" }] }));
    expect(await code(announce({ items: [{ orderItemId: line, quantity: "4" }] }))).toEqual([422, "VALIDATION"]);
    const rest = await ok(announce({}));
    expect((await get(rest.id)).items[0]).toMatchObject({ quantity: "3.000", maximum: "3.000", salesDocumentId: s.doc });
    expect(await code(announce({}))).toEqual([409, "NOTHING_TO_DELIVER"]);
    const b = await ok(act(nord, `purchase/inbound/${a.id}/split`, { expectedOn: "2027-01-20", items: [{ orderItemId: line, quantity: "2" }] }));
    expect(await code(act(nord, `purchase/inbound/${a.id}/split`, { items: [{ orderItemId: line, quantity: "5" }] }))).toEqual([409, "SPLIT_EMPTY"]);
    expect([(await get(a.id)).items[0].quantity, (await get(b.id)).items[0].quantity, (await get(b.id)).splitFromId]).toEqual(["5.000", "2.000", a.id]);
    expect((await plan(s.doc)).inbound.map((x: { id: string }) => x.id).sort()).toEqual([a.id, b.id, rest.id].sort());
    expect((await stock(p)).available).toBe("0.000"); // Ankündigungen buchen nichts

    // Vier statt fünf geliefert: die Anlieferung ist erledigt, eines bleibt an der Bestellung offen
    const receive = (inboundId: string, quantity: string) => nord.call("POST", `${R}/purchase/orders/${po.id}/receipts`, { operationId: randomUUID(), inboundId, items: [{ orderItemId: line, quantity }] });
    const order = async () => (await ok(nord.get(`${O}/PurchaseOrders?$filter=ID eq ${po.id}`), 200)).value[0];
    expect(await order()).toMatchObject({ Announced: true, Content: po.items[0].name });
    expect((await ok(nord.get(`${R}/purchase/orders/${po.id}`), 200))).toMatchObject({ receivedNet: "0.00", invoicedNet: "0.00", items: [{ announced: "10.000" }] });
    expect((await ok(nord.get(`${R}/purchase/receivable`), 200)).announced.filter((x: { orderId: string }) => x.orderId === po.id)).toHaveLength(3);
    const receipt = await ok(receive(a.id, "4"));
    // Mit dem ersten Eingang ist die Bestellung nicht mehr nur angekündigt; der Warenwert steht nur da, wo der Einkauf offen ist
    expect(await order()).toMatchObject({ Announced: false });
    const shown = await ok(nord.get(`${R}/purchase/receipts/${receipt.id}`), 200);
    expect(shown).toMatchObject({ inboundId: a.id, orderNumber: po.number, billed: false, items: [{ ordered: "10.000", open: "6.000", quantity: "4.000" }] }); expect(Number(shown.netValue)).toBeGreaterThan(0);
    expect(await get(a.id)).toMatchObject({ status: "received", receiptId: receipt.id });
    expect(await code(receive(a.id, "1"))).toEqual([409, "DOCUMENT_FINAL"]);
    expect(await code(act(nord, `purchase/inbound/${a.id}/cancel`))).toEqual([409, "DOCUMENT_FINAL"]);
    expect((await stock(p)).reserved).toBe("4.000");
    await ok(nord.call("POST", `${R}/purchase/receipts/${receipt.id}/reverse`, { operationId: randomUUID(), reason: "Falsche Bestellung" }));
    expect((await get(a.id)).status).toBe("announced");
    await ok(receive(a.id, "5"));
    // Rest der Bestellung geschlossen: nichts mehr zu erwarten
    await ok(act(nord, `purchase/orders/${po.id}/close-items`, { reason: "Nicht lieferbar" }), 200);
    expect([(await get(b.id)).status, (await get(rest.id)).status]).toEqual(["cancelled", "cancelled"]);

    expect((await announce({}, mara)).status).toBe(403);
    expect((await sued.get(`${R}/purchase/inbound/${a.id}`)).status).toBe(404);
    expect((await ok(sued.get(`${O}/InboundDeliveries`), 200)).value.filter((x: { ID: string }) => x.ID === a.id)).toEqual([]);
    const flow = await sys.owner.query("SELECT 1 FROM document_flow WHERE from_type = 'inbound_delivery' AND from_id = $1 AND to_type = 'goods_receipt'", [a.id]);
    expect(flow.rowCount).toBe(2);
  });

  test("Eingang ohne Bezug zur Anlieferung verringert die früheste Ankündigung", async () => {
    const [p, q] = [await product(), await product()], po = await placeOrder([{ productId: p, quantity: "6" }, { productId: q, quantity: "1" }]), [x, y] = po.items;
    const announce = (expectedOn: string, items: object[]) => ok(nord.call("POST", `${R}/purchase/orders/${po.id}/inbound`, { expectedOn, items }));
    const early = await announce("2027-01-05", [{ orderItemId: x.id, quantity: "2" }, { orderItemId: y.id, quantity: "1" }]), late = await announce("2027-01-09", [{ orderItemId: x.id, quantity: "4" }]);
    await ok(nord.call("POST", `${R}/purchase/orders/${po.id}/receipts`, { operationId: randomUUID(), items: [{ orderItemId: x.id, quantity: "3" }] }));
    const items = async (id: string) => (await ok(nord.get(`${R}/purchase/inbound/${id}`), 200)).items.map((i: { orderItemId: string; quantity: string }) => [i.orderItemId, i.quantity]);
    expect([await items(early.id), await items(late.id)]).toEqual([[[y.id, "1.000"]], [[x.id, "3.000"]]]);
  });

  test("Bestellvorschlag zum Kundenauftrag: Fehlendes und gemeldeter Bedarf, danach nichts mehr", async () => {
    const p = await product(), s = await sale(bakery, [{ product: p, quantity: "5" }]);
    await ok(opening(p, "1")); await reserve(s.doc);
    const needs = async () => (await ok(nord.get(`${R}/purchase/needs?kind=order&id=${s.doc}`), 200)).value;
    await ok(nord.call("POST", `${R}/purchase/requests`, { items: [{ productId: p, quantity: "1", source: "sales_order", salesItemId: s.items[0] }] }));
    const [need] = await needs();
    expect(need).toMatchObject({ productId: p, quantity: "4.000", salesItemId: s.items[0] });
    expect(need.requestIds).toHaveLength(1);
    const po = await placeOrder([need].map(({ expectedOn: _, ...x }) => x));
    expect(po.items[0].references).toMatchObject([{ kind: "order", id: s.doc }]);
    expect(await needs()).toEqual([]);
  });

  test("neue Fassung der Bestellung verwirft Ankündigungen und darf angekündigte Positionen streichen", async () => {
    const [p, q] = [await product(), await product()], po = await placeOrder([{ productId: p, quantity: "2" }, { productId: q, quantity: "2" }]);
    const a = await ok(nord.call("POST", `${R}/purchase/orders/${po.id}/inbound`, {}));
    await ok(act(nord, `purchase/orders/${po.id}/revise`), 200);
    expect((await ok(nord.get(`${R}/purchase/inbound/${a.id}`), 200)).status).toBe("cancelled");
    const keep = po.items[0];
    await ok(nord.call("PUT", `${R}/purchase/orders/${po.id}/items`, { items: [{ id: keep.id, productId: p, quantity: "3" }] }, any), 200);
  });
});

describe("Lieferantenanfrage und Angebotsvergleich", () => {
  const I = `${R}/purchase/inquiries`;
  let other: string;
  beforeAll(async () => { other = (await one("SELECT id FROM business_partner WHERE name LIKE 'Serverwerk%'")).id; });
  const load = (id: string) => ok(nord.get(`${I}/${id}`), 200);
  const create = async (body: object) => load((await ok(nord.call("POST", I, { supplierIds: [supplier, other], ...body }))).id);
  const send = async (id: string) => { await ok(act(nord, `purchase/inquiries/${id}/send`), 200); return load(id); };
  type Inquiry = Awaited<ReturnType<typeof load>>;
  const seat = (q: Inquiry, supplierId: string) => q.suppliers.find((s: { supplierId: string }) => s.supplierId === supplierId);
  const quote = (q: Inquiry, supplierId: string, prices: (string | null)[], more: object = {}) => nord.call("PUT", `${I}/${q.id}/suppliers/${seat(q, supplierId).id}/quote`, {
    prices: prices.flatMap((unitPrice, i) => (unitPrice === null ? [] : [{ itemId: q.items[i].id, unitPrice }])), ...more }, any);
  const order = (q: Inquiry, picks: (string | null)[], more: object = {}) => nord.call("POST", `${I}/${q.id}/order`, {
    operationId: randomUUID(), awards: picks.flatMap((s, i) => (s ? [{ itemId: q.items[i].id, invitationId: seat(q, s).id }] : [])), ...more }, any);

  test("vergleicht Summen mit Versand, markiert den günstigsten Preis und bestellt je Lieferant", async () => {
    const a = await product(), b = await product();
    let q = await create({ items: [{ productId: a, quantity: "10" }, { productId: b, quantity: "3" }, { name: "Einweisung", quantity: "1", unit: "Pauschale" }], neededOn: "2027-02-01" });
    expect([q.status, q.number]).toEqual(["draft", expect.stringMatching(/^48\d{5}$/)]);
    expect(await code(quote(q, supplier, ["1"]))).toEqual([409, "STATE_INVALID"]);
    q = await send(q.id);
    await ok(quote(q, supplier, ["10", "20.1234", "50"], { quoteNumber: "ANG-1", shippingCost: "9.90" }), 200);
    await ok(quote(q, other, ["9.5", "25", "50"], { shippingCost: "0" }), 200);
    q = await load(q.id);
    expect([seat(q, supplier), seat(q, other)].map((s) => [s.goods, s.total, s.complete, s.best])).toEqual([["210.37", "220.27", true, false], ["220.00", "220.00", true, true]]);
    expect(q.items.map((i: { cheapest: string[] }) => i.cheapest)).toEqual([[seat(q, other).id], [seat(q, supplier).id], expect.arrayContaining([seat(q, other).id, seat(q, supplier).id])]);

    const operationId = randomUUID();
    const { orders } = await ok(order(q, [other, supplier, null], { operationId, note: "Je Artikel günstigster" }));
    expect((await ok(order(q, [other, supplier, null], { operationId, note: "Je Artikel günstigster" }))).orders).toEqual(orders);
    const [first, second] = await Promise.all(orders.map((o: Row) => ok(nord.get(`${R}/purchase/orders/${o.id}`), 200)));
    expect([first.status, first.supplierId, first.netTotal, first.items[0].unitPrice, first.items[0].expectedOn]).toEqual(["draft", other, "95.00", "9.5000", "2027-02-01"]);
    expect(second.items.map((i: { name: string; netAmount: string }) => [i.name, i.netAmount])).toEqual([[expect.stringContaining("Testartikel"), "60.37"], ["Versandkosten", "9.90"]]);
    expect(second.note).toBe("Gemäß Ihrem Angebot ANG-1.");
    q = await load(q.id);
    expect([q.status, q.awardNote, seat(q, supplier).orderNumber]).toEqual(["ordered", "Je Artikel günstigster", second.number]);
    expect(await code(quote(q, supplier, ["1", "1", "1"]))).toEqual([409, "DOCUMENT_FINAL"]);
    await expect(sys.owner.query("UPDATE supplier_inquiry_price SET unit_price = 1 WHERE inquiry_id = $1", [q.id])).rejects.toMatchObject({ code: "NX114" });
    expect(JSON.stringify(await ok(nord.get(`${R}/document-flow/supplier_inquiry/${q.id}`), 200))).toContain(second.number);
  });

  test("Bedarf für einen Kundenauftrag bleibt einmalig: angefragt, verworfen, neu angefragt, bestellt", async () => {
    const p = await product(), s = await sale(bakery, [{ product: p, quantity: "5" }]), source = { kind: "order", id: s.doc };
    await ok(nord.call("POST", `${R}/purchase/requests`, { items: [{ productId: p, quantity: "2", salesItemId: s.items[0] }] }));
    let q = await create({ source });
    expect(q.items).toMatchObject([{ quantity: "5.000", salesItemId: s.items[0], references: [{ kind: "order", id: s.doc }] }]);
    const requests = (await sys.owner.query("SELECT id FROM purchase_request WHERE product_id = $1", [p])).rows.map((r) => r.id);
    expect(requests).toHaveLength(2);
    expect((await ok(nord.get(`${R}/purchase/needs?kind=order&id=${s.doc}`), 200)).value).toEqual([]);
    expect(await code(nord.call("POST", `${R}/purchase/requests/order`, { operationId: randomUUID(), ids: requests, supplierId: supplier }))).toEqual([409, "REQUEST_IN_INQUIRY"]);
    expect(await code(nord.call("POST", I, { supplierIds: [supplier], source }))).toEqual([409, "NOTHING_TO_ORDER"]);
    expect(await code(nord.call("POST", I, { supplierIds: [supplier], requestIds: requests }))).toEqual([409, "REQUEST_IN_INQUIRY"]);
    await ok(act(nord, `purchase/inquiries/${q.id}/cancel`), 200);
    q = await send((await create({ source })).id);
    expect(q.items).toMatchObject([{ quantity: "5.000" }]);
    await ok(quote(q, other, ["7"]), 200);
    const { orders: [po] } = await ok(order(q, [other]));
    expect((await ok(nord.get(`${R}/purchase/orders/${po.id}`), 200)).items[0].references).toMatchObject([{ kind: "order", id: s.doc }]);
    expect((await sys.owner.query("SELECT DISTINCT status FROM purchase_request WHERE product_id = $1", [p])).rows).toEqual([{ status: "ordered" }]);
    expect((await ok(nord.get(`${R}/purchase/needs?kind=order&id=${s.doc}`), 200)).value).toEqual([]);
  });

  test("nur Teile angeboten, Absage, abgelaufenes Angebot; Entwurf ändern und Lieferanten nachfragen", async () => {
    const a = await product(), b = await product();
    const [r1, r2] = (await ok(nord.call("POST", `${R}/purchase/requests`, { items: [{ productId: a, quantity: "2" }, { productId: b, quantity: "4" }] }))).ids;
    let q = await create({ supplierIds: [supplier], requestIds: [r1, r2] });
    const put = (path: string, body: object, match: Record<string, string> = any) => nord.call("PUT", `${I}/${q.id}${path}`, body, match);
    expect((await put("/items", { items: [] }, {})).status).toBe(428);
    expect((await put("/items", { items: [] }, { "if-match": 'W/"99"' })).status).toBe(412);
    await ok(put("/items", { items: [{ id: q.items[1].id, quantity: "6" }, { productId: a, quantity: "1" }] }), 200);
    // Die entfernte Position gibt ihren Bedarf wieder frei
    expect((await one("SELECT inquiry_item_id FROM purchase_request WHERE id = $1", [r1])).inquiry_item_id).toBeNull();
    q = await send(q.id);
    expect(q.items.map((i: { quantity: string }) => i.quantity)).toEqual(["6.000", "1.000"]);
    expect(await code(put("/items", { items: [] }))).toEqual([409, "STATE_INVALID"]);
    await ok(act(nord, `purchase/inquiries/${q.id}/suppliers`, { supplierIds: [other] }), 200);
    q = await load(q.id);
    expect((await one("SELECT count(*)::int AS n FROM supply_pdf WHERE document_type = 'supplier_inquiry' AND document_id = ANY($1::uuid[])", [q.suppliers.map((s: Row) => s.id)])).n).toBe(2);
    const pdf = await nord.raw("GET", `${I}/${q.id}/suppliers/${seat(q, other).id}/pdf`);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    expect((await quote(q, supplier, [])).status).toBe(422);
    await ok(quote(q, supplier, ["3", null], { validUntil: "2020-01-01" }), 200);
    await ok(quote(q, other, [], { declined: true, note: "Nicht lieferbar" }), 200);
    q = await load(q.id);
    expect(seat(q, supplier)).toMatchObject({ status: "quoted", expired: true, complete: false, best: false, offered: 1 });
    expect(seat(q, other)).toMatchObject({ status: "declined", offered: 0, total: "0.00" });
    expect(await code(order(q, [null, supplier]))).toEqual([422, "VALIDATION"]);
    await ok(order(q, [supplier, null]));
    expect((await one("SELECT status FROM purchase_request WHERE id = $1", [r2])).status).toBe("ordered");
  });

  test("Rechte, Mandant und leere Anfrage", async () => {
    const q = await create({});
    expect(await code(act(nord, `purchase/inquiries/${q.id}/send`))).toEqual([409, "INQUIRY_INCOMPLETE"]);
    expect((await tech.get(`${I}/${q.id}`)).status).toBe(403);
    expect((await mara.get(`${I}/${q.id}`)).status).toBe(403);
    expect((await sued.get(`${I}/${q.id}`)).status).toBe(404);
    expect((await nord.call("POST", I, { supplierIds: [office] })).status).toBe(422);
  });
});

test("Lieferung ohne Kundenauftrag: ein Schritt bis zum Entwurf, danach wie jede andere; Auftrag schließt sich selbst", async () => {
  const plain = await product(), serial = await product("serial"), poor = await product(), service = await product("none", { kind: "service", stocked: false });
  await ok(opening(plain, "10")); await ok(opening(serial, "2", { quantity: "2", serials: ["D-1", "D-2"] }));
  const direct = (items: object[], more: object = {}, who = nord) => who.call("POST", `${R}/deliveries/direct`, { operationId: randomUUID(), partnerId: bakery, items, ...more });
  const order = async (id: string) => (await one("SELECT status, auto_completed AS auto, net_total::text AS net FROM sales_document WHERE id = $1", [id]));
  const issue = async (call: ReturnType<typeof direct>) => { const r = await call; return [r.status, r.body.error?.details?.[0]?.target, r.body.error?.details?.[0]?.code]; };

  // Fehlt Ware oder ist es keine, entsteht weder Auftrag noch Lieferung
  const before = (await one("SELECT count(*)::int AS n FROM sales_document")).n;
  expect(await issue(direct([{ productId: plain, quantity: "1" }, { productId: poor, quantity: "1" }]))).toEqual([422, "items/1/quantity", "STOCK_INSUFFICIENT"]);
  expect(await issue(direct([{ productId: service, quantity: "1" }]))).toEqual([422, "items/0/productId", "PRODUCT_NOT_STOCKED"]);
  expect(await issue(direct([{ productId: serial, quantity: "0.5" }]))).toEqual([422, "items/0/quantity", "INVALID_VALUE"]);
  expect((await direct([{ productId: plain, quantity: "1" }], {}, mara)).status).toBe(403);
  expect((await direct([{ productId: plain, quantity: "1" }], {}, sued)).status).toBe(422);
  expect((await one("SELECT count(*)::int AS n FROM sales_document")).n).toBe(before);

  const operationId = randomUUID(), made = await ok(direct([{ productId: plain, quantity: "3" }, { productId: serial, quantity: "1" }], { operationId }));
  expect((await ok(direct([{ productId: plain, quantity: "3" }, { productId: serial, quantity: "1" }], { operationId }))).id).toBe(made.id);
  expect(await order(made.salesDocumentId)).toEqual({ status: "open", auto: false, net: "600.00" });
  await ok(act(nord, `deliveries/${made.id}/post`), 200);
  expect(await order(made.salesDocumentId)).toMatchObject({ status: "completed", auto: true });
  const view = await ok(nord.get(`${R}/deliveries/${made.id}`), 200);
  expect((await billable("delivery_item", view.items[0].id)).net).toBe("450.00");
  // Ersatz öffnet den Auftrag wieder, ohne Zutun
  await ok(act(nord, `deliveries/${made.id}/returns`, { operationId: randomUUID(), replacement: true, reason: "defekt", items: [{ itemId: view.items[0].id, quantity: "1", locationId: main, state: "defective" }] }));
  expect(await order(made.salesDocumentId)).toMatchObject({ status: "open", auto: false });

  const gift = await ok(direct([{ productId: plain, quantity: "1" }], { free: true }));
  expect((await order(gift.salesDocumentId)).net).toBe("0.00");
  await ok(act(nord, `deliveries/${gift.id}/cancel`), 204);
  expect((await order(gift.salesDocumentId)).status).toBe("cancelled");
});

describe("Rahmenvereinbarung und Abruf", () => {
  const A = `${R}/purchase/agreements`, day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }), from = day.format(new Date()), until = day.format(new Date(Date.now() + 90 * 86400000));
  const load = (id: string) => ok(nord.get(`${A}/${id}`), 200);
  const create = async (items: object[], more: object = {}) => load((await ok(nord.call("POST", A, { supplierId: supplier, validFrom: from, validTo: until, items, ...more }))).id);
  const active = async (items: object[], more: object = {}) => { const a = await create(items, more); await ok(act(nord, `purchase/agreements/${a.id}/activate`), 200); return load(a.id); };
  type Agreement = Awaited<ReturnType<typeof load>>;
  const callOff = (a: Agreement, quantities: (string | null)[], more: object = {}) => nord.call("POST", `${A}/${a.id}/call-offs`, { operationId: randomUUID(), items: quantities.flatMap((quantity, i) => (quantity ? [{ itemId: a.items[i].id, quantity }] : [])), ...more });
  const counts = async (a: Agreement) => (await load(a.id)).items.map((i: Record<string, string>) => [i.quantity, i.called, i.delivered, i.open].map((v) => Number(v)));
  const order = (id: string) => ok(nord.get(`${R}/purchase/orders/${id}`), 200);
  const issue = async (call: Promise<{ status: number; body: { error?: { details?: { target: string; code: string }[] } } }>) => { const r = await call; return [r.status, r.body.error?.details?.[0]?.target, r.body.error?.details?.[0]?.code]; };

  test("jeder Abruf verringert die Rahmenmenge; mehr als offen geht nicht, Storno gibt sie frei", async () => {
    const p = await product();
    const a = await active([{ productId: p, quantity: "10", unitPrice: "61.5" }, { name: "Papier", unit: "Paket", quantity: "100", unitPrice: "3.95" }], { supplierReference: "RV-77" });
    expect([a.status, a.phase, a.callable, a.number, a.total, a.openTotal]).toEqual(["active", "active", true, expect.stringMatching(/^42\d{5}$/), "1010.00", "1010.00"]);
    const operationId = randomUUID(), first = await ok(callOff(a, ["4", "25"], { operationId, expectedOn: until }));
    expect(await ok(callOff(a, ["4", "25"], { operationId, expectedOn: until }))).toEqual(first);
    let po = await order(first.id);
    expect([po.status, po.supplierId, po.expectedOn, po.netTotal]).toEqual(["draft", supplier, until, "344.75"]);
    expect(po.items).toMatchObject([{ productId: p, quantity: "4.000", unitPrice: "61.5000", agreementId: a.id, agreementNumber: a.number }, { name: "Papier", unit: "Paket", agreementNumber: a.number }]);
    expect(await counts(a)).toEqual([[10, 4, 0, 6], [100, 25, 0, 75]]);
    expect(await issue(callOff(a, ["6.001"]))).toEqual([422, "items/0/quantity", "AGREEMENT_EXCEEDED"]);

    // Beim Bearbeiten bleibt der Bezug, auch wenn die Oberfläche ihn nicht mitschickt; die Menge ist weiter begrenzt
    const items = (quantity: string, more: object = {}) => nord.call("PUT", `${R}/purchase/orders/${first.id}/items`, { items: [{ id: po.items[0].id, productId: p, quantity, unitPrice: "61.5", ...more }] }, any);
    expect(await issue(items("11"))).toEqual([422, "items/0/quantity", "AGREEMENT_EXCEEDED"]);
    await ok(items("7"), 200);
    expect(await counts(a)).toEqual([[10, 7, 0, 3], [100, 0, 0, 100]]);

    for (const step of ["submit", "order"]) await ok(act(nord, `purchase/orders/${first.id}/${step}`), 200);
    po = await order(first.id);
    await ok(receive(first.id, [{ orderItemId: po.items[0].id, quantity: "5" }]));
    expect(await counts(a)).toEqual([[10, 7, 5, 3], [100, 0, 0, 100]]);
    // Eine geschlossene Restmenge steht wieder zum Abruf bereit
    await ok(act(nord, `purchase/orders/${first.id}/close-items`, { reason: "Rest später" }), 200);
    expect(await counts(a)).toEqual([[10, 5, 5, 5], [100, 0, 0, 100]]);

    const second = await ok(callOff(a, ["5", "100"]));
    expect((await load(a.id)).phase).toBe("used_up");
    await ok(act(nord, `purchase/orders/${second.id}/cancel`, { reason: "Doppelt" }), 200);
    const after = await load(a.id);
    expect([after.phase, after.openTotal, after.orders.map((o: { status: string }) => o.status).sort()]).toEqual(["active", "702.50", ["cancelled", "completed"]]);
    expect(JSON.stringify(await ok(nord.get(`${R}/document-flow/purchase_agreement/${a.id}`), 200))).toContain(first.number);
  });

  test("zwei gleichzeitige Abrufe nehmen nicht dieselbe Restmenge", async () => {
    const a = await active([{ name: "Toner", quantity: "10", unitPrice: "40" }]);
    const results = await Promise.all([callOff(a, ["6"]), callOff(a, ["6"])]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(await counts(a)).toEqual([[10, 6, 0, 4]]);
  });

  test("Bedarf wird zuerst aus der Rahmenvereinbarung bestellt, solange genug offen ist", async () => {
    const p = await product(), a = await active([{ productId: p, quantity: "10", unitPrice: "55" }]);
    const demand = async (quantity: string) => {
      const ids = (await ok(nord.call("POST", `${R}/purchase/requests`, { items: [{ productId: p, quantity }] }))).ids;
      return (await order((await ok(nord.call("POST", `${R}/purchase/requests/order`, { operationId: randomUUID(), ids, supplierId: supplier }))).orders[0].id)).items[0];
    };
    expect(await demand("8")).toMatchObject({ unitPrice: "55.0000", agreementNumber: a.number });
    expect(await demand("3")).toMatchObject({ unitPrice: "80.0000", agreementNumber: null });
    expect(await counts(a)).toEqual([[10, 8, 0, 2]]);
  });

  test("Entwurf ändern, abschließen, verlängern, beenden; Festes bleibt fest", async () => {
    const p = await product(), a = await create([{ productId: p, quantity: "5" }]);
    expect(a.items).toMatchObject([{ unitPrice: "80.0000", netAmount: "400.00" }]);
    expect(await issue(callOff(a, ["1"]))).toEqual([422, "items/0/quantity", "AGREEMENT_NOT_ACTIVE"]);
    const head = { supplierId: supplier, validFrom: from, validTo: until }, put = (path: string, body: object, match: Record<string, string> = any) => nord.call("PUT", `${A}/${a.id}${path}`, body, match);
    expect((await put("/items", { items: [] }, {})).status).toBe(428);
    expect((await put("/items", { items: [] }, { "if-match": 'W/"99"' })).status).toBe(412);
    expect((await put("", { ...head, validTo: "2020-01-01" })).status).toBe(422);
    await ok(put("/items", { items: [] }), 200);
    expect(await code(act(nord, `purchase/agreements/${a.id}/activate`))).toEqual([409, "AGREEMENT_INCOMPLETE"]);
    await ok(put("/items", { items: [{ productId: p, quantity: "5", unitPrice: "70" }] }), 200);
    expect((await nord.raw("GET", `${A}/${a.id}/pdf`)).headers["content-disposition"]).toContain("Entwurf");
    await ok(act(nord, `purchase/agreements/${a.id}/activate`), 200);
    expect((await one("SELECT count(*)::int AS n FROM supply_pdf WHERE document_type = 'purchase_agreement' AND document_id = $1", [a.id])).n).toBe(1);
    expect(await code(put("/items", { items: [] }))).toEqual([409, "DOCUMENT_FINAL"]);
    expect(await code(put("", { ...head, validFrom: "2026-01-01" }))).toEqual([409, "DOCUMENT_FINAL"]);
    await expect(sys.owner.query("UPDATE purchase_agreement_item SET unit_price = 1 WHERE agreement_id = $1", [a.id])).rejects.toMatchObject({ code: "NX114" });

    // Außerhalb der Laufzeit kein neuer Abruf; ein bestehender Entwurf lässt sich nur noch verringern
    const now = await load(a.id), draft = await ok(callOff(now, ["3"])), line = (await order(draft.id)).items[0];
    await sys.owner.query("ALTER TABLE purchase_agreement DISABLE TRIGGER purchase_agreement_guard");
    await sys.owner.query("UPDATE purchase_agreement SET valid_from = '2026-01-01', valid_to = '2026-01-31' WHERE id = $1", [a.id]);
    await sys.owner.query("ALTER TABLE purchase_agreement ENABLE TRIGGER purchase_agreement_guard");
    expect([(await load(a.id)).phase, await issue(callOff(now, ["1"]))]).toEqual(["expired", [422, "items/0/quantity", "AGREEMENT_NOT_ACTIVE"]]);
    const set = (quantity: string) => nord.call("PUT", `${R}/purchase/orders/${draft.id}/items`, { items: [{ id: line.id, productId: p, quantity }] }, any);
    expect((await set("4")).status).toBe(422);
    await ok(set("2"), 200);
    await ok(put("", { ...head, validFrom: "2026-01-01" }), 200);
    expect((await load(a.id)).callable).toBe(true);
    expect((await nord.call("POST", `${A}/${a.id}/close`, { reason: " " }, any)).status).toBe(422);
    await ok(act(nord, `purchase/agreements/${a.id}/close`, { reason: "Lieferant gewechselt" }), 200);
    expect(await load(a.id)).toMatchObject({ phase: "closed", closeReason: "Lieferant gewechselt", callable: false });
    expect(await code(put("", { ...head, validFrom: "2026-01-01" }))).toEqual([409, "DOCUMENT_FINAL"]);
  });

  test("falscher Lieferant oder Artikel, Rechte, Mandant und Freigabegrenze", async () => {
    const p = await product(), q = await product(), other = (await one("SELECT id FROM business_partner WHERE name LIKE 'Serverwerk%'")).id, a = await active([{ productId: p, quantity: "10", unitPrice: "5" }]);
    const direct = (supplierId: string, productId: string) => nord.call("POST", `${R}/purchase/orders`, { supplierId, items: [{ productId, quantity: "1", agreementItemId: a.items[0].id }] });
    expect(await issue(direct(other, p))).toEqual([422, "items/0/agreementItemId", "REFERENCE_INVALID"]);
    expect(await issue(direct(supplier, q))).toEqual([422, "items/0/agreementItemId", "REFERENCE_INVALID"]);
    // Wechselt der Entwurf den Lieferanten, ist er kein Abruf mehr
    const po = await ok(direct(supplier, p));
    await ok(nord.call("PUT", `${R}/purchase/orders/${po.id}`, { supplierId: other }, any), 200);
    expect((await order(po.id)).items[0].agreementNumber).toBeNull();
    expect(await counts(a)).toEqual([[10, 0, 0, 10]]);
    for (const [who, status] of [[tech, 403], [mara, 403], [sued, 404]] as const) expect((await who.get(`${A}/${a.id}`)).status).toBe(status);
    expect((await sued.call("POST", `${A}/${a.id}/call-offs`, { operationId: randomUUID(), items: [{ itemId: a.items[0].id, quantity: "1" }] })).status).toBe(404);
    expect((await nord.call("POST", A, { supplierId: office, validFrom: from })).status).toBe(422);

    const large = await create([{ name: "Server", quantity: "10", unitPrice: "99999" }]);
    await sys.db.asPrincipal({ tenantId: tenant, userId: "", membershipId: "", partnerId: null, permissions: new Set(["purchase.write"]) }, async (c) => {
      await expect(activateAgreement(c, { tenantId: tenant, userId: "", membershipId: "", partnerId: null, permissions: new Set(["purchase.write"]) }, large.id)).rejects.toMatchObject({ code: "AGREEMENT_APPROVAL" });
    });
    const list = (await nord.get(`${O}/PurchaseAgreements?$filter=ID eq ${a.id}`)).body.value[0];
    expect([list.State, list.CalledPercent, list.SupplierName]).toEqual(["active", 0, expect.any(String)]);
  });
});

describe("Grundbestand", () => {
  test("Nur Artikel ohne Bewegung, Menge nach Preisstaffel, zweimal bucht nichts doppelt", async () => {
    const make = async (body: object) => (await ok(nord.call("POST", `${O}/Products`, { Kind: "goods", Stocked: true, Unit: "Stück", UnitCode: "C62", TaxClass: "standard", ...body }))).ID as string;
    const cable = await make({ Name: "Patchkabel Grundbestand", SalesPrice: "4.90", PurchasePrice: "2.10" }), pc = await make({ Name: "Rechner Grundbestand", SalesPrice: "900", PurchasePrice: "700" }), serial = await make({ Name: "Gerät mit Nummer", SalesPrice: "900", Tracking: "serial" }), known = await make({ Name: "Bekannter Artikel", SalesPrice: "9" });
    await ok(opening(known, "1"));
    const proposal = await ok(nord.get(`${R}/stock/base-stock`), 200);
    expect(proposal.tiers.map((t: { tier: string; quantity: string }) => [t.tier, t.quantity])).toEqual([["small", "20"], ["to15", "10"], ["to50", "5"], ["to150", "3"], ["to500", "2"], ["over", "1"]]); expect(proposal.tracked).toBeGreaterThan(0);
    const body = { operationId: randomUUID(), locationId: main, quantities: { small: "20", over: "1", to15: "0" } }, left = async (id: string) => (await stock(id)).available;
    const done = await ok(nord.call("POST", `${R}/stock/base-stock`, body)); expect(done).toMatchObject({ remaining: 0 }); expect(done.booked).toBeGreaterThanOrEqual(2);
    expect(await ok(nord.call("POST", `${R}/stock/base-stock`, body))).toEqual(done);
    expect([await left(cable), await left(pc), await left(serial), await left(known)]).toEqual(["20.000", "1.000", "0.000", "1.000"]);
    expect(await ok(nord.call("POST", `${R}/stock/base-stock`, { ...body, operationId: randomUUID() }))).toMatchObject({ booked: 0, remaining: 0 });
  });
});
