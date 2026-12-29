import { randomUUID } from "node:crypto";
import { addDays, localDay } from "@nexora/domain";
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

const R = "/api/v1";
let sys: TestSystem, nord: TestClient, sued: TestClient, mara: TestClient, tech: TestClient, books: TestClient, bakery: string, url: string;
const one = async (sql: string, values: unknown[] = []) => (await sys.owner.query(sql, values)).rows[0];
beforeAll(async () => {
  sys = await startTestSystem();
  [nord, sued, mara, tech, books] = await Promise.all(["inhaber@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example", "technik@nordlicht.example", "buchhaltung@nordlicht.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
  bakery = (await one("SELECT id FROM business_partner WHERE name LIKE 'Bäckerei Lindental%'")).id;
  url = `${R}/partners/${bakery}/time-sheet`;
});
afterAll(() => sys?.stop());

const ok = async (call: Promise<{ status: number; body: unknown }>, status = 200) => {
  const res = await call;
  if (res.status !== status) throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return res.body as any;
};
const code = async (call: Promise<{ status: number; body: { error?: { code: string } } }>) => { const r = await call; return [r.status, r.body.error?.code]; };
const sheet = (month: string, who = nord) => ok(who.get(`${url}?month=${month}`));
const line = (more: object = {}) => ({ day: "2025-03-31", person: "Alex Brandt", description: "Sonderarbeit am Samstag", workMinutes: 90, ...more });
const mode = async (value: string) => {
  const { version, smtpPasswordSet: _a, imapPasswordSet: _b, suspended: _c, fetch: _d, ...current } = await ok(nord.get(`${R}/communication/settings`));
  await ok(nord.call("PUT", `${R}/communication/settings`, { ...current, mode: value, fromName: "Nordlicht", fromAddress: "service@nordlicht.example" }, { "if-match": `W/"${version}"` }));
};

test("gebuchte Zeiten des Kunden im Monat: Berliner Uhrzeit, Summen, ohne Abgelehntes und Internes", async () => {
  const type = (await one("SELECT id FROM activity_type WHERE tenant_id = (SELECT tenant_id FROM business_partner WHERE id = $1) AND active LIMIT 1", [bakery])).id;
  const order = (await ok(nord.call("POST", "/odata/v4/ServiceOrders", { PartnerID: bakery, Title: "Netzwerk prüfen", Type: "onsite" }), 201)).ID;
  // Die Beispielbuchungen richten sich nach der Uhrzeit des Laufs: jüngster Tag, an dem dort noch nichts steht
  const day = (await one(`SELECT d::text AS day FROM (SELECT (now() AT TIME ZONE 'Europe/Berlin')::date - n AS d FROM generate_series(1, 40) n) x
    WHERE NOT EXISTS (SELECT 1 FROM time_segment t JOIN app_user u ON u.id = t.user_id WHERE u.email = 'technik@nordlicht.example' AND t.started_at < d + interval '6 hours' AND t.ended_at > d) ORDER BY d DESC LIMIT 1`)).day as string, month = day.slice(0, 7), before = await sheet(month);
  const book = (from: string, to: string, description: string) => ok(tech.call("POST", `${R}/time-entries`, {
    id: randomUUID(), orderId: order, activityTypeId: type, description, internalNote: "Geheimnis", segments: [{ kind: "work", startedAt: `${day}T${from}:00Z`, endedAt: `${day}T${to}:00Z` }] }), 201);
  await book("02:00", "03:30", "Switch geprüft");
  const bad = await book("04:00", "05:00", "Doppelt gebucht");
  await sys.owner.query("UPDATE time_entry SET status = 'rejected' WHERE id = $1", [bad.id]);
  const after = await sheet(month), added = after.value.filter((r: { description: string }) => r.description === "Switch geprüft");
  const local = (iso: string) => new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  expect(added).toMatchObject([{ id: null, day, person: "Alex Brandt", from: local(`${day}T02:00:00Z`), to: local(`${day}T03:30:00Z`), workMinutes: 90, travelMinutes: 0, reviewed: false }]);
  expect(added[0].reference).toMatch(/^SA-/);
  expect([after.value.length - before.value.length, after.totals.workMinutes - before.totals.workMinutes, after.unreviewed - before.unreviewed]).toEqual([1, 90, 1]);
  expect(JSON.stringify(after)).not.toContain("Geheimnis");
});

test("Einträge von Hand: Monatsgrenze, Prüfung, If-Match, Rechte; sie zählen nirgends als Arbeitszeit", async () => {
  const entries = (await one("SELECT count(*)::int AS n FROM time_entry")).n;
  const { id } = await ok(nord.call("POST", `${url}/lines`, line({ from: "09:00", to: "11:00", travelMinutes: 20 })), 201);
  await ok(nord.call("POST", `${url}/lines`, line({ day: "2025-04-01", description: "Nächster Monat" })), 201);
  expect(await sheet("2025-03")).toMatchObject({ value: [{ id, version: 1, day: "2025-03-31", from: "09:00", to: "11:00", description: "Sonderarbeit am Samstag", workMinutes: 90, travelMinutes: 20 }], totals: { workMinutes: 90, travelMinutes: 20 }, unreviewed: 0 });
  expect((await one("SELECT count(*)::int AS n FROM time_entry")).n).toBe(entries);

  expect((await nord.call("POST", `${url}/lines`, line({ description: "  " }))).status).toBe(422);
  expect((await nord.call("POST", `${url}/lines`, line({ workMinutes: 0 }))).status).toBe(422);
  expect((await nord.call("POST", `${url}/lines`, line({ from: "09:00" }))).status).toBe(422);
  expect((await nord.call("POST", `${url}/lines`, line({ from: "09:00", to: "10:00" }))).status).toBe(422);
  const { id: night } = await ok(nord.call("POST", `${url}/lines`, line({ day: "2025-05-02", from: "23:30", to: "01:00" })), 201); // über Mitternacht
  expect((await sheet("2025-05")).value.map((r: { id: string }) => r.id)).toEqual([night]);
  const change = (match: Record<string, string>, who = nord) => who.call("PUT", `${R}/time-sheet-lines/${id}`, line({ workMinutes: 60 }), match);
  expect(await code(change({}))).toEqual([428, "PRECONDITION_REQUIRED"]);
  await ok(change({ "if-match": 'W/"1"' }), 204);
  expect(await code(change({ "if-match": 'W/"1"' }))).toEqual([412, "CONFLICT_VERSION"]);
  expect((await sheet("2025-03")).totals).toEqual({ workMinutes: 60, travelMinutes: 0 });

  // Buchhaltung liest, ändert aber nicht; Techniker, Kunden und andere Mandanten bleiben draußen
  expect((await sheet("2025-03", books)).value).toHaveLength(1);
  expect((await change({ "if-match": "*" }, books)).status).toBe(403);
  expect((await tech.get(`${url}?month=2025-03`)).status).toBe(403);
  expect((await mara.get(`${url}?month=2025-03`)).status).toBe(403);
  expect((await sued.get(`${url}?month=2025-03`)).status).toBe(404);
  expect((await sued.get(`${url}/pdf?month=2025-03`)).status).toBe(404);
  expect((await sued.call("POST", `${url}/lines`, line())).status).toBe(404);
  expect((await change({ "if-match": "*" }, sued)).status).toBe(404);
  expect((await sued.call("DELETE", `${R}/time-sheet-lines/${id}`, undefined, { "if-match": "*" })).status).toBe(404);
  expect((await nord.get(`${url}?month=2025-13`)).status).toBe(400);
});

test("PDF und Versand: die gesendete Fassung bleibt unverändert, derselbe Vorgang sendet einmal", async () => {
  const res = await books.raw("GET", `${url}/pdf?month=2025-03`);
  expect([res.statusCode, res.headers["content-type"]]).toEqual([200, "application/pdf"]);
  expect((await PDFDocument.load(res.rawPayload)).getPageCount()).toBe(1);
  expect((await books.raw("GET", `${url}/pdf?month=2024-01`)).statusCode).toBe(200);

  const send = (body: object, who = nord) => who.call("POST", `${url}/mail`, { operationId: randomUUID(), month: "2025-03", recipient: "Buero@Lindental.example", ...body });
  await mode("off");
  expect(await code(send({}))).toEqual([409, "MAIL_OFF"]);
  await mode("record");
  const operationId = randomUUID();
  expect(await ok(send({ operationId, message: "Wie besprochen." }))).toEqual({ status: "recorded", recipient: "buero@lindental.example" });
  expect(await ok(send({ operationId }))).toEqual({ status: "recorded", recipient: "buero@lindental.example" });
  const first = await sheet("2025-03");
  expect(first.recipient).toBe("buero@lindental.example"); // Vorschlag für den nächsten Monat
  expect(first.sent).toMatchObject([{ recipient: "buero@lindental.example", status: "recorded" }]);
  expect(first.sent[0].number).toMatch(/^AZ-.+-2025-03$/);
  const mail = await one("SELECT subject, body, reply_to FROM mail_outbound WHERE id = (SELECT mail_id FROM time_sheet WHERE id = $1)", [first.sent[0].id]);
  expect(mail.subject).toMatch(/^Arbeitszeitblatt März 2025 von /);
  expect(mail.body).toContain("Wie besprochen.");
  expect(mail.body).not.toContain("{{");

  const frozen = (await nord.raw("GET", `${R}/time-sheets/${first.sent[0].id}/pdf`)).rawPayload;
  await ok(nord.call("DELETE", `${R}/time-sheet-lines/${first.value[0].id}`, undefined, { "if-match": "*" }), 204);
  expect((await nord.raw("GET", `${R}/time-sheets/${first.sent[0].id}/pdf`)).rawPayload.equals(frozen)).toBe(true);
  expect(await code(send({}))).toEqual([409, "TIME_SHEET_EMPTY"]);
  await ok(nord.call("POST", `${url}/lines`, line()), 201);
  await ok(send({}));
  expect((await sheet("2025-03")).sent.map((s: { number: string }) => s.number.slice(-9))).toEqual(["2025-03-2", expect.stringMatching(/-2025-03$/)]);

  expect((await send({}, books)).status).toBe(403);
  expect((await send({}, sued)).status).toBe(404);
  expect((await send({ recipient: "keine Adresse" })).status).toBe(422);
  expect((await sued.raw("GET", `${R}/time-sheets/${first.sent[0].id}/pdf`)).statusCode).toBe(404);
  await expect(sys.owner.query("UPDATE time_sheet SET number = 'x'")).rejects.toThrow();
  // Versandte Blätter unterliegen nicht der Löschfrist des Postausgangs
  const tenant = (await one("SELECT tenant_id FROM business_partner WHERE id = $1", [bakery])).tenant_id;
  const due = await sys.db.asPrincipal({ tenantId: tenant, userId: "", membershipId: "", partnerId: null, permissions: new Set<string>() }, async (c) => (await c.query("SELECT id FROM retention_due('mail_outbound', now() + interval '1 day')")).rows.map((r: { id: string }) => r.id));
  const sent = (await sys.owner.query("SELECT mail_id FROM time_sheet")).rows.map((r) => r.mail_id as string);
  expect(due.filter((id: string) => sent.includes(id))).toEqual([]);
});

test("Erinnerung: einmal je Monat an alle, die senden dürfen; nur mit Zeiten, ab dem Einschalten und bis zum Versand", async () => {
  const today = localDay(Date.now(), "Europe/Berlin"), last = addDays(`${today.slice(0, 7)}-01`, -1), month = last.slice(0, 7);
  const put = async (active: boolean, who = nord, version?: number) => who.call("PUT", `${url}/reminder`, { active }, { "if-match": `W/"${version ?? (await sheet(month)).version}"` });
  const run = async () => { await sys.owner.query("DELETE FROM job WHERE kind = 'time_sheet.due'"); await sys.owner.query("INSERT INTO job (tenant_id, kind, key) SELECT tenant_id, 'time_sheet.due', 'time_sheet.due:test' FROM business_partner WHERE id = $1", [bakery]); await sys.worker.drain(); };
  const notices = async () => (await sys.owner.query("SELECT u.email, n.data FROM notification n JOIN app_user u ON u.id = n.user_id WHERE n.event = 'time_sheet_due' ORDER BY 1")).rows;
  await sys.owner.query("DELETE FROM time_sheet_line WHERE partner_id = $1 AND day >= $2", [bakery, `${month}-01`]);
  expect(await sheet(month)).toMatchObject({ reminder: false, due: null });
  for (const who of [tech, books, mara]) expect((await put(true, who)).status).toBe(403);
  expect((await put(true, sued)).status).toBe(404);
  expect((await nord.call("PUT", `${url}/reminder`, { active: true })).status).toBe(428);
  expect((await put(true, nord, 999)).status).toBe(412);
  expect((await put(true)).status).toBe(204);
  expect((await one("SELECT time_sheet_since::text AS d FROM business_partner WHERE id = $1", [bakery])).d).toBe(today);
  const { id } = await ok(nord.call("POST", `${url}/lines`, line({ day: last })), 201);
  await run();
  expect([(await sheet(month)).due, await notices()]).toEqual([null, []]); // eben erst eingeschaltet

  await sys.owner.query("UPDATE business_partner SET time_sheet_since = $2 WHERE id = $1", [bakery, last]);
  await run(); await run();
  expect((await sheet(month)).due).toBe(month);
  const sent = await notices();
  expect(sent.map((n) => n.email)).toContain("inhaber@nordlicht.example");
  expect(new Set(sent.map((n) => n.email)).size).toBe(sent.length);
  expect(sent.map((n) => n.email)).not.toContain("technik@nordlicht.example");
  expect(sent[0].data).toMatchObject({ month, route: `partners/${bakery}` });

  // Versendet: nichts mehr fällig
  await mode("record");
  await ok(nord.call("POST", `${url}/mail`, { operationId: randomUUID(), month, recipient: "buero@lindental.example" }));
  await sys.owner.query("DELETE FROM notification WHERE event = 'time_sheet_due'");
  await run();
  expect([(await sheet(month)).due, await notices()]).toEqual([null, []]);
  expect((await put(false)).status).toBe(204);
  expect(await sheet(month)).toMatchObject({ reminder: false, due: null });
  expect((await one("SELECT count(*)::int AS n FROM time_sheet_line WHERE id = $1", [id])).n).toBe(1);

  // Der Tageslauf wird nur angelegt, wo jemand das Blatt verlangt
  const planned = async () => { await sys.owner.query("DELETE FROM job WHERE kind = 'time_sheet.due'"); await sys.owner.query("SELECT schedule_time_sheet_jobs()"); return (await one("SELECT count(*)::int AS n FROM job WHERE kind = 'time_sheet.due'")).n; };
  expect(await planned()).toBe(0);
  await sys.owner.query("UPDATE business_partner SET time_sheet_since = $2 WHERE id = $1", [bakery, last]);
  expect(await planned()).toBe(Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hour: "2-digit", hourCycle: "h23" }).format(new Date())) >= 6 ? 1 : 0);
});
