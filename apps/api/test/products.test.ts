import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient as Client, type TestSystem as System } from "./harness.ts";

let sys: System, boss: Client, sales: Client, tech: Client, mara: Client, sued: Client;
let supplier: string, other: string, tenant: string;
const O = "/odata/v4", R = "/api/v1", any = { "if-match": "*" }, fresh = { "if-match": 'W/"0"' };
const one = async (sql: string, values: unknown[] = []) => (await sys.owner.query(sql, values)).rows[0];
type Answer = Awaited<ReturnType<Client["call"]>>;
const ok = async (answer: Promise<Answer>, status = 201) => { const r = await answer; expect(r.status, JSON.stringify(r.body)).toBe(status); return r.body; };
const code = async (answer: Promise<Answer>) => { const r = await answer; return [r.status, r.body.error.code]; };
const create = (body: object) => ok(sales.call("POST", `${O}/Products`, { Name: `Artikel ${randomUUID().slice(0, 8)}`, ...body }));
const offers = async (id: string) => (await ok(boss.get(`${R}/products/${id}/suppliers`), 200)).value;
const put = (id: string, partner: string, body: object, match: Record<string, string> = fresh, as = boss) => as.call("PUT", `${R}/products/${id}/suppliers/${partner}`, { price: "10", ...body }, match);
const listed = async (id: string, as = boss) => ok(as.get(`${O}/ProductList(${id})`), 200);

beforeAll(async () => {
  sys = await startTestSystem();
  [boss, sales, tech, mara, sued] = await Promise.all(["inhaber@nordlicht.example", "vertrieb@nordlicht.example", "technik@nordlicht.example", "mara@lindental.example", "inhaber@suedwind.example"].map((mail) => sys.login(mail))) as [Client, Client, Client, Client, Client];
  tenant = (await one("SELECT id FROM tenant WHERE name LIKE 'Nordlicht%'")).id;
  supplier = (await one("SELECT id FROM business_partner WHERE name LIKE 'Alpen Distribution%'")).id;
  other = (await one("SELECT id FROM business_partner WHERE name LIKE 'Serverwerk%'")).id;
});
afterAll(() => sys?.stop());

describe("Materialarten und Stammdaten", () => {
  test("Pauschale mit Zeitbedarf ergibt einen Stundensatz, Ware trägt eine Materialart", async () => {
    const flat = await create({ Kind: "flat", Unit: "pauschal", UnitCode: "LS", SalesPrice: "142.50", PurchasePrice: "60", PlannedMinutes: 90, Construction: true });
    expect(await listed(flat.ID)).toMatchObject({ Type: "flat", HourlyPrice: 95, MarginPercent: 57.9, NoSupplier: false, NoPurchasePrice: false });
    const spare = await create({ Kind: "goods", MaterialType: "spare", Stocked: true, WarrantyMonths: 24, OriginCountry: "DE", CustomsNumber: "85176200", NetWeight: "0.35" });
    expect(await listed(spare.ID)).toMatchObject({ Type: "spare", MarginPercent: null, NoSupplier: true, NoPurchasePrice: true, NoSalesPrice: true });
    for (const wrong of [{ Kind: "service", MaterialType: "spare" }, { Kind: "goods", PlannedMinutes: 30 }, { Kind: "goods", CustomsNumber: "12" }, { OriginCountry: "Deutschland" }, { Website: "kein-link" }, { WarrantyMonths: 999 }])
      expect((await sales.call("POST", `${O}/Products`, { Name: "Falsch", ...wrong })).status, JSON.stringify(wrong)).toBe(422);
    // Die neue Art nimmt unpassende Angaben nicht mit
    expect(await ok(sales.call("PATCH", `${O}/Products(${spare.ID})`, { Kind: "service", Stocked: false }, any), 200)).toMatchObject({ Kind: "service", MaterialType: "trade" });
    expect((await sales.call("PATCH", `${O}/Products(${flat.ID})`, { SuccessorID: flat.ID }, any)).status).toBe(422);
    expect(await ok(sales.call("PATCH", `${O}/Products(${flat.ID})`, { SuccessorID: spare.ID, Active: false }, any), 200)).toMatchObject({ SuccessorID: spare.ID });
  });

  test("Einkaufspreis, Marge und Lieferant bleiben ohne Recht verborgen", async () => {
    const item = await create({ Kind: "goods", SalesPrice: "10", PurchasePrice: "6" });
    const seen = await listed(item.ID, tech);
    for (const field of ["PurchasePrice", "MarginPercent", "NoPurchasePrice", "MainSupplier"]) expect(seen, field).not.toHaveProperty(field);
    expect((await sued.get(`${O}/ProductList(${item.ID})`)).status).toBe(404);
    for (const client of [mara, tech]) expect((await client.get(`${R}/products/${item.ID}/suppliers`)).status).toBe(403);
    expect((await sued.call("PUT", `${R}/products/${item.ID}/suppliers/${supplier}`, { price: "1" }, fresh)).status).toBe(404);
  });
});

describe("Lieferantenkonditionen", () => {
  test("Staffelpreise bestimmen den Preis der Bestellung, der Bestelltext steht in der Position", async () => {
    const item = await create({ Kind: "goods", Stocked: true, SalesPrice: "20", PurchaseText: "Bitte in Originalverpackung" });
    await ok(put(item.ID, supplier, { price: "10", supplierNumber: "AD-7", supplierName: "Alpen Artikel 7", preferred: true, takePrice: true, tiers: [{ minQuantity: "50", price: "7.5" }, { minQuantity: "10", price: "8.8" }] }), 200);
    await ok(put(item.ID, other, { price: "9", validTo: "2020-01-31" }), 200);
    const [main, second] = await offers(item.ID);
    expect(main).toMatchObject({ supplierId: supplier, price: "10.0000", preferred: true, expired: false, tiers: [{ minQuantity: "10.000", price: "8.8000" }, { minQuantity: "50.000", price: "7.5000" }] });
    expect(second).toMatchObject({ supplierId: other, expired: true });
    expect(await listed(item.ID)).toMatchObject({ PurchasePrice: 10, MarginPercent: 50, MainSupplier: "Alpen Distribution GmbH", Suppliers: 2 });
    const { id } = await ok(boss.call("POST", `${R}/purchase/orders`, { supplierId: supplier, items: ["9", "10", "120"].map((quantity) => ({ productId: item.ID, quantity })) }));
    const { items } = await ok(boss.get(`${R}/purchase/orders/${id}`), 200);
    expect(items.map((i: { unitPrice: string; description: string }) => [i.unitPrice, i.description])).toEqual([["10.0000", "Bitte in Originalverpackung"], ["8.8000", "Bitte in Originalverpackung"], ["7.5000", "Bitte in Originalverpackung"]]);
  });

  test("Ändern verlangt den aktuellen Stand; Hauptlieferant wechselt, Gesperrte werden nicht vorgeschlagen", async () => {
    const item = await create({ Kind: "service", SalesPrice: "95" });
    await ok(put(item.ID, supplier, { preferred: true }), 200);
    expect((await put(item.ID, supplier, {})).status).toBe(412);
    expect((await put(item.ID, supplier, {}, {})).status).toBe(428);
    await ok(put(item.ID, other, { preferred: true }), 200);
    expect((await offers(item.ID)).map((o: { supplierId: string; preferred: boolean }) => [o.supplierId, o.preferred])).toEqual([[other, true], [supplier, false]]);
    expect((await put(item.ID, other, { preferred: true, blocked: true }, any)).status).toBe(422);
    await ok(put(item.ID, other, { blocked: true }, any), 200);
    expect((await listed(item.ID)).MainSupplier).toBe("Alpen Distribution GmbH");
    expect((await put(item.ID, supplier, { tiers: [{ minQuantity: "5", price: "1" }, { minQuantity: "5.000", price: "2" }] }, any)).status).toBe(422);
    const office = (await one("SELECT id FROM business_partner WHERE NOT is_supplier AND tenant_id = $1 LIMIT 1", [tenant])).id;
    expect((await put(item.ID, office, {})).status).toBe(422);
    expect((await put((await create({ Kind: "bundle" })).ID, supplier, {})).status).toBe(422);
    expect((await put(item.ID, supplier, {}, any, sales)).status).toBe(403);
  });
});

describe("Kopieren und Sammeländerung", () => {
  test("die Kopie übernimmt Konditionen und Staffeln, nicht die GTIN", async () => {
    const item = await create({ Kind: "goods", MaterialType: "consumable", Gtin: "4006381333931", SalesPrice: "3" });
    await ok(put(item.ID, supplier, { preferred: true, tiers: [{ minQuantity: "10", price: "2" }] }), 200);
    const copy = await ok(boss.call("POST", `${R}/products/${item.ID}/copy`, { name: "Kopie" }));
    expect(copy.number).not.toBe(item.Number);
    expect(await ok(boss.get(`${O}/Products(${copy.id})`), 200)).toMatchObject({ Name: "Kopie", MaterialType: "consumable", Gtin: null, SalesPrice: 3 });
    expect((await offers(copy.id))[0]).toMatchObject({ supplierId: supplier, preferred: true, tiers: [{ minQuantity: "10.000", price: "2.0000" }] });
  });

  test("Preise in Prozent: Vorschau ändert nichts, veraltete Fassungen verwerfen alles", async () => {
    const a = await create({ Kind: "goods", SalesPrice: "19.99", PurchasePrice: "10" }), b = await create({ Kind: "goods", SalesPrice: "5" });
    const items = [a, b].map((x) => ({ id: x.ID, version: 1 })), bulk = (body: object) => boss.call("POST", `${R}/products/bulk`, { items, ...body });
    const after = async (body: object) => Object.fromEntries((await ok(bulk(body), 200)).value.map((x: { id: string; after: string }) => [x.id, x.after]));
    expect(await after({ price: { basis: "sales", percent: "3.5", rounding: "0.1" }, dryRun: true })).toEqual({ [a.ID]: "20.7000", [b.ID]: "5.2000" });
    expect(await after({ price: { basis: "purchase", percent: "45", rounding: "0.01" }, dryRun: true })).toEqual({ [a.ID]: "14.5000", [b.ID]: "5.0000" });
    expect((await one("SELECT version FROM product WHERE id = $1", [a.ID])).version).toBe(1);
    await ok(bulk({ price: { basis: "purchase", percent: "45", rounding: "0.01" }, taxClass: "reduced" }), 200);
    expect(await one("SELECT sales_price::text, tax_class FROM product WHERE id = $1", [a.ID])).toEqual({ sales_price: "14.5000", tax_class: "reduced" });
    expect(await code(bulk({ active: false }))).toEqual([412, "CONFLICT_VERSION"]);
    expect((await bulk({})).status).toBe(422);
    expect((await tech.call("POST", `${R}/products/bulk`, { items, active: false })).status).toBe(403);
  });
});

test("Import kennt Materialarten, Pauschalen und den Lieferanten; der Export führt ihn auf", async () => {
  const send = async (client: Client, text: string, dryRun: boolean) => { const r = await client.raw("POST", `${R}/imports/products?dryRun=${dryRun}`, { payload: text, headers: { "content-type": "text/csv", "x-csrf-token": client.csrf } }); return { status: r.statusCode, body: r.json() }; };
  const file = "Bezeichnung;Art;Verkaufspreis;Zeitbedarf (Minuten);Lieferant;Lieferantenartikelnummer;Lieferantenpreis\nImport Anfahrt;Pauschale;45;30;;;\nImport Lüfter;ERSA;19,90;;Alpen Distribution GmbH;AD-LF;8,50\n";
  expect((await send(boss, file, true)).body).toMatchObject({ created: 2, errors: 0 });
  await send(boss, file, false);
  const fan = (await one("SELECT id FROM product WHERE name = 'Import Lüfter'")).id;
  expect(await listed(fan)).toMatchObject({ Type: "spare", MainSupplier: "Alpen Distribution GmbH" });
  expect((await offers(fan))[0]).toMatchObject({ supplierNumber: "AD-LF", price: "8.5000", preferred: true });
  expect((await send(boss, "Bezeichnung;Lieferant\nX;Gibt es nicht\n", true)).body.rows[0].messages[0]).toMatchObject({ field: "Supplier" });
  const csv = (await boss.raw("GET", `${R}/exports/products`)).body;
  expect(csv).toMatch(/Import Lüfter;.*Ersatzteil;.*AD-LF;8,5000/);
  expect((await tech.raw("GET", `${R}/exports/products`)).body).not.toMatch(/Lieferantenpreis|Einkaufspreis/);
});
