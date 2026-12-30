import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem;
let nord: TestClient, tech: TestClient, sued: TestClient, mara: TestClient, books: TestClient;
let bakery: string;
const O = "/odata/v4", R = "/api/v1", any = { "if-match": "*" };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const one = async (sql: string, values: unknown[] = []): Promise<Json> => (await sys.owner.query(sql, values)).rows[0];
const ok = async (call: Promise<{ status: number; body: Json }>, status = 201): Promise<Json> => {
  const res = await call;
  if (res.status !== status) throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
};
const code = async (call: Promise<{ status: number; body: Json }>) => { const r = await call; return [r.status, r.body.error?.code, ...(r.body.error?.details ?? []).map((d: Json) => d.target ?? d.field)]; };
beforeAll(async () => {
  sys = await startTestSystem();
  [nord, tech, sued, mara, books] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example", "buchhaltung@nordlicht.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
  bakery = (await one("SELECT id FROM business_partner WHERE name LIKE 'Bäckerei%'")).id;
});
afterAll(() => sys?.stop());

let n = 0;
const intake = (more: object = {}) => ({ deviceName: "Laptop privat", manufacturer: "Norvik", model: "Home 15", serialNumber: `FG-${++n}`, symptom: "Bildschirm bleibt schwarz", accessories: "Netzteil", condition: "Gebrauchsspuren", backupDuty: "customer", accessDuty: "customer_present", ...more });
const person = (more: object = {}) => ({ kind: "person", firstName: "Jule", lastName: `Hansen ${++n}`, phone: `0461 99${1000 + n}`, email: `jule${n}@privat.example`, ...more });
const take = (body: object, who = tech) => who.call("POST", `${R}/repairs`, body);
const history = (id: string, who = tech): Promise<Json> => ok(who.get(`${R}/configuration-items/${id}/history`), 200);
const status = (id: string, body: object) => tech.call("POST", `${R}/repairs/${id}/status`, body, any);
/** Von der Annahme bis zur Rückgabe */
const finish = async (id: string, work: string) => {
  await ok(status(id, { status: "diagnosis" }), 200);
  await ok(tech.call("PATCH", `${R}/repairs/${id}`, { diagnosis: "Displaykabel lose", workSummary: work, budgetLimit: "500.00" }, any), 200);
  await ok(status(id, { status: "in_repair" }), 200);
  await ok(tech.call("POST", `${R}/repairs/${id}/checks`, { phase: "quality", items: [{ title: "Bild geprüft" }] }, any));
  await ok(status(id, { status: "quality" }), 200);
  const check = (await ok(tech.get(`${R}/repairs/${id}`), 200)).checks[0];
  await ok(tech.call("PATCH", `${R}/repair-checks/${check.id}`, { result: "passed" }, any), 200);
  await ok(status(id, { status: "ready" }), 200);
  await ok(tech.call("POST", `${R}/repairs/${id}/handover`, { way: "pickup", name: "Jule Hansen", handedOverAt: new Date().toISOString(), note: "ohne Unterschrift abgeholt" }, any), 200);
};

describe("Annahme von Fremdgeräten", () => {
  test("Laufkundschaft, Geräteakte, Ticket und Reparatur entstehen in einem Zug", async () => {
    const before = (await ok(nord.get(`${R}/home`), 200)).devices, customer = person({ street: "Hafenstr. 1", postalCode: "24937", city: "Flensburg" });
    const made = await ok(take({ customer, ...intake({ serialNumber: "fg 77 01" }), device: { type: "workstation" }, openTicket: true, receive: true }));
    const r = await ok(tech.get(`${R}/repairs/${made.id}`), 200);
    expect(r).toMatchObject({ status: "received", partnerId: made.partnerId, ciId: made.ciId, taskId: made.taskId, ciManaged: false, walkIn: true, partnerName: `Jule ${customer.lastName}`, contactName: `Jule ${customer.lastName}` });
    expect(await one("SELECT walk_in, is_customer, customer_number IS NOT NULL AS numbered FROM business_partner WHERE id = $1", [made.partnerId])).toEqual({ walk_in: true, is_customer: true, numbered: true });
    expect(await one("SELECT is_billing, city FROM site WHERE partner_id = $1", [made.partnerId])).toEqual({ is_billing: true, city: "Flensburg" });
    expect(await one("SELECT managed, present, status FROM configuration_item WHERE id = $1", [made.ciId])).toEqual({ managed: false, present: false, status: "in_repair" });
    const ticket = await ok(tech.get(`${O}/Tickets(${made.taskId})?$expand=Items`), 200);
    expect(ticket).toMatchObject({ Title: "Reparatur: Laptop privat", Description: "Bildschirm bleibt schwarz", Items: [{ CiID: made.ciId }] });
    expect(ticket.DueAt).toBeTruthy();
    // Der Bestand der betreuten Geräte bleibt gleich
    expect((await ok(nord.get(`${R}/home`), 200)).devices).toEqual(before);
    expect((await ok(nord.get(`${O}/ConfigurationItems?$filter=PartnerID eq ${made.partnerId} and Present eq true`), 200)).value).toEqual([]);
    expect((await one("SELECT count(DISTINCT entity_id)::int AS n FROM audit_event WHERE entity_id = ANY($1) AND action = 'insert'", [[made.partnerId, made.ciId, made.id, made.taskId]])).n).toBe(4);

    // Mit der Rückgabe löst sich das Ticket; der Bericht wird zur Lösung
    expect(await ok(tech.get(`${R}/tickets/${made.taskId}/devices`), 200)).toMatchObject({ resolvable: false, repairs: [{ id: made.id, status: "received" }], devices: [{ id: made.ciId, managed: false, previous: 0, last: null }] });
    await finish(made.id, "Displaykabel erneuert");
    expect(await ok(tech.get(`${R}/tickets/${made.taskId}/devices`), 200)).toMatchObject({ resolvable: false, suggestion: "Displaykabel erneuert" });
    expect(await one("SELECT status, resolution FROM task WHERE id = $1", [made.taskId])).toMatchObject({ status: "resolved", resolution: expect.stringContaining("Displaykabel erneuert") });
    expect((await one("SELECT status FROM configuration_item WHERE id = $1", [made.ciId])).status).toBe("active");

    // Dasselbe Gerät kommt wieder: gleiche Akte, gleicher Kunde, ganzer Verlauf
    const known = await ok(tech.get(`${R}/repair-intake/lookup?q=FG7701`), 200);
    expect(known.devices).toMatchObject([{ id: made.ciId, partnerId: made.partnerId, repairs: 1, open: null, managed: false }]);
    const again = await ok(take({ partnerId: made.partnerId, ...intake({ serialNumber: "FG 7701", symptom: "Lüfter laut" }), device: { type: "workstation" }, openTicket: true, receive: true }));
    expect(again.ciId).toBe(made.ciId);
    const h = await history(made.ciId);
    expect(h.entries.map((e: Json) => e.kind).sort()).toEqual(["repair", "repair", "status", "ticket", "ticket"]);
    expect(h.entries.find((e: Json) => e.id === made.id)).toMatchObject({ title: "Bildschirm bleibt schwarz", note: "Displaykabel erneuert", status: "handed_over" });
    expect((await ok(tech.get(`${R}/tickets/${again.taskId}/devices`), 200)).devices[0]).toMatchObject({ previous: 2 });
    expect((await ok(tech.get(`${R}/repair-intake/lookup?q=${encodeURIComponent(customer.phone)}`), 200)).customers).toMatchObject([{ id: made.partnerId, walkIn: true }]);
    // Offene Reparatur: Eine zweite Annahme desselben Geräts wird abgelehnt und hinterlässt nichts
    const count = async () => (await one("SELECT count(*)::int AS n FROM task")).n, tickets = await count();
    expect((await code(take({ partnerId: made.partnerId, ...intake({ serialNumber: "FG7701" }), device: { type: "workstation" }, openTicket: true }))).slice(0, 2)).toEqual([409, "REPAIR_ACTIVE"]);
    expect(await count()).toBe(tickets);
  });

  test("Bekannte Kunden fallen auf, fehlende Angaben werden benannt", async () => {
    const customer = person();
    await ok(take({ customer, ...intake() }));
    expect((await code(take({ customer: { ...customer, email: "", phone: customer.phone.replace("0461 ", "+49 461/") }, ...intake() }))).slice(0, 2)).toEqual([409, "CUSTOMER_KNOWN"]);
    const twin = await ok(take({ customer: { ...customer, separate: true }, ...intake() }));
    expect(twin.partnerId).toBeTruthy();
    expect(await code(take({ customer: { kind: "person", firstName: "Jule", lastName: "Ohne" }, ...intake() }))).toEqual([422, "VALIDATION", "customer.phone"]);
    expect(await code(take({ customer: { kind: "company", phone: "0461 5550001" }, ...intake() }))).toEqual([422, "VALIDATION", "customer.name"]);
    expect(await code(take({ ...intake() }))).toEqual([422, "VALIDATION", "partnerId"]);
    expect(await code(take({ partnerId: bakery, customer: person(), ...intake() }))).toEqual([422, "VALIDATION", "partnerId"]);
    // Scheitert die Reparatur, bleibt auch kein Kunde zurück
    const lost = person();
    expect((await take({ customer: lost, ...intake({ billing: "flat" }) })).status).toBe(422);
    expect((await one("SELECT count(*)::int AS n FROM business_partner WHERE last_name = $1", [lost.lastName])).n).toBe(0);
  });

  test("Automatisches Ticket: zunächst nur bei Firmenkunden, in der Werkstatt einstellbar", async () => {
    const firm = (more: object = {}) => person({ kind: "company", name: `Tischlerei ${++n}`, ...more });
    const auto = async (customer: object, who = tech) => ok(take({ customer, ...intake(), openTicket: "auto" }, who));
    const rule = async (intakeTicket: string) => { const { version } = (await nord.get(`${R}/repair-settings`)).body; await ok(nord.call("PATCH", `${R}/repair-settings`, { intakeTicket }, { "if-match": `W/"${version}"` }), 200); };
    expect((await ok(nord.get(`${R}/repair-settings`), 200)).intakeTicket).toBe("company");
    const made = await auto(firm());
    expect((await one("SELECT partner_id FROM task WHERE id = $1", [made.taskId])).partner_id).toBe(made.partnerId);
    expect((await auto(person())).taskId).toBeNull();
    // Die Wahl bei der Annahme geht vor
    expect((await ok(take({ customer: firm(), ...intake(), openTicket: false }))).taskId).toBeNull();
    await rule("always");
    expect((await auto(person())).taskId).not.toBeNull();
    await rule("never");
    expect((await auto(firm())).taskId).toBeNull();
    await rule("company");
    expect((await take({ customer: firm(), ...intake(), openTicket: "vielleicht" })).status).toBe(400);
  });

  test("Rechte und Mandanten", async () => {
    const made = await ok(take({ customer: person(), ...intake(), device: { type: "mobile" }, openTicket: true }));
    // Das Recht für Laufkundschaft öffnet die Stammdaten nicht
    expect((await tech.call("POST", `${O}/BusinessPartners`, { Kind: "company", Name: "X", IsCustomer: true })).status).toBe(403);
    expect((await take({ customer: person(), ...intake() }, books)).status).toBe(403);
    for (const path of [`configuration-items/${made.ciId}/history`, `tickets/${made.taskId}/devices`]) {
      expect((await sued.get(`${R}/${path}`)).status).toBe(404);
      expect((await mara.get(`${R}/${path}`)).status).toBe(403);
    }
    expect((await mara.get(`${R}/repair-intake/lookup?q=FG7701`)).status).toBe(403);
    expect(await ok(sued.get(`${R}/repair-intake/lookup?q=FG7701`), 200)).toEqual({ devices: [], repairs: [], customers: [] });
    expect((await sued.call("POST", `${R}/repairs/${made.id}/device`, { type: "other" }, any)).status).toBe(404);
    // Ohne Leserecht auf Reparaturen fehlen sie im Verlauf
    await sys.owner.query("UPDATE role SET permissions = array_remove(permissions, 'repair.read') WHERE key = 'technician'");
    try { expect((await history(made.ciId)).entries.map((e: Json) => e.kind).sort()).toEqual(["status", "ticket"]); }
    finally { await sys.owner.query("UPDATE role SET permissions = permissions || '{repair.read}'::text[] WHERE key = 'technician'"); }
  });

  test("Gerät ohne Akte nachträglich aufnehmen und ins Inventar übernehmen", async () => {
    const serial = "FG-LATE-1", old = await ok(take({ partnerId: bakery, ...intake({ serialNumber: serial }), receive: true }));
    expect(old.ciId).toBeNull();
    expect((await ok(tech.get(`${R}/repair-intake/lookup?q=${serial}`), 200)).repairs).toMatchObject([{ id: old.id }]);
    const { ciId } = await ok(tech.call("POST", `${R}/repairs/${old.id}/device`, { type: "workstation" }, any));
    expect(await one("SELECT managed, status, serial_number FROM configuration_item WHERE id = $1", [ciId])).toEqual({ managed: false, status: "in_repair", serial_number: serial });
    expect((await code(tech.call("POST", `${R}/repairs/${old.id}/device`, { type: "workstation" }, any)))[0]).toBe(409);
    await finish(old.id, "Gereinigt");
    expect((await one("SELECT status FROM configuration_item WHERE id = $1", [ciId])).status).toBe("active");
    const overview = async () => (await ok(nord.get(`${R}/inventory/overview?partnerId=${bakery}&until=2027-12-31`), 200)) as Json, n0 = JSON.stringify(await overview());
    await ok(tech.call("PATCH", `${O}/ConfigurationItems(${ciId})`, { Managed: true }, any), 200);
    expect((await one("SELECT present FROM configuration_item WHERE id = $1", [ciId])).present).toBe(true);
    expect(JSON.stringify(await overview())).not.toBe(n0);
    // Dieselbe Seriennummer bei einem anderen Kunden: Hinweis, keine Vermischung
    const other = await ok(take({ customer: person(), ...intake({ serialNumber: serial }), device: { type: "workstation" } }));
    expect(other.ciId).not.toBe(ciId);
    expect((await history(other.ciId)).elsewhere).toMatchObject([{ ciId, managed: true, repairs: 1 }]);
    expect((await ok(tech.get(`${R}/repairs/${other.id}`), 200)).history).toMatchObject([{ id: old.id }]);
  });

  test("Die App nimmt Fremdgeräte auch aus der Warteschlange an; Wiederholung ändert nichts", async () => {
    const operation = { id: randomUUID(), action: "repair.create", data: { customer: person(), ...intake(), device: { type: "mobile" }, openTicket: true, receive: true } };
    const send = () => ok(tech.call("POST", `${R}/mobile/operations`, operation), 200), first = await send();
    expect(first.number).toMatch(/^70/);
    expect(await send()).toEqual({ ...first, replayed: true });
    expect(await ok(tech.get(`${R}/repairs/${first.id}`), 200)).toMatchObject({ status: "received", ciManaged: false, walkIn: true, taskNumber: expect.any(String) });
  });
});
