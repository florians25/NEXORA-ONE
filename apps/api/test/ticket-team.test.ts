import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { storageOf } from "../src/modules/communication/index.ts";
import { parseMail, receive, type InboundContext } from "../src/modules/communication/inbound.ts";
import { ticketToken } from "../src/modules/communication/mail.ts";
import { Stores } from "../src/modules/communication/storage.ts";
import { model } from "../src/modules/model.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

// Zusammenarbeit am Ticket: Mitlesen, Informieren, Freigabe des Kunden, Rückfrage an Dritte, Zurückstellen, nächstes Ticket
let sys: TestSystem, ctx: InboundContext, tenant: string, bakery: string, main: string, techId: string;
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
const ticket = async (Title: string, more: object = {}) => ok(nord.call("POST", `${O}/Tickets`, { Type: "request", PartnerID: bakery, ContactID: main, Title, Description: Title, ...more }));
const read = (id: string) => ok(nord.get(`${O}/Tickets(${id})?$expand=Messages`), 200);
const reply = async (id: string, body: object) => nord.call("POST", `${T}/${id}/reply`, body, { "if-match": (await read(id))["@odata.etag"] });
const detail = (r: { status: number; body: Json }) => [r.status, r.body.error.details[0].target, r.body.error.details[0].code];
const notes = async (who: TestClient, event: string, id: string) => ((await who.get("/api/v1/notifications?limit=200")).body.value as Json[]).filter((n) => n.event === event && JSON.stringify(n).includes(id));

beforeAll(async () => {
  sys = await startTestSystem();
  [nord, tech, sued, mara] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient];
  tenant = (await nord.get("/api/v1/me")).body.tenant.id;
  bakery = (await one("SELECT id FROM business_partner WHERE name LIKE 'Bäckerei%'")).id;
  main = (await one("SELECT id FROM contact WHERE partner_id = $1 AND is_primary", [bakery])).id;
  techId = (await one("SELECT id FROM app_user WHERE email = 'technik@nordlicht.example'")).id;
  const storage = storageOf(sys.config);
  ctx = { db: sys.db, config: sys.config, stores: new Stores(storage), storage, model };
  await sys.worker.drain();
}, 60_000);
afterAll(() => sys?.stop());

test("Mitlesen: andere sehen, wer das Ticket offen hat und schreibt, bis er geht oder verstummt", async () => {
  const t = await ticket("Zwei zugleich"), at = (who: TestClient, body: object = {}) => who.call("POST", `${T}/${t.ID}/presence`, body);
  expect((await ok(at(nord), 200)).value).toEqual([]);
  expect((await ok(at(tech, { writing: true }), 200)).value).toHaveLength(1);
  expect((await ok(at(nord), 200)).value).toMatchObject([{ id: techId, writing: true }]);
  await sys.owner.query("UPDATE task_presence SET seen_at = now() - interval '2 minutes' WHERE user_id = $1", [techId]);
  expect((await ok(at(nord), 200)).value).toEqual([]);
  await ok(at(tech), 200); await ok(at(tech, { leaving: true }), 200);
  expect((await ok(at(nord), 200)).value).toEqual([]);
  expect((await at(sued)).status).toBe(404);
  expect((await at(mara)).status).toBe(403);
});

test("Interne Notiz informiert Kolleg:innen und macht sie zu Beobachtern; bei Antworten an den Kunden nicht möglich", async () => {
  const t = await ticket("Wer kennt sich aus?");
  expect(detail(await reply(t.ID, { body: "x", informUserIds: [techId] }))).toEqual([422, "informUserIds", "INVALID_VALUE"]);
  expect(detail(await reply(t.ID, { body: "x", visibility: "internal", informUserIds: [bakery] }))).toEqual([422, "informUserIds", "REFERENCE_INVALID"]);
  await ok(reply(t.ID, { body: "Kannst du kurz schauen?", visibility: "internal", informUserIds: [techId] }));
  await sys.worker.drain();
  expect(await one("SELECT count(*)::int AS n FROM task_watcher WHERE task_id = $1 AND user_id = $2", [t.ID, techId])).toEqual({ n: 1 });
  expect((await notes(tech, "ticket_message", t.ID)).length + (await notes(tech, "ticket_note", t.ID)).length).toBe(1);
});

describe("Freigabe durch den Kunden", () => {
  const ask = async (id: string, body: object = {}) => (await ok(nord.call("POST", `${T}/${id}/approvals`, { question: "Dürfen wir den Server heute neu starten?", ...body }))).id as string;
  const decide = (id: string, approval: string, body: object, who = mara) => who.call("POST", `${P}/${id}/approvals/${approval}/decision`, body);
  const state = (id: string) => one("SELECT status, note, decided_by_name, channel FROM task_approval WHERE id = $1", [id]);

  test("Im Portal entschieden: einmal, mit Name, Nachricht und laufendem Ticket", async () => {
    const t = await ticket("Neustart"), a = await ask(t.ID);
    expect(await read(t.ID)).toMatchObject({ Status: "waiting", WaitReason: "customer", Messages: [{ Visibility: "public", Body: "Bitte um Freigabe: Dürfen wir den Server heute neu starten?" }] });
    expect((await ok(mara.get(`${P}/${t.ID}/approvals`), 200)).value).toMatchObject([{ id: a, status: "open", canDecide: true }]);
    expect(detail(await decide(t.ID, a, { approved: false }))).toEqual([422, "note", "REQUIRED"]);
    await ok(decide(t.ID, a, { approved: true, note: "Ab 18 Uhr" }), 204);
    expect(await state(a)).toMatchObject({ status: "approved", note: "Ab 18 Uhr", channel: "portal", decided_by_name: expect.stringContaining("Mara") });
    const now = await read(t.ID);
    expect(now.Status).toBe("in_progress");
    expect(now.Messages[0]).toMatchObject({ FromCustomer: true, Body: expect.stringContaining("Freigabe erteilt") });
    expect((await decide(t.ID, a, { approved: false, note: "doch nicht" })).status).toBe(409);
    await expect(sys.owner.query("UPDATE task_approval SET status = 'declined' WHERE id = $1", [a])).rejects.toThrow(/unverändert/);
  });
  test("Nur die gefragte Person oder wer genehmigen darf; niemand über ein anderes Ticket", async () => {
    const t = await ticket("Kauf"), other = await ticket("Anderes"), a = await ask(t.ID);
    expect((await decide(other.ID, a, { approved: true })).status).toBe(404);
    expect((await decide(t.ID, a, { approved: true }, nord)).status).toBe(403);
    expect((await nord.call("GET", `${P}/${t.ID}/approvals`)).status).toBe(403);
    expect((await sued.get(`${T}/${t.ID}/approvals`)).status === 200 ? (await sued.get(`${T}/${t.ID}/approvals`)).body.value : []).toEqual([]);
    await sys.owner.query("UPDATE role SET permissions = array_remove(permissions, 'ticket.approve') WHERE key = 'customer_admin'");
    try {
      const again = await sys.login("mara@lindental.example");
      const mail = (await one("SELECT email FROM contact WHERE id = $1", [main])).email;
      await sys.owner.query("UPDATE contact SET email = 'jemand@lindental.example' WHERE id = $1", [main]);
      expect((await ok(again.get(`${P}/${t.ID}/approvals`), 200)).value[0].canDecide).toBe(false);
      expect((await decide(t.ID, a, { approved: true }, again)).status).toBe(403);
      await sys.owner.query("UPDATE contact SET email = 'mara@lindental.example' WHERE id = $1", [main]);
      const named = await ask(other.ID, { contactId: main });
      expect((await decide(other.ID, named, { approved: true }, again)).status).toBe(204);
      await sys.owner.query("UPDATE contact SET email = $2 WHERE id = $1", [main, mail]);
    } finally { await sys.owner.query("UPDATE role SET permissions = array_append(permissions, 'ticket.approve') WHERE key = 'customer_admin'"); }
  });
  test("Telefonische Entscheidung trägt das Team mit Name ein, mit Stand; Zurückziehen geht ohne", async () => {
    const t = await ticket("Am Telefon"), a = await ask(t.ID), url = `/api/v1/ticket-approvals/${a}/record`, tag = { "if-match": 'W/"1"' };
    expect(detail(await nord.call("POST", url, { decision: "approved", channel: "phone" }, tag))).toEqual([422, "name", "REQUIRED"]);
    expect((await nord.call("POST", url, { decision: "approved", name: "Frau Lind", channel: "phone" })).status).toBe(428);
    await ok(nord.call("POST", url, { decision: "declined", name: "Frau Lind", channel: "phone", note: "Zu teuer" }, tag), 204);
    expect(await state(a)).toEqual({ status: "declined", note: "Zu teuer", decided_by_name: "Frau Lind", channel: "phone" });
    const now = await read(t.ID);
    expect([now.Status, now.Messages[0].Visibility]).toEqual(["in_progress", "internal"]);
    const b = await ask(t.ID);
    await ok(nord.call("POST", `/api/v1/ticket-approvals/${b}/record`, { decision: "withdrawn" }, tag), 204);
    expect((await ok(mara.get(`${P}/${t.ID}/approvals`), 200)).value.map((x: Json) => x.id)).toEqual([a]);
  });
  test("Startseite im Portal nennt die Bitte einmal; ist das Ticket erledigt, fragt niemand mehr", async () => {
    const t = await ticket("Startseite"), a = await ask(t.ID);
    const waiting = async () => (await ok(mara.get("/api/v1/portal/home"), 200)).waiting.filter((w: Json) => w.id === t.ID).map((w: Json) => w.kind);
    expect(await waiting()).toEqual(["ticket_approval"]);
    await ok(nord.call("POST", `${T}/${t.ID}/status`, { status: "cancelled", note: "Hat sich erledigt" }, { "if-match": "*" }), 204);
    expect(await waiting()).toEqual([]);
    expect((await ok(mara.get(`${P}/${t.ID}/approvals`), 200)).value).toEqual([]);
    expect((await decide(t.ID, a, { approved: true })).status).toBe(409);
    expect((await state(a)).status).toBe("open");
  });
});

describe("Rückfrage an Dritte", () => {
  const question = { name: "Hersteller Support", email: "support@hersteller.example", subject: "Garantiefall", body: "Ist das Gerät noch in Garantie?" };
  const arrive = async (from: string, to: string, text: string) => {
    const id = randomUUID(), raw = Buffer.from([`From: Support <${from}>`, `To: ${to}`, `Message-ID: <${id}@test>`, "Subject: Re: Garantiefall", "Content-Type: text/plain", "", text].join("\r\n"));
    const result = await receive(ctx, tenant, await parseMail(raw), raw);
    return { result, mail: await one("SELECT status, reason, task_id FROM mail_inbound WHERE tenant_id = $1 AND message_ref = $2", [tenant, `<${id}@test>`]) };
  };
  test("ohne E-Mail-Versand geht nichts hinaus", async () => {
    const t = await ticket("Ohne Versand");
    expect((await nord.call("POST", `${T}/${t.ID}/external`, question)).body.error.code).toBe("MAIL_OFF");
    expect((await read(t.ID)).Messages).toEqual([]);
  });
  test("Antwort landet intern, das Ticket läuft weiter, der Kunde erfährt nichts davon", async () => {
    const { version, smtpPasswordSet: _a, imapPasswordSet: _b, suspended: _c, fetch: _d, ...current } = (await nord.get("/api/v1/communication/settings")).body;
    await ok(nord.call("PUT", "/api/v1/communication/settings", { ...current, mode: "record", fromName: "Service", fromAddress: "service@nordlicht.example", smtpHost: "127.0.0.1", smtpSecurity: "none" }, { "if-match": `W/"${version}"` }), 200);
    const t = await ticket("Netzteil defekt");
    const customer = (await one("SELECT email FROM contact WHERE id = $1", [main])).email;
    expect(detail(await nord.call("POST", `${T}/${t.ID}/external`, { ...question, email: customer }))).toEqual([422, "email", "EXTERNAL_IS_CUSTOMER"]);
    expect(detail(await nord.call("POST", `${T}/${t.ID}/external`, { ...question, email: "kein" }))).toEqual([422, "email", "INVALID_EMAIL"]);
    await ok(nord.call("POST", `${T}/${t.ID}/external`, { ...question, wait: true }));
    await sys.worker.drain();
    expect(await one("SELECT subject, body FROM mail_outbound WHERE recipient = $1", [question.email])).toMatchObject({ subject: `Garantiefall (${t.Number})`, body: expect.stringContaining(question.body) });
    expect(await read(t.ID)).toMatchObject({ Status: "waiting", WaitReason: "supplier" });

    const to = `service+${ticketToken(t.ID, tenant, sys.config)}@nordlicht.example`;
    // Fremder Absender mit richtiger Kennung und richtiger Absender ohne Kennung kommen nicht durch
    expect((await arrive("fremd@irgendwo.example", to, "Hallo")).mail.status).not.toBe("accepted");
    expect((await arrive(question.email, "service@nordlicht.example", "Hallo")).mail.status).not.toBe("accepted");
    expect(await arrive(question.email, to, "Ja, bis März.")).toMatchObject({ result: "accepted", mail: { task_id: t.ID } });
    await sys.worker.drain();
    const now = await read(t.ID);
    expect(now.Status).toBe("in_progress");
    expect(now.Messages[0]).toMatchObject({ Visibility: "internal", Body: "Ja, bis März." });
    expect((await ok(nord.get(`${T}/${t.ID}/external`), 200)).value).toMatchObject([{ email: question.email, answeredAt: expect.any(String) }]);
    expect(JSON.stringify((await ok(mara.get(`${O}/Tickets(${t.ID})?$expand=Messages`), 200)).Messages)).toBe("[]");
    // Spätere Antworten an den Kunden gehen nicht an den Dritten
    await ok(reply(t.ID, { body: "Wir tauschen auf Garantie." }));
    await sys.worker.drain();
    expect((await sys.owner.query("SELECT template FROM mail_outbound WHERE recipient = $1", [question.email])).rows).toEqual([{ template: "external_question" }]);
    expect((await mara.get(`${T}/${t.ID}/external`)).status).toBe(403);
  });
});

test("Zurückstellen: wartet bis zum Termin und läuft dann von selbst weiter", async () => {
  const t = await ticket("Nach dem Umzug"), until = new Date(Date.now() + 86_400_000).toISOString();
  expect(detail(await reply(t.ID, { body: "x", until }))).toEqual([422, "until", "INVALID_VALUE"]);
  expect((await reply(t.ID, { body: "x", status: "waiting", until: "2020-01-01T08:00:00Z" })).status).toBe(422);
  expect((await read(t.ID)).Messages).toEqual([]);
  await ok(reply(t.ID, { body: "Wir melden uns nach dem Umzug.", status: "waiting", until }));
  const due = async () => { await sys.owner.query("INSERT INTO job (tenant_id, kind, key) VALUES ($1, 'desk.follow_up', $2)", [tenant, `test:${randomUUID()}`]); await sys.worker.drain(); };
  await due();
  expect((await read(t.ID)).Status).toBe("waiting");
  await sys.owner.query("UPDATE follow_up SET due_at = now() - interval '1 minute' WHERE task_id = $1", [t.ID]);
  await due();
  expect((await read(t.ID)).Status).toBe("in_progress");
  expect(await one("SELECT status FROM follow_up WHERE task_id = $1", [t.ID])).toEqual({ status: "done" });
});

test("Nächstes Ticket: das dringendste freie, jedes nur einmal; ohne Auswahl keines", async () => {
  await sys.owner.query("UPDATE task SET assignee_id = $1 WHERE assignee_id IS NULL AND tenant_id = $2", [techId, tenant]);
  const low = await ticket("Kann warten", { Impact: 3, Urgency: 3 }), high = await ticket("Eilt", { Impact: 1, Urgency: 1 });
  await sys.owner.query("UPDATE task SET assignee_id = NULL, queue_id = NULL WHERE id = ANY($1)", [[low.ID, high.ID]]);
  const next = async (who = nord) => (await ok(who.call("POST", `${T}/next`), 200)).id;
  const both = await Promise.all([next(), next(tech)]);
  expect(new Set(both)).toEqual(new Set([low.ID, high.ID]));
  expect(await next()).toBeNull();
  await sys.owner.query("UPDATE task SET assignee_id = NULL WHERE id = ANY($1)", [[low.ID, high.ID]]);
  expect(await next()).toBe(high.ID);
  expect((await mara.call("POST", `${T}/next`)).status).toBe(403);
});
