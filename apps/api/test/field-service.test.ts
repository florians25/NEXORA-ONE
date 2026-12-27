import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { applyReport } from "../src/modules/communication/bounce.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

const O = "/odata/v4", R = "/api/v1", any = { "if-match": "*" };
let sys: TestSystem, nord: TestClient, sued: TestClient, mara: TestClient, tech: TestClient, books: TestClient, bakery: string, alex: string;
const one = async (sql: string, values: unknown[] = []) => (await sys.owner.query(sql, values)).rows[0];
const jpeg = readFileSync(new URL("./fixtures/kassenbon.jpg", import.meta.url));
beforeAll(async () => {
  sys = await startTestSystem();
  [nord, sued, mara, tech, books] = await Promise.all(["inhaber@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example", "technik@nordlicht.example", "buchhaltung@nordlicht.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
  bakery = (await one("SELECT id FROM business_partner WHERE name LIKE 'Bäckerei Lindental%'")).id;
  alex = (await one("SELECT id FROM app_user WHERE email = 'technik@nordlicht.example'")).id;
  await sys.worker.drain();
});
afterAll(() => sys?.stop());

const ok = async (call: Promise<{ status: number; body: unknown }>, status = 200) => {
  const res = await call;
  if (res.status !== status) throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return res.body as any;
};
const code = async (call: Promise<{ status: number; body: { error?: { code: string } } }>) => { const r = await call; return [r.status, r.body.error?.code]; };
const order = async (more: object = {}): Promise<string> => (await ok(nord.call("POST", `${O}/ServiceOrders`, { PartnerID: bakery, Title: "Switch tauschen", Type: "onsite", ...more }), 201)).ID;
const move = (id: string, body: object) => ok(tech.call("POST", `${R}/service-orders/${id}/status`, body, any), 204);
const finish = async (id: string) => { await move(id, { status: "in_progress" }); await move(id, { status: "completed", workSummary: "Switch getauscht" }); };
const report = (id: string) => ok(tech.call("POST", `${R}/service-orders/${id}/reports`, undefined, any), 201);
const mode = async (value: string) => {
  const { version, smtpPasswordSet: _a, imapPasswordSet: _b, suspended: _c, fetch: _d, ...current } = await ok(nord.get(`${R}/communication/settings`));
  await ok(nord.call("PUT", `${R}/communication/settings`, { ...current, mode: value, fromName: "Nordlicht", fromAddress: "service@nordlicht.example" }, { "if-match": `W/"${version}"` }));
};

describe("Fotos im Leistungsnachweis", () => {
  const upload = async (id: string, query: Record<string, string> = {}, who = tech, content: Buffer = jpeg) => {
    const res = await who.raw("POST", `${R}/service-orders/${id}/photos?${new URLSearchParams({ fileName: "foto.jpg", ...query }).toString()}`, { payload: content, headers: { "content-type": "application/octet-stream" } });
    return { status: res.statusCode, body: res.json() };
  };
  const list = async (id: string) => (await ok(tech.get(`${R}/service-orders/${id}/photos`))).value;
  const mark = (id: string, documentId: string, body: object, match: string, who = tech) => who.call("PUT", `${R}/service-orders/${id}/photos/${documentId}`, body, { "if-match": match });
  /** Anzahl der eingebetteten JPEG-Bilder */
  const images = async (id: string) => {
    const pdf = await PDFDocument.load((await tech.raw("GET", `${R}/service-orders/${id}/report-preview`)).rawPayload);
    return pdf.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFRawStream && o.dict.get(PDFName.of("Filter")) === PDFName.of("DCTDecode")).length;
  };

  test("nur Gekennzeichnetes kommt in den Nachweis, jede Änderung verlangt den gesehenen Stand", async () => {
    const id = await order(), base = await images(id);
    const { id: inside } = await ok(upload(id, { caption: "Verteiler innen" }), 201);
    expect(await list(id)).toMatchObject([{ documentId: inside, phase: null, caption: "", version: 0, createdBy: "Alex Brandt" }]);
    expect(JSON.stringify(await list(id))).not.toContain("storage");
    expect(await images(id)).toBe(base);

    expect(await code(mark(id, inside, { phase: "before" }, ""))).toEqual([428, "PRECONDITION_REQUIRED"]);
    await ok(mark(id, inside, { phase: "before", caption: "Alter Switch" }, 'W/"0"'), 204);
    expect(await code(mark(id, inside, { phase: null }, 'W/"0"'))).toEqual([412, "CONFLICT_VERSION"]);
    const { id: after } = await ok(upload(id, { phase: "after", caption: "Neuer Switch" }), 201);
    expect((await list(id)).map((x: { documentId: string; phase: string; caption: string }) => [x.documentId, x.phase, x.caption])).toEqual([[inside, "before", "Alter Switch"], [after, "after", "Neuer Switch"]]);
    expect(await images(id)).toBe(base + 2);

    await ok(mark(id, inside, { phase: null }, 'W/"1"'), 204);
    expect(await images(id)).toBe(base + 1);
    // Das Foto selbst bleibt als internes Dokument
    expect((await one("SELECT visibility FROM doc_record WHERE id = $1", [inside])).visibility).toBe("internal");
    await finish(id);
    await report(id);
    await move(id, { status: "closed" });
    expect(await code(mark(id, inside, { phase: "after" }, 'W/"2"'))).toEqual([409, "ORDER_CLOSED"]);
    expect((await upload(id)).body.error.code).toBe("ORDER_CLOSED");
  });

  test("Grenzen: höchstens sechs je Seite, nur JPEG, nur Bilder, ein beschädigtes Foto bricht den Nachweis nicht ab", async () => {
    const id = await order();
    for (let i = 0; i < 6; i++) await ok(upload(id, { phase: "before" }), 201);
    expect(await upload(id, { phase: "before" })).toMatchObject({ status: 422, body: { error: { code: "PHOTO_LIMIT" } } });
    expect(await list(id)).toHaveLength(6); // der abgelehnte Versuch hinterlässt nichts
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    const { id: shot } = await ok(upload(id, { fileName: "bild.png" }, tech, png), 201);
    expect(await code(mark(id, shot, { phase: "after" }, 'W/"0"'))).toEqual([422, "PHOTO_FORMAT"]);
    expect((await upload(id, { fileName: "brief.pdf" }, tech, Buffer.from("%PDF-1.7\n"))).body.error.code).toBe("FILE_TYPE");
    const other = await order();
    await ok(upload(other, { phase: "after" }, tech, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0])), 201);
    expect((await tech.raw("GET", `${R}/service-orders/${other}/report-preview`)).statusCode).toBe(200);
  });

  test("die App nimmt das Foto gleich in den Nachweis; Kunden, andere Mandanten und fremde Aufträge bleiben draußen", async () => {
    const id = await order(), other = await order();
    const photo = (query: Record<string, string>) => tech.raw("POST", `${R}/mobile/photos?${new URLSearchParams({ operationId: randomUUID(), object: "service_order", id, fileName: "foto.jpg", title: "Nachher", ...query }).toString()}`, { payload: jpeg, headers: { "content-type": "application/octet-stream" } });
    const res = await photo({ phase: "after" });
    expect(res.statusCode).toBe(201);
    expect(await list(id)).toMatchObject([{ phase: "after", caption: "Nachher" }]);
    expect((await photo({ phase: "intake" })).statusCode).toBe(400);
    const documentId = res.json().id as string;
    expect(await code(mark(other, documentId, { phase: "after" }, "*"))).toEqual([404, "NOT_FOUND"]);
    expect((await mara.get(`${R}/service-orders/${id}/photos`)).status).toBe(403);
    expect((await upload(id, {}, mara)).status).toBe(403);
    expect((await sued.get(`${R}/service-orders/${id}/photos`)).status).toBe(404);
    expect((await mark(id, documentId, { phase: null }, "*", sued)).status).toBe(404);
  });
});

describe("Leistungsnachweis per E-Mail", () => {
  const letter = (more: object = {}) => ({ operationId: randomUUID(), recipient: "Technik@Lindental.example", ...more });
  const send = (id: string, body: object = letter(), who = tech) => who.call("POST", `${R}/service-reports/${id}/mail`, body);

  test("sendet genau die neueste Fassung, einmal je Vorgang, mit Nachweis am Auftrag", async () => {
    const id = await order();
    await finish(id);
    const v1 = await report(id);
    await mode("off");
    expect(await code(send(v1.id))).toEqual([409, "MAIL_OFF"]);
    await mode("record");
    const body = letter({ message: "Bitte prüfen." });
    expect(await ok(send(v1.id, body))).toEqual({ status: "recorded", recipient: "technik@lindental.example" });
    expect(await ok(send(v1.id, body))).toEqual({ status: "recorded", recipient: "technik@lindental.example" });
    const { value, recipient } = await ok(tech.get(`${R}/service-orders/${id}/report-mails`));
    expect(recipient).toMatch(/@lindental\.example$/);
    expect(value).toMatchObject([{ reportId: v1.id, status: "recorded", recipient: "technik@lindental.example", createdBy: "Alex Brandt" }]);
    const mail = await one("SELECT * FROM mail_outbound WHERE id = $1", [value[0].id]);
    expect(mail).toMatchObject({ template: "service_report_sent", reply_to: "technik@nordlicht.example", partner_id: bakery });
    expect(mail.subject).toMatch(/^Leistungsnachweis SA-\d{6}-LN1: Switch tauschen$/);
    expect(mail.body).toContain("Bitte prüfen.");
    expect(mail.body).not.toContain("{{");

    const v2 = await report(id);
    expect(await code(send(v1.id))).toEqual([409, "REPORT_REPLACED"]);
    expect((await send(v2.id, letter({ recipient: "keine Adresse" }))).status).toBe(422);
    expect((await send(v2.id, letter(), mara)).status).toBe(403);
    expect((await send(v2.id, letter(), books)).status).toBe(403);
    expect((await send(v2.id, letter(), sued)).status).toBe(404);
    expect((await mara.get(`${R}/service-orders/${id}/report-mails`)).status).toBe(403);
  });

  test("der Versandnachweis bleibt: weder änderbar noch von der Löschfrist des Postausgangs betroffen; eine unzustellbare Adresse wird nachgefragt", async () => {
    const id = await order();
    await finish(id);
    const v = await report(id), recipient = "weg@lindental.example";
    await ok(send(v.id, letter({ recipient })));
    const row = await one("SELECT x.mail_id, x.tenant_id FROM service_report_mail x WHERE x.report_id = $1", [v.id]);
    await expect(sys.owner.query("DELETE FROM service_report_mail WHERE report_id = $1", [v.id])).rejects.toThrow();
    await sys.owner.query("UPDATE mail_outbound SET status = 'sent', sent_at = now(), sent_to = recipient WHERE id = $1", [row.mail_id]);
    const system = { tenantId: row.tenant_id, userId: "", membershipId: "", partnerId: null, permissions: new Set<string>() };
    const due = await sys.db.asPrincipal(system, async (c) => (await c.query("SELECT id FROM retention_due('mail_outbound', now() + interval '1 day')")).rows.map((r) => r.id));
    expect(due).not.toContain(row.mail_id);
    const { message_ref } = await one("SELECT message_ref FROM mail_outbound WHERE id = $1", [row.mail_id]);
    expect(await sys.db.asPrincipal(system, (c) => applyReport(c, row.tenant_id, { messageRefs: [message_ref], recipients: [{ addresses: [recipient], action: "failed", code: "5.1.1", text: "unknown" }] }))).toBe("bounce");
    const notes = (await ok(tech.get(`${R}/notifications?limit=50`))).value.filter((x: { event: string }) => x.event === "mail_bounce");
    expect(notes[0].data).toMatchObject({ route: `orders/${id}`, actor: recipient });
    expect(await code(send(v.id, letter({ recipient })))).toEqual([409, "MAIL_UNDELIVERABLE"]);
    await ok(send(v.id, letter({ recipient, confirmUndeliverable: true })));
  });
});

describe("Kalender-Abo", () => {
  const feed = (url: string) => sys.app.inject({ method: "GET", url: url.replace("http://localhost:3000", "") });
  test("eigene Termine ohne Anmeldung, Adresse nur einmal sichtbar, erneuern und ausschalten wirken sofort", async () => {
    expect(await ok(tech.get(`${R}/me/calendar-feed`))).toEqual({ feed: null });
    const id = await order({ Title: "Router einrichten" }), start = new Date(Date.now() + 3 * 86_400_000);
    start.setUTCHours(9, 0, 0, 0);
    const booked = await ok(nord.call("POST", `${R}/service-orders/${id}/appointments`, { technicianIds: [alex], startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 3_600_000).toISOString(), overrideReason: "Test" }), 201);
    const { url } = await ok(tech.call("POST", `${R}/me/calendar-feed`), 201);
    expect(url).toMatch(/^http:\/\/localhost:3000\/api\/v1\/calendar\.ics\?key=[\w-]{43}$/);
    const res = await feed(url);
    expect(res.headers["content-type"]).toBe("text/calendar; charset=utf-8");
    expect(res.body).toContain("Router einrichten");
    expect(res.body).toContain("REFRESH-INTERVAL;VALUE=DURATION:PT1H");
    const state = await ok(tech.get(`${R}/me/calendar-feed`));
    expect(state.feed.lastUsedAt).toEqual(expect.any(String));
    expect(JSON.stringify(state)).not.toContain(url.split("key=")[1]);
    const key = url.split("key=")[1] as string;
    expect((await one("SELECT count(*)::int AS n FROM audit_event WHERE entity = 'calendar_feed' AND changes::text LIKE '%token_hash%'")).n).toBe(0);
    expect((await one("SELECT count(*)::int AS n FROM calendar_feed WHERE token_hash = $1", [key])).n).toBe(0);

    // Andere Personen sehen fremde Termine nicht, abgesagte verschwinden
    const own = await ok(nord.call("POST", `${R}/me/calendar-feed`), 201);
    expect((await feed(own.url)).body).not.toContain("Router einrichten");
    await ok(nord.call("POST", `${R}/appointments/${booked.id}/cancel`, { reason: "Kunde verhindert" }, any), 204);
    expect((await feed(url)).body).not.toContain("Router einrichten");

    const renewed = await ok(tech.call("POST", `${R}/me/calendar-feed`), 201);
    expect([(await feed(url)).statusCode, (await feed(renewed.url)).statusCode]).toEqual([404, 200]);
    await ok(tech.call("DELETE", `${R}/me/calendar-feed`), 204);
    expect((await feed(renewed.url)).statusCode).toBe(404);
    expect((await feed(`${R}/calendar.ics?key=${"a".repeat(43)}`)).statusCode).toBe(404);
    expect((await feed(`${R}/calendar.ics`)).statusCode).toBe(400);
    expect((await mara.call("POST", `${R}/me/calendar-feed`)).status).toBe(403);
  });
  test("ein gesperrter Zugang liefert nichts mehr", async () => {
    const { url } = await ok(tech.call("POST", `${R}/me/calendar-feed`), 201);
    await sys.owner.query("UPDATE membership SET active = false WHERE user_id = $1", [alex]);
    expect((await feed(url)).statusCode).toBe(404);
    await sys.owner.query("UPDATE membership SET active = true WHERE user_id = $1", [alex]);
    expect((await feed(url)).statusCode).toBe(200);
    tech = await sys.login("technik@nordlicht.example"); // das Sperren hat die Sitzung beendet
  });
});

test("Zeiten als CSV: gleiche Filter wie die Liste, Stunden mit Komma, ohne interne Notiz und ohne Formeln", async () => {
  const id = await order({ Title: "=HYPERLINK(1)" }), types = (await ok(nord.get(`${O}/ActivityTypes`))).value;
  await ok(tech.call("POST", `${R}/time-entries`, { id: randomUUID(), orderId: id, activityTypeId: types[0].ID, description: "Einbau; Test", internalNote: "GEHEIM", segments: [{ kind: "work", startedAt: "2026-12-01T08:00:00Z", endedAt: "2026-12-01T09:30:00Z" }] }), 201);
  const path = `${R}/time-entries/export?from=2026-12-01&to=2026-12-01`, res = await nord.raw("GET", path);
  expect([res.statusCode, res.headers["content-type"]]).toEqual([200, "text/csv; charset=utf-8"]);
  const lines = res.body.split("\r\n");
  expect(lines[0]).toMatch(/^\uFEFFPerson;Tag;Vorgang;/);
  const mine = lines.find((l) => l.includes("Einbau"))!;
  expect(mine).toMatch(/^Alex Brandt;01\.12\.2026;SA-\d{6};/);
  expect(mine).toContain('"Einbau; Test";1,50;0,00;0,00;');
  expect(mine).not.toMatch(/;=/);
  expect(res.body).not.toContain("GEHEIM");
  expect((await nord.raw("GET", path, { headers: { "accept-language": "en" } })).body).toContain(";1.50;");
  expect((await nord.raw("GET", `${path}&status=released`)).body).not.toContain("Einbau");
  // Ohne Recht auf alle Zeiten nur die eigenen, niemals die einer anderen Person
  const kim = (await one("SELECT id FROM app_user WHERE email = 'inhaber@nordlicht.example'")).id;
  expect((await tech.get(`${path}&userId=${kim}`)).status).toBe(403);
  expect((await tech.raw("GET", path)).body.trim().split("\r\n").slice(1).every((l) => l.startsWith("Alex Brandt;"))).toBe(true);
  expect((await mara.get(path)).status).toBe(403);
  expect((await sued.raw("GET", path)).body).not.toContain("Alex Brandt");
});

test("Wiederkehrende Aufträge jeder Art: der Plan bestimmt die Auftragsart, ein Wartungsprotokoll gibt es nur zur Wartung", async () => {
  const plan = (more: object) => nord.call("POST", `${O}/MaintenancePlans`, { PartnerID: bakery, Title: "Monatlicher Rundgang", IntervalUnit: "month", FirstDue: "2026-12-20", LeadDays: 0, ...more });
  expect((await plan({ OrderType: "party" })).status).toBe(422);
  const visit = await ok(plan({ OrderType: "remote" }), 201), service = await ok(plan({ Title: "Klassische Wartung" }), 201);
  expect([visit.OrderType, service.OrderType]).toEqual(["remote", "maintenance"]);
  await ok(nord.call("POST", `${R}/maintenance-plans/run`));
  const made = async (id: string) => (await ok(nord.get(`${O}/ServiceOrders?$filter=PlanID eq ${id}&$select=ID,Type,Title`))).value[0];
  const [a, b] = [await made(visit.ID), await made(service.ID)];
  expect([a.Type, b.Type]).toEqual(["remote", "maintenance"]);
  expect((await ok(nord.get(`${O}/MaintenanceOrders?$filter=PlanID eq ${visit.ID}`))).value[0].Type).toBe("remote");
  await move(a.ID, { status: "in_progress" });
  expect((await tech.call("POST", `${R}/maintenance-orders/${a.ID}/protocol`, { result: "ok", summary: "Alles gut" }, any)).status).toBe(404);
});
