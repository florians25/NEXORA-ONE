import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem;
let nord: TestClient, tech: TestClient, sued: TestClient, mara: TestClient, books: TestClient;
let bakery: string, jonas: string, law: string;
const O = "/odata/v4", D = "/api/v1/desk", T = "/api/v1/tickets", any = { "if-match": "*" };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const one = async (sql: string, values: unknown[] = []): Promise<Json> => (await sys.owner.query(sql, values)).rows[0];
const ok = async (call: Promise<{ status: number; body: Json }>, status = 201): Promise<Json> => {
  const res = await call;
  if (res.status !== status) throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
};
const code = async (call: Promise<{ status: number; body: Json }>) => { const r = await call; return [r.status, r.body.error?.code, ...(r.body.error?.details ?? []).map((d: Json) => d.target ?? d.field)]; };
const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const call = (more: object = {}) => ({ id: randomUUID(), direction: "in", startedAt: at(-4), endedAt: at(-1), callerNumber: "030 5550101", callerName: "Mara Lindental", ...more });
const take = (body: object, who = nord) => who.call("POST", `${D}/calls`, body);

beforeAll(async () => {
  sys = await startTestSystem();
  [nord, tech, sued, mara, books] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example", "buchhaltung@nordlicht.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
  bakery = (await one("SELECT id FROM business_partner WHERE name LIKE 'Bäckerei%'")).id;
  law = (await one("SELECT id FROM business_partner WHERE name LIKE 'Kanzlei%'")).id;
  jonas = (await one("SELECT id FROM contact WHERE partner_id = $1 AND NOT is_primary LIMIT 1", [bakery])).id;
});
afterAll(() => sys?.stop());

describe("Anrufer erkennen", () => {
  const find = async (q: string, who = nord): Promise<Json[]> => (await ok(who.get(`${D}/callers?q=${encodeURIComponent(q)}`), 200)).value;

  test("Rufnummer in jeder Schreibweise, Name, Kundennummer; fremde Mandanten und Kunden nicht", async () => {
    for (const q of ["+49 30 5550101", "0049305550101", "030/555 01 01"]) expect((await find(q)).map((x) => [x.partnerId, x.by])).toContainEqual([bakery, "phone"]);
    expect((await find("mara lind"))[0]).toMatchObject({ partnerId: bakery, by: "name", contact: { name: "Mara Lindental" } });
    const { customer_number: number } = await one("SELECT customer_number FROM business_partner WHERE id = $1", [bakery]);
    expect((await find(number))[0]).toMatchObject({ partnerId: bakery, by: "number" });
    expect(await find("%")).toEqual([]);
    expect((await find("%%%"))).toEqual([]);
    expect(await find("030 5550101", sued)).toEqual([]);
    expect((await mara.get(`${D}/callers?q=lindental`)).status).toBe(403);
  });

  test("Kundenlage: Ansprechpartner, Vereinbarung, Offenes, Geräte; interne Hinweise nur mit Recht", async () => {
    const full = await ok(nord.get(`${D}/partners/${bakery}`), 200);
    expect(full.partner).toMatchObject({ id: bakery, internalNote: expect.stringContaining("Backstube") });
    expect(full.contacts[0]).toMatchObject({ name: "Mara Lindental", isPrimary: true });
    expect(full.open.length).toBeGreaterThan(0);
    expect(full.devices.length).toBeGreaterThan(0);
    expect(full.sla.response).toHaveLength(4);
    const limited = await ok(tech.get(`${D}/partners/${bakery}`), 200);
    expect(limited.partner).not.toHaveProperty("internalNote");
    expect((await sued.get(`${D}/partners/${bakery}`)).status).toBe(404);
    expect((await mara.get(`${D}/partners/${bakery}`)).status).toBe(403);
  });
});

describe("Gespräch abschließen", () => {
  test("Neues Ticket: Eingangsweg Telefon, Vorlage mit Checkliste, Gerät, Reaktion erfüllt; Wiederholung legt nichts doppelt an", async () => {
    const template = await one("SELECT id FROM ticket_template WHERE name = 'Neuer Mitarbeiter'"), ci = await one("SELECT id FROM configuration_item WHERE partner_id = $1 LIMIT 1", [bakery]);
    const body = call({ partnerId: bakery, contactId: jonas, note: "Beginnt am Montag", ticket: { type: "request", title: "Arbeitsplatz für Lea", templateId: template.id, ciIds: [ci.id] } });
    const made = await ok(take(body));
    expect(made).toMatchObject({ outcome: "ticket", partnerId: bakery, replayed: false });
    expect(await one("SELECT source, contact_id, description, status, created_by_name FROM task WHERE id = $1", [made.taskId])).toEqual({ source: "phone", contact_id: jonas, description: "Beginnt am Montag", status: "new", created_by_name: "Kim Petersen" });
    expect((await one("SELECT count(*)::int AS n FROM task_step WHERE task_id = $1", [made.taskId])).n).toBe(4);
    expect((await one("SELECT count(*)::int AS n FROM task_ci WHERE task_id = $1", [made.taskId])).n).toBe(1);
    const clocks = (await sys.owner.query("SELECT target, stopped_at IS NOT NULL AS done FROM sla_clock WHERE task_id = $1 ORDER BY target", [made.taskId])).rows;
    expect(clocks).toEqual([{ target: "resolution", done: false }, { target: "response", done: true }]);
    expect(await ok(take(body), 200)).toMatchObject({ taskId: made.taskId, replayed: true });
    expect((await one("SELECT count(*)::int AS n FROM task WHERE title = 'Arbeitsplatz für Lea'")).n).toBe(1);
    // Ohne Telefonannahme bleibt der Eingangsweg wie bisher
    const plain = await ok(nord.call("POST", `${O}/Tickets`, { Type: "incident", PartnerID: bakery, Title: "Am Schreibtisch erfasst", Description: "x" }));
    expect(plain.Source).toBe("staff");
  });

  test("Am Telefon gelöst: Ticket ist gelöst, Zeit gebucht", async () => {
    const activity = await one("SELECT id FROM activity_type WHERE active AND tenant_id = (SELECT tenant_id FROM business_partner WHERE id = $1) ORDER BY name LIMIT 1", [bakery]);
    const made = await ok(take(call({ partnerId: bakery, startedAt: at(-190), endedAt: at(-185), ticket: { type: "incident", title: "Kennwort vergessen" }, resolution: "Kennwort zurückgesetzt", time: { activityTypeId: activity.id } })));
    expect(made.outcome).toBe("solved");
    expect(await one("SELECT status, resolution, assignee_id IS NOT NULL AS mine FROM task WHERE id = $1", [made.taskId])).toEqual({ status: "resolved", resolution: "Kennwort zurückgesetzt", mine: true });
    expect(await one("SELECT work_seconds FROM time_entry WHERE task_id = $1", [made.taskId])).toEqual({ work_seconds: 300 });
  });

  test("Anruf zu vorhandenem Ticket: interne Notiz, wartendes Ticket läuft weiter, Kunde sieht die Notiz nicht", async () => {
    const t = await ok(nord.call("POST", `${O}/Tickets`, { Type: "incident", PartnerID: bakery, Title: "Scanner klemmt", Description: "x" }));
    await nord.call("POST", `${T}/${t.ID}/status`, { status: "in_progress" }, any);
    await nord.call("POST", `${T}/${t.ID}/status`, { status: "waiting", waitReason: "customer", note: "Bitte Modell nennen" }, any);
    expect(await ok(take(call({ taskId: t.ID, note: "Modell ist ein S-200", resume: true })))).toMatchObject({ outcome: "note", partnerId: bakery });
    expect((await one("SELECT status FROM task WHERE id = $1", [t.ID])).status).toBe("in_progress");
    expect(await one("SELECT visibility, body FROM task_message WHERE task_id = $1 ORDER BY seq DESC LIMIT 1", [t.ID])).toEqual({ visibility: "internal", body: "Anruf (Mara Lindental): Modell ist ein S-200" });
    expect(JSON.stringify((await mara.get(`${O}/Tickets(${t.ID})?$expand=Messages`)).body)).not.toContain("S-200");
    expect(await code(take(call({ taskId: t.ID, partnerId: law, note: "x" })))).toEqual([422, "VALIDATION", "taskId"]);
  });

  test("Neuer Anrufer: Laufkundschaft mit Rufnummer; neuer Ansprechpartner; Nummer merken", async () => {
    const fresh = await ok(take(call({ callerNumber: "0461 778899", customer: { kind: "person", firstName: "Ole", lastName: "Neumann" }, ticket: { type: "incident", title: "Laptop startet nicht" } })));
    expect(await one("SELECT walk_in, phone FROM business_partner WHERE id = $1", [fresh.partnerId])).toEqual({ walk_in: true, phone: "0461 778899" });
    expect(await code(take(call({ callerNumber: "0461 778899", customer: { kind: "person", lastName: "Andere" }, ticket: { type: "incident", title: "x" } })))).toEqual([409, "CUSTOMER_KNOWN"]);
    await ok(take(call({ callerNumber: "030 5559999", partnerId: bakery, contact: { firstName: "Nele", lastName: "Aushilfe" }, note: "Fragt nach Öffnungszeiten" }), tech));
    expect(await one("SELECT phone, is_primary FROM contact WHERE last_name = 'Aushilfe'")).toEqual({ phone: "030 5559999", is_primary: false });
    await ok(take(call({ callerNumber: "0171 4445566", partnerId: bakery, contactId: jonas, saveNumber: true, note: "Rückfrage" })));
    expect(Object.values(await one("SELECT phone, mobile FROM contact WHERE id = $1", [jonas]))).toContain("0171 4445566");
  });

  test("Prüfungen: Pflichtangaben, Zeiten, fremde Bezüge, Rechte; ein Fehler hinterlässt nichts", async () => {
    expect(await code(take(call({ partnerId: bakery })))).toEqual([422, "VALIDATION", "note"]);
    expect(await code(take(call({ ticket: { type: "incident", title: "x" } })))).toEqual([422, "VALIDATION", "partnerId"]);
    expect(await code(take(call({ startedAt: at(0), endedAt: at(-5), note: "x" })))).toEqual([422, "VALIDATION", "endedAt"]);
    expect(await code(take(call({ partnerId: law, contactId: jonas, note: "x" })))).toEqual([422, "VALIDATION", "contactId"]);
    expect(await code(take(call({ partnerId: bakery, note: "x" }), sued))).toEqual([422, "VALIDATION", "partnerId"]);
    const ci = await one("SELECT id FROM configuration_item WHERE partner_id = $1 LIMIT 1", [bakery]), before = (await one("SELECT count(*)::int AS n FROM task")).n;
    expect(await code(take(call({ partnerId: law, ticket: { type: "incident", title: "x", ciIds: [ci.id] } })))).toEqual([422, "VALIDATION", "ticket.ciIds"]);
    expect((await one("SELECT count(*)::int AS n FROM task")).n).toBe(before);
    for (const who of [mara, books]) expect((await take(call({ note: "x" }), who)).status).toBe(who === mara ? 403 : (await one("SELECT 'ticket.create' = ANY(permissions) AS ok FROM role WHERE key = 'accounting' LIMIT 1")).ok ? 201 : 403);
  });
});

describe("Rückrufe und Wiedervorlagen", () => {
  test("Aus dem Gespräch, vergeblicher Versuch, verschieben, mit Rückruf erledigen", async () => {
    const made = await ok(take(call({ partnerId: bakery, followUp: { subject: "Angebot erläutern", dueAt: at(-1) } })));
    const mine = async () => (await ok(nord.get(`${D}/follow-ups?partnerId=${bakery}`), 200)).value.find((x: Json) => x.id === made.followUpId);
    expect(await mine()).toMatchObject({ kind: "callback", phone: "030 5550101", person: "Mara Lindental", overdue: true, attempts: 0 });
    await sys.worker.drain();
    const notices = async () => (await sys.owner.query("SELECT user_id FROM notification WHERE event = 'follow_up_due' AND data ->> 'id' = $1", [made.followUpId])).rowCount;
    const first = await notices();
    expect(first).toBeGreaterThan(0);
    await sys.worker.drain();
    expect(await notices()).toBe(first);
    expect(await code(nord.call("POST", `${D}/follow-ups/${made.followUpId}/attempt`, { callId: randomUUID(), dueAt: at(60) }))).toEqual([428, "PRECONDITION_REQUIRED"]);
    await ok(nord.call("POST", `${D}/follow-ups/${made.followUpId}/attempt`, { callId: randomUUID(), dueAt: at(60) }, { "if-match": `W/"${(await mine()).version}"` }), 204);
    expect(await mine()).toMatchObject({ attempts: 1, overdue: false });
    expect((await one("SELECT outcome, direction FROM service_call WHERE partner_id = $1 ORDER BY created_at DESC LIMIT 1", [bakery]))).toEqual({ outcome: "missed", direction: "out" });
    await ok(take(call({ direction: "out", partnerId: bakery, note: "Geklärt", closeFollowUpId: made.followUpId })));
    expect(await mine()).toMatchObject({ status: "done", result: "Geklärt", closedByName: "Kim Petersen" });
    expect(await code(nord.call("POST", `${D}/follow-ups/${made.followUpId}/close`, { status: "done" }, any))).toEqual([409, "FOLLOW_UP_CLOSED"]);
  });

  test("Wiedervorlage am Ticket; Zuständige nur aus dem Team; andere Mandanten sehen nichts", async () => {
    const t = await one("SELECT id FROM task WHERE partner_id = $1 LIMIT 1", [bakery]), foreign = await one("SELECT u.id FROM app_user u WHERE email = 'mara@lindental.example'");
    const { id } = await ok(tech.call("POST", `${D}/follow-ups`, { kind: "reminder", subject: "Nachfassen", dueAt: at(60), taskId: t.id }));
    expect((await ok(nord.get(`${T}/${t.id}/desk`), 200)).followUps).toMatchObject([{ id, partnerId: bakery, subject: "Nachfassen" }]);
    expect(await code(nord.call("PATCH", `${D}/follow-ups/${id}`, { assigneeId: foreign.id }, any))).toEqual([422, "VALIDATION", "assigneeId"]);
    expect(await code(nord.call("POST", `${D}/follow-ups`, { kind: "callback", subject: "x", dueAt: at(5) }))).toEqual([422, "VALIDATION", "phone"]);
    expect((await sued.call("PATCH", `${D}/follow-ups/${id}`, { subject: "x" }, any)).status).toBe(404);
    expect((await ok(sued.get(`${D}/follow-ups`), 200)).value).toEqual([]);
    expect((await mara.get(`${D}/follow-ups`)).status).toBe(403);
    expect((await mara.get(`${T}/${t.id}/desk`)).status).toBe(403);
  });
});

test("Ähnliche Tickets: eigene offene und Häufung bei anderen Kunden", async () => {
  await ok(take(call({ partnerId: bakery, ticket: { type: "incident", title: "Telefonanlage ausgefallen" } })));
  await ok(take(call({ partnerId: law, ticket: { type: "incident", title: "Telefonanlage tot" } })));
  const found = await ok(nord.get(`${D}/similar?partnerId=${bakery}&title=${encodeURIComponent("Unsere Telefonanlage geht nicht")}`), 200);
  expect(found.own.map((t: Json) => t.title)).toEqual(["Telefonanlage ausgefallen"]);
  expect(found.others.map((t: Json) => t.title)).toEqual(["Telefonanlage tot"]);
  expect((await ok(sued.get(`${D}/similar?title=Telefonanlage`), 200)).others).toEqual([]);
  // Sonderzeichen sind Text, kein Suchausdruck
  expect((await nord.get(`${D}/similar?title=${encodeURIComponent("abcd' & !( | :*")}`)).status).toBe(200);
});

test("Beobachter erhalten Hinweise; Kopieren übernimmt Geräte und Checkliste, nicht den Verlauf", async () => {
  const techId = (await one("SELECT id FROM app_user WHERE email = 'technik@nordlicht.example'")).id;
  const t = await ok(nord.call("POST", `${O}/Tickets`, { Type: "incident", PartnerID: bakery, Title: "Beobachtet", Description: "Details" }));
  await ok(tech.call("PUT", `${T}/${t.ID}/watchers`, { add: [techId] }), 204);
  await ok(tech.call("PUT", `${T}/${t.ID}/watchers`, { add: [techId] }), 204);
  expect((await ok(tech.get(`${T}/${t.ID}/desk`), 200)).watchers).toMatchObject([{ id: techId, me: true }]);
  await ok(nord.call("POST", `${O}/TicketMessages`, { TicketID: t.ID, Visibility: "internal", Body: "Nur intern" }));
  await sys.worker.drain();
  expect((await one("SELECT count(*)::int AS n FROM notification WHERE event = 'ticket_note' AND user_id = $1 AND task_id = $2", [techId, t.ID])).n).toBe(1);
  await ok(nord.call("POST", `${O}/TicketSteps`, { TicketID: t.ID, Title: "Schritt eins" }));
  const copy = await ok(nord.call("POST", `${T}/${t.ID}/copy`, { title: "Zweites", related: true }));
  expect(await one("SELECT title, description, status, partner_id FROM task WHERE id = $1", [copy.id])).toEqual({ title: "Zweites", description: "Details", status: "new", partner_id: bakery });
  expect((await one("SELECT count(*)::int AS n FROM task_step WHERE task_id = $1 AND done_at IS NULL", [copy.id])).n).toBe(1);
  expect((await one("SELECT count(*)::int AS n FROM task_message WHERE task_id = $1", [copy.id])).n).toBe(0);
  expect((await sued.call("POST", `${T}/${t.ID}/copy`, {})).status).toBe(404);
  expect((await mara.call("POST", `${T}/${t.ID}/copy`, {})).status).toBe(403);
});

test("Datenschutz: Protokoll ohne Rufnummer und Notiz; Löschfrist lässt Offenes stehen", async () => {
  const made = await ok(take(call({ callerNumber: "040 1234567", callerName: "Geheimer Name", note: "Vertrauliche Notiz", followUp: { subject: "Vertraulicher Betreff", dueAt: at(60) } })));
  const trail = JSON.stringify((await sys.owner.query("SELECT changes FROM audit_event WHERE entity IN ('service_call', 'follow_up')")).rows);
  for (const secret of ["1234567", "Geheimer Name", "Vertraulich"]) expect(trail).not.toContain(secret);
  await sys.owner.query("UPDATE service_call SET created_at = now() - interval '100 days' WHERE id = $1", [made.id]);
  const settings = await ok(nord.get("/api/v1/privacy/periods"), 200);
  expect(settings.value.map((x: Json) => x.area)).toContain("service_call");
  const { count } = await ok(nord.get("/api/v1/privacy/periods/preview?area=service_call&days=90"), 200);
  expect(count).toBe(1);
  await ok(nord.call("PUT", "/api/v1/privacy/periods/service_call", { days: 90, previewed: count }, { "if-match": `W/"${settings.version}"` }), 204);
  await sys.worker.drain();
  expect(await one("SELECT 1 FROM service_call WHERE id = $1", [made.id])).toBeUndefined();
  expect((await one("SELECT status FROM follow_up WHERE id = $1", [made.followUpId])).status).toBe("open");
  expect((await ok(nord.get(`${D}/summary`), 200)).calls).toBeGreaterThan(5);
});
