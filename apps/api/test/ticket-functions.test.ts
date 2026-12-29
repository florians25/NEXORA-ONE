import { inflateSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

// Makros, geplantes Senden, Anheften, Eskalation, Abschlussart und Ticketbericht
let sys: TestSystem, bakery: string, main: string, techId: string, queue: string, tag: string;
let nord: TestClient, tech: TestClient, sued: TestClient, mara: TestClient;
const O = "/odata/v4", T = "/api/v1/tickets", P = "/api/v1/portal/tickets";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const one = async (sql: string, values: unknown[] = []): Promise<Json> => (await sys.owner.query(sql, values)).rows[0];
const ok = async (call: Promise<{ status: number; body: Json }>, status = 201): Promise<Json> => {
  const res = await call;
  if (res.status !== status) throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
};
const ticket = async (Title: string, more: object = {}) => ok(nord.call("POST", `${O}/Tickets`, { Type: "incident", PartnerID: bakery, ContactID: main, Title, Description: Title, ...more }));
const read = (id: string) => ok(nord.get(`${O}/Tickets(${id})?$expand=Messages`), 200);
const etag = async (id: string) => ({ "if-match": (await read(id))["@odata.etag"] as string });
const extras = (id: string) => ok(nord.get(`${T}/${id}/extras`), 200);
const codes = (r: { status: number; body: Json }) => [r.status, r.body.error.code, ...(r.body.error.details ?? []).map((d: Json) => d.code)];
const notices = async (who: TestClient, event: string, id: string) => ((await who.get("/api/v1/notifications?limit=200")).body.value as Json[]).filter((n) => n.event === event && JSON.stringify(n).includes(id));
const inHour = () => new Date(Date.now() + 3_600_000).toISOString();
/** Der Termin ist erreicht */
const due = (id: string) => sys.owner.query("WITH x AS (UPDATE task_outbox SET send_at = now() - interval '1 second' WHERE id = $1) UPDATE job SET run_at = now() WHERE ref_id = $1", [id]);

beforeAll(async () => {
  sys = await startTestSystem();
  [nord, tech, sued, mara] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient];
  bakery = (await one("SELECT id FROM business_partner WHERE name LIKE 'Bäckerei%'")).id;
  main = (await one("SELECT id FROM contact WHERE partner_id = $1 AND is_primary", [bakery])).id;
  techId = (await one("SELECT id FROM app_user WHERE email = 'technik@nordlicht.example'")).id;
  queue = (await ok(nord.call("POST", `${O}/TicketQueues`, { Name: "Makroteam" }))).ID;
  tag = (await ok(nord.call("POST", `${O}/TicketTags`, { Name: "Makro-Tag" }))).ID;
  await sys.worker.drain();
}, 60_000);
afterAll(() => sys?.stop());

describe("Makros", () => {
  const macro = (body: object) => nord.call("POST", `${O}/TicketMacros`, body);
  test("führen Einordnung, Nachricht, Status und Abschlussart in einem Schritt aus", async () => {
    const m = await ok(macro({ Name: "Druckdienst neu gestartet", Body: "Guten Tag {{contact.name}}, der Druckdienst zu {{ticket.number}} läuft wieder.", NextStatus: "resolved", Outcome: "fixed", AssignMe: true, SetQueueID: queue, SetPriority: 1, SetTagID: tag }));
    const t = await ticket("Drucker steht"), shown = (await ok(nord.get(`${T}/${t.ID}/macros`), 200)).value.find((x: Json) => x.id === m.ID);
    expect(shown).toMatchObject({ nextStatus: "resolved", outcome: "fixed", assignMe: true, queue: "Makroteam", priority: 1, tag: "Makro-Tag" });
    expect(shown.body).toContain(t.Number);
    expect((await nord.call("POST", `${T}/${t.ID}/macros/${m.ID}`, {})).status).toBe(428);
    await ok(nord.call("POST", `${T}/${t.ID}/macros/${m.ID}`, {}, await etag(t.ID)), 204);
    const after = await read(t.ID);
    expect(after).toMatchObject({ Status: "resolved", Outcome: "fixed", QueueID: queue, Priority: 1, Resolution: shown.body });
    expect(after.AssigneeID).toBeTruthy(); expect(after.Tags).toContain("Makro-Tag");
  });
  test("ohne Text wechseln sie nur Einordnung und Status; ein veralteter Stand ändert nichts", async () => {
    const m = await ok(macro({ Name: "Wartet auf Hersteller", NextStatus: "waiting", WaitReason: "supplier", SetAssigneeID: techId })), t = await ticket("Netzteil defekt"), old = await etag(t.ID);
    await ok(nord.call("PATCH", `${O}/Tickets(${t.ID})`, { Title: "Netzteil defekt 2" }, old), 200);
    expect((await nord.call("POST", `${T}/${t.ID}/macros/${m.ID}`, {}, old)).status).toBe(412);
    expect((await read(t.ID)).Status).toBe("new");
    await ok(nord.call("POST", `${T}/${t.ID}/macros/${m.ID}`, {}, await etag(t.ID)), 204);
    expect(await read(t.ID)).toMatchObject({ Status: "waiting", WaitReason: "supplier", AssigneeID: techId, Messages: [] });
  });
  test("verlangen eine Wirkung und passende Angaben; nur Verwalter legen sie an", async () => {
    expect(codes(await macro({ Name: "Leer" }))).toEqual([422, "VALIDATION", "MACRO_EMPTY"]);
    expect(codes(await macro({ Name: "Ohne Lösung", NextStatus: "resolved" }))).toContain("REQUIRED");
    expect(codes(await macro({ Name: "Intern gelöst", NextStatus: "resolved", Body: "x", Visibility: "internal" }))).toContain("INVALID_VALUE");
    expect(codes(await macro({ Name: "Platzhalter", Body: "{{gibt.es.nicht}}" }))).toContain("PLACEHOLDER_UNKNOWN");
    expect((await tech.call("POST", `${O}/TicketMacros`, { Name: "Technik", Body: "x" })).status).toBe(403);
    expect((await mara.get(`${O}/TicketMacros`)).status).toBe(403);
    expect((await ok(sued.get(`${O}/TicketMacros`), 200)).value.filter((x: Json) => x.SetQueueID === queue)).toEqual([]);
  });
});

describe("Geplant senden", () => {
  const plan = async (id: string, body = "Guten Morgen") => (await ok(tech.call("POST", `${T}/${id}/outbox`, { body, sendAt: inHour() }))).id as string;
  test("geht zum Termin unter dem Namen der planenden Person hinaus, genau einmal", async () => {
    const t = await ticket("Später antworten"), id = await plan(t.ID);
    await sys.worker.drain();
    expect((await read(t.ID)).Messages).toEqual([]);
    expect((await extras(t.ID)).planned).toMatchObject([{ id, status: "planned", body: "Guten Morgen" }]);
    await due(id); await sys.worker.drain(); await sys.worker.drain();
    const { Messages } = await read(t.ID);
    expect(Messages).toMatchObject([{ Body: "Guten Morgen", FromCustomer: false, Visibility: "public" }]);
    expect(Messages[0].AuthorName).toBe((await one("SELECT display_name FROM app_user WHERE id = $1", [techId])).display_name);
    expect((await extras(t.ID)).planned).toEqual([]);
  });
  test("schreibt der Kunde vorher, wird sie zurückgehalten; neu geplant geht sie hinaus", async () => {
    const t = await ticket("Kunde kommt zuvor"), id = await plan(t.ID);
    await ok(mara.call("POST", `${O}/Tickets(${t.ID})/Messages`, { Body: "Hat sich erledigt." }));
    await due(id); await sys.worker.drain();
    expect((await read(t.ID)).Messages).toHaveLength(1);
    const [held] = (await extras(t.ID)).planned;
    expect(held).toMatchObject({ status: "held", holdReason: "customer_wrote" });
    expect(await notices(tech, "ticket_held", t.ID)).toHaveLength(1);
    await ok(nord.call("PATCH", `/api/v1/ticket-outbox/${id}`, { body: "Prima, danke.", sendAt: inHour() }, { "if-match": `W/"${held.version}"` }), 204);
    const [next] = (await extras(t.ID)).planned;
    await due(next.id); await sys.worker.drain();
    expect((await read(t.ID)).Messages.map((m: Json) => m.Body).sort()).toEqual(["Hat sich erledigt.", "Prima, danke."]);
  });
  test("verworfen oder nach der Lösung geht nichts hinaus; Vergangenes und Fremde werden abgewiesen", async () => {
    const t = await ticket("Verworfen"), a = await plan(t.ID), b = await plan(t.ID, "zu spät");
    await ok(nord.call("DELETE", `/api/v1/ticket-outbox/${a}`, undefined, { "if-match": "*" }), 204);
    await ok(nord.call("POST", `${T}/${t.ID}/reply`, { body: "Gelöst.", status: "resolved", outcome: "advice" }, await etag(t.ID)));
    await due(a); await due(b); await sys.worker.drain();
    expect((await read(t.ID)).Messages).toEqual([]);
    expect(await read(t.ID)).toMatchObject({ Outcome: "advice" });
    expect((await extras(t.ID)).planned).toMatchObject([{ id: b, holdReason: "ticket_done" }]);
    expect(codes(await nord.call("DELETE", `/api/v1/ticket-outbox/${a}`, undefined, { "if-match": "*" }))[1]).toBe("MESSAGE_NOT_PLANNED");
    const u = await ticket("Grenzen");
    expect(codes(await nord.call("POST", `${T}/${u.ID}/outbox`, { body: "x", sendAt: "2020-01-01T00:00:00Z" }))).toContain("DATE_PAST");
    expect((await sued.call("POST", `${T}/${u.ID}/outbox`, { body: "x", sendAt: inHour() })).status).toBe(404);
    expect((await mara.call("POST", `${T}/${u.ID}/outbox`, { body: "x", sendAt: inHour() })).status).toBe(403);
  });
});

test("Anheften gilt für das Team und nur für Nachrichten dieses Tickets", async () => {
  const t = await ticket("Anheften"), other = await ticket("Anderes"), note = await ok(nord.call("POST", `${O}/Tickets(${t.ID})/Messages`, { Body: "Zugang nur über den Hof", Visibility: "internal" }));
  await ok(tech.call("PUT", `${T}/${t.ID}/pins/${note.ID}`), 204); await ok(tech.call("PUT", `${T}/${t.ID}/pins/${note.ID}`), 204);
  expect((await extras(t.ID)).pins).toMatchObject([{ messageId: note.ID, body: "Zugang nur über den Hof", visibility: "internal" }]);
  expect((await tech.call("PUT", `${T}/${other.ID}/pins/${note.ID}`)).status).toBe(404);
  expect((await mara.get(`${T}/${t.ID}/extras`)).status).toBe(403);
  await ok(tech.call("DELETE", `${T}/${t.ID}/pins/${note.ID}`), 204);
  expect((await extras(t.ID)).pins).toEqual([]);
});

describe("Eskalation", () => {
  const raise = (who: TestClient, id: string, reason = "Der Laden steht still") => who.call("POST", `${who === mara ? P : T}/${id}/escalation`, { reason });
  test("durch den Kunden: Nachricht im Verlauf, Hinweis an die zuständige Person, Merkmal in der Liste", async () => {
    const t = await ticket("Kasse steht", { AssigneeID: techId });
    expect(await ok(mara.get(`${P}/${t.ID}/escalation`), 200)).toEqual({ possible: true, open: null });
    await ok(raise(mara, t.ID));
    await sys.worker.drain();
    const now = await read(t.ID);
    expect(now.EscalatedAt).toBeTruthy(); expect(now.Unanswered).toBe(true);
    expect(now.Messages).toMatchObject([{ Body: "Dringend: Der Laden steht still", FromCustomer: true }]);
    expect(await notices(tech, "ticket_escalated", t.ID)).toHaveLength(1);
    expect(codes(await raise(mara, t.ID))[1]).toBe("ALREADY_ESCALATED");
    expect((await read(t.ID)).Messages).toHaveLength(1);
    expect(await ok(mara.get(`${P}/${t.ID}/escalation`), 200)).toMatchObject({ possible: false, open: { name: expect.any(String) } });
    const [e] = (await extras(t.ID)).escalations;
    expect(e).toMatchObject({ fromCustomer: true, endedAt: null });
    await ok(tech.call("POST", `/api/v1/ticket-escalations/${e.id}/end`, { note: "Ersatzkasse steht" }, { "if-match": `W/"${e.version}"` }), 204);
    expect((await read(t.ID)).EscalatedAt).toBeNull();
  });
  test("durch das Team bleibt für den Kunden unsichtbar und endet mit der Lösung", async () => {
    const t = await ticket("Intern eskaliert");
    await ok(raise(nord, t.ID, "Vertragsstrafe droht"));
    expect(await ok(mara.get(`${P}/${t.ID}/escalation`), 200)).toEqual({ possible: true, open: null });
    expect(JSON.stringify((await mara.get(`${O}/Tickets(${t.ID})?$expand=Messages`)).body)).not.toMatch(/Vertragsstrafe|EscalatedAt|Outcome/);
    await ok(raise(mara, t.ID));
    await ok(nord.call("POST", `${T}/${t.ID}/reply`, { body: "Läuft wieder.", status: "resolved" }, await etag(t.ID)));
    expect((await read(t.ID)).EscalatedAt).toBeNull();
    expect((await extras(t.ID)).escalations.every((e: Json) => e.endedAt)).toBe(true);
    expect((await raise(nord, t.ID)).status).toBe(409);
    expect((await raise(sued, t.ID)).status).toBe(404);
  });
});

test("Abschlussart nur beim Lösen und nur durch das Team", async () => {
  const t = await ticket("Abschlussart");
  const status = async (body: object) => nord.call("POST", `${T}/${t.ID}/status`, body, await etag(t.ID));
  expect((await status({ status: "in_progress", outcome: "fixed" })).status).toBe(422);
  await ok(status({ status: "in_progress" }), 204);
  await ok(status({ status: "resolved", resolution: "Kabel saß lose", outcome: "no_fault" }), 204);
  expect(await read(t.ID)).toMatchObject({ Outcome: "no_fault" });
});

describe("Ticketbericht", () => {
  const words = async (who: TestClient, url: string) => {
    const res = await who.raw("GET", url);
    expect(res.statusCode).toBe(200); expect(res.headers["content-type"]).toBe("application/pdf");
    return [...res.rawPayload.toString("latin1").matchAll(/stream\r?\n([\s\S]*?)endstream/g)].map((m) => { try { return inflateSync(Buffer.from(m[1]!, "latin1")).toString("latin1"); } catch { return ""; } }).join("");
  };
  test("interne Notizen stehen nur im internen Bericht", async () => {
    const t = await ticket("Bericht");
    const size = async (who: TestClient, url: string) => (await words(who, url)).length;
    await ok(nord.call("POST", `${O}/Tickets(${t.ID})/Messages`, { Body: "Öffentliche Antwort" }));
    const before = { customer: await size(mara, `${P}/${t.ID}/report.pdf`), plain: await size(nord, `${T}/${t.ID}/report.pdf`), internal: await size(nord, `${T}/${t.ID}/report.pdf?internal=true`) };
    await ok(nord.call("POST", `${O}/Tickets(${t.ID})/Messages`, { Body: "Interne Notiz ".repeat(60), Visibility: "internal" }));
    expect(Math.abs(await size(mara, `${P}/${t.ID}/report.pdf`) - before.customer)).toBeLessThan(200);
    expect(Math.abs(await size(nord, `${T}/${t.ID}/report.pdf`) - before.plain)).toBeLessThan(200);
    expect(await size(nord, `${T}/${t.ID}/report.pdf?internal=true`)).toBeGreaterThan(before.internal + 500);
    expect((await mara.get(`${T}/${t.ID}/report.pdf`)).status).toBe(403);
    expect((await sued.get(`${T}/${t.ID}/report.pdf`)).status).toBe(404);
  });
});
