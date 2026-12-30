import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
let sys: TestSystem, owner: TestClient, buyer: TestClient, tech: TestClient, other: TestClient, mara: TestClient;
let tenant: string, bakery: string, supplier: string, screen: string, mouse: string, warehouse: string, today: string;
const one = async (sql: string, ...values: unknown[]) => (await sys.owner.query(sql, values)).rows[0] as any;
const ok = async (c: TestClient, method: string, url: string, body?: object, headers?: Record<string, string>) => { const r: any = await (c.call as any)(method, url, body, headers); expect(r.status, `${url} ${JSON.stringify(r.body)}`).toBeLessThan(300); return r.body; };
const op = (more: object = {}) => ({ operationId: randomUUID(), ...more });
const code = (r: any) => r.body.error?.details?.[0]?.code ?? r.body.error?.code;
const any = { "if-match": "*" };
const get = (id: string, c = owner) => ok(c, "GET", `/api/v1/claims/${id}`);
const step = (id: string, path: string, body: object = {}, c = owner) => ok(c, "POST", `/api/v1/claims/${id}/${path}`, op(body), any);
const sources = async (query: string, c = owner) => (await ok(c, "GET", `/api/v1/claims/sources?${query}`)).value as any[];
const stock = async (product: string) => Object.fromEntries((await sys.owner.query("SELECT state || CASE WHEN owner_id IS NULL THEN '' ELSE '*' END AS k, sum(quantity)::float AS n FROM stock_balance WHERE product_id = $1 AND quantity > 0 GROUP BY 1", [product])).rows.map((r) => [r.k, r.n]));

/** Kauft beim Lieferanten ein und nimmt die Ware an */
async function buy(product: string, quantity: string, serials: string[] = []) {
  const { id } = await ok(owner, "POST", "/api/v1/purchase/orders", { supplierId: supplier, items: [{ productId: product, quantity, unitPrice: "10" }] });
  await ok(owner, "POST", `/api/v1/purchase/orders/${id}/submit`, {}, any);
  await ok(owner, "POST", `/api/v1/purchase/orders/${id}/order`, {}, any);
  await receive(id, serials);
  return id as string;
}
async function receive(id: string, serials: string[] = [], quantity?: string) {
  const { items } = await ok(owner, "GET", `/api/v1/purchase/receivable/${id}`);
  return ok(owner, "POST", `/api/v1/purchase/orders/${id}/receipts`, op({ deliveredOn: today, items: items.filter((i: any) => Number(i.open)).map((i: any) => ({ orderItemId: i.id, quantity: quantity ?? i.open, locationId: warehouse, ...(i.tracking === "serial" ? { serials } : {}) })) }));
}
/** Liefert ohne vorherigen Auftrag; Preis und Abrechnung wie bei jedem Verkauf */
async function sell(product: string, quantity: string) {
  const d = await ok(owner, "POST", "/api/v1/deliveries/direct", { ...op({ partnerId: bakery, items: [{ productId: product, quantity }] }) });
  await ok(owner, "POST", `/api/v1/deliveries/${d.id}/post`, {}, any);
  return ok(owner, "GET", `/api/v1/deliveries/${d.id}`);
}
const claimFor = async (delivery: any, quantity: string, more: object = {}, c = owner) => ok(c, "POST", "/api/v1/claims", op({ side: "customer", reason: "defective", description: "Bild flackert", wish: "replacement", items: [{ itemId: delivery.items[0].id, quantity, ...(delivery.items[0].serials.length ? { serials: delivery.items[0].serials.slice(0, Number(quantity)).map((s: any) => s.number) } : {}) }], ...more }));

beforeAll(async () => {
  sys = await startTestSystem();
  [owner, buyer, tech, other, mara] = await Promise.all(["inhaber@nordlicht.example", "buchhaltung@nordlicht.example", "technik@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
  tenant = (await one("SELECT tenant_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@nordlicht.example'")).tenant_id;
  bakery = (await one("SELECT id FROM business_partner WHERE name = 'Bäckerei Lindental GmbH'")).id;
  supplier = (await one("SELECT id FROM business_partner WHERE tenant_id = $1 AND is_supplier AND status = 'active' ORDER BY number LIMIT 1", tenant)).id;
  warehouse = (await one("SELECT id FROM stock_location WHERE tenant_id = $1 AND code = 'HL'", tenant)).id;
  today = (await one("SELECT (now() AT TIME ZONE 'Europe/Berlin')::date::text AS d")).d;
  const product = async (number: string, tracking: string) => (await one("INSERT INTO product (tenant_id, number, name, kind, unit, unit_code, sales_price, tax_class, stocked, tracking) VALUES ($1,$2,$3,'goods','Stück','C62','25.00','standard',true,$4) RETURNING id", tenant, number, `Ware ${number}`, tracking)).id as string;
  [screen, mouse] = [await product("REK-MONITOR", "serial"), await product("REK-MAUS", "none")];
}, 120_000);
afterAll(() => sys?.stop());

test("Defekte Ware: Kunde, Rücknahme, Lieferant, Ersatz und erledigt", async () => {
  const orderId = await buy(screen, "1", ["M-1"]), sold = await sell(screen, "1");
  const [source] = await sources(`side=customer&deliveryId=${sold.id}`);
  expect(source).toMatchObject({ documentNumber: sold.number, free: "1.000", day: today, days: 0 });
  const made = await claimFor(sold, "1");
  expect(made.number).toMatch(/^18/);
  expect(await sources(`side=customer&deliveryId=${sold.id}`)).toEqual([]); // steckt schon in einer Reklamation
  expect(await get(made.id)).toMatchObject({ status: "open", next: "arrival", side: "customer" });

  // Angekommen, aber noch Eigentum des Kunden
  await step(made.id, "arrival");
  expect(await stock(screen)).toEqual({ "defective*": 1 });
  expect((await get(made.id)).next).toBe("decision");
  // Vor der Entscheidung geht nichts an den Lieferanten
  expect(await sources(`side=supplier&claimId=${made.id}`)).toEqual([]);

  await step(made.id, "decision", { outcome: "replacement" });
  expect(await stock(screen)).toEqual({ defective: 1 });
  const decided = await get(made.id);
  expect(decided).toMatchObject({ status: "decided", next: "pass_on", passOn: true });
  expect(await one("SELECT status, replacement, credit FROM delivery WHERE returns_id = $1", sold.id)).toEqual({ status: "posted", replacement: true, credit: true });

  // Die Seriennummer führt zur richtigen Bestellung
  const [origin] = await sources(`side=supplier&claimId=${made.id}`);
  expect(origin).toMatchObject({ documentId: orderId, wanted: "1.000", serials: [{ number: "M-1" }] });
  expect(origin.matched).toHaveLength(1);
  const passed = await ok(owner, "POST", "/api/v1/claims", op({ side: "supplier", sourceId: made.id, reason: "defective", wish: "replacement", items: [{ itemId: origin.itemId, quantity: "1", serials: ["M-1"] }] }));
  expect((await get(made.id))).toMatchObject({ next: "wait_goods", passOn: false, supplierClaimId: passed.id });
  expect((await get(passed.id))).toMatchObject({ next: "send", items: [{ places: [{ state: "defective", quantity: "1" }] }] });
  await step(passed.id, "send", { partnerReference: "RMA-77", carrier: "DHL", trackingNumber: "0034" });
  expect(await stock(screen)).toEqual({});
  expect(await get(passed.id)).toMatchObject({ status: "sent", next: "receive", partnerReference: "RMA-77" });
  expect((await one("SELECT status FROM purchase_order WHERE id = $1", orderId)).status).toBe("ordered");

  // Der Wareneingang schließt die Reklamation beim Lieferanten, die Auslieferung die des Kunden
  await receive(orderId, ["M-2"]);
  expect(await get(passed.id)).toMatchObject({ status: "done", outcome: "replacement", next: null });
  expect((await get(made.id)).next).toBe("deliver");
  await step(made.id, "replacement");
  const done = await get(made.id);
  expect(done).toMatchObject({ status: "done", next: null });
  expect(done.events.map((e: any) => e.kind)).toEqual(["created", "received", "decided", "passed_on", "delivered", "done"]);
  expect((await one("SELECT status, partner_id FROM stock_serial WHERE number = 'M-2'"))).toEqual({ status: "delivered", partner_id: bakery });
  // Berechnet bleibt genau ein Stück
  expect((await one("SELECT coalesce(sum(quantity), 0)::float AS n FROM billable_item WHERE product_id = $1 AND status <> 'cancelled'", screen)).n).toBe(1);
  expect((await one("SELECT count(*)::int AS n FROM stock_reconciliation")).n).toBe(0);
  const flow = await ok(owner, "GET", `/api/v1/document-flow/claim/${made.id}`);
  expect(flow.nodes.map((n: any) => n.type)).toEqual(expect.arrayContaining(["delivery", "claim", "goods_receipt"]));
  expect(flow.nodes.map((n: any) => n.variant)).toContain("delivery_return");
});

test("Gutschrift, Mengen und Teilankunft", async () => {
  await buy(mouse, "5");
  const sold = await sell(mouse, "5"), item = sold.items[0].id, line = (quantity: string) => op({ side: "customer", reason: "not_wanted", wish: "credit", items: [{ itemId: item, quantity }] });
  expect(code(await owner.call("POST", "/api/v1/claims", line("6")))).toBe("QUANTITY_EXCEEDED");
  const body = line("3"), made = await ok(owner, "POST", "/api/v1/claims", body);
  expect(await ok(owner, "POST", "/api/v1/claims", body)).toEqual(made); // Wiederholung legt nichts doppelt an
  expect(code(await owner.call("POST", "/api/v1/claims", line("3")))).toBe("QUANTITY_EXCEEDED");
  // Zwei von drei kommen an, einwandfrei
  await step(made.id, "arrival", { state: "available", locationId: warehouse, items: [{ id: (await get(made.id)).items[0].id, quantity: "2" }] });
  expect(await stock(mouse)).toEqual({ "available*": 2 });
  await step(made.id, "decision", { outcome: "credit" });
  expect(await get(made.id)).toMatchObject({ status: "done", outcome: "credit", passOn: false, items: [{ quantity: "2.000" }] });
  expect(await stock(mouse)).toEqual({ available: 2 });
  expect((await one("SELECT sum(quantity)::float AS n FROM billable_item WHERE product_id = $1 AND status <> 'cancelled'", mouse)).n).toBe(3);
  expect((await sources(`side=customer&deliveryId=${sold.id}`))[0].free).toBe("3.000");
  expect((await owner.call("PATCH", `/api/v1/claims/${made.id}`, { description: "x" }, any)).body.error.code).toBe("DOCUMENT_FINAL");
});

test("Abgelehnt: Die Ware geht unverändert an den Kunden zurück und lässt sich später erneut reklamieren", async () => {
  await buy(screen, "1", ["M-3"]);
  const sold = await sell(screen, "1"), made = await claimFor(sold, "1");
  await step(made.id, "arrival");
  expect(code(await owner.call("POST", `/api/v1/claims/${made.id}/decision`, op({ outcome: "rejected" }), any))).toBe("REASON_REQUIRED");
  await step(made.id, "decision", { outcome: "rejected", note: "Kein Fehler gefunden" });
  expect((await get(made.id)).next).toBe("give_back");
  await step(made.id, "give-back", { carrier: "DHL", trackingNumber: "1" });
  expect(await get(made.id)).toMatchObject({ status: "done", outcome: "rejected", next: null });
  expect(await one("SELECT status, partner_id, location_id FROM stock_serial WHERE number = 'M-3'")).toEqual({ status: "delivered", partner_id: bakery, location_id: null });
  expect((await one("SELECT count(*)::int AS n FROM delivery WHERE returns_id = $1", sold.id)).n).toBe(0);
  const again = await claimFor(sold, "1", { wish: "repair" });
  await step(again.id, "arrival");
  await step(again.id, "decision", { outcome: "repair" });
  const claim = await get(again.id);
  expect(claim).toMatchObject({ status: "decided", next: "repair" });
  expect(claim.repairs).toHaveLength(1);
  expect(await one("SELECT device_name, serial_number, symptom FROM repair_order WHERE id = $1", claim.repairs[0].id)).toEqual({ device_name: "Ware REK-MONITOR", serial_number: "M-3", symptom: "Bild flackert" });
  await ok(owner, "POST", `/api/v1/repairs/${claim.repairs[0].id}/status`, { status: "cancelled", note: "Kunde verzichtet" }, any);
  expect((await get(again.id)).status).toBe("done");
});

test("Lieferant: Gutschrift, Ablehnung mit Rückkehr der Ware und Ersatz, der ausbleibt", async () => {
  const orderId = await buy(mouse, "4"), item = (await sources(`side=supplier&orderId=${orderId}`))[0], before = (await stock(mouse)).available;
  const make = (wish: string, quantity = "1") => ok(owner, "POST", "/api/v1/claims", op({ side: "supplier", reason: "defective", wish, items: [{ itemId: item.itemId, quantity }] }));
  const credit = await make("credit");
  await step(credit.id, "send");
  expect(code(await owner.call("POST", `/api/v1/claims/${credit.id}/close`, op({ outcome: "credit" }), any))).toBe("REQUIRED");
  await step(credit.id, "close", { outcome: "credit", creditNumber: "GS-4711" });
  expect(await get(credit.id)).toMatchObject({ status: "done", outcome: "credit", creditNumber: "GS-4711" });
  const refused = await make("replacement");
  await step(refused.id, "send");
  expect((await one("SELECT status FROM purchase_order WHERE id = $1", orderId)).status).toBe("ordered");
  await step(refused.id, "close", { outcome: "rejected", note: "Sturzschaden", goodsBack: true });
  expect((await one("SELECT status FROM purchase_order WHERE id = $1", orderId)).status).toBe("completed"); // wartet nicht mehr auf Ersatz
  expect((await stock(mouse)).available).toBe(before - 1);
  const open = await make("replacement", "2");
  expect((await owner.call("POST", `/api/v1/claims/${open.id}/arrival`, op(), any)).body.error.code).toBe("STATE_INVALID");
  await step(open.id, "cancel", { reason: "Doch in Ordnung" });
  expect(await get(open.id)).toMatchObject({ status: "cancelled", next: null });
  expect((await sources(`side=supplier&orderId=${orderId}`))[0].free).toBe("2.000");
});

test("Schreibt der Lieferant nur gut, wartet der Kunde nicht vergeblich auf Ersatz", async () => {
  await buy(screen, "1", ["M-9"]);
  const made = await claimFor(await sell(screen, "1"), "1");
  await step(made.id, "arrival");
  await step(made.id, "decision", { outcome: "replacement" });
  const [origin] = await sources(`side=supplier&claimId=${made.id}`);
  await ok(owner, "POST", "/api/v1/claims", op({ side: "supplier", sourceId: made.id, reason: "defective", wish: "credit", items: [{ itemId: origin.itemId, quantity: "1", serials: ["M-9"] }] }));
  const open = await get(made.id);
  expect(open.next).toBe("order_goods");
  await ok(owner, "POST", "/api/v1/purchase/requests", { items: open.replacement.missing.map((x: any) => ({ ...x, source: "sales_order" })) });
  expect((await get(made.id)).next).toBe("wait_goods");
});

test("Fassung, Rechte, fremder Mandant und Kunden", async () => {
  await buy(mouse, "2");
  const sold = await sell(mouse, "2"), made = await claimFor(sold, "1", {}, tech);
  expect((await tech.call("PATCH", `/api/v1/claims/${made.id}`, { description: "Klickt nicht" })).status).toBe(428);
  const { version } = await ok(tech, "PATCH", `/api/v1/claims/${made.id}`, { description: "Klickt nicht", dueOn: today }, { "if-match": `W/"${made.version}"` });
  expect((await tech.call("POST", `/api/v1/claims/${made.id}/arrival`, op(), { "if-match": `W/"${made.version}"` })).status).toBe(412);
  await ok(tech, "POST", `/api/v1/claims/${made.id}/arrival`, op(), { "if-match": `W/"${version}"` });
  // Buchhaltung kauft ein, bewegt aber keinen Bestand; Technik umgekehrt
  expect((await buyer.call("POST", `/api/v1/claims/${made.id}/decision`, op({ outcome: "credit" }), any)).status).toBe(403);
  const [item] = await sources("side=supplier&productId=" + mouse, tech), draft = { side: "supplier", reason: "defective", wish: "credit", items: [{ itemId: item.itemId, quantity: "1" }] };
  expect((await tech.call("POST", "/api/v1/claims", op(draft))).status).toBe(403);
  const mine = await ok(buyer, "POST", "/api/v1/claims", op(draft));
  expect((await buyer.call("POST", `/api/v1/claims/${mine.id}/send`, op(), any)).status).toBe(403);
  expect((await tech.call("POST", `/api/v1/claims/${mine.id}/cancel`, op({ reason: "x" }), any)).status).toBe(403);

  for (const [method, url, body] of [["GET", `claims/${made.id}`], ["PATCH", `claims/${made.id}`, { description: "x" }], ["POST", `claims/${made.id}/decision`, op({ outcome: "credit" })], ["POST", `claims/${made.id}/cancel`, op({ reason: "x" })], ["GET", `claims/${made.id}/pdf`]] as const)
    expect([url, (await other.call(method, `/api/v1/${url}`, body, any)).status]).toEqual([url, 404]);
  expect(await sources(`side=customer&deliveryId=${sold.id}`, other)).toEqual([]);
  expect((await other.get("/odata/v4/Claims")).body.value).toEqual([]);
  expect((await mara.get("/odata/v4/Claims")).status).toBe(403);
  expect((await mara.get(`/api/v1/claims/${made.id}`)).status).toBe(403);
});

test("Liste, Suche, offene Vorgänge des Kunden und Begleitschein", async () => {
  const { value } = (await owner.get("/odata/v4/Claims?$filter=Open eq true and Side eq 'supplier'")).body;
  expect(value.map((x: any) => x.Goods)).toContain("2 × SSD 1 TB, 2,5 Zoll");
  const c = (await owner.get("/odata/v4/Claims?$filter=Open eq true and Side eq 'customer'")).body.value[0];
  expect((await owner.get(`/api/v1/search?q=${c.Number}`)).body.value[0]).toMatchObject({ type: "claim", id: c.ID });
  expect((await owner.get(`/api/v1/partners/${bakery}/open-processes`)).body.value.some((x: any) => x.type === "claim" && x.id === c.ID)).toBe(true);
  for (const x of [c, value[0]]) {
    const pdf = await owner.raw("GET", `/api/v1/claims/${x.ID}/pdf`);
    expect([pdf.statusCode, pdf.headers["content-type"], pdf.rawPayload.subarray(0, 5).toString()]).toEqual([200, "application/pdf", "%PDF-"]);
  }
});
