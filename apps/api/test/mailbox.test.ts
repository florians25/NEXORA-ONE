import { createHash } from "node:crypto";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo, Server } from "node:net";
import { SMTPServer } from "smtp-server";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { endpointsOf, mailAccess, type ProviderEndpoints } from "../src/modules/communication/oauth.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

/* Alles läuft gegen Ersatzserver auf diesem Rechner; mit echten Diensten von Microsoft oder Google spricht kein Test. */

const O = "/odata/v4", C = "/api/v1/communication", ACCOUNT = "service@nordlicht.example", CLIENT = "client-kennung", SECRET = "client-geheimnis-7f3a";
const portOf = (server: { address(): unknown }) => (server.address() as AddressInfo).port;
const listen = (server: http.Server | Server) => new Promise<void>((done) => { server.listen(0, "127.0.0.1", () => done()); });

// ── Ersatz für den Autorisierungsserver ──
const authority = {
  codes: new Map<string, string>(), refresh: "", access: "", issued: 0, requests: [] as URLSearchParams[], revoked: [] as string[],
  scope: "", secret: SECRET, rotate: true, withRefresh: true, delay: 0, seconds: 3600, fail: null as null | { status: number; body: string },
};
const idp = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c: Buffer) => chunks.push(c)).on("end", () => void (async () => {
    const form = new URLSearchParams(Buffer.concat(chunks).toString());
    const answer = (status: number, body: object | string) => { res.writeHead(status, { "content-type": "application/json" }); res.end(typeof body === "string" ? body : JSON.stringify(body)); };
    if (req.url === "/revoke") { authority.revoked.push(form.get("token")!); answer(200, {}); return; }
    authority.requests.push(form);
    if (authority.delay) await new Promise((done) => { setTimeout(done, authority.delay); });
    if (authority.fail) { answer(authority.fail.status, authority.fail.body); return; }
    if (form.get("client_id") !== CLIENT || form.get("client_secret") !== authority.secret) { answer(401, { error: "invalid_client", error_description: `geheim ${form.get("client_secret")}` }); return; }
    if (form.get("grant_type") === "authorization_code") {
      const challenge = authority.codes.get(form.get("code")!);
      authority.codes.delete(form.get("code")!);
      if (!challenge || createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") !== challenge) { answer(400, { error: "invalid_grant" }); return; }
    } else if (form.get("refresh_token") !== authority.refresh) { answer(400, { error: "invalid_grant", error_description: "abgelaufen" }); return; }
    const n = ++authority.issued;
    authority.access = `zugriff-${n}`;
    if (authority.rotate || !authority.refresh) authority.refresh = `erneuerung-${n}`;
    answer(200, { access_token: authority.access, token_type: "Bearer", expires_in: authority.seconds, scope: authority.scope, ...(authority.withRefresh ? { refresh_token: authority.refresh } : {}) });
  })());
});

// ── Ersatz für SMTP und IMAP: nehmen nur das gerade gültige Zugriffstoken an ──
const sent: { to: string[]; raw: string }[] = [];
const smtp = new SMTPServer({
  authOptional: false, allowInsecureAuth: true, disabledCommands: ["STARTTLS"], authMethods: ["XOAUTH2", "PLAIN"],
  onAuth: (auth, _s, done) => (auth.method === "XOAUTH2" && auth.username === ACCOUNT && auth.accessToken === authority.access ? done(null, { user: ACCOUNT }) : done(null, { data: { status: "401", schemes: "bearer" } } as never)),
  onData(stream, session, done) {
    const parts: Buffer[] = [];
    stream.on("data", (d: Buffer) => parts.push(d)).on("end", () => { sent.push({ to: session.envelope.rcptTo.map((r) => r.address), raw: Buffer.concat(parts).toString("utf8") }); done(); });
  },
});
interface Imap { server: Server; appendMessage(folder: string, flags: string[], date: string | false, raw: string): unknown; users: Record<string, { password: string; xoauth2?: { accessToken: string; sessionTimeout: number } }> }
const hoodiecrow = createRequire(import.meta.url)("hoodiecrow-imap") as (options: object) => Imap & { listen(port: number, host: string, done: () => void): void; close(done: () => void): void };
const imap = hoodiecrow({ plugins: ["SASL-IR", "XOAUTH2", "UIDPLUS"], storage: { INBOX: { messages: [] } }, users: { [ACCOUNT]: { password: "ungenutzt", xoauth2: { accessToken: "", sessionTimeout: 3_600_000 } } } });

let sys: TestSystem, nord: TestClient, sued: TestClient, tech: TestClient, mara: TestClient, books: TestClient, tenantId: string, bakery: string;
const endpoints = { scopes: ["https://mail.google.com/"], extra: { access_type: "offline", prompt: "consent" } } as unknown as ProviderEndpoints;
beforeAll(async () => {
  await listen(idp);
  await new Promise<void>((done) => { smtp.listen(0, "127.0.0.1", done); });
  await new Promise<void>((done) => { imap.listen(0, "127.0.0.1", done); });
  const base = `http://127.0.0.1:${portOf(idp)}`;
  Object.assign(endpoints, {
    authorize: `${base}/authorize`, token: `${base}/token`, revoke: `${base}/revoke`,
    smtp: { host: "127.0.0.1", port: portOf(smtp.server), security: "none" }, imap: { host: "127.0.0.1", port: portOf(imap.server), security: "none" },
  });
  sys = await startTestSystem({ config: { outboundPrivateHosts: new Set([`127.0.0.1:${portOf(idp)}`]), mailOauthEndpoints: { google: endpoints } } });
  [nord, sued, tech, mara, books] = await Promise.all(["inhaber@nordlicht.example", "inhaber@suedwind.example", "technik@nordlicht.example", "mara@lindental.example", "buchhaltung@nordlicht.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
  tenantId = (await nord.get("/api/v1/me")).body.tenant.id;
  bakery = (await nord.get(`${O}/BusinessPartners?$filter=startswith(Name,'Bäckerei')`)).body.value[0].ID;
  await sys.worker.drain();
});
afterAll(async () => {
  await sys?.stop();
  idp.close();
  await new Promise<void>((done) => { smtp.close(done); });
  await new Promise<void>((done) => { imap.close(done); });
});
beforeEach(() => { Object.assign(authority, { scope: "https://mail.google.com/", secret: SECRET, rotate: true, withRefresh: true, delay: 0, seconds: 3600, fail: null }); });

const view = async (who = nord) => (await who.get(`${C}/oauth`)).body;
const save = async (change: object = {}, who = nord) => {
  const v = await view(who);
  return who.call("PUT", `${C}/oauth`, { provider: "google", directory: "", clientId: CLIENT, account: ACCOUNT, ...change }, { "if-match": `W/"${v.version}"` });
};
let ip = 0;
/** Browser: Anmeldung beginnen, beim Ersatzanbieter zustimmen, zurückkehren. */
async function begin(who = nord) {
  const res = await who.raw("POST", `${C}/oauth/start`, { headers: { "x-forwarded-for": `10.9.0.${++ip}` } });
  expect(res.statusCode, res.body).toBe(200);
  const url = new URL(res.json().location), cookie = res.cookies.find((c) => c.name === "nexora-mailbox")!;
  const code = `code-${Math.random()}`;
  authority.codes.set(code, url.searchParams.get("code_challenge")!);
  return { url, cookie, code, state: url.searchParams.get("state")! };
}
/** Ohne Sitzungscookie, wie es der Browser wegen SameSite=Strict tatsächlich schickt */
const back = async (query: Record<string, string>, cookie = "") => {
  const res = await sys.app.inject({ method: "GET", url: `${C}/oauth/callback?${new URLSearchParams(query)}`, headers: cookie ? { cookie: `nexora-mailbox=${cookie}` } : {} });
  return { status: res.statusCode, result: /oauth=(\w+)$/.exec(String(res.headers.location))?.[1] };
};
const connect = async () => { const f = await begin(); return (await back({ state: f.state, code: f.code }, f.cookie.value)).result; };
const row = async () => (await sys.owner.query("SELECT * FROM mail_oauth_token WHERE tenant_id = $1", [tenantId])).rows[0];
const expire = () => sys.owner.query("UPDATE mail_oauth_token SET access_expires_at = now() WHERE tenant_id = $1", [tenantId]);
const settings = async (change: object) => {
  const { version, smtpPasswordSet: _a, imapPasswordSet: _b, suspended: _c, fetch: _d, ...current } = (await nord.get(`${C}/settings`)).body;
  return nord.call("PUT", `${C}/settings`, { ...current, ...change }, { "if-match": `W/"${version}"` });
};
const notes = async (who: TestClient, event: string) => ((await who.get("/api/v1/notifications?limit=200")).body.value as { event: string; ticketId: string | null; data: Record<string, string> }[]).filter((n) => n.event === event);
const allowToken = () => { imap.users[ACCOUNT]!.xoauth2!.accessToken = authority.access; };

describe("Anmeldung am Postfach mit OAuth 2", () => {
  test("Feste Adressen und Berechtigungen der Anbieter", () => {
    const m = endpointsOf("microsoft", "firma.example", { ...sys.config, mailOauthEndpoints: {} }), g = endpointsOf("google", "", { ...sys.config, mailOauthEndpoints: {} });
    expect(m).toMatchObject({ authorize: "https://login.microsoftonline.com/firma.example/oauth2/v2.0/authorize", token: "https://login.microsoftonline.com/firma.example/oauth2/v2.0/token", smtp: { host: "smtp.office365.com", port: 587, security: "starttls" }, imap: { host: "outlook.office365.com", port: 993, security: "tls" } });
    expect(m.scopes).toEqual(["https://outlook.office.com/SMTP.Send", "https://outlook.office.com/IMAP.AccessAsUser.All", "offline_access"]);
    expect(g).toMatchObject({ authorize: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token", scopes: ["https://mail.google.com/"], smtp: { host: "smtp.gmail.com" }, imap: { host: "imap.gmail.com" } });
  });

  test("Angaben sichern: geprüft, mit Version, Geheimnis nie auslesbar; nur Verwaltung", async () => {
    expect(await view()).toMatchObject({ status: "none", version: 0, redirectUri: "http://localhost:3000/api/v1/communication/oauth/callback" });
    expect((await settings({ authMethod: "oauth" })).body.error.details).toMatchObject([{ target: "authMethod", code: "MAIL_OAUTH_MISSING" }]);
    expect((await nord.call("POST", `${C}/oauth/start`)).status).toBe(409);
    expect((await save()).body.error.details).toMatchObject([{ target: "clientSecret", code: "MAIL_SECRET_AGAIN" }]);
    expect((await save({ provider: "microsoft", clientSecret: SECRET, directory: "../evil", account: "x" })).body.error.details.map((d: { target: string }) => d.target)).toEqual(["account", "directory"]);
    expect((await save({ clientSecret: SECRET })).body).toMatchObject({ status: "disconnected", clientSecretSet: true, version: 1 });
    expect((await nord.call("PUT", `${C}/oauth`, { provider: "google", directory: "", clientId: CLIENT, account: ACCOUNT }, { "if-match": 'W/"0"' })).status).toBe(412);
    expect((await nord.call("PUT", `${C}/oauth`, { provider: "google", directory: "", clientId: CLIENT, account: ACCOUNT })).status).toBe(428);
    expect((await save({ clientId: "andere" })).body.error.details).toMatchObject([{ target: "clientSecret" }]);
    for (const who of [tech, books, mara]) for (const [method, path] of [["GET", ""], ["PUT", ""], ["POST", "/start"], ["POST", "/test"], ["POST", "/disconnect"]] as const)
      expect((await who.call(method, `${C}/oauth${path}`, method === "PUT" ? { provider: "google", directory: "", clientId: "x", account: "x" } : undefined)).status).toBe(403);
    expect(await view(sued)).toMatchObject({ status: "none", clientId: "" });
  });

  test("Autorisierungscode mit PKCE: state und Browser gehören zusammen und gelten einmal", async () => {
    const f = await begin();
    expect(Object.fromEntries(f.url.searchParams)).toMatchObject({ response_type: "code", client_id: CLIENT, code_challenge_method: "S256", access_type: "offline", prompt: "consent", login_hint: ACCOUNT, scope: "https://mail.google.com/", redirect_uri: "http://localhost:3000/api/v1/communication/oauth/callback" });
    expect(f.url.href).not.toContain(SECRET);
    expect(f.cookie).toMatchObject({ httpOnly: true, sameSite: "Lax" });
    const before = authority.requests.length;
    const suedId = (await sued.get("/api/v1/me")).body.tenant.id;
    for (const [query, cookie] of [[{ state: f.state, code: f.code }, ""], [{ state: f.state, code: f.code }, "fremd"], [{ state: `${f.state.slice(0, -1)}_`, code: f.code }, f.cookie.value], [{ state: f.state.replace(tenantId, suedId), code: f.code }, f.cookie.value], [{ code: f.code }, f.cookie.value], [{ state: "x'--", code: f.code }, f.cookie.value]] as const)
      expect((await back(query as Record<string, string>, cookie)).result).toBe("expired");
    expect(authority.requests.length).toBe(before);
    expect(await back({ state: f.state, code: f.code }, f.cookie.value)).toEqual({ status: 302, result: "ok" });
    expect((await back({ state: f.state, code: f.code }, f.cookie.value)).result).toBe("expired");
    expect(await view()).toMatchObject({ status: "connected", connectedBy: "Kim Petersen", smtpVerifiedAt: null, imapVerifiedAt: null });
  });

  test("Abbruch, fehlende Berechtigung, fehlendes Aktualisierungstoken, falsches Geheimnis und Ausfall sind unterscheidbar", async () => {
    const run = async (query: (f: { state: string; code: string }) => Record<string, string>) => { const f = await begin(); return (await back(query(f), f.cookie.value)).result; };
    const full = (f: { state: string; code: string }) => ({ state: f.state, code: f.code });
    expect(await run((f) => ({ state: f.state, error: "access_denied" }))).toBe("denied");
    authority.scope = "https://www.googleapis.com/auth/userinfo.email";
    expect(await run(full)).toBe("scope");
    authority.scope = "https://mail.google.com/"; authority.withRefresh = false;
    expect(await run(full)).toBe("offline");
    authority.withRefresh = true; authority.secret = "neu";
    expect(await run(full)).toBe("secret");
    authority.secret = SECRET; authority.fail = { status: 503, body: "Wartung" };
    expect(await run(full)).toBe("unreachable");
    authority.fail = null;
    // Wer das Recht unterwegs verliert, verbindet nichts
    const f = await begin();
    await sys.owner.query("UPDATE membership SET active = false WHERE tenant_id = $1 AND user_id = (SELECT id FROM app_user WHERE email = 'inhaber@nordlicht.example')", [tenantId]);
    expect((await back(full(f), f.cookie.value)).result).toBe("expired");
    await sys.owner.query("UPDATE membership SET active = true WHERE tenant_id = $1 AND user_id = (SELECT id FROM app_user WHERE email = 'inhaber@nordlicht.example')", [tenantId]);
    nord = await sys.login("inhaber@nordlicht.example"); // das Sperren hat die Sitzung beendet
    expect((await view()).status).toBe("connected"); // die bestehende Verbindung blieb
  });

  test("Geprüft heißt erst nach echter Anmeldung an SMTP und IMAP", async () => {
    expect(await connect()).toBe("ok");
    imap.users[ACCOUNT]!.xoauth2!.accessToken = "anderes";
    expect((await nord.call("POST", `${C}/oauth/test`)).body).toMatchObject({ smtp: { ok: true }, imap: { ok: false } });
    expect(await view()).toMatchObject({ smtpVerifiedAt: expect.any(String), imapVerifiedAt: null });
    allowToken();
    expect((await nord.call("POST", `${C}/oauth/test`)).body).toEqual({ smtp: { ok: true, detail: "" }, imap: { ok: true, detail: "" } });
    expect(await view()).toMatchObject({ smtpVerifiedAt: expect.any(String), imapVerifiedAt: expect.any(String) });
  });

  test("Versand und Abruf laufen mit XOAUTH2 am Server des Anbieters, auch wenn ein anderer eingetragen ist", async () => {
    expect((await settings({ mode: "live", authMethod: "oauth", fromName: "Nordlicht", fromAddress: ACCOUNT, smtpHost: "mail.angreifer.example", inboundEnabled: true, inboundAddress: ACCOUNT, imapFolder: "INBOX" })).status).toBe(200);
    const id = (await nord.call("POST", `${O}/Tickets`, { Type: "incident", PartnerID: bakery, Title: "Kasse", Description: "x" })).body.ID;
    await nord.call("POST", `${O}/Tickets(${id})/Messages`, { Body: "Wir kommen morgen.", Visibility: "public" });
    await sys.worker.drain();
    expect((await sys.owner.query("SELECT count(*)::int AS n FROM mail_outbound WHERE task_id = $1 AND status <> 'sent'", [id])).rows[0].n).toBe(0);
    expect((await nord.call("POST", `${C}/test-smtp`, {})).body).toEqual({ ok: true, detail: "" });
    expect((await nord.call("POST", `${C}/test-imap`)).body).toMatchObject({ ok: true });
    await poll();
    imap.appendMessage("INBOX", [], false, `Message-ID: <oauth-1@lindental.example>\r\nFrom: mara@lindental.example\r\nTo: ${ACCOUNT}\r\nSubject: Neue Anfrage\r\n\r\nHallo`);
    await poll();
    expect((await sys.owner.query("SELECT status FROM mail_inbound WHERE message_ref = '<oauth-1@lindental.example>'")).rows[0]?.status).toBe("accepted");
  });

  test("Erneuerung läuft bei gleichzeitigem Bedarf genau einmal und übernimmt das getauschte Token", async () => {
    await expire();
    const before = authority.requests.length, old = authority.refresh;
    authority.delay = 150;
    const all = await Promise.all(Array.from({ length: 6 }, () => mailAccess(sys.db, tenantId, sys.config)));
    expect(new Set(all.map((a) => a.accessToken))).toEqual(new Set([authority.access]));
    expect(authority.requests.length).toBe(before + 1);
    expect(authority.requests.at(-1)!.get("refresh_token")).toBe(old);
    await expire();
    await mailAccess(sys.db, tenantId, sys.config);
    expect(authority.requests.at(-1)!.get("refresh_token")).not.toBe(old);
    // Ohne Tausch bleibt das alte gültig
    Object.assign(authority, { rotate: false, withRefresh: false });
    for (let i = 0; i < 2; i++) { await expire(); await mailAccess(sys.db, tenantId, sys.config); }
    expect((await view()).version).toBe(1);
  });

  test("Störung beim Anbieter trennt nicht; ein verlorenes Token verlangt neue Anmeldung und meldet es einmal", async () => {
    await expire();
    for (const fail of [{ status: 503, body: "x" }, { status: 429, body: "{}" }, { status: 200, body: "<html>" }]) { authority.fail = fail; await expect(mailAccess(sys.db, tenantId, sys.config)).rejects.toThrow(/nicht wie erwartet/); }
    expect((await view()).status).toBe("connected");
    authority.fail = null; authority.refresh = "zurückgezogen";
    const ticket = (await nord.call("POST", `${O}/Tickets`, { Type: "incident", PartnerID: bakery, Title: "Wartet", Description: "x" })).body.ID;
    await sys.worker.drain();
    expect(await view()).toMatchObject({ status: "reauth", error: "invalid_grant", smtpVerifiedAt: null });
    const waiting = async () => (await sys.owner.query("SELECT DISTINCT m.status, j.status AS job, j.last_error FROM mail_outbound m JOIN job j ON j.ref_id = m.id WHERE m.task_id = $1", [ticket])).rows;
    expect(await waiting()).toEqual([{ status: "queued", job: "queued", last_error: expect.stringContaining("neu anmelden") }]);
    expect(await notes(nord, "mail_reauth")).toHaveLength(1);
    expect(await notes(tech, "mail_reauth")).toHaveLength(0);
    // Nach neuer Anmeldung geht die wartende Nachricht sofort hinaus
    expect(await connect()).toBe("ok");
    await sys.worker.drain();
    expect(await waiting()).toEqual([{ status: "sent", job: "done", last_error: "" }]);
  });

  test("Abgelaufenes Geheimnis: neues eintragen genügt", async () => {
    await expire();
    authority.secret = "zweites-geheimnis-91b2";
    await expect(mailAccess(sys.db, tenantId, sys.config)).rejects.toThrow(/neu anmelden/);
    expect(await view()).toMatchObject({ status: "reauth", error: "invalid_client" });
    expect((await save({ clientSecret: "zweites-geheimnis-91b2" })).body.status).toBe("connected");
    await expect(mailAccess(sys.db, tenantId, sys.config)).resolves.toMatchObject({ user: ACCOUNT });
  });

  test("Kopie der Datenbank unter anderer Adresse benutzt das Token nicht", async () => {
    const before = authority.requests.length;
    await expire();
    await expect(mailAccess(sys.db, tenantId, { ...sys.config, publicUrl: new URL("https://kopie.example") })).rejects.toThrow(/andere/);
    expect(authority.requests.length).toBe(before);
  });

  test("Kein Geheimnis und kein Token in Antworten, Protokoll oder im Klartext der Datenbank; ein Kunde sieht die Tabellen nicht", async () => {
    await connect();
    const r = await row(), config = (await sys.owner.query("SELECT * FROM mail_oauth WHERE tenant_id = $1", [tenantId])).rows[0];
    const all = JSON.stringify([await view(), (await nord.get(`${C}/settings`)).body, (await nord.get("/api/v1/jobs")).body, (await sys.owner.query("SELECT * FROM audit_event")).rows, (await sys.owner.query("SELECT * FROM job")).rows, r, config]);
    for (const secret of [SECRET, "zweites-geheimnis-91b2", authority.refresh, authority.access]) expect(all).not.toContain(secret);
    const audit = JSON.stringify((await sys.owner.query("SELECT * FROM audit_event WHERE entity LIKE 'mail_oauth%'")).rows);
    for (const sealed of [r.refresh_token, r.access_token, config.client_secret]) expect(audit).not.toContain(sealed);
    expect(audit).toContain("connected_at");
    await sys.db.asPrincipal({ tenantId, userId: "", membershipId: "", partnerId: bakery, permissions: new Set() }, async (c) => {
      for (const table of ["mail_oauth", "mail_oauth_token", "mail_undeliverable"]) expect((await c.query(`SELECT 1 FROM ${table}`)).rowCount).toBe(0);
    });
  });

  test("Trennen löscht und widerruft; geänderte Angaben trennen ebenfalls", async () => {
    const token = authority.refresh;
    expect((await nord.call("POST", `${C}/oauth/disconnect`)).body).toMatchObject({ status: "disconnected", revoked: true });
    expect(authority.revoked).toEqual([token]);
    expect(await row()).toMatchObject({ refresh_token: null, access_token: null, flow_state: null });
    await expect(mailAccess(sys.db, tenantId, sys.config)).rejects.toThrow(/keine Anmeldung/);
    authority.secret = "zweites-geheimnis-91b2";
    await connect();
    expect((await save({ account: "anderes@nordlicht.example" })).body.status).toBe("disconnected");
    await save();
    expect(await connect()).toBe("ok");
  });
});

/** Ruft das Postfach ab. */
async function poll() {
  allowToken();
  await sys.owner.query("UPDATE job SET finished_at = now() - interval '1 hour' WHERE kind = 'mail.fetch'");
  await sys.worker.drain();
  const job = (await sys.owner.query("SELECT status, last_error FROM job WHERE kind = 'mail.fetch' AND tenant_id = $1", [tenantId])).rows[0];
  expect(job).toEqual({ status: "done", last_error: "" });
}

