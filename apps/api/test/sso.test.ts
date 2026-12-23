import { createHash, createSign, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Secret, TOTP } from "otpauth";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { guardedFetch, providerUrlAllowed } from "../src/modules/security/net.ts";
import { startTestSystem, TestClient, type TestSystem } from "./harness.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
const A = "/api/v1", PASSWORD = "Ein-langes-Passwort-42", SECRET = "geheim-fuer-den-anbieter";
let sys: TestSystem, owner: TestClient, provider: { id: string; version: number };
const txt = new Map<string, string>();

// ── Kleiner OpenID-Anbieter nur für diesen Test ──
const pair = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
const signing = pair(), foreign = pair();
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
let idp: Server, issuer = "";
/** Person beim Anbieter und gezielte Fehler im Token */
let identity: Record<string, unknown> = {}, faults: { claims?: Record<string, unknown>; key?: "foreign"; alg?: "none" } = {};
const codes = new Map<string, URLSearchParams>();
let tokenCalls = 0;
beforeAll(async () => {
  idp = createServer((req, res) => {
    const url = new URL(req.url!, issuer), send = (body: unknown, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (url.pathname === "/.well-known/openid-configuration") return send({
      issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`, response_types_supported: ["code"], subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"], code_challenge_methods_supported: ["S256"], token_endpoint_auth_methods_supported: ["client_secret_post"],
    });
    if (url.pathname === "/jwks") return send({ keys: [{ ...signing.publicKey.export({ format: "jwk" }), kid: "k1", use: "sig", alg: "RS256" }] });
    if (url.pathname === "/redirect") { res.writeHead(302, { location: `${issuer}/jwks` }); return res.end(); }
    if (url.pathname !== "/token") return send({}, 404);
    let raw = "";
    req.on("data", (d) => { raw += d; }).on("end", () => {
      tokenCalls++;
      const b = new URLSearchParams(raw), asked = codes.get(b.get("code") ?? "");
      codes.delete(b.get("code") ?? "");
      const challenge = createHash("sha256").update(b.get("code_verifier") ?? "").digest("base64url");
      if (!asked || b.get("client_secret") !== SECRET || challenge !== asked.get("code_challenge") || b.get("redirect_uri") !== asked.get("redirect_uri")) return send({ error: "invalid_grant" }, 400);
      const now = Math.floor(Date.now() / 1000);
      const payload = { iss: issuer, aud: "nexora", sub: "person-1", iat: now, exp: now + 300, nonce: asked.get("nonce"), auth_time: now - 1, ...identity, ...faults.claims };
      const head = `${b64({ alg: faults.alg ?? "RS256", kid: "k1", typ: "JWT" })}.${b64(payload)}`;
      const signature = faults.alg ? "" : createSign("RSA-SHA256").update(head).sign((faults.key ? foreign : signing).privateKey).toString("base64url");
      send({ access_token: "x", token_type: "Bearer", id_token: `${head}.${signature}` });
    });
  });
  await new Promise<void>((done) => idp.listen(0, "127.0.0.1", done));
  issuer = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`;
  sys = await startTestSystem({ config: { ssoPrivateHosts: true, resolveTxt: async (name) => { const v = txt.get(name); if (!v) throw new Error("ENOTFOUND"); return [[v]]; } } });
  owner = await sys.login("inhaber@nordlicht.example");
  provider = { id: ok(await owner.call("POST", `${A}/security/sso`, { kind: "oidc", name: "Firmenkonto", issuer, clientId: "nexora", clientSecret: SECRET }), 201).id, version: 1 };
  ok(await owner.call("PATCH", `${A}/security/sso/${provider.id}`, { active: true }, { "if-match": "*" }));
});
afterAll(async () => { await sys?.stop(); idp?.close(); });
beforeEach(() => { identity = {}; faults = {}; });

const ok = (r: { status: number; body: any }, status = 200) => { expect([r.status, r.status === status ? "" : r.body]).toEqual([status, ""]); return r.body; };
let ip = 1;
const from = () => ({ "x-forwarded-for": `10.8.0.${ip++}` });
const cookiesOf = (res: any): string => res.cookies.filter((c: any) => c.value).map((c: any) => `${c.name}=${c.value}`).join("; ");
/** Der Browser geht zum Anbieter und kommt mit einem Code zurück. */
const visit = (location: string) => { const q = new URL(location).searchParams, code = randomBytes(12).toString("hex"); codes.set(code, q); return { q, url: `${A}/auth/sso/callback?${new URLSearchParams({ code, state: q.get("state")! }).toString()}` }; };
const back = (url: string, cookie: string) => sys.app.inject({ method: "GET", url, headers: { cookie, ...from() } });
async function startLogin() {
  const res = await sys.app.inject({ method: "GET", url: `${A}/auth/sso/${provider.id}/start`, headers: from() });
  expect(res.statusCode).toBe(302);
  return { location: String(res.headers.location), cookie: cookiesOf(res) };
}
async function signIn() {
  const s = await startLogin(), res = await back(visit(s.location).url, s.cookie);
  return { location: String(res.headers.location), res, client: async () => {
    const session = res.cookies.find((c: any) => c.name === "nexora")!, client = new TestClient(sys.app, `nexora=${session.value}`);
    client.csrf = String((await client.raw("GET", `${A}/me`, { headers: { "x-csrf-token": "Fetch" } })).headers["x-csrf-token"]);
    return client;
  } };
}
async function invite(domain = "nordlicht.example") {
  const email = `s-${randomBytes(5).toString("hex")}@${domain}`;
  const role = ok(await owner.get(`${A}/roles`)).value.find((r: any) => r.key === "technician");
  const r = ok(await owner.call("POST", `${A}/users`, { email, displayName: "Firmenkonto Person", roleIds: [role.id] }), 201);
  return { email, id: r.id as string, token: String(r.inviteUrl).split("/").at(-1)! };
}
async function acceptBySso(i: { token: string }) {
  const res = await sys.app.inject({ method: "POST", url: `${A}/auth/sso/${provider.id}/invite`, payload: { token: i.token }, headers: from() });
  expect(res.statusCode).toBe(200);
  return back(visit(res.json().location).url, cookiesOf(res));
}

describe("Einrichtung", () => {
  test("Geheimnis verschlüsselt und nie ausgegeben; nur Inhaber; Prüfung des Anbieters", async () => {
    const list = ok(await owner.get(`${A}/security/sso`));
    expect(list.value[0]).toMatchObject({ name: "Firmenkonto", active: true, linked: 0 });
    expect(JSON.stringify(list)).not.toMatch(/secret|geheim/i);
    const row = (await sys.owner.query("SELECT client_secret FROM sso_provider WHERE id = $1", [provider.id])).rows[0];
    expect(row.client_secret).not.toContain(SECRET);
    expect(JSON.stringify((await sys.owner.query("SELECT changes FROM audit_event WHERE entity = 'sso_provider'")).rows)).not.toContain("client_secret");
    expect(ok(await owner.call("POST", `${A}/security/sso/${provider.id}/test`))).toMatchObject({ issuer, pkce: true });
    const broken = ok(await owner.call("POST", `${A}/security/sso`, { kind: "oidc", name: "Kaputt", issuer: `${issuer}/anders`, clientId: "x", clientSecret: "y" }), 201);
    expect((await owner.call("PATCH", `${A}/security/sso/${broken.id}`, { active: true }, { "if-match": "*" })).body.error.code).toBe("SSO_UNREACHABLE");
    expect((await owner.call("POST", `${A}/security/sso`, { kind: "entra", name: "Entra", clientId: "x", clientSecret: "y" })).status).toBe(422);
    const sued = await sys.login("inhaber@suedwind.example");
    expect((await sued.call("PATCH", `${A}/security/sso/${provider.id}`, { name: "X" }, { "if-match": "*" })).status).toBe(404);
  });

  test("Adressen im eigenen Netz sind gesperrt, Weiterleitungen werden nicht verfolgt", async () => {
    const strict = { ssoPrivateHosts: false };
    for (const url of ["http://login.example.com", "https://127.0.0.1", "https://[::1]/", "https://10.0.0.5", "https://169.254.169.254/latest", "https://localhost", "https://a:b@login.example.com", "https://login.example.com:8443", "https://db.internal", "file:///etc/passwd", "https://[::ffff:127.0.0.1]/"])
      expect([url, providerUrlAllowed(url, strict)]).toEqual([url, false]);
    expect(providerUrlAllowed("https://login.microsoftonline.com/x/v2.0", strict)).toBe(true);
    await expect(guardedFetch(strict)(`${issuer}/jwks`, {})).rejects.toThrow("gesperrt");
    // Ein öffentlicher Name, der auf den eigenen Rechner zeigt, scheitert beim Verbinden
    await expect(guardedFetch(strict)("https://localhost.localdomain/", {})).rejects.toThrow();
    expect((await guardedFetch({ ssoPrivateHosts: true })(`${issuer}/redirect`, {})).status).toBe(302);
  });
});

describe("Anmeldung", () => {
  test("unbekanntes Firmenkonto wird nie still verknüpft, auch nicht bei gleicher E-Mail-Adresse", async () => {
    identity = { sub: "angreifer", email: "technik@nordlicht.example", email_verified: true };
    const r = await signIn();
    expect(r.location).toBe("/?sso=SSO_NOT_LINKED");
    expect(r.res.cookies.some((c: any) => c.name === "nexora" && c.value)).toBe(false);
    expect(ok(await owner.get(`${A}/security/events?group=login`)).value[0].action).toBe("sso_refused");
  });

  test("Einladung über das Firmenkonto annehmen, danach direkt anmelden; Sitzung bleibt im Mandanten", async () => {
    const i = await invite();
    expect(ok(await sys.app.inject({ method: "POST", url: `${A}/auth/sso/invite`, payload: { token: i.token }, headers: from() }).then((r) => ({ status: r.statusCode, body: r.json() }))).value).toEqual([{ id: provider.id, name: "Firmenkonto", kind: "oidc" }]);
    identity = { sub: "eingeladen", email: "jemand.anders@nordlicht.example", email_verified: true };
    expect((await acceptBySso(i)).headers.location).toBe("/?sso=SSO_EMAIL_MISMATCH");
    identity = { sub: "eingeladen", email: i.email, email_verified: true };
    expect((await acceptBySso(i)).headers.location).toBe("/");
    const r = await signIn(), client = await r.client();
    expect(r.location).toBe("/");
    expect(ok(await client.get(`${A}/me`)).email).toBe(i.email);
    expect(ok(await client.get(`${A}/me/security`))).toMatchObject({ method: "sso", password: false, providers: [{ linked: true }] });
    expect((await client.call("POST", `${A}/auth/switch-tenant`, { tenantId: randomUUID() })).body.error.code).toBe("SSO_TENANT_BOUND");
    expect((await client.call("DELETE", `${A}/me/sso/${provider.id}`)).body.error.code).toBe("SSO_ONLY_LOGIN");
    // Bestätigung vor heiklen Aktionen durch neue Anmeldung beim Anbieter
    await sys.owner.query("UPDATE app_session SET confirmed_at = NULL WHERE method = 'sso'");
    expect((await client.call("POST", `${A}/me/passkeys/options`)).body.error.code).toBe("STEP_UP_REQUIRED");
    const confirm = async () => {
      const res = await client.raw("POST", `${A}/me/confirm/sso`, { payload: { id: provider.id } });
      expect(new URL(res.json().location).searchParams.get("prompt")).toBe("login");
      return back(visit(res.json().location).url, `${client.cookie}; ${cookiesOf(res)}`);
    };
    faults = { claims: { auth_time: Math.floor(Date.now() / 1000) - 3600 } };
    expect((await confirm()).headers.location).toBe("/?sso=SSO_REJECTED");
    faults = { claims: { sub: "eine-andere-person" } };
    expect((await confirm()).headers.location).toBe("/?sso=SSO_OTHER_PERSON");
    faults = {};
    expect((await confirm()).headers.location).toBe("/?sso=confirmed");
    expect(ok(await client.get(`${A}/me/confirm`)).fresh).toBe(true);
    // Gesperrter Zugang kommt auch über das Firmenkonto nicht mehr hinein
    const u = ok(await owner.get(`${A}/users`)).value.find((x: any) => x.email === i.email);
    ok(await owner.call("PATCH", `${A}/users/${u.id}`, { version: u.version, active: false }));
    expect((await signIn()).location).toBe("/?sso=SSO_NOT_LINKED");
  });

  test("gefälschte und fremde Token werden abgelehnt", async () => {
    const i = await invite();
    identity = { sub: "echt", email: i.email, email_verified: true };
    expect((await acceptBySso(i)).headers.location).toBe("/");
    expect((await signIn()).location).toBe("/");
    const now = Math.floor(Date.now() / 1000);
    for (const f of [
      { key: "foreign" as const }, { alg: "none" as const }, { claims: { iss: "https://evil.example" } }, { claims: { aud: "andere-app" } }, { claims: { nonce: "falsch" } }, { claims: { nonce: undefined } }, { claims: { exp: now - 3600 } },
      { claims: { aud: ["nexora", "andere-app"], azp: "andere-app" } },
    ]) { faults = f; const r = await signIn(); expect([JSON.stringify(f), r.location, r.res.cookies.some((c: any) => c.name === "nexora" && c.value)]).toEqual([JSON.stringify(f), "/?sso=SSO_REJECTED", false]); }
  });

  test("state gehört zu einem Browser und gilt einmal; Abbruch beim Anbieter", async () => {
    const s = await startLogin(), v = visit(s.location), calls = tokenCalls;
    expect(v.q.get("code_challenge_method")).toBe("S256");
    expect((await back(v.url, "")).headers.location).toBe("/?sso=SSO_EXPIRED");
    expect((await back(v.url, "nexora-sso=fremd")).headers.location).toBe("/?sso=SSO_EXPIRED");
    expect((await back(`${A}/auth/sso/callback?code=x&state=falsch`, s.cookie)).headers.location).toBe("/?sso=SSO_EXPIRED");
    expect(tokenCalls).toBe(calls);
    await back(v.url, s.cookie);
    expect((await back(v.url, s.cookie)).headers.location).toBe("/?sso=SSO_EXPIRED");
    const t = await startLogin();
    expect((await back(`${A}/auth/sso/callback?error=access_denied&state=${new URL(t.location).searchParams.get("state")}`, t.cookie)).headers.location).toBe("/?sso=SSO_REJECTED");
  });

  test("bestätigte Domäne: nur nie benutzte Einladungen und nur mit zugesicherter Adresse", async () => {
    const lookup = (email: string) => owner.call("POST", `${A}/auth/sso/lookup`, { email }, from());
    const { id } = ok(await owner.call("POST", `${A}/security/sso/${provider.id}/domains`, { domain: "@Nordlicht.example" }), 201);
    expect((await owner.call("POST", `${A}/security/sso/${provider.id}/domains`, { domain: "kein name" })).status).toBe(422);
    expect((await lookup("wer@nordlicht.example")).status).toBe(404);
    const i = await invite();
    identity = { sub: "neu", email: i.email, email_verified: true };
    expect((await signIn()).location).toBe("/?sso=SSO_NOT_LINKED");
    expect((await owner.call("POST", `${A}/security/sso-domains/${id}/verify`)).body.error.code).toBe("SSO_DOMAIN_UNCONFIRMED");
    const d = ok(await owner.get(`${A}/security/sso`)).value.find((x: any) => x.id === provider.id).domains[0];
    txt.set(d.txtName, d.txtValue);
    ok(await owner.call("POST", `${A}/security/sso-domains/${id}/verify`));
    expect(ok(await lookup("wer@nordlicht.example")).location).toContain(`${issuer}/authorize`);
    identity = { ...identity, email_verified: false };
    expect((await signIn()).location).toBe("/?sso=SSO_NOT_LINKED");
    identity = { ...identity, email_verified: true };
    expect((await signIn()).location).toBe("/");
    // Benutztes Konto mit Passwort: weiterhin nur über das eigene Profil
    identity = { sub: "technik", email: "technik@nordlicht.example", email_verified: true };
    expect((await signIn()).location).toBe("/?sso=SSO_NOT_LINKED");
  });

  test("Verknüpfen im Profil und zweiter Faktor nach der Firmenanmeldung", async () => {
    const i = await invite();
    ok(await sys.app.inject({ method: "POST", url: `${A}/auth/accept-invite`, payload: { token: i.token, password: PASSWORD }, headers: from() }).then((r) => ({ status: r.statusCode, body: r.json() })));
    const client = await sys.login(i.email, PASSWORD);
    identity = { sub: "profil", email: "ganz.anders@firma.example" };
    const res = await client.raw("POST", `${A}/me/sso/${provider.id}/link`);
    expect((await back(visit(res.json().location).url, cookiesOf(res))).headers.location).toBe("/#/profile");
    expect((await signIn()).location).toBe("/");
    // Schon vergebenes Firmenkonto
    const other = await owner.raw("POST", `${A}/me/sso/${provider.id}/link`);
    expect((await back(visit(other.json().location).url, cookiesOf(other))).headers.location).toBe("/?sso=SSO_ALREADY_LINKED");

    const { secret } = ok(await client.call("POST", `${A}/me/mfa/setup`, {}));
    const code = (step = 0) => new TOTP({ secret: Secret.fromBase32(secret) }).generate({ timestamp: Date.now() + step * 30_000 });
    ok(await client.call("POST", `${A}/me/mfa/activate`, { code: code() }));
    const s = await signIn();
    expect(s.location).toBe("/?sso=MFA_REQUIRED");
    expect(s.res.cookies.some((c: any) => c.name === "nexora" && c.value)).toBe(false);
    const send = (url: string, payload: object) => sys.app.inject({ method: "POST", url: A + url, payload, headers: { cookie: cookiesOf(s.res), ...from() } });
    expect((await send("/auth/sso/pending", {})).json()).toMatchObject({ code: true, passkey: false });
    expect((await send("/auth/sso/complete", { code: "000000" })).statusCode).toBe(401);
    const done = await send("/auth/sso/complete", { code: code(1) });
    expect(done.statusCode).toBe(200);
    expect(done.cookies[0]!.name).toBe("nexora");
    expect((await send("/auth/sso/complete", { code: code(1) })).statusCode).toBe(401);
  });

  test("Entra ID: Token muss aus genau dem eingetragenen Verzeichnis stammen", async () => {
    // Die Prüfung läuft gegen den Testanbieter; ein echter Entra-Mandant ist nicht angebunden
    const directory = randomUUID();
    await sys.owner.query("UPDATE sso_provider SET kind = 'entra', directory_id = $2 WHERE id = $1", [provider.id, directory]);
    const i = await invite();
    identity = { sub: "paarweise", oid: "objekt-1", tid: randomUUID(), preferred_username: i.email };
    expect((await acceptBySso(i)).headers.location).toBe("/?sso=SSO_REJECTED");
    identity = { sub: "paarweise", tid: directory, preferred_username: i.email };
    expect((await acceptBySso(i)).headers.location).toBe("/?sso=SSO_REJECTED");
    identity = { sub: "paarweise", oid: "objekt-1", tid: directory, preferred_username: i.email.toUpperCase() };
    expect((await acceptBySso(i)).headers.location).toBe("/");
    expect((await sys.owner.query("SELECT subject FROM user_identity WHERE email = $1", [i.email])).rows).toEqual([{ subject: "objekt-1" }]);
  });
});
