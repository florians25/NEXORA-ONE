import { localDay } from "@nexora/domain";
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

const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const now = () => new Date().toISOString();
const hand = (kind: string, items: { id: string; version: number }[], more: object = {}, who = tech) =>
  who.call("POST", `${I}/handovers`, { kind, partnerId: bakery, contactId: contact, handedOverAt: now(), signedName: "Ines Ausgabe", signature: PIXEL, items: items.map((i) => ({ ciId: i.id, version: i.version, condition: "gut", accessories: "Netzteil" })), ...more });
const pdf = async (who: TestClient, url: string) => { const r = await who.raw("GET", url); return [r.statusCode, r.rawPayload.subarray(0, 4).toString()]; };
const fresh = async (id: string) => ({ id, version: (await item(id)).version as number });

describe("Ausgabe und Rücknahme", () => {
  test("Ausgabe, Verlauf, Protokoll, Konflikte; Austritt nimmt Geräte und Lizenzen gesammelt zurück", async () => {
    const a = await make("Übergabe A", { Status: "stock" }), b = await make("Übergabe B"), foreign = await make("Fremd", { PartnerID: office, SiteID: null });
    expect(code(await hand("issue", [a], { signature: undefined }))).toEqual([422, "VALIDATION", "signature"]);
    expect(code(await hand("issue", [a], { signature: Buffer.from("kein Bild, aber lang genug").toString("base64") }))).toEqual([422, "VALIDATION", "signature"]);
    expect(code(await hand("issue", [a, foreign]))).toEqual([409, "REFERENCE_INVALID"]);
    expect(code(await hand("issue", [{ ...a, version: a.version + 1 }]))).toEqual([412, "CONFLICT_VERSION"]);
    expect((await hand("issue", [a], {}, books)).status).toBe(403);
    expect((await hand("issue", [a], {}, mara)).status).toBe(403);
    // Fehlgeschlagene Versuche hinterlassen nichts
    expect((await one("SELECT count(*)::int AS n FROM ci_protocol")).n).toBe(0);

    const issued = await hand("issue", [a, b], { siteId: otherSite, room: "Backstube" });
    expect(issued.status, JSON.stringify(issued.body)).toBe(201);
    expect(issued.body.number).toMatch(/^UP-1000\d\d$/);
    expect(await item(a.id)).toMatchObject({ contact_id: contact, status: "active", site_id: otherSite, room: "Backstube" });
    expect(await pdf(tech, `${I}/protocols/${issued.body.id}/pdf`)).toEqual([200, "%PDF"]);
    expect(code(await hand("issue", [await fresh(a.id)], { contactId: colleague }))).toEqual([409, "CI_HELD"]);
    expect(code(await hand("return", [await fresh(a.id)], { contactId: colleague }))).toEqual([409, "CI_NOT_HELD"]);

    const license = (await tech.call("POST", `${O}/Licenses`, { PartnerID: bakery, Name: "Büropaket", Metric: "user", Quantity: 5 })).body;
    expect((await tech.call("POST", `${O}/LicenseAssignments`, { LicenseID: license.ID, ContactID: contact })).status).toBe(201);
    const ticket = (await tech.call("POST", `${O}/Tickets`, { PartnerID: bakery, ContactID: contact, Type: "incident", Title: "Maus defekt", Description: "Test" })).body;
    const person = (await tech.get(`${I}/people/${contact}`)).body;
    expect(person.tickets).toMatchObject([{ id: ticket.ID, number: ticket.Number, title: "Maus defekt" }]);
    expect(person.repairs).toEqual([]);
    expect(person.devices.map((d: any) => d.name)).toEqual(["Übergabe A", "Übergabe B"]);
    expect(person.licenses).toHaveLength(1);
    const back = await hand("return", person.devices.map((d: any) => ({ id: d.id, version: d.version })), { licenseAssignmentIds: person.licenses.map((l: any) => l.id), signature: undefined, note: "Austritt, Unterschrift verweigert" });
    expect(back.status, JSON.stringify(back.body)).toBe(201);
    const after = (await tech.get(`${I}/people/${contact}`)).body;
    expect([after.devices, after.licenses, after.protocols.length]).toEqual([[], [], 2]);
    expect(after.history.map((h: any) => h.name)).toEqual(expect.arrayContaining(["Übergabe A", "Übergabe B"]));
    expect(await item(a.id)).toMatchObject({ contact_id: null, status: "stock" });
    const detail = (await tech.get(`${I}/items/${a.id}`)).body;
    expect(detail.holders[0]).toMatchObject({ issueNumber: issued.body.number, returnNumber: back.body.number });
    expect(detail.lifecycle[0].reason).toBe(`Rücknahme ${back.body.number}`);
    for (const table of ["ci_protocol", "ci_protocol_item"]) await expect(sys.owner.query(`DELETE FROM ${table}`)).rejects.toThrow(/append-only/);
    // Gleichzeitig ausgegeben: nur einer gewinnt
    const race = await fresh(a.id), results = await Promise.all([hand("issue", [race]), hand("issue", [race], { contactId: colleague })]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 412]);
    // Unterschrift und PDF stehen nicht im Änderungsprotokoll
    expect(JSON.stringify((await one("SELECT changes FROM audit_event WHERE entity = 'ci_protocol' LIMIT 1")).changes)).not.toMatch(/signature"|"file"/);
  });
});

describe("Inventur beim Kunden", () => {
  test("eingefrorene Liste, Scan, Doppelscan, falscher Ort, neu, fehlt; Abschluss übernimmt nur Bestätigtes", async () => {
    const here = await make("Zählung hier", { SerialNumber: "ZS-1" }), wrong = await make("Zählung falsch", { SiteID: otherSite, InventoryNumber: "INV-77" }), gone = await make("Zählung fehlt"), keep = await make("Zählung bleibt");
    const lost = await make("Zählung verloren");
    await tech.call("POST", `${I}/items/${lost.id}/status`, { status: "lost", reason: "weg" }, etag(lost.version));
    const foreign = await make("Zählung Kanzlei", { PartnerID: office, SiteID: null, SerialNumber: "KZ-1" });
    const started = await tech.call("POST", `${I}/counts`, { partnerId: bakery, siteId: site });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const N = `${I}/counts/${started.body.id}`;
    expect(code(await boss.call("POST", `${I}/counts`, { partnerId: bakery, siteId: site }))).toEqual([409, "CI_COUNT_EXISTS"]);
    expect((await books.call("POST", `${I}/counts`, { partnerId: bakery })).status).toBe(403);
    const late = await make("Nach dem Start"), load = async () => (await tech.get(N)).body;
    expect((await load()).items.map((i: any) => i.name)).not.toContain("Nach dem Start");
    await make("Doppelt 1", { SerialNumber: "DUP" }); await make("Doppelt 2", { SerialNumber: "dup" });
    const scan = async (scanned: string, more: object = {}, who = tech) => (await who.call("POST", `${N}/scan`, { code: scanned, ...more })).body;

    // Zwei Personen scannen dasselbe Gerät zugleich
    const twice = await Promise.all([scan("zs-1"), scan(here.number, {}, boss)]);
    expect(twice.map((r) => r.result)).toEqual(["found", "found"]);
    expect(twice.filter((r) => r.repeated)).toHaveLength(1);
    expect(await scan(`http://localhost:3000/#/assets/${here.id}`)).toMatchObject({ result: "found", repeated: true });
    expect(await scan("INV-77")).toMatchObject({ result: "misplaced", item: { expected: false } });
    expect(await scan(lost.number, { room: "Keller" })).toMatchObject({ result: "new" });
    expect(await scan("DUP")).toMatchObject({ result: "ambiguous", matches: [{ name: "Doppelt 1" }, { name: "Doppelt 2" }] });
    expect(await scan("KZ-1")).toEqual({ result: "foreign", partner: expect.stringContaining("Kanzlei"), number: foreign.number });
    expect(await scan("UNBEKANNT-1")).toEqual({ result: "unknown", code: "UNBEKANNT-1" });
    const add = () => tech.call("POST", `${N}/items`, { name: "Neuer Router", type: "network", serialNumber: "UNBEKANNT-1", room: "Technik" });
    expect((await Promise.all([add(), add()])).map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await scan("unbekannt-1")).toMatchObject({ result: "new", repeated: true });
    // Am Gerät hat sich bis hierher nichts geändert
    expect((await item(wrong.id)).site_id).toBe(otherSite);

    let n = await load();
    expect(code(await tech.call("POST", `${N}/close`, { apply: [] }, etag(n.version)))).toEqual([409, "CI_COUNT_OPEN"]);
    const row = (name: string) => n.items.find((i: any) => i.name === name);
    expect((await tech.call("POST", `${I}/count-items/${row("Zählung bleibt").id}/result`, { result: "found", note: "im Schrank" })).status).toBe(428);
    expect((await tech.call("POST", `${I}/count-items/${row("Zählung bleibt").id}/result`, { result: "missing" }, etag(row("Zählung bleibt").version))).body.result).toBe("missing");
    expect((await tech.call("POST", `${I}/count-items/${row("Zählung falsch").id}/result`, { result: "missing" }, etag(row("Zählung falsch").version))).status).toBe(409);
    expect((await tech.call("POST", `${N}/missing`)).body.missing).toBeGreaterThan(0);
    n = await load();
    const apply = (...names: string[]) => names.map((name) => ({ itemId: row(name).id, version: row(name).version }));
    expect(code(await tech.call("POST", `${N}/close`, { apply: apply("Zählung hier") }, etag(n.version)))).toEqual([422, "VALIDATION", "apply"]);
    // Zwischenzeitliche Änderung am Gerät wird nicht überschrieben
    await tech.call("PATCH", `${CI}(${gone.id})`, { Room: "Büro 9" }, { "if-match": "*" });
    expect(code(await tech.call("POST", `${N}/close`, { apply: apply("Zählung fehlt") }, etag(n.version)))).toEqual([409, "CI_COUNT_CHANGED"]);
    await tech.call("PATCH", `${CI}(${gone.id})`, { Room: "" }, { "if-match": "*" });
    const closed = await tech.call("POST", `${N}/close`, { apply: apply("Zählung fehlt", "Zählung falsch", "Zählung verloren", "Neuer Router") }, etag(n.version));
    expect(closed.body, JSON.stringify(closed.body)).toEqual({ applied: 4 });
    expect((await item(wrong.id)).site_id).toBe(site);
    expect((await item(gone.id)).status).toBe("lost");
    expect((await item(keep.id)).status).toBe("active"); // fehlt, aber nicht übernommen
    expect((await item(late.id)).status).toBe("active");
    expect(await item(lost.id)).toMatchObject({ status: "stock", room: "Keller" });
    expect(await one("SELECT type, room, site_id FROM configuration_item WHERE serial_number = 'UNBEKANNT-1'")).toEqual({ type: "network", room: "Technik", site_id: site });
    expect(await pdf(tech, `${N}/pdf`)).toEqual([200, "%PDF"]);
    // Abgeschlossen heißt unveränderlich, auch in der Datenbank
    expect(code(await tech.call("POST", `${N}/scan`, { code: "ZS-1" }))).toEqual([409, "CI_COUNT_CLOSED"]);
    await expect(sys.owner.query("UPDATE ci_count SET note = 'x' WHERE status = 'closed'")).rejects.toMatchObject({ code: "NX261" });
    await expect(sys.owner.query("UPDATE ci_count_item SET note = 'x' WHERE count_id = $1", [started.body.id])).rejects.toMatchObject({ code: "NX261" });
    expect((await tech.get(`${O}/InventoryCounts`)).body.value[0]).toMatchObject({ Status: "closed", SiteName: expect.any(String) });
    expect((await sued.get(N)).status).toBe(404);
    expect((await mara.get(N)).status).toBe(403);
    // Abbrechen bleibt folgenlos und gibt den Standort wieder frei
    const again = (await tech.call("POST", `${I}/counts`, { partnerId: bakery, siteId: site })).body.id;
    expect((await tech.call("POST", `${I}/counts/${again}/cancel`, { note: "Kunde nicht da" }, etag(1))).status).toBe(204);
  });
});

describe("Übersicht, Bericht und Portal", () => {
  test("Kennzahlen je Kunde und Standort, Bericht nur mit freigegebenen Werten", async () => {
    await make("Wert frei", { PurchaseValue: "1000.10", ValueVisible: true, WarrantyUntil: "2020-01-01", ReplaceOn: "2020-06-01", PurchasedOn: "2015-01-01" });
    await make("Wert intern", { PurchaseValue: "777.77" });
    const o = (await tech.get(`${I}/overview?partnerId=${bakery}&until=2027-12-31`)).body;
    expect(o.total).toBe((await one("SELECT count(*)::int AS n FROM configuration_item WHERE partner_id = $1 AND present", [bakery])).n);
    expect(o.types.reduce((n: number, t: any) => n + t.count, 0)).toBe(o.total);
    expect(o.value).toBe((await one("SELECT sum(purchase_value)::text AS v FROM configuration_item WHERE partner_id = $1 AND present", [bakery])).v);
    expect(o.warrantyOver).toBeGreaterThan(0);
    expect((await tech.get(`${I}/overview?partnerId=${bakery}&siteId=${otherSite}&until=2027-12-31`)).body.total).toBeLessThan(o.total);
    expect((await sued.get(`${I}/overview?partnerId=${bakery}&until=2027-12-31`)).status).toBe(404);
    expect(await pdf(tech, `${I}/report?partnerId=${bakery}`)).toEqual([200, "%PDF"]);
    const csv = (await boss.get(`/api/v1/exports/inventory?partnerId=${bakery}`)).body as string;
    expect(csv).toContain("1.000,10");
    expect(csv).not.toContain("777,77");
    expect((await mara.get(`/api/v1/exports/inventory?partnerId=${bakery}`)).status).toBe(403);
  });

  test("Kunde sieht sein Inventar, meldet Änderungen als Ticket und ändert nichts selbst", async () => {
    const a = await make("Portalgerät", { PurchaseValue: "500.00", Supplier: "Geheimlieferant", Notes: "INTERNNOTIZ", SecretReference: "tresor/1", ReceiptReference: "RE-INTERN", Status: "stock" });
    const issued = (await hand("issue", [a])).body, P = "/api/v1/portal";
    const list = (await mara.get(`${P}/inventory`)).body.value, own = list.find((i: any) => i.id === a.id);
    expect(own).toMatchObject({ name: "Portalgerät", person: "Ines Ausgabe", value: null, ownership: "customer" });
    for (const secret of ["Geheimlieferant", "INTERNNOTIZ", "tresor/1", "RE-INTERN", "500.00", "777.77"]) expect(JSON.stringify([list, (await mara.get(`${P}/inventory/${a.id}`)).body])).not.toContain(secret);
    await tech.call("PATCH", `${CI}(${a.id})`, { ValueVisible: true }, { "if-match": "*" });
    expect((await mara.get(`${P}/inventory/${a.id}`)).body).toMatchObject({ value: "500.00", protocols: [{ number: issued.number, person: "Ines Ausgabe" }] });
    expect(await pdf(mara, `${P}/inventory-protocols/${issued.id}/pdf`)).toEqual([200, "%PDF"]);
    // Andere Kunden, Rollen ohne Dokumentenrecht und interne Benutzer
    expect((await voss.get(`${P}/inventory`)).body.value.map((i: any) => i.id)).not.toContain(a.id);
    expect((await voss.get(`${P}/inventory/${a.id}`)).status).toBe(404);
    expect([403, 404]).toContain((await voss.raw("GET", `${P}/inventory-protocols/${issued.id}/pdf`)).statusCode);
    expect((await voss.call("POST", `${P}/inventory/${a.id}/report`, { kind: "lost" })).status).toBe(404);
    expect((await tech.get(`${P}/inventory`)).status).toBe(403);
    const before = await item(a.id);
    expect(code(await mara.call("POST", `${P}/inventory/${a.id}/report`, { kind: "holder" }))).toEqual([422, "VALIDATION", "person"]);
    const ticket = await mara.call("POST", `${P}/inventory/${a.id}/report`, { kind: "holder", personId: colleague, note: "ab Montag" });
    expect(ticket.status, JSON.stringify(ticket.body)).toBe(201);
    expect(await one("SELECT t.title, t.description, c.ci_id FROM task t JOIN task_ci c ON c.task_id = t.id WHERE t.id = $1", [ticket.body.id])).toMatchObject({ title: "Neuer Besitzer: Portalgerät", ci_id: a.id, description: expect.stringContaining("Jan Kollege") });
    expect((await mara.call("POST", `${P}/inventory/${a.id}/report`, { kind: "lost" })).status).toBe(201);
    expect(await item(a.id)).toEqual(before);
  });

  test("Datenschutz: Löschung beendet die Zuordnung, Verlauf und Protokoll bleiben als Nachweis", async () => {
    await boss.call("POST", `${O}/BusinessPartners(${bakery})/Contacts`, { FirstName: "Petra", LastName: "Löschfall" });
    const petra = (await one("SELECT id FROM contact WHERE last_name = 'Löschfall'")).id, a = await make("Datenschutzgerät");
    expect((await hand("issue", [a], { contactId: petra, signedName: "Petra Löschfall" })).status).toBe(201);
    const V = "/api/v1/privacy/requests", r = (await boss.call("POST", V, { kind: "erasure", personName: "Petra Löschfall", receivedOn: localDay(Date.now(), "Europe/Berlin"), channel: "email" })).body;
    const act = async (method: string, path: string, body: object) => { const res = await boss.call(method, `${V}/${r.id}${path}`, body, etag((await boss.get(`${V}/${r.id}`)).body.version)); expect(res.status, JSON.stringify(res.body)).toBeLessThan(300); return res; };
    await act("PATCH", "", { contactId: petra });
    await act("POST", "/identity", { status: "verified", method: "Persönlich bekannt" });
    const plan = (await boss.get(`${V}/${r.id}/preview`)).body.value, line = (key: string) => plan.find((l: any) => l.key === key);
    expect(line("device")).toMatchObject({ count: 1, treatment: "erase" });
    expect(line("device_protocol")).toMatchObject({ count: 1, treatment: "keep", reason: "evidence" });
    await act("POST", "/erase", { confirm: r.number });
    expect((await item(a.id)).contact_id).toBeNull();
    expect((await one("SELECT to_jsonb(k)::text AS row FROM contact k WHERE id = $1", [petra])).row).not.toMatch(/Petra|Löschfall/);
    expect((await tech.get(`${I}/items/${a.id}`)).body.holders).toHaveLength(1);
  });

  test("Datenbank gibt Kunden und anderen Mandanten nichts aus Verlauf, Protokollen und Inventuren", async () => {
    const tables = ["ci_lifecycle", "ci_holder", "ci_protocol", "ci_protocol_item", "ci_count", "ci_count_item", "ci_count_list"], { tenant_id: tenant } = await one("SELECT tenant_id FROM business_partner WHERE id = $1", [bakery]);
    const other = (await one("SELECT id FROM tenant WHERE id <> $1", [tenant])).id as string;
    for (const [tenantId, partnerId] of [[tenant, bakery], [other, null]] as const)
      await sys.db.asPrincipal({ tenantId, userId: "", membershipId: "", partnerId, permissions: new Set<string>() }, async (c) => {
        for (const t of tables) expect([t, (await c.query(`SELECT 1 FROM ${t}${partnerId ? "" : ` WHERE tenant_id = '${tenant}'`}`)).rowCount]).toEqual([t, 0]);
      });
  });
});
