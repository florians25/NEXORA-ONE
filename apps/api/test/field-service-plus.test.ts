import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { localDay } from "@nexora/domain";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

/* eslint-disable @typescript-eslint/no-explicit-any -- Antworten der API werden Feld für Feld geprüft */
type Json = any;
const O = "/odata/v4", R = "/api/v1", M = `${R}/mobile`;
let sys: TestSystem;
let nord: TestClient, tech: TestClient, sued: TestClient, mara: TestClient, books: TestClient;
let bakery: string, alex: string, maraContact: string, plainContact: string, site: string;

const one = async (sql: string, ...values: unknown[]): Promise<Json> => (await sys.owner.query(sql, values)).rows[0];
const ok = (res: { status: number; body: Json }, status = 200) => { expect([res.status, res.body?.error ?? null]).toEqual([status, null]); return res.body; };
const op = (who: TestClient, action: string, target: string, data: object, id = randomUUID()) => who.call("POST", `${M}/operations`, { id, action, target, data });
const order = async (more: object = {}) => ok(await nord.call("POST", `${O}/ServiceOrders`, { PartnerID: bakery, SiteID: site, Title: "Kasse tauschen", Type: "onsite", ContactID: maraContact, ...more }), 201).ID as string;
const now = () => new Date().toISOString();
const tell = (id: string, data: object = {}, who = tech, key = randomUUID()) => op(who, "order.notify", id, { kind: "on_the_way", at: now(), ...data }, key);
const mail = (id: string) => one("SELECT m.* FROM service_order_notice n JOIN mail_outbound m ON m.event_key = 'visit-news:' || n.id WHERE n.order_id = $1 ORDER BY n.created_at DESC", id);
const outcome = async (id: string) => (await one("SELECT outcome FROM service_order_notice WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1", id)).outcome as string;
/** Beginn heute in Berlin, auch kurz vor Mitternacht */
const today = () => { const soon = Date.now() + 10 * 60_000, start = localDay(soon, "Europe/Berlin") === localDay(Date.now(), "Europe/Berlin") ? soon : Date.now() - 20 * 60_000; return { startsAt: new Date(start).toISOString(), endsAt: new Date(start + 60 * 60_000).toISOString() }; };
const book = async (id: string, time = today()) => ok(await nord.call("POST", `${R}/service-orders/${id}/appointments`, { technicianIds: [alex], ...time, overrideReason: "Test" }), 201);
const snapshotOrder = async (id: string, who = tech) => (ok(await who.get(`${M}/snapshot`)).orders as Json[]).find((o) => o.id === id);
const disable = async (events: string[]) => {
  const { version, events: _e, ...rest } = (await nord.get(`${R}/communication/notices`)).body;
  ok(await nord.call("PUT", `${R}/communication/notices`, { ...rest, disabledEvents: events }, { "if-match": `W/"${version}"` }));
};

beforeAll(async () => {
  sys = await startTestSystem();
  [nord, tech, sued, mara, books] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example", "buchhaltung@nordlicht.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
  bakery = (await one("SELECT id FROM business_partner WHERE name LIKE 'Bäckerei%'")).id;
  alex = (await one("SELECT id FROM app_user WHERE email = 'technik@nordlicht.example'")).id;
  site = (await one("SELECT id FROM site WHERE partner_id = $1 ORDER BY is_primary DESC LIMIT 1", bakery)).id;
  maraContact = (await one("SELECT id FROM contact WHERE partner_id = $1 AND lower(email) = 'mara@lindental.example'", bakery))?.id
    ?? ok(await nord.call("POST", `${O}/Contacts`, { PartnerID: bakery, FirstName: "Mara", LastName: "Lindental", Email: "mara@lindental.example" }), 201).ID;
  plainContact = ok(await nord.call("POST", `${O}/Contacts`, { PartnerID: bakery, FirstName: "Ole", LastName: "Ohneadresse", Mobile: "0151 5550101" }), 201).ID;
  await sys.owner.query("UPDATE mail_settings SET mode = 'record', bound_origin = $1, from_address = 'service@nordlicht.example', from_name = 'Nordlicht'", [sys.config.publicUrl.origin]);
});
afterAll(async () => { await sys?.stop(); });

describe("Meldungen von unterwegs", () => {
  test("Unterwegs: Kunde mit Zugang erhält E-Mail und Hinweis, der Auftrag führt sie, eine Wiederholung sendet nichts", async () => {
    const id = await order({ LeadID: alex }), key = randomUUID(), at = now();
    const first = ok(await tell(id, { minutes: 20, at }, tech, key));
    expect(first).toMatchObject({ replayed: false });
    expect(ok(await tell(id, { minutes: 20, at }, tech, key))).toEqual({ ...first, replayed: true });
    const sent = await mail(id);
    expect(sent).toMatchObject({ recipient: "mara@lindental.example", template: "customer_visit_on_the_way", status: "recorded", partner_id: bakery });
    expect(sent.body).toMatch(/Voraussichtliche Ankunft: gegen \d\d:\d\d Uhr/);
    expect(sent.body).toContain("Kasse tauschen");
    expect((await one("SELECT count(*)::int AS n FROM mail_outbound WHERE template = 'customer_visit_on_the_way'")).n).toBe(1);
    const bell = (await mara.get(`${R}/notifications?event=visit&limit=50`)).body.value.filter((n: Json) => n.data.kind === "on_the_way");
    expect(bell).toHaveLength(1);
    expect((await snapshotOrder(id)).notices).toEqual([expect.objectContaining({ kind: "on_the_way", minutes: 20, outcome: "recorded", by: "Alex Brandt" })]);
    // Zweites Tippen mit neuer Kennung: kein zweites Mal beim Kunden
    expect((await tell(id, { minutes: 20 })).body.error.code).toBe("VISIT_NEWS_REPEATED");
    expect((await one("SELECT count(*)::int AS n FROM audit_event WHERE entity = 'service_order_notice'")).n).toBe(1);
    // Der Postausgang schreibt den weiteren Weg fort
    await sys.owner.query("UPDATE mail_outbound SET status = 'failed' WHERE id = $1", [sent.id]);
    expect((await snapshotOrder(id)).notices[0].outcome).toBe("failed");
  });

  test("Verspätung braucht einen heutigen Termin und nennt alten und neuen Beginn", async () => {
    const id = await order();
    expect((await tell(id, { kind: "delayed", minutes: 30 })).body.error.code).toBe("VISIT_NOT_TODAY");
    expect((await tell(id, { kind: "delayed" })).status).toBe(400);
    await book(id);
    ok(await tell(id, { kind: "delayed", minutes: 30 }));
    const sent = await mail(id);
    expect(sent.subject).toBe("Wir verspäten uns um etwa 30 Minuten");
    expect(sent.body).toMatch(/Voraussichtliche Ankunft: gegen \d\d:\d\d Uhr\nVereinbart war: .+/);
    expect(sent.body).not.toContain("{{");
  });

  test("Sagt, wenn den Kunden nichts erreicht: keine Adresse, abgeschaltet, Versand aus", async () => {
    await sys.owner.query("UPDATE business_partner SET email = '' WHERE id = $1", [bakery]);
    const plain = await order({ ContactID: plainContact, LeadID: alex });
    ok(await tell(plain));
    expect(await mail(plain)).toBeUndefined();
    expect((await snapshotOrder(plain)).notices[0]).toMatchObject({ outcome: "no_address", minutes: null, arrivalAt: null });
    // Ohne Ansprechpartner mit Adresse gilt die des Kunden
    await sys.owner.query("UPDATE business_partner SET email = 'zentrale@lindental.example' WHERE id = $1", [bakery]);
    const central = await order({ ContactID: plainContact });
    ok(await tell(central));
    expect(await mail(central)).toMatchObject({ recipient: "zentrale@lindental.example" });

    await disable(["visit_on_the_way"]);
    const off = await order();
    ok(await tell(off));
    expect([await outcome(off), await mail(off)]).toEqual(["disabled", undefined]);
    await disable([]);
    await sys.owner.query("UPDATE mail_settings SET mode = 'off'");
    const silent = await order({ ContactID: plainContact }), account = await order();
    ok(await tell(silent)); ok(await tell(account));
    expect([await outcome(silent), await outcome(account)]).toEqual(["off", "portal"]);
    await sys.owner.query("UPDATE mail_settings SET mode = 'record'");
  });

  test("Zu alte Meldung, erledigter und fremder Auftrag, fehlendes Recht", async () => {
    const id = await order();
    expect((await tell(id, { at: new Date(Date.now() - 40 * 60_000).toISOString() })).body.error.code).toBe("VISIT_NEWS_OLD");
    expect((await tell(id, {}, sued)).status).toBe(404);
    expect((await tell(id, {}, books)).status).toBe(403);
    expect((await tell(id, {}, mara)).status).toBe(403);
    await sys.owner.query("UPDATE service_order SET status = 'cancelled' WHERE id = $1", [id]);
    expect((await tell(id)).body.error.code).toBe("ORDER_CLOSED");
    expect((await one("SELECT count(*)::int AS n FROM service_order_notice WHERE order_id = $1", id)).n).toBe(0);
  });
});

describe("Folgeauftrag", () => {
  test("übernimmt Kunde, Ort, Ansprechpartner, Ticket und Geräte, merkt die Herkunft und entsteht genau einmal", async () => {
    const ticket = ok(await tech.call("POST", `${O}/Tickets`, { Type: "incident", PartnerID: bakery, Title: "Kasse defekt", Description: "Startet nicht" }), 201).ID;
    const id = await order({ TicketID: ticket, Priority: 2 });
    const device = ok(await tech.call("POST", `${O}/ConfigurationItems`, { PartnerID: bakery, Name: "Kasse 1", Type: "other" }), 201).ID;
    ok(await tech.call("POST", `${O}/ServiceOrderAssets`, { OrderID: id, CiID: device }), 201);
    const key = randomUUID(), body = { title: "Ersatzteil einbauen", description: "Netzteil bestellt", dueOn: "2027-02-01", plannedMinutes: 45, mine: true, assets: true };
    const made = ok(await op(tech, "order.followup", id, body, key));
    expect(made.number).toMatch(/^15\d{5}$/);
    expect(ok(await op(tech, "order.followup", id, body, key))).toEqual({ ...made, replayed: true });
    const row = await one("SELECT * FROM service_order WHERE id = $1", made.id);
    expect(row).toMatchObject({ partner_id: bakery, site_id: site, contact_id: maraContact, task_id: ticket, origin_id: id, lead_id: alex, priority: 2, type: "onsite", planned_minutes: 45, status: "new" });
    const seen = await snapshotOrder(made.id), origin = (await one("SELECT number FROM service_order WHERE id = $1", id)).number;
    expect(seen).toMatchObject({ originId: id, originNumber: origin, assets: [expect.objectContaining({ id: device })] });
    // Der Stand aus der Antwort taugt für die nächste Änderung
    expect(made.etag).toBe(`W/"${seen.version}"`);
    // Auch aus einem fertigen Auftrag, aber nie über Mandanten
    await sys.owner.query("UPDATE service_order SET status = 'completed', work_summary = 'x', completed_at = now() WHERE id = $1", [id]);
    ok(await op(tech, "order.followup", id, { title: "Nachkontrolle" }));
    expect((await op(sued, "order.followup", id, { title: "Fremd" })).status).toBe(404);
    expect((await op(books, "order.followup", id, { title: "Ohne Recht" })).status).toBe(403);
    expect((await op(tech, "order.followup", id, { title: "" })).status).toBe(400);
  });
});

describe("Kundenakte für unterwegs", () => {
  test("zeigt Kontakte, Orte, Einsätze, Tickets, Geräte und Kontingente; Finanzen nur mit Recht", async () => {
    const file = ok(await tech.get(`${M}/customers/${bakery}`));
    expect(file).toMatchObject({ id: bakery, name: expect.stringContaining("Bäckerei"), blocked: false });
    expect(file.contacts).toEqual(expect.arrayContaining([expect.objectContaining({ name: "Ole Ohneadresse", mobile: "0151 5550101", email: "" })]));
    expect(file.sites.map((s: Json) => s.id)).toContain(site);
    expect(file.visits).toEqual(expect.arrayContaining([expect.objectContaining({ title: "Kasse tauschen", status: "completed" })]));
    expect(file.orders).toEqual(expect.arrayContaining([expect.objectContaining({ title: "Nachkontrolle" })]));
    expect(file.tickets).toEqual(expect.arrayContaining([expect.objectContaining({ title: "Kasse defekt" })]));
    expect(file.devices).toEqual(expect.arrayContaining([expect.objectContaining({ name: "Kasse 1" })]));
    expect(Array.isArray(file.contracts) && Array.isArray(file.accounts)).toBe(true);
    for (const a of file.accounts) expect([typeof a.free, a.unit]).toEqual(["string", expect.stringMatching(/^(time|money)$/)]);
    expect(file).not.toHaveProperty("finance");
    expect(ok(await nord.get(`${M}/customers/${bakery}`)).finance).toMatchObject({ open: expect.any(String), overdue: expect.any(String) });
    expect(JSON.stringify(file)).not.toMatch(/internalNote|internal_note/);
  });
  test("weder Kunden noch fremde Mandanten kommen heran", async () => {
    expect((await sued.get(`${M}/customers/${bakery}`)).status).toBe(404);
    expect((await mara.get(`${M}/customers/${bakery}`)).status).toBe(403);
    expect((await nord.get(`${M}/customers/keine-kennung`)).status).toBe(400);
  });
});
