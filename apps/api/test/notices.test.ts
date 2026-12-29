import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { CUSTOMER_NOTICES, localDay } from "@nexora/domain";
import { periodText } from "../src/modules/communication/notices.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

/* eslint-disable @typescript-eslint/no-explicit-any -- Antworten der API werden Feld für Feld geprüft */
type Json = any;
let sys: TestSystem;
let nord: TestClient, sued: TestClient, mara: TestClient, jonas: TestClient, tech: TestClient, books: TestClient;
let tenant: string, bakery: string, alex: string, kim: string, maraContact: string, plainContact: string;
const O = "/odata/v4", R = "/api/v1", N = `${R}/communication/notices`, any = { "if-match": "*" }, INTERNAL = "Interne Bemerkung 4711";

// Gegenstelle ist ein lokaler Testserver
const received: string[] = [];
const smtp = new SMTPServer({ authOptional: true, disabledCommands: ["STARTTLS", "AUTH"], onData(stream, session, done) { stream.resume().on("end", () => { received.push(...session.envelope.rcptTo.map((r) => r.address)); done(); }); } });

const one = async (sql: string, values: unknown[] = []): Promise<Json> => (await sys.owner.query(sql, values)).rows[0];
const all = async (sql: string, values: unknown[] = []): Promise<Json[]> => (await sys.owner.query(sql, values)).rows;
const ok = (res: { status: number; body: Json }, status = 201) => { expect([res.status, res.body?.error ?? null]).toEqual([status, null]); return res.body; };
const save = async (change: object, who = nord) => {
  const { version, events, ...rest } = (await nord.get(N)).body;
  return who.call("PUT", N, { ...rest, disabledEvents: events.filter((e: Json) => !e.active).map((e: Json) => e.key), ...change }, { "if-match": `W/"${version}"` });
};
let mailCursor = 0;
/** Seit dem letzten Aufruf erzeugte E-Mails, nach vollständiger Abarbeitung */
const mails = async (): Promise<Json[]> => {
  await sys.worker.drain();
  const rows = await all("SELECT template, recipient, subject, body, partner_id, task_id FROM mail_outbound WHERE tenant_id = $1 ORDER BY created_at, template, recipient", [tenant]);
  return rows.slice(mailCursor, mailCursor = rows.length);
};
const brief = (rows: Json[]) => rows.map((m) => `${m.template} ${m.recipient}`).sort();
const notices = async (who: TestClient, event: string): Promise<Json[]> => (await who.get(`${R}/notifications?event=${event}&limit=200`)).body.value;
const order = async (more: object = {}) => ok(await nord.call("POST", `${O}/ServiceOrders`, { PartnerID: bakery, Title: "Kasse tauschen", Type: "onsite", ContactID: maraContact, ...more })).ID as string;
/** Uhrzeiten in Berlin, 2027-10-xx mit Sommerzeit */
const slot = (day: string, from: string, to: string, zone = "+02:00") => ({ startsAt: `${day}T${from}:00${zone}`, endsAt: `${day}T${to}:00${zone}` });
const book = async (id: string, time: object, technicianIds = [alex], more: object = {}) => ok(await nord.call("POST", `${R}/service-orders/${id}/appointments`, { technicianIds, ...time, overrideReason: "Test", ...more })).id as string;
const put = async (id: string, time: object, technicianIds = [alex], who = nord) => ok(await who.call("PUT", `${R}/appointments/${id}`, { technicianIds, ...time, overrideReason: "Test" }, any), 200);
const cancel = async (id: string, reason: string) => ok(await nord.call("POST", `${R}/appointments/${id}/cancel`, { reason }, any), 204);

beforeAll(async () => {
  await new Promise<void>((done) => { smtp.listen(0, "127.0.0.1", done); });
  sys = await startTestSystem();
  [nord, sued, mara, jonas, tech, books] = await Promise.all(["inhaber@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example", "jonas@lindental.example", "technik@nordlicht.example", "buchhaltung@nordlicht.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient, TestClient];
  ({ id: bakery, tenant_id: tenant } = await one("SELECT id, tenant_id FROM business_partner WHERE name LIKE 'Bäckerei%'"));
  [alex, kim] = await Promise.all(["technik@nordlicht.example", "inhaber@nordlicht.example"].map(async (e) => (await one("SELECT id FROM app_user WHERE email = $1", [e])).id)) as [string, string];
  maraContact = (await one("SELECT id FROM contact WHERE partner_id = $1 AND lower(email) = 'mara@lindental.example'", [bakery]))?.id
    ?? ok(await nord.call("POST", `${O}/Contacts`, { PartnerID: bakery, FirstName: "Mara", LastName: "Lindental", Email: "mara@lindental.example" })).ID;
  plainContact = ok(await nord.call("POST", `${O}/Contacts`, { PartnerID: bakery, FirstName: "Ole", LastName: "Ohnezugang", Email: "ole@lindental.example" })).ID;
  await sys.worker.drain();
  await sys.owner.query("DELETE FROM job WHERE status = 'queued'");
  await sys.owner.query("UPDATE mail_settings SET mode = 'record', bound_origin = $1, from_address = 'service@nordlicht.example', from_name = 'Nordlicht'", [sys.config.publicUrl.origin]);
  ok(await save({ settleMinutes: 0 }), 200);
});
afterAll(async () => { await sys?.stop(); await new Promise<void>((done) => { smtp.close(done); }); });
beforeEach(async () => { await mails(); });

describe("Einstellungen", () => {
  test("nur mit Recht, nur mit aktueller Version, Grenzen geprüft, jeder Mandant ausgestattet", async () => {
    const before = ok(await nord.get(N), 200);
    expect(before).toMatchObject({ settleMinutes: 0, reminderHours: 24, replaceDays: 90, leaseDays: 90, warrantyDays: 30 });
    expect(before.events.map((e: Json) => e.key)).toEqual([...CUSTOMER_NOTICES]);
    for (const who of [mara, tech, books]) expect([(await who.get(N)).status, (await save({}, who)).status]).toEqual([403, 403]);
    const { version: _v, events: _e, ...body } = before;
    expect((await nord.call("PUT", N, { ...body, disabledEvents: [] })).status).toBe(428);
    expect((await nord.call("PUT", N, { ...body, disabledEvents: [] }, { "if-match": 'W/"999"' })).status).toBe(412);
    for (const bad of [{ settleMinutes: 61 }, { reminderHours: 0 }, { leaseDays: 366 }, { disabledEvents: ["ticket_created"] }]) expect((await save(bad)).status).toBe(400);
    // Änderungen wirken nur im eigenen Mandanten und stehen im Protokoll
    ok(await save({ reminderHours: 48 }), 200);
    expect((await sued.get(N)).body.reminderHours).toBe(24);
    expect((await one("SELECT count(*)::int AS n FROM audit_event WHERE entity = 'notice_settings' AND changes ? 'reminder_hours'")).n).toBeGreaterThan(0);
    ok(await save({ reminderHours: 24 }), 200);
    expect((await one("SELECT count(*)::int AS n FROM tenant t WHERE NOT EXISTS (SELECT 1 FROM notice_settings s WHERE s.tenant_id = t.id)")).n).toBe(0);
  });
  test("Vorschau und eigene Texte der neuen Vorlagen", async () => {
    const list = (await nord.get(`${R}/communication/templates`)).body.value as Json[];
    for (const t of list.filter((x) => /visit|repair|decision|inventory/.test(x.key))) {
      const { subject, body } = ok(await nord.call("POST", `${R}/communication/templates/${t.key}/${t.language}/preview`, { subject: t.subject, body: t.body }), 200);
      expect([t.key, `${subject}\n${body}`.includes("{{"), /: *(\n|$)/.test(body.replace(/:\n\n/g, ""))]).toEqual([t.key, false, false]);
    }
  });
});

describe("Termine", () => {
  test("geplant, dreimal verschoben, zurückverschoben, abgesagt: je Ruhephase höchstens eine Nachricht mit dem letzten Stand", async () => {
    const id = await order(), a = await book(id, slot("2027-10-05", "09:00", "10:00"), [alex], { note: "Bitte Zugang freihalten" });
    let sent = await mails();
    expect(brief(sent)).toEqual(["customer_visit_planned mara@lindental.example", "staff_visit technik@nordlicht.example"]);
    const mail = sent.find((m) => m.template === "customer_visit_planned");
    expect(mail.subject).toBe("Ihr Termin: Dienstag, 5. Oktober 2027, 09:00–10:00 Uhr");
    expect(mail.body).toContain("Bitte Zugang freihalten");
    expect(mail.body).toContain(`visits/${id}`);
    expect(mail.body).not.toContain("Test\n");
    expect(mail.partner_id).toBe(bakery);
    expect((await notices(mara, "visit"))[0]).toMatchObject({ ticketId: null, data: { kind: "planned", route: `visits/${id}`, startsAt: "2027-10-05T07:00:00.000Z" } });
    expect((await notices(tech, "visit"))[0].data).toMatchObject({ kind: "assigned", route: `orders/${id}`, partner: "Bäckerei Lindental GmbH" });

    for (const day of ["06", "07", "08"]) await put(a, slot(`2027-10-${day}`, "09:00", "10:00"));
    expect((await one("SELECT count(*)::int AS n FROM job WHERE kind = 'visit.notice' AND ref_id = $1", [a])).n).toBe(1);
    sent = await mails();
    expect(brief(sent)).toEqual(["customer_visit_moved mara@lindental.example", "staff_visit technik@nordlicht.example"]);
    for (const m of sent) { expect(m.body).toContain("Freitag, 8. Oktober 2027, 09:00–10:00 Uhr"); expect(m.body).toContain("Bisher: Dienstag, 5. Oktober 2027"); expect(m.body).not.toContain("6. Oktober"); }

    await put(a, slot("2027-10-09", "09:00", "10:00"));
    await put(a, slot("2027-10-08", "09:00", "10:00"));
    expect(await mails()).toEqual([]);

    await put(a, slot("2027-10-11", "09:00", "10:00"));
    await cancel(a, "Techniker erkrankt");
    sent = await mails();
    expect(brief(sent)).toEqual(["customer_visit_cancelled mara@lindental.example", "staff_visit technik@nordlicht.example"]);
    // Abgesagt wird der Termin, den der Kunde kannte, nicht der nie gemeldete Zwischenstand
    expect(sent[0].body).toContain("Freitag, 8. Oktober 2027");
    expect(sent[0].body).toContain("Grund: Techniker erkrankt");
    expect((await one("SELECT count(*)::int AS n FROM appointment_notice WHERE appointment_id = $1", [a])).n).toBe(0);
  });
  test("geplant und vor der Meldung abgesagt: niemand erfährt davon", async () => {
    const a = await book(await order(), slot("2027-10-12", "09:00", "10:00"));
    await cancel(a, "Doppelt angelegt");
    expect(await mails()).toEqual([]);
  });
  test("Ruhezeit: der Auftrag wartet und jede Änderung schiebt ihn hinaus", async () => {
    ok(await save({ settleMinutes: 10 }), 200);
    const a = await book(await order(), slot("2027-10-13", "09:00", "10:00")), run = async () => (await one("SELECT run_at, extract(epoch FROM run_at - now()) / 60 AS min FROM job WHERE key = $1", [`visit.notice:${a}`]));
    const first = await run();
    expect(Number(first.min)).toBeGreaterThan(9);
    expect(await mails()).toEqual([]);
    await put(a, slot("2027-10-13", "10:00", "11:00"));
    expect((await run()).run_at.getTime()).toBeGreaterThan(first.run_at.getTime());
    ok(await save({ settleMinutes: 0 }), 200);
    await put(a, slot("2027-10-13", "11:00", "12:00"));
    expect(brief(await mails())).toEqual(["customer_visit_planned mara@lindental.example", "staff_visit technik@nordlicht.example"]);
  });
  test("Zurückgerollte Änderung hinterlässt keinen Auftrag", async () => {
    const id = await order(), a = await book(id, slot("2027-10-14", "09:00", "10:00"));
    await mails();
    const jobs = async () => one("SELECT count(*)::int AS n, count(*) FILTER (WHERE status = 'queued')::int AS open FROM job WHERE kind = 'visit.notice'"), before = await jobs();
    const c = await sys.owner.connect();
    try { await c.query("BEGIN"); await c.query("UPDATE appointment SET starts_at = starts_at + interval '1 day', ends_at = ends_at + interval '1 day' WHERE id = $1", [a]); await c.query("ROLLBACK"); } finally { c.release(); }
    expect((await nord.call("POST", `${R}/service-orders/${id}/appointments`, { technicianIds: ["00000000-0000-4000-8000-000000000000"], ...slot("2027-10-15", "09:00", "10:00") })).status).toBe(409);
    expect(await jobs()).toEqual(before);
    expect(await mails()).toEqual([]);
  });
  test("Änderung während der Zustellung: der laufende Durchgang verfällt, gemeldet wird der neue Stand", async () => {
    const a = await book(await order(), slot("2027-10-18", "09:00", "10:00"));
    const claimed = await one("UPDATE job SET status = 'running', attempts = 1, locked_until = now() + interval '5 minutes', lock_token = gen_random_uuid() WHERE key = $1 RETURNING lock_token", [`visit.notice:${a}`]);
    await put(a, slot("2027-10-19", "09:00", "10:00"));
    expect(await one("SELECT status, lock_token FROM job WHERE key = $1", [`visit.notice:${a}`])).toEqual({ status: "queued", lock_token: null });
    expect(claimed.lock_token).toBeTruthy();
    const sent = await mails();
    expect(sent).toHaveLength(2);
    expect(sent[0].body).toContain("19. Oktober 2027");
  });
  test("Bestätigung: im Portal still, telefonisch und angenommener Vorschlag mit Nachricht", async () => {
    const a = await book(await order(), slot("2027-10-20", "09:00", "10:00")), answer = (who: TestClient, body: object) => who.call("POST", `${R}/appointments/${a}/response`, body, any);
    await mails();
    ok(await answer(mara, { answer: "confirm" }), 204);
    expect(await mails()).toEqual([]);
    // Ein Vorschlag geht an alle, die disponieren, auch ein zweiter anderer; derselbe noch einmal nicht
    for (const [day, times] of [["2027-10-20", 1], ["2027-10-21", 1], ["2027-10-21", 0]] as const) {
      ok(await answer(mara, { answer: "propose", ...slot(day, "14:00", "15:00") }), 204);
      const sent = await mails();
      expect(sent.filter((m) => m.recipient === "inhaber@nordlicht.example").map((m) => [m.template, m.subject.includes("Terminvorschlag"), m.body.includes("14:00")])).toEqual(Array(times).fill(["staff_visit", true, true]));
      expect(sent.filter((m) => !m.recipient.endsWith("@nordlicht.example"))).toEqual([]);
    }
    await put(a, slot("2027-10-21", "14:00", "15:00"));
    expect(brief(await mails())).toEqual(["customer_visit_confirmed mara@lindental.example", "staff_visit technik@nordlicht.example"]);
    const b = await book(await order(), slot("2027-10-22", "09:00", "10:00"));
    await mails();
    ok(await nord.call("POST", `${R}/appointments/${b}/response`, { answer: "confirm", name: "Mara am Telefon" }, any), 204);
    expect(brief(await mails())).toEqual(["customer_visit_confirmed mara@lindental.example"]);
  });
  test("Team: umbesetzt, eigene Änderung bleibt still, eigene Einstellung gilt", async () => {
    const id = await order(), a = await book(id, slot("2027-10-25", "09:00", "10:00"));
    await mails();
    await put(a, slot("2027-10-25", "09:00", "10:00"), [kim]);
    // Kim hat selbst umbesetzt und erhält nichts; Alex ist nicht mehr dabei; für den Kunden ändert sich nichts
    const sent = await mails();
    expect(brief(sent)).toEqual(["staff_visit technik@nordlicht.example"]);
    expect(sent[0].subject).toContain("Einsatz abgesagt");
    ok(await tech.call("PUT", `${R}/me/notification-preferences/visit`, { app: true, email: false }), 204);
    await put(a, slot("2027-10-25", "09:00", "10:00"), [kim, alex]);
    expect(await mails()).toEqual([]);
    expect((await notices(tech, "visit"))[0].data).toMatchObject({ kind: "assigned", number: expect.stringMatching(/^SA-/) });
    ok(await tech.call("PUT", `${R}/me/notification-preferences/visit`, { app: true, email: true }), 204);
  });
  test("abgeschaltetes Ereignis: weder E-Mail noch Hinweis, spätere Meldungen beziehen sich auf den letzten Stand", async () => {
    ok(await save({ disabledEvents: ["visit_moved"] }), 200);
    const a = await book(await order(), slot("2027-10-26", "09:00", "10:00"));
    await mails();
    const count = (await notices(mara, "visit")).length;
    await put(a, slot("2027-10-27", "09:00", "10:00"));
    expect(brief(await mails())).toEqual(["staff_visit technik@nordlicht.example"]);
    expect(await notices(mara, "visit")).toHaveLength(count);
    ok(await save({ disabledEvents: [] }), 200);
    expect(await mails()).toEqual([]);
  });
  test("Empfänger: Kontakt ohne Zugang, Ansprechpartner des Tickets, ohne Kontakt niemand; Auftrag storniert sagt ab", async () => {
    const id = await order({ ContactID: plainContact });
    await book(id, slot("2027-11-02", "09:00", "10:00", "+01:00"));
    expect(brief(await mails())).toEqual(["customer_visit_planned ole@lindental.example", "staff_visit technik@nordlicht.example"]);
    ok(await nord.call("POST", `${R}/service-orders/${id}/status`, { status: "cancelled", note: INTERNAL }, any), 204);
    const sent = await mails();
    expect(brief(sent)).toEqual(["customer_visit_cancelled ole@lindental.example", "staff_visit technik@nordlicht.example"]);
    for (const m of sent) expect(m.body).not.toContain(INTERNAL);
    const ticket = ok(await mara.call("POST", `${O}/Tickets`, { Type: "incident", Title: "Kasse defekt", Description: "x" })).ID as string;
    const linked = await order({ ContactID: null, TicketID: ticket });
    await mails();
    await book(linked, slot("2027-11-03", "09:00", "10:00", "+01:00"));
    const threaded = (await mails()).filter((m) => m.template.startsWith("customer_visit"));
    expect(threaded).toEqual([expect.objectContaining({ recipient: "mara@lindental.example", task_id: ticket })]);
    await book(await order({ ContactID: null }), slot("2027-11-04", "09:00", "10:00", "+01:00"));
    expect(brief(await mails())).toEqual(["staff_visit technik@nordlicht.example"]);
  });
  test("Erinnerung genau einmal, nach Verschiebung erneut, nicht direkt nach der Mitteilung", async () => {
    const at = (hours: number) => ({ startsAt: new Date(Date.now() + hours * 3_600_000).toISOString(), endsAt: new Date(Date.now() + (hours + 1) * 3_600_000).toISOString() });
    const a = await book(await order(), at(20)), customer = async () => brief((await mails()).filter((m) => m.template.startsWith("customer_")));
    expect(await customer()).toEqual(["customer_visit_planned mara@lindental.example"]);
    expect(await customer()).toEqual([]);
    const earlier = () => sys.owner.query("UPDATE appointment_notice SET told_at = now() - interval '3 days' WHERE appointment_id = $1", [a]);
    await earlier();
    expect(await customer()).toEqual(["customer_visit_reminder mara@lindental.example"]);
    expect(await customer()).toEqual([]);
    await put(a, at(22));
    expect(await customer()).toEqual(["customer_visit_moved mara@lindental.example"]);
    await earlier();
    expect(await customer()).toEqual(["customer_visit_reminder mara@lindental.example"]);
    // Zwischen Einreihen und Ausführung abgesagt
    await sys.owner.query("UPDATE job SET status = 'queued', finished_at = NULL WHERE kind = 'visit.remind' AND ref_id = $1", [a]);
    await sys.owner.query("DELETE FROM mail_outbound WHERE template = 'customer_visit_reminder'");
    mailCursor = (await one("SELECT count(*)::int AS n FROM mail_outbound WHERE tenant_id = $1", [tenant])).n;
    await cancel(a, "Entfällt");
    expect(await customer()).toEqual(["customer_visit_cancelled mara@lindental.example"]);
  });
  test("Zeitumstellung: Vorlauf in Ortszeit, Zeiten in Berlin", async () => {
    const at = async (start: string, hours = 24) => (await one("SELECT visit_remind_at($1, $2, 'Europe/Berlin') AS t", [start, hours])).t.toISOString();
    // 28.03.2027 beginnt die Sommerzeit, 31.10.2027 endet sie: jeweils 9 Uhr am Vortag
    expect(await at("2027-03-28T09:00:00+02:00")).toBe("2027-03-27T08:00:00.000Z");
    expect(await at("2027-10-31T09:00:00+01:00")).toBe("2027-10-30T07:00:00.000Z");
    const text = (from: string, to: string, language: "de" | "en" = "de") => periodText(new Date(from), new Date(to), language, "Europe/Berlin");
    expect(text("2027-03-28T07:00:00Z", "2027-03-28T08:00:00Z")).toBe("Sonntag, 28. März 2027, 09:00–10:00 Uhr");
    expect(text("2027-10-31T08:00:00Z", "2027-10-31T09:00:00Z")).toBe("Sonntag, 31. Oktober 2027, 09:00–10:00 Uhr");
    expect(text("2027-10-30T20:00:00Z", "2027-10-31T01:00:00Z")).toBe("Samstag, 30. Oktober 2027, 22:00 Uhr – Sonntag, 31. Oktober 2027, 02:00 Uhr");
    expect(text("2027-10-31T08:00:00Z", "2027-10-31T09:00:00Z", "en")).toContain("09:00–10:00");
  });
});

describe("Reparatur", () => {
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
  const post = (url: string, body: object, who = nord) => who.call("POST", `${R}/${url}`, body, any);
  const repair = async (device: string, contactId: string | null = maraContact) => {
    const { id } = ok(await post("repairs", { partnerId: bakery, contactId, deviceName: device, manufacturer: "Nordbook", model: "14 Pro", serialNumber: `S-${device}`, symptom: "Startet nicht", accessories: "Netzteil", condition: "Kratzer", backupDuty: "customer", accessDuty: "not_needed", internalNote: INTERNAL, receive: true }));
    ok(await post(`repairs/${id}/status`, { status: "diagnosis" }), 200);
    ok(await nord.call("PATCH", `${R}/repairs/${id}`, { diagnosis: "Netzteil defekt", assigneeId: alex }, any), 200);
    return id as string;
  };
  const estimate = async (id: string, price: string) => ok(await post(`repairs/${id}/estimates`, { validUntil: "2027-12-31", items: [{ productId: (await one("SELECT id FROM product WHERE name = 'Werkstattarbeit'")).id, quantity: "1", unitPrice: price }] }));
  test("Voranschlag, Entscheidung, abholbereit, zurückgegeben", async () => {
    const id = await repair("Notebook A");
    expect(await mails()).toEqual([]);
    await estimate(id, "90");
    await estimate(id, "100");
    let sent = await mails();
    expect(brief(sent)).toEqual(["customer_repair_estimate mara@lindental.example"]);
    expect(sent[0].body).toContain("119,00 €");
    expect(sent[0].body).toContain("gilt bis 31.12.2027");
    const seen = ok(await mara.get(`${R}/portal/repairs/${id}`), 200);
    ok(await mara.call("POST", `${R}/portal/repairs/${id}/estimate-decision`, { decision: "accept", name: "Mara", estimateId: seen.estimate.id, sha256: seen.estimate.sha256 }), 200);
    sent = await mails();
    expect(brief(sent)).toEqual(["staff_decision technik@nordlicht.example"]);
    expect(sent[0]).toMatchObject({ subject: expect.stringContaining("Voranschlag freigegeben"), body: expect.stringContaining(`/#/workshop/repairs/${id}`) });

    ok(await post(`repairs/${id}/status`, { status: "ready", outcome: "no_fault", note: INTERNAL }), 200);
    sent = await mails();
    expect(brief(sent)).toEqual(["customer_repair_ready mara@lindental.example"]);
    expect(sent[0].body).toContain("Ergebnis: kein Fehler gefunden");
    expect((await notices(mara, "repair_update"))[0]).toMatchObject({ data: { kind: "ready", route: `repairs/${id}` } });
    ok(await post(`repairs/${id}/handover`, { way: "pickup", signature: PNG, name: "Mara", handedOverAt: new Date(Date.now() - 60_000).toISOString(), accessories: "Netzteil" }), 200);
    sent = await mails();
    expect(brief(sent)).toEqual(["customer_repair_returned mara@lindental.example"]);
    expect(sent[0].body).toContain("(Abholung)");
    for (const m of await all("SELECT subject, body FROM mail_outbound WHERE audience = 'customer'")) expect(`${m.subject}${m.body}`).not.toContain(INTERNAL);
    // Das Team sieht dieses Kundenereignis nicht in seinen Einstellungen
    expect((await tech.get(`${R}/me/notification-preferences`)).body.value.map((e: Json) => e.event)).not.toContain("repair_update");
    expect((await jonas.get(`${R}/me/notification-preferences`)).body.value.map((e: Json) => e.event)).toContain("repair_update");
  });
  test("rasch entschieden oder übergeben: nur das Letzte zählt", async () => {
    const id = await repair("Notebook B");
    await estimate(id, "50");
    const seen = ok(await mara.get(`${R}/portal/repairs/${id}`), 200);
    ok(await mara.call("POST", `${R}/portal/repairs/${id}/estimate-decision`, { decision: "reject", name: "Mara", estimateId: seen.estimate.id, sha256: seen.estimate.sha256 }), 200);
    expect(brief(await mails())).toEqual(["staff_decision technik@nordlicht.example"]);
    const row = await one("SELECT status FROM repair_order WHERE id = $1", [id]);
    if (row.status !== "ready") ok(await post(`repairs/${id}/status`, { status: "ready", outcome: "declined", note: "-" }), 200);
    ok(await post(`repairs/${id}/handover`, { way: "shipping", name: "Paketdienst", handedOverAt: new Date(Date.now() - 60_000).toISOString(), accessories: "", trackingNumber: "1" }), 200);
    expect(brief(await mails())).toEqual(["customer_repair_returned mara@lindental.example"]);
  });
});

describe("Inventar", () => {
  const day = (offset: number) => localDay(Date.now() + offset * 86_400_000, "Europe/Berlin");
  const asset = async (name: string, more: object) => ok(await nord.call("POST", `${O}/ConfigurationItems`, { PartnerID: bakery, Name: name, Type: "workstation", Status: "active", ...more })).ID as string;
  /** Der nächste Tag, ohne auf ihn zu warten */
  const nextRun = async () => { await sys.owner.query("INSERT INTO job (tenant_id, kind, key) SELECT $1::uuid, 'inventory.remind', 'inventory.remind:test:' || gen_random_uuid()", [tenant]); return (await mails()).filter((m) => m.template === "staff_inventory"); };
  test("je Gerät und Anlass genau einmal, je Person zusammengefasst, sonst an das Recht", async () => {
    await nextRun();
    await asset("Tausch", { ReplaceOn: day(30), StewardID: alex });
    await asset("Leasing", { Ownership: "leased", OwnershipUntil: day(60), WarrantyUntil: day(10), StewardID: alex });
    await asset("Später", { ReplaceOn: day(200), WarrantyUntil: day(-5), StewardID: alex });
    await asset("Kundeneigen", { Ownership: "customer", ReplaceOn: day(400), StewardID: alex });
    const gone = await asset("Ausgemustert", { ReplaceOn: day(5), StewardID: alex });
    await sys.owner.query("UPDATE configuration_item SET status = 'retired' WHERE id = $1", [gone]);
    let sent = await nextRun();
    expect(brief(sent)).toEqual(["staff_inventory technik@nordlicht.example"]);
    expect(sent[0].subject).toBe("Inventar: 3 Fristen");
    for (const text of ["Garantie endet am", "Ersatz fällig am", "Leasing endet am"]) expect(sent[0].body).toContain(text);
    expect(sent[0].body).not.toMatch(/Später|Ausgemustert|Kundeneigen/);
    expect((await notices(tech, "inventory_due"))[0].data).toMatchObject({ count: 3, replace: 1, lease: 1, warranty: 1, route: "assets" });
    expect(await nextRun()).toEqual([]);
    // Neues Datum ist ein neuer Anlass; ohne zuständige Person geht es an alle mit Schreibrecht im Inventar
    const single = await asset("Ohne Zuständige", { ReplaceOn: day(20) });
    sent = await nextRun();
    const writers = await all("SELECT DISTINCT u.email FROM membership m JOIN app_user u ON u.id = m.user_id JOIN membership_role x ON x.membership_id = m.id JOIN role r ON r.id = x.role_id WHERE m.tenant_id = $1 AND m.partner_id IS NULL AND m.active AND 'ci.write' = ANY(r.permissions)", [tenant]);
    expect(sent.map((m) => m.recipient).sort()).toEqual(writers.map((w) => w.email).sort());
    expect(sent[0].body).toContain(`/#/assets/${single}`);
    await sys.owner.query("UPDATE configuration_item SET replace_on = $2 WHERE id = $1", [single, day(25)]);
    expect((await nextRun()).length).toBe(writers.length);
    expect(await nextRun()).toEqual([]);
  });
});

describe("Freigaben, Wiedervorlagen und Abläufe", () => {
  const K = `${R}/knowledge/editorial`, day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString("sv", { timeZone: "Europe/Berlin" });
  const run = async (kind: string) => { await sys.owner.query("INSERT INTO job (tenant_id, kind, key) SELECT $1::uuid, $2::text, $2 || ':test:' || gen_random_uuid()", [tenant, kind]); return mails(); };
  const may = async (permission: string) => (await all("SELECT DISTINCT u.email FROM membership m JOIN app_user u ON u.id = m.user_id JOIN membership_role x ON x.membership_id = m.id JOIN role r ON r.id = x.role_id WHERE m.tenant_id = $1 AND m.partner_id IS NULL AND m.active AND $2 = ANY(r.permissions)", [tenant, permission])).map((r) => r.email as string).sort();

  test("Artikel zur Freigabe: alle mit dem Recht, nicht die fragende Person; abschaltbar", async () => {
    const id = ok(await tech.call("POST", K, { title: "Freigabetest", body: "x" })).id as string;
    ok(await tech.call("POST", `${K}/${id}/status`, { action: "submit" }, any), 204);
    const sent = await mails(), publishers = await may("knowledge.publish");
    expect(brief(sent)).toEqual(publishers.map((m) => `staff_decision_needed ${m}`));
    expect(sent[0].subject).toMatch(/^Artikel freigeben: KB-\d+ Freigabetest$/);
    expect(sent[0].body).toContain(`/#/knowledge/edit/${id}`);
    expect((await notices(nord, "decision_needed"))[0].data).toMatchObject({ type: "article", title: "Freigabetest", route: `knowledge/edit/${id}` });
    // Wer selbst freigeben darf und einreicht, bekommt keinen Hinweis an sich
    ok(await nord.call("POST", `${K}/${id}/status`, { action: "reject", note: "Bitte kürzen" }, any), 204);
    await sys.owner.query("INSERT INTO notification_preference (tenant_id, user_id, event, in_app, email) SELECT $1, m.user_id, 'decision_needed', false, false FROM membership m WHERE m.tenant_id = $1 AND m.partner_id IS NULL", [tenant]);
    ok(await tech.call("POST", `${K}/${id}/status`, { action: "submit" }, any), 204);
    expect(await mails()).toEqual([]);
    expect(await notices(nord, "decision_needed")).toHaveLength(1);
    await sys.owner.query("DELETE FROM notification_preference WHERE event = 'decision_needed'");
  });
  test("Bestellung mit interner Genehmigung", async () => {
    const service = ok(await nord.call("POST", `${R}/catalog/manage/services`, { name: "Notebook leihen", active: true, visibility: "customers", approvalInternal: true })).id as string;
    ok(await mara.call("POST", `${R}/catalog/services/${service}/orders`, { formVersion: 1, answers: {} }));
    const sent = (await mails()).filter((m) => m.template === "staff_decision_needed");
    expect(sent.map((m) => m.recipient)).toEqual(await may("ticket.approve"));
    expect(sent[0].body).toMatch(/Bestellung genehmigen: \S+ Notebook leihen\nKunde: Bäckerei Lindental/);
  });
  test("Wiedervorlage: je Artikel und Datum einmal, an die Person, die ihn angelegt hat", async () => {
    await run("knowledge.due");
    const id = ok(await tech.call("POST", K, { title: "Fällig heute", reviewDue: day(0) })).id as string;
    ok(await tech.call("POST", K, { title: "Fällig später", reviewDue: day(9) }));
    const sent = await run("knowledge.due");
    expect(brief(sent)).toEqual(["staff_knowledge_due technik@nordlicht.example"]);
    expect(sent[0].body).toContain("Fällig heute");
    expect(sent[0].body).not.toContain("Fällig später");
    expect((await notices(tech, "knowledge_due"))[0].data).toMatchObject({ count: 1, title: "Fällig heute", route: `knowledge/edit/${id}` });
    expect(await run("knowledge.due")).toEqual([]);
  });
  test("Ablaufwarnung: eine Mail je Lauf, je Stufe einmal", async () => {
    await run("itsm.expiry");
    ok(await nord.call("POST", `${O}/ConfigurationItems`, { PartnerID: bakery, Name: "Zertifikat Kasse", Type: "certificate", ExpiresOn: day(6) }));
    ok(await nord.call("POST", `${O}/Licenses`, { PartnerID: bakery, Name: "Kassensoftware", Quantity: 1, ExpiresOn: day(-2) }));
    const sent = await run("itsm.expiry");
    expect(brief(sent)).toEqual((await may("ci.write")).map((m) => `staff_expiry ${m}`));
    expect(sent[0].subject).toBe("Ablaufende Lizenzen, Zertifikate und Geräte: 2");
    expect(sent[0].body).toMatch(/Kassensoftware \(Bäckerei.*\): abgelaufen am[\s\S]*Zertifikat Kasse \(Bäckerei.*\): läuft ab am/);
    expect(await run("itsm.expiry")).toEqual([]);
  });
});

describe("Versandsperren und Vertrieb", () => {
  test("erlaubte Domains und Betriebsart gelten auch hier; Versand an lokalen Testserver", async () => {
    await sys.owner.query("UPDATE mail_settings SET mode = 'live', smtp_host = '127.0.0.1', smtp_port = $1, smtp_security = 'none', allowed_domains = '{lindental.example}'", [(smtp.server.address() as AddressInfo).port]);
    received.length = 0;
    await book(await order(), slot("2027-11-08", "09:00", "10:00", "+01:00"));
    await mails();
    expect(received).toEqual(["mara@lindental.example"]);
    expect(await one("SELECT status, detail FROM mail_outbound WHERE recipient = 'technik@nordlicht.example' ORDER BY created_at DESC LIMIT 1")).toEqual({ status: "suppressed", detail: "domain" });
    await sys.owner.query("UPDATE mail_settings SET mode = 'off'");
    await book(await order(), slot("2027-11-09", "09:00", "10:00", "+01:00"));
    expect(await mails()).toEqual([]);
    expect((await notices(mara, "visit"))[0].data).toMatchObject({ kind: "planned", startsAt: "2027-11-09T08:00:00.000Z" });
    await sys.owner.query("UPDATE mail_settings SET mode = 'record'");
  });
});
