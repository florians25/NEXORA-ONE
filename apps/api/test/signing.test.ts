import { createHash, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, TestClient, type TestSystem } from "./harness.ts";

// Unterschrift per Link, vor Ort und im Portal; dazu RMA-Begleitschein und Leihschein
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const R = "/api/v1", O = "/odata/v4", any = { "if-match": "*" };
let sys: TestSystem, sales: TestClient, tech: TestClient, mara: TestClient, sued: TestClient, guest: TestClient, bakery: string, supplier: string;

beforeAll(async () => {
  sys = await startTestSystem();
  [sales, tech, mara, sued] = await Promise.all(["vertrieb@nordlicht.example", "technik@nordlicht.example", "mara@lindental.example", "inhaber@suedwind.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient];
  guest = new TestClient(sys.app, "");
  const id = async (sql: string) => (await sys.owner.query(sql)).rows[0].id as string;
  bakery = await id("SELECT id FROM business_partner WHERE name = 'Bäckerei Lindental GmbH'");
  supplier = await id("SELECT id FROM business_partner WHERE is_supplier AND name = 'Alpen Distribution GmbH'");
}, 60_000);
afterAll(() => sys?.stop());

/** Strichzeichnung als PNG, 600 × 200 Punkte */
function drawing(): string {
  const [w, h] = [600, 200], raw = Buffer.alloc((w + 1) * h, 255);
  for (let y = 0; y < h; y++) raw[y * (w + 1)] = 0;
  for (let x = 40; x < 560; x++) for (let d = -3; d <= 3; d++) raw[Math.round(100 + 60 * Math.sin(x / 25) * (1 - x / 700) + d) * (w + 1) + x + 1] = 20;
  const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4); return out; };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}
const signature = drawing();
const ok = async (r: Promise<{ status: number; body: Json }>, status = 200): Promise<Json> => { const x = await r; expect(x.status, JSON.stringify(x.body)).toBe(status); return x.body; };
const code = async (r: Promise<{ status: number; body: Json }>) => { const x = await r; return [x.status, x.body?.error?.code]; };
const post = (by: TestClient, path: string, body: object = {}) => by.call("POST", `${R}/${path}`, body, any);
const tokenOf = (link: { url: string }) => link.url.split("/sign/")[1]!;
const pages = async (file: Buffer) => (await PDFDocument.load(file)).getPageCount();
const pdf = async (by: TestClient, path: string) => { const x = await by.raw("GET", `${R}/${path}`); expect(x.statusCode, x.payload.slice(0, 200)).toBe(200); expect(x.rawPayload.subarray(0, 5).toString()).toBe("%PDF-"); if (process.env.SIGN_DUMP) writeFileSync(`${process.env.SIGN_DUMP}/${path.replaceAll("/", "_").replace(/[0-9a-f-]{36}/, "")}.pdf`, x.rawPayload); return x.rawPayload; };

async function repair(): Promise<string> {
  const { id } = await ok(post(tech, "repairs", { partnerId: bakery, deviceName: "Notebook Büro", serialNumber: "SN-77", symptom: "Startet nicht", accessories: "Netzteil", condition: "gut", backupDuty: "customer", accessDuty: "customer_present", billing: "effort", receive: true }), 201);
  await ok(post(tech, `repairs/${id}/status`, { status: "diagnosis" }));
  await ok(tech.call("PATCH", `${R}/repairs/${id}`, { diagnosis: "Netzteil defekt" }, any));
  return id;
}
async function estimate() {
  const order = await repair();
  const { id } = await ok(post(tech, `repairs/${order}/estimates`, { items: [{ productId: (await sys.owner.query("SELECT id FROM product WHERE name = 'Hauptplatine Kassenterminal K3'")).rows[0].id, quantity: "1", unitPrice: "80" }] }), 201);
  const view = async () => (await ok(tech.get(`${R}/repairs/${order}`))) as Json;
  return { order, id: id as string, view, sha256: (await view()).estimates[0].sha256 as string };
}
async function quote(estimated = false) {
  const q = await ok(sales.call("POST", `${O}/SalesDocuments`, { PartnerID: bakery, Title: "Neues Netz", Estimate: estimated }), 201);
  const productId = estimated ? (await sys.owner.query("SELECT p.id FROM product p JOIN business_partner b ON b.tenant_id = p.tenant_id WHERE b.id = $1 AND p.name = 'Werkstattarbeit'", [bakery])).rows[0].id : null;
  const saved = (await ok(sales.call("PUT", `${R}/sales/documents/${q.ID}/items`, { items: [{ kind: "item", productId, name: "Switch", quantity: "1", unitPrice: "300" }, { kind: "item", productId, name: "Montage am Abend", quantity: "1", unitPrice: "50", optional: true }] }, { "if-match": q["@odata.etag"] }))).document;
  await ok(sales.call("POST", `${R}/sales/documents/${q.ID}/send`, {}, { "if-match": `W/"${saved.version}"` }));
  return { id: q.ID as string, view: async () => ok(sales.get(`${R}/sales/documents/${q.ID}`)) as Promise<Json> };
}
async function asConsumer(step: () => Promise<void>) {
  const tenant = (await sys.owner.query("SELECT tenant_id FROM business_partner WHERE id = $1", [bakery])).rows[0].tenant_id;
  await sys.owner.query("INSERT INTO partner_finance (tenant_id, partner_id, business) VALUES ($1, $2, false) ON CONFLICT (tenant_id, partner_id) DO UPDATE SET business = false", [tenant, bakery]);
  try { await step(); } finally { await sys.owner.query("UPDATE partner_finance SET business = NULL WHERE partner_id = $1", [bakery]); }
}

describe("Persönlicher Link", () => {
  test("Kostenvoranschlag ohne Anmeldung ansehen, unterschreiben und die unterschriebene Fassung abrufen", async () => {
    const e = await estimate();
    const link = await ok(post(tech, `repair-estimates/${e.id}/signature-request`, { name: "Mara Lindental", email: "mara@lindental.example" }), 201), token = tokenOf(link);
    expect(link).toMatchObject({ mailed: false, url: expect.stringMatching(/\/portal\/#\/sign\/[\w-]{43}$/) });
    const { rows } = await sys.owner.query("SELECT token_hash FROM signature_request WHERE id = $1", [link.id]);
    expect(rows[0].token_hash).toBe(createHash("sha256").update(token).digest("hex"));
    // Im Protokoll steht weder Link noch dessen Prüfsumme
    expect((await sys.owner.query("SELECT count(*)::int AS n FROM audit_event WHERE changes::text LIKE $1", [`%${rows[0].token_hash}%`])).rows[0].n).toBe(0);

    const seen = await ok(post(guest, "sign/open", { token }));
    expect(seen).toMatchObject({ state: "open", name: "Mara Lindental", document: "Kostenvoranschlag", net: "80.00", gross: "95.20", sha256: e.sha256, items: [{ name: "Hauptplatine Kassenterminal K3", optional: false }] });
    expect((await e.view()).estimates[0].signature.request).toMatchObject({ status: "open", openedAt: expect.any(String) });
    const original = await guest.raw("POST", `${R}/sign/document`, { payload: { token } });
    expect(createHash("sha256").update(original.rawPayload).digest("hex")).toBe(e.sha256);

    const send = (more: object = {}) => post(guest, "sign/decision", { token, decision: "accept", name: "Mara Lindental", sha256: e.sha256, signature, ...more });
    expect(await code(send({ signature: undefined }))).toEqual([422, "VALIDATION"]);
    expect(await code(send({ signature: Buffer.from("kein Bild").toString("base64") }))).toEqual([422, "VALIDATION"]);
    expect(await code(send({ signature: Buffer.from(signature, "base64").subarray(0, 60).toString("base64") }))).toEqual([422, "VALIDATION"]);
    expect(await code(send({ name: "  " }))).toEqual([422, "VALIDATION"]);
    expect(await code(send({ sha256: "0".repeat(64) }))).toEqual([409, "ESTIMATE_OUTDATED"]);
    expect(await ok(send())).toEqual({ status: "signed" });
    expect(await code(send())).toEqual([409, "STATE_INVALID"]);

    const after = await e.view();
    expect(after.estimates[0]).toMatchObject({ status: "accepted", decidedBy: "Mara Lindental", channel: "link", signature: { request: { status: "signed" }, signed: { name: "Mara Lindental", channel: "link" } } });
    // Das Teil aus dem Voranschlag ist mit der Zusage eingeplant
    expect(after).toMatchObject({ status: "parts", parts: [{ name: "Hauptplatine Kassenterminal K3", quantity: "1.000" }] });
    const signed = await pdf(tech, `repair-estimates/${e.id}/signed.pdf`);
    expect(await pages(signed)).toBe((await pages(original.rawPayload)) + 1);
    expect((await guest.raw("POST", `${R}/sign/document`, { payload: { token } })).rawPayload.equals(signed)).toBe(true);
    // Das ursprüngliche PDF bleibt unverändert
    expect(createHash("sha256").update(await pdf(tech, `repair-estimates/${e.id}/pdf`)).digest("hex")).toBe(e.sha256);
    await expect(sys.owner.query("DELETE FROM signature_proof")).rejects.toThrow(/append-only/);
    expect((await sys.owner.query("SELECT count(*)::int AS n FROM job WHERE kind = 'repair.decision' AND key = $1", [`repair.decision:${e.id}`])).rows[0].n).toBe(1);
    expect(await pages(await pdf(mara, `portal/repair-estimates/${e.id}/signed.pdf`))).toBeGreaterThan(1);
    expect((await sued.get(`${R}/repair-estimates/${e.id}/signed.pdf`)).status).toBe(404);
  });

  test("Neuer Link ersetzt den alten; zurückgezogene, falsche und abgelaufene Links öffnen nichts", async () => {
    const q = await quote(), make = async () => tokenOf(await ok(post(sales, `sales/documents/${q.id}/signature-request`), 201));
    const first = await make(), second = await make();
    expect(await code(post(guest, "sign/open", { token: first }))).toEqual([404, "LINK_INVALID"]);
    expect(await code(post(guest, "sign/open", { token: "x".repeat(43) }))).toEqual([404, "LINK_INVALID"]);
    expect((await ok(post(guest, "sign/open", { token: second }))).state).toBe("open");
    const { files: [file] } = await q.view(), accept = { token: second, decision: "accept", name: "Mara", signature, sha256: file.sha256 };
    await sys.owner.query("UPDATE signature_request SET expires_at = now() - interval '1 minute' WHERE quote_id = $1 AND status = 'open'", [q.id]);
    expect((await ok(post(guest, "sign/open", { token: second }))).state).toBe("expired");
    expect(await code(post(guest, "sign/decision", accept))).toEqual([409, "QUOTE_EXPIRED"]);
    await sys.owner.query("UPDATE signature_request SET expires_at = now() - interval '31 days' WHERE quote_id = $1 AND status = 'open'", [q.id]);
    expect(await code(post(guest, "sign/open", { token: second }))).toEqual([404, "LINK_INVALID"]);
    const third = await make();
    await ok(post(sales, `sales/documents/${q.id}/signature-request/withdraw`));
    expect(await code(post(guest, "sign/decision", { ...accept, token: third }))).toEqual([404, "LINK_INVALID"]);
    expect((await q.view()).status).toBe("sent");
  });

  test("Kostenvoranschlag im Vertrieb mit Option; Ablehnung ohne Unterschrift", async () => {
    const q = await quote(true), token = tokenOf(await ok(post(sales, `sales/documents/${q.id}/signature-request`), 201)), seen = await ok(post(guest, "sign/open", { token })), option = seen.items.find((i: Json) => i.optional).id;
    expect(seen).toMatchObject({ document: "Kostenvoranschlag", net: "300.00" });
    expect(await ok(post(guest, "sign/total", { token, selectedItemIds: [option] }))).toEqual({ net: "350.00", tax: "66.50", gross: "416.50" });
    await ok(post(guest, "sign/decision", { token, decision: "accept", name: "Jörg Łukasz", signature, sha256: seen.sha256, selectedItemIds: [option] }));
    expect(await q.view()).toMatchObject({ status: "accepted", netTotal: "350.00", decision: { channel: "link", name: "Jörg Łukasz" }, signature: { signed: { channel: "link" } } });
    expect(await pages(await pdf(sales, `sales/documents/${q.id}/signed.pdf`))).toBe(2);

    const other = await quote(), no = tokenOf(await ok(post(sales, `sales/documents/${other.id}/signature-request`), 201)), sha256 = (await other.view()).files[0].sha256;
    expect(await ok(post(guest, "sign/decision", { token: no, decision: "reject", name: "Mara", note: "zu teuer", sha256 }))).toEqual({ status: "declined" });
    expect((await ok(post(guest, "sign/open", { token: no }))).state).toBe("declined");
    expect(await other.view()).toMatchObject({ status: "rejected", signature: { request: { status: "declined" }, signed: null } });
  });

  test("Rechte, Mandant und Verbraucher", async () => {
    const e = await estimate(), q = await quote();
    expect((await post(mara, `repair-estimates/${e.id}/signature-request`)).status).toBe(403);
    expect((await post(sued, `repair-estimates/${e.id}/signature-request`)).status).toBe(404);
    expect((await post(tech, `sales/documents/${q.id}/signature-request`)).status).toBe(403);
    expect(await code(post(sales, `sales/documents/${q.id}/signature-request`, { mail: true, email: "keine Adresse" }))).toEqual([422, "VALIDATION"]);
    await asConsumer(async () => {
      expect((await e.view()).remoteSignature).toBe(false);
      expect(await code(post(tech, `repair-estimates/${e.id}/signature-request`))).toEqual([409, "CONSUMER_ONLINE"]);
      // Vor Ort bleibt der Weg offen
      await ok(post(tech, `repair-estimates/${e.id}/sign`, { name: "Mara Lindental", signature, sha256: e.sha256 }));
    });
    expect((await e.view()).estimates[0]).toMatchObject({ status: "accepted", channel: "onsite", signature: { signed: { channel: "onsite" } } });
  });
});

test("Portal: Annahme mit Unterschrift", async () => {
  const q = await quote(), seen = await ok(mara.get(`${R}/portal/quotes/${q.id}`));
  await ok(post(mara, `portal/quotes/${q.id}/decision`, { decision: "accept", name: "Mara Lindental", sha256: seen.sha256, signature }));
  expect(await ok(mara.get(`${R}/portal/quotes/${q.id}`))).toMatchObject({ status: "accepted", signed: true });
  expect(await pages(await pdf(mara, `portal/quotes/${q.id}/signed.pdf`))).toBe(2);
  const e = await estimate();
  await ok(post(mara, `portal/repairs/${e.order}/estimate-decision`, { decision: "accept", name: "Mara Lindental", estimateId: e.id, sha256: e.sha256, signature }));
  expect((await ok(mara.get(`${R}/portal/repairs/${e.order}`))).estimate).toMatchObject({ status: "accepted", signed: true });
});

test("RMA: Begleitschein steht ab dem Versand fest; Übersicht zeigt offene Vorgänge", async () => {
  const order = await repair();
  const { id } = await ok(post(tech, `repairs/${order}/rmas`, { supplierId: supplier, itemName: "Notebook Büro", serialNumber: "SN-77", reason: "Netzteil defekt innerhalb der Garantie", rmaNumber: "RMA-4711", claim: "guarantee", wish: "replace", faultPattern: "sporadic", dataState: "kept", articleNumber: "40AY0090EU", purchaseReference: "RE-2025-118", purchasedOn: "2025-03-14", warrantyUntil: "2027-03-14", accessories: "Netzteil, Tasche", condition: "Kratzer am Deckel", tests: "Netzteil getauscht: ohne Erfolg", packages: 2 }), 201);
  expect(await ok(tech.get(`${R}/repairs/${order}/rma-draft`))).toMatchObject({ itemName: "Notebook Büro", serialNumber: "SN-77", condition: "gut", claim: null });
  expect((await post(tech, `repairs/${order}/rmas`, { supplierId: supplier, itemName: "x", reason: "x", claim: "falsch" })).status).toBe(400);
  await pdf(tech, `repair-rmas/${id}/pdf`);
  await ok(tech.call("PATCH", `${R}/repair-rmas/${id}`, { status: "shipped", carrier: "DHL", trackingNumber: "00340", shippedOn: "2026-12-01", expectedOn: "2026-12-10" }, any));
  const stored = await pdf(tech, `repair-rmas/${id}/pdf`);
  await ok(tech.call("PATCH", `${R}/repair-rmas/${id}`, { reason: "anders" }, any));
  expect((await pdf(tech, `repair-rmas/${id}/pdf`)).equals(stored)).toBe(true);
  expect(await pages(stored)).toBe(1);
  // Auch lange Texte bleiben auf einer Seite
  const long = await ok(post(tech, `repairs/${order}/rmas`, { supplierId: supplier, itemName: "Netzteil", reason: "Schaltet nach kurzer Zeit ab. ".repeat(66), tests: "Mit anderem Kabel geprüft. ".repeat(70), condition: "Gehäuse verkratzt. ".repeat(20) }), 201);
  expect(await pages(await pdf(tech, `repair-rmas/${long.id}/pdf`))).toBe(1);
  await pdf(tech, `repair-rmas/${id}/pdf`);
  expect(((await ok(tech.get(`${R}/repairs/${order}`))) as Json).rmas.find((x: Json) => x.id === id)).toMatchObject({ claim: "guarantee", wish: "replace", dataState: "kept", packages: 2 });
  const list = (await ok(tech.get(`${R}/repair-rmas`))).value as Json[];
  expect(list.find((x) => x.id === id)).toMatchObject({ orderId: order, status: "shipped", overdue: true, dueOn: "2026-12-10", supplierName: "Alpen Distribution GmbH" });
  await ok(tech.call("PATCH", `${R}/repair-rmas/${id}`, { status: "received" }, any));
  await ok(tech.call("PATCH", `${R}/repair-rmas/${id}`, { status: "closed", reaction: "repaired", costBearer: "supplier" }, any));
  expect(((await ok(tech.get(`${R}/repair-rmas`))).value as Json[]).some((x) => x.id === id)).toBe(false);
  expect(((await ok(tech.get(`${R}/repair-rmas?scope=done`))).value as Json[]).find((x) => x.id === id)).toMatchObject({ overdue: false, reaction: "repaired" });
  expect(((await ok(sued.get(`${R}/repair-rmas?scope=done`))).value as Json[]).some((x) => x.id === id)).toBe(false);
  expect((await ok(mara.get(`${R}/repair-rmas`))).value).toEqual([]);
});

test("Leihschein; Datenbank gibt Kunden und anderen Mandanten nichts aus Links und Nachweisen", async () => {
  const orderId = await repair(), serial = (await sys.owner.query("SELECT number FROM stock_serial WHERE status = 'in_stock' AND state = 'available' AND owner_id IS NULL LIMIT 1")).rows[0].number as string;
  await ok(tech.call("POST", `${R}/repairs/${orderId}/loans`, { operationId: randomUUID(), serial, conditionOut: "Gut, ohne Kratzer", accessories: "Netzteil", dueOn: "2027-12-15" }), 201);
  const loan = ((await ok(tech.get(`${R}/repairs/${orderId}`))) as Json).loans[0];
  expect(await pages(await pdf(tech, `repair-loans/${loan.id}/pdf`))).toBe(1);
  const one = async (sql: string, args: unknown[] = []) => (await sys.owner.query(sql, args)).rows[0] as Json;
  const { tenant_id: tenant, id: bakery } = await one("SELECT tenant_id, id FROM business_partner WHERE name LIKE 'Bäckerei%'"), other = (await one("SELECT id FROM tenant WHERE id <> $1", [tenant])).id as string;
  for (const [tenantId, partnerId] of [[tenant, bakery], [other, null]] as [string, string | null][])
    await sys.db.asPrincipal({ tenantId, userId: "", membershipId: "", partnerId, permissions: new Set<string>() }, async (c) => {
      for (const table of ["signature_request", "signature_proof"]) expect([table, (await c.query(`SELECT 1 FROM ${table}${partnerId ? "" : ` WHERE tenant_id = '${tenant}'`}`)).rowCount]).toEqual([table, 0]);
    });
});
