import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
let sys: TestSystem, owner: TestClient, buyer: TestClient, tech: TestClient, other: TestClient, mara: TestClient;
let tenant: string, bakery: string, supplier: string, fan: string, board: string, dear: string, location: string;
const one = async (sql: string, ...values: unknown[]) => (await sys.owner.query(sql, values)).rows[0] as any;
const ok = async (c: TestClient, method: string, url: string, body?: object, headers?: Record<string, string>) => { const r: any = await (c.call as any)(method, url, body, headers); expect(r.status, `${url} ${JSON.stringify(r.body)}`).toBeLessThan(300); return r.body; };
const op = (more: object = {}) => ({ operationId: randomUUID(), ...more });
const flow = async (query: string, c = owner) => (await ok(c, "GET", `/api/v1/parts-flow?${query}`)).value as any[];
const code = (r: any) => r.body.error?.details?.[0]?.code ?? r.body.error?.code;
const ticket = () => ok(owner, "POST", "/odata/v4/Tickets", { Type: "request", PartnerID: bakery, Title: "Neue Maus am Empfang", Description: "Bitte Ersatz" });
const receive = async (orderId: string, more: object = {}) => {
  const o = await ok(owner, "GET", `/api/v1/purchase/receivable/${orderId}`);
  return ok(owner, "POST", `/api/v1/purchase/orders/${orderId}/receipts`, op({ deliveredOn: (await one("SELECT (now() AT TIME ZONE 'Europe/Berlin')::date::text AS d")).d, items: o.items.map((i: any) => ({ orderItemId: i.id, quantity: i.open, condition: "ok", locationId: location, ...more })) }));
};

beforeAll(async () => {
  sys = await startTestSystem();
  [owner, buyer, tech, other, mara] = await Promise.all(["inhaber@nordlicht.example", "buchhaltung@nordlicht.example", "technik@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
  tenant = (await one("SELECT tenant_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@nordlicht.example'")).tenant_id;
  bakery = (await one("SELECT id FROM business_partner WHERE name = 'Bäckerei Lindental GmbH'")).id;
  supplier = (await one("SELECT id FROM business_partner WHERE tenant_id = $1 AND is_supplier AND status = 'active' ORDER BY number LIMIT 1", tenant)).id;
  location = (await one("SELECT id FROM stock_location WHERE tenant_id = $1 AND kind = 'warehouse' AND active ORDER BY code LIMIT 1", tenant)).id;
  const product = async (number: string, tracking: string, price: string) => {
    const { id } = await one("INSERT INTO product (tenant_id, number, name, kind, unit, unit_code, sales_price, tax_class, stocked, tracking) VALUES ($1,$2,$3,'goods','Stück','C62','25.00','standard',true,$4) RETURNING id", tenant, number, `Teil ${number}`, tracking);
    await one("INSERT INTO product_supplier (tenant_id, product_id, supplier_id, price, lead_days, preferred) VALUES ($1,$2,$3,$4,2,true)", tenant, id, supplier, price);
    return id as string;
  };
  [fan, board, dear] = [await product("PF-LUEFTER", "none", "8.00"), await product("PF-BOARD", "serial", "60.00"), await product("PF-OHNEPREIS", "none", "0")];
}, 120_000);
afterAll(() => sys.stop());

test("Reparatur: Bedarf, Bestellung, Wareneingang und Entnahme in einer Liste", async () => {
  const { id } = await ok(owner, "POST", "/api/v1/repairs", { partnerId: bakery, deviceName: "Kasse", serialNumber: "PF-1", symptom: "Lüfter laut", accessories: "Netzteil", condition: "Gut", backupDuty: "customer", accessDuty: "customer_present", billing: "goodwill", billingReason: "Kulanz", receive: true, assigneeId: (await one("SELECT id FROM app_user WHERE email = 'technik@nordlicht.example'")).id });
  await ok(owner, "POST", `/api/v1/repairs/${id}/status`, { status: "diagnosis" }, { "if-match": "*" });
  await ok(owner, "POST", `/api/v1/repairs/${id}/parts`, { productId: fan, quantity: "2" });
  await ok(owner, "POST", `/api/v1/repairs/${id}/parts`, { productId: board, quantity: "1" });
  let lines = await flow(`repairId=${id}`);
  expect(lines.map((l) => [l.productNumber, l.stage, l.requestIds.length])).toEqual([["PF-BOARD", "requested", 1], ["PF-LUEFTER", "requested", 1]]);
  expect(code(await owner.call("POST", `/api/v1/repairs/${id}/parts/issue-ready`, op()))).toBe("PARTS_NOT_READY");

  const ids = lines.flatMap((l) => l.requestIds as string[]);
  const offers = (await ok(owner, "GET", `/api/v1/parts-flow/offers?requestIds=${ids.join(",")}`)).value;
  expect(offers.map((o: any) => [o.supplierId, o.offers[0].leadDays])).toEqual([[supplier, 2], [supplier, 2]]);
  const body = op({ items: ids.map((requestId) => ({ requestId, supplierId: supplier })), place: true });
  const placed = await ok(owner, "POST", "/api/v1/parts-flow/order", body);
  expect(placed.orders).toHaveLength(1);
  expect(placed.orders[0]).toMatchObject({ status: "ordered", unpriced: false });
  expect(await ok(owner, "POST", "/api/v1/parts-flow/order", body)).toEqual(placed); // Wiederholung bestellt nicht doppelt
  lines = await flow(`repairId=${id}`);
  expect(lines.map((l) => [l.stage, l.purchases[0].number])).toEqual([["ordered", placed.orders[0].number], ["ordered", placed.orders[0].number]]);

  const receivable = await ok(owner, "GET", `/api/v1/purchase/receivable/${placed.orders[0].id}`);
  await ok(owner, "POST", `/api/v1/purchase/orders/${placed.orders[0].id}/receipts`, op({ deliveredOn: (await one("SELECT (now() AT TIME ZONE 'Europe/Berlin')::date::text AS d")).d,
    items: receivable.items.map((i: any) => ({ orderItemId: i.id, quantity: i.open, condition: "ok", locationId: location, ...(i.tracking === "serial" ? { serials: ["PF-SN-1"] } : {}) })) }));
  expect((await flow(`repairId=${id}`)).map((l) => l.stage)).toEqual(["ready", "ready"]);
  // Wer an der Reparatur arbeitet, erfährt es; Teilmengen melden sich nicht
  await sys.worker.drain();
  expect((await one("SELECT data->>'route' AS route FROM notification n JOIN repair_order o ON o.assignee_id = n.user_id WHERE n.event = 'parts_ready' AND o.id = $1", id)).route).toBe(`workshop/repairs/${id}`);
  const issue = op(), done = await ok(owner, "POST", `/api/v1/repairs/${id}/parts/issue-ready`, issue);
  expect(done.issued).toBe(2);
  expect((await ok(owner, "POST", `/api/v1/repairs/${id}/parts/issue-ready`, issue)).issued).toBe(2);
  expect((await flow(`repairId=${id}`)).map((l) => [l.stage, l.done])).toEqual([["done", "1.000"], ["done", "2.000"]]);
  expect((await one("SELECT coalesce(sum(quantity), 0)::text AS n FROM stock_balance WHERE product_id = $1 AND state = 'available'", fan)).n).toMatch(/^0/);
});

test("Ticket ohne Gerät: Material beschaffen, bestellen, vereinnahmen und übergeben", async () => {
  const t = await ticket(), notices = async () => (await sys.worker.drain(), await one("SELECT count(*)::int AS n FROM notification WHERE event = 'parts_ready' AND data->>'route' = $1", `tickets/${t.ID}`)).n as number;
  await sys.owner.query("UPDATE task SET assignee_id = (SELECT id FROM app_user WHERE email = 'technik@nordlicht.example') WHERE id = $1", [t.ID]);
  expect(await flow(`ticketId=${t.ID}`)).toEqual([]);
  const wish = op({ items: [{ productId: fan, quantity: "3" }] }), order = await ok(owner, "POST", `/api/v1/tickets/${t.ID}/parts`, wish);
  expect((await ok(owner, "POST", `/api/v1/tickets/${t.ID}/parts`, wish)).id).toBe(order.id);
  let [line] = await flow(`ticketId=${t.ID}`);
  expect(line).toMatchObject({ stage: "requested", quantity: "3.000", missing: "3.000", origin: { type: "order", number: order.number } });
  expect(code(await owner.call("POST", "/api/v1/parts-flow/hand-over", op({ salesDocumentId: order.id })))).toBe("PARTS_NOT_READY");
  const { orders } = await ok(owner, "POST", "/api/v1/parts-flow/order", op({ items: [{ requestId: line.requestIds[0], supplierId: supplier }], place: true }));
  [line] = await flow(`ticketId=${t.ID}`);
  expect([line.stage, line.purchases.length]).toEqual(["ordered", 1]);
  // Teilmenge: liegt bereit, der Rest bleibt bestellt
  const { items } = await ok(owner, "GET", `/api/v1/purchase/receivable/${orders[0].id}`);
  await receive(orders[0].id, { quantity: "1" });
  [line] = await flow(`ticketId=${t.ID}`);
  expect([line.stage, line.reserved, line.missing, items.length, await notices()]).toEqual(["ordered", "1.000", "2.000", 1, 0]);
  const handed = await ok(owner, "POST", "/api/v1/parts-flow/hand-over", op({ salesDocumentId: order.id }));
  expect(handed.number).toBeTruthy();
  await receive(orders[0].id);
  expect(await notices()).toBe(1);
  await ok(owner, "POST", "/api/v1/parts-flow/hand-over", op({ salesDocumentId: order.id }));
  expect((await flow(`ticketId=${t.ID}`)).map((l) => [l.stage, l.done])).toEqual([["done", "3.000"]]);
  expect((await one("SELECT sum(quantity)::text AS n FROM billable_item WHERE reference_type = 'order' AND reference_id = $1 AND status <> 'cancelled'", order.id)).n).toMatch(/^3/);
});

test("Ohne Preis bleibt die Bestellung ein Entwurf, vorhandene Ware wird gleich reserviert", async () => {
  await ok(owner, "POST", "/api/v1/stock/postings", op({ kind: "opening", productId: dear, toLocationId: location, quantity: "1", unitCost: "1.00", reason: "Bestand" }));
  const t = await ticket();
  await ok(owner, "POST", `/api/v1/tickets/${t.ID}/parts`, op({ items: [{ productId: dear, quantity: "2" }] }));
  const [line] = await flow(`ticketId=${t.ID}`);
  expect([line.reserved, line.requested]).toEqual(["1.000", "1.000"]);
  const { orders } = await ok(owner, "POST", "/api/v1/parts-flow/order", op({ items: [{ requestId: line.requestIds[0], supplierId: supplier }], place: true }));
  expect(orders[0]).toMatchObject({ status: "draft", unpriced: true });
  expect((await flow(`ticketId=${t.ID}`))[0].stage).toBe("draft");
});

test("Rechte und Mandantentrennung", async () => {
  const t = await ticket(), wish = op({ items: [{ productId: fan, quantity: "1" }] });
  await ok(owner, "POST", `/api/v1/tickets/${t.ID}/parts`, wish);
  const [line] = await flow(`ticketId=${t.ID}`);
  for (const c of [mara]) for (const [m, u, b] of [["GET", `/api/v1/parts-flow?ticketId=${t.ID}`], ["POST", `/api/v1/tickets/${t.ID}/parts`, op({ items: wish })]] as const) expect((await c.call(m, u, b as any)).status, u).toBeGreaterThanOrEqual(400);
  expect(await flow(`ticketId=${t.ID}`, other)).toEqual([]);
  expect((await other.call("POST", `/api/v1/tickets/${t.ID}/parts`, op({ items: [{ productId: fan, quantity: "1" }] }))).status).toBeGreaterThanOrEqual(400);
  expect((await other.call("POST", "/api/v1/parts-flow/order", op({ items: [{ requestId: line.requestIds[0], supplierId: supplier }] }))).status).toBe(409);
  expect((await tech.call("POST", "/api/v1/parts-flow/order", op({ items: [{ requestId: line.requestIds[0], supplierId: supplier }] }))).status).toBe(403);
  expect((await owner.call("GET", "/api/v1/parts-flow")).status).toBe(422);
  expect(buyer).toBeTruthy();
});
