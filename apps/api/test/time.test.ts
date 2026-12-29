import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem;
let nord: TestClient, sued: TestClient, tech: TestClient, books: TestClient;
let bakery: string, alex: string, work: string, inside: string;
const O = "/odata/v4", R = "/api/v1";
beforeAll(async () => {
  sys = await startTestSystem();
  [nord, sued, tech, books] = await Promise.all(["inhaber@nordlicht.example", "inhaber@suedwind.example", "technik@nordlicht.example", "buchhaltung@nordlicht.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient];
  bakery = (await nord.get(`${O}/BusinessPartners?$filter=startswith(Name,'Bäckerei')`)).body.value[0].ID;
  alex = (await nord.get(`${O}/Agents?$filter=startswith(DisplayName,'Alex')`)).body.value[0].ID;
  const types = (await nord.get(`${O}/ActivityTypes`)).body.value;
  [work, inside] = ["Service vor Ort", "Intern"].map((n) => types.find((t: { Name: string }) => t.Name === n).ID) as [string, string];
});
afterAll(() => sys?.stop());

const any = { "if-match": "*" };
const newOrder = async () => (await nord.call("POST", `${O}/ServiceOrders`, { PartnerID: bakery, Title: "Zeitauftrag" })).body.ID as string;
const op = (who: TestClient, action: string, more: object = {}) => who.call("POST", `${R}/time/operations`, { id: randomUUID(), action, ...more });
// Fester Bezug: Zwischen zwei Aufrufen vergeht sonst unter Last eine Sekunde
const START = Date.now();
const ago = (minutes: number) => new Date(START - minutes * 60_000).toISOString();
const entries = async (who: TestClient, query: string) => (await who.get(`${R}/time-entries?${query}`)).body;
const manual = (who: TestClient, startedAt: string, endedAt: string, more: object = {}) =>
  who.call("POST", `${R}/time-entries`, { id: randomUUID(), activityTypeId: inside, segments: [{ kind: "work", startedAt, endedAt }], ...more });

describe("Timer", () => {
  test("Vergessener Timer: wird gemeldet, nachträgliches Ende möglich, Freigabe nur begründet oder korrigiert", async () => {
    const { entryId } = (await op(tech, "start", { activityTypeId: inside, occurredAt: ago(15 * 60 + 200) })).body;
    expect((await tech.get(`${R}/time/timer`)).body.active).toMatchObject({ forgotten: true });
    await op(tech, "stop", { entryId, occurredAt: ago(200) });
    const [e] = (await entries(nord, `userId=${alex}&status=recorded`)).value.filter((x: { id: string }) => x.id === entryId);
    expect(e).toMatchObject({ implausible: true, late: true });
    const decide = (body: object) => nord.call("POST", `${R}/time-entries/${entryId}/decision`, body, any);
    expect((await decide({ decision: "release" })).body.error.code).toBe("TIME_IMPLAUSIBLE");
    const correct = (body: object, who = tech) => who.call("POST", `${R}/time-entries/${entryId}/corrections`, { segmentId: e.segments[0].id, ...body }, any);
    expect((await correct({ endedAt: ago(12 * 60) , reason: " " })).status).toBe(422);
    expect((await correct({ endedAt: ago(12 * 60), reason: "Feierabend vergessen" })).status).toBe(204);
    expect((await correct({ endedAt: ago(11 * 60), reason: "nochmal" })).body.error.code).toBe("SEGMENT_OUTDATED");
    const after = (await entries(tech, `userId=${alex}`)).value.find((x: { id: string }) => x.id === entryId);
    expect(after).toMatchObject({ corrected: true, implausible: false });
    expect(after.segments).toHaveLength(2);
    expect(after.segments.find((s: { valid: boolean }) => !s.valid)).toMatchObject({ id: e.segments[0].id, startedAt: e.segments[0].startedAt, endedAt: e.segments[0].endedAt });
    expect((await decide({ decision: "release" })).status).toBe(204);
  });

  test("Start, Pause, Fortsetzen, Anfahrt, Wechsel, Stopp – Summen aus Zeitpunkten", async () => {
    const [a, b] = [await newOrder(), await newOrder()];
    const started = await op(tech, "start", { orderId: a, activityTypeId: work, kind: "travel", occurredAt: ago(100) });
    expect(started.body).toMatchObject({ replayed: false, active: { status: "running", kind: "travel", orderId: a, billable: true, paused: false } });
    const entryId = started.body.entryId;
    expect((await nord.get(`${O}/ServiceOrders(${a})`)).body.Status).toBe("new"); // Anfahrt beginnt die Arbeit noch nicht
    expect((await op(tech, "start", { activityTypeId: inside })).body.error.code).toBe("TIMER_ACTIVE");
    expect((await op(tech, "switch", { entryId, orderId: a, activityTypeId: work, kind: "work", occurredAt: ago(80) })).body.entryId).toBe(entryId);
    expect((await nord.get(`${O}/ServiceOrders(${a})`)).body).toMatchObject({ Status: "in_progress", LeadID: alex });
    expect((await op(tech, "resume", { entryId })).body.error.code).toBe("TIMER_STATE");
    expect((await op(tech, "pause", { entryId, occurredAt: ago(50) })).body.active).toMatchObject({ paused: true, kind: "work", workedSeconds: 3000 });
    expect((await op(tech, "pause", { entryId })).body.error.code).toBe("TIMER_STATE");
    await op(tech, "resume", { entryId, occurredAt: ago(40) });
    expect((await nord.call("POST", `${R}/service-orders/${a}/status`, { status: "completed", workSummary: "x" }, any)).body.error.code).toBe("ORDER_TIMER_ACTIVE");
    const switched = (await op(tech, "switch", { entryId, orderId: b, activityTypeId: work, occurredAt: ago(30) })).body;
    expect(switched.entryId).not.toBe(entryId);
    // Ein zweites Gerät mit altem Stand hält nicht den falschen Timer an
    expect((await op(tech, "stop", { entryId })).body.error.code).toBe("TIMER_STATE");
    expect((await op(tech, "stop", { entryId: switched.entryId, occurredAt: ago(31) })).body.error.details[0].code).toBe("INVALID_TIME");
    expect((await op(tech, "stop", { entryId: switched.entryId, occurredAt: ago(10), description: "Kabel verlegt" })).body.active).toBeNull();
    const [first] = (await entries(tech, `orderId=${a}`)).value;
    expect(first).toMatchObject({ status: "recorded", workSeconds: 40 * 60, travelSeconds: 20 * 60, breakSeconds: 10 * 60, late: true, corrected: false });
    expect(first.segments.map((s: { kind: string }) => s.kind)).toEqual(["travel", "work", "break", "work"]);
    expect((await entries(tech, `orderId=${b}`)).value[0]).toMatchObject({ workSeconds: 1200, description: "Kabel verlegt" });
  });

  test("Wiederholte Übertragung wirkt einmal; dieselbe UUID mit anderem Inhalt wird abgelehnt", async () => {
    const id = randomUUID();
    const body = { id, action: "start", activityTypeId: inside, description: "Büro" };
    const results = await Promise.all(Array.from({ length: 5 }, () => tech.call("POST", `${R}/time/operations`, body)));
    expect(results.map((r) => [r.status, r.body.replayed]).sort()).toEqual([[200, false], ...Array(4).fill([200, true])]);
    expect(new Set(results.map((r) => r.body.entryId)).size).toBe(1);
    expect((await tech.call("POST", `${R}/time/operations`, { ...body, description: "Anders" })).body.error.code).toBe("OPERATION_REUSED");
    expect((await nord.call("POST", `${R}/time/operations`, body)).body.error.code).toBe("OPERATION_REUSED");
    await op(tech, "stop", { entryId: results[0]!.body.entryId });
    // Verspätete Wiederholung des Starts startet nichts neu
    expect((await tech.call("POST", `${R}/time/operations`, body)).body).toMatchObject({ replayed: true, active: null });
  });

  test("Datenbank erzwingt einen aktiven Timer und unveränderliche Rohzeiten", async () => {
    const starts = await Promise.all([1, 2, 3].map(() => op(nord, "start", { activityTypeId: inside })));
    expect(starts.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    const { entryId } = starts.find((r) => r.status === 200)!.body;
    await expect(sys.owner.query("INSERT INTO time_segment (tenant_id, user_id, entry_id, kind, started_at) SELECT tenant_id, user_id, id, 'work', now() + interval '1 second' FROM time_entry WHERE id = $1", [entryId])).rejects.toThrow(/time_segment_one_active/);
    await op(nord, "stop", { entryId });
    for (const sql of ["UPDATE time_segment SET started_at = started_at - interval '1 hour'", "UPDATE time_segment SET ended_at = now()", "DELETE FROM time_segment"]) await expect(sys.owner.query(sql)).rejects.toThrow(/immutable/);
    await expect(sys.owner.query("DELETE FROM time_operation")).rejects.toThrow(/append-only/);
  });

  test("Zeitpunkte in der Zukunft, zu alt oder vor dem Beginn sind unmöglich", async () => {
    for (const occurredAt of [new Date(Date.now() + 600_000).toISOString(), ago(60 * 24 * 40)]) expect((await op(tech, "start", { activityTypeId: inside, occurredAt })).status).toBe(422);
    expect((await op(tech, "start", { activityTypeId: inside, orderId: randomUUID() })).status).toBe(404);
    expect((await op(tech, "start", {})).body.error.details[0].target).toBe("activityTypeId");
  });
});

describe("Nachtragen, Tage, Freigabe", () => {
  test("Mitternacht und Zeitumstellung: Dauer nach echten Stunden, Tage nach Berliner Kalender", async () => {
    // 24. auf 25. Oktober 2026: 23 bis 4 Uhr sind wegen der Winterzeit sechs Stunden
    expect((await manual(tech, "2026-10-24T21:00:00Z", "2026-10-25T03:00:00Z")).status).toBe(201);
    const days = (await tech.get(`${R}/time/days?from=2026-10-24&days=2`)).body.value;
    expect(days).toEqual([{ day: "2026-10-24", work: 3600, travel: 0, break: 0 }, { day: "2026-10-25", work: 5 * 3600, travel: 0, break: 0 }]);
    const [e] = (await entries(tech, "from=2026-10-24&to=2026-10-24")).value;
    expect(e).toMatchObject({ day: "2026-10-24", workSeconds: 6 * 3600 });
    // Sommerzeit: der 29. März hat 23 Stunden
    await manual(tech, "2026-03-28T23:00:00Z", "2026-03-29T22:00:00Z");
    expect((await tech.get(`${R}/time/days?from=2026-03-29&days=2`)).body.value.map((d: { work: number }) => d.work)).toEqual([23 * 3600, 0]);
  });

  test("Keine doppelten Zeiten; Nachtrag ist wiederholbar", async () => {
    const [from, to] = ["2026-09-01T08:00:00Z", "2026-09-01T09:00:00Z"];
    const body = { id: randomUUID(), activityTypeId: inside, segments: [{ kind: "work", startedAt: from, endedAt: to }] };
    expect((await tech.call("POST", `${R}/time-entries`, body)).status).toBe(201);
    expect(await tech.call("POST", `${R}/time-entries`, body)).toMatchObject({ status: 200, body: { replayed: true } });
    expect((await manual(tech, "2026-09-01T08:30:00Z", "2026-09-01T09:30:00Z")).body.error.code).toBe("TIME_OVERLAP");
    expect((await manual(tech, to, "2026-09-01T09:30:00Z")).status).toBe(201);
    expect((await manual(nord, from, to)).status).toBe(201); // andere Person
    expect((await manual(tech, to, from)).status).toBe(422);
  });

  test("Freigabe rundet nur die abrechenbaren Minuten; danach gesperrt; Zurückweisen mit Grund", async () => {
    const orderId = await newOrder();
    const settings = (await nord.get(`${O}/TimeSettings`)).body.value[0];
    expect((await tech.call("PATCH", `${O}/TimeSettings(${settings.ID})`, { RoundingMinutes: 5 }, any)).status).toBe(403);
    expect((await nord.call("PATCH", `${O}/TimeSettings(${settings.ID})`, { RoundingMinutes: 15, MinimumMinutes: 30 }, any)).status).toBe(200);
    const id = (await manual(tech, "2026-09-02T08:00:00Z", "2026-09-02T08:47:30Z", { orderId, activityTypeId: work })).body.id;
    const decide = (who: TestClient, body: object, match = "*", entry = id) => who.call("POST", `${R}/time-entries/${entry}/decision`, body, { "if-match": match });
    expect((await decide(tech, { decision: "release" })).status).toBe(403);
    expect((await decide(sued, { decision: "release" })).status).toBe(404);
    expect((await decide(nord, { decision: "reject" })).status).toBe(422);
    expect((await decide(nord, { decision: "release" }, 'W/"77"')).status).toBe(412);
    expect((await decide(nord, { decision: "release" })).status).toBe(204);
    const get = async () => (await entries(nord, `orderId=${orderId}`)).value[0];
    expect(await get()).toMatchObject({ status: "released", workSeconds: 2850, billableMinutes: 60, decidedByName: "Kim Petersen" });
    expect((await tech.call("PATCH", `${R}/time-entries/${id}`, { description: "x" }, any)).body.error.code).toBe("TIME_RELEASED");
    // Eine spätere Regeländerung lässt freigegebene Minuten unberührt
    await nord.call("PATCH", `${O}/TimeSettings(${settings.ID})`, { RoundingMinutes: 1, MinimumMinutes: 0 }, any);
    expect((await get()).billableMinutes).toBe(60);
    expect((await decide(nord, { decision: "withdraw", note: "Falscher Auftrag" })).status).toBe(204);
    expect((await decide(nord, { decision: "reject", note: "Bitte Tätigkeit beschreiben" })).status).toBe(204);
    expect((await tech.call("PATCH", `${R}/time-entries/${id}`, { description: "Netzteil getauscht" }, any)).status).toBe(204);
    expect(await get()).toMatchObject({ status: "recorded", billableMinutes: null });
    // Interne Zeit ist nie abrechenbar
    const own = (await manual(tech, "2026-09-02T10:00:00Z", "2026-09-02T11:00:00Z", { billable: true })).body.id;
    await decide(nord, { decision: "release" }, "*", own);
    expect((await entries(nord, `userId=${alex}&from=2026-09-02&to=2026-09-02&status=released`)).value[0]).toMatchObject({ billable: false, billableMinutes: 0 });
  });

  test("Fremde Zeiten sieht nur, wer darf; am Vorgang gibt es für alle nur Summen", async () => {
    const orderId = await newOrder();
    await manual(nord, "2026-09-03T08:00:00Z", "2026-09-03T09:00:00Z", { orderId, activityTypeId: work });
    const seen = await entries(tech, `orderId=${orderId}`);
    expect(seen.value).toEqual([]);
    expect(seen.totals).toMatchObject({ workSeconds: 3600, count: 1 });
    expect((await books.get(`${R}/time-entries?orderId=${orderId}`)).body.value).toHaveLength(1);
    const kim = (await nord.get("/api/v1/me")).body.id;
    expect((await tech.get(`${R}/time-entries?userId=${kim}`)).status).toBe(403);
    expect((await tech.get(`${R}/time/days?from=2026-09-01&userId=${kim}`)).status).toBe(403);
    expect((await entries(tech, "from=2026-09-03&to=2026-09-03")).totals.count).toBe(0);
    const foreign = (await books.get(`${R}/time-entries?orderId=${orderId}`)).body.value[0].id;
    expect((await tech.call("PATCH", `${R}/time-entries/${foreign}`, { description: "x" }, any)).status).toBe(404);
    expect((await sued.get(`${R}/time-entries?orderId=${orderId}`)).body.totals.count).toBe(0);
  });
});
