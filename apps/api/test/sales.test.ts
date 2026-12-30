import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { add, addDays, localDay } from "@nexora/domain";
import { parseAmount } from "../src/modules/sales/product-import.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

const O = "/odata/v4", R = "/api/v1", today = localDay(Date.now(), "Europe/Berlin");
/** Der Text des PDF lässt sich nur mit poppler-utils prüfen. */
const hasPdftotext = spawnSync("pdftotext", ["-v"]).status === 0;
let sys: TestSystem;
let owner: TestClient, sales: TestClient, technician: TestClient, accounting: TestClient, mara: TestClient, voss: TestClient, sued: TestClient;
let bakery: string, office: string, hourId: string, notebookId: string, bundleId: string;
type Doc = { id: string; version: number; status: string; items: { id: string; name: string; quantity: string; optional: boolean; [k: string]: unknown }[]; [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeAll(async () => {
  sys = await startTestSystem();
  [owner, sales, technician, accounting, mara, voss, sued] = await Promise.all(["inhaber@nordlicht.example", "vertrieb@nordlicht.example", "technik@nordlicht.example", "buchhaltung@nordlicht.example", "mara@lindental.example", "h.voss@voss-partner.example",
    "inhaber@suedwind.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient, TestClient, TestClient];
  const partner = async (name: string) => (await owner.get(`${O}/BusinessPartners?$filter=startswith(Name,'${name}')`)).body.value[0].ID as string;
  [bakery, office] = [await partner("Bäckerei"), await partner("Kanzlei")];
  const product = async (name: string) => (await owner.get(`${O}/Products?$filter=startswith(Name,'${name}')`)).body.value[0].ID as string;
  [hourId, notebookId, bundleId] = [await product("Technikerstunde"), await product("Notebook"), await product("Arbeitsplatz")];
});
afterAll(() => sys?.stop());

const tag = (d: { version: number }) => ({ "if-match": `W/"${d.version}"` });
const item = (name: string, more: object = {}) => ({ kind: "item", name, quantity: "1", unitPrice: "100", ...more });
const view = async (id: string, by = sales): Promise<Doc> => (await by.get(`${R}/sales/documents/${id}`)).body;
async function draft(items: object[], more: object = {}): Promise<Doc> {
  const created = await sales.call("POST", `${O}/SalesDocuments`, { PartnerID: bakery, Title: "Testangebot", ...more });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  // Kostenvoranschläge nehmen nur angelegte Artikel
  if ("Estimate" in more) items = items.map((x) => ({ productId: hourId, ...x }));
  const saved = await sales.call("PUT", `${R}/sales/documents/${created.body.ID}/items`, { items }, { "if-match": created.body["@odata.etag"] });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  return saved.body.document;
}
const post = (d: { id: string; version: number }, action: string, body: object = {}, by = sales) => by.call("POST", `${R}/sales/documents/${d.id}/${action}`, body, tag(d));
async function sent(items: object[], more: object = {}) {
  const res = await post(await draft(items, more), "send");
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.document as Doc;
}
async function accepted(items: object[], more: object = {}) {
  const res = await post(await sent(items, more), "decision", { decision: "accept", name: "Mara Lindental", channel: "phone" });
  expect(res.status).toBe(200);
  return res.body.document as Doc;
}
const order = (items: object[], more: object = {}) => draft(items, { Kind: "order", Title: "Testauftrag", ...more });

describe("Artikel und Preise", () => {
  test("Einkaufspreis nur mit sales.internal oder purchase.read, auch nicht über Filter", async () => {
    const own = (await sales.get(`${O}/Products(${hourId})`)).body;
    expect(own.PurchasePrice).toBe(52);
    const seen = (await technician.get(`${O}/Products(${hourId})`)).body;
    expect(seen).not.toHaveProperty("PurchasePrice");
    expect(seen).not.toHaveProperty("InternalNote");
    expect((await technician.get(`${O}/Products?$filter=PurchasePrice gt 10`)).status).toBe(400);
    expect((await technician.call("PATCH", `${O}/Products(${hourId})`, { SalesPrice: "1" }, { "if-match": "*" })).status).toBe(403);
    expect((await mara.get(`${O}/Products`)).status).toBe(403);
  });
  test("Preis mit nachvollziehbarer Herkunft: Staffel der Liste, Kundenpreis, Zeitraum", async () => {
    const price = async (q: string) => (await sales.get(`${R}/sales/price?productId=${hourId}&${q}`)).body;
    expect(await price(`partnerId=${bakery}&quantity=1`)).toMatchObject({ unitPrice: "92.0000", source: "list", label: "Rahmenvertrag" });
    expect(await price(`partnerId=${bakery}&quantity=20`)).toMatchObject({ unitPrice: "86.0000", net: "1720.00" });
    expect(await price(`partnerId=${office}&quantity=20`)).toMatchObject({ unitPrice: "98.0000", source: "base" });
    const consulting = (await sales.get(`${O}/Products?$filter=Name eq 'IT-Beratung'`)).body.value[0].ID;
    const at = async (day: string) => (await sales.get(`${R}/sales/price?productId=${consulting}&partnerId=${office}&day=${day}`)).body;
    expect(await at(today)).toMatchObject({ unitPrice: "115.0000", source: "customer" });
    expect((await at(addDays(today, 306))).steps[0]).toMatchObject({ source: "customer", result: "expired" });
    expect((await technician.get(`${R}/sales/price?productId=${hourId}`)).status).toBe(403);
  });
  test("Bundle: Auflösung behält den Paketpreis; mit Lagerartikeln ist sie Pflicht", async () => {
    const { lines, mustResolve, price } = (await sales.get(`${R}/sales/products/${bundleId}/lines?quantity=3&resolve=true`)).body;
    expect(mustResolve).toBe(true);
    expect(lines).toHaveLength(4);
    const d = await draft(lines.map(({ productNumber: _n, stocked: _s, ...x }: Record<string, unknown>) => x));
    expect(d.netTotal).toBe(price.net);
    expect(price.net).toBe("5397.00");
    const refused = await sales.call("PUT", `${R}/sales/documents/${d.id}/items`, { items: [item("Paket", { productId: bundleId })] }, tag(d));
    expect(refused.body.error.details[0]).toMatchObject({ code: "BUNDLE_RESOLVE", target: "items/0/productId" });
    expect((await view(d.id)).items).toHaveLength(4);
  });
  test("Stückliste: keine Bundles in Bundles, Art gesperrt, Dublette abgewiesen", async () => {
    const other = (await sales.get(`${O}/Products?$filter=startswith(Name,'Managed')`)).body.value[0];
    const part = (BundleID: string, ProductID: string) => sales.call("POST", `${O}/ProductComponents`, { BundleID, ProductID });
    expect((await part(bundleId, other.ID)).body.error.code).toBe("BUNDLE_INVALID");
    expect((await part(hourId, notebookId)).body.error.code).toBe("BUNDLE_INVALID");
    expect((await part(bundleId, hourId)).body.error.code).toBe("DUPLICATE");
    expect((await sales.call("PATCH", `${O}/Products(${hourId})`, { Kind: "bundle" }, { "if-match": "*" })).body.error.code).toBe("BUNDLE_INVALID");
  });
  test("CSV: Probelauf ändert nichts, Preise über die Artikelnummer, mehrdeutige Beträge abgelehnt", async () => {
    const csv = (rows: string, dryRun: boolean, by = sales) => by.raw("POST", `${R}/imports/products?dryRun=${dryRun}&fileName=preise.csv`, { payload: rows, headers: { "content-type": "text/csv" } });
    const number = (await sales.get(`${O}/Products(${hourId})`)).body.Number;
    const file = `Artikelnummer;Bezeichnung;Art;Einheit;Verkaufspreis;Einkaufspreis;Artikelgruppe\n${number};Technikerstunde;;;99,50;;\n;Patchkabel 2 m;Ware;Stück;4,90;1,85;Zubehör`;
    expect((await csv(file, true)).json()).toMatchObject({ dryRun: true, created: 1, updated: 1, errors: 0 });
    expect((await sales.get(`${O}/ProductGroups?$filter=Name eq 'Zubehör'`)).body.value).toEqual([]);
    expect((await csv(file, false)).json()).toMatchObject({ dryRun: false, created: 1, updated: 1 });
    expect((await sales.get(`${O}/Products(${hourId})`)).body).toMatchObject({ SalesPrice: 99.5, PurchasePrice: 52 });
    expect((await csv(file, false)).statusCode).toBe(409);
    const bad = await csv("Artikelnummer;Bezeichnung;Verkaufspreis\n;Kabel;1.234\nX-1;Fremd;5\n;Gut;5", false);
    expect(bad.statusCode).toBe(422);
    expect(bad.json().report.rows.map((r: { status: string }) => r.status)).toEqual(["error", "error", "new"]);
    expect((await sales.get(`${O}/Products?$filter=Name eq 'Gut'`)).body.value).toEqual([]);
    expect((await csv(file, true, technician)).statusCode).toBe(403);
    expect((await csv(file, true, mara)).statusCode).toBe(403);
    expect((await sales.raw("GET", `${R}/exports/products`)).body).toContain("Einkaufspreis");
    expect((await technician.raw("GET", `${R}/exports/products`)).body).not.toContain("Einkaufspreis");
    expect(["1.234,50", "1234,5", "4,90", "0,125", "1,234.50", "1.234", "1,234", "abc", "-5"].map(parseAmount)).toEqual(["1234.50", "1234.5", "4.90", "0.125", "1234.50", null, null, null, null]);
  });
});

describe("Angebot", () => {
  test("Entwurf bis Versand: Summen, ETag, festgeschriebener Inhalt und unveränderliches PDF", async () => {
    const d = await draft([item("Beratung", { quantity: "2.5", unitPrice: "129.99", discountPercent: "10", unitCost: "60" }), item("Zusatz", { optional: true }), { kind: "text", name: "Hinweis" }]);
    expect(d).toMatchObject({ status: "draft", netTotal: "292.48", totals: { net: "292.48", tax: "55.57", gross: "348.05", optional: "100.00", cost: "150.00", margin: "142.48" } });
    expect((await sales.call("PUT", `${R}/sales/documents/${d.id}/items`, { items: [] })).status).toBe(428);
    expect((await sales.call("PUT", `${R}/sales/documents/${d.id}/items`, { items: [] }, { "if-match": 'W/"1"' })).status).toBe(412);
    const pdf = await sales.raw("GET", `${R}/sales/documents/${d.id}/preview`);
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    const res = await post(d, "send", { mail: true });
    expect(res.body).toMatchObject({ mailed: false, document: { status: "sent" } }); // Versand ist ab Werk gesperrt
    const now = res.body.document as Doc;
    expect((await sales.call("PUT", `${R}/sales/documents/${d.id}/items`, { items: [] }, tag(now))).body.error.code).toBe("SALES_LOCKED");
    expect((await sales.call("PATCH", `${O}/SalesDocuments(${d.id})`, { Title: "Anders" }, tag(now))).body.error.code).toBe("SALES_LOCKED");
    expect((await sales.call("PATCH", `${O}/SalesDocuments(${d.id})`, { FollowUpOn: addDays(today, 3) }, tag(now))).status).toBe(200);
    expect((await sales.call("DELETE", `${R}/sales/documents/${d.id}`, undefined, { "if-match": "*" })).body.error.code).toBe("SALES_LOCKED");
    await expect(sys.owner.query("UPDATE sales_file SET size = 1")).rejects.toThrow(/append-only/);
    await expect(sys.owner.query("UPDATE sales_item SET unit_price = 1 WHERE document_id = $1", [d.id])).rejects.toMatchObject({ code: "NX101" });
    await expect(sys.owner.query("UPDATE sales_document SET status = 'draft' WHERE id = $1", [d.id])).rejects.toMatchObject({ code: "NX103" });
  });
  test("leerer und abgelaufener Entwurf wird nicht versendet; ein Entwurf ist löschbar", async () => {
    const empty = await draft([{ kind: "text", name: "Nur Text" }]);
    expect((await post(empty, "send")).body.error.code).toBe("SALES_EMPTY");
    expect((await sales.call("DELETE", `${R}/sales/documents/${empty.id}`, undefined, tag(empty))).status).toBe(204);
    const old = await draft([item("A")], { DocumentDate: addDays(today, -40), ValidUntil: addDays(today, -1) });
    expect((await post(old, "send")).body.error.details[0].target).toBe("ValidUntil");
  });
  test("neue Fassung löst die alte erst beim Versand ab; danach gilt nur sie", async () => {
    const first = await sent([item("A")]);
    const { id } = (await post(first, "revisions")).body;
    const second = await view(id);
    expect(second).toMatchObject({ status: "draft", revision: 2, number: first.number });
    expect((await view(first.id)).status).toBe("sent");
    expect((await post(await view(first.id), "revisions")).body.error.code).toBe("STATE_INVALID");
    expect((await post(second, "send")).status).toBe(200);
    expect((await view(first.id)).status).toBe("superseded");
    expect((await post(await view(first.id), "decision", { decision: "accept", name: "X", channel: "phone" })).body.error.code).toBe("QUOTE_OUTDATED");
  });
  test("Annahme setzt die verknüpfte Chance auf gewonnen", async () => {
    const o = (await sales.call("POST", `${O}/Opportunities`, { PartnerID: bakery, Title: "Chance", ExpectedValue: "500" })).body;
    await accepted([item("A")], { OpportunityID: o.ID });
    const won = (await sales.get(`${O}/Opportunities(${o.ID})?$expand=Stage`)).body;
    expect(won).toMatchObject({ Probability: 100, Stage: { Kind: "won" } });
    expect(won.ClosedAt).toBeTruthy();
  });
  test("Ablauf durch den Hintergrunddienst", async () => {
    const d = await sent([item("A")]);
    await sys.owner.query("ALTER TABLE sales_document DISABLE TRIGGER sales_document_guard");
    await sys.owner.query("UPDATE sales_document SET document_date = $2, valid_until = $3 WHERE id = $1", [d.id, addDays(today, -30), addDays(today, -1)]);
    await sys.owner.query("ALTER TABLE sales_document ENABLE TRIGGER sales_document_guard");
    await sys.worker.drain();
    expect((await view(d.id)).status).toBe("expired");
  });
});

describe("Kostenvoranschlag", () => {
  const pdf = async (url: string, by = sales) => {
    const { rawPayload, statusCode } = await by.raw("GET", url);
    expect(statusCode).toBe(200);
    const file = join(tmpdir(), `kv-${randomUUID()}.pdf`);
    writeFileSync(file, rawPayload);
    try { return execFileSync("pdftotext", ["-layout", file, "-"], { encoding: "utf8" }).replace(/\s+/g, " "); } finally { rmSync(file); }
  };
  test("eigene Nummer, eigenes PDF ohne Festpreiszusage, Form fest", async () => {
    const d = await draft([item("Umzug")], { Estimate: true });
    expect(d).toMatchObject({ estimate: true, status: "draft" });
    expect(d.number).toMatch(/^23\d{5}$/);
    expect((await draft([item("Umzug")])).number).toMatch(/^30/);
    expect((await sales.call("PATCH", `${O}/SalesDocuments(${d.id})`, { Estimate: false }, tag(d))).status).toBe(400);
    await expect(sys.owner.query("UPDATE sales_document SET estimate = false WHERE id = $1", [d.id])).rejects.toMatchObject({ code: "NX101" });
    const wrong = await sales.call("POST", `${O}/SalesDocuments`, { PartnerID: bakery, Title: "X", Kind: "order", Estimate: true });
    expect([wrong.status, wrong.body.error.details[0].target]).toEqual([422, "Estimate"]);
    if (hasPdftotext) expect(await pdf(`${R}/sales/documents/${d.id}/preview`)).toMatch(/KOSTENVORANSCHLAG – ENTWURF .*Voraussichtlich gesamt 119,00 €.*Nicht verbindlich/);
    const now = (await post(d, "send")).body.document as Doc;
    expect(now).toMatchObject({ status: "sent", files: [{ kind: "quote", number: d.number }] });
    if (!hasPdftotext) return;
    const text = await pdf(`${R}/sales/files/${now.files[0].id}/pdf`);
    expect(text).toMatch(/kein Festpreis.*wesentliche Überschreitung.*§ 649 BGB/);
    expect(text).not.toMatch(/Dieses Angebot|Gesamtbetrag/);
    const other = await sent([item("Fest")]);
    expect(await pdf(`${R}/sales/files/${other.files[0].id}/pdf`)).not.toMatch(/Kostenvoranschlag|649/);
  });
  test("nur angelegte Artikel: freier Text wird abgelehnt, übernommene freie Positionen sperren den Versand", async () => {
    const d = await draft([item("Umzug"), { kind: "text", name: "Hinweis" }], { Estimate: true });
    const refused = await sales.call("PUT", `${R}/sales/documents/${d.id}/items`, { items: [item("Frei erfunden")] }, tag(d));
    expect([refused.status, refused.body.error.details[0]]).toEqual([422, expect.objectContaining({ code: "ESTIMATE_PRODUCT_REQUIRED", target: "items/0/productId" })]);
    const taken = await view((await post(await draft([item("Freie Arbeit")]), "copy", { estimate: true })).body.id), stopped = await post(taken, "send");
    expect([stopped.status, stopped.body.error.details[0].code]).toEqual([422, "ESTIMATE_PRODUCT_REQUIRED"]);
    const fixed = await sales.call("PUT", `${R}/sales/documents/${taken.id}/items`, { items: [item("Technikerstunde", { productId: hourId })] }, tag(taken));
    expect((await post(fixed.body.document, "send")).status).toBe(200);
  });
  test("Fassung behält die Form, Übernahme als Angebot steht im Belegfluss", async () => {
    const d = await sent([item("A"), item("Wahl", { optional: true })], { Estimate: true });
    const revision = await view((await post(d, "revisions")).body.id);
    expect(revision).toMatchObject({ estimate: true, number: d.number, revision: 2 });
    expect(await view((await post(d, "copy", {})).body.id)).toMatchObject({ estimate: true });
    const fixed = await view((await post(d, "copy", { estimate: false })).body.id);
    expect(fixed).toMatchObject({ estimate: false, status: "draft", netTotal: "100.00", items: [{ name: "A" }, { name: "Wahl", optional: true }] });
    expect(fixed.number).toMatch(/^30/);
    expect((await view(d.id)).status).toBe("sent");
    const flow = (await sales.get(`${R}/document-flow/quote/${fixed.id}`)).body;
    expect(flow.nodes).toMatchObject([{ depth: -1, number: d.number, variant: "estimate" }, { depth: 0, number: fixed.number, variant: null }]);
    // Der Entwurf bleibt löschbar und hinterlässt keinen Eintrag
    expect((await sales.call("DELETE", `${R}/sales/documents/${fixed.id}`, undefined, tag(fixed))).status).toBe(204);
    expect((await sales.get(`${R}/document-flow/quote/${d.id}`)).body.nodes).toHaveLength(1);
  });
  test("Aufwand über der Annahme: Warnung am Auftrag, ein Hinweis, Kunde informiert, im Portal nichts", async () => {
    const q = await accepted([item("Installation", { quantity: "2", unit: "Stunde", unitCode: "HUR", unitPrice: "50" }), item("Festpreis", { unitPrice: "100" })], { Estimate: true, Title: "Umzug mit Mehraufwand" });
    expect(q.overrun).toMatchObject({ accepted: "200.00", current: "200.00", warn: false });
    const made = await view(q.orders[0]!.id, owner);
    expect(made.overrun).toMatchObject({ accepted: "200.00", current: "200.00", excess: "0.00", threshold: 15, warn: false, informed: null });
    const service = (await owner.call("POST", `${R}/sales/documents/${made.id}/service-orders`, { title: "Umzug", items: [{ id: made.items[0]!.id, quantity: "2" }] }, tag(made))).body.id as string;
    const type = (await sys.owner.query("SELECT t.id, t.tenant_id, u.id AS user_id FROM activity_type t JOIN business_partner b ON b.tenant_id = t.tenant_id, app_user u WHERE t.name = 'Installation' AND b.id = $1 AND u.email = 'technik@nordlicht.example'", [bakery])).rows[0];
    const work = async (hours: number) => (await sys.owner.query(
      "INSERT INTO time_entry (tenant_id, user_id, partner_id, order_id, activity_type_id, billable, status, source, day, work_seconds) VALUES ($1,$2,$3,$4,$5,true,'recorded','manual',$6,$7) RETURNING id", [type.tenant_id, type.user_id, bakery, service, type.id, today, hours * 3600])).rows[0].id as string;
    const state = async (id = made.id) => (await view(id, owner)).overrun;
    const check = async () => { await sys.owner.query("UPDATE job SET status = 'done', finished_at = now() - interval '1 hour' WHERE key = 'estimate.check'"); await sys.worker.drain(); };
    const notices = async () => (await sys.owner.query("SELECT u.email, n.data FROM notification n JOIN app_user u ON u.id = n.user_id WHERE n.event = 'estimate_overrun' AND n.data->>'route' = $1", [`sales-orders/${made.id}`])).rows;
    // Weniger als vereinbart: es bleibt bei der Vereinbarung
    const short = await work(0.25);
    expect((await state()).current).toBe("200.00");
    // Vier Stunden statt zwei: der höhere Aufwand ersetzt die geplante Leistung, erfasst wie freigegeben derselbe Betrag
    await work(4);
    const recorded = await state();
    expect(recorded).toMatchObject({ warn: true });
    expect(Number(recorded.current)).toBeGreaterThan(300);
    expect((await state(q.id)).current).toBe(recorded.current);
    await check(); await check();
    const told = await notices();
    expect(told.length).toBeGreaterThan(0);
    expect(new Set(told.map((n) => n.email)).size).toBe(told.length);
    expect(told[0].data).toMatchObject({ title: "Umzug mit Mehraufwand", percent: recorded.percent });
    expect(JSON.stringify(told)).not.toContain(recorded.current);
    expect((await owner.call("POST", `${R}/time-entries/${short}/decision`, { decision: "release" }, { "if-match": "*" })).status).toBe(204);

    const inform = (by: TestClient, headers: Record<string, string> = { "if-match": "*" }) => by.call("POST", `${R}/sales/documents/${made.id}/estimate-overrun/informed`, { note: "Angerufen" }, headers);
    expect([(await inform(technician)).status, (await inform(mara)).status, (await inform(sued)).status, (await inform(sales, {})).status]).toEqual([403, 403, 404, 428]);
    const done = await inform(sales);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.document.overrun).toMatchObject({ warn: false, informed: { note: "Angerufen", by: expect.stringMatching(/\S/) } });
    await check();
    expect(await notices()).toHaveLength(told.length);
    // Deutlich mehr als dem Kunden genannt
    await work(2);
    await check();
    expect([(await state()).warn, (await notices()).length]).toEqual([true, told.length * 2]);
    expect(JSON.stringify((await mara.get(`${R}/portal/quotes/${q.id}`)).body)).not.toContain("overrun");
    // Angebote zum Festpreis kennen das nicht
    const fixed = await accepted([item("Fest")]);
    expect((await view((await post(fixed, "order")).body.id)).overrun).toBeNull();
  });
  test("Kunde sieht die Art, nimmt an und der Auftrag entsteht daraus von selbst", async () => {
    const d = await sent([item("Umzug", { unitCost: "42.42" })], { Estimate: true });
    const waiting = (await mara.get(`${R}/portal/home`)).body.waiting as { id: string; kind: string }[];
    expect(waiting.find((w) => w.id === d.id)).toMatchObject({ kind: "cost_estimate" });
    const seen = (await mara.get(`${R}/portal/quotes/${d.id}`)).body;
    expect(seen).toMatchObject({ estimate: true, decidable: true, gross: "119.00" });
    expect(JSON.stringify(seen)).not.toContain("42.42");
    expect((await voss.get(`${R}/portal/quotes/${d.id}`)).status).toBe(404);
    expect((await mara.call("POST", `${R}/portal/quotes/${d.id}/decision`, { decision: "accept", name: "Mara Lindental", sha256: seen.sha256 })).status).toBe(200);
    await sys.worker.drain();
    expect((await sales.get(`${R}/notifications`)).body.value).toContainEqual(expect.objectContaining({ event: "sales_decision", data: expect.objectContaining({ route: `quotes/${d.id}`, subject: "cost_estimate", accepted: true }) }));
    // Der Auftrag steht schon; ein zweiter ließe sich nur über mehr Menge anlegen
    const { orders } = await view(d.id);
    expect(orders).toHaveLength(1);
    expect(await view(orders[0]!.id)).toMatchObject({ kind: "order", estimate: false, status: "open", quote: { id: d.id, estimate: true } });
    expect((await post(await view(d.id), "order")).status).toBe(409);
  });
});

describe("Kundensicht", () => {
  const portal = (by: TestClient, path = "") => by.get(`${R}/portal/quotes${path}`);
  test("nur eigene versendete Angebote, nie Entwürfe, Kosten, Marge oder Notizen", async () => {
    const hidden = await draft([item("Geheim", { unitCost: "42.42" })], { InternalNote: "nicht verraten" });
    const d = await sent([item("Sichtbar", { unitCost: "42.42", priceSource: "manual" })], { InternalNote: "nicht verraten" });
    const list = (await portal(mara)).body.value;
    expect(list.some((x: { id: string }) => x.id === d.id)).toBe(true);
    expect(list.some((x: { id: string }) => x.id === hidden.id)).toBe(false);
    expect((await portal(mara, `/${hidden.id}`)).status).toBe(404);
    const detail = (await portal(mara, `/${d.id}`)).body;
    expect(detail).toMatchObject({ status: "sent", decidable: true, net: "100.00", tax: "19.00", gross: "119.00", decision: null });
    expect(detail.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(detail.items[0]).sort()).toEqual(["bundle", "description", "discountPercent", "id", "kind", "name", "net", "optional", "quantity", "selected", "unit", "unitPrice"]);
    expect(JSON.stringify(detail)).not.toMatch(/42\.42|verraten|margin|cost|priceSource/i);
    const pdf = await mara.raw("GET", `${R}/portal/quotes/${d.id}/pdf`);
    expect(pdf.headers["content-type"]).toBe("application/pdf");
    // Andere Kunden, anderer Mandant, eigenes Team
    for (const path of [`/${d.id}`, `/${d.id}/pdf`]) expect((await portal(voss, path)).status).toBe(404);
    expect((await portal(voss)).body.value.some((x: { id: string }) => x.id === d.id)).toBe(false);
    expect((await portal(sales)).status).toBe(403);
    expect((await voss.call("POST", `${R}/portal/quotes/${d.id}/decision`, { decision: "accept", name: "X", sha256: detail.sha256 })).status).toBe(404);
  });
  test("interne Wege bleiben Kunden verschlossen", async () => {
    const d = await sent([item("A")]);
    for (const url of [`${R}/sales/documents/${d.id}`, `${R}/sales/documents/${d.id}/preview`, `${R}/sales/files/${d.files[0].id}/pdf`, `${R}/sales/overview`, `${R}/document-flow/quote/${d.id}`, `${R}/partners/${bakery}/communication`])
      expect([url, (await mara.get(url)).status]).toEqual([url, 403]);
    for (const set of ["SalesDocuments", "SalesItems", "Leads", "Opportunities", "Activities", "PipelineStages", "Segments", "PartnerSegments"]) expect([set, (await mara.get(`${O}/${set}`)).body.value]).toEqual([set, []]);
    for (const set of ["PriceLists", "ProductPrices", "PartnerSales", "SalesPeople"]) expect([set, (await mara.get(`${O}/${set}`)).status]).toEqual([set, 403]);
    expect((await mara.call("POST", `${R}/sales/documents/${d.id}/decision`, { decision: "accept", name: "X", channel: "phone" }, { "if-match": "*" })).status).toBe(403);
  });
  test("Annahme hält Name, Auswahl, Fassung und Prüfsumme fest und meldet sie dem Vertrieb", async () => {
    const d = await sent([item("Pflicht"), item("Wahl A", { optional: true, unitPrice: "50" }), item("Wahl B", { optional: true, unitPrice: "70" })]);
    const { sha256, items } = (await portal(mara, `/${d.id}`)).body;
    const decide = (more: object) => mara.call("POST", `${R}/portal/quotes/${d.id}/decision`, { decision: "accept", name: "Mara Lindental", sha256, ...more });
    expect((await decide({ sha256: "0".repeat(64) })).body.error.code).toBe("QUOTE_OUTDATED");
    expect((await decide({ name: "  " })).status).toBe(422);
    expect((await decide({ selectedItemIds: [items[0].id] })).status).toBe(422);
    const results = await Promise.all([decide({ selectedItemIds: [items[2].id], note: "Bitte im Januar" }), decide({ selectedItemIds: [items[2].id] }), decide({ decision: "reject" })]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    const { rows: [row] } = await sys.owner.query("SELECT * FROM quote_decision WHERE document_id = $1", [d.id]);
    expect(row).toMatchObject({ name: "Mara Lindental", revision: 1, sha256, channel: "portal", created_by_name: "Mara Lindental" });
    if (row.decision === "accept") {
      expect(row.net_total).toBe("170.00");
      expect((await portal(mara, `/${d.id}`)).body).toMatchObject({ status: "accepted", net: "170.00", decidable: false, items: [{ selected: false }, { selected: false }, { selected: true }] });
    }
    await sys.worker.drain();
    expect((await sales.get(`${R}/notifications`)).body.value).toContainEqual(expect.objectContaining({ event: "sales_decision", data: expect.objectContaining({ route: `quotes/${d.id}` }) }));
    await expect(sys.owner.query("DELETE FROM quote_decision")).rejects.toThrow(/append-only/);
  });
  test("Summen zur Auswahl sind auf den Cent die der Annahme und verraten keine Kosten", async () => {
    const d = await sent([item("Pflicht", { quantity: "3", unitPrice: "33.333", unitCost: "42.42" }), item("Wahl A", { optional: true, unitPrice: "19.99", discountPercent: "7.5" }), item("Wahl B", { optional: true, unitPrice: "0.05" })], { DiscountPercent: "2.5" });
    const totals = (ids: string[], by = mara) => by.call("POST", `${R}/portal/quotes/${d.id}/totals`, { selectedItemIds: ids });
    const { items, sha256, gross } = (await portal(mara, `/${d.id}`)).body;
    expect((await totals([])).body.gross).toBe(gross);
    const chosen = (await totals([items[1].id, items[2].id])).body;
    // 100,00 + 18,49 + 0,05 = 118,54; 2,5 % Rabatt = 2,96; 19 % aus 115,58 = 21,96
    expect(chosen).toMatchObject({ subtotal: "118.54", discount: "2.96", net: "115.58", tax: "21.96", gross: "137.54", optionalNet: "0.00" });
    expect(Object.keys(chosen).sort()).toEqual(["discount", "gross", "net", "optionalNet", "subtotal", "tax", "taxes"]);
    expect((await totals([items[0].id])).status).toBe(422);
    expect((await totals([bakery])).status).toBe(422);
    expect((await totals([], voss)).status).toBe(404);
    expect((await totals([], sales)).status).toBe(403);
    expect((await portal(mara, `/${d.id}`)).body).toMatchObject({ status: "sent", gross, items: [{ selected: false }, { selected: false }, { selected: false }] });
    expect((await mara.call("POST", `${R}/portal/quotes/${d.id}/decision`, { decision: "accept", name: "Mara", sha256, selectedItemIds: [items[1].id, items[2].id] })).status).toBe(200);
    expect((await portal(mara, `/${d.id}`)).body).toMatchObject({ net: chosen.net, tax: chosen.tax, gross: chosen.gross });
  });
  test("nach Ablauf nimmt das Portal nichts mehr an", async () => {
    const d = await sent([item("A")]);
    await sys.owner.query("ALTER TABLE sales_document DISABLE TRIGGER sales_document_guard");
    await sys.owner.query("UPDATE sales_document SET document_date = $2, valid_until = $3 WHERE id = $1", [d.id, addDays(today, -30), addDays(today, -1)]);
    await sys.owner.query("ALTER TABLE sales_document ENABLE TRIGGER sales_document_guard");
    const seen = (await portal(mara, `/${d.id}`)).body;
    expect(seen).toMatchObject({ status: "expired", decidable: false });
    expect((await mara.call("POST", `${R}/portal/quotes/${d.id}/decision`, { decision: "accept", name: "Mara", sha256: seen.sha256 })).body.error.code).toBe("QUOTE_EXPIRED");
  });
});

describe("Kundenauftrag", () => {
  test("Teilmengen ohne Überbeauftragung, auch gleichzeitig; Storno gibt die Menge frei", async () => {
    const q = await accepted([item("Stunden", { quantity: "10" })]);
    const part = (quantity: string) => sales.call("POST", `${R}/sales/documents/${q.id}/order`, { items: [{ id: q.items[0]!.id, quantity }] }, { "if-match": "*" });
    const results = await Promise.all([part("4"), part("4"), part("4")]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 409]);
    expect(results.find((r) => r.status === 409)!.body.error.code).toBe("SALES_QUANTITY");
    expect((await part("2.001")).status).toBe(409);
    const first = await view(results.find((r) => r.status === 200)!.body.id);
    expect(first).toMatchObject({ kind: "order", status: "open", netTotal: "400.00", quote: { id: q.id } });
    expect((await post(first, "status", { status: "cancelled" })).status).toBe(422);
    expect((await post(first, "status", { status: "cancelled", reason: "Doppelt" })).status).toBe(200);
    expect((await part("6")).status).toBe(200);
    expect((await view(q.id)).items[0]).toMatchObject({ ordered: "10.000", openOrder: "0.000" });
    // Auch am Dienst vorbei hält die Datenbank
    await expect(sys.owner.query("INSERT INTO document_flow (tenant_id, from_type, from_id, from_item_id, to_type, to_id, quantity) SELECT tenant_id, 'quote', document_id, id, 'order', gen_random_uuid(), 1 FROM sales_item WHERE id = $1", [q.items[0]!.id])).rejects.toMatchObject({ code: "NX102" });
  });
  test("nicht gewählte optionale Positionen werden nicht beauftragt", async () => {
    const q = await accepted([item("A"), item("B", { optional: true })]);
    expect((await post(q, "order", { items: [{ id: q.items[1]!.id, quantity: "1" }] })).body.error.code).toBe("REFERENCE_INVALID");
    const { id } = (await post(q, "order")).body;
    expect((await view(id)).items.map((i) => i.name)).toEqual(["A"]);
  });
  test("Übergabe nach Prozent: Teile und Schluss ergeben den Betrag, gleichzeitig nie über 100 %", async () => {
    const o = await order([item("Festpreis", { unitPrice: "333.33", unitCost: "200" })], { DiscountPercent: "3" });
    const share = (percent: string) => sales.call("POST", `${R}/sales/documents/${o.id}/transfers`, { items: [{ id: o.items[0]!.id, percent }], serviceFrom: today, serviceTo: today }, { "if-match": "*" });
    const results = await Promise.all([share("40"), share("40"), share("40")]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 409]);
    expect((await share("20.01")).body.error.code).toBe("SALES_QUANTITY");
    const mixed = await sales.call("POST", `${R}/sales/documents/${o.id}/transfers`, { items: [{ id: o.items[0]!.id, quantity: "1" }], serviceFrom: today, serviceTo: today }, { "if-match": "*" });
    expect(mixed.body.error.code).toBe("SALES_QUANTITY");
    expect((await share("20")).status).toBe(200);
    const { rows } = await sys.owner.query("SELECT name, quantity, unit_code, net_amount, cost_amount, status, reference_id FROM billable_item WHERE source_type = 'sales_item' AND source_id = $1 ORDER BY created_at", [o.items[0]!.id]);
    expect(add("0", ...rows.map((r) => r.net_amount))).toBe("323.33");
    expect(add("0", ...rows.map((r) => r.cost_amount))).toBe("200.00");
    expect(rows[2]).toMatchObject({ name: "Festpreis – Schlussanteil 20 %", unit_code: "LS", reference_id: o.id });
    await expect(sys.owner.query("INSERT INTO sales_transfer (tenant_id, partner_id, document_id, item_id, percent, net_amount, service_from, service_to) SELECT tenant_id, partner_id, document_id, id, 1, 1, now(), now() FROM sales_item WHERE id = $1", [o.items[0]!.id])).rejects.toMatchObject({ code: "NX102" });
  });
  test("Übergabe nach Menge, Rücknahme, Schlussübergabe und Abschluss", async () => {
    const o = await order([item("Stunden", { quantity: "8", unitPrice: "98", productId: hourId }), item("Festpreis", { unitPrice: "500" })]);
    const run = async (body: object, by = sales) => by.call("POST", `${R}/sales/documents/${o.id}/transfers`, { serviceFrom: today, serviceTo: today, ...body }, tag(await view(o.id)));
    expect((await run({ items: [{ id: o.items[0]!.id, quantity: "3" }] }, accounting)).status).toBe(200);
    expect((await run({ items: [{ id: o.items[0]!.id, quantity: "5.001" }] })).body.error.code).toBe("SALES_QUANTITY");
    expect((await run({ items: [{ id: o.items[0]!.id, quantity: "1" }], serviceTo: addDays(today, -1) })).status).toBe(422);
    const now = await view(o.id);
    expect(now.items[0]).toMatchObject({ billedQuantity: "3.000", openBilling: "5.000" });
    // Menge und Preis bereits abgerechneter Positionen stehen fest
    const change = (more: object) => sales.call("PUT", `${R}/sales/documents/${o.id}/items`, { items: [{ ...item("Stunden", { quantity: "8", unitPrice: "98", productId: hourId }), id: o.items[0]!.id, ...more }, { ...item("Festpreis", { unitPrice: "500" }), id: o.items[1]!.id }] }, tag(now));
    expect((await change({ quantity: "2" })).body.error.code).toBe("SALES_QUANTITY");
    expect((await change({ unitPrice: "99" })).body.error.code).toBe("SALES_LOCKED");
    const withdraw = async (id: string) => sales.call("POST", `${R}/sales/transfers/${id}/withdraw`, undefined, tag(await view(o.id)));
    const transferId = now.transfers[0].id;
    await sys.owner.query("UPDATE billable_item b SET status = 'drafted' FROM sales_transfer t WHERE t.billable_id = b.id AND t.id = $1", [transferId]);
    expect((await withdraw(transferId)).body.error.code).toBe("STATE_INVALID");
    await sys.owner.query("UPDATE billable_item b SET status = 'open' FROM sales_transfer t WHERE t.billable_id = b.id AND t.id = $1", [transferId]);
    expect((await withdraw(transferId)).status).toBe(204);
    expect((await view(o.id)).items[0]).toMatchObject({ billedQuantity: "0", openBilling: "8.000" });
    expect((await post(await view(o.id), "status", { status: "completed" })).body.error.code).toBe("SALES_OPEN_ITEMS");
    expect((await run({ rest: true })).status).toBe(200);
    expect((await run({ rest: true })).body.error.code).toBe("SALES_QUANTITY");
    expect((await post(await view(o.id), "status", { status: "cancelled", reason: "x" })).body.error.code).toBe("TRANSITION_INVALID");
    expect((await post(await view(o.id), "status", { status: "completed" })).status).toBe(200);
    expect((await run({ rest: true })).body.error.code).toBe("SALES_LOCKED");
    expect((await sys.owner.query("SELECT sum(net_amount) AS n FROM billable_item WHERE reference_id = $1 AND status = 'open'", [o.id])).rows[0].n).toBe("1284.00");
  });
  test("Lagerartikel gehen nie aus dem Vertrieb in die Abrechnung", async () => {
    const o = await order([item("Notebook", { productId: notebookId }), item("Einrichtung")]);
    const run = (body: object) => sales.call("POST", `${R}/sales/documents/${o.id}/transfers`, { serviceFrom: today, serviceTo: today, ...body }, { "if-match": "*" });
    expect((await run({ items: [{ id: o.items[0]!.id, quantity: "1" }] })).body.error.code).toBe("SALES_STOCKED");
    expect((await run({ rest: true })).body.transferIds).toHaveLength(1);
    await expect(sys.owner.query("INSERT INTO sales_transfer (tenant_id, partner_id, document_id, item_id, quantity, net_amount, service_from, service_to) SELECT tenant_id, partner_id, document_id, id, 1, 1, now(), now() FROM sales_item WHERE id = $1", [o.items[0]!.id])).rejects.toMatchObject({ code: "NX104" });
  });
  test("Serviceauftrag aus Positionen verlangt order.write und überschreitet die Menge nicht", async () => {
    const o = await order([item("Montage", { quantity: "6", unit: "Stunde", unitCode: "HUR" })]);
    const plan = (quantity: string, by = owner) => by.call("POST", `${R}/sales/documents/${o.id}/service-orders`, { title: "Montage vor Ort", items: [{ id: o.items[0]!.id, quantity }] }, { "if-match": "*" });
    expect((await plan("1", sales)).status).toBe(403);
    expect((await plan("1", technician)).status).toBe(403);
    const created = await plan("4");
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect((await owner.get(`${O}/ServiceOrders(${created.body.id})`)).body).toMatchObject({ PlannedMinutes: 240, Description: "4 Stunde Montage", PartnerID: bakery });
    expect((await plan("2.5")).body.error.code).toBe("SALES_QUANTITY");
    expect((await view(o.id)).items[0]).toMatchObject({ scheduled: "4.000", openSchedule: "2.000" });
    const flow = (await owner.get(`${R}/document-flow/order/${o.id}`)).body;
    expect(flow.nodes.map((n: { type: string; depth: number }) => [n.type, n.depth])).toEqual([["order", 0], ["service_order", 1]]);
  });
});

describe("Belegfluss", () => {
  test("Lead, Chance und Angebot hängen zusammen, ohne dass etwas doppelt gespeichert ist", async () => {
    const lead = (await sales.call("POST", `${O}/Leads`, { Company: "Kette GmbH", Need: "Neue Telefonanlage" })).body;
    const done = (await sales.call("POST", `${R}/sales/leads/${lead.ID}/convert`, { partnerId: bakery, opportunity: { title: "Telefonanlage" } }, { "if-match": lead["@odata.etag"] })).body;
    const d = await draft([item("Anlage")], { OpportunityID: done.opportunityId });
    const nodes = async (type: string, id: string) => (await sales.get(`${R}/document-flow/${type}/${id}`)).body.nodes.map((n: { type: string; depth: number; route: string }) => [n.type, n.depth, n.route]);
    const chain = [["lead", `leads/${lead.ID}`], ["opportunity", `opportunities/${done.opportunityId}`], ["quote", `quotes/${d.id}`]];
    expect(await nodes("lead", lead.ID)).toEqual(chain.map(([type, route], i) => [type, i, route]));
    expect(await nodes("quote", d.id)).toEqual(chain.map(([type, route], i) => [type, i - 2, route]));
    expect((await technician.get(`${R}/document-flow/opportunity/${done.opportunityId}`)).status).toBe(403);
  });
  test("Offene Vorgänge eines Kunden: je Art nach Leserecht, Erledigtes fehlt", async () => {
    const mine = await draft([item("Offen")]), gone = await draft([item("Weg")]);
    expect((await sales.call("DELETE", `${R}/sales/documents/${gone.id}`, undefined, tag(gone))).status).toBe(204);
    const all = (await owner.get(`${R}/partners/${bakery}/open-processes`)).body as { value: { type: string; id: string; route: string }[]; counts: Record<string, number> };
    expect(all.value.find((x) => x.id === mine.id)).toMatchObject({ type: "quote", route: `quotes/${mine.id}` });
    expect(all.value.some((x) => x.id === gone.id)).toBe(false);
    for (const [type, n] of Object.entries(all.counts)) expect(all.value.filter((x) => x.type === type)).toHaveLength(Math.min(n, 10));
    const seen = (await technician.get(`${R}/partners/${bakery}/open-processes`)).body;
    expect(Object.keys(seen.counts).filter((x) => ["quote", "order", "opportunity", "invoice"].includes(x))).toEqual([]);
    expect((await mara.get(`${R}/partners/${bakery}/open-processes`)).status).toBe(403);
    expect((await sued.get(`${R}/partners/${bakery}/open-processes`)).status).toBe(404);
  });
  test("Vorgänger und Nachfolger mit Mengen; ohne Leserecht bleibt nur die Art", async () => {
    const seeded = (await owner.get(`${O}/SalesDocuments?$filter=Kind eq 'order' and startswith(Title,'Wartung')`)).body.value[0];
    const flow = (await owner.get(`${R}/document-flow/order/${seeded.ID}`)).body;
    expect(flow.nodes[0]).toMatchObject({ type: "quote", depth: -1, readable: true, route: expect.stringMatching(/^quotes\//) });
    expect(flow.edges[0].items).toHaveLength(4);
    // Dispositionsrolle ohne sales.read simuliert die Technik
    expect((await technician.get(`${R}/document-flow/order/${seeded.ID}`)).status).toBe(403);
    const o = await order([item("Montage")]);
    const service = (await owner.call("POST", `${R}/sales/documents/${o.id}/service-orders`, { title: "M", items: [{ id: o.items[0]!.id, quantity: "1" }] }, { "if-match": "*" })).body.id;
    const seen = (await technician.get(`${R}/document-flow/service_order/${service}`)).body;
    expect(seen.nodes[0]).toMatchObject({ type: "order", readable: false, id: null, number: "", title: "", route: null });
    expect(JSON.stringify(seen)).not.toContain(o.id);
    expect(seen.edges[0].items).toEqual([]);
    // Ein Verweis auf einen Beleg, den es nicht gibt, ist keine fehlende Berechtigung: Er erscheint nicht
    await sys.owner.query("INSERT INTO document_flow (tenant_id, from_type, from_id, to_type, to_id) SELECT tenant_id, 'service_order', gen_random_uuid(), 'service_order', id FROM service_order WHERE id = $1", [service]);
    expect((await technician.get(`${R}/document-flow/service_order/${service}`)).body.nodes.map((x: { type: string }) => x.type)).toEqual(["order", "service_order"]);
    expect((await owner.get(`${R}/document-flow/unbekannt/${o.id}`)).status).toBe(404);
    expect((await sued.get(`${R}/document-flow/order/${o.id}`)).status).toBe(404);
  });
});

describe("CRM", () => {
  test("Phase bestimmt die Wahrscheinlichkeit; verloren braucht einen Grund", async () => {
    const stages = (await sales.get(`${O}/PipelineStages`)).body.value;
    const of = (name: string) => stages.find((s: { Name: string }) => s.Name === name).ID;
    const o = (await sales.call("POST", `${O}/Opportunities`, { PartnerID: office, Title: "Test", ExpectedValue: "1000.50" })).body;
    expect(o).toMatchObject({ Probability: 10, ClosedAt: null });
    const move = (body: object) => sales.call("PATCH", `${O}/Opportunities(${o.ID})`, body, { "if-match": "*" });
    expect((await move({ StageID: of("Angebot") })).body.Probability).toBe(50);
    expect((await move({ StageID: of("Verhandlung"), Probability: 60 })).body.Probability).toBe(60);
    expect((await move({ StageID: of("Verloren") })).body.error.details[0]).toMatchObject({ target: "LostReason", code: "REQUIRED" });
    expect((await move({ StageID: of("Verloren"), LostReason: "price" })).body).toMatchObject({ Probability: 0, LostReason: "price" });
    expect((await move({ StageID: of("Neu") })).body).toMatchObject({ LostReason: null, ClosedAt: null });
    expect((await accounting.call("PATCH", `${O}/Opportunities(${o.ID})`, { Title: "x" }, { "if-match": "*" })).status).toBe(403);
    expect((await sales.call("DELETE", `${O}/PipelineStages(${of("Neu")})`, undefined, { "if-match": "*" })).body.error.code).toBe("IN_USE");
  });
  test("Lead wird einmalig zu Partner, Ansprechpartner und Chance; Aktivitäten wandern mit", async () => {
    const lead = (await sales.call("POST", `${O}/Leads`, { Company: "Optik Fernblick", FirstName: "Ida", LastName: "Sturm", Email: "ida@fernblick.example", City: "Kiel", Source: "phone", ExpectedValue: "3000" })).body;
    await sales.call("POST", `${O}/Activities`, { LeadID: lead.ID, Kind: "call", Subject: "Erstkontakt" });
    const convert = (body: object) => sales.call("POST", `${R}/sales/leads/${lead.ID}/convert`, body, { "if-match": "*" });
    const both = await Promise.all([convert({ opportunity: { title: "Kassensystem" } }), convert({ opportunity: { title: "Kassensystem" } })]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const { partnerId, opportunityId, contactId } = both.find((r) => r.status === 200)!.body;
    expect((await sales.get(`${O}/BusinessPartners(${partnerId})?$expand=Contacts,Sites,Activities`)).body).toMatchObject({ Name: "Optik Fernblick", IsProspect: true, Contacts: [{ ID: contactId, LastName: "Sturm" }], Sites: [{ City: "Kiel" }], Activities: [{ Subject: "Erstkontakt", OpportunityID: opportunityId }] });
    expect((await sales.get(`${O}/Opportunities(${opportunityId})`)).body).toMatchObject({ ExpectedValue: 3000, Source: "phone" });
    expect((await sales.call("PATCH", `${O}/Leads(${lead.ID})`, { Company: "X" }, { "if-match": "*" })).status).toBe(409);
    expect((await sales.get(`${R}/partners/${partnerId}/communication`)).body.value).toContainEqual(expect.objectContaining({ source: "activity", title: "Erstkontakt" }));
  });
  test("Wiedervorlage erinnert genau einmal, nach Verschieben erneut", async () => {
    const a = (await sales.call("POST", `${O}/Activities`, { PartnerID: office, Kind: "task", Subject: "Nachfassen Test", DueAt: new Date(Date.now() - 60_000).toISOString() })).body;
    const notices = async () => (await sales.get(`${R}/notifications`)).body.value.filter((n: { data: { title: string } }) => n.data.title === "Nachfassen Test").length;
    await sys.worker.drain(); await sys.worker.drain();
    expect(await notices()).toBe(1);
    expect((await sales.call("PATCH", `${O}/Activities(${a.ID})`, { DueAt: new Date(Date.now() - 1000).toISOString() }, { "if-match": a["@odata.etag"] })).status).toBe(200); // Stand von vor der Erinnerung: Sie zählt nicht als Änderung
    await sys.worker.drain();
    expect(await notices()).toBe(2);
  });
  test("Kennzahlen: Beträge nur mit sales.internal; Kunden und Technik ausgeschlossen", async () => {
    const full = (await sales.get(`${R}/sales/overview`)).body;
    expect(full.pipeline.value).toMatch(/^\d+\.\d\d$/);
    expect(full.waiting.length).toBeGreaterThan(0);
    expect((await technician.get(`${R}/sales/overview`)).status).toBe(403);
    await sys.owner.query("UPDATE role SET permissions = array_remove(permissions, 'sales.internal') WHERE key = 'accounting'");
    const other = await sys.login("buchhaltung@nordlicht.example");
    expect((await other.get(`${R}/sales/overview`)).body.pipeline.value).toBeNull();
    const d = (await other.get(`${O}/SalesDocuments?$filter=Status eq 'accepted'&$top=1`)).body.value[0];
    const seen = await view(d.ID, other);
    expect(seen.totals).not.toHaveProperty("margin");
    expect(seen).not.toHaveProperty("internalNote");
    expect(seen.items[0]).not.toHaveProperty("unitCost");
  });
});

test("Mandantentrennung: fremde Belege, Chancen und Artikel sind unerreichbar", async () => {
  const d = await sent([item("A")]);
  expect((await sued.get(`${R}/sales/documents/${d.id}`)).status).toBe(404);
  expect((await sued.get(`${R}/sales/files/${d.files[0].id}/pdf`)).status).toBe(404);
  expect((await sued.call("POST", `${R}/sales/documents/${d.id}/revisions`, {}, { "if-match": "*" })).status).toBe(404);
  expect((await sued.get(`${R}/sales/products/${hourId}/lines`)).status).toBe(404);
  expect((await sued.call("POST", `${O}/SalesDocuments`, { PartnerID: bakery, Title: "Fremd" })).body.error.code).toBe("REFERENCE_INVALID");
  for (const set of ["Products", "SalesDocuments", "SalesItems", "Leads", "Opportunities", "Activities", "PriceLists", "ProductPrices"]) expect([set, (await sued.get(`${O}/${set}`)).body.value]).toEqual([set, []]);
  const own = (await sued.call("POST", `${O}/Products`, { Name: "Eigener Artikel" })).body;
  const mine = await draft([]);
  expect((await sales.call("PUT", `${R}/sales/documents/${mine.id}/items`, { items: [item("Fremd", { productId: own.ID })] }, tag(mine))).status).toBe(404);
});
