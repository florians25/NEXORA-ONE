import { randomUUID } from "node:crypto";
import { addDays, localDay } from "@nexora/domain";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
const S = "/api/v1/mobile/counter-sales", today = localDay(Date.now(), "Europe/Berlin");
let sys: TestSystem, owner: TestClient, tech: TestClient, accounting: TestClient, other: TestClient, mara: TestClient;
let bakery: string, cable: string, router: string, service: string, old: string, serials: string[];
const one = async (sql: string, ...values: unknown[]) => (await sys.owner.query(sql, values)).rows[0] as any;
const count = async (table: string) => (await one(`SELECT count(*)::int AS n FROM ${table}`)).n as number;
const available = async (id: string) => (await one("SELECT coalesce(sum(quantity), 0)::text AS n FROM stock_balance WHERE product_id = $1 AND state = 'available' AND owner_id IS NULL", id)).n as string;
const sell = (body: object, c = owner) => c.call("POST", S, { operationId: randomUUID(), payment: "card", ...body });
const code = (r: any) => r.body.error?.details?.[0]?.code ?? r.body.error?.code;

beforeAll(async () => {
  sys = await startTestSystem();
  [owner, tech, accounting, other, mara] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "buchhaltung@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
  const { tenant_id: tenant } = await one("SELECT tenant_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@nordlicht.example'");
  bakery = (await one("SELECT id FROM business_partner WHERE name = 'Bäckerei Lindental GmbH'")).id;
  const product = async (number: string, more: Record<string, unknown>) => {
    const row: Record<string, unknown> = { tenant_id: tenant, number, name: `Laden ${number}`, kind: "goods", unit: "Stück", unit_code: "C62", sales_price: "10.00", tax_class: "standard", stocked: true, tracking: "none", ...more }, keys = Object.keys(row);
    return (await one(`INSERT INTO product (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, ...Object.values(row))).id as string;
  };
  [cable, router, service, old] = await Promise.all([product("L-KABEL", {}), product("L-ROUTER", { tracking: "serial", sales_price: "200.00" }), product("L-HILFE", { kind: "service", stocked: false, sales_price: "25.00" }), product("L-ALT", { active: false })]) as [string, string, string, string];
  const location = (await one("SELECT id FROM stock_location WHERE tenant_id = $1 AND kind = 'warehouse' AND active ORDER BY code LIMIT 1", tenant)).id;
  serials = ["LR-1", "LR-2"];
  for (const [productId, quantity, more] of [[cable, "10", {}], [router, "2", { serials }]] as const) {
    const r = await owner.call("POST", "/api/v1/stock/postings", { operationId: randomUUID(), kind: "opening", productId, toLocationId: location, quantity, unitCost: "4.00", reason: "Erstbestand", ...more });
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  }
}, 60_000);
afterAll(async () => { await sys?.stop(); });

describe("Verkauf im Laden", () => {
  test("Bargeld nimmt der Server nie an, und nichts entsteht", async () => {
    const before = [await count("sales_document"), await count("invoice")];
    const r = await sell({ payment: "cash", partnerId: bakery, items: [{ productId: cable, quantity: "1" }] });
    expect(r).toMatchObject({ status: 409, body: { error: { code: "CASH_NOT_SUPPORTED" } } });
    expect((await owner.call("POST", `${S}/preview`, { payment: "cash", items: [{ productId: cable, quantity: "1" }] })).status).toBe(409);
    expect([await count("sales_document"), await count("invoice")]).toEqual(before);
    // Auch der Rechnungsentwurf kennt keinen baren Zahlungsweg, weder über die Schnittstelle noch in der Datenbank
    const inv = (await owner.call("POST", "/api/v1/invoices", { partnerId: bakery })).body;
    expect((await owner.call("PATCH", `/api/v1/invoices/${inv.id}`, { paymentMethod: "cash" }, { "if-match": `W/"${inv.version}"` })).status).toBe(400);
    await expect(sys.owner.query("UPDATE invoice SET payment_method = 'cash' WHERE id = $1", [inv.id])).rejects.toThrow(/payment_method/);
  });

  test("Vorschau rechnet mit Steuer und speichert nichts", async () => {
    const before = [await count("sales_document"), await count("invoice"), await count("stock_movement"), await count("business_partner")];
    const r = await owner.call("POST", `${S}/preview`, { items: [{ productId: cable, quantity: "2" }, { productId: service, quantity: "1.5" }] });
    expect(r).toMatchObject({ status: 200, body: { totals: { net: "57.50", tax: "10.93", gross: "68.43" }, needsCustomer: false } });
    expect(r.body.items).toHaveLength(2);
    expect((await owner.call("POST", `${S}/preview`, { payment: "transfer", items: [{ productId: cable, quantity: "1" }] })).body.needsCustomer).toBe(true);
    expect([await count("sales_document"), await count("invoice"), await count("stock_movement"), await count("business_partner")]).toEqual(before);
  });

  test("Ohne Freigabe bleibt es ein Entwurf mit Grund; Bestand geht einmal ab, auch bei Wiederholung und gleichzeitig", async () => {
    const body = { operationId: randomUUID(), payment: "transfer", partnerId: bakery, items: [{ productId: cable, quantity: "2" }, { productId: service, quantity: "1" }] };
    const [a, b] = await Promise.all([owner.call("POST", S, body), owner.call("POST", S, body)]);
    expect(a, JSON.stringify(a.body)).toMatchObject({ status: 201, body: { status: "draft", number: null, reason: { code: "FINANCE_LOCKED" }, totals: { net: "45.00", gross: "53.55" }, payment: "transfer" } });
    expect(b.body.invoiceId).toBe(a.body.invoiceId);
    expect((await owner.call("POST", S, body)).body.invoiceId).toBe(a.body.invoiceId);
    expect(await available(cable)).toBe("8.000");
    expect((await owner.call("POST", S, { ...body, items: [{ productId: cable, quantity: "3" }] })).body.error.code).toBe("OPERATION_REUSED");
    const order = await one("SELECT status FROM sales_document WHERE number = $1", a.body.orderNumber);
    expect(order.status).toBe("completed");
    expect((await one("SELECT array_agg(DISTINCT status) AS s FROM billable_item WHERE reference_label = $1", a.body.orderNumber)).s).toEqual(["drafted"]);
  });

  test("Eingaben: Seriennummer, Bestand, inaktiver Artikel, doppelte Position; ein Fehler hinterlässt nichts", async () => {
    const before = [await count("sales_document"), await count("invoice"), await count("stock_movement")];
    expect(code(await sell({ items: [{ productId: router, quantity: "1" }] }))).toBe("SERIAL_REQUIRED");
    expect(code(await sell({ items: [{ productId: router, quantity: "1", serials }] }))).toBe("SERIAL_COUNT");
    expect(code(await sell({ items: [{ productId: router, quantity: "1", serials: ["FREMD"] }] }))).toBe("SERIAL_UNKNOWN");
    const short = await sell({ partnerId: bakery, items: [{ productId: service, quantity: "1" }, { productId: cable, quantity: "9" }] });
    expect(short.body.error.details).toEqual([expect.objectContaining({ target: "items/1/quantity", code: "STOCK_INSUFFICIENT" })]);
    expect(code(await sell({ items: [{ productId: old, quantity: "1" }] }))).toBe("PRODUCT_INACTIVE");
    expect(code(await sell({ items: [{ productId: cable, quantity: "1" }, { productId: cable, quantity: "1" }] }))).toBe("DUPLICATE");
    expect(code(await sell({ payment: "transfer", items: [{ productId: cable, quantity: "1" }] }))).toBe("COUNTER_CUSTOMER");
    expect(code(await sell({ items: [{ productId: router, quantity: "2", serials }] }))).toBe("COUNTER_CUSTOMER_LIMIT");
    expect([await count("sales_document"), await count("invoice"), await count("stock_movement")]).toEqual(before);
  });

  test("Rechte und Mandant: Technik, Kunde und fremder Betrieb verkaufen hier nichts; Buchhaltung ohne Lagerrecht keine Ware", async () => {
    const items = [{ productId: cable, quantity: "1" }];
    expect((await sell({ items }, tech)).status).toBe(403);
    expect((await sell({ items }, mara)).status).toBe(403);
    expect((await sell({ items }, other)).status).toBeGreaterThanOrEqual(400);
    expect((await sell({ partnerId: bakery, items }, accounting)).status).toBe(403);
    expect((await sell({ partnerId: bakery, items: [{ productId: service, quantity: "1" }] }, accounting)).status).toBe(201);
    expect(await available(cable)).toBe("8.000");
  });

  test("Mit Freigabe: Kartenverkauf ohne Namen wird bis 250 € zur Rechnung und nie gemahnt", async () => {
    const release = { advisorName: "Test-Steuerberatung", approvedOn: addDays(today, -100), scope: "Testfreigabe", scheme: "regular", accounting: "accrual", treatments: ["standard", "reduced"], confirmed: true };
    expect((await owner.call("POST", "/api/v1/finance/release", release)).status).toBe(201);
    const first = await sell({ items: [{ productId: router, quantity: "1", serials: ["lr-1"] }] });
    expect(first, JSON.stringify(first.body)).toMatchObject({ status: 201, body: { status: "issued", reason: null, payment: "card", partnerName: "Laufkundschaft", totals: { gross: "238.00" } } });
    const again = await sell({ items: [{ productId: cable, quantity: "1" }, { productId: service, quantity: "1" }] });
    expect(again.body).toMatchObject({ status: "issued", partnerId: first.body.partnerId });
    expect((await one("SELECT count(*)::int AS n FROM business_partner WHERE counter_customer")).n).toBe(1);
    expect((await one("SELECT status FROM stock_serial WHERE number = 'LR-1'")).status).toBe("delivered");
    const inv = (await owner.get(`/api/v1/invoices/${first.body.invoiceId}`)).body;
    expect(inv).toMatchObject({ format: "pdf", paymentMethod: "card", dueOn: today, openItem: { open: "238.00", dunningBlocked: true } });
    expect(inv.notes.join(" ")).not.toContain("Verzug");
    const pdf = await owner.raw("GET", `/api/v1/invoices/${first.body.invoiceId}/pdf`);
    expect(pdf.rawPayload.subarray(0, 4).toString()).toBe("%PDF");
    // Storno bleibt möglich, auch ohne Anschrift
    const cancel = await owner.call("POST", `/api/v1/invoices/${first.body.invoiceId}/cancel`, { reason: "Zurückgegeben" }, { "if-match": `W/"${inv.version}"` });
    expect(cancel.status, JSON.stringify(cancel.body)).toBeLessThan(300);
  });

  test("Neue Privatperson ohne Anschrift: bis 250 € festgeschrieben, darüber Entwurf mit Grund", async () => {
    const customer = (n: number) => ({ kind: "person", firstName: "Test", lastName: `Person ${n}`, phone: `040 555099${n}` });
    const small = await sell({ payment: "transfer", customer: customer(1), items: [{ productId: service, quantity: "1" }] });
    expect(small, JSON.stringify(small.body)).toMatchObject({ status: 201, body: { status: "issued", partnerName: "Test Person 1" } });
    const large = await sell({ payment: "transfer", customer: customer(2), items: [{ productId: service, quantity: "20" }] });
    expect(large.body).toMatchObject({ status: "draft", reason: { code: "VALIDATION" } });
    expect(large.body.reason.details).toContain("Beim Kunden fehlt eine vollständige Rechnungsanschrift.");
    // Dieselbe Rufnummer führt zum vorhandenen Kunden statt zu einem zweiten
    expect((await sell({ payment: "transfer", customer: customer(1), items: [{ productId: service, quantity: "1" }] })).body.error.code).toBe("CUSTOMER_KNOWN");
  });

  test("Firma: Rechnung wie gewohnt; Kartenvermerk steht auch in der E-Rechnung", async () => {
    const r = await sell({ partnerId: bakery, items: [{ productId: service, quantity: "20" }] });
    expect(r.body, JSON.stringify(r.body)).toMatchObject({ status: "issued", payment: "card", totals: { gross: "595.00" } });
    const xml = (await owner.raw("GET", `/api/v1/invoices/${r.body.invoiceId}/xml`)).body;
    expect(xml).toContain("mit Karte über ein separates Kartengerät bezahlt");
    expect(xml).not.toContain("<ram:PayeePartyCreditorFinancialAccount>");
    const seen = (await mara.get(`/api/v1/portal/invoices/${r.body.invoiceId}`)).body;
    expect(seen).toMatchObject({ paymentMethod: "card", state: "open" });
  });

  test("Anliegen eines neuen Kunden: Kunde und Ticket zusammen, einmal, auch für die Technik; Kundendaten stehen nicht im Vorgang", async () => {
    const T = "/api/v1/mobile/counter-tickets", body = { operationId: randomUUID(), customer: { kind: "person", firstName: "Test", lastName: "Anliegen", phone: "040 5550888" }, type: "request", title: "Frage zum Drucker", description: "Möchte ein Angebot" };
    const before = await count("business_partner"), made = await tech.call("POST", T, body);
    expect(made, JSON.stringify(made.body)).toMatchObject({ status: 201, body: { number: expect.any(String) } });
    expect((await tech.call("POST", T, body)).body).toEqual(made.body);
    expect(await count("business_partner")).toBe(before + 1);
    expect(await one("SELECT title, partner_id FROM task WHERE id = $1", made.body.ticketId)).toEqual({ title: "Frage zum Drucker", partner_id: made.body.partnerId });
    expect((await one("SELECT payload::text AS t FROM supply_operation WHERE id = $1", body.operationId)).t).not.toMatch(/Anliegen|5550888/);
    expect((await tech.call("POST", T, { ...body, operationId: randomUUID() })).body.error.code).toBe("CUSTOMER_KNOWN");
    expect((await tech.call("POST", T, { ...body, title: "Anders" })).body.error.code).toBe("OPERATION_REUSED");
    expect((await mara.call("POST", T, { ...body, operationId: randomUUID() })).status).toBe(403);
    expect((await accounting.call("POST", T, { ...body, operationId: randomUUID() })).status).toBe(403);
  });
});
