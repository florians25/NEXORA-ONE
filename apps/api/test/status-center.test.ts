import { execFileSync } from "node:child_process";
import dgram from "node:dgram";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { probe as measure } from "../src/modules/itsm/monitor.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

// Ersatzserver für Web, Mail und DNS auf diesem Rechner; erreichbar nur über OUTBOUND_PRIVATE_HOSTS
const I = "/api/v1/itsm", M = `${I}/monitors`, MAIN = "/api/v1/public/status/main", any = { "if-match": "*" };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
let sys: TestSystem, dir: string, webHost: string, tlsHost: string, smtp: string, imaps: string, mute: string, odd: string, dns: dgram.Socket;
let owner: TestClient, tech: TestClient, mara: TestClient, sued: TestClient, bakery: string, healthy = true;
const servers: net.Server[] = [], open = new Set<net.Socket>();
const sql = async (text: string, values: unknown[] = []): Promise<Json[]> => (await sys.owner.query(text, values)).rows;
const listen = (s: net.Server) => new Promise<string>((r) => { servers.push(s); s.on("connection", (c: net.Socket) => { open.add(c); c.on("close", () => open.delete(c)).on("error", () => undefined); }); s.listen(0, "127.0.0.1", () => { r(`127.0.0.1:${(s.address() as net.AddressInfo).port}`); }); });
const ok = async (r: Promise<{ status: number; body: Json }>, status = 200): Promise<Json> => { const x = await r; expect([x.status, x.body?.error]).toEqual([status, undefined]); return x.body; };
/** Unmittelbar statt über die Schnittstelle: Dort sind von Hand 20 Prüfungen je Minute erlaubt */
const probe = (b: { kind: string; target: string; mustContain?: string; recordType?: string; jsonPath?: string; jsonValue?: string; timeoutSeconds?: number }): Promise<Json> => measure(config(), {
  kind: b.kind, target: b.target, method: "GET", expect_status: "200-399", must_contain: b.mustContain ?? "", must_not_contain: "", timeout_seconds: b.timeoutSeconds ?? 5, record_type: b.recordType ?? "A", json_path: b.jsonPath ?? "", json_value: b.jsonValue ?? "",
} as Parameters<typeof measure>[1]).then((r) => ({ ...r, failure: r.error }));
/** Ohne Anmeldung */
const visit = async (url: string): Promise<{ status: number; body: Json }> => { const r = await sys.app.inject({ method: "GET", url }); return { status: r.statusCode, body: String(r.headers["content-type"]).includes("json") ? r.json() : r.body }; };
const due = async (id: string) => { await sql("UPDATE monitor_state SET due_at = now() WHERE monitor_id = $1", [id]); await sys.worker.drain(); return ok(tech.get(`${M}/${id}`)); };

const config = () => ({ outboundPrivateHosts: new Set([webHost, tlsHost, smtp, imaps, mute, odd]), dnsServers: [`127.0.0.1:${dns.address().port}`] }) as unknown as Parameters<typeof measure>[0];

/** Antwortet auf A mit 192.0.2.7 und auf MX mit mail.beispiel.example; „fehlt.…“ gibt es nicht */
function answer(q: Buffer): Buffer {
  const name: string[] = [];
  let at = 12;
  while (q[at]) { name.push(q.toString("latin1", at + 1, at + 1 + q[at]!)); at += q[at]! + 1; }
  const type = q.readUInt16BE(at + 1), question = q.subarray(12, at + 5), missing = name[0] === "fehlt";
  const host = Buffer.concat(["mail", "beispiel", "example"].map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)])).concat(Buffer.from([0])));
  const data = type === 1 ? Buffer.from([192, 0, 2, 7]) : type === 15 ? Buffer.concat([Buffer.from([0, 10]), host]) : null, hit = data && !missing;
  const head = Buffer.alloc(12);
  q.copy(head, 0, 0, 2); head.writeUInt16BE(missing ? 0x8183 : 0x8180, 2); head.writeUInt16BE(1, 4); head.writeUInt16BE(hit ? 1 : 0, 6);
  return Buffer.concat([head, question, ...(hit ? [Buffer.from([0xc0, 12, 0, type, 0, 1, 0, 0, 0, 60, 0, data.length]), data] : [])]);
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "nexora-center-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", join(dir, "k"), "-out", join(dir, "c"), "-days", "9", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"], { stdio: "ignore" });
  const pair = { key: readFileSync(join(dir, "k")), cert: readFileSync(join(dir, "c")) };
  tls.setDefaultCACertificates([...tls.getCACertificates(), pair.cert.toString()]);
  webHost = await listen(http.createServer((req, res) => { res.writeHead(healthy ? 200 : 503, { "content-type": "application/json" }).end(req.url === "/text" ? "kein JSON" : JSON.stringify({ status: healthy ? "ok" : "krank", checks: [{ name: "db", up: true }] })); }));
  tlsHost = await listen(tls.createServer(pair, (s) => { s.on("error", () => undefined); }));
  smtp = await listen(net.createServer((s) => { s.write("220-mail.example ESMTP\r\n220 bereit\r\n"); }));
  imaps = await listen(net.createServer((s) => { s.write("* OK IMAP4rev1 bereit\r\n"); }));
  mute = await listen(net.createServer()); odd = await listen(net.createServer((s) => { s.end("SSH-2.0-OpenSSH\r\n"); }));
  dns = dgram.createSocket("udp4");
  dns.on("message", (m, from) => { dns.send(answer(m), from.port, from.address); });
  await new Promise<void>((r) => dns.bind(0, "127.0.0.1", () => { r(); }));
  sys = await startTestSystem({ config: config() });
  [owner, tech, mara, sued] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "mara@lindental.example", "inhaber@suedwind.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient];
  bakery = (await sql("SELECT id FROM business_partner WHERE name LIKE 'Bäckerei Lindental%'"))[0].id;
  await sys.worker.drain();
});
afterAll(async () => { await sys?.stop(); dns?.close(); for (const s of open) s.destroy(); for (const s of servers) s.close(); rmSync(dir, { recursive: true, force: true }); });

describe("Weitere Prüfarten", () => {
  test("Zertifikat an einem beliebigen Port", async () => {
    const good = await probe({ kind: "tls", target: tlsHost });
    expect(good).toMatchObject({ ok: true });
    expect(Math.round((good.certExpiresAt.getTime() - Date.now()) / 86_400_000)).toBe(9);
    expect(await probe({ kind: "tls", target: webHost })).toMatchObject({ ok: false });
  });
  test("Mailserver: Begrüßung von SMTP und IMAP, falscher und stummer Dienst", async () => {
    for (const target of [smtp, imaps]) expect(await probe({ kind: "mail", target })).toMatchObject({ ok: true });
    expect(await probe({ kind: "mail", target: odd })).toMatchObject({ failure: "greeting", detail: "SSH-2.0-OpenSSH" });
    expect(await probe({ kind: "mail", target: mute, timeoutSeconds: 1 })).toMatchObject({ failure: "timeout" });
  });
  test("DNS: Eintrag vorhanden, wie erwartet, abweichend, nicht vorhanden", async () => {
    const d = { kind: "dns", target: "beispiel.example" };
    expect(await probe(d)).toMatchObject({ ok: true });
    expect(await probe({ ...d, mustContain: "192.0.2.7" })).toMatchObject({ ok: true });
    expect(await probe({ ...d, mustContain: "192.0.2.8" })).toMatchObject({ failure: "record", detail: "192.0.2.7" });
    expect(await probe({ ...d, recordType: "MX", mustContain: "Mail.Beispiel.example." })).toMatchObject({ ok: true });
    expect(await probe({ ...d, recordType: "TXT" })).toMatchObject({ failure: "dns" });
    expect(await probe({ ...d, target: "fehlt.example" })).toMatchObject({ failure: "dns" });
    for (const target of ["localhost", "127.0.0.1", "https://beispiel.example", "a b.example"]) expect([target, (await owner.call("POST", `${M}/test`, { ...d, target })).status]).toEqual([target, 422]);
  });
  test("Wert in einer JSON-Antwort", async () => {
    const j = { kind: "http", target: `http://${webHost}/` };
    expect(await probe({ ...j, jsonPath: "status", jsonValue: "ok" })).toMatchObject({ ok: true });
    expect(await probe({ ...j, jsonPath: "checks.0.up", jsonValue: "true" })).toMatchObject({ ok: true });
    expect(await probe({ ...j, jsonPath: "status", jsonValue: "gut" })).toMatchObject({ failure: "json_value", detail: "status = ok" });
    expect(await probe({ ...j, jsonPath: "status.length" })).toMatchObject({ failure: "json_missing" });
    expect(await probe({ ...j, target: `http://${webHost}/text`, jsonPath: "status" })).toMatchObject({ failure: "json_missing" });
  });
  test("Nexora selbst folgt der Betriebsüberwachung; nur mit Recht auf das Betriebsbild", async () => {
    await sql("DELETE FROM system_alert");
    expect((await owner.call("POST", M, { kind: "system", name: "x", target: "alles" })).status).toBe(422);
    const m = await ok(owner.call("POST", M, { kind: "system", name: "Sicherung", target: "backup", attempts: 1 }), 201);
    expect(await due(m.id)).toMatchObject({ state: "up" });
    await sql("INSERT INTO system_alert (tenant_id, kind, subject, detail, notified_at) SELECT tenant_id, 'backup', '', '{}', now() FROM monitor WHERE id = $1", [m.id]);
    expect(await due(m.id)).toMatchObject({ state: "down", failure: "system", detail: "backup" });
    const center = await ok(owner.get(`${I}/status-center`));
    expect(center.system.parts.find((x: Json) => x.key === "backup").state).toBe("major");
    expect(center.problems.find((x: Json) => x.monitorId === m.id)).toMatchObject({ kind: "outage", failure: "system" });
    await sql("DELETE FROM system_alert");
    await owner.call("DELETE", `${M}/${m.id}`, undefined, any);
  });
});

describe("Anwendung aufnehmen, Zustand und feste Adresse", () => {
  test("Vorschläge, Sammelanlage, Stand aus den Prüfungen, öffentliche Seite unter /status", async () => {
    expect((await owner.call("POST", `${M}/suggest`, { host: "10.0.0.1" })).status).toBe(422);
    const found = await ok(owner.call("POST", `${M}/suggest`, { host: `http://${webHost}/` }));
    expect(found.value).toMatchObject([{ kind: "http", ok: true }]);
    const names = await ok(owner.call("POST", `${M}/suggest`, { host: "www.beispiel.example" }));
    expect(names.value.map((v: Json) => [v.kind, v.target, v.ok])).toEqual([["http", "https://www.beispiel.example/", false], ["tls", "www.beispiel.example:443", false], ["dns", "www.beispiel.example", true], ["dns", "beispiel.example", true], ["mail", "mail.beispiel.example:25", false]]);

    // Ein Fehler in einer Zeile: nichts wird angelegt
    expect((await owner.call("POST", `${M}/bundle`, { service: { name: "Kaputt" }, checks: [{ kind: "tcp", name: "a", target: smtp }, { kind: "tcp", name: "b", target: "nichts" }] })).status).toBe(422);
    expect(await sql("SELECT 1 FROM status_component WHERE name = 'Kaputt'")).toEqual([]);
    const made = await ok(owner.call("POST", `${M}/bundle`, { service: { name: "Webshop", public: true }, checks: [{ kind: "http", name: "Shop: Webseite", target: `http://${webHost}/`, attempts: 1 }, { kind: "mail", name: "Shop: Mail", target: smtp, attempts: 1 }] }), 201);
    const [site, mail] = made.value.map((v: Json) => v.id as string);

    expect((await visit(MAIN)).status).toBe(404);
    const before = await ok(owner.get(`${I}/status-page`));
    expect(before).toMatchObject({ enabled: false, main: false, taken: false, address: null });
    const on = await ok(owner.call("PUT", `${I}/status-page`, { enabled: true }, { "if-match": `W/"${before.version}"` }));
    expect(on.main).toBe(true);
    expect(new URL(on.address).pathname).toBe("/status");
    // Ein zweiter Mandant bekommt die feste Adresse nicht, seine eigene aber schon
    const other = await ok(sued.get(`${I}/status-page`));
    expect(other.taken).toBe(true);
    expect((await sued.call("PUT", `${I}/status-page`, { enabled: true, main: true }, { "if-match": `W/"${other.version}"` })).body.error.code).toBe("STATUS_ADDRESS_TAKEN");
    expect(await ok(sued.call("PUT", `${I}/status-page`, { enabled: true }, { "if-match": `W/"${other.version}"` }))).toMatchObject({ main: false, address: null, url: expect.any(String) });

    await due(site); await due(mail);
    const shop = async () => { const page = await ok(visit(MAIN)); return { page, k: page.components.find((k: Json) => k.name === "Webshop") }; };
    let s = await shop();
    expect(s.page).toMatchObject({ overall: "operational", summary: { affected: 0 } });
    expect(s.k).toMatchObject({ state: "operational", checks: 2, stale: false, responseMs: expect.any(Number), own: false });
    healthy = false;
    await due(site);
    s = await shop();
    expect([s.page.overall, s.k.state, s.page.summary.affected]).toEqual(["partial", "partial", 1]);
    // Gründe, Ziele und Namen der Prüfungen bleiben intern
    // Zufällige Kennungen und Uhrzeiten können die Ziffern 503 enthalten
    expect(JSON.stringify(s.page).replace(/[0-9a-f]{8}-[0-9a-f-]{27}|\d{4}-\d\d-\d\dT[\d:.]+Z/g, "")).not.toMatch(/503|127\.0\.0\.1|Shop: /);
    const badge = await visit(`${MAIN}/badge.svg`);
    expect([badge.status, String(badge.body)]).toEqual([200, expect.stringContaining("Teilausfall")]);

    // Abgeschaltet folgt der Dienst nur noch den Meldungen
    const component = await ok(owner.get(`/odata/v4/StatusComponents(${made.componentId})`));
    await ok(owner.call("PATCH", `/odata/v4/StatusComponents(${made.componentId})`, { Live: false }, { "if-match": component["@odata.etag"] }));
    expect((await shop()).k.state).toBe("operational");
    await sql("UPDATE status_component SET live = true WHERE id = $1", [made.componentId]);
    // Bleibt die Messung aus, heißt das „veraltet“
    healthy = true; await due(site);
    await sql("UPDATE monitor_state SET checked_at = now() - interval '1 hour' WHERE monitor_id = ANY($1)", [[site, mail]]);
    expect((await shop()).k).toMatchObject({ stale: true, state: "operational" });
    const center = await ok(tech.get(`${I}/status-center`));
    expect(center.totals.late).toBeGreaterThanOrEqual(2);
    expect(center.problems.filter((x: Json) => x.kind === "late").map((x: Json) => x.monitorId)).toEqual(expect.arrayContaining([site, mail]));
    expect(center.log[0]).toMatchObject({ kind: "up", monitorId: site });
    expect(center.system).toBeNull();

    // Alles auf einmal prüfen
    expect((await ok(owner.call("POST", `${M}/check`), 202)).count).toBeGreaterThanOrEqual(2);
    await sys.worker.drain();
    expect((await shop()).k.stale).toBe(false);
  });
  test("Kunden und fremde Mandanten sehen die Zentrale nicht; eigene Dienste sind gekennzeichnet", async () => {
    expect((await mara.get(`${I}/status-center`)).status).toBe(403);
    expect((await mara.call("POST", `${M}/check`)).status).toBe(403);
    expect((await ok(sued.get(`${I}/status-center`))).problems).toEqual([]);
    await ok(owner.call("POST", `${M}/bundle`, { service: { name: "Kassen der Bäckerei", public: true }, partnerId: bakery, openTicket: true, checks: [{ kind: "tcp", name: "Kasse", target: smtp }] }), 201);
    const mine = (await ok(mara.get("/api/v1/portal/status"))).components;
    expect(mine.find((k: Json) => k.name === "Kassen der Bäckerei").own).toBe(true);
    expect((await ok(visit(MAIN))).components.map((k: Json) => k.name)).not.toContain("Kassen der Bäckerei");
    expect((await ok(tech.get(`${I}/status-center`))).customers.find((x: Json) => x.id === bakery)).toMatchObject({ checks: 1 });
  });
});
