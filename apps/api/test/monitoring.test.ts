import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http, { type Server } from "node:http";
import https from "node:https";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { parseOutboundUrl, parseTcpTarget } from "../src/outbound.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

// Ersatzserver auf diesem Rechner; er ist nur erreichbar, weil OUTBOUND_PRIVATE_HOSTS ihn freigibt
const I = "/api/v1/itsm", M = `${I}/monitors`, O = "/odata/v4", any = { "if-match": "*" };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
let sys: TestSystem, web: Server, secure: https.Server, untrusted: https.Server, dir: string, base: string, tcpHost: string, closedHost: string;
let owner: TestClient, tech: TestClient, mara: TestClient, sued: TestClient, bakery: string, office: string;
let healthy = true;
const hits: string[] = [];

const listen = (s: net.Server) => new Promise<string>((r) => { s.listen(0, "127.0.0.1", () => { r(`127.0.0.1:${(s.address() as net.AddressInfo).port}`); }); });
const sql = async (text: string, values: unknown[] = []): Promise<Json[]> => (await sys.owner.query(text, values)).rows;
const create = async (body: object): Promise<Json> => { const r = await owner.call("POST", M, body); expect([r.status, r.body?.error]).toEqual([201, undefined]); return r.body; };
const get = async (id: string): Promise<Json> => (await tech.get(`${M}/${id}`)).body;
/** Macht eine Prüfung fällig und lässt den Hintergrunddienst laufen */
const due = async (id: string) => { await sql("UPDATE monitor_state SET due_at = now() WHERE monitor_id = $1", [id]); await sys.worker.drain(); return get(id); };
/** Verschiebt die letzte Prüfung (und den Beginn einer Fehlerreihe) in die Vergangenheit */
const age = async (id: string, seconds: number) => {
  await sql("UPDATE monitor_sample SET at = at - make_interval(secs => $2) WHERE monitor_id = $1", [id, seconds]);
  await sql("UPDATE monitor_state SET checked_at = checked_at - make_interval(secs => $2), failing_since = failing_since - make_interval(secs => $2) WHERE monitor_id = $1", [id, seconds]);
};
const probe = async (body: object): Promise<Json> => { const r = await owner.call("POST", `${M}/test`, body); expect([r.status, r.body?.error?.code]).toEqual([200, undefined]); return r.body; };
const component = async (body: object): Promise<string> => { const r = await owner.call("POST", `${O}/StatusComponents`, body); expect(r.status).toBe(201); return r.body.ID as string; };
const issues = async (client: TestClient, body: object) => { const r = await client.call("POST", M, body); return [r.status, ...(r.body.error.details ?? []).map((d: Json) => `${d.target}:${d.code}`)]; };
const stop = async (id: string) => { await owner.call("DELETE", `${M}/${id}`, undefined, any); };

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "nexora-tls-"));
  const cert = (name: string, days: number) => {
    execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", join(dir, `${name}.key`), "-out", join(dir, `${name}.crt`), "-days", String(days), "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], { stdio: "ignore" });
    return { key: readFileSync(join(dir, `${name}.key`)), cert: readFileSync(join(dir, `${name}.crt`)) };
  };
  const good = cert("good", 5);
  tls.setDefaultCACertificates([...tls.getCACertificates(), good.cert.toString()]);
  web = http.createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    const go = (location: string) => { res.writeHead(302, { location }).end(); };
    if (req.url === "/app") { res.writeHead(healthy ? 200 : 503).end("Alles in Ordnung"); return; }
    if (req.url === "/slow") { setTimeout(() => res.end("spät"), 200); return; }
    if (req.url === "/hang") return;
    if (req.url === "/forward") { go("/app"); return; }
    if (req.url === "/loop") { go("/loop"); return; }
    if (req.url === "/inside") { go("http://169.254.169.254/latest/meta-data"); return; }
    if (req.url === "/file") { go("file:///etc/passwd"); return; }
    if (req.url === "/endless") { const more = () => { if (!res.destroyed) res.write("x".repeat(65_536), () => setImmediate(more)); }; more(); return; }
    res.writeHead(404).end();
  });
  const tcp = net.createServer((s) => s.end()), closed = net.createServer();
  secure = https.createServer(good, (_req, res) => res.end("ok"));
  untrusted = https.createServer(cert("other", 5), (_req, res) => res.end("ok"));
  const [webHost, secureHost, otherHost] = [await listen(web), await listen(secure), await listen(untrusted)];
  tcpHost = await listen(tcp); closedHost = await listen(closed); closed.close(); tcp.unref();
  base = `http://${webHost}`;
  sys = await startTestSystem({ config: { outboundPrivateHosts: new Set([webHost, secureHost, otherHost, tcpHost, closedHost]) } });
  [owner, tech, mara, sued] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "mara@lindental.example", "inhaber@suedwind.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient];
  [bakery, office] = (await sql("SELECT id FROM business_partner WHERE name LIKE 'Bäckerei Lindental%' OR name LIKE '%Voss%' ORDER BY name")).map((r) => r.id as string) as [string, string];
  await sys.worker.drain();
});
afterAll(async () => { await sys?.stop(); for (const s of [web, secure, untrusted]) { s?.closeAllConnections(); s?.close(); } rmSync(dir, { recursive: true, force: true }); });

describe("Einzelne Prüfung", () => {
  test("Webseite: erreichbar, Statuscode, Suchwort, Zeitgrenze, Weiterleitung", async () => {
    const http = { kind: "http" };
    expect(await probe({ ...http, target: `${base}/app` })).toMatchObject({ ok: true, failure: "", responseMs: expect.any(Number) });
    expect(await probe({ ...http, target: `${base}/nichts` })).toMatchObject({ ok: false, failure: "status", detail: "404", responseMs: null });
    expect(await probe({ ...http, target: `${base}/nichts`, expectStatus: "200-299, 404" })).toMatchObject({ ok: true });
    expect(await probe({ ...http, target: `${base}/app`, mustContain: "in Ordnung" })).toMatchObject({ ok: true });
    expect(await probe({ ...http, target: `${base}/app`, mustContain: "Willkommen" })).toMatchObject({ failure: "text_missing" });
    expect(await probe({ ...http, target: `${base}/app`, mustNotContain: "Ordnung" })).toMatchObject({ failure: "text_found" });
    expect(await probe({ ...http, target: `${base}/hang`, timeoutSeconds: 1 })).toMatchObject({ failure: "timeout" });
    expect(await probe({ ...http, target: `${base}/app`, method: "HEAD" })).toMatchObject({ ok: true });
    expect(hits.at(-1)).toBe("HEAD /app");
    expect(await probe({ ...http, target: `${base}/forward`, mustContain: "Ordnung" })).toMatchObject({ ok: true });
    // Ausdrücklich genannt ist die Weiterleitung selbst gemeint
    expect(await probe({ ...http, target: `${base}/inside`, expectStatus: "302" })).toMatchObject({ ok: true });
    hits.length = 0;
    expect(await probe({ ...http, target: `${base}/loop` })).toMatchObject({ failure: "redirects" });
    expect(hits).toHaveLength(4);
    // Endlose Antwort: gelesen wird nur der Anfang
    expect(await probe({ ...http, target: `${base}/endless`, mustContain: "nie" })).toMatchObject({ failure: "text_missing" });
    expect(await probe({ ...http, target: `http://${closedHost}/` })).toMatchObject({ failure: "refused" });
  });
  test("Zertifikat: gültig mit Ablaufdatum, nicht vertrauenswürdig", async () => {
    const at = (s: https.Server) => `https://127.0.0.1:${(s.address() as net.AddressInfo).port}/`;
    const good = await probe({ kind: "http", target: at(secure) });
    expect(good).toMatchObject({ ok: true });
    expect(Math.round((Date.parse(good.certExpiresAt) - Date.now()) / 86_400_000)).toBe(5);
    expect(await probe({ kind: "http", target: at(untrusted) })).toMatchObject({ ok: false, failure: "cert_untrusted" });
    const m = await create({ kind: "http", name: "Läuft bald ab", target: at(secure) });
    await due(m.id); await due(m.id);
    expect((await get(m.id)).certExpiresAt).toBe(good.certExpiresAt);
    expect(await sql("SELECT data->>'state' AS state FROM notification n JOIN app_user u ON u.id = n.user_id WHERE event = 'itsm_monitor' AND data->>'id' = $1 AND u.email = 'technik@nordlicht.example'", [m.id])).toEqual([{ state: "cert" }]);
    await stop(m.id);
  });
  test("Verbindung zu einem Port", async () => {
    expect(await probe({ kind: "tcp", target: tcpHost })).toMatchObject({ ok: true });
    expect(await probe({ kind: "tcp", target: closedHost })).toMatchObject({ ok: false, failure: "refused" });
  });
  test("Gesperrte Netze bleiben gesperrt, auch hinter Weiterleitungen und Namen", async () => {
    for (const path of ["/inside", "/file"]) expect([path, (await probe({ kind: "http", target: base + path })).failure]).toEqual([path, "blocked"]);
    for (const target of ["http://127.0.0.1:1/", "http://10.0.0.1/", "https://[::1]/", "http://localhost/", "http://169.254.169.254/", "ftp://example.com/", "https://user:pass@example.com/", "http://0x7f000001/", "kein Ziel"])
      expect([target, await issues(owner, { kind: "http", name: "x", target })]).toEqual([target, [422, "target:MONITOR_TARGET"]]);
    for (const target of ["127.0.0.1:22", "[::1]:22", "localhost:22", "example.com", "example.com:0", "example.com:99999", "https://example.com:443"])
      expect([target, await issues(owner, { kind: "tcp", name: "x", target })]).toEqual([target, [422, "target:MONITOR_TARGET"]]);
    // Ein öffentlicher Name, der auf das eigene Netz zeigt, scheitert erst beim Abruf (localhost.localdomain steht in /etc/hosts oder löst nicht auf)
    expect(["blocked", "dns"]).toContain((await probe({ kind: "http", target: "http://localhost.localdomain/" })).failure);
    // Nur die Überwachung darf http nach außen, alle übrigen Aufrufe weiterhin nicht
    expect([parseOutboundUrl("http://example.com/", {}), parseOutboundUrl("http://example.com/", {}, true)?.href]).toEqual([null, "http://example.com/"]);
    expect(parseTcpTarget("example.com:25", {})).toMatchObject({ host: "example.com", port: 25, exempt: false });
  });
});

describe("Einrichten", () => {
  test("Pflichtangaben, Grenzen, ETag und Rechte", async () => {
    expect(await issues(owner, { kind: "http", name: " ", target: "", openTicket: true, publish: true })).toEqual([422, "name:REQUIRED", "target:REQUIRED", "partnerId:REQUIRED", "componentId:REQUIRED"]);
    expect(await issues(owner, { kind: "http", name: "x", target: `${base}/app`, expectStatus: "2xx" })).toEqual([422, "expectStatus:MONITOR_STATUS_CODES"]);
    expect(await issues(owner, { kind: "http", name: "x", target: `${base}/app`, method: "HEAD", mustContain: "a" })).toEqual([422, "method:MONITOR_HEAD_TEXT"]);
    expect(await issues(owner, { kind: "http", name: "x", target: `${base}/app`, intervalSeconds: 7200 })).toEqual([422, "intervalSeconds:INVALID_VALUE"]);
    const voss = await component({ Name: "Nur Kanzlei", PartnerID: office });
    expect(await issues(owner, { kind: "http", name: "x", target: `${base}/app`, partnerId: bakery, componentId: voss })).toEqual([422, "componentId:REFERENCE_INVALID"]);

    const m = await create({ kind: "http", name: "Kassenserver", target: `${base}/app` });
    expect(m).toMatchObject({ state: "pending", version: 1, attempts: 2, expectStatus: "200-399", certDays: 14, uptimeMonth: null });
    expect((await owner.call("POST", M, { kind: "http", name: "kassenserver ", target: `${base}/app` })).body.error.code).toBe("DUPLICATE");
    const change = { name: "Kassenserver", target: `${base}/app`, intervalSeconds: 300 };
    expect((await owner.call("PUT", `${M}/${m.id}`, change)).status).toBe(428);
    expect((await owner.call("PUT", `${M}/${m.id}`, change, { "if-match": 'W/"9"' })).status).toBe(412);
    expect((await owner.call("PUT", `${M}/${m.id}`, change, { "if-match": 'W/"1"' })).body).toMatchObject({ version: 2, intervalSeconds: 300 });
    expect((await owner.call("DELETE", `${M}/${m.id}`)).status).toBe(428);
    // Sehen darf das Team, einrichten nur die Verwaltung, Kunden und andere Mandanten nichts
    expect((await tech.get(M)).body.value.some((x: Json) => x.id === m.id)).toBe(true);
    for (const [method, url, body] of [["POST", M, change], ["PUT", `${M}/${m.id}`, change], ["DELETE", `${M}/${m.id}`, undefined], ["POST", `${M}/${m.id}/check`, undefined], ["POST", `${M}/test`, { kind: "http", target: base }]] as const) {
      expect([method, url, (await tech.call(method, url, body, any)).status]).toEqual([method, url, 403]);
      expect([method, url, (await mara.call(method, url, body, any)).status]).toEqual([method, url, 403]);
    }
    for (const url of [M, `${M}/${m.id}`]) expect((await mara.get(url)).status).toBe(403);
    expect((await sued.get(M)).body.value.map((x: Json) => x.id)).not.toContain(m.id);
    for (const [method, url, body] of [["GET", "", undefined], ["PUT", "", change], ["DELETE", "", undefined], ["POST", "/check", undefined], ["POST", "/token", undefined]] as const) expect((await sued.call(method, `${M}/${m.id}${url}`, body, any)).status).toBe(404);
    expect((await owner.call("DELETE", `${M}/${m.id}`, undefined, { "if-match": 'W/"2"' })).status).toBe(204);
    expect((await owner.get(`${M}/${m.id}`)).status).toBe(404);
    // Einrichtung steht im Protokoll, das Geheimnis eines Lebenszeichens nie
    expect(await sql("SELECT action FROM audit_event WHERE entity = 'monitor' AND entity_id = $1 ORDER BY action", [m.id])).toEqual([{ action: "delete" }, { action: "insert" }, { action: "update" }]);
  });
  test("höchstens 200 aktive je Mandant", async () => {
    const tenant = (await sql("SELECT tenant_id FROM business_partner WHERE id = $1", [bakery]))[0].tenant_id;
    await sql("INSERT INTO monitor (tenant_id, name, kind, target) SELECT $1, 'Masse ' || g, 'tcp', 'x.example:1' FROM generate_series(1, 200) g", [tenant]);
    expect((await owner.call("POST", M, { kind: "tcp", name: "zu viel", target: tcpHost })).body.error.code).toBe("MONITOR_LIMIT");
    const paused = await create({ kind: "tcp", name: "zu viel", target: tcpHost, active: false });
    expect((await owner.call("PUT", `${M}/${paused.id}`, { name: "zu viel", target: tcpHost, active: true }, any)).body.error.code).toBe("MONITOR_LIMIT");
    expect((await owner.call("POST", `${M}/${paused.id}/check`)).body.error.code).toBe("MONITOR_PAUSED");
    await sql("DELETE FROM monitor WHERE name LIKE 'Masse %'");
    await stop(paused.id);
  });
});

describe("Ausfall und Erholung", () => {
  test("erst nach mehreren Fehlversuchen: Hinweis, Ticket und Statusmeldung entstehen und schließen sich wieder", async () => {
    const service = await component({ Name: "Bestellseite", Public: true });
    const m = await create({ kind: "http", name: "Bestellseite Bäckerei", target: `${base}/app`, partnerId: bakery, componentId: service, openTicket: true, publish: true });
    expect(await due(m.id)).toMatchObject({ state: "up", failures: 0, outages: [] });
    await age(m.id, 60);
    healthy = false;
    // Einmal ist keinmal
    expect(await due(m.id)).toMatchObject({ state: "up", failures: 1, failure: "status", detail: "503", outages: [], uptimeDay: 100 });
    await age(m.id, 60);
    const down = await due(m.id);
    expect(down).toMatchObject({ state: "down", ticketNumber: expect.any(String), eventTitle: "Störung: Bestellseite", outages: [{ endedAt: null, failure: "status", detail: "503" }] });
    // Ausfallzeit zählt ab dem ersten Fehlversuch: 60 von 120 Sekunden
    expect(down.uptimeDay).toBeGreaterThan(48); expect(down.uptimeDay).toBeLessThan(52);
    expect(Math.abs(down.uptimeDay - down.uptimeMonth)).toBeLessThan(1);
    expect(down.days.at(-1).percent).toBe(down.uptimeMonth);
    expect(down.days).toHaveLength(90);
    const [ticket] = await sql("SELECT * FROM task WHERE id = $1", [down.ticketId]);
    expect(ticket).toMatchObject({ partner_id: bakery, title: "Ausfall: Bestellseite Bäckerei", status: "new" });
    // Der Kunde sieht das Ticket, aber weder Ziel noch Grund
    const seen = JSON.stringify((await mara.get(`${O}/Tickets(${down.ticketId})?$expand=Messages`)).body);
    expect(seen).toContain("Bestellseite Bäckerei"); expect(seen).not.toContain("127.0.0.1"); expect(seen).not.toContain("Statuscode");
    expect(await sql("SELECT visibility, body FROM task_message WHERE task_id = $1", [down.ticketId])).toEqual([{ visibility: "internal", body: `Grund: unerwarteter Statuscode (503)\nZiel: ${base}/app` }]);
    expect((await sql("SELECT state, published, general, public FROM status_event WHERE id = $1", [down.eventId]))[0]).toEqual({ state: "investigating", published: true, general: true, public: true });
    const notices = () => sql("SELECT data->>'state' AS state FROM notification n JOIN app_user u ON u.id = n.user_id WHERE event = 'itsm_monitor' AND data->>'id' = $1 AND u.email = 'technik@nordlicht.example' ORDER BY n.created_at", [m.id]);
    expect(await notices()).toEqual([{ state: "down" }]);
    // Weitere Fehlversuche ändern nichts mehr
    await age(m.id, 60);
    expect((await due(m.id)).outages).toHaveLength(1);
    expect(await notices()).toHaveLength(1);

    healthy = true;
    await age(m.id, 60);
    const up = await due(m.id);
    expect(up).toMatchObject({ state: "up", ticketId: null, eventId: null, outages: [{ endedAt: expect.any(String), ticketId: down.ticketId, eventId: down.eventId }] });
    expect((await sql("SELECT status, resolution FROM task WHERE id = $1", [down.ticketId]))[0]).toEqual({ status: "resolved", resolution: "Überwachung meldet: „Bestellseite Bäckerei“ ist wieder erreichbar." });
    expect(await sql("SELECT state FROM status_event_update WHERE event_id = $1 ORDER BY seq", [down.eventId])).toEqual([{ state: "investigating" }, { state: "resolved" }]);
    expect(await notices()).toEqual([{ state: "down" }, { state: "up" }]);

    // Rückfall binnen einer Stunde: dasselbe Ticket. Kümmert sich jemand, bleibt es offen
    healthy = false;
    await due(m.id); const again = await due(m.id);
    expect(again.ticketId).toBe(down.ticketId);
    expect((await sql("SELECT status FROM task WHERE id = $1", [down.ticketId]))[0].status).toBe("in_progress");
    await sql("UPDATE task SET assignee_id = (SELECT id FROM app_user WHERE email = 'technik@nordlicht.example') WHERE id = $1", [down.ticketId]);
    healthy = true;
    await due(m.id);
    expect((await sql("SELECT status FROM task WHERE id = $1", [down.ticketId]))[0].status).toBe("in_progress");
    expect((await sql("SELECT body FROM task_message WHERE task_id = $1 ORDER BY created_at DESC LIMIT 1", [down.ticketId]))[0].body).toContain("wieder erreichbar");
    await stop(m.id);
  });

  test("gesperrter Kunde: kein Ticket, der Ausfall bleibt mit Grund festgehalten", async () => {
    await sql("UPDATE business_partner SET status = 'blocked' WHERE id = $1", [office]);
    const m = await create({ kind: "tcp", name: "Kanzlei", target: closedHost, partnerId: office, openTicket: true, attempts: 1 });
    expect(await due(m.id)).toMatchObject({ state: "down", ticketId: null, ticketProblem: "PARTNER_BLOCKED", outages: [{ failure: "refused" }] });
    await sql("UPDATE business_partner SET status = 'active' WHERE id = $1", [office]);
    // Pausieren behauptet nicht, dass die Störung vorbei ist
    expect((await owner.call("PUT", `${M}/${m.id}`, { name: "Kanzlei", target: closedHost, active: false }, any)).body).toMatchObject({ state: "paused", downSince: null });
    await stop(m.id);
  });

  test("Dienst eines Kunden: Meldung nur für ihn, nie öffentlich; zwei Prüfungen teilen sich eine Meldung", async () => {
    const service = await component({ Name: "Filialnetz", PartnerID: bakery });
    const [a, b] = [await create({ kind: "tcp", name: "Filiale 1", target: closedHost, componentId: service, publish: true, attempts: 1 }), await create({ kind: "http", name: "Filiale 2", target: `${base}/app`, componentId: service, publish: true, attempts: 1 })];
    healthy = false;
    const [x, y] = [await due(a.id), await due(b.id)];
    expect(x.eventId).toBeTruthy(); expect(y.eventId).toBe(x.eventId);
    expect((await sql("SELECT published, general, public FROM status_event WHERE id = $1", [x.eventId]))[0]).toEqual({ published: true, general: false, public: false });
    expect((await mara.get("/api/v1/portal/status")).body.events.map((e: Json) => e.title)).toContain("Störung: Filialnetz");
    expect((await (await sys.login("h.voss@voss-partner.example")).get("/api/v1/portal/status")).body.events.map((e: Json) => e.title)).not.toContain("Störung: Filialnetz");
    healthy = true;
    await due(b.id);
    expect((await sql("SELECT state FROM status_event WHERE id = $1", [x.eventId]))[0].state).toBe("investigating");
    await owner.call("PUT", `${M}/${a.id}`, { name: "Filiale 1", target: tcpHost, componentId: service, publish: true, attempts: 1 }, any);
    await due(a.id);
    expect((await sql("SELECT state FROM status_event WHERE id = $1", [x.eventId]))[0].state).toBe("resolved");
    await stop(a.id); await stop(b.id);
  });

  test("Wartung: kein Alarm und keine Ausfallzeit; danach zählt es von vorn", async () => {
    const service = await component({ Name: "Wartungsdienst" });
    const m = await create({ kind: "http", name: "Wartungsprobe", target: `${base}/app`, componentId: service });
    await due(m.id);
    const event = (await tech.call("POST", `${I}/status-events`, { kind: "maintenance", title: "Umbau", body: "Umbau", state: "in_progress", startsAt: new Date(Date.now() - 60_000).toISOString(), endsAt: new Date(Date.now() + 60_000).toISOString(), componentIds: [service] })).body.id as string;
    healthy = false;
    for (let i = 0; i < 3; i++) { await age(m.id, 60); expect(await due(m.id)).toMatchObject({ state: "maintenance", failures: 0, outages: [], uptimeMonth: null }); }
    await tech.call("POST", `${I}/status-events/${event}/updates`, { state: "completed", body: "fertig" });
    await age(m.id, 60);
    expect(await due(m.id)).toMatchObject({ state: "pending", failures: 1, outages: [] });
    expect(await due(m.id)).toMatchObject({ state: "down" });
    healthy = true;
    await stop(m.id);
  });

  test("war Nexora selbst aus, entsteht kein Fehlalarm und die Lücke zählt nicht", async () => {
    const m = await create({ kind: "http", name: "Lückenprobe", target: `${base}/app` });
    await due(m.id);
    healthy = false;
    await due(m.id);
    await age(m.id, 7200);
    expect(await due(m.id)).toMatchObject({ failures: 1, outages: [] });
    healthy = true;
    await due(m.id);
    expect((await sql("SELECT measured_seconds::float8 AS measured FROM monitor_day WHERE monitor_id = $1", [m.id]))[0].measured).toBeLessThan(60);
    await stop(m.id);
  });

  test("langsam ist kein Ausfall", async () => {
    const m = await create({ kind: "http", name: "Langsam", target: `${base}/slow`, slowMs: 100, mustContain: "spät" });
    expect(await due(m.id)).toMatchObject({ state: "slow", outages: [] });
    await stop(m.id);
  });

  test("Tageswerte teilen sich an Mitternacht deutscher Zeit; mehrere Prozesse prüfen nicht doppelt", async () => {
    const m = await create({ kind: "http", name: "Tageswechsel", target: `${base}/app` });
    const tenant = (await sql("SELECT tenant_id FROM monitor WHERE id = $1", [m.id]))[0].tenant_id;
    await sys.db.asPrincipal({ tenantId: tenant, userId: "", membershipId: "", partnerId: null, permissions: new Set() }, (c) => c.query("SELECT monitor_count($1, '2026-03-28T22:59:00Z', '2026-03-28T23:02:00Z', true, true)", [m.id]));
    expect(await sql("SELECT day::text, down_seconds::int AS down FROM monitor_day WHERE monitor_id = $1 ORDER BY day", [m.id])).toEqual([{ day: "2026-03-28", down: 60 }, { day: "2026-03-29", down: 120 }]);
    await sql("UPDATE monitor_state SET due_at = now() WHERE monitor_id = $1", [m.id]);
    hits.length = 0;
    await Promise.all([sys.worker.drain(), sys.worker.drain()]);
    expect(hits).toEqual(["GET /app"]);
    await stop(m.id);
  });
});

describe("Lebenszeichen", () => {
  const send = (url: string, method: "GET" | "POST" = "GET") => sys.app.inject({ method, url: new URL(url).pathname, ...(method === "POST" ? { payload: "a=1", headers: { "content-type": "application/x-www-form-urlencoded" } } : {}) });
  test("Ausbleiben ist der Ausfall, eine Meldung beendet ihn; das Geheimnis steht nirgends", async () => {
    const m = await create({ kind: "heartbeat", name: "Sicherung", intervalSeconds: 60, graceSeconds: 60 });
    expect(m.url).toMatch(/\/api\/v1\/public\/heartbeat\/[\w-]{43}$/);
    const secret = m.url.split("/").pop() as string;
    expect(JSON.stringify([await get(m.id), await sql("SELECT * FROM monitor"), await sql("SELECT changes FROM audit_event WHERE entity = 'monitor'")])).not.toContain(secret);
    // Vor der ersten Meldung wird nur gewartet
    await age(m.id, 600);
    expect(await due(m.id)).toMatchObject({ state: "pending", outages: [] });
    expect([(await send(m.url)).json(), (await send(m.url, "POST")).statusCode]).toEqual([{ ok: true }, 200]);
    expect(await get(m.id)).toMatchObject({ state: "up", beatAt: expect.any(String) });
    // 130 Sekunden still, wir haben die ganze Zeit zugehört
    const silence = () => sql("UPDATE monitor_state SET beat_at = now() - interval '130 seconds', listening_since = now() - interval '1 hour' WHERE monitor_id = $1", [m.id]);
    await silence();
    const down = await due(m.id);
    expect(down).toMatchObject({ state: "down", failure: "missed" });
    expect(Math.round((Date.now() - Date.parse(down.downSince)) / 1000)).toBeLessThanOrEqual(15);
    await send(m.url);
    expect(await get(m.id)).toMatchObject({ state: "up", downSince: null });
    // Wir selbst waren aus: Die Frist beginnt neu, statt zu spät zu melden
    await silence(); await age(m.id, 600);
    expect(await due(m.id)).toMatchObject({ state: "up", outages: [{ endedAt: expect.any(String) }] });

    const renewed = (await owner.call("POST", `${M}/${m.id}/token`, undefined, any)).body.url as string;
    expect([(await send(m.url)).json().error.code, (await send(renewed)).statusCode]).toEqual(["LINK_INVALID", 200]);
    await owner.call("PUT", `${M}/${m.id}`, { name: "Sicherung", active: false }, any);
    expect((await send(renewed)).statusCode).toBe(404);
    await stop(m.id);
  });
});

test("Öffentliche und Kunden-Statusseite: Verfügbarkeit ja, Ziel, Grund, Prüfung und Kunde nie", async () => {
  const service = await component({ Name: "Webshop offen", Public: true });
  const m = await create({ kind: "http", name: "GEHEIM-Prüfung", target: `${base}/app?schluessel=GEHEIM`, partnerId: bakery, componentId: service, publish: true, attempts: 1, mustContain: "GEHEIM-Wort" });
  await due(m.id); await age(m.id, 60); await due(m.id);
  const page = (await owner.get(`${I}/status-page`)).body, on = (await owner.call("PUT", `${I}/status-page`, { enabled: true }, { "if-match": `W/"${page.version}"` })).body;
  const res = await sys.app.inject({ method: "GET", url: `/api/v1/public/status/${on.url.split("/").pop()}` }), shown = res.json().components.find((k: Json) => k.name === "Webshop offen");
  expect(shown).toMatchObject({ state: "major", uptime: { percent: expect.any(Number) } });
  expect(shown.uptime.days).toHaveLength(90);
  expect(shown.uptime.days.at(0)).toEqual({ day: expect.stringMatching(/^\d{4}-\d\d-\d\d$/), percent: null });
  expect(shown.uptime.days.at(-1).percent).toBe(shown.uptime.percent);
  expect(Object.keys(shown).sort()).toEqual(["checkedAt", "checks", "description", "group", "id", "name", "own", "responseMs", "stale", "state", "uptime"]);
  const portal = await mara.get("/api/v1/portal/status");
  expect(portal.body.components.find((k: Json) => k.name === "Webshop offen").uptime).toEqual(shown.uptime);
  for (const text of [res.body, JSON.stringify(portal.body)]) for (const secret of ["GEHEIM", "127.0.0.1", "text_missing", m.id, bakery]) expect(text).not.toContain(secret);
  await stop(m.id);
  // Ohne Prüfung keine Leiste
  expect((await mara.get("/api/v1/portal/status")).body.components.find((k: Json) => k.name === "Webshop offen").uptime).toBeNull();
});

test("Demodaten rufen nichts ab: alle Prüfungen sind pausiert, Verlauf ist vorhanden", async () => {
  const seeded = (await tech.get(M)).body.value as Json[];
  expect(seeded.map((s) => [s.name, s.state])).toEqual([["Fernwartung", "paused"], ["Nächtliche Datensicherung", "paused"], ["Webmail", "paused"]]);
  expect(seeded.every((s) => s.uptimeQuarter > 99 && s.uptimeQuarter < 100)).toBe(true);
});
