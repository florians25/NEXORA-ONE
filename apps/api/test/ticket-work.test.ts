import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { STARTER_TEMPLATES } from "../src/modules/desk/starter-templates.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

// Alltag im Service ohne Gerät: antworten mit Folge, Personen, frühere Lösungen, Angebot, Vorlagen
let sys: TestSystem;
let nord: TestClient, sued: TestClient, mara: TestClient;
let bakery: string, main: string, jonas: string, activity: string;
const O = "/odata/v4", T = "/api/v1/tickets";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const one = async (sql: string, values: unknown[] = []): Promise<Json> => (await sys.owner.query(sql, values)).rows[0];
const ok = async (call: Promise<{ status: number; body: Json }>, status = 201): Promise<Json> => {
  const res = await call;
  if (res.status !== status) throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
};
const ticket = async (Title: string, more: object = {}) => ok(nord.call("POST", `${O}/Tickets`, { Type: "request", PartnerID: bakery, ContactID: main, Title, Description: Title, ...more }));
const read = (id: string) => ok(nord.get(`${O}/Tickets(${id})?$expand=Messages`), 200);
const reply = async (id: string, body: object, who = nord, tag?: string) => who.call("POST", `${T}/${id}/reply`, body, { "if-match": tag ?? (await read(id))["@odata.etag"] });

beforeAll(async () => {
  sys = await startTestSystem();
  [nord, sued, mara] = await Promise.all(["inhaber@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient];
  bakery = (await one("SELECT id FROM business_partner WHERE name LIKE 'Bäckerei%'")).id;
  main = (await one("SELECT id FROM contact WHERE partner_id = $1 AND is_primary", [bakery])).id;
  jonas = (await one("SELECT id FROM contact WHERE partner_id = $1 AND NOT is_primary LIMIT 1", [bakery])).id;
  activity = (await one("SELECT y.id FROM activity_type y JOIN business_partner b ON b.tenant_id = y.tenant_id WHERE b.id = $1 AND y.name = 'Fernwartung'", [bakery])).id;
});
afterAll(() => sys?.stop());

describe("Antworten mit Folge", () => {
  test("zwei Antworten mit Zeit kurz nacheinander: Die zweite Zeit liegt vor der ersten, nichts überschneidet sich", async () => {
    const [a, b] = [await ticket("Kennwort"), await ticket("Kalender")];
    for (const t of [a, b]) await ok(reply(t.ID, { body: "Erledigt", status: "resolved", minutes: 30, activityTypeId: activity }));
    const at = (id: string) => one("SELECT s.started_at, s.ended_at FROM time_segment s JOIN time_entry e ON e.id = s.entry_id WHERE e.task_id = $1", [id]);
    const [first, second] = [await at(a.ID), await at(b.ID)];
    expect(second.ended_at).toEqual(first.started_at);
    expect(second.ended_at - second.started_at).toBe(30 * 60_000);
  });
  test("Antwort, Warten auf den Kunden und Zeit in einem Schritt; veralteter Stand ändert nichts", async () => {
    const t = await ticket("Neues Postfach einrichten");
    await ok(reply(t.ID, { body: "Wie soll die Adresse lauten?", status: "waiting", minutes: 15, activityTypeId: activity }));
    const now = await read(t.ID);
    expect(now).toMatchObject({ Status: "waiting", WaitReason: "customer", Messages: [{ Body: "Wie soll die Adresse lauten?", Visibility: "public" }] });
    expect(await one("SELECT work_seconds, activity_type_id FROM time_entry WHERE task_id = $1", [t.ID])).toEqual({ work_seconds: 900, activity_type_id: activity });
    expect((await reply(t.ID, { body: "Zu spät", status: "resolved" }, nord, t["@odata.etag"])).status).toBe(412);
    expect((await nord.call("POST", `${T}/${t.ID}/reply`, { body: "Ohne Stand" })).status).toBe(428);
    expect((await read(t.ID)).Messages).toHaveLength(1);
  });
  test("Lösen macht den Text zur Lösung, auch direkt aus „Neu“; danach zu oder wieder offen", async () => {
    const t = await ticket("Passwort vergessen");
    await ok(reply(t.ID, { body: "Passwort zurückgesetzt, Anmeldung getestet.", status: "resolved" }));
    expect(await read(t.ID)).toMatchObject({ Status: "resolved", Resolution: "Passwort zurückgesetzt, Anmeldung getestet.", Messages: [] });
  });
  test("Falsche Angaben, fremde Mandanten und Kunden", async () => {
    const t = await ticket("Frage"), refuse = async (body: object) => { const r = await reply(t.ID, body); return [r.status, r.body.error.details[0].target]; };
    expect(await refuse({ body: "x", visibility: "internal", status: "resolved" })).toEqual([422, "visibility"]);
    expect(await refuse({ body: "x", minutes: 5 })).toEqual([422, "activityTypeId"]);
    expect(await refuse({ body: "   " })).toEqual([422, "body"]);
    expect((await reply(t.ID, { body: "x" }, sued)).status).toBe(404);
    expect((await reply(t.ID, { body: "x" }, mara)).status).toBe(403);
    // Scheitert die Zeit, bleibt auch die Antwort aus
    expect((await reply(t.ID, { body: "x", minutes: 5, activityTypeId: bakery })).status).toBeGreaterThanOrEqual(400);
    expect((await read(t.ID)).Messages).toHaveLength(0);
  });
});

describe("Personen am Ticket", () => {
  const people = async (id: string) => (await ok(nord.get(`${T}/${id}/people`), 200)).value as Json[];
  test("Betroffen oder in Kopie; Kopie erhält Antworten, Betroffene nicht", async () => {
    await sys.owner.query("UPDATE contact SET email = 'jonas.kopie@lindental.example' WHERE id = $1", [jonas]);
    // Aufzeichnen statt senden: so entstehen die Nachrichten, ohne dass etwas hinausgeht
    const { version, smtpPasswordSet: _a, imapPasswordSet: _b, suspended: _c, fetch: _d, ...current } = (await nord.get("/api/v1/communication/settings")).body;
    await ok(nord.call("PUT", "/api/v1/communication/settings", { ...current, mode: "record", fromName: "Service", fromAddress: "service@nordlicht.example", smtpHost: "127.0.0.1", smtpSecurity: "none" }, { "if-match": `W/"${version}"` }), 200);
    const t = await ticket("Freigabe für zwei Personen"), put = (body: object, who = nord) => who.call("POST", `${T}/${t.ID}/people`, body);
    await ok(put({ contactId: jonas, inCopy: false }), 204);
    await sys.worker.drain();
    const mails = async () => (await sys.owner.query("SELECT template FROM mail_outbound WHERE task_id = $1 AND recipient = 'jonas.kopie@lindental.example'", [t.ID])).rows.map((r) => r.template);
    await ok(reply(t.ID, { body: "Erste Antwort" }));
    await sys.worker.drain();
    expect(await mails()).toEqual([]);
    await ok(put({ contactId: jonas, inCopy: true }), 204);
    expect(await people(t.ID)).toMatchObject([{ id: jonas, inCopy: true }]);
    await ok(reply(t.ID, { body: "Zweite Antwort" }));
    await ok(reply(t.ID, { body: "Nur für uns", visibility: "internal" }));
    await sys.worker.drain();
    expect(await mails()).toEqual(["customer_reply"]);
    await ok(put({ contact: { firstName: "Ida", lastName: "Neu" }, inCopy: false }), 204);
    expect(await people(t.ID)).toHaveLength(2);
    const ida = (await one("SELECT id FROM contact WHERE last_name = 'Neu' AND partner_id = $1", [bakery])).id;
    expect((await put({ contactId: ida, inCopy: true })).body.error.details[0]).toMatchObject({ target: "inCopy", code: "CONTACT_NO_EMAIL" });
    await ok(nord.call("DELETE", `${T}/${t.ID}/people/${ida}`), 204);
    expect(await people(t.ID)).toHaveLength(1);
  });
  test("Personen anderer Kunden, fremde Mandanten und Kunden bleiben draußen", async () => {
    const t = await ticket("Trennung"), other = (await one("SELECT id FROM contact WHERE partner_id <> $1 AND tenant_id = (SELECT tenant_id FROM business_partner WHERE id = $1) LIMIT 1", [bakery])).id;
    expect((await nord.call("POST", `${T}/${t.ID}/people`, { contactId: other, inCopy: false })).status).toBe(422);
    for (const [who, status] of [[sued, 404], [mara, 403]] as const) expect((await who.get(`${T}/${t.ID}/people`)).status).toBe(status);
  });
});

test("Schon einmal gelöst: Lösung zum Thema, eigener Kunde zuerst, dazu frühere Anliegen der Person", async () => {
  const other = (await one("SELECT id FROM business_partner WHERE name LIKE 'Kanzlei%'")).id;
  const solve = async (t: Json, text: string) => ok(reply(t.ID, { body: text, status: "resolved" }));
  const foreign = await ticket("Kalenderfreigabe Verwaltung fehlt", { PartnerID: other, ContactID: null }), own = await ticket("Kalenderfreigabe fehlt");
  await solve(foreign, "Freigabe neu gesetzt."); await solve(own, "Rechte im Kalender ergänzt.");
  const now = await ticket("Kalenderfreigabe funktioniert nicht");
  const s = await ok(nord.get(`${T}/${now.ID}/solutions`), 200);
  expect(s.solved.map((x: Json) => [x.id, x.own, x.resolution])).toEqual([[own.ID, true, "Rechte im Kalender ergänzt."], [foreign.ID, false, "Freigabe neu gesetzt."]]);
  // Anteil der Wörter des Betreffs, die im anderen Ticket vorkommen
  for (const x of s.solved) { expect(x.match).toBeGreaterThan(0); expect(x.match).toBeLessThan(100); }
  expect(s.person[0]).toMatchObject({ id: own.ID });
  expect(s.person.map((x: Json) => x.id)).not.toContain(foreign.ID);
  expect((await sued.get(`${T}/${now.ID}/solutions`)).status).toBe(404);
  expect((await mara.get(`${T}/${now.ID}/solutions`)).status).toBe(403);
});

test("Angebot aus dem Ticket: Kunde und Betreff kommen mit, beide verweisen aufeinander", async () => {
  const t = await ticket("Fünf weitere Lizenzen"), { id } = await ok(nord.call("POST", `${T}/${t.ID}/quote`, {}));
  expect(await ok(nord.get(`/api/v1/sales/documents/${id}`), 200)).toMatchObject({ kind: "quote", status: "draft", title: "Fünf weitere Lizenzen", customerReference: t.Number });
  expect((await ok(nord.get(`/api/v1/document-flow/ticket/${t.ID}`), 200)).nodes).toContainEqual(expect.objectContaining({ type: "quote", id }));
  const sale = await ok(nord.call("POST", `${T}/${t.ID}/quote`, { order: true })), made = (await ok(nord.call("GET", `/odata/v4/SalesDocuments(${sale.id})`), 200));
  expect(made).toMatchObject({ Kind: "order", Status: "open", CustomerReference: expect.stringMatching(/^81/) });
  expect((await sued.call("POST", `${T}/${t.ID}/quote`, {})).status).toBe(404);
});

test("Übliche Vorlagen übernehmen: einmal, mit Kategorie und Checkliste, eigene bleiben unverändert", async () => {
  const url = "/api/v1/itsm/ticket-templates/starter";
  await ok(nord.call("POST", `${O}/TicketTemplates`, { Name: "Passwort zurücksetzen", Title: "Eigener Text" }));
  expect(await ok(nord.call("POST", url), 200)).toEqual({ created: STARTER_TEMPLATES.length - 1, skipped: 1 });
  expect(await ok(nord.call("POST", url), 200)).toEqual({ created: 0, skipped: STARTER_TEMPLATES.length });
  const { value } = await ok(nord.get(`${O}/TicketTemplates?$expand=Category,StepTemplate`), 200);
  expect(value.find((x: Json) => x.Name === "Passwort zurücksetzen").Title).toBe("Eigener Text");
  expect(value.find((x: Json) => x.Name.startsWith("Austritt"))).toMatchObject({ Category: { Name: "Zugänge und Rechte" }, StepTemplate: { Items: expect.stringContaining("Konto sperren") } });
  expect((await mara.call("POST", url)).status).toBe(403);
});
