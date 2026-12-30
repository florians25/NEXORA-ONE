import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
let sys: TestSystem, owner: TestClient, tech: TestClient, mara: TestClient, other: TestClient;
let tenant: string, bakery: string, first: string, second: string, cable: string, dock: string, location: string;
const R = "/api/v1";
const one = async (sql: string, ...values: unknown[]) => (await sys.owner.query(sql, values)).rows[0] as any;
const ok = async (c: TestClient, method: string, url: string, body?: object, headers?: Record<string, string>) => { const r: any = await (c.call as any)(method, url, body, headers); expect(r.status, `${url} ${JSON.stringify(r.body)}`).toBeLessThan(300); return r.body; };
const op = (more: object = {}) => ({ operationId: randomUUID(), ...more });
const view = (id: string) => ok(owner, "GET", `${R}/sales/documents/${id}`);
const save = async (id: string, items: object[], c = owner) => (c.call as any)("PUT", `${R}/sales/documents/${id}/items`, { items }, { "if-match": `W/"${(await view(id)).version}"` });
const order = async (items: object[], Kind = "order") => {
  const { ID } = await ok(owner, "POST", "/odata/v4/SalesDocuments", { Kind, PartnerID: bakery, Title: `Positionen ${randomUUID()}` });
  const r = await save(ID, items);
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  return ID as string;
};
const item = (productId: string, more: object = {}) => ({ kind: "item", productId, name: "Teil", quantity: "3", unitPrice: "20", ...more });
const cover = async (salesDocumentId: string) => (await ok(owner, "POST", `${R}/parts-flow/cover`, op({ salesDocumentId }))).requestIds as string[];

beforeAll(async () => {
  sys = await startTestSystem();
  [owner, tech, mara, other] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "mara@lindental.example", "inhaber@suedwind.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient, TestClient];
  tenant = (await one("SELECT tenant_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@nordlicht.example'")).tenant_id;
  bakery = (await one("SELECT id FROM business_partner WHERE name = 'Bäckerei Lindental GmbH'")).id;
  [first, second] = (await sys.owner.query("SELECT id FROM business_partner WHERE tenant_id = $1 AND is_supplier AND status = 'active' ORDER BY number LIMIT 2", [tenant])).rows.map((x: any) => x.id) as [string, string];
  location = (await one("SELECT id FROM stock_location WHERE tenant_id = $1 AND kind = 'warehouse' AND active ORDER BY code LIMIT 1", tenant)).id;
  const product = async (number: string) => (await one("INSERT INTO product (tenant_id, number, name, kind, unit, unit_code, sales_price, tax_class, stocked) VALUES ($1,$2,$2,'goods','Stück','C62','20.00','standard',true) RETURNING id", tenant, number)).id as string;
  [cable, dock] = [await product("LS-KABEL"), await product("LS-DOCK")];
  for (const [p, s, price, preferred] of [[cable, first, "8.00", true], [cable, second, "7.50", false], [dock, first, "60.00", true]] as const) await one("INSERT INTO product_supplier (tenant_id, product_id, supplier_id, price, lead_days, preferred) VALUES ($1,$2,$3,$4,2,$5)", tenant, p, s, price, preferred);
}, 120_000);
afterAll(() => sys.stop());

test("Ein Auftrag, zwei Lieferanten: zwei Bestellungen mit Termin und vereinbartem Preis", async () => {
  const id = await order([item(cable, { supplierId: second, neededOn: "2027-02-15", internalNote: "Farbe blau" }), item(dock, { supplierId: second, unitCost: "55.00", costFixed: true }), item(dock, { quantity: "1" })]);
  const lines = (await view(id)).items;
  expect(lines.map((x: any) => [x.supplierId, x.sourcing, x.neededOn, x.costFixed, x.internalNote])).toEqual([[second, "stock", "2027-02-15", false, "Farbe blau"], [second, "stock", null, true, ""], [null, "stock", null, false, ""]]);
  expect(lines[0].supplierName).toBeTruthy();
  const ids = await cover(id), offers = (await ok(owner, "GET", `${R}/parts-flow/offers?requestIds=${ids.join(",")}`)).value;
  expect(offers.map((x: any) => x.supplierId).filter((x: string) => x === second)).toHaveLength(2);
  const { orders } = await ok(owner, "POST", `${R}/parts-flow/order`, op({ items: offers.map((x: any) => ({ requestId: x.id, supplierId: x.supplierId ?? first })), place: false }));
  expect(orders).toHaveLength(2);
  const bought = (await sys.owner.query("SELECT p.supplier_id, i.product_id, i.unit_price::text, i.expected_on::text FROM purchase_order_item i JOIN purchase_order p ON p.id = i.order_id WHERE p.id = ANY($1)", [orders.map((x: any) => x.id)])).rows as any[];
  const of = (s: string, p: string) => bought.find((x) => x.supplier_id === s && x.product_id === p);
  expect(of(second, cable)).toMatchObject({ unit_price: "7.5000", expected_on: "2027-02-15" });
  expect(of(second, dock).unit_price).toBe("55.0000"); // ohne Kondition, aber vereinbart
  expect(of(first, dock).unit_price).toBe("60.0000");
});

test("Immer bestellen rührt den Bestand nicht an; geänderter Lieferant gilt für offenen Bedarf", async () => {
  await ok(owner, "POST", `${R}/stock/postings`, op({ kind: "opening", productId: cable, toLocationId: location, quantity: "10", unitCost: "8.00", reason: "Bestand" }));
  const stocked = await order([item(cable)]);
  expect(await cover(stocked)).toEqual([]);
  const id = await order([item(cable, { sourcing: "order", supplierId: first })]), [request] = await cover(id);
  expect((await one("SELECT quantity::text, supplier_id FROM purchase_request WHERE id = $1", request))).toEqual({ quantity: "3.000", supplier_id: first });
  const [line] = (await view(id)).items;
  expect((await save(id, [{ ...item(cable), id: line.id, sourcing: "order", supplierId: second, neededOn: "2027-03-01" }])).status).toBeLessThan(300);
  expect(await one("SELECT supplier_id, needed_on::text FROM purchase_request WHERE id = $1", request)).toEqual({ supplier_id: second, needed_on: "2027-03-01" });
});

test("Angaben bleiben ohne Eingabe stehen und wandern vom Angebot in den Auftrag; nur Lieferanten sind erlaubt", async () => {
  const id = await order([item(cable, { supplierId: second, sourcing: "order", internalNote: "nur intern" })], "quote"), [line] = (await view(id)).items;
  expect((await save(id, [{ ...item(cable), id: line.id, quantity: "4" }])).status).toBeLessThan(300);
  expect((await view(id)).items[0]).toMatchObject({ supplierId: second, sourcing: "order", internalNote: "nur intern" });
  const refused = await save(id, [item(cable, { supplierId: bakery })]);
  expect([refused.status, refused.body.error.details[0]]).toMatchObject([422, { target: "items/0/supplierId", code: "REFERENCE_INVALID" }]);
  const copy = await ok(owner, "POST", `${R}/sales/documents/${id}/copy`, {}, { "if-match": `W/"${(await view(id)).version}"` });
  expect((await view(copy.id)).items[0]).toMatchObject({ supplierId: second, sourcing: "order" });
});

test("Fakten zum Artikel: Bestand, Lieferanten und letzte Verkäufe; nicht für Kunden, Technik ohne Preise, fremde Mandanten", async () => {
  const facts = await ok(owner, "GET", `${R}/sales/products/${cable}/facts?partnerId=${bakery}&quantity=3`);
  expect(facts.suppliers.map((x: any) => [x.supplierId, x.price, x.preferred])).toEqual([[first, "8.0000", true], [second, "7.5000", false]]);
  expect(facts.stock).toBeTruthy();
  expect(facts.sold.length).toBeGreaterThan(0);
  expect((await other.get(`${R}/sales/products/${cable}/facts`)).status).toBe(404);
  expect((await mara.get(`${R}/sales/products/${cable}/facts`)).status).toBeGreaterThanOrEqual(400);
  const plain: any = await tech.get(`${R}/sales/products/${cable}/facts`);
  if (plain.status === 200) expect(plain.body.suppliers).toEqual([]);
});

test("Nummern: jede Art hat ihren eigenen Bereich ohne Kürzel, Artikel ab 412001, frühere Nummern bleiben auffindbar", async () => {
  const plan = (await sys.owner.query("SELECT * FROM number_range_plan() ORDER BY first_value")).rows as any[];
  plan.slice(1).forEach((x, i) => { expect(BigInt(x.first_value), x.object).toBeGreaterThan(BigInt(plan[i].last_value)); });
  // Vorgabe des Betriebs
  const wanted = { incident: 80, request: 81, problem: 82, change: 83, repair: 70, quote: 30, sales_order: 20, delivery: 35, invoice: 41, purchase_order: 45, invoice_credit: 51, contract: 90 };
  expect(Object.fromEntries(Object.keys(wanted).map((k) => [k, Number(plan.find((x) => x.object === k).first_value)]))).toEqual(Object.fromEntries(Object.entries(wanted).map(([k, n]) => [k, n * 100_000 + 1])));
  expect((await one("SELECT count(*)::int AS n FROM number_range r JOIN number_range_plan() p USING (object) WHERE r.prefix <> ''")).n).toBe(0);
  const { Number: number, ID } = await ok(owner, "POST", "/odata/v4/Products", { Name: "Neuer Artikel", Kind: "goods", Unit: "Stück", SalesPrice: 1 });
  expect(number).toMatch(/^412\d{3}$/);
  await one("UPDATE product SET previous_number = 'ART-199999' WHERE id = $1", ID);
  expect((await owner.get(`/odata/v4/Products?$filter=${encodeURIComponent("PreviousNumber eq 'ART-199999'")}`)).body.value.map((x: any) => x.Number)).toEqual([number]);
  // Eine schon von Hand vergebene Nummer wird übersprungen
  await one("INSERT INTO product (tenant_id, number, name, kind, unit, unit_code, sales_price, tax_class) VALUES ($1,$2,'Von Hand','goods','Stück','C62',1,'standard')", tenant, String(Number(number) + 1));
  expect((await ok(owner, "POST", "/odata/v4/Products", { Name: "Danach", Kind: "goods", Unit: "Stück", SalesPrice: 1 })).Number).toBe(String(Number(number) + 2));
});
