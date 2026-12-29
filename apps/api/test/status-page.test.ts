import type { AddressInfo } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { localDay } from "@nexora/domain";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

// Ausbau der Statusseite: Gruppen, Dienst im Einzelnen, Archiv, Kalender, Feed, Abonnement per E-Mail, Vorlagen, Nachbetrachtung, Monatsbericht
const I = "/api/v1/itsm", O = "/odata/v4", P = "/api/v1/portal/status", M = "/api/v1/status-mail", any = { "if-match": "*" };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const sent: { to: string[]; text: string }[] = [];
const smtp = new SMTPServer({
  authOptional: true, disabledCommands: ["STARTTLS", "AUTH"],
  onData(stream, session, done) {
    const parts: Buffer[] = [];
    stream.on("data", (d: Buffer) => parts.push(d)).on("end", () => {
      const raw = Buffer.concat(parts).toString("utf8"), plain = raw.slice(raw.indexOf("text/plain"));
      sent.push({ to: session.envelope.rcptTo.map((r) => r.address), text: plain.slice(0, plain.indexOf("text/html")).replace(/=\r\n/g, "").replace(/(=[0-9A-F]{2})+/g, (m) => Buffer.from(m.replaceAll("=", ""), "hex").toString("utf8")) });
      done();
    });
  },
});
let sys: TestSystem, owner: TestClient, tech: TestClient, mara: TestClient, voss: TestClient, sued: TestClient, bakery: string, office: string, page: string, own: string, shared: string, hidden: string;
const sql = async (text: string, values: unknown[] = []): Promise<Json[]> => (await sys.owner.query(text, values)).rows;
const create = async (set: string, body: object): Promise<string> => { const r = await owner.call("POST", `${O}/${set}`, body); expect([r.status, r.body.error]).toEqual([201, undefined]); return r.body.ID as string; };
const event = async (body: object): Promise<Json> => { const r = await tech.call("POST", `${I}/status-events`, { kind: "incident", body: "Text der Meldung", published: true, ...body }); expect([r.status, r.body.error]).toEqual([201, undefined]); return r.body; };
let guest = 0;
/** Ohne Anmeldung, jedes Mal von einer anderen Adresse, damit die Ratenbegrenzung nur dort wirkt, wo sie geprüft wird */
const open = async (method: "GET" | "POST", url: string, payload?: object, ip = `203.0.113.${++guest % 250}`) => sys.app.inject({ method, url, remoteAddress: ip, ...(payload ? { payload } : {}) });
const subscribe = (email: string, ip?: string) => open("POST", `${page}/subscription`, { email, language: "de" }, ip);
const mailsTo = (address: string) => sent.filter((m) => m.to.includes(address));
const tokenIn = (text: string) => /status-mail\/([\w-]{43})/.exec(text)![1]!;

beforeAll(async () => {
  await new Promise<void>((r) => { smtp.listen(0, "127.0.0.1", r); });
  sys = await startTestSystem();
  [owner, tech, mara, voss, sued] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "mara@lindental.example", "h.voss@voss-partner.example", "inhaber@suedwind.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
  [bakery, office] = (await sql("SELECT id FROM business_partner WHERE name LIKE 'Bäckerei Lindental%' OR name LIKE '%Voss%' ORDER BY name")).map((r) => r.id as string) as [string, string];
  const s = (await owner.get(`${I}/status-page`)).body, on = (await owner.call("PUT", `${I}/status-page`, { enabled: true }, { "if-match": `W/"${s.version}"` })).body;
  page = `/api/v1/public/status/${on.url.split("/").pop()}`;
  shared = await create("StatusComponents", { Name: "Webshop", Public: true });
  hidden = await create("StatusComponents", { Name: "Nur für Kunden" });
  own = await create("StatusComponents", { Name: "Kasse Lindental", PartnerID: bakery });
  await sys.worker.drain();
}, 120_000);
afterAll(async () => { await sys?.stop(); await new Promise<void>((r) => { smtp.close(() => { r(); }); }); });

test("Gruppen: Reihenfolge der Gruppen, dann der Dienste; Löschen lässt die Dienste stehen", async () => {
  const late = await create("StatusGroups", { Name: "Zuletzt", Position: 90 }), first = await create("StatusGroups", { Name: "Zuerst", Position: 1 });
  const b = await create("StatusComponents", { Name: "B-Dienst", Position: 2, GroupID: first, Public: true }), a = await create("StatusComponents", { Name: "A-Dienst", Position: 1, GroupID: first, Public: true });
  await create("StatusComponents", { Name: "Z-Dienst", Position: 1, GroupID: late, Public: true });
  expect((await tech.call("POST", `${O}/StatusGroups`, { Name: "Techniker" })).status).toBe(403);
  expect((await owner.call("POST", `${O}/StatusGroups`, { Name: " zuerst " })).body.error.code).toBe("DUPLICATE");
  const names = (list: Json[]) => list.filter((k) => ["Zuerst", "Zuletzt"].includes(k.group)).map((k) => `${k.group}/${k.name}`);
  expect(names((await open("GET", page)).json().components)).toEqual(["Zuerst/A-Dienst", "Zuerst/B-Dienst", "Zuletzt/Z-Dienst"]);
  expect(names((await mara.get(P)).body.components)).toEqual(["Zuerst/A-Dienst", "Zuerst/B-Dienst", "Zuletzt/Z-Dienst"]);
  expect((await owner.call("DELETE", `${O}/StatusGroups(${first})`, undefined, any)).status).toBe(204);
  expect((await sql("SELECT group_id FROM status_component WHERE id = ANY($1)", [[a, b]])).map((r) => r.group_id)).toEqual([null, null]);
  // Ohne Gruppe steht am Ende
  expect((await open("GET", page)).json().components.at(-1).group).toBeNull();
});

describe("Ein Dienst im Einzelnen", () => {
  let shown: string, quiet: string;
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
  const outage = (monitor: string, from: number, to: number | null) => sql("INSERT INTO monitor_outage (tenant_id, monitor_id, started_at, ended_at, error, detail) SELECT tenant_id, id, $2, $3, 'status', 'GEHEIM' FROM monitor WHERE id = $1", [monitor, ago(from), to === null ? null : ago(to)]);
  const sample = (monitor: string, minutes: number, ms: number | null, down = false) => sql("INSERT INTO monitor_sample (tenant_id, monitor_id, at, seconds, ok, down, response_ms) SELECT tenant_id, id, $2, 60, $3, $4, $5 FROM monitor WHERE id = $1", [monitor, ago(minutes), ms !== null, down, ms]);

  beforeAll(async () => {
    const monitor = async (name: string, more: object) => { const r = await owner.call("POST", `${I}/monitors`, { kind: "http", name, target: "https://GEHEIM.example/", componentId: shared, active: false, ...more }); expect([r.status, r.body.error]).toEqual([201, undefined]); return r.body.id as string; };
    quiet = await monitor("GEHEIM-A", {}); shown = await monitor("GEHEIM-B", { showResponse: true });
    await sql("INSERT INTO monitor_day (tenant_id, monitor_id, day, measured_seconds, down_seconds) SELECT m.tenant_id, m.id, d, 86400, CASE WHEN d = $2::date - 20 THEN 8640 ELSE 0 END FROM monitor m, generate_series($2::date - 40, $2::date - 1, interval '1 day') d WHERE m.id = $1", [shown, localDay(Date.now(), "Europe/Berlin")]);
    await sample(quiet, 90, 9999); await sample(shown, 90, 100); await sample(shown, 60 * 30, 300); await sample(shown, 60, null, true);
    // Zwei Prüfungen, überlappend: ein Ausfall von 300 bis 200; dazu ein laufender
    await outage(quiet, 300, 250); await outage(shown, 260, 200); await outage(shown, 60, null);
    await outage(shown, 60 * 24 * 100, 60 * 24 * 99);
  });

  test("Verfügbarkeit für 24 Stunden, 7, 30 und 90 Tage, Tage ohne Messung bleiben leer", async () => {
    const { uptime } = (await open("GET", `${page}/components/${shared}`)).json();
    expect(uptime).toMatchObject({ percentDay: 50, percentWeek: 100, percentMonth: 99.65, percent: 99.75 });
    expect(uptime.days.slice(0, 40).every((d: Json) => d.percent === null)).toBe(true);
  });
  test("Ausfälle nur mit Zeiten und zusammengefasst; Antwortzeiten nur aus freigegebenen Prüfungen", async () => {
    const res = await open("GET", `${page}/components/${shared}`), d = res.json();
    expect(d.outages.map((o: Json) => o.endedAt && Math.round((Date.parse(o.endedAt) - Date.parse(o.startedAt)) / 60_000))).toEqual([null, 100]);
    expect([d.response.day, d.response.week].map((l: Json[]) => l.filter((r) => r.ms !== null).map((r) => r.ms))).toEqual([[100], [100, 300].reverse()]);
    expect(d.response.day.some((r: Json) => r.failed)).toBe(true);
    for (const secret of ["GEHEIM", "geheim", "status\"", shown, quiet]) expect(res.body).not.toContain(secret);
    const row = (await owner.get(`${I}/monitors/${shown}`)).body;
    expect(row.showResponse).toBe(true);
    await sql("UPDATE monitor SET show_response = false WHERE id = $1", [shown]);
    expect((await mara.get(`${P}/components/${shared}`)).body.response).toBeNull();
  });
  test("Antwortzeiten verlangen einen Dienst und gibt es nicht bei Lebenszeichen", async () => {
    const r = await owner.call("POST", `${I}/monitors`, { kind: "http", name: "ohne Dienst", target: "https://x.example/", showResponse: true });
    expect([r.status, r.body.error.details[0].target]).toEqual([422, "componentId"]);
    expect((await owner.call("POST", `${I}/monitors`, { kind: "heartbeat", name: "still", showResponse: true, active: false })).body.showResponse).toBe(false);
  });
  test("Meldungen des Dienstes; fremde Dienste gibt es nicht", async () => {
    await event({ title: "Webshop langsam", general: true, public: true, componentIds: [shared, hidden] });
    await event({ title: "Nur Kunden", general: true, componentIds: [shared] });
    const titles = (d: Json) => d.events.map((e: Json) => e.title).sort();
    const seen = (await open("GET", `${page}/components/${shared}`)).json();
    expect(titles(seen)).toEqual(["Webshop langsam"]);
    // Ein nicht öffentlicher Dienst wird auch in der Meldung nicht genannt
    expect(seen.events[0].components).toEqual([{ id: shared, name: "Webshop" }]);
    expect(titles((await mara.get(`${P}/components/${shared}`)).body)).toEqual(["Nur Kunden", "Webshop langsam"]);
    for (const id of [hidden, own]) expect((await open("GET", `${page}/components/${id}`)).statusCode).toBe(404);
    expect([(await mara.get(`${P}/components/${own}`)).status, (await voss.get(`${P}/components/${own}`)).status, (await sued.get(`${P}/components/${shared}`)).status]).toEqual([200, 404, 404]);
  });
  test("Monatsbericht je Kunde als CSV", async () => {
    const day = localDay(Date.now() - 20 * 86_400_000, "Europe/Berlin"), month = day.slice(0, 7);
    await sql("UPDATE monitor SET partner_id = $2 WHERE id = $1", [quiet, bakery]);
    await sql("INSERT INTO monitor_day (tenant_id, monitor_id, day, measured_seconds, down_seconds) SELECT tenant_id, id, $2, 36000, 360 FROM monitor WHERE id = $1", [quiet, day]);
    const csv = async (more = "") => (await tech.get(`${I}/uptime-report.csv?month=${month}${more}`)).body as string;
    expect(await csv()).toContain("Bäckerei Lindental GmbH;Webshop;GEHEIM-A;10,0;");
    expect(await csv()).toMatch(/GEHEIM-A;10,0;\d+;6,0;99,00/);
    expect(await csv()).toMatch(/Alle Kunden;Webshop;GEHEIM-B;/);
    expect(await csv(`&partnerId=${office}`)).not.toContain("GEHEIM-A");
    expect((await tech.get(`${I}/uptime-report.csv?month=2026-13`)).status).toBeGreaterThanOrEqual(400);
    expect((await mara.get(`${I}/uptime-report.csv?month=${month}`)).status).toBe(403);
    expect((await sued.get(`${I}/uptime-report.csv?month=${month}`)).body).not.toContain("GEHEIM");
    await sql("UPDATE monitor SET partner_id = NULL WHERE id = $1", [quiet]);
  });
});

describe("Archiv, Nachbetrachtung, Kalender", () => {
  test("Archiv nach Monaten in deutscher Zeit; nur Abgeschlossenes, das der Leser sehen darf", async () => {
    const add = async (title: string, starts: string, more: object = {}) => {
      const e = await event({ title, startsAt: starts, general: true, public: true, componentIds: [shared], ...more });
      await tech.call("POST", `${I}/status-events/${e.id}/updates`, { state: "resolved", body: "Behoben." });
      await sql("UPDATE status_event SET ends_at = starts_at + interval '90 minutes' WHERE id = $1", [e.id]);
    };
    // 22:30 UTC am 30.04. ist in Berlin schon der 1. Mai
    await add("Mai-Störung", "2025-04-30T22:30:00Z"); await add("April-Störung", "2025-04-30T10:00:00Z"); await add("Nur Lindental", "2025-04-12T10:00:00Z", { general: false, public: false, componentIds: [own] });
    const months = (l: Json) => l.months.filter((m: Json) => m.month.startsWith("2025"));
    const seen = (await open("GET", `${page}/history?month=2025-05`)).json();
    expect(months(seen)).toEqual([{ month: "2025-05", incidents: 1, maintenance: 0 }, { month: "2025-04", incidents: 1, maintenance: 0 }]);
    expect(seen.events.map((e: Json) => [e.title, e.endsAt])).toEqual([["Mai-Störung", "2025-05-01T00:00:00.000Z"]]);
    expect(months((await mara.get(`${P}/history`)).body)[1]).toMatchObject({ month: "2025-04", incidents: 2 });
    expect((await voss.get(`${P}/history?month=2025-04`)).body.events.map((e: Json) => e.title)).toEqual(["April-Störung"]);
    expect((await open("GET", `${page}/history?month=2025-04`)).json().events.map((e: Json) => e.title)).toEqual(["April-Störung"]);
    expect((await open("GET", `${page}/history?month=x`)).statusCode).toBeGreaterThanOrEqual(400);
    expect((await sued.get(`${P}/history?month=2025-05`)).body.events).toEqual([]);
  });

  test("Nachbetrachtung erst nach dem Ende und für Kunden erst nach Freigabe", async () => {
    const e = await event({ title: "Mit Nachspiel", general: true, public: true, componentIds: [shared] }), url = `${I}/status-events/${e.id}`;
    const review = (body: object, headers: Record<string, string> = any) => tech.call("PUT", `${url}/review`, { cause: "Datenträger voll", measures: "Warnung eingerichtet", published: false, ...body }, headers);
    expect((await review({})).body.error.code).toBe("STATE_INVALID");
    const done = (await tech.call("POST", `${url}/updates`, { state: "resolved", body: "Behoben." })).body;
    expect((await tech.call("PUT", `${url}/review`, { cause: "x", measures: "", published: false })).status).toBe(428);
    expect((await review({}, { "if-match": 'W/"99"' })).status).toBe(412);
    expect((await review({ cause: " ", published: true })).body.error.details[0]).toMatchObject({ target: "cause", code: "REQUIRED" });
    expect((await review({}, { "if-match": `W/"${done.version}"` })).body).toMatchObject({ cause: "Datenträger voll", reviewPublished: false });
    const seen = async () => ((await open("GET", page)).json().events as Json[]).find((x) => x.id === e.id).review;
    expect(await seen()).toBeNull();
    expect((await open("GET", page)).body).not.toContain("Datenträger voll");
    expect((await review({ published: true })).status).toBe(200);
    expect(await seen()).toEqual({ cause: "Datenträger voll", measures: "Warnung eingerichtet" });
    expect((await mara.call("PUT", `${url}/review`, { cause: "x", measures: "", published: true }, any)).status).toBe(403);
    expect((await sued.call("PUT", `${url}/review`, { cause: "x", measures: "", published: true }, any)).status).toBe(404);
  });

  test("Wartung als .ics, einzeln und als Kalender; Störungen und Fremdes nicht", async () => {
    const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
    const open_ = await event({ kind: "maintenance", title: "Update, Teil 1", startsAt: at(3), endsAt: at(3.1), general: true, public: true, componentIds: [shared] });
    const secret = await event({ kind: "maintenance", title: "Kasse tauschen", startsAt: at(4), endsAt: at(4.1), componentIds: [own] }), incident = await event({ title: "Keine Wartung", general: true, public: true });
    const one = await open("GET", `${page}/events/${open_.id}/calendar`);
    expect(one.headers["content-type"]).toContain("text/calendar");
    expect(one.body).toContain("SUMMARY:Update\\, Teil 1");
    expect(one.body).toContain("STATUS:CONFIRMED");
    const all = (await open("GET", `${page}/calendar`)).body;
    expect(all).toContain("Update\\, Teil 1"); expect(all).not.toContain("Kasse tauschen"); expect(all).not.toContain("Keine Wartung");
    for (const id of [secret.id, incident.id]) expect((await open("GET", `${page}/events/${id}/calendar`)).statusCode).toBe(404);
    expect([(await mara.get(`${P}/events/${secret.id}/calendar`)).status, (await voss.get(`${P}/events/${secret.id}/calendar`)).status]).toEqual([200, 404]);
    await tech.call("POST", `${I}/status-events/${open_.id}/updates`, { state: "cancelled", body: "Abgesagt." });
    expect((await open("GET", `${page}/events/${open_.id}/calendar`)).body).toContain("STATUS:CANCELLED");
  });

  test("Atom-Feed: nur Öffentliches, je Stand ein Eintrag, Text maskiert", async () => {
    await event({ title: "A & B <gestört>", general: true, public: true, body: "Zeile \"eins\"\u0007" }); await event({ title: "Intern bleibt intern", general: true });
    const res = await open("GET", `${page}/feed`);
    expect(res.headers["content-type"]).toContain("application/atom+xml");
    expect(res.headers["x-robots-tag"]).toBe("noindex, nofollow");
    expect(res.body).toContain("Wird untersucht: A &#38; B &#60;gestört&#62;");
    expect(res.body).toContain("Zeile &#34;eins&#34;</content>");
    expect(res.body).not.toContain("Intern bleibt intern");
    expect(res.body.match(/<entry>/g)!.length).toBe(res.body.match(/<\/entry>/g)!.length);
    expect((await open("GET", `/api/v1/public/status/${"x".repeat(43)}/feed`)).statusCode).toBe(404);
  });
});

describe("Abonnement per E-Mail ohne Zugang", () => {
  const settings = async (more: object) => {
    const { version, smtpPasswordSet: _a, imapPasswordSet: _b, suspended: _c, fetch: _d, ...now } = (await owner.get("/api/v1/communication/settings")).body;
    const r = await owner.call("PUT", "/api/v1/communication/settings", { ...now, fromName: "Nordlicht", fromAddress: "service@nordlicht.example", smtpHost: "127.0.0.1", smtpPort: (smtp.server.address() as AddressInfo).port, smtpSecurity: "none", smtpUser: "", allowedDomains: [], ...more }, { "if-match": `W/"${version}"` });
    expect([r.status, r.body?.error]).toEqual([200, undefined]);
  };
  test("ohne echten Versand wird es nicht angeboten", async () => {
    expect((await open("GET", page)).json().subscribe).toBe(false);
    expect((await subscribe("a@fremd.example")).statusCode).toBe(409);
    await settings({ mode: "live", allowedDomains: ["nur.example"] });
    expect((await open("GET", page)).json().subscribe).toBe(false);
    await settings({ mode: "live" });
    expect((await open("GET", page)).json().subscribe).toBe(true);
  });
  test("erst bestätigen, dann Meldungen, dann abmelden; die Antwort verrät nie etwas", async () => {
    const address = "Gast@fremd.example", known = "gast@fremd.example";
    const first = await subscribe(address);
    expect([first.statusCode, first.json()]).toEqual([202, { accepted: true }]);
    await sys.worker.drain();
    expect(mailsTo(known)).toHaveLength(1);
    const token = tokenIn(mailsTo(known)[0]!.text), state = async () => (await open("POST", `${M}/open`, { token })).json();
    expect(await state()).toEqual({ company: "Nordlicht IT-Service", confirmed: false });
    // Das Geheimnis steht weder in der Tabelle noch in der Versandliste noch im Protokoll
    for (const [table, where] of [["status_subscriber", "true"], ["mail_outbound", "template = 'status_confirm'"], ["audit_event", "true"]]) expect(JSON.stringify(await sql(`SELECT * FROM ${table} WHERE ${where}`))).not.toContain(token);
    expect(JSON.stringify(await sql("SELECT * FROM audit_event WHERE entity = 'status_subscriber'"))).not.toContain(known);

    await event({ title: "Vor der Bestätigung", general: true, public: true }); await sys.worker.drain();
    expect(mailsTo(known)).toHaveLength(1);
    expect((await open("POST", `${M}/confirm`, { token })).statusCode).toBe(204);
    expect(await state()).toMatchObject({ confirmed: true });

    // Schon angemeldet, gerade angefragt oder neu: dieselbe Antwort, höchstens eine E-Mail
    const again = await subscribe(known), other = await subscribe("neu@fremd.example"), twice = await subscribe("neu@fremd.example");
    expect([again, other, twice].map((r) => [r.statusCode, r.body])).toEqual(Array(3).fill([202, first.body]));
    await event({ title: "Nach der Bestätigung", general: true, public: true }); await event({ title: "Nur für Kunden", general: true }); await sys.worker.drain();
    expect(mailsTo("neu@fremd.example")).toHaveLength(1);
    expect(mailsTo(known)).toHaveLength(2);
    expect(mailsTo(known)[1]!.text).toContain("Nach der Bestätigung");
    expect(tokenIn(mailsTo(known)[1]!.text)).toBe(token);

    expect((await open("POST", `${M}/stop`, { token })).statusCode).toBe(204);
    expect(await sql("SELECT 1 FROM status_subscriber WHERE email = $1", [known])).toEqual([]);
    expect((await open("POST", `${M}/open`, { token })).json().error.code).toBe("LINK_INVALID");
    await event({ title: "Nach der Abmeldung", general: true, public: true }); await sys.worker.drain();
    expect(mailsTo(known)).toHaveLength(2);
  });
  test("ungültige Adresse, Ratenbegrenzung, Obergrenze je Stunde", async () => {
    const wrong = await subscribe("keine-adresse");
    expect([wrong.statusCode, wrong.json().error.details[0].code]).toEqual([422, "INVALID_EMAIL"]);
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await subscribe(`viele${i}@fremd.example`, "198.51.100.7")).statusCode);
    expect(codes).toEqual([202, 202, 202, 202, 202, 429]);
    await sql("INSERT INTO status_subscriber (id, tenant_id, email, language, token_hash) SELECT gen_random_uuid(), tenant_id, 'last' || i || '@fremd.example', 'de', encode(sha256(('x' || i)::bytea), 'hex') FROM itsm_settings, generate_series(1, 100) i WHERE status_page_enabled");
    expect((await subscribe("zuviel@fremd.example")).statusCode).toBe(202);
    expect(await sql("SELECT 1 FROM status_subscriber WHERE email = 'zuviel@fremd.example'")).toEqual([]);
  });
  test("nie bestätigte Adressen verschwinden nach zwei Tagen, der Betrieb kann jede austragen", async () => {
    await sql("UPDATE status_subscriber SET asked_at = now() - interval '49 hours' WHERE email LIKE 'last%'");
    await sys.worker.drain(); await sys.db.pool.query("SELECT forget_status_subscribers()");
    expect(await sql("SELECT 1 FROM status_subscriber WHERE email LIKE 'last%'")).toEqual([]);
    const list = (await owner.get(`${I}/status-subscribers`)).body.value as Json[], one = list.find((s) => s.email === "neu@fremd.example");
    expect(one).toMatchObject({ confirmedAt: null, language: "de" });
    for (const [who, status] of [[tech, 403], [mara, 403], [sued, 404]] as const) expect((await who.call("DELETE", `${I}/status-subscribers/${one.id}`)).status).toBe(status);
    expect((await sued.get(`${I}/status-subscribers`)).body.value).toEqual([]);
    expect((await owner.call("DELETE", `${I}/status-subscribers/${one.id}`)).status).toBe(204);
  });
  test("eigene Vorlagen behalten den Link zum Bestätigen und Abmelden", async () => {
    for (const key of ["status_confirm", "status_public"]) {
      const r = await owner.call("PUT", `/api/v1/communication/templates/${key}/de`, { subject: "Betreff", body: "Ohne Link" }, { "if-match": 'W/"0"' });
      expect(r.body.error.details[0].code).toBe("PLACEHOLDER_MISSING");
    }
  });
});

test("Vorlagen für Statusmeldungen: Pflichtangaben und Rechte", async () => {
  const body = { Name: "Strom weg", Kind: "incident", Title: "Stromausfall", Severity: "major", Body: "Wir arbeiten daran." };
  await create("StatusTemplates", body);
  expect((await tech.get(`${O}/StatusTemplates?$filter=Name eq 'Strom weg'`)).body.value[0]).toMatchObject(body);
  for (const [change, target] of [[{ Kind: "x" }, "Kind"], [{ Severity: "maintenance" }, "Severity"], [{ Body: " " }, "Body"]] as const) expect((await owner.call("POST", `${O}/StatusTemplates`, { ...body, Name: "y", ...change })).body.error.details[0].target).toBe(target);
  expect((await tech.call("POST", `${O}/StatusTemplates`, { ...body, Name: "y" })).status).toBe(403);
  expect((await mara.get(`${O}/StatusTemplates`)).status).toBe(403);
});
