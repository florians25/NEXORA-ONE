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

/** Kundenauftrag über angenommenes Angebot; liefert Beleg- und Positionskennungen */
const salesOrder = async (items: { productId?: string; quantity: string; unitPrice?: string }[]) => {
  const { ID } = await ok(owner, "POST", "/odata/v4/SalesDocuments", { PartnerID: bakery, Title: "Kassenplatz" });
  await ok(owner, "PUT", `/api/v1/sales/documents/${ID}/items`, { items: items.map((i) => ({ kind: "item", name: "Position", unitPrice: "25", ...i })) }, { "if-match": "*" });
  await ok(owner, "POST", `/api/v1/sales/documents/${ID}/send`, {}, { "if-match": "*" });
  await ok(owner, "POST", `/api/v1/sales/documents/${ID}/decision`, { decision: "accept", name: "Test", channel: "phone" }, { "if-match": "*" });
  const { id } = await ok(owner, "POST", `/api/v1/sales/documents/${ID}/order`, {}, { "if-match": "*" });
  return { id: id as string, items: (await sys.owner.query("SELECT id FROM sales_item WHERE document_id = $1 ORDER BY position", [id])).rows.map((r) => r.id as string) };
};
const stockUp = (productId: string, quantity: string, serials?: string[]) => ok(owner, "POST", "/api/v1/stock/postings", op({ kind: "opening", productId, quantity, toLocationId: location, unitCost: "8", reason: "Anfangsbestand", ...(serials ? { serials } : {}) }));
const whole = (id: string, c = owner) => ok(c, "GET", `/api/v1/parts-flow?orderId=${id}`);
const available = async (id: string) => Number((await one("SELECT coalesce(sum(quantity), 0)::text AS n FROM stock_balance WHERE product_id = $1 AND state = 'available'", id)).n);

test("Kundenauftrag: sichern, bestellen, in Teilen liefern und bis zur Rechnung verfolgen", async () => {
  const before = await available(fan);
  await stockUp(fan, "2");
  const total = before + 2, order = await salesOrder([{ productId: fan, quantity: String(total + 3) }, { quantity: "1", unitPrice: "90" }]);
  const stage = async (c = owner) => (await ok(c, "GET", `/api/v1/parts-flow/orders?ids=${order.id}`)).value[0]?.stage;
  expect([await stage(), await stage(other)]).toEqual(["missing", undefined]);
  expect((await owner.call("GET", "/api/v1/parts-flow/orders?ids=1")).status).toBe(422);
  let state = await whole(order.id);
  expect(state.value).toHaveLength(1); // nur Ware, keine Leistung
  expect([state.value[0].stage, Number(state.value[0].available), Number(state.value[0].uncovered)]).toEqual(["missing", total, total + 3]);
  expect(state.order).toMatchObject({ drafts: [], unbilled: 0, invoiceDrafts: 0, invoicesIssued: 0, paid: false });

  const cover = op({ salesDocumentId: order.id }), { requestIds } = await ok(owner, "POST", "/api/v1/parts-flow/cover", cover);
  expect(requestIds).toHaveLength(1);
  expect(await ok(owner, "POST", "/api/v1/parts-flow/cover", cover)).toEqual({ requestIds });
  await ok(owner, "POST", "/api/v1/parts-flow/cover", op({ salesDocumentId: order.id })); // schon gesichert: fordert nichts doppelt an
  state = await whole(order.id);
  expect([Number(state.value[0].reserved), Number(state.value[0].requested), Number(state.value[0].uncovered)]).toEqual([total, 3, 0]);
  expect(await stage()).toBe("requested");
  const placed = await ok(owner, "POST", "/api/v1/parts-flow/order", op({ items: [{ requestId: requestIds[0], supplierId: supplier }], place: true }));
  expect(await stage()).toBe("ordered");

  const [item] = order.items, handOver = (more: object) => owner.call("POST", "/api/v1/parts-flow/hand-over", op({ salesDocumentId: order.id, shipping: "carrier", ...more }));
  expect(code(await handOver({ items: [{ salesItemId: item, quantity: String(total + 1) }] }))).toBe("STOCK_INSUFFICIENT");
  expect((await handOver({ deliveredOn: "2999-01-01", items: [{ salesItemId: item, quantity: "1" }] })).status).toBe(422);
  expect((await handOver({ items: [{ salesItemId: item, quantity: "1" }] })).status).toBe(201);
  state = await whole(order.id);
  expect([Number(state.value[0].done), state.order.unbilled]).toEqual([1, 1]);

  // Zuständige erfahren, wenn alles da ist
  await sys.owner.query("UPDATE sales_document SET owner_id = (SELECT id FROM app_user WHERE email = 'vertrieb@nordlicht.example') WHERE id = $1", [order.id]);
  await receive(placed.orders[0].id);
  await sys.worker.drain();
  expect((await one("SELECT count(*)::int AS n FROM notification WHERE event = 'parts_ready' AND data->>'route' = $1", `sales-orders/${order.id}`)).n).toBe(1);
  expect([(await whole(order.id)).value[0].stage, await stage()]).toEqual(["ready", "ready"]);
  expect((await handOver({})).status).toBe(201);
  state = await whole(order.id);
  expect([state.value[0].stage, state.order.unbilled]).toEqual(["done", 2]);
  expect(await stage()).toBe("unbilled");
}, 60_000);

test("Exemplare: geliefert wird das gewählte, die Reservierung des anderen entfällt", async () => {
  await stockUp(board, "2", ["WAHL-1", "WAHL-2"]);
  const order = await salesOrder([{ productId: board, quantity: "1" }]);
  await ok(owner, "POST", "/api/v1/parts-flow/cover", op({ salesDocumentId: order.id }));
  const { value: [line] } = await whole(order.id);
  expect(line.serials.slice(0, 2)).toEqual(["WAHL-1", "WAHL-2"]);
  const item = { salesItemId: order.items[0], quantity: "1" }, send = (serials: string[]) => owner.call("POST", "/api/v1/parts-flow/hand-over", op({ salesDocumentId: order.id, items: [{ ...item, serials }] }));
  expect(code(await send(["GIBTS-NICHT"]))).toBe("SERIAL_UNKNOWN");
  expect((await send(["WAHL-2"])).status).toBe(201);
  expect((await sys.owner.query("SELECT number, status, state FROM stock_serial WHERE number LIKE 'WAHL-%' ORDER BY number")).rows).toMatchObject([{ status: "in_stock", state: "available" }, { status: "delivered" }]);
  // Weg ist weg
  const next = await salesOrder([{ productId: board, quantity: "1" }]);
  expect(code(await owner.call("POST", "/api/v1/parts-flow/hand-over", op({ salesDocumentId: next.id, items: [{ salesItemId: next.items[0], quantity: "1", serials: ["WAHL-2"] }] })))).toBe("SERIAL_ELSEWHERE");
});

test("Storno gibt Ware frei und zieht Bedarf und Lieferentwurf zurück; Rechte und Mandant gelten", async () => {
  await stockUp(fan, "1");
  const free = await available(fan), order = await salesOrder([{ productId: fan, quantity: String(free + 2) }]);
  const { requestIds } = await ok(owner, "POST", "/api/v1/parts-flow/cover", op({ salesDocumentId: order.id }));
  const draft = await ok(owner, "POST", "/api/v1/deliveries", { salesDocumentId: order.id });
  expect((await whole(order.id)).order.drafts).toMatchObject([{ id: draft.id, status: "draft" }]);
  expect(await available(fan)).toBe(0);

  expect((await tech.call("GET", `/api/v1/parts-flow?orderId=${order.id}`)).status).toBe(403);
  expect((await other.call("GET", `/api/v1/parts-flow?orderId=${order.id}`)).body.value ?? []).toEqual([]);
  expect((await other.call("POST", "/api/v1/parts-flow/cover", op({ salesDocumentId: order.id }))).status).toBe(404);
  expect((await mara.call("POST", "/api/v1/parts-flow/cover", op({ salesDocumentId: order.id }))).status).toBeGreaterThanOrEqual(403);

  await ok(owner, "POST", `/api/v1/sales/documents/${order.id}/status`, { status: "cancelled", reason: "Kunde verzichtet" }, { "if-match": "*" });
  expect(await available(fan)).toBe(free);
  expect((await one("SELECT status FROM purchase_request WHERE id = $1", requestIds[0])).status).toBe("cancelled");
  expect((await one("SELECT status FROM delivery WHERE id = $1", draft.id)).status).toBe("cancelled");
});

test("Materialanforderung: Kunde meldet, Betrieb ordnet Artikel zu, der Bedarf entsteht genau einmal", async () => {
  const report = (body: object) => mara.call("POST", "/api/v1/portal/tickets", { type: "material", title: "Toner leer", description: "Drucker am Empfang", ...body });
  expect((await report({})).status).toBe(422);
  expect((await report({ materials: [{ name: "Toner", quantity: "0" }] })).status).toBe(422);
  expect((await mara.call("POST", "/api/v1/portal/tickets", { type: "incident", title: "x", description: "x", materials: [{ name: "Toner", quantity: "1" }] })).status).toBe(422);
  const foreign = (await one("SELECT id FROM configuration_item WHERE tenant_id = $1 AND partner_id <> $2 LIMIT 1", tenant, bakery)).id;
  expect((await report({ materials: [{ name: "Toner", quantity: "1", deviceId: foreign }] })).status).toBe(422);
  const device = (await one("SELECT id FROM configuration_item WHERE partner_id = $1 LIMIT 1", bakery)).id;
  const sent = await report({ materials: [{ name: "Toner schwarz", quantity: "2", deviceId: device }, { name: "Resttonerbehälter", quantity: "1" }] });
  expect(sent.status).toBe(201);
  const { id, number } = sent.body as { id: string; number: string }, url = `/odata/v4/Tickets(${id})/Materials`;
  expect(number).toMatch(/^84\d{5}$/);
  // Der Kunde sieht seine Positionen, aber weder Artikel noch Auftrag, und ändert sie nicht mehr
  const [seen] = (await ok(mara, "GET", url)).value;
  expect(seen).toMatchObject({ Name: "Toner schwarz", CiID: device });
  expect(seen).not.toHaveProperty("ProductID");
  expect((await mara.call("POST", url, { Name: "x", Quantity: "1" })).status).toBe(403);
  expect((await other.get(`/odata/v4/TicketMaterials(${seen.ID})`)).status).toBe(404);

  expect(code(await owner.call("POST", `/api/v1/tickets/${id}/materials/supply`, op()))).toBe("MATERIAL_WITHOUT_PRODUCT");
  const lines = (await ok(owner, "GET", url)).value, tagged = lines[0]["@odata.etag"];
  await ok(owner, "PATCH", `/odata/v4/TicketMaterials(${seen.ID})`, { ProductID: fan }, { "if-match": tagged });
  expect((await owner.call("PATCH", `/odata/v4/TicketMaterials(${seen.ID})`, { Quantity: "5" }, { "if-match": tagged })).status).toBe(412);
  expect((await tech.call("POST", `/api/v1/tickets/${id}/materials/supply`, op())).status).toBe(403);
  const wish = op(), order = await ok(owner, "POST", `/api/v1/tickets/${id}/materials/supply`, wish);
  expect(await ok(owner, "POST", `/api/v1/tickets/${id}/materials/supply`, wish)).toEqual(order);
  expect(code(await owner.call("POST", `/api/v1/tickets/${id}/materials/supply`, op()))).toBe("MATERIAL_WITHOUT_PRODUCT");
  expect((await flow(`ticketId=${id}`)).map((l) => [l.productNumber, l.quantity, l.origin.id])).toEqual([["PF-LUEFTER", "2.000", order.id]]);
  const [ordered, free] = (await ok(owner, "GET", url)).value;
  expect(ordered.OrderID).toBe(order.id);
  for (const method of ["PATCH", "DELETE"]) expect((await owner.call(method, `/odata/v4/TicketMaterials(${ordered.ID})`, method === "PATCH" ? { Quantity: "9" } : undefined, { "if-match": ordered["@odata.etag"] })).status).toBe(409);
  expect((await owner.call("DELETE", `/odata/v4/TicketMaterials(${free.ID})`, undefined, { "if-match": free["@odata.etag"] })).status).toBe(204);

  // Intern in einem Zug: Ticket mit Gerät und Position; Name und Einheit kommen vom Artikel
  const made = await ok(owner, "POST", "/odata/v4/Tickets", { Type: "material", PartnerID: bakery, Title: "Lüfter", Description: "Ersatz", Items: [{ CiID: device }], Materials: [{ ProductID: fan, Quantity: "1" }] });
  expect((await ok(owner, "GET", `/odata/v4/Tickets(${made.ID})/Materials`)).value).toMatchObject([{ Name: "Teil PF-LUEFTER", Unit: "Stück" }]);
  await ok(owner, "POST", `/api/v1/tickets/${made.ID}/status`, { status: "in_progress" }, { "if-match": "*" });
  await ok(owner, "POST", `/api/v1/tickets/${made.ID}/status`, { status: "resolved", resolution: "Übergeben" }, { "if-match": "*" });
});

const waiting = async (productId: string, quantity = "1", more: object = {}) => {
  const { id } = await ok(owner, "POST", "/api/v1/repairs", { partnerId: bakery, deviceName: "Drucker", serialNumber: `WT-${randomUUID().slice(0, 8)}`, symptom: "zieht nicht ein", accessories: "keins", condition: "Gut", backupDuty: "customer", accessDuty: "customer_present", billing: "goodwill", billingReason: "Kulanz", receive: true });
  const status = (to: string, extra: object = {}) => ok(owner, "POST", `/api/v1/repairs/${id}/status`, { status: to, ...extra }, { "if-match": "*" });
  await status("diagnosis"); await ok(owner, "PATCH", `/api/v1/repairs/${id}`, { diagnosis: "Rolle verschlissen", ...more }, { "if-match": "*" });
  await ok(owner, "POST", `/api/v1/repairs/${id}/parts`, { productId, quantity });
  await status("parts");
  return { id: id as string, status };
};
const state = async (id: string) => (await ok(owner, "GET", `/api/v1/repairs/${id}`)) as any;
const buy = async (productId: string, quantity: string) => {
  const { id } = await one("INSERT INTO purchase_order (tenant_id, number, order_date, supplier_id, currency) VALUES ($1, $2, (now() AT TIME ZONE 'Europe/Berlin')::date, $3, 'EUR') RETURNING id", tenant, `WT-${randomUUID().slice(0, 8)}`, supplier);
  await one("INSERT INTO purchase_order_item (tenant_id, order_id, position, product_id, name, quantity, unit, unit_price, net_amount, tax_class) VALUES ($1,$2,1,$3,'Rolle',$4::numeric,'Stück','5',5 * $4::numeric,'standard') RETURNING id", tenant, id, productId, quantity);
  await one("UPDATE purchase_order SET status = 'ordered', approval_kind = 'none', ordered_at = now() WHERE id = $1", id);
  return id as string;
};
const roller = async (number: string) => (await one("INSERT INTO product (tenant_id, number, name, kind, unit, unit_code, sales_price, tax_class, stocked, tracking) VALUES ($1,$2,$2,'goods','Stück','C62','25.00','standard',true,'none') RETURNING id", tenant, number)).id as string;

test("Wareneingang schaltet die wartende Reparatur weiter, erst wenn alles da ist", async () => {
  const a = await roller("WT-A");
  await one("INSERT INTO product_supplier (tenant_id, product_id, supplier_id, price, lead_days, preferred) VALUES ($1,$2,$3,'5.00',2,true)", tenant, a, supplier);
  const { id } = await waiting(a, "2"), [line] = await flow(`repairId=${id}`);
  const { orders } = await ok(owner, "POST", "/api/v1/parts-flow/order", op({ items: [{ requestId: line.requestIds[0], supplierId: supplier }], place: true }));
  await receive(orders[0].id, { quantity: "1" });
  expect((await state(id)).status).toBe("parts");
  await receive(orders[0].id);
  const o = await state(id);
  expect(o).toMatchObject({ status: "in_repair", parts: [{ reserved: "2.000", missing: "0.000" }] });
  expect(o.events.find((e: any) => e.to === "in_repair")).toMatchObject({ from: "parts", note: "Alle Teile sind da" });
  // Von Hand zurückgestellt bleibt zurückgestellt
  await sys.owner.query("UPDATE repair_order SET status = 'parts' WHERE id = $1", [id]);
  await sys.owner.query("INSERT INTO repair_event (tenant_id, order_id, kind, from_status, to_status, note) VALUES ($1,$2,'status','in_repair','parts','')", [tenant, id]);
  await sys.worker.drain();
  expect((await state(id)).status).toBe("parts");
});

test("Bestellung ohne Bezug: Die Ware geht an die wartende Reparatur mit der ältesten Zusage, der offene Bedarf entfällt", async () => {
  const b = await roller("WT-B"), late = await waiting(b, "1", { promisedOn: "2030-02-01" }), early = await waiting(b, "1", { promisedOn: "2030-01-01" }), order = await buy(b, "1");
  await receive(order);
  expect([(await state(early.id)).status, (await state(late.id)).status]).toEqual(["in_repair", "parts"]);
  const requests = async (id: string) => (await sys.owner.query("SELECT status FROM purchase_request WHERE repair_order_id = $1", [id])).rows.map((r) => r.status);
  expect([await requests(early.id), await requests(late.id)]).toEqual([["cancelled"], ["open"]]);
});

test("Ohne Freigabe des Kunden bleibt der Status stehen; schon hängende Reparaturen holt die Hintergrundaufgabe nach", async () => {
  const x = await roller("WT-C"), { id } = await waiting(x), order = await buy(x, "1");
  // So lag es vor dem Update: Ware im Lager, Reparatur ohne Zuordnung
  await sys.owner.query("UPDATE repair_order SET status = 'in_repair' WHERE id = $1", [id]);
  await receive(order);
  await sys.owner.query("UPDATE repair_order SET status = 'parts' WHERE id = $1", [id]);
  expect((await state(id)).parts[0]).toMatchObject({ reserved: "0.000" });
  await sys.worker.drain();
  expect(await state(id)).toMatchObject({ status: "in_repair", parts: [{ reserved: "1.000" }] });

  const y = await roller("WT-D"), blocked = await waiting(y);
  await ok(owner, "PATCH", `/api/v1/repairs/${blocked.id}`, { billing: "effort", budgetLimit: "1.00" }, { "if-match": "*" });
  await receive(await buy(y, "1"));
  expect(await state(blocked.id)).toMatchObject({ status: "parts", parts: [{ reserved: "1.000" }] });
  await ok(owner, "PATCH", `/api/v1/repairs/${blocked.id}`, { budgetLimit: "100.00" }, { "if-match": "*" });
  await sys.worker.drain();
  expect((await state(blocked.id)).status).toBe("in_repair");
});
