import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

// Das Ticket folgt den Reparaturen und Serviceaufträgen, die zu ihm gehören
let sys: TestSystem, boss: TestClient, tech: TestClient, mara: TestClient, bakery: string;
const O = "/odata/v4", R = "/api/v1", any = { "if-match": "*" };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const ok = async (call: Promise<{ status: number; body: Json }>, ...status: number[]): Promise<Json> => {
  const r = await call;
  if (!(status.length ? status : [200, 201, 204]).includes(r.status)) throw new Error(`${r.status}: ${JSON.stringify(r.body)}`);
  return r.body;
};
beforeAll(async () => {
  sys = await startTestSystem();
  [boss, tech, mara] = (await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "mara@lindental.example"].map((e) => sys.login(e)))) as [TestClient, TestClient, TestClient];
  bakery = (await sys.owner.query("SELECT id FROM business_partner WHERE name LIKE 'Bäckerei%'")).rows[0].id;
});
afterAll(() => sys?.stop());

let n = 0;
const ticket = async (): Promise<string> => (await ok(boss.call("POST", `${O}/Tickets`, { Type: "incident", PartnerID: bakery, Title: `Drucker ${++n}`, Description: "druckt nicht" }))).ID;
const state = async (id: string) => (await sys.owner.query("SELECT status, wait_reason AS wait, resolution FROM task WHERE id = $1", [id])).rows[0];
const notes = async (id: string) => (await sys.owner.query("SELECT visibility, body FROM task_message WHERE task_id = $1 ORDER BY seq", [id])).rows as { visibility: string; body: string }[];
const repair = async (taskId?: string): Promise<string> => (await ok(boss.call("POST", `${R}/repairs`, { partnerId: bakery, ...(taskId ? { taskId } : {}), deviceName: "Drucker MX", serialNumber: `WL-${++n}`, symptom: "druckt nicht", accessories: "keines", condition: "gut", backupDuty: "not_needed", accessDuty: "not_needed", billing: "goodwill", billingReason: "Kulanz", receive: true }))).id;
const move = (id: string, status: string, more: object = {}) => ok(tech.call("POST", `${R}/repairs/${id}/status`, { status, ...more }, any));
const handOver = (id: string) => ok(tech.call("POST", `${R}/repairs/${id}/handover`, { way: "pickup", name: "Mara Linden", handedOverAt: new Date().toISOString(), note: "ohne Unterschrift" }, any));
const report = (id: string, workSummary: string) => ok(tech.call("PATCH", `${R}/repairs/${id}`, { diagnosis: "Walze", workSummary }, any));
const order = async (TicketID: string): Promise<string> => (await ok(boss.call("POST", `${O}/ServiceOrders`, { PartnerID: bakery, TicketID, Title: "Leitung prüfen", Type: "onsite" }))).ID;
const work = (id: string, status: string, more: object = {}) => ok(boss.call("POST", `${R}/service-orders/${id}/status`, { status, ...more }, any));
const rules = async (more: object) => { const { version, ...s } = await ok(boss.get(`${R}/itsm/settings`)); return ok(boss.call("PUT", `${R}/itsm/settings`, { priorityMatrix: s.priorityMatrix, autoCloseDays: s.autoCloseDays, expiryDays: s.expiryDays, ...more }, { "if-match": `W/"${version}"` })); };

describe("Ticket und Arbeit", () => {
  test("Reparatur: begonnen, wartet auf Teile und Abholung, mit der Rückgabe gelöst", async () => {
    const t = await ticket(), r = await repair(t);
    expect(await state(t)).toMatchObject({ status: "new" });
    await move(r, "diagnosis"); expect(await state(t)).toMatchObject({ status: "in_progress", wait: null });
    await report(r, "Walze getauscht");
    await move(r, "parts"); expect(await state(t)).toMatchObject({ status: "waiting", wait: "supplier" });
    await move(r, "in_repair"); expect(await state(t)).toMatchObject({ status: "in_progress", wait: null });
    await move(r, "quality"); await move(r, "ready"); expect(await state(t)).toMatchObject({ status: "waiting", wait: "customer" });
    await handOver(r); expect(await state(t)).toMatchObject({ status: "resolved", resolution: "Walze getauscht" });
  });
  test("Serviceauftrag: Start, Unterbrechung, Abschluss und Wiederaufnahme", async () => {
    const t = await ticket(), o = await order(t);
    await work(o, "in_progress"); expect(await state(t)).toMatchObject({ status: "in_progress" });
    await work(o, "on_hold", { note: "Kunde schließt früher" }); expect(await state(t)).toMatchObject({ status: "waiting", wait: "appointment" });
    await work(o, "in_progress"); await work(o, "completed", { workSummary: "Leitung neu verlegt" });
    expect(await state(t)).toMatchObject({ status: "resolved", resolution: "Leitung neu verlegt" });
    await work(o, "in_progress", { note: "Dose vergessen" }); expect(await state(t)).toMatchObject({ status: "in_progress" });
    expect((await notes(t)).at(-1)).toMatchObject({ visibility: "public", body: expect.stringMatching(/^Die Arbeit wird fortgesetzt: Serviceauftrag 15/) });
  });
  test("Zeiterfassung am Auftrag beginnt auch das Ticket", async () => {
    const t = await ticket(), o = await order(t), activityTypeId = (await sys.owner.query("SELECT id FROM activity_type WHERE active LIMIT 1")).rows[0].id;
    const timer = (action: string, more: object = {}) => ok(boss.call("POST", `${R}/time/operations`, { id: crypto.randomUUID(), action, occurredAt: new Date().toISOString(), ...more }));
    await timer("start", { orderId: o, activityTypeId, kind: "work" });
    expect(await state(t)).toMatchObject({ status: "in_progress" });
  });
  test("gelöst wird erst mit der letzten Arbeit; der Hinweis nennt, was noch offen ist, nur dem Team", async () => {
    const t = await ticket(), r = await repair(t), o = await order(t);
    await work(o, "in_progress"); await work(o, "completed", { workSummary: "Netz geprüft" });
    expect(await state(t)).toMatchObject({ status: "in_progress" });
    expect((await ok(boss.get(`${R}/tickets/${t}/transitions`))).openWork).toEqual([{ kind: "repair", id: r, number: expect.any(String), name: "Drucker MX", status: "received" }]);
    expect((await ok(mara.get(`${R}/tickets/${t}/transitions`))).openWork).toEqual([]);
    // Warten kann das Ticket nur, wenn sonst nichts läuft; gelöst enthält beide Arbeiten
    await move(r, "diagnosis"); await report(r, "Walze getauscht"); await move(r, "in_repair"); await move(r, "quality"); await move(r, "ready"); await handOver(r);
    expect(await state(t)).toMatchObject({ status: "resolved", resolution: "Drucker MX: Walze getauscht\nLeitung prüfen: Netz geprüft" });
  });
  test("ohne Erfolg oder storniert entscheidet der Service Desk und findet eine interne Notiz", async () => {
    const t = await ticket(), r = await repair(t);
    await move(r, "diagnosis"); await ok(tech.call("PATCH", `${R}/repairs/${r}`, { diagnosis: "Platine gebrochen" }, any));
    await move(r, "ready", { outcome: "not_repairable", note: "Ersatzteil gibt es nicht mehr" }); await handOver(r);
    expect(await state(t)).toMatchObject({ status: "in_progress" });
    expect((await notes(t)).at(-1)).toMatchObject({ visibility: "internal", body: expect.stringContaining("nicht reparierbar") });
    const u = await ticket(), o = await order(u);
    await work(o, "in_progress"); await work(o, "cancelled", { note: "Doppelt erfasst" });
    expect(await state(u)).toMatchObject({ status: "in_progress" });
    expect((await notes(u)).at(-1)).toMatchObject({ visibility: "internal", body: expect.stringMatching(/wurde storniert\. Doppelt erfasst$/) });
  });
  test("offene Unter-Tickets halten das Lösen auf, nicht die Arbeit", async () => {
    const t = await ticket(), child = await ticket(), o = await order(t);
    await sys.owner.query("UPDATE task SET parent_id = $2 WHERE id = $1", [child, t]);
    await work(o, "in_progress"); await work(o, "completed", { workSummary: "erledigt" });
    expect(await state(t)).toMatchObject({ status: "in_progress" });
    expect((await notes(t)).at(-1)).toMatchObject({ visibility: "internal", body: expect.stringContaining("Unter-Tickets") });
  });
  test("eine laufende Reparatur lässt sich nachträglich zuordnen und bringt ihren Stand mit", async () => {
    const r = await repair(), t = await ticket();
    await move(r, "diagnosis"); await report(r, "Walze getauscht"); await move(r, "parts");
    await ok(tech.call("PATCH", `${R}/repairs/${r}`, { taskId: t }, any));
    expect(await state(t)).toMatchObject({ status: "waiting", wait: "supplier" });
    expect((await ok(boss.get(`${R}/tickets/${t}/devices`))).repairs).toMatchObject([{ id: r }]);
    const foreign = (await sys.owner.query("SELECT id FROM task WHERE partner_id <> $1 LIMIT 1", [bakery])).rows[0].id;
    expect((await tech.call("PATCH", `${R}/repairs/${await repair()}`, { taskId: foreign }, any)).status).toBeGreaterThanOrEqual(400);
  });
  test("Entscheidungen des Service Desks bleiben stehen", async () => {
    const t = await ticket(), r = await repair(t);
    await move(r, "diagnosis"); await report(r, "Walze getauscht"); await move(r, "parts");
    await ok(boss.call("POST", `${R}/tickets/${t}/status`, { status: "resolved", resolution: "Leihgerät genügt" }, any));
    await move(r, "in_repair"); expect(await state(t)).toMatchObject({ status: "resolved", resolution: "Leihgerät genügt" });
  });
  test("jede Regel ist abschaltbar", async () => {
    await rules({ workProgress: false, workWaiting: false, workResolve: false, workWarn: false });
    const t = await ticket(), o = await order(t);
    await work(o, "in_progress"); expect(await state(t)).toMatchObject({ status: "new" });
    expect((await ok(boss.get(`${R}/tickets/${t}/transitions`))).openWork).toEqual([]);
    await work(o, "completed", { workSummary: "erledigt" }); expect(await state(t)).toMatchObject({ status: "new" });
    expect(await rules({ workProgress: true, workWaiting: true, workResolve: true, workWarn: true })).toMatchObject({ workProgress: true, workResolve: true });
  });
});
