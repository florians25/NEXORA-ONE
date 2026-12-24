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

describe("Rückläufer (RFC 3464)", () => {
  let n = 0;
  interface Parts { ref: string; recipient: string; action?: string; code?: string; diagnostic?: string; original?: string | null; from?: string; headers?: string; type?: string; subject?: string }
  const dsn = (o: Parts) => {
    const original = o.original === undefined ? `Content-Type: text/rfc822-headers\r\n\r\nFrom: ${ACCOUNT}\r\nMessage-ID:\r\n ${o.ref}\r\nSubject: Original\r\n` : o.original;
    return [`Message-ID: <dsn-${++n}@mx.example>`, `From: ${o.from ?? "Mail Delivery System <MAILER-DAEMON@mx.example>"}`, `To: ${ACCOUNT}`, `Subject: ${o.subject ?? `Undelivered ${n}`}`, "Auto-Submitted: auto-replied", ...(o.headers ? [o.headers] : []), "MIME-Version: 1.0",
      `Content-Type: ${o.type ?? "multipart/report; report-type=delivery-status"}; boundary="b"`, "", "--b", "Content-Type: text/plain", "", "Ihre Nachricht konnte nicht zugestellt werden.", "", "--b", "Content-Type: message/delivery-status", "",
      "Reporting-MTA: dns; mx.example", "", `Final-Recipient: rfc822; ${o.recipient}`, `Action: ${o.action ?? "failed"}`, `Status: ${o.code ?? "5.1.1"}`, `Diagnostic-Code: smtp; ${o.diagnostic ?? "550 5.1.1 User unknown"}`, "", ...(original ? ["--b", original] : []), "--b--", ""].join("\r\n");
  };
  const put = async (raw: string) => {
    imap.appendMessage("INBOX", [], false, raw);
    await poll();
    return (await sys.owner.query("SELECT status, reason, body FROM mail_inbound WHERE message_ref = $1", [/^Message-ID: (.*)$/m.exec(raw)![1]!.trim()])).rows[0] as { status: string; reason: string; body: string };
  };
  const mails = async (ticket: string) => (await sys.owner.query("SELECT * FROM mail_outbound WHERE task_id = $1 AND audience = 'customer' ORDER BY created_at DESC, recipient", [ticket])).rows;
  const flagged = async () => (await sys.owner.query("SELECT address FROM mail_undeliverable ORDER BY address")).rows.map((r) => r.address as string);
  const contact = async (email: string) => {
    const c = (await nord.call("POST", `${O}/BusinessPartners(${bakery})/Contacts`, { FirstName: "Ida", LastName: "Weg", Email: email })).body.ID as string;
    const ticket = (await nord.call("POST", `${O}/Tickets`, { Type: "incident", PartnerID: bakery, ContactID: c, Title: "Rückläufer", Description: "x", AssigneeID: null })).body.ID as string;
    await sys.worker.drain();
    const mail = (await mails(ticket)).find((m) => m.recipient === email);
    expect(mail).toMatchObject({ status: "sent" });
    return { contact: c, ticket, mail };
  };
  const before = async () => (await notes(tech, "mail_bounce")).length;

  test("Unbekannte Adresse: Vorgang, Postausgang, zuständige Person und Ansprechpartner; dieselbe Meldung wirkt einmal", async () => {
    const x = await contact("ida@weg.example"), start = await before(), tickets = (await nord.get(`${O}/Tickets/$count`)).body;
    expect(await put(dsn({ ref: x.mail.message_ref, recipient: "Ida@Weg.example" }))).toEqual({ status: "ignored", reason: "bounce", body: "" });
    expect((await mails(x.ticket))[0]).toMatchObject({ status: "sent", bounce: "address", bounce_code: "5.1.1", bounce_text: "550 5.1.1 User unknown" });
    expect((await nord.get(`${C}/outbound?status=bounced`)).body.value[0]).toMatchObject({ id: x.mail.id, bounce: "address", bounceCode: "5.1.1", recipient: "ida@weg.example" });
    expect((await tech.get(`/api/v1/tickets/${x.ticket}/mail-problems`)).body).toMatchObject({ undeliverable: ["ida@weg.example"], bounces: [{ recipient: "ida@weg.example", kind: "address", code: "5.1.1" }] });
    const list = (await nord.get(`${C}/undeliverable?partnerId=${bakery}`)).body.value;
    expect(list).toMatchObject([{ address: "ida@weg.example", code: "5.1.1" }]);
    expect((await notes(tech, "mail_bounce"))[0]).toMatchObject({ ticketId: x.ticket, data: { actor: "ida@weg.example", title: "Rückläufer" } });
    await put(dsn({ ref: x.mail.message_ref, recipient: "ida@weg.example" }));
    expect(await before()).toBe(start + 1);
    expect((await nord.get(`${O}/Tickets/$count`)).body).toBe(tickets); // eine Meldung ist kein Anliegen
    // Fremde und Kunden erfahren nichts und ändern nichts
    expect((await mara.get(`/api/v1/tickets/${x.ticket}/mail-problems`)).status).toBe(403);
    expect((await sued.get(`/api/v1/tickets/${x.ticket}/mail-problems`)).status).toBe(404);
    expect((await mara.get(`${C}/undeliverable?partnerId=${bakery}`)).body.value ?? []).toEqual([]);
    expect((await sued.get(`${C}/undeliverable?partnerId=${bakery}`)).body.value).toEqual([]);
    expect((await sued.call("DELETE", `${C}/undeliverable/${list[0].id}`)).status).toBe(404);
    expect((await nord.call("DELETE", `${C}/undeliverable/${list[0].id}`)).status).toBe(204);
    expect(await flagged()).toEqual([]);
  });

  test("Gefälschte Rückläufer lösen nichts aus", async () => {
    const x = await contact("echt@weg.example"), other = await contact("anders@weg.example"), start = await before();
    const ref = x.mail.message_ref as string, unknown = { status: "ignored", reason: "bounce_unknown", body: "" };
    for (const forged of [
      { ref: "<frei-erfunden@nordlicht.example>", recipient: "echt@weg.example" }, // fremde Message-ID
      { ref, recipient: "anders@weg.example" }, // echte Message-ID, falscher Empfänger
      { ref: other.mail.message_ref, recipient: "echt@weg.example" }, // Message-ID einer anderen eigenen Nachricht
      { ref: ref.slice(1, -1), recipient: "echt@weg.example" }, // keine Message-ID
      { ref: "<x@y.example>", recipient: "echt@weg.example", headers: `References: ${ref}` }, // widerspricht der beigelegten Nachricht
      { ref, recipient: "%", code: "5.1.1" },
    ]) expect([forged, await put(dsn(forged))]).toEqual([forged, unknown]);
    // Ohne den maschinenlesbaren Teil bleibt es eine gewöhnliche automatische Nachricht
    expect((await put(dsn({ ref, recipient: "echt@weg.example", type: "multipart/mixed" }))).reason).toBe("auto_submitted");
    expect((await put(dsn({ ref, recipient: "echt@weg.example", action: "delivered", code: "2.0.0" }))).reason).toBe("bounce_unknown");
    // Eine nie versendete Nachricht kann nicht zurückkommen
    await sys.owner.query("UPDATE mail_outbound SET status = 'recorded' WHERE id = $1", [x.mail.id]);
    expect((await put(dsn({ ref, recipient: "echt@weg.example" }))).reason).toBe("bounce_unknown");
    await sys.owner.query("UPDATE mail_outbound SET status = 'sent' WHERE id = $1", [x.mail.id]);
    expect((await mails(x.ticket))[0].bounce).toBe("");
    expect([await flagged(), await before()]).toEqual([[], start]);
  });

  test("Volles Postfach, Filter und Verzögerung kennzeichnen die Adresse nicht; Endgültiges bleibt endgültig", async () => {
    const x = await contact("voll@weg.example"), ref = x.mail.message_ref as string, start = await before(), state = async () => (await mails(x.ticket))[0].bounce as string;
    await put(dsn({ ref, recipient: "voll@weg.example", action: "delayed", code: "4.2.2" }));
    expect([await state(), await before()]).toEqual(["delayed", start]);
    await put(dsn({ ref, recipient: "voll@weg.example", code: "5.2.2", diagnostic: "552 5.2.2 Mailbox full" }));
    expect([await state(), await before(), await flagged()]).toEqual(["failed", start + 1, []]);
    await put(dsn({ ref, recipient: "voll@weg.example", action: "delayed", code: "4.2.2" }));
    expect(await state()).toBe("failed");
    // Allgemeiner Code mit genauem Grund der Gegenstelle; Kennung im Kopf, weil die Nachricht fehlt
    await put(dsn({ ref, recipient: "voll@weg.example", code: "5.0.0", original: null, headers: `In-Reply-To: ${ref}` }));
    expect([await state(), await flagged(), await before()]).toEqual(["address", ["voll@weg.example"], start + 1]);
  });

  test("Testmodus: der Rückläufer der Umleitungsadresse kennzeichnet nicht den Kunden", async () => {
    await settings({ mode: "redirect", redirectTo: "test@nordlicht.example" });
    const x = await contact("kunde@weg.example");
    expect((await put(dsn({ ref: x.mail.message_ref, recipient: "test@nordlicht.example" }))).reason).toBe("bounce");
    expect((await mails(x.ticket))[0].bounce).toBe("failed");
    expect(await flagged()).not.toContain("kunde@weg.example");
    await settings({ mode: "live" });
  });

  test("Angebot: vor dem nächsten Versand kommt eine Rückfrage, die auslösende Person wird benachrichtigt", async () => {
    const quote = (await nord.get(`${O}/SalesDocuments?$filter=Kind eq 'quote' and Status eq 'draft'`)).body.value[0];
    expect(quote).toBeDefined();
    const c = (await nord.call("POST", `${O}/BusinessPartners(${quote.PartnerID})/Contacts`, { FirstName: "Ole", LastName: "Fort", Email: "ole@weg.example" })).body.ID;
    await sys.owner.query("UPDATE sales_document SET contact_id = $2 WHERE id = $1", [quote.ID, c]);
    const url = `/api/v1/sales/documents/${quote.ID}`;
    const version = async () => ({ "if-match": `W/"${(await sys.owner.query("SELECT version FROM sales_document WHERE id = $1", [quote.ID])).rows[0].version}"` });
    const first = await nord.call("POST", `${url}/send`, { mail: true }, await version());
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    await sys.worker.drain();
    const mail = (await sys.owner.query("SELECT * FROM mail_outbound WHERE recipient = 'ole@weg.example'")).rows[0];
    await put(dsn({ ref: mail.message_ref, recipient: "ole@weg.example" }));
    expect((await notes(nord, "mail_bounce"))[0]).toMatchObject({ ticketId: null, data: { actor: "ole@weg.example", route: `quotes/${quote.ID}` } });
    const refused = await nord.call("POST", `${url}/remind`, {}, await version());
    expect([refused.status, refused.body.error.code]).toEqual([409, "MAIL_UNDELIVERABLE"]);
    expect((await nord.call("POST", `${url}/remind`, { confirmUndeliverable: true }, await version())).body.mailed).toBe(true);
    // Dieselbe Rückfrage beim Rechnungsversand; andere Adressen gehen ohne Rückfrage
    const invoice = (await sys.owner.query("SELECT i.id FROM invoice i JOIN tenant t ON t.id = i.tenant_id WHERE i.status = 'issued' AND i.pdf_file_id IS NOT NULL AND t.name LIKE 'Nordlicht%' LIMIT 1")).rows[0]?.id as string | undefined;
    expect(invoice).toBeDefined();
    const mailInvoice = (body: object) => nord.call("POST", `/api/v1/invoices/${invoice}/send`, body);
    expect((await mailInvoice({ recipient: "Ole@Weg.example" })).body.error.code).toBe("MAIL_UNDELIVERABLE");
    expect((await mailInvoice({ recipient: "Ole@Weg.example", confirmUndeliverable: true })).status).toBe(200);
    expect((await mailInvoice({ recipient: "neu@weg.example" })).status).toBe(200);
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

