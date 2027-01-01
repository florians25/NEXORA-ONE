import { randomUUID } from "node:crypto";
import { addDays, localDay } from "@nexora/domain";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { reduced } from "../src/modules/cash/promotions.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";
import { startTseDouble } from "./tse-double.ts";

// Aktionen, Angebotsbericht, Kurznummern und Scanliste

/* eslint-disable @typescript-eslint/no-explicit-any */
const C = "/api/v1/cash", A = `${C}/promotions`, today = localDay(Date.now(), "Europe/Berlin");
let sys: TestSystem, tse: Awaited<ReturnType<typeof startTseDouble>>, owner: TestClient, till: TestClient, other: TestClient, mara: TestClient, technician: TestClient, tenant: string, live: string, training: string, group: string, service: string;
let cable: string, mouse: string, hub: string;
const one = async (sql: string, ...values: unknown[]) => (await sys.owner.query(sql, values)).rows[0] as any;
const code = (r: any) => r.body.error?.details?.[0]?.code ?? r.body.error?.code;
const at = (x: any) => ({ "if-match": `W/"${x.version}"` });
const sale = async (body: object, register = live, kind = "sale") => { const r = await till.call("PUT", `${C}/registers/${register}/receipts/${randomUUID()}/${kind}`, { ...(kind === "void" ? {} : { payment: "cash" }), ...body }); expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body; };
const add = (a: any, body: object) => owner.call("POST", `${A}/${a.id}/items`, body, at(a));
const draft = async (more: object = {}) => { const r = await owner.call("POST", A, { title: "Neujahrsangebote", validFrom: today, validTo: addDays(today, 6), ...more }); expect(r.status, JSON.stringify(r.body)).toBe(201); return r.body; };
const go = (a: any, step: string) => owner.call("POST", `${A}/${a.id}/${step}`, undefined, at(a));

beforeAll(async () => {
  tse = await startTseDouble();
  sys = await startTestSystem({ config: { tseUrl: tse.url, outboundPrivateHosts: new Set([tse.host]) } });
  [owner, till, other, mara, technician] = await Promise.all(["inhaber@nordlicht.example", "vertrieb@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example", "technik@nordlicht.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
  tenant = (await one("SELECT tenant_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@nordlicht.example'")).tenant_id;
  group = (await one("INSERT INTO product_group (tenant_id, name) VALUES ($1, 'Aktionsware') RETURNING id", tenant)).id;
  const product = async (number: string, more: Record<string, unknown>) => {
    const row: Record<string, unknown> = { tenant_id: tenant, number, name: `Ware ${number}`, kind: "goods", unit: "Stück", unit_code: "C62", sales_price: "10.00", purchase_price: "4.00", tax_class: "standard", stocked: true, group_id: group, ...more }, keys = Object.keys(row);
    return (await one(`INSERT INTO product (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, ...Object.values(row))).id as string;
  };
  [cable, mouse, hub] = await Promise.all([product("A-KABEL", { gtin: "4006381333931" }), product("A-MAUS", { sales_price: "25.00" }), product("A-HUB", { sales_price: "40.00", purchase_price: null })]) as [string, string, string];
  service = await product("A-DIENST", { kind: "service", stocked: false, for_shop: false });
  const location = (await one("SELECT id FROM stock_location WHERE tenant_id = $1 AND kind = 'warehouse' AND active ORDER BY code LIMIT 1", tenant)).id;
  for (const productId of [cable, mouse, hub]) expect((await owner.call("POST", "/api/v1/stock/postings", { operationId: randomUUID(), kind: "opening", productId, toLocationId: location, quantity: "50", unitCost: "4.00", reason: "Bestand" })).status).toBeLessThan(300);
  tse.state.environment = "LIVE";
  live = (await owner.call("POST", `${C}/registers`, { code: "K1", name: "Theke" })).body.id;
  training = (await owner.call("POST", `${C}/registers`, { code: "K9", name: "Übung" })).body.id;
  await owner.call("POST", `${C}/registers/${live}/tse`, { key: "schluessel-1", secret: "geheim-1234" });
  expect((await owner.call("POST", `${C}/registers/${live}/live`)).body.mode).toBe("live");
  for (const r of [live, training]) await till.call("POST", `${C}/registers/${r}/open`);
}, 60_000);
afterAll(async () => { await sys?.stop(); await tse?.stop(); });

test("Nachlass mit Preisendung nennt nur Preise, die die Kasse wirklich berechnet", () => {
  expect(reduced("119.00", "20", "99", "19")).toBe("94.99");
  expect(reduced("119.00", "20", null, "19")).toBe("95.20");
  // 9,99 EUR ist bei 19 % nicht erreichbar: 9,98 statt aufgerundeter 10,00
  expect(reduced("11.90", "10", "99", "19")).toBe("9.98");
  expect(reduced("10.00", "10", "50", "0")).toBe("8.50");
  // Unter einem Euro passt keine Endung mehr; dann zählt der Nachlass allein
  expect(reduced("0.50", "50", "99", "0")).toBe("0.25");
});

describe("Kurznummern (PLU)", () => {
  test("vergeben, tippen, finden; doppelt und falsch geht nicht", async () => {
    expect((await till.call("POST", `${C}/plu`, { productIds: [cable] })).status).toBe(403);
    await one("UPDATE product SET plu = '10' WHERE id = $1", hub);
    const given = (await owner.call("POST", `${C}/plu`, { productIds: [mouse, cable, service], start: 9 })).body.value;
    // Die vergebene 10 wird übersprungen; Artikel nur für Dienstleistung bekommen keine
    expect(given.map((x: any) => [x.number, x.plu])).toEqual([["A-KABEL", "9"], ["A-MAUS", "11"]]);
    expect((await owner.call("POST", `${C}/plu`, { productIds: [cable] })).body.value).toEqual([]);
    expect((await till.get(`${C}/products?q=11`)).body.value[0]).toMatchObject({ id: mouse, plu: "11" });
    expect((await till.get(`${C}/scan?code=11`)).body).toEqual({ type: "product", id: mouse });
    const { body, headers } = await owner.get(`/odata/v4/Products(${mouse})`) as any, etag = headers?.etag ?? body["@odata.etag"];
    expect(body.Plu).toBe("11");
    const patch = (Plu: string | null) => owner.call("PATCH", `/odata/v4/Products(${mouse})`, { Plu }, { "if-match": etag });
    expect(code(await patch("9"))).toBe("PLU_TAKEN"); expect(code(await patch("012"))).toBe("PLU_INVALID");
    expect((await patch("12")).status).toBeLessThan(300);
    expect((await owner.get("/odata/v4/ProductList?$filter=Plu%20eq%20'12'")).body.value.map((x: any) => x.Number)).toEqual(["A-MAUS"]);
  });
});

describe("Aktionen", () => {
  let first: any;
  test("Entwurf: Artikel per Code, Kennung und Warengruppe; Rechte und Mandanten", async () => {
    for (const [who, status] of [[till, 403], [technician, 403], [mara, 403]] as const) expect((await who.call("POST", A, { title: "x", validFrom: today, validTo: today })).status).toBe(status);
    expect(code(await owner.call("POST", A, { title: " ", validFrom: today, validTo: today }))).toBe("REQUIRED");
    expect(code(await owner.call("POST", A, { title: "x", validFrom: addDays(today, -1), validTo: today }))).toBe("SHOP_PRICE_PAST");
    expect(code(await owner.call("POST", A, { title: "x", validFrom: today, validTo: addDays(today, 400) }))).toBe("PROMOTION_TOO_LONG");
    first = await draft();
    expect(first).toMatchObject({ status: "draft", count: 0, items: [] });
    expect((await owner.call("POST", `${A}/${first.id}/items`, { code: "9", gross: "9" })).status).toBe(428);
    expect(code(await go(first, "release"))).toBe("PROMOTION_EMPTY");
    expect(code(await add(first, { code: "999999", gross: "9" }))).toBe("PRODUCT_UNKNOWN"); expect(code(await add(first, { code: "A-DIENST", gross: "9" }))).toBe("PRODUCT_NOT_SHOP");
    expect(code(await add(first, { code: "9" }))).toBe("PRICE_OR_DISCOUNT");
    first = (await add(first, { code: "9", gross: "8.99", planned: "20" })).body;
    expect(first.items).toMatchObject([{ productId: cable, plu: "9", regular: "11.90", lowest: "11.90", planned: "20.000", problem: null }]);
    // Ganze Gruppe, ein schon enthaltener Artikel bekommt den neuen Preis und behält die geplante Menge
    first = (await add(first, { groupId: group, percent: "20", ending: "99" })).body;
    expect(first.items.map((x: any) => [x.number, x.regular, x.planned])).toEqual([["A-HUB", "47.60", null], ["A-KABEL", "11.90", "20.000"], ["A-MAUS", "29.75", null]]);
    for (const x of first.items) { expect(Number(x.gross)).toBeLessThanOrEqual(Number(x.regular) * 0.8 + 0.001); expect(Number(x.percent)).toBeGreaterThan(18); }
    expect((await other.get(`${A}/${first.id}`)).status).toBe(404); expect((await other.get(A)).body.value).toEqual([]);
    expect((await till.get(`${A}/${first.id}`)).body.items).toHaveLength(3); expect((await till.get(`${A}?q=A-HUB&status=draft`)).body.value).toHaveLength(1);
    const itemOf = (n: string) => first.items.find((x: any) => x.number === n);
    first = (await owner.call("PATCH", `${A}/${first.id}/items/${itemOf("A-HUB").id}`, { gross: "60" }, at(first))).body;
    expect(itemOf("A-HUB").problem).toBe("PROMOTION_NOT_CHEAPER"); expect(code(await go(first, "release"))).toBe("PROMOTION_NOT_CHEAPER");
    first = (await owner.call("DELETE", `${A}/${first.id}/items/${itemOf("A-HUB").id}`, undefined, at(first))).body;
    expect(first.count).toBe(2);
    expect(code(await till.get(`${A}/${first.id}/report`))).toBe("PROMOTION_DRAFT");
  });
  test("Freigabe: derselbe Preis an Kasse, Auskunft und Liste; danach steht sie fest", async () => {
    const price = async () => (await till.get(`${C}/products/${mouse}`)).body;
    expect((await price()).gross).toBe("29.75");
    first = (await go(first, "release")).body;
    expect(first).toMatchObject({ status: "active", releasedBy: expect.any(String) });
    const offer = first.items.find((x: any) => x.productId === mouse);
    expect(await price()).toMatchObject({ gross: offer.gross, regular: "29.75", until: first.validTo });
    expect((await till.call("POST", `${C}/quote`, { items: [{ productId: mouse, quantity: "1" }] })).body.gross).toBe(offer.gross);
    expect(code(await add(first, { code: "12", gross: "1" }))).toBe("PROMOTION_RELEASED"); expect(code(await owner.call("DELETE", `${A}/${first.id}`, undefined, at(first)))).toBe("PROMOTION_RELEASED");
    const row = (await till.get(`${C}/prices?q=A-MAUS`)).body.value[0];
    expect(row).toMatchObject({ promotionId: first.id, note: "Neujahrsangebote" }); expect(code(await owner.call("POST", `${C}/prices/${row.id}/end`, undefined, at(row)))).toBe("SHOP_PRICE_PROMOTION");
    await expect(one("UPDATE shop_promotion_item SET gross = 1 WHERE promotion_id = $1", first.id)).rejects.toThrow();
    first = (await owner.call("PATCH", `${A}/${first.id}`, { note: "Plakat im Fenster" }, at(first))).body; expect(first.note).toBe("Plakat im Fenster");
  });
  test("Überschneidung wird gemeldet; planen, zurücknehmen, kopieren, löschen", async () => {
    let second = (await add(await draft({ title: "Zweite", validFrom: addDays(today, 3), validTo: addDays(today, 10) }), { code: "A-MAUS", gross: "19.99" })).body;
    expect(second.items[0]).toMatchObject({ problem: "PROMOTION_OVERLAP", conflict: "Neujahrsangebote" });
    const refused = await go(second, "release"); expect([refused.status, refused.body.error.details[0]]).toEqual([422, expect.objectContaining({ target: "items/A-MAUS", code: "PROMOTION_OVERLAP" })]);
    second = (await owner.call("PATCH", `${A}/${second.id}`, { validFrom: addDays(today, 7), validTo: addDays(today, 9) }, at(second))).body;
    // Die laufende Aktion liegt in den 30 Tagen davor: Ihr Preis ist der niedrigste
    expect(second.items[0]).toMatchObject({ regular: "29.75", problem: null, lowest: first.items.find((x: any) => x.productId === mouse).gross });
    second = (await go(second, "release")).body; expect(second.status).toBe("planned");
    second = (await go(second, "end")).body; expect(second.status).toBe("draft");
    expect((await one("SELECT count(*)::int AS n FROM shop_price WHERE promotion_id = $1", second.id)).n).toBe(0);
    const copy = await draft({ title: "Kopie", validFrom: addDays(today, 20), validTo: addDays(today, 22), copyOf: first.id }); expect(copy.items).toHaveLength(2);
    for (const x of [copy, second]) expect((await owner.call("DELETE", `${A}/${x.id}`, undefined, at(x))).status).toBe(204);
  });
  test("Angebotsbericht: Rückgaben gehen ab, Übungen zählen nicht, Rohertrag nur mit Recht", async () => {
    const item = first.items.find((x: any) => x.productId === mouse), items = (n: string) => [{ productId: mouse, quantity: n }];
    await sale({ items: items("5") }, training);
    const sold = await sale({ items: items("3") }), gone = await sale({ items: items("2") });
    await sale({ receiptId: gone.id, reason: "Irrtum" }, live, "void");
    await sale({ receiptId: sold.id, items: [{ position: 1, quantity: "1" }], reason: "defekt" }, live, "return");
    // Ein Verkauf von gestern gehört in den Vergleich, nicht in die Aktion
    const before = await sale({ items: items("4") });
    await one("ALTER TABLE cash_receipt DISABLE TRIGGER USER"); await one("UPDATE cash_receipt SET finished_at = finished_at - interval '1 day' WHERE id = $1", before.id); await one("ALTER TABLE cash_receipt ENABLE TRIGGER USER");
    const r = (await owner.get(`${A}/${first.id}/report`)).body, row = r.rows.find((x: any) => x.number === "A-MAUS");
    expect(r).toMatchObject({ title: "Neujahrsangebote", from: today, until: today, days: 1, beforeTo: addDays(today, -1) });
    expect(row).toMatchObject({ quantity: "2.000", before: "4.000", change: "-50.0", gross: item.gross, regular: "29.75" });
    expect(Number(row.revenue)).toBeCloseTo(2 * Number(item.gross), 2); expect(Number(row.saved)).toBeCloseTo(2 * (29.75 - Number(item.gross)), 2);
    expect(row.cost).toBe("8.00"); expect(Number(row.margin)).toBeCloseTo((2 * Number(item.gross)) / 1.19 - 8, 1);
    expect(r.rows.find((x: any) => x.number === "A-KABEL")).toMatchObject({ quantity: "0", revenue: "0.00", change: null });
    expect(r.totals.revenue).toBe(row.revenue);
    const plain = (await technician.get(`${A}/${first.id}/report`)); expect(plain.status).toBe(403);
    await one("UPDATE role SET permissions = array_remove(permissions, 'sales.internal') WHERE id IN (SELECT mr.role_id FROM membership_role mr JOIN membership m ON m.id = mr.membership_id JOIN app_user u ON u.id = m.user_id WHERE u.email = 'vertrieb@nordlicht.example')");
    const open = (await (await sys.login("vertrieb@nordlicht.example")).get(`${A}/${first.id}/report`)).body;
    expect(open.rows[0]).not.toHaveProperty("cost"); expect(open.totals).not.toHaveProperty("margin"); expect(open).not.toHaveProperty("withoutCost");
    const range = (await owner.get(`${A}/report?from=${addDays(today, -3)}&to=${addDays(today, 3)}`)).body; expect(range.rows.find((x: any) => x.number === "A-MAUS")).toMatchObject({ quantity: "2.000", promotion: "Neujahrsangebote" });
    const pdf = await owner.raw("GET", `${A}/${first.id}/report?format=pdf`), csv = await owner.raw("GET", `${A}/${first.id}/report?format=csv`);
    expect([pdf.headers["content-type"], pdf.rawPayload.subarray(0, 5).toString()]).toEqual(["application/pdf", "%PDF-"]); expect(csv.body).toContain("A-MAUS"); expect(csv.body).toContain("Rohertrag");
  });
  test("Beenden gilt ab morgen; heute bleibt der Preis", async () => {
    first = (await go(first, "end")).body; expect(first).toMatchObject({ status: "active", validTo: today });
    expect((await till.get(`${C}/products/${mouse}`)).body.until).toBe(today);
  });
});

test("Scanliste: nach Warengruppe mit PLU, Preis und Code; nur ohne GTIN, nach Aktion und Auswahl", async () => {
  const list = async (q: string) => (await till.get(`${C}/scan-list?${q}`)).body, all = await list(`groupId=${group}`);
  expect(all.title).toBe("Aktionsware"); expect(all.value.map((x: any) => [x.number, x.plu, x.code])).toEqual([["A-HUB", "10", "A-HUB"], ["A-KABEL", "9", "4006381333931"], ["A-MAUS", "12", "A-MAUS"]]);
  expect(all.value.find((x: any) => x.number === "A-KABEL").until).toBe(today);
  expect((await list(`groupId=${group}&withoutGtin=true`)).value).toHaveLength(2); expect((await list(`ids=${hub}`)).value).toHaveLength(1);
  const pdf = await till.raw("GET", `${C}/scan-list?groupId=${group}&format=pdf`); expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
  expect((await other.get(`${C}/scan-list?groupId=${group}`)).status).toBe(404); expect((await mara.get(`${C}/scan-list`)).status).toBe(403);
});
