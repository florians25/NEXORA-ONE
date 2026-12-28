import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
let sys: TestSystem, owner: TestClient, technician: TestClient, books: TestClient, sued: TestClient, mara: TestClient, tenant: string;
const O = "/odata/v4", C = "/api/v1/communication", any = { "if-match": "*" };
const one = async (sql: string, values: unknown[] = []) => (await sys.owner.query(sql, values)).rows[0];
const code = (r: { status: number; body: any }) => [r.status, r.body?.error?.code];
beforeAll(async () => {
  sys = await startTestSystem();
  [owner, technician, books, sued, mara] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "buchhaltung@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
  tenant = (await owner.get("/api/v1/me")).body.tenant.id;
  await sys.worker.drain();
}, 60_000);
afterAll(() => sys?.stop());
const mail = (mode: string) => sys.owner.query("UPDATE mail_settings SET mode = $2, from_name = 'Nordlicht', from_address = 'post@nordlicht.example', bound_origin = $3 WHERE tenant_id = $1", [tenant, mode, sys.config.publicUrl.origin]);
const bounced = (address: string) => sys.owner.query("INSERT INTO mail_undeliverable (tenant_id, address, code) VALUES ($1, $2, '5.1.1')", [tenant, address.toLowerCase()]);

describe("Bisherige Nummer aus dem Altsystem", () => {
  const upload = async (path: string, content: string, real = true) => (await owner.raw("POST", `/api/v1/imports/${path}?dryRun=${!real}&fileName=alt.csv`, { payload: content, headers: { "content-type": "text/csv" } })).json();
  test("kommt mit dem Import, ist auffindbar und ordnet spätere Übernahmen zu", async () => {
    const done = await upload("partners", "Firmenname;Kunde;Kundennummer\r\nAltbestand GmbH;ja;D-4711\r\nZweitbestand GmbH;ja;D-4712\r\nDoppelt GmbH;ja;D-4712\r\n");
    expect(done).toMatchObject({ created: 3, errors: 0, unknownColumns: [] });
    const [p] = (await owner.get(`${O}/BusinessPartners?$search=D-4711`)).body.value;
    expect(p).toMatchObject({ Name: "Altbestand GmbH", LegacyNumber: "D-4711" });
    expect((await owner.get("/api/v1/search?q=d-4711")).body.value[0]).toMatchObject({ type: "partner", id: p.ID, exact: true, subtitle: expect.stringContaining("D-4711") });
    expect((await sued.get("/api/v1/search?q=d-4711")).body.value).toEqual([]);
    expect((await owner.raw("GET", "/api/v1/exports/partners")).body).toMatch(/Bisherige Nummer[\s\S]*D-4711/);
    const items = await upload("open-items", "Art;Partner;Belegnummer;Belegdatum;Fällig am;Offener Betrag;Steuersatz\r\nForderung;D-4711;ALT-9;2025-11-01;2025-11-15;119,00;19\r\nForderung;D-4712;ALT-10;2025-11-01;2025-11-15;119,00;19\r\n", false);
    expect(items.rows.map((r: any) => [r.line, r.status])).toEqual([[2, "new"], [3, "error"]]); // zweimal vergeben heißt nicht eindeutig
    expect(code(await owner.call("PATCH", `${O}/BusinessPartners(${p.ID})`, { LegacyNumber: "x".repeat(41) }, { "if-match": p["@odata.etag"] }))[0]).toBe(422);
  });
});

describe("Erreichbarkeit des Kunden per E-Mail", () => {
  const reach = async (who: TestClient, key: string, id: string) => who.get(`${C}/reach?${key}=${id}`);
  test("Auftrag und Reparatur: fehlende und unzustellbare Adresse, nichts bei ausgeschaltetem Versand", async () => {
    const contact = await one("SELECT id, partner_id, email FROM contact WHERE tenant_id = $1 AND email <> '' ORDER BY email LIMIT 1", [tenant]);
    const order = (await owner.call("POST", `${O}/ServiceOrders`, { PartnerID: contact.partner_id, Title: "Erreichbarkeit", Type: "remote", ContactID: contact.id })).body.ID;
    await mail("off");
    expect((await reach(owner, "orderId", order)).body).toEqual({ reason: "", recipient: "" });
    await mail("record");
    expect((await reach(owner, "orderId", order)).body).toEqual({ reason: "", recipient: contact.email });
    await bounced(contact.email);
    expect((await reach(technician, "orderId", order)).body).toEqual({ reason: "undeliverable", recipient: contact.email });
    await sys.owner.query("UPDATE service_order SET contact_id = NULL WHERE id = $1", [order]);
    expect((await reach(owner, "orderId", order)).body).toEqual({ reason: "no_address", recipient: "" });
    const repair = (await one("SELECT id FROM repair_order WHERE tenant_id = $1 LIMIT 1", [tenant])).id;
    expect((await reach(owner, "repairId", repair)).status).toBe(200);
    expect((await reach(sued, "orderId", order)).status).toBe(404);
    expect((await reach(mara, "orderId", order)).status).toBe(403);
    expect((await owner.get(`${C}/reach`)).status).toBe(400);
  });

  test("Mahnlauf: Hinweis im Vorschlag; das Schreiben geht nicht an die unzustellbare Adresse", async () => {
    await mail("record");
    const run = (await books.call("POST", "/api/v1/finance/dunning-runs")).body, notice = run.notices.find((n: any) => !n.hints.includes("NO_EMAIL"));
    expect(notice.hints).not.toContain("MAIL_UNDELIVERABLE");
    const address = (await one("SELECT coalesce(nullif(f.invoice_email, ''), b.email) AS email FROM business_partner b LEFT JOIN partner_finance f ON f.partner_id = b.id WHERE b.id = $1", [notice.partnerId])).email;
    await bounced(address);
    // Erst nach dem Vorschlag gemeldet: Die Freigabe prüft noch einmal
    const done = (await books.call("POST", `/api/v1/finance/dunning-runs/${run.id}/release`, { send: true }, any)).body;
    expect(done.notices.find((n: any) => n.id === notice.id)).toMatchObject({ hasFile: true, sentTo: "", hints: expect.arrayContaining(["MAIL_UNDELIVERABLE"]) });
    expect((await one("SELECT count(*)::int AS n FROM mail_outbound WHERE recipient = $1 AND template = 'dunning_notice'", [address])).n).toBe(0);
  });
});

test("Angebot als Datei: nur zu Lieferanten der Anfrage, in Suche und Dokument sichtbar", async () => {
  const [a, b] = (await sys.owner.query("SELECT id FROM business_partner WHERE tenant_id = $1 AND is_supplier AND status = 'active' ORDER BY name LIMIT 2", [tenant])).rows.map((r) => r.id as string);
  const { id } = (await owner.call("POST", "/api/v1/purchase/inquiries", { supplierIds: [a], note: "Zitronenfalter", items: [{ name: "Netzteil", quantity: "2", unit: "Stück" }] })).body;
  const link = { type: "supplier_inquiry", id }, create = (partnerId: string | null, who = owner) => who.call("POST", "/api/v1/documents", { title: "Angebot", classKey: "business_letter", partnerId, link });
  expect(code(await create(b!))).toEqual([409, "DOC_LINK_INVALID"]);
  expect(code(await create(null))).toEqual([409, "DOC_LINK_INVALID"]);
  const doc = await create(a!);
  expect(doc.status).toBe(201);
  const payload = Buffer.from("%PDF-1.4\n%%EOF\n");
  expect((await owner.raw("POST", `/api/v1/documents/${doc.body.id}/versions?fileName=Angebot.pdf`, { payload, headers: { "content-type": "application/octet-stream", "content-length": String(payload.length) } })).statusCode).toBeLessThan(300);
  expect((await owner.get(`/api/v1/documents?objectId=${id}`)).body.value.filter((f: any) => f.source === "document")).toMatchObject([{ partnerId: a, fileName: "Angebot.pdf", customerVisible: false }]);
  expect((await owner.get(`/api/v1/documents/${doc.body.id}`)).body.links).toMatchObject([{ type: "supplier_inquiry", objectId: id, number: expect.stringMatching(/^AF-/) }]);
  expect((await owner.get(`/api/v1/documents/objects?type=supplier_inquiry&partnerId=${a}`)).body.value.map((x: any) => x.id)).toContain(id);
  expect((await owner.get(`/api/v1/documents/objects?type=supplier_inquiry&partnerId=${b}`)).body.value.map((x: any) => x.id)).not.toContain(id);
  expect((await owner.get("/api/v1/search?q=zitronenfalter")).body.value).toMatchObject([{ type: "supplierInquiry", id }]);
  expect((await sued.get("/api/v1/search?q=zitronenfalter")).body.value).toEqual([]);
  expect((await technician.get("/api/v1/search?q=zitronenfalter")).body.value).toEqual([]);
});
