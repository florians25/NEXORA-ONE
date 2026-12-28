import { addDays, localDay, publicHolidays, startOfDay } from "@nexora/domain";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient } from "./harness.ts";

let sys: Awaited<ReturnType<typeof startTestSystem>>;
let owner: TestClient, technician: TestClient, sales: TestClient, accounting: TestClient, other: TestClient, customer: TestClient;
const zone = "Europe/Berlin", W = "/api/v1/worktime", today = localDay(Date.now(), zone);
const users: Record<string, string> = {}, one = async (sql: string, values: unknown[] = []) => (await sys.owner.query(sql, values)).rows[0];
const code = (r: { body: { error: { code: string; details?: { code: string }[] } } }) => r.body.error.details?.[0]?.code ?? r.body.error.code;
const at = (day: string, time: string) => new Date(startOfDay(day, zone) + (Number(time.slice(0, 2)) * 60 + Number(time.slice(3))) * 60_000).toISOString();
/** Montag bis Freitag ohne Feiertag im vorletzten Monat: sicher vor den Demodaten */
const past = `${addDays(`${addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7)}-01`, -1).slice(0, 7)}-01`, month = past.slice(0, 7);
const workdays = Array.from({ length: 28 }, (_, i) => addDays(past, i)).filter((d) => ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()) && !publicHolidays(Number(d.slice(0, 4)), "DE-HH").has(d));
const body = (day: string, from = "08:00", to = "16:30", breaks: [string, string][] = [["12:00", "12:30"]]) => ({ startedAt: at(day, from), endedAt: at(day, to), breaks: breaks.map(([a, b]) => ({ from: at(day, a), to: at(day, b) })), reason: "Vergessen zu stempeln" });
const add = (client: TestClient, day: string, ...rest: [string?, string?, [string, string][]?]) => client.call("POST", `${W}/shifts`, body(day, ...rest));
const load = async (client: TestClient, m = month, userId = "") => (await client.get(`${W}?month=${m}${userId && `&userId=${userId}`}`)).body;
const step = (client: TestClient, user: string, action: string, etag: string, reason = "", m = month) => client.call("POST", `${W}/months/${user}/${m}/${action}`, { reason }, { "if-match": `W/"${etag}"` });

beforeAll(async () => {
  sys = await startTestSystem();
  [owner, technician, sales, accounting, other, customer] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "vertrieb@nordlicht.example", "buchhaltung@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient, TestClient, TestClient, TestClient];
  for (const r of (await sys.owner.query("SELECT id, email FROM app_user")).rows) users[r.email.split("@")[0] === "inhaber" ? r.email : r.email.split("@")[0]] = r.id;
}, 60_000);
afterAll(() => sys?.stop());

test("Stempeln: Kommen, Pause, Weiter, Gehen; was nicht passt, wird abgelehnt", async () => {
  const stamp = (kind: string) => sales.call("POST", `${W}/stamps`, { kind });
  expect((await load(sales, today.slice(0, 7))).now).toEqual({ state: "out" });
  for (const kind of ["out", "break", "resume"]) expect(code(await stamp(kind))).toBe("WORKTIME_STATE");
  expect((await stamp("in")).body).toMatchObject({ state: "in", workMinutes: 0, forgotten: false });
  // Höchstens eine offene Schicht, auch bei gleichzeitigen Klicks und am Trigger vorbei
  expect(code(await stamp("in"))).toBe("WORKTIME_STATE");
  await expect(sys.owner.query("INSERT INTO worktime_shift (tenant_id, user_id, started_at) SELECT tenant_id, user_id, now() - interval '1 minute' FROM worktime_shift WHERE user_id = $1", [users.vertrieb])).rejects.toMatchObject({ code: "NX533" });
  const both = await Promise.all([stamp("break"), stamp("break")]);
  expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
  expect((await stamp("resume")).body).toMatchObject({ state: "in", breakSince: null });
  await stamp("break");
  expect((await stamp("out")).body).toEqual({ state: "out" });
  const row = await one("SELECT ended_at IS NOT NULL AS ended, (SELECT count(*)::int FROM unnest(breaks)) AS breaks, version FROM worktime_shift WHERE user_id = $1", [users.vertrieb]);
  expect(row).toMatchObject({ ended: true, breaks: 2 });
  expect((await one("SELECT array_agg(kind ORDER BY at) AS kinds FROM worktime_stamp WHERE user_id = $1", [users.vertrieb])).kinds).toEqual(["in", "break", "resume", "break", "out"]);
});

test("Rohstempel und Korrekturen sind unveränderlich; Ankunft, Person und Schicht setzt nur die Datenbank", async () => {
  await expect(sys.owner.query("UPDATE worktime_stamp SET at = now()")).rejects.toThrow(/append-only/);
  const p = { tenantId: (await one("SELECT tenant_id FROM membership WHERE user_id = $1", [users.technik])).tenant_id, userId: users.technik!, membershipId: "", partnerId: null, permissions: new Set<string>() };
  for (const sql of ["INSERT INTO worktime_stamp (tenant_id, kind, received_at) VALUES (current_tenant(), 'in', now() - interval '1 day')", `INSERT INTO worktime_stamp (tenant_id, kind, user_id) VALUES (current_tenant(), 'in', '${users.vertrieb}')`, "UPDATE worktime_shift SET ended_at = now()", "DELETE FROM worktime_correction", "UPDATE worktime_rule SET rest_minutes = 1"])
    await expect(sys.db.asPrincipal(p, (c) => c.query(sql)), sql).rejects.toMatchObject({ code: "42501" });
});

test("Nachtragen: Begründung ist Pflicht, Überschneidung, Zukunft und falsche Pausen werden abgelehnt", async () => {
  const [a, b] = workdays as [string, string];
  expect((await technician.call("POST", `${W}/shifts`, { ...body(a), reason: "  " })).status).toBe(400);
  expect((await add(technician, a)).status).toBe(201);
  expect(code(await add(technician, a, "16:00", "18:00", []))).toBe("WORKTIME_OVERLAP");
  expect((await add(technician, a, "16:30", "17:00", [])).status).toBe(201);
  expect(code(await add(technician, b, "10:00", "09:00", []))).toBe("WORKTIME_ORDER");
  expect(code(await add(technician, b, "08:00", "12:00", [["11:00", "13:00"]]))).toBe("WORKTIME_BREAK");
  expect(code(await add(technician, b, "08:00", "16:00", [["11:00", "12:00"], ["11:30", "12:30"]]))).toBe("WORKTIME_BREAK");
  expect(code(await add(technician, addDays(today, 1)))).toBe("WORKTIME_FUTURE");
  expect(code(await technician.call("POST", `${W}/shifts`, { ...body(b), endedAt: at(addDays(b, 1), "08:01"), breaks: [] }))).toBe("WORKTIME_TOO_LONG");
  const m = await load(technician);
  expect(m.rows.filter((r: { day: string }) => r.day === a).map((r: { workMinutes: number; breakMinutes: number; corrected: boolean }) => [r.workMinutes, r.breakMinutes, r.corrected])).toEqual([[480, 30, true], [30, 0, true]]);
  expect(m.rows.find((r: { day: string }) => r.day === a).hints).toEqual([{ code: "DAY_OVER", minutes: 510, limit: 480 }]);
  // Nachtschicht gehört zum Tag des Beginns
  expect((await technician.call("POST", `${W}/shifts`, { ...body(b, "22:00"), endedAt: at(addDays(b, 1), "04:00"), breaks: [] })).status).toBe(201);
  expect((await load(technician)).rows.find((r: { day: string }) => r.day === b)).toMatchObject({ workMinutes: 360 });
});

test("Korrektur: neuer Stand mit Urheber, If-Match, Verlauf; Entfernen mit Begründung", async () => {
  const day = workdays[4]!, { id } = (await add(technician, day)).body, url = `${W}/shifts/${id}`;
  expect((await technician.call("PUT", url, body(day, "07:00"))).status).toBe(428);
  expect((await technician.call("PUT", url, body(day, "07:00"), { "if-match": 'W/"9"' })).status).toBe(412);
  expect((await owner.call("PUT", url, { ...body(day, "07:00"), reason: "Zutrittsliste" }, { "if-match": 'W/"1"' })).status).toBe(200);
  const detail = (await technician.get(url)).body;
  expect(detail).toMatchObject({ version: 2, startedAt: at(day, "07:00"), stamps: [], corrections: [{ reason: "Vergessen zu stempeln", startedAt: at(day, "08:00") }, { reason: "Zutrittsliste", by: "Kim Petersen" }] });
  expect((await technician.call("PUT", url, { ...body(day), endedAt: null }, { "if-match": 'W/"2"' })).status).toBe(409);
  expect((await technician.call("POST", `${url}/remove`, { reason: "Falscher Tag" }, { "if-match": 'W/"2"' })).status).toBe(204);
  expect((await load(technician)).rows.find((r: { day: string }) => r.day === day)).toMatchObject({ shiftId: null, note: "", missing: true });
  expect((await technician.get(url)).body).toMatchObject({ removed: true });
  expect((await technician.call("PUT", url, body(day), { "if-match": "*" })).status).toBe(409);
});

test("vergessenes Gehen: nach 24 Stunden nur noch nachtragen", async () => {
  const c = await sys.owner.connect(), start = at(addDays(today, -2), "08:00");
  try {
    await c.query("BEGIN");
    await c.query("SELECT set_config('app.tenant_id', (SELECT tenant_id FROM membership WHERE user_id = $1)::text, true), set_config('app.user_id', $1::text, true)", [users.buchhaltung]);
    await c.query("INSERT INTO worktime_stamp (tenant_id, kind, at) VALUES (current_tenant(), 'in', $1)", [start]);
    await c.query("COMMIT");
  } finally { c.release(); }
  const { now } = await load(accounting, today.slice(0, 7));
  expect(now).toMatchObject({ state: "in", forgotten: true, since: start });
  expect(code(await accounting.call("POST", `${W}/stamps`, { kind: "out" }))).toBe("WORKTIME_FORGOTTEN");
  expect((await accounting.call("PUT", `${W}/shifts/${now.shiftId}`, { startedAt: start, endedAt: at(addDays(today, -2), "15:00"), breaks: [], reason: "Gehen vergessen" }, { "if-match": 'W/"1"' })).status).toBe(200);
  const r = (await accounting.get(`${W}/shifts/${now.shiftId}`)).body;
  expect([r.stamps.length, r.stamps[0].at, r.corrections.length]).toEqual([1, start, 1]);
});

test("Rechte: fremde Zeiten nur mit worktime.manage; Kunden und andere Mandanten nie", async () => {
  const shift = (await one("SELECT id FROM worktime_shift WHERE user_id = $1 LIMIT 1", [users.technik])).id, tech = users.technik!;
  expect((await sales.get(`${W}?userId=${tech}`)).status).toBe(403);
  expect((await sales.get(`${W}/shifts/${shift}`)).status).toBe(404);
  expect((await sales.call("PUT", `${W}/shifts/${shift}`, body(workdays[6]!), { "if-match": "*" })).status).toBe(404);
  expect((await sales.call("POST", `${W}/shifts`, { ...body(workdays[6]!), userId: tech })).status).toBe(403);
  for (const url of ["overview?month=2026-01", "export?month=2026-01&all=true", `export?month=2026-01&userId=${tech}`]) expect([url, (await accounting.get(`${W}/${url}`)).status]).toEqual([url, 403]);
  expect((await sales.call("PUT", `${W}/people/${tech}`, { hints: true, plannedBreak: 0 }, { "if-match": "*" })).status).toBe(403);
  expect((await sales.call("POST", `${W}/months/${tech}/${month}/confirm`, {}, { "if-match": "*" })).status).toBe(403);
  expect((await owner.call("POST", `${W}/months/${tech}/${month}/confirm`, {}, { "if-match": "*" })).status).toBe(403);
  for (const url of ["", `?userId=${tech}`, "/overview?month=2026-01", `/shifts/${shift}`, "/export?month=2026-01"]) expect([url, (await customer.get(W + url)).status]).toEqual([url, 403]);
  expect((await customer.call("POST", `${W}/stamps`, { kind: "in" })).status).toBe(403);
  expect((await other.get(`${W}?userId=${tech}`)).status).toBe(404);
  expect((await other.get(`${W}/shifts/${shift}`)).status).toBe(404);
  expect((await other.call("POST", `${W}/shifts`, { ...body(workdays[6]!), userId: tech })).status).toBe(409);
  expect((await other.call("PUT", `${W}/people/${tech}`, { hints: true, plannedBreak: 0 }, { "if-match": "*" })).status).toBe(404);
  expect((await other.get(`${W}/overview?month=${month}`)).body.value.map((x: { name: string }) => x.name)).not.toContain("Alex Brandt");
  // Das Änderungsprotokoll nennt Vorgang und Urheber, aber keine Uhrzeiten und Begründungen
  const events = (await sys.owner.query("SELECT entity, changes::text AS changes FROM audit_event WHERE entity LIKE 'worktime%'")).rows;
  expect(new Set(events.map((e) => e.entity))).toEqual(new Set(["worktime_rule", "worktime_person", "worktime_shift", "worktime_stamp", "worktime_correction"]));
  expect(events.filter((e) => /started_at|ended_at|Vergessen|Zutrittsliste|"at"/.test(e.changes))).toEqual([]);
});

describe("Monat", () => {
  test("Soll laut Arbeitszeitmodell ab dem ersten Tag, ohne Feiertage und Abwesenheiten; eingeplante Pause mindert es", async () => {
    const m = await load(technician), full = Array.from({ length: 31 }, (_, i) => addDays(past, i)).filter((d) => d.startsWith(month) && ![0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay()) && !publicHolidays(Number(d.slice(0, 4)), "DE-HH").has(d)).length;
    expect(m).toMatchObject({ status: "open", over: true, started: true, totals: { target: full * 480, work: 870, break: 30, balance: 870 - full * 480 }, settings: null });
    expect((await owner.call("POST", "/odata/v4/Absences", { UserID: users.technik, Kind: "vacation", FirstDay: workdays[8], LastDay: workdays[9] })).status).toBe(201);
    const away = await load(technician);
    expect(away.totals.target).toBe((full - 2) * 480);
    expect(away.rows.find((r: { day: string }) => r.day === workdays[8])).toMatchObject({ note: "vacation", shiftId: null });
    const lead = await load(owner, month, users.technik);
    expect(lead.settings).toMatchObject({ hints: true, plannedBreak: 60, lacksBreak: false, version: 1 });
    expect((await owner.call("PUT", `${W}/people/${users.technik}`, { hints: true, plannedBreak: 0 }, { "if-match": 'W/"1"' })).status).toBe(204);
    expect((await load(owner, month, users.technik))).toMatchObject({ totals: { target: (full - 2) * 540 }, settings: { lacksBreak: true } });
    expect((await owner.call("PUT", `${W}/people/${users.technik}`, { hints: true, plannedBreak: 60 }, { "if-match": 'W/"1"' })).status).toBe(412);
    await owner.call("PUT", `${W}/people/${users.technik}`, { hints: true, plannedBreak: 60 }, { "if-match": 'W/"2"' });
  });

  test("Hinweise je Person abschaltbar, nur mit Begründung", async () => {
    const put = (b: object) => owner.call("PUT", `${W}/people/${users.technik}`, b, { "if-match": "*" });
    expect(code(await put({ hints: false, plannedBreak: 60 }))).toBe("REQUIRED");
    expect((await put({ hints: false, hintsNote: "Leitende Angestellte", plannedBreak: 60 })).status).toBe(204);
    const m = await load(technician);
    expect([m.hintsOff, m.rows.flatMap((r: { hints: object[] }) => r.hints).length]).toEqual([true, 0]);
    await put({ hints: true, plannedBreak: 60 });
  });

  test("bestätigen, ändern, abschließen, wieder öffnen; danach gilt das festgehaltene Soll", async () => {
    const tech = users.technik!, running = await load(sales, today.slice(0, 7));
    expect(code(await step(sales, users.vertrieb!, "confirm", running.etag, "", today.slice(0, 7)))).toBe("WORKTIME_MONTH_RUNNING");
    let m = await load(technician);
    expect(m.can).toEqual({ edit: true, confirm: true, close: false, reopen: false, payout: false });
    const before = m.etag;
    await add(technician, workdays[6]!);
    expect((await step(technician, tech, "confirm", before)).status).toBe(412); // gesehen wurde ein anderer Stand
    m = await load(technician);
    expect((await step(technician, tech, "confirm", m.etag)).status).toBe(204);
    // Jede spätere Änderung hebt die Bestätigung auf
    await add(owner, workdays[7]!, "08:00", "16:00", [["12:00", "12:30"]]);
    expect((await owner.call("POST", `${W}/shifts`, { ...body(workdays[7]!), userId: tech })).status).toBe(201);
    m = await load(owner, month, tech);
    expect(m).toMatchObject({ status: "open", event: { kind: "changed", by: "Kim Petersen" }, can: { close: true, confirm: false } });
    expect(code(await step(owner, tech, "close", m.etag))).toBe("REQUIRED");
    await step(technician, tech, "confirm", (await load(technician)).etag);
    m = await load(owner, month, tech);
    expect(m.status).toBe("confirmed");
    expect((await step(owner, tech, "close", m.etag)).status).toBe(204);
    const closed = await load(technician);
    expect(closed).toMatchObject({ status: "closed", totals: m.totals, can: { edit: false, confirm: false } });
    const shift = closed.rows.find((r: { shiftId: string }) => r.shiftId);
    expect(code(await technician.call("PUT", `${W}/shifts/${shift.shiftId}`, body(shift.day), { "if-match": "*" }))).toBe("WORKTIME_CLOSED");
    expect(code(await add(technician, workdays[10]!))).toBe("WORKTIME_CLOSED");
    // Ein geändertes Arbeitszeitmodell wirkt nicht zurück
    await sys.owner.query("INSERT INTO work_schedule (tenant_id, user_id, hours) SELECT tenant_id, user_id, '{\"1\":[[\"08:00\",\"09:00\"]]}' FROM membership WHERE user_id = $1", [tech]);
    expect((await load(technician)).totals).toEqual(closed.totals);
    expect((await step(technician, tech, "reopen", closed.etag, "x")).status).toBe(403);
    m = await load(owner, month, tech);
    expect(code(await step(owner, tech, "reopen", m.etag))).toBe("REQUIRED");
    expect((await step(owner, tech, "reopen", m.etag, "Zeitnachweis fehlte")).status).toBe(204);
    m = await load(technician);
    expect(m).toMatchObject({ status: "open", event: { kind: "reopened", reason: "Zeitnachweis fehlte" } });
    expect(m.totals.target).toBeLessThan(closed.totals.target);
    expect((await add(technician, workdays[10]!)).status).toBe(201);
  });

  test("Stundenkonto: Übertrag in den Folgemonat, Abschluss der Reihe nach, Anfangssaldo fest nach dem Abschluss", async () => {
    const id = users.vertrieb!, next = addDays(past, 31).slice(0, 7), put = (openingMinutes: number) => owner.call("PUT", `${W}/people/${id}`, { hints: true, plannedBreak: 60, openingMinutes }, { "if-match": "*" });
    expect((await load(owner, addDays(past, -1).slice(0, 7), id)).account).toBeNull(); // vor dem ersten erfassten Tag
    expect((await add(sales, workdays[0]!)).status).toBe(201);
    expect((await put(750)).status).toBe(204);
    let a = await load(owner, month, id), b = await load(owner, next, id);
    expect(a.account).toEqual({ carry: 750, paidOut: 0, balance: 750 + a.totals.balance });
    expect(b.account).toEqual({ carry: a.account.balance, paidOut: 0, balance: a.account.balance + b.totals.balance });
    // Ohne Angabe bleibt der Anfangssaldo stehen
    expect((await owner.call("PUT", `${W}/people/${id}`, { hints: true, plannedBreak: 60 }, { "if-match": "*" })).status).toBe(204);
    expect((await load(owner, month, id)).settings).toMatchObject({ openingMinutes: 750, openingFixed: false });
    // Eine Änderung im Vormonat läuft sofort in den Folgemonat
    await add(sales, workdays[1]!);
    a = await load(owner, month, id);
    expect((await load(owner, next, id)).account.carry).toBe(a.account.balance);
    b = await load(owner, next, id);
    expect(code(await step(owner, id, "close", b.etag, "Test", next))).toBe("WORKTIME_EARLIER_OPEN");
    expect((await step(owner, id, "close", a.etag, "Test")).status).toBe(204);
    expect(code(await put(0))).toBe("WORKTIME_OPENING_FIXED");
    expect((await one("SELECT account_minutes FROM worktime_month_event WHERE user_id = $1 AND kind = 'closed'", [id])).account_minutes).toBe(a.account.balance);
    expect((await load(owner, next, id)).account).toEqual(b.account);
    expect((await step(owner, id, "close", (await load(owner, next, id)).etag, "Test", next)).status).toBe(204);
    // Rückwärts wieder öffnen, und nichts vor einem abgeschlossenen Monat nachtragen
    expect(code(await step(owner, id, "reopen", (await load(owner, month, id)).etag, "Test"))).toBe("WORKTIME_LATER_CLOSED");
    expect(code(await add(sales, addDays(past, -3)))).toBe("WORKTIME_LATER_CLOSED");
    expect((await owner.get(`${W}/overview?month=${next}`)).body.value.find((x: { id: string }) => x.id === id).account).toBe(b.account.balance);
    for (const m of [next, month]) expect((await step(owner, id, "reopen", (await load(owner, m, id)).etag, "Test", m)).status).toBe(204);
    expect((await put(0)).status).toBe(204);
    expect(JSON.stringify((await sys.owner.query("SELECT changes FROM audit_event WHERE entity = 'worktime_month_event'")).rows)).not.toContain("account_minutes");
  });

  test("Überstunden auszahlen: vom Konto abziehen, zurücknehmen, nach dem Abschluss fest", async () => {
    const id = users.vertrieb!, next = addDays(past, 31).slice(0, 7), pay = (values: object = {}, client = owner) => client.call("POST", `${W}/payouts`, { userId: id, day: workdays[2], minutes: 300, ...values }), account = async (m = month) => (await load(owner, m, id)).account;
    await owner.call("PUT", `${W}/people/${id}`, { hints: true, plannedBreak: 60, openingMinutes: 60000 }, { "if-match": "*" });
    const before = await account(), after = await account(next);
    expect((await pay({}, sales)).status).toBe(403);
    expect((await pay({}, other)).status).toBe(404);
    expect(code(await pay({ day: addDays(today, 1) }))).toBe("WORKTIME_FUTURE");
    expect(code(await pay({ minutes: 60000 }))).toBe("WORKTIME_PAYOUT_TOO_HIGH");
    // Vor dem ersten erfassten Tag gibt es kein Konto
    expect(code(await pay({ day: addDays(past, -3) }))).toBe("WORKTIME_PAYOUT_TOO_HIGH");
    const paid = await pay({ note: "Lohnabrechnung" });
    expect(paid.status).toBe(201);
    expect(await account()).toEqual({ carry: before.carry, paidOut: 300, balance: before.balance - 300 });
    expect(await account(next)).toMatchObject({ carry: after.carry - 300, paidOut: 0, balance: after.balance - 300 });
    expect((await load(sales)).payouts).toMatchObject([{ minutes: 300, note: "Lohnabrechnung", by: "Kim Petersen" }]);
    expect(String((await sales.get(`${W}/export?month=${month}`)).body)).toContain("Überstunden ausgezahlt: 5:00");
    // Zwei gleichzeitige Auszahlungen können das Konto nicht überziehen
    const rest = Math.min((await account()).balance, (await account(today.slice(0, 7))).balance);
    expect((await Promise.all([pay({ minutes: rest }), pay({ minutes: rest })])).map((r) => r.status).sort()).toEqual([201, 422]);
    const all = (await load(owner, month, id)).payouts as { id: string; minutes: number }[], big = all.find((x) => x.minutes === rest)!, withdraw = (x: string, client = owner) => client.call("POST", `${W}/payouts/${x}/withdraw`, { reason: "Falsche Person" });
    expect((await withdraw(big.id, sales)).status).toBe(403);
    expect((await withdraw(big.id, other)).status).toBe(404);
    expect((await withdraw(big.id)).status).toBe(204);
    expect(code(await withdraw(big.id))).toBe("WORKTIME_STATE");
    expect((await account()).balance).toBe(before.balance - 300);
    await expect(sys.owner.query("UPDATE worktime_payout SET minutes = 1")).rejects.toMatchObject({ code: "23514" });
    await expect(sys.owner.query("DELETE FROM worktime_payout")).rejects.toThrow(/append-only/);
    // Der Abschluss enthält die Auszahlung; danach zählt sie im Folgemonat nicht doppelt
    const m = await load(owner, month, id);
    expect((await step(owner, id, "close", m.etag, "Test")).status).toBe(204);
    expect((await account(next)).carry).toBe(m.account.balance);
    expect(code(await pay())).toBe("WORKTIME_CLOSED");
    expect(code(await withdraw(paid.body.id))).toBe("WORKTIME_CLOSED");
    expect((await step(owner, id, "reopen", (await load(owner, month, id)).etag, "Test")).status).toBe(204);
    expect(JSON.stringify((await sys.owner.query("SELECT changes FROM audit_event WHERE entity = 'worktime_payout'")).rows)).not.toMatch(/minutes|Lohnabrechnung|Falsche Person/);
    await withdraw(paid.body.id);
    await owner.call("PUT", `${W}/people/${id}`, { hints: true, plannedBreak: 60, openingMinutes: 0 }, { "if-match": "*" });
  });

  test("Austritt: danach kein Soll, kein Eintrag in späteren Monaten; abgeschlossene Monate sind geschützt", async () => {
    const id = users.vertrieb!, next = addDays(past, 31).slice(0, 7), put = (leftOn?: string | null) => owner.call("PUT", `${W}/people/${id}`, { hints: true, plannedBreak: 60, ...(leftOn === undefined ? {} : { leftOn }) }, { "if-match": "*" });
    const names = async (m: string) => (await owner.get(`${W}/overview?month=${m}`)).body.value.map((x: { id: string }) => x.id);
    const before = await load(owner, month, id), last = workdays[4]!;
    expect((await put(last)).status).toBe(204);
    const after = await load(sales), days = Object.keys(before.targets ?? {});
    expect(days).toEqual([]); // das Soll je Tag bleibt intern
    expect(after).toMatchObject({ leftOn: last, settings: null });
    expect(after.totals.target).toBeLessThan(before.totals.target);
    expect(after.rows.filter((r: { day: string; missing: boolean }) => r.day > last && r.missing)).toEqual([]);
    expect((await load(owner, next, id)).totals.target).toBe(0);
    expect(await names(month)).toContain(id);
    const worked = await one("SELECT count(*)::int AS n FROM worktime_shift WHERE user_id = $1 AND to_char(day, 'YYYY-MM') = $2 AND NOT removed", [id, next]);
    expect((await names(next)).includes(id)).toBe(worked.n > 0);
    // Ohne Angabe bleibt der Tag stehen, null nimmt ihn zurück
    expect((await put()).status).toBe(204);
    expect((await load(owner, month, id)).settings.leftOn).toBe(last);
    expect((await put("2027-02-31")).status).toBe(400);
    expect((await step(owner, id, "close", (await load(owner, month, id)).etag, "Test")).status).toBe(204);
    expect(code(await put(null))).toBe("WORKTIME_LEFT_CLOSED");
    expect(code(await put(workdays[2]))).toBe("WORKTIME_LEFT_CLOSED");
    expect((await step(owner, id, "reopen", (await load(owner, month, id)).etag, "Test")).status).toBe(204);
    expect((await put(null)).status).toBe(204);
    expect((await load(owner, month, id)).totals).toEqual(before.totals);
  });

  test("Halber Abwesenheitstag: halbes Soll, Hinweis am Tag, nur für einen einzelnen Tag", async () => {
    const day = workdays[3]!, before = (await load(sales)).totals.target, absent = (values: object) => owner.call("POST", "/odata/v4/Absences", { UserID: users.vertrieb, Kind: "vacation", FirstDay: day, ...values });
    expect(code(await absent({ Part: "am", LastDay: addDays(day, 1) }))).toBe("ABSENCE_HALF_DAY");
    expect(code(await absent({ Part: "halb" }))).toBe("INVALID_VALUE");
    expect((await absent({ Part: "am" })).status).toBe(201);
    let m = await load(sales);
    expect(m.totals.target).toBe(before - 240);
    expect(m.rows.find((r: { day: string }) => r.day === day)).toMatchObject({ note: "vacation", part: "am", missing: true });
    await add(sales, day, "13:00", "17:00", []);
    m = await load(sales);
    expect(m.rows.find((r: { day: string }) => r.day === day)).toMatchObject({ note: "vacation", part: "am", missing: false, workMinutes: 240 });
    expect(String((await sales.get(`${W}/export?month=${month}`)).body)).toContain("Urlaub (vormittags)");
    // Vor- und Nachmittag zusammen sind ein ganzer Tag
    await absent({ Part: "pm" });
    expect((await load(sales)).totals.target).toBe(before - 480);
  });

  test("Stundenweise Abwesenheit: Soll um genau diese Zeit, auch neben einem halben Tag; Überschneidungen abgelehnt", async () => {
    const [day, second] = [workdays[5]!, workdays[8]!], before = (await load(sales)).totals.target;
    const absent = (values: object, client = owner) => client.call("POST", "/odata/v4/Absences", { UserID: users.vertrieb, Kind: "unavailable", FirstDay: day, Part: "hours", ...values });
    expect(code(await absent({ FromTime: "10:00" }))).toBe("REQUIRED");
    expect(code(await absent({ FromTime: "12:00", ToTime: "10:00" }))).toBe("ABSENCE_TIME_ORDER");
    expect(code(await absent({ FromTime: "8 Uhr", ToTime: "10:00" }))).toBe("INVALID_VALUE");
    expect(code(await absent({ FromTime: "08:00", ToTime: "10:00", LastDay: addDays(day, 1) }))).toBe("ABSENCE_HALF_DAY");
    const made = await absent({ FromTime: "10:00", ToTime: "11:30" });
    expect(made.status).toBe(201);
    let m = await load(sales);
    expect(m.totals.target).toBe(before - 90);
    expect(m.rows.find((r: { day: string }) => r.day === day)).toMatchObject({ note: "unavailable", part: "", span: "10:00–11:30", missing: true });
    expect(String((await sales.get(`${W}/export?month=${month}`)).body)).toContain("Abwesend (10:00–11:30)");
    // Angrenzend geht, überschneidend nicht: Stunden mit Stunden, halben und ganzen Tagen, in beide Richtungen
    expect(code(await absent({ FromTime: "11:00", ToTime: "12:00" }))).toBe("ABSENCE_OVERLAP");
    for (const Part of ["am", "full"]) expect(code(await absent({ Part }))).toBe("ABSENCE_OVERLAP");
    expect((await absent({ Part: "pm" })).status).toBe(201);
    expect(code(await absent({ FromTime: "13:00", ToTime: "14:00" }))).toBe("ABSENCE_OVERLAP");
    expect((await absent({ FromTime: "11:30", ToTime: "12:00" })).status).toBe(201);
    expect((await load(sales)).totals.target).toBe(before - 240 - 120);
    // Zwei gleichzeitige Einträge: nur einer gewinnt
    expect((await Promise.all([absent({ FirstDay: second, FromTime: "08:00", ToTime: "09:00" }), absent({ FirstDay: second, FromTime: "08:30", ToTime: "09:30" })])).map((r) => r.status).sort()).toEqual([201, 409]);
    // Aus Stunden wird ein ganzer Tag: Die Uhrzeiten verschwinden
    const other = (await one("SELECT id FROM absence WHERE user_id = $1 AND first_day = $2", [users.vertrieb, second])).id;
    expect((await owner.call("PATCH", `/odata/v4/Absences(${other})`, { Part: "full" }, { "if-match": "*" })).status).toBeLessThan(300);
    expect(await one("SELECT part, from_time, to_time FROM absence WHERE id = $1", [other])).toEqual({ part: "full", from_time: null, to_time: null });
    // Außerhalb des Arbeitszeitmodells zählt nichts, und mehr als das Soll fällt nicht weg
    m = await load(sales);
    const third = workdays[9]!;
    expect((await absent({ FirstDay: third, FromTime: "17:00", ToTime: "19:00" })).status).toBe(201);
    expect((await load(sales)).totals.target).toBe(m.totals.target);
    expect((await absent({ FirstDay: third, FromTime: "06:00", ToTime: "17:00" })).status).toBe(201);
    m = { before: m.totals.target, ...(await load(sales)) };
    expect(m.before - m.totals.target).toBe(480);
    expect(m.rows.find((r: { day: string; missing: boolean }) => r.day === third).missing).toBe(false);
    expect((await absent({ FromTime: "15:00", ToTime: "16:00" }, sales)).status).toBe(403);
  });

  test("Übersicht und CSV", async () => {
    const { value } = (await owner.get(`${W}/overview?month=${month}`)).body, row = value.find((x: { id: string }) => x.id === users.technik);
    expect(row).toMatchObject({ started: true, status: "open", running: false });
    expect(value.find((x: { id: string }) => x.id === users.buchhaltung)).toMatchObject({ started: false, target: 0, balance: 0 });
    const csv = await technician.get(`${W}/export?month=${month}`), lines = String(csv.body).split("\r\n");
    expect(csv.headers["content-disposition"]).toContain(`arbeitszeit-${month}.csv`);
    expect(lines[0]).toBe("\uFEFFPerson;Tag;Kommen;Gehen;Pause (Minuten);Arbeitszeit (Minuten);Soll (Minuten);Hinweis;Korrigiert");
    const german = (d: string) => d.split("-").reverse().join(".");
    expect(lines).toContainEqual(expect.stringContaining(`;${german(workdays[6]!)};${german(workdays[6]!)} 08:00;${german(workdays[6]!)} 16:30;30;480;`));
    expect(String((await owner.get(`${W}/export?month=${month}&all=true`)).body)).toContain("Kim Petersen");
  });

  test("Obergrenze und Verfall: ab Werk aus, wirken erst ab dem nächsten Monat, mit Vorwarnung", async () => {
    const soonest = addDays(`${today.slice(0, 7)}-28`, 5).slice(0, 7), list = async (client = owner) => (await client.get("/odata/v4/WorkSchedules")).body.value as Record<string, unknown>[];
    const standard = (await list()).find((x) => !x.UserID)!;
    expect(standard).toMatchObject({ CapMode: "off", ExpiryMode: "off", CapFrom: null });
    expect(Object.keys((await list(technician))[0]!)).not.toContain("CapMode");
    const patch = (values: object, client = owner) => client.call("PATCH", `/odata/v4/WorkSchedules(${String(standard.ID)})`, values, { "if-match": "*" });
    expect(code(await patch({ CapMode: "cut" }))).toBe("REQUIRED");
    expect(code(await patch({ ExpiryMode: "on", ExpiryMonths: 40 }))).toBe("INVALID_VALUE");
    expect(code(await patch({ CapMode: "default" }))).toBe("INVALID_VALUE");
    const id = users.buchhaltung!, tenant = (await one("SELECT tenant_id FROM membership WHERE user_id = $1", [id])).tenant_id;
    // Eigenes Modell ohne Soll: Jede Schicht ist Mehrarbeit. Die Regel kommt von der Vorgabe.
    await sys.owner.query("INSERT INTO work_schedule (tenant_id, user_id, hours) VALUES ($1, $2, '{}')", [tenant, id]);
    await owner.call("PUT", `${W}/people/${id}`, { hints: false, hintsNote: "Test", plannedBreak: 0, openingMinutes: 600 }, { "if-match": "*" });
    expect((await owner.call("POST", `${W}/shifts`, { ...body(workdays[0]!, "08:00", "16:00", []), userId: id })).status).toBe(201);
    expect(await load(owner, month, id)).toMatchObject({ rule: null, outlook: [], reductions: [] });
    expect((await patch({ CapMode: "cut", CapMinutes: 300, ExpiryMode: "on", ExpiryMonths: 1 })).status).toBeLessThan(300);
    expect((await list()).find((x) => !x.UserID)).toMatchObject({ CapFrom: `${soonest}-01`, ExpiryFrom: `${soonest}-01` });
    // Gilt noch nicht: Der alte Monat lässt sich ungekürzt abschließen, der laufende warnt schon
    expect((await load(owner, month, id)).outlook).toEqual([]);
    const now = await load(accounting, today.slice(0, 7));
    expect(now).toMatchObject({ rule: { cap: { cut: true, minutes: 300, from: soonest }, expiry: { months: 1, from: soonest } }, outlook: [{ kind: "expiry", month: soonest, minutes: now.account.balance }] });
    expect(now.account.balance).toBeGreaterThanOrEqual(1080);
    await sys.owner.query("DELETE FROM job WHERE kind = 'worktime.warn'");
    await sys.owner.query("INSERT INTO job (tenant_id, kind, key) VALUES ($1, 'worktime.warn', 'worktime.warn:test')", [tenant]);
    await sys.worker.drain();
    const bell = (client: TestClient) => client.get("/api/v1/notifications").then((r) => r.body.value.filter((x: { event: string }) => x.event === "worktime_overtime"));
    expect(await bell(accounting)).toMatchObject([{ data: { kind: "expiry", minutes: now.account.balance, month: soonest, route: "worktime" } }]);
    await sys.owner.query("INSERT INTO job (tenant_id, kind, key) VALUES ($1, 'worktime.warn', 'worktime.warn:test2')", [tenant]);
    await sys.worker.drain();
    expect((await bell(accounting)).length).toBe(1); // je Monat und Art nur einmal
  });

  test("Obergrenze und Verfall: eigene Buchungen beim Abschluss, älteste zuerst, mit Auszahlung und Übertrag; Wiederöffnen nimmt sie zurück", async () => {
    const id = users.buchhaltung!, next = addDays(past, 31).slice(0, 7), account = async (m: string) => (await load(owner, m, id)).account;
    // Als gälte die Regel schon länger
    await sys.owner.query("UPDATE work_schedule SET cap_from = $1, expiry_from = $1 WHERE user_id IS NULL", [past]);
    const paid = await owner.call("POST", `${W}/payouts`, { userId: id, day: workdays[2], minutes: 100 });
    expect(paid.status).toBe(201);
    let m = await load(owner, month, id);
    // 600 aus dem Anfangssaldo minus 100 Auszahlung verfallen, von 480 bleiben 300
    expect(m).toMatchObject({ account: { carry: 600, paidOut: 100, balance: 980 }, outlook: [{ kind: "expiry", month, minutes: 500 }, { kind: "expiry", month: next, minutes: 480 }, { kind: "cap", month, minutes: 180 }] });
    expect(m.cut).toBeUndefined();
    // Eine geänderte Regel macht den gezeigten Stand ungültig
    await sys.owner.query("UPDATE work_schedule SET cap_minutes = 301, cap_from = $1 WHERE user_id IS NULL", [past]);
    await sys.owner.query("UPDATE work_schedule SET cap_from = $1 WHERE user_id IS NULL", [past]);
    expect((await step(owner, id, "close", m.etag, "Test")).status).toBe(412);
    await sys.owner.query("UPDATE work_schedule SET cap_minutes = 300 WHERE user_id IS NULL");
    await sys.owner.query("UPDATE work_schedule SET cap_from = $1 WHERE user_id IS NULL", [past]);
    expect((await step(owner, id, "close", m.etag, "Test")).status).toBe(204);
    m = await load(accounting);
    expect(m).toMatchObject({ status: "closed", account: { carry: 600, paidOut: 100, balance: 300 }, outlook: [] });
    expect(m.reductions).toMatchObject([{ kind: "expiry", minutes: 500, after: 1, origin: addDays(past, -1).slice(0, 7), withdrawn: false }, { kind: "cap", minutes: 180, limit: 300, withdrawn: false }]);
    expect((await one("SELECT account_minutes FROM worktime_month_event WHERE user_id = $1 AND kind = 'closed'", [id])).account_minutes).toBe(300);
    expect(String((await accounting.get(`${W}/export?month=${month}`)).body)).toMatch(/Überstunden verfallen, entstanden \d\d\/\d{4}: 8:20[\s\S]*Obergrenze gekappt \(5:00\): 3:00/);
    // Der Folgemonat rechnet vom gekürzten Stand weiter; dort verfällt der Rest
    expect(await load(owner, next, id)).toMatchObject({ account: { carry: 300, paidOut: 0, balance: 300 }, outlook: [{ kind: "expiry", month: next, minutes: 300 }] });
    // Abgeschlossene Monate bleiben, auch wenn die Regel fällt
    await sys.owner.query("UPDATE work_schedule SET cap_mode = 'off', expiry_mode = 'off' WHERE user_id IS NULL");
    expect(await account(month)).toEqual(m.account);
    expect(await load(owner, next, id)).toMatchObject({ rule: null, outlook: [] });
    // Unveränderlich, nur zusammen mit dem Abschluss, ohne Minuten im Protokoll
    await expect(sys.owner.query("UPDATE worktime_reduction SET minutes = 1")).rejects.toMatchObject({ code: "23514" });
    await expect(sys.owner.query("DELETE FROM worktime_reduction")).rejects.toThrow(/append-only/);
    const p = { tenantId: (await one("SELECT tenant_id FROM membership WHERE user_id = $1", [id])).tenant_id, userId: users["inhaber@nordlicht.example"]!, membershipId: "", partnerId: null, permissions: new Set<string>() };
    await expect(sys.db.asPrincipal(p, (c) => c.query("INSERT INTO worktime_reduction (tenant_id, user_id, month, kind, minutes, limit_minutes) VALUES (current_tenant(), $1, $2, 'cap', 5, 5)", [id, `${next}-01`]))).rejects.toMatchObject({ code: "NX532" });
    const audit = (await sys.owner.query("SELECT changes FROM audit_event WHERE entity = 'worktime_reduction'")).rows;
    expect(audit.length).toBe(2);
    expect(JSON.stringify(audit)).not.toMatch(/minutes/);
    // Wieder öffnen: Die Kürzung ist zurückgenommen, bleibt aber sichtbar
    expect((await step(owner, id, "reopen", (await load(owner, month, id)).etag, "Regel war falsch")).status).toBe(204);
    m = await load(accounting);
    expect(m.account.balance).toBe(980);
    expect(m.reductions.map((r: { withdrawn: boolean }) => r.withdrawn)).toEqual([true, true]);
    expect((await step(owner, id, "close", m.etag, "Test")).status).toBe(204);
    expect((await account(next)).carry).toBe(980);
  });

  test("Obergrenze nur melden: Hinweis an Person und Leitung, das Konto bleibt; nach dem Austritt nie kürzen", async () => {
    const id = users.buchhaltung!, next = addDays(past, 31).slice(0, 7), tenant = (await one("SELECT tenant_id FROM membership WHERE user_id = $1", [id])).tenant_id;
    // Die eigene Regel geht der Vorgabe vor
    await sys.owner.query("UPDATE work_schedule SET cap_mode = 'cut', cap_minutes = 60 WHERE user_id IS NULL");
    await sys.owner.query("UPDATE work_schedule SET cap_mode = 'report', cap_minutes = 600 WHERE user_id = $1", [id]);
    await sys.owner.query("UPDATE work_schedule SET cap_from = $1", [past]);
    let m = await load(owner, next, id);
    expect(m).toMatchObject({ rule: { cap: { cut: false, minutes: 600 }, expiry: null }, outlook: [{ kind: "cap", month: next, minutes: 380 }] });
    expect((await owner.get(`${W}/overview?month=${next}`)).body.value.find((x: { id: string }) => x.id === id).outlook).toEqual(m.outlook);
    await sys.owner.query("INSERT INTO job (tenant_id, kind, key) VALUES ($1, 'worktime.warn', 'worktime.warn:test3')", [tenant]);
    await sys.worker.drain();
    const kinds = async (client: TestClient) => (await client.get("/api/v1/notifications")).body.value.filter((x: { event: string }) => x.event === "worktime_overtime").map((x: { data: { kind: string; title: string } }) => [x.data.kind, x.data.title]);
    expect(await kinds(accounting)).toContainEqual(["report", ""]);
    expect(await kinds(owner)).toContainEqual(["lead", m.person.name]);
    expect((await step(owner, id, "close", m.etag, "Test", next)).status).toBe(204);
    m = await load(owner, next, id);
    expect(m).toMatchObject({ account: { balance: 980 }, reductions: [] });
    expect((await step(owner, id, "reopen", m.etag, "Test", next)).status).toBe(204);
    await sys.owner.query("UPDATE work_schedule SET cap_mode = 'cut' WHERE user_id = $1", [id]);
    await sys.owner.query("UPDATE work_schedule SET cap_from = $1", [past]);
    expect((await load(owner, next, id)).outlook.length).toBe(1);
    await owner.call("PUT", `${W}/people/${id}`, { hints: false, hintsNote: "Test", plannedBreak: 0, leftOn: `${next}-15` }, { "if-match": "*" });
    m = await load(owner, next, id);
    expect(m).toMatchObject({ rule: null, outlook: [] });
    expect((await step(owner, id, "close", m.etag, "Test", next)).status).toBe(204);
    expect((await load(owner, next, id)).account.balance).toBe(980);
  });

  test("Grenzwerte tragen Gültigkeit und Quelle je Mandant", async () => {
    const { rows } = await sys.owner.query("SELECT valid_from::text, source, week_max FROM worktime_rule");
    expect(rows.length).toBe(2);
    expect(rows[0]).toMatchObject({ valid_from: "1994-07-01", week_max: null, source: expect.stringContaining("nicht am Gesetzestext geprüft") });
  });
});
