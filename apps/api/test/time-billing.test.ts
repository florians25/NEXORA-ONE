import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

const R = "/api/v1", O = "/odata/v4";
let sys: TestSystem, nord: TestClient, tech: TestClient, mara: TestClient, bakery: string, activity: string, tenant: string;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const one = async (sql: string, values: unknown[] = []) => (await sys.owner.query(sql, values)).rows[0] as any;
const ok = async (call: Promise<{ status: number; body: unknown }>, status = 200) => {
  const res = await call;
  if (res.status !== status) throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return res.body as any;
};
const settings = async (body: object) => {
  const s = (await ok(nord.get(`${O}/TimeSettings`))).value[0];
  await ok(nord.call("PATCH", `${O}/TimeSettings(${s.ID})`, body, { "if-match": s["@odata.etag"] }));
};
beforeAll(async () => {
  sys = await startTestSystem();
  [nord, tech, mara] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "mara@lindental.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient];
  ({ id: bakery, tenant_id: tenant } = await one("SELECT id, tenant_id FROM business_partner WHERE name LIKE 'Bäckerei Lindental%'"));
  // Eigene Tätigkeit mit Preis, damit weder Vertrag noch fehlende Preise hineinspielen
  const product = (await ok(nord.call("POST", `${O}/Products`, { Name: "Technikerstunde Test", Kind: "service", Unit: "Std.", UnitCode: "HUR", SalesPrice: 100, TaxClass: "standard" }), 201)).ID;
  activity = (await ok(nord.call("POST", `${O}/ActivityTypes`, { Name: "Test-Tätigkeit", ProductID: product, Billable: true, Active: true }), 201)).ID;
});
afterAll(() => sys?.stop());

// Werktags am Vormittag, damit kein Zuschlag dazukommt
const monday = (Math.floor((Date.now() / 86_400_000 - 90 - 4) / 7) * 7 + 4) * 86_400_000;
let day = 0;
const order = async () => (await ok(nord.call("POST", `${O}/ServiceOrders`, { PartnerID: bakery, Title: "Automatisch abrechnen", Type: "onsite" }), 201)).ID as string;
/** Vergangener Tag je Buchung, damit sich nichts überschneidet; `hours` bestimmt die Länge */
const book = async (orderId: string, hours: number, minutesAgo = 60) => {
  const at = new Date(monday + (day++ + 2 * Math.floor((day - 1) / 5)) * 86_400_000 + 8 * 3_600_000), id = (await ok(tech.call("POST", `${R}/time-entries`, { id: randomUUID(), orderId, activityTypeId: activity, description: "Arbeit", internalNote: "", segments: [{ kind: "work", startedAt: at.toISOString(), endedAt: new Date(at.getTime() + hours * 3_600_000).toISOString() }] }), 201)).id as string;
  await sys.owner.query("ALTER TABLE time_entry DISABLE TRIGGER USER");
  await sys.owner.query("UPDATE time_entry SET updated_at = now() - make_interval(mins => $2) WHERE id = $1", [id, minutesAgo]);
  await sys.owner.query("ALTER TABLE time_entry ENABLE TRIGGER USER");
  return id;
};
const entry = (id: string) => one("SELECT status, billable_minutes, decided_by_name FROM time_entry WHERE id = $1", [id]);

test("ausgeschaltet bleibt jede Zeit liegen; Einstellung verlangt das Recht und gültige Werte", async () => {
  const id = await book(await order(), 1);
  await sys.worker.drain();
  expect((await entry(id)).status).toBe("recorded");
  const s = (await ok(nord.get(`${O}/TimeSettings`))).value[0];
  expect((await tech.call("PATCH", `${O}/TimeSettings(${s.ID})`, { AutoRelease: true }, { "if-match": s["@odata.etag"] })).status).toBe(403);
  expect((await nord.call("PATCH", `${O}/TimeSettings(${s.ID})`, { AutoReleaseMinutes: -1 }, { "if-match": s["@odata.etag"] })).status).toBe(422);
});

test("gibt Zeiten nach der Frist frei, lässt frische, zurückgenommene und unglaubwürdige liegen und bereitet beim Abschluss einen Entwurf vor", async () => {
  await settings({ AutoRelease: true, AutoReleaseMinutes: 30, AutoDraft: true });
  const o = await order(), due = await book(o, 1.1), fresh = await book(o, 1, 5), long = await book(await order(), 14);
  await sys.worker.drain();
  expect(await entry(due)).toMatchObject({ status: "released", billable_minutes: 75, decided_by_name: "System" });
  expect((await entry(fresh)).status).toBe("recorded");
  expect((await entry(long)).status).toBe("recorded");
  expect((await one("SELECT count(*)::int AS n FROM billable_item WHERE source_id = $1 AND status = 'open'", [due])).n).toBe(1);

  // Wer die Freigabe zurücknimmt, entscheidet ab dann selbst
  const back = await one("SELECT version FROM time_entry WHERE id = $1", [due]);
  await ok(nord.call("POST", `${R}/time-entries/${due}/decision`, { decision: "withdraw", note: "noch prüfen" }, { "if-match": `W/"${back.version}"` }), 204);
  await sys.worker.drain();
  expect((await entry(due)).status).toBe("recorded");
  const again = await one("SELECT version FROM time_entry WHERE id = $1", [due]);
  await ok(nord.call("POST", `${R}/time-entries/${due}/decision`, { decision: "release" }, { "if-match": `W/"${again.version}"` }), 204);

  for (const body of [{ status: "in_progress" }, { status: "completed", workSummary: "Erledigt" }]) await ok(tech.call("POST", `${R}/service-orders/${o}/status`, body, { "if-match": `W/"${(await one("SELECT version FROM service_order WHERE id = $1", [o])).version}"` }), 204);
  const drafts = () => sys.owner.query("SELECT status, number, net_total::text AS net, partner_id FROM invoice WHERE reference_id = $1", [o]);
  await sys.worker.drain();
  // Eine Zeit ist noch nicht freigegeben: kein halber Entwurf
  expect((await drafts()).rowCount).toBe(0);
  await sys.owner.query("ALTER TABLE time_entry DISABLE TRIGGER USER");
  await sys.owner.query("UPDATE time_entry SET updated_at = now() - interval '1 hour' WHERE id = $1", [fresh]);
  await sys.owner.query("ALTER TABLE time_entry ENABLE TRIGGER USER");
  await sys.worker.drain(); await sys.worker.drain(); await sys.worker.drain();
  expect((await drafts()).rows).toEqual([{ status: "draft", number: null, net: "220.50", partner_id: bakery }]);
});

test("angenommener Kostenvoranschlag: Auftrag entsteht von selbst, die Leistung geht mit dem Serviceauftrag in den Entwurf, Zeit wird nicht doppelt berechnet", async () => {
  const D = `${R}/sales/documents`, { product_id: productId } = await one("SELECT product_id FROM activity_type WHERE id = $1", [activity]);
  const get = (id: string) => ok(nord.get(`${D}/${id}`)), tag = (d: { version: number }) => ({ "if-match": `W/"${d.version}"` });
  const agreed = async (quantity: string) => {
    const id = (await ok(nord.call("POST", `${O}/SalesDocuments`, { Kind: "quote", Estimate: true, PartnerID: bakery, Title: "Umzug" }), 201)).ID;
    await ok(nord.call("PUT", `${D}/${id}/items`, { items: [{ kind: "item", productId, name: "Technikerstunde", quantity, unit: "Std.", unitCode: "HUR", unitPrice: "100", taxClass: "standard" }] }, tag(await get(id))));
    await ok(nord.call("POST", `${D}/${id}/send`, { mail: false }, tag(await get(id))));
    await ok(nord.call("POST", `${D}/${id}/decision`, { decision: "accept", name: "Mara Lindental", channel: "phone" }, tag(await get(id))));
    const [order] = (await get(id)).orders, sales = await get(order.id);
    const service = (await ok(nord.call("POST", `${D}/${order.id}/service-orders`, { title: "Umzug", items: [{ id: sales.items[0].id, quantity }] }, tag(sales)))).id as string;
    return { order: order.id as string, service };
  };
  const finish = async (o: string) => { for (const body of [{ status: "in_progress" }, { status: "completed", workSummary: "Erledigt" }]) await ok(tech.call("POST", `${R}/service-orders/${o}/status`, body, { "if-match": `W/"${(await one("SELECT version FROM service_order WHERE id = $1", [o])).version}"` }), 204); };
  const lines = async (order: string, service: string) => (await sys.owner.query("SELECT source_type, net_amount::text AS net, status FROM billable_item WHERE reference_id = ANY($1::uuid[]) ORDER BY source_type", [[order, service]])).rows;

  // Im Rahmen: nur die vereinbarte Leistung, und zwar von selbst als Entwurf
  const a = await agreed("2"), within = await book(a.service, 1);
  await sys.worker.drain();
  expect(await entry(within)).toMatchObject({ status: "released" });
  expect(await lines(a.order, a.service)).toEqual([]);
  expect((await get(a.order)).agreedTime).toMatchObject({ planned: 120, booked: 60, excess: 0 });
  await finish(a.service);
  await sys.worker.drain(); await sys.worker.drain();
  expect(await lines(a.order, a.service)).toEqual([{ source_type: "sales_item", net: "200.00", status: "drafted" }]);
  expect((await sys.owner.query("SELECT status, net_total::text AS net FROM invoice WHERE reference_id = $1", [a.order])).rows).toEqual([{ status: "draft", net: "200.00" }]);

  // Darüber: Die Mehrzeit wartet auf eine Entscheidung, also entsteht kein Entwurf für sie
  const b = await agreed("1");
  await book(b.service, 1); await book(b.service, 1);
  await sys.worker.drain();
  expect(await lines(b.order, b.service)).toMatchObject([{ source_type: "time_entry", status: "blocked" }]);
  expect(await get(b.order)).toMatchObject({ agreedTime: { planned: 60, booked: 120, excess: 60 }, overrun: { accepted: "100.00", current: "198.00", warn: true } });
  await finish(b.service);
  await sys.worker.drain(); await sys.worker.drain();
  expect(await lines(b.order, b.service)).toMatchObject([{ source_type: "sales_item", net: "100.00" }, { source_type: "time_entry", net: "98.00", status: "blocked" }]);
});

test("Altbestand vor der Einführung wird nicht rückwirkend abgerechnet", async () => {
  const id = await book(await order(), 1);
  await sys.owner.query("UPDATE time_settings SET auto_since = now() + interval '1 minute' WHERE tenant_id = $1", [tenant]);
  await sys.worker.drain();
  expect((await entry(id)).status).toBe("recorded");
});

test("Preisetiketten: Endpreis der Kasse, Strichcode, Einzeldruck und Bogen ab freiem Platz", async () => {
  const { getDocumentProxy } = await import("unpdf");
  const id = (await ok(nord.call("POST", `${O}/Products`, { Name: "Netzwerkkabel 3 m", Kind: "goods", Unit: "Stück", UnitCode: "H87", SalesPrice: 8.4, TaxClass: "standard" }), 201)).ID, { number } = await one("SELECT number FROM product WHERE id = $1", [id]);
  const pages = async (query: string) => {
    const res = await nord.raw("GET", `${R}/labels/prices?ids=${id}${query}`);
    expect(res.statusCode, res.payload.slice(0, 200)).toBe(200);
    const pdf = await getDocumentProxy(new Uint8Array(res.rawPayload)), texts: string[] = [];
    for (let n = 1; n <= pdf.numPages; n++) texts.push((await (await pdf.getPage(n)).getTextContent()).items.map((x) => ("str" in x ? x.str : "")).join(" "));
    return texts;
  };
  const single = await pages("&copies=2");
  expect(single).toHaveLength(2);
  for (const part of ["Netzwerkkabel 3 m", "10,00 €", "inkl. MwSt.", number]) expect(single[0]).toContain(part);
  const till = await sys.login("vertrieb@nordlicht.example");
  expect((await ok(till.get(`${R}/cash/products?q=${number}`))).value[0].gross).toMatch(/^10(\.0+)?$|^9\.996/);
  expect(await pages("&format=a4-24&copies=3&start=23")).toHaveLength(2);
  expect((await nord.raw("GET", `${R}/labels/prices?ids=${id}&format=a4-24&start=25`)).statusCode).toBe(422);
  expect((await mara.raw("GET", `${R}/labels/prices?ids=${id}`)).statusCode).toBe(403);
  expect((await (await sys.login("inhaber@suedwind.example")).raw("GET", `${R}/labels/prices?ids=${id}`)).statusCode).toBe(404);
  const free = (await ok(nord.call("POST", `${O}/Products`, { Name: "Ohne Preis", Kind: "goods", Unit: "Stück", UnitCode: "H87", SalesPrice: 0, TaxClass: "standard" }), 201)).ID;
  expect((await nord.raw("GET", `${R}/labels/prices?ids=${free}`)).statusCode).toBe(422);
});
