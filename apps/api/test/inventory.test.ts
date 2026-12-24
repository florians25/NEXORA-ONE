import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
let sys: TestSystem;
let boss: TestClient, tech: TestClient, books: TestClient, sued: TestClient, mara: TestClient, voss: TestClient;
let bakery: string, office: string, site: string, otherSite: string, contact: string, colleague: string;
const O = "/odata/v4", CI = `${O}/ConfigurationItems`, I = "/api/v1/inventory";
const etag = (version: number) => ({ "if-match": `W/"${version}"` });
const one = async (sql: string, args: unknown[] = []) => (await sys.owner.query(sql, args)).rows[0];

beforeAll(async () => {
  sys = await startTestSystem();
  [boss, tech, books, sued, mara, voss] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "buchhaltung@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example", "h.voss@voss-partner.example"]
    .map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient, TestClient];
  const partners = (await boss.get(`${O}/BusinessPartners?$select=ID,Name`)).body.value;
  [bakery, office] = ["Bäckerei", "Kanzlei"].map((n) => partners.find((p: any) => p.Name.startsWith(n)).ID) as [string, string];
  [site, otherSite] = (await boss.get(`${O}/Sites?$filter=PartnerID eq ${bakery}&$orderby=Name`)).body.value.map((s: any) => s.ID) as [string, string];
  for (const [first, last] of [["Ines", "Ausgabe"], ["Jan", "Kollege"]]) expect((await boss.call("POST", `${O}/BusinessPartners(${bakery})/Contacts`, { FirstName: first, LastName: last })).status).toBe(201);
  [contact, colleague] = await Promise.all(["Ausgabe", "Kollege"].map(async (n) => (await one("SELECT id FROM contact WHERE last_name = $1", [n])).id)) as [string, string];
});
afterAll(() => sys?.stop());

const make = async (Name: string, more: object = {}) => {
  const res = await tech.call("POST", CI, { PartnerID: bakery, Name, Type: "workstation", SiteID: site, ...more });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { id: res.body.ID as string, number: res.body.Number as string, version: Number(/\d+/.exec(res.body["@odata.etag"])![0]) };
};
const item = async (id: string) => one("SELECT *, purchase_value::text AS value FROM configuration_item WHERE id = $1", [id]);
const code = (r: { status: number; body: any }) => [r.status, r.body.error?.code, r.body.error?.details?.[0]?.target ?? r.body.error?.details?.[0]?.code].filter(Boolean);

describe("Inventardaten", () => {
  test("Eigentum, Platz, Wert als Zeichenkette, Zuständigkeit; Regeln und Rechte", async () => {
    const steward = (await one("SELECT id FROM app_user WHERE email = 'technik@nordlicht.example'")).id;
    const a = await make("Inventar A", { PurchasedOn: "2025-03-01", PurchaseValue: "1249.90", ValueVisible: true, Supplier: "Großhandel", ReceiptReference: "RE 4711", Ownership: "leased", OwnershipUntil: "2028-03-01", Room: "Büro 2", StewardID: steward, ReplaceOn: "2030-03-01" });
    expect(await item(a.id)).toMatchObject({ value: "1249.90", ownership: "leased", room: "Büro 2", present: true });
    const patch = (body: object) => tech.call("PATCH", `${CI}(${a.id})`, body, { "if-match": "*" });
    expect((await patch({ Ownership: "customer" })).body.error.details[0]).toMatchObject({ target: "OwnershipUntil" });
    expect((await patch({ Ownership: "provider" })).body.error.details[0]).toMatchObject({ target: "ValueVisible" });
    expect((await patch({ PurchaseValue: "-1.00" })).status).toBe(422);
    expect((await patch({ Room: "Tresor, Passwort: geheim123" })).body.error.details[0]).toMatchObject({ target: "Room" });
    const portalUser = (await one("SELECT id FROM app_user WHERE email = 'mara@lindental.example'")).id;
    expect((await patch({ StewardID: portalUser })).body.error.details[0]).toMatchObject({ target: "StewardID" });
    // Kunden sehen über OData weder Wert noch Bezugsquelle, auch nicht über Filter
    const own = (await mara.get(`${CI}(${a.id})`)).body;
    expect(own.Room).toBe("Büro 2");
    for (const field of ["PurchaseValue", "ValueVisible", "Supplier", "ReceiptReference", "StewardID", "Notes", "SecretReference"]) {
      expect(own).not.toHaveProperty(field);
      expect([field, (await mara.get(`${CI}?$orderby=${field}`)).status]).toEqual([field, 400]);
    }
  });

  test("Technische Daten je Geräteart, vereinheitlicht und geprüft", async () => {
    const a = await make("Specs", { Type: "mobile" });
    const put = (specs: object, version: number, who = tech) => who.call("PUT", `${I}/items/${a.id}/specs`, { specs }, etag(version));
    const saved = await put({ os: " Android 16 ", imei: "49 015420 323751 8", phone: "+49 170 1234567", storage: "" }, a.version);
    expect(saved.body.specs).toEqual({ os: "Android 16", phone: "+49 170 1234567", imei: "490154203237518" });
    expect(code(await put({ os: "x" }, a.version))).toEqual([412, "CONFLICT_VERSION"]);
    expect(code(await put({ imei: "490154203237519" }, saved.body.version))).toEqual([422, "VALIDATION", "specs/imei"]);
    expect(code(await put({ cpu: "M4" }, saved.body.version))).toEqual([422, "VALIDATION", "specs/cpu"]);
    expect(code(await put({ os: "Kennwort: geheim1" }, saved.body.version))).toEqual([422, "VALIDATION", "specs/os"]);
    expect((await put({}, saved.body.version, books)).status).toBe(403);
    const pc = await make("Specs PC");
    expect((await tech.call("PUT", `${I}/items/${pc.id}/specs`, { specs: { mac: "00-1a-2B-3c-4d-5e", ip: "192.168.1.20" } }, etag(pc.version))).body.specs).toEqual({ ip: "192.168.1.20", mac: "00:1A:2B:3C:4D:5E" });
    const detail = (await books.get(`${I}/items/${pc.id}`)).body;
    expect(detail.specKeys).toContain("cpu");
    expect((await mara.get(`${I}/items/${pc.id}`)).status).toBe(403);
    expect((await sued.get(`${I}/items/${pc.id}`)).status).toBe(404);
  });
});

describe("Lebenszyklus", () => {
  test("Begründung, Datenträger, Verlauf; Bestandszählung folgt überall derselben Regel", async () => {
    const a = await make("Lebenslauf", { ContactID: contact });
    const to = (body: object, version: number) => tech.call("POST", `${I}/items/${a.id}/status`, body, etag(version));
    expect(code(await tech.call("PATCH", `${CI}(${a.id})`, { Status: "retired" }, { "if-match": "*" }))).toEqual([422, "VALIDATION", "Status"]);
    expect(code(await to({ status: "retired", reason: "" }, a.version))).toEqual([422, "VALIDATION", "reason"]);
    expect(code(await to({ status: "retired", reason: "alt" }, a.version))).toEqual([422, "VALIDATION", "dataCarrier"]);
    expect(code(await to({ status: "retired", reason: "alt", dataCarrier: "erased" }, a.version))).toEqual([422, "VALIDATION", "dataProof"]);
    expect((await tech.call("POST", `${I}/items/${a.id}/status`, { status: "lost", reason: "x" })).status).toBe(428);
    const before = (await mara.get("/api/v1/portal/home")).body.devices;
    const lost = await to({ status: "lost", reason: "Im Zug vergessen" }, a.version);
    expect((await mara.get("/api/v1/portal/home")).body.devices).toBe(before - 1);
    expect((await item(a.id)).contact_id).toBe(contact);
    const gone = await to({ status: "disposed", reason: "Gefunden, defekt", dataCarrier: "destroyed", dataProof: "Zertifikat 12" }, lost.body.version);
    expect(gone.status).toBe(200);
    expect(await item(a.id)).toMatchObject({ contact_id: null, present: false });
    const detail = (await tech.get(`${I}/items/${a.id}`)).body;
    expect(detail.lifecycle.map((x: any) => [x.from, x.to, x.reason, x.dataCarrier])).toEqual([["lost", "disposed", "Gefunden, defekt", "destroyed"], ["active", "lost", "Im Zug vergessen", null], ["", "active", "", null]]);
    expect(detail.holders).toMatchObject([{ name: "Ines Ausgabe", contactId: contact }]);
    expect(detail.holders[0].until).not.toBeNull();
    // Der Verlauf ist auch für den Eigentümer der Datenbank unveränderlich
    await expect(sys.owner.query("UPDATE ci_lifecycle SET reason = 'x'")).rejects.toThrow(/append-only/);
    // Eine einfache Änderung ohne Verlust braucht keinen eigenen Befehl
    const b = await make("Reserve");
    expect((await tech.call("PATCH", `${CI}(${b.id})`, { Status: "stock" }, { "if-match": "*" })).status).toBe(200);
    expect((await tech.get(`${CI}?$filter=Present eq false and PartnerID eq ${bakery}`)).body.value.map((x: any) => x.ID)).toContain(a.id);
  });
});
