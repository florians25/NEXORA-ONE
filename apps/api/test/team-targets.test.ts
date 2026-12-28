import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

// Interne Fristen je Priorität und Geschäftszeit; Hinweise, sobald eine Bestellung bearbeitet werden kann
/* eslint-disable @typescript-eslint/no-explicit-any */
let sys: TestSystem, owner: TestClient, tech: TestClient, mara: TestClient, sued: TestClient, tenant: string, techId: string;
const O = "/odata/v4", I = "/api/v1/itsm", C = "/api/v1/catalog", any = { "if-match": "*" };
const ok = (r: { status: number; body: any }) => { expect([r.status, r.body?.error]).toEqual([r.status < 300 ? r.status : 200, undefined]); return r.body; };
const notes = async (who: TestClient, event: string) => ((await who.get("/api/v1/notifications?limit=200")).body.value as any[]).filter((n) => n.event === event);

beforeAll(async () => {
  sys = await startTestSystem();
  [owner, tech, mara, sued] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "mara@lindental.example", "inhaber@suedwind.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient];
  tenant = (await owner.get("/api/v1/me")).body.tenant.id;
  techId = (await sys.owner.query("SELECT id FROM app_user WHERE email = 'technik@nordlicht.example'")).rows[0].id;
  await sys.worker.drain();
}, 60_000);
afterAll(() => sys?.stop());

describe("Interne Fristen je Priorität", () => {
  const ticket = async (priority: { Impact: number; Urgency: number }, queue: string) => {
    const t = ok(await mara.call("POST", `${O}/Tickets`, { Type: "incident", Title: "Netz langsam", Description: "Seit heute" }));
    ok(await owner.call("PATCH", `${O}/Tickets(${t.ID})`, { ...priority, QueueID: queue, AssigneeID: null }, any));
    return t.ID as string;
  };
  const low = { Impact: 3, Urgency: 3 }, high = { Impact: 1, Urgency: 1 };
  const clock = async (id: string) => (await sys.owner.query("SELECT takeover_minutes AS takeover, completion_minutes AS completion, rules, started_at FROM ola_clock WHERE task_id = $1 AND ended_at IS NULL", [id])).rows[0];
  const ola = async (id: string) => ok(await tech.get(`${I}/tickets/${id}`)).ola;

  test("eigene Werte gelten nur für ihre Priorität und wechseln mit ihr, gerechnet ab dem Eintreffen", async () => {
    const bad = await owner.call("POST", `${O}/TicketQueues`, { Name: "Falsch", CompletionP2: 0 });
    expect([bad.status, bad.body.error.details[0].target]).toEqual([422, "CompletionP2"]);
    const queue = ok(await owner.call("POST", `${O}/TicketQueues`, { Name: "Mit Stufen", TakeoverMinutes: 240, CompletionMinutes: 960, TakeoverP1: 15 })).ID;
    const id = await ticket(low, queue), before = await clock(id);
    expect(before).toMatchObject({ takeover: 240, completion: 960 });
    ok(await owner.call("PATCH", `${O}/Tickets(${id})`, high, any));
    const after = await clock(id);
    expect(after).toMatchObject({ takeover: 15, completion: 960 });
    expect(after.started_at).toEqual(before.started_at);
  });

  test("nur für eine Priorität gesetzt: Andere haben keine Frist, zählen nicht mit und bekommen sie beim Hochstufen", async () => {
    const queue = ok(await owner.call("POST", `${O}/TicketQueues`, { Name: "Nur kritisch", TakeoverP1: 30 })).ID, id = await ticket(low, queue);
    expect(await ola(id)).toBeNull();
    const day = new Date().toLocaleDateString("sv", { timeZone: "Europe/Berlin" }), report = async () => (ok(await tech.get(`${I}/ola?from=${day}&to=${day}`)).value as any[]).find((x) => x.id === queue);
    expect(await report()).toBeUndefined();
    await sys.owner.query("UPDATE ola_clock SET started_at = started_at - interval '20 days' WHERE task_id = $1", [id]);
    ok(await owner.call("PATCH", `${O}/Tickets(${id})`, high, any));
    expect(await ola(id)).toMatchObject({ takeover: { state: "late" }, completion: null });
    await sys.owner.query("SELECT schedule_itsm_jobs()");
    await sys.worker.drain();
    expect((await notes(tech, "ola_overdue")).filter((n) => n.ticketId === id)).toHaveLength(1);
    ok(await owner.call("PATCH", `${O}/Tickets(${id})`, low, any));
    expect(await ola(id)).toBeNull();
  });

  test("das Team rechnet in der gewählten Geschäftszeit; fremde Regeln nimmt die Datenbank nicht an", async () => {
    const minutes = [60, 120, 240, 480], policy = ok(await owner.call("POST", "/api/v1/sla-policies", { name: "Rund um die Uhr", isDefault: false, hours: Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((d) => [d, [["00:00", "24:00"]]])), observeHolidays: false, closedDays: [], responseMinutes: minutes, resolutionMinutes: minutes, pauseReasons: ["supplier"] })).id;
    const queue = ok(await owner.call("POST", `${O}/TicketQueues`, { Name: "Bereitschaft", TakeoverMinutes: 60, HoursPolicyID: policy })).ID, id = await ticket(low, queue), k = await clock(id);
    expect(k.rules).toMatchObject({ observeHolidays: false, pauseReasons: ["supplier"], hours: { 7: [["00:00", "24:00"]] } });
    expect(Date.parse((await ola(id)).takeover.dueAt) - k.started_at.getTime()).toBe(3_600_000);
    const foreign = (await sys.owner.query("SELECT id FROM sla_policy WHERE tenant_id <> $1 LIMIT 1", [tenant])).rows[0].id;
    expect((await owner.call("PATCH", `${O}/TicketQueues(${queue})`, { HoursPolicyID: foreign }, any)).status).toBeGreaterThanOrEqual(400);
    expect(ok(await sued.get(`${O}/TicketQueues`)).value.map((q: any) => q.Name)).not.toContain("Bereitschaft");
  });
});

describe("Hinweis zu Bestellungen", () => {
  const service = async (name: string, more: object) => {
    const id = ok(await owner.call("POST", `${C}/manage/services`, { name, active: true, visibility: "customers", form: [], fulfillment: [{ title: "Gerät vorbereiten", assigneeId: techId }, { title: "Versenden" }], ...more })).id;
    const { formVersion } = ok(await mara.get(`${C}/services/${id}`));
    const ticketId = ok(await mara.call("POST", `${C}/services/${id}/orders`, { formVersion, answers: {} })).ticketId as string;
    await sys.worker.drain();
    return ticketId;
  };
  const about = async (who: TestClient, ticketId: string) => (await notes(who, "order_ready")).filter((n) => n.ticketId === ticketId);

  test("ohne Genehmigung erfährt es sofort, wer eine Aufgabe hat, sonst niemand", async () => {
    await sys.owner.query("UPDATE mail_settings SET mode = 'record', from_name = 'Nordlicht', from_address = 'post@nordlicht.example', bound_origin = $2 WHERE tenant_id = $1", [tenant, sys.config.publicUrl.origin]);
    const id = await service("Leihgerät", {});
    expect((await about(tech, id)).map((n) => n.data)).toEqual([expect.objectContaining({ count: 1, task: "Gerät vorbereiten", title: "Leihgerät" })]);
    expect([await about(owner, id), await about(mara, id)]).toEqual([[], []]);
    const mails = (await sys.owner.query("SELECT recipient, subject, body FROM mail_outbound WHERE template = 'staff_order_ready' AND task_id = $1", [id])).rows;
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ recipient: "technik@nordlicht.example", subject: expect.stringContaining("Bestellung bearbeiten") });
    expect(mails[0].body).toContain("- Gerät vorbereiten");
    expect(mails[0].body).not.toContain("Versenden");
  });

  test("mit Genehmigung erst danach, je Bestellung einmal", async () => {
    const id = await service("Laptop", { approvalInternal: true });
    expect(await about(tech, id)).toEqual([]);
    const order = ok(await owner.get(`/api/v1/tickets/${id}/catalog`)).order.id;
    ok(await owner.call("POST", `${C}/orders/${order}/approval`, { approve: true }, any));
    await sys.worker.drain();
    expect(await about(tech, id)).toHaveLength(1);

    const byCustomer = await service("Monitor", { approvalCustomer: true });
    expect(await about(tech, byCustomer)).toEqual([]);
    ok(await mara.call("POST", `/api/v1/tickets/${byCustomer}/status`, { status: "in_progress" }, any));
    await sys.worker.drain();
    expect(await about(tech, byCustomer)).toHaveLength(1);
  });

  test("abgelehnt meldet sich nichts; ohne Aufgaben hören nach der Genehmigung die Zuständigen davon", async () => {
    const no = await service("Tastatur", { approvalCustomer: true });
    ok(await mara.call("POST", `/api/v1/tickets/${no}/status`, { status: "rejected", note: "Doch nicht" }, any));
    await sys.worker.drain();
    expect(await about(tech, no)).toEqual([]);
    const open = await service("Beratung", { approvalCustomer: true, fulfillment: [] });
    ok(await mara.call("POST", `/api/v1/tickets/${open}/status`, { status: "in_progress" }, any));
    await sys.worker.drain();
    expect((await about(tech, open)).map((n) => n.data.count)).toEqual([0]);
    expect(await about(tech, await service("Rückruf", { fulfillment: [] }))).toEqual([]);
  });
});
