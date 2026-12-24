import { createHash, randomBytes } from "node:crypto";
import { Secret, TOTP } from "otpauth";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { DEMO_PASSWORD } from "../src/cli/seed.ts";
import { SENSITIVE_ROUTES } from "../src/modules/security/step-up.ts";
import { Authenticator } from "./authenticator.ts";
import { startTestSystem, TestClient, type TestSystem } from "./harness.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */
let sys: TestSystem;
let owner: TestClient;
const A = "/api/v1", PASSWORD = "Ein-langes-Passwort-42";
let ip = 1;
const from = () => ({ "x-forwarded-for": `10.9.${ip >> 8}.${ip++ & 255}` });
const post = async (url: string, payload: object = {}, headers: Record<string, string> = {}) => {
  const res = await sys.app.inject({ method: "POST", url: A + url, payload, headers: { ...from(), ...headers } });
  return { status: res.statusCode, body: res.json() as any, res };
};
const ok = (r: { status: number; body: any }, status = 200) => { expect([r.status, r.status === status ? "" : r.body]).toEqual([status, ""]); return r.body; };
const codeFor = (secret: string, step = 0) => new TOTP({ secret: Secret.fromBase32(secret) }).generate({ timestamp: Date.now() + step * 30_000 });
const signedIn = async (res: any) => {
  const c = res.cookies[0], client = new TestClient(sys.app, `${c.name}=${c.value}`);
  client.csrf = String((await client.raw("GET", `${A}/me`, { headers: { "x-csrf-token": "Fetch" } })).headers["x-csrf-token"]);
  return client;
};
const stale = (client: TestClient) => sys.owner.query("UPDATE app_session SET confirmed_at = now() - interval '16 minutes' WHERE token_hash = $1", [createHash("sha256").update(client.cookie.split("=")[1]!).digest("hex")]);
const roles = async () => (await owner.get(`${A}/roles`)).body.value as any[];

/** Eigener eingeladener Zugang, damit die Demo-Zugänge unverändert bleiben. */
async function person(roleKey = "technician", name = "Test Person") {
  const email = `p-${randomBytes(5).toString("hex")}@nordlicht.example`;
  const role = (await roles()).find((r) => r.key === roleKey)!;
  const r = ok(await owner.call("POST", `${A}/users`, { email, displayName: name, roleIds: [role.id] }), 201);
  const token = String(r.inviteUrl).split("/").at(-1)!;
  ok(await post("/auth/accept-invite", { token, password: PASSWORD }));
  return { email, id: r.id as string, client: await sys.login(email, PASSWORD) };
}
async function addPasskey(client: TestClient, name = "Laptop") {
  const key = new Authenticator();
  const result = ok(await client.call("POST", `${A}/me/passkeys`, { ...key.register(ok(await client.call("POST", `${A}/me/passkeys/options`))), name }), 201);
  return { key, ...result } as { key: Authenticator; id: string; recoveryCodes?: string[] };
}
const setPolicy = async (body: object) => {
  const { policy } = ok(await owner.get(`${A}/security/overview`));
  return ok(await owner.call("PUT", `${A}/security/policy`, { mfaScope: "off", mfaGraceDays: 14, mfaRoles: [], ...body }, { "if-match": `W/"${policy.version}"` }));
};

beforeAll(async () => { sys = await startTestSystem(); owner = await sys.login("inhaber@nordlicht.example"); });
afterAll(() => sys?.stop());

describe("Pflicht zum zweiten Faktor", () => {
  test("ist ab Werk aus; Frist, Sperre bis zur Einrichtung und Wiederherstellungscodes", async () => {
    const overview = ok(await owner.get(`${A}/security/overview`));
    expect(overview.policy).toMatchObject({ mfaScope: "off", mfaSince: null });
    const { email, client } = await person("purchasing");
    const role = (await roles()).find((r) => r.key === "purchasing")!;
    expect((await owner.call("PUT", `${A}/security/policy`, { mfaScope: "roles", mfaGraceDays: 7, mfaRoles: [] }, { "if-match": `W/"${overview.policy.version}"` })).status).toBe(422);
    expect((await owner.call("PUT", `${A}/security/policy`, { mfaScope: "off", mfaGraceDays: 7, mfaRoles: [] }, { "if-match": 'W/"99"' })).status).toBe(412);
    await setPolicy({ mfaScope: "roles", mfaGraceDays: 7, mfaRoles: [role.id] });
    let me = ok(await client.get(`${A}/me`));
    expect([me.mfaEnroll, Math.round((Date.parse(me.mfaDeadline) - Date.now()) / 86400_000)]).toEqual([false, 7]);
    expect(ok(await owner.get(`${A}/me`)).mfaDeadline).toBeNull();
    // Frist abgelaufen: Anmelden geht weiter, danach nur noch die Einrichtung
    const since = ok(await owner.get(`${A}/security/overview`)).policy.mfaSince;
    expect(await setPolicy({ mfaScope: "roles", mfaGraceDays: 0, mfaRoles: [role.id] })).toMatchObject({ mfaSince: since });
    const late = await sys.login(email, PASSWORD);
    me = ok(await late.get(`${A}/me`));
    expect(me.mfaEnroll).toBe(true);
    for (const url of ["/odata/v4/BusinessPartners", `${A}/search?q=x`, `${A}/me/sessions`]) expect([(await late.get(url)).status, (await late.get(url)).body.error.code]).toEqual([403, "MFA_ENROLL_REQUIRED"]);
    const { secret } = ok(await late.call("POST", `${A}/me/mfa/setup`, {}));
    const { recoveryCodes } = ok(await late.call("POST", `${A}/me/mfa/activate`, { code: codeFor(secret) }));
    expect((await late.get("/odata/v4/BusinessPartners")).status).toBe(200);
    // Solange die Pflicht gilt, bleibt mindestens ein Faktor
    expect((await late.call("POST", `${A}/me/mfa/disable`, {})).body.error.code).toBe("MFA_MANDATORY");
    // Codes liegen nur gehasht vor und gelten einmal
    const stored = (await sys.owner.query("SELECT r::text AS x FROM recovery_code r")).rows.map((r) => r.x).join();
    expect(recoveryCodes.some((c: string) => stored.includes(c))).toBe(false);
    expect((await post("/auth/login", { email, password: PASSWORD, code: recoveryCodes[0] })).status).toBe(200);
    expect((await post("/auth/login", { email, password: PASSWORD, code: recoveryCodes[0] })).status).toBe(401);
    await setPolicy({});
  });

  test("gilt sie sofort für alle, kann sich auch der letzte Inhaber noch einrichten und die Pflicht abschalten", async () => {
    await setPolicy({ mfaScope: "all", mfaGraceDays: 0 });
    const again = await sys.login("inhaber@nordlicht.example");
    expect(ok(await again.get(`${A}/me`)).mfaEnroll).toBe(true);
    expect((await again.call("PUT", `${A}/security/policy`, { mfaScope: "off", mfaGraceDays: 0, mfaRoles: [] }, { "if-match": "*" })).body.error.code).toBe("MFA_ENROLL_REQUIRED");
    const { id } = await addPasskey(again);
    owner = again;
    await setPolicy({});
    ok(await owner.call("DELETE", `${A}/me/passkeys/${id}`));
    expect(ok(await owner.get(`${A}/me`)).secondFactor).toBe(false);
  });

  test("Zurücksetzen durch die Verwaltung: protokolliert, beendet Sitzungen, nie für sich selbst", async () => {
    const { email, id, client } = await person();
    await addPasskey(client);
    const me = ok(await owner.get(`${A}/users`)).value.find((u: any) => u.email === "inhaber@nordlicht.example");
    expect((await owner.call("POST", `${A}/users/${me.id}/mfa-reset`)).body.error.code).toBe("MFA_RESET_SELF");
    ok(await owner.call("POST", `${A}/users/${id}/mfa-reset`));
    expect((await client.get(`${A}/me`)).status).toBe(401);
    expect((await owner.call("POST", `${A}/users/${id}/mfa-reset`)).body.error.code).toBe("MFA_NOT_ACTIVE");
    const back = await sys.login(email, PASSWORD);
    expect(ok(await back.get(`${A}/notifications`)).value.map((n: any) => JSON.stringify(n))).toEqual(expect.arrayContaining([expect.stringContaining("mfa_reset")]));
    expect(ok(await owner.get(`${A}/security/events?group=factor`)).value.map((e: any) => e.action)).toContain("mfa_reset");
    const tech = await sys.login("technik@nordlicht.example");
    expect((await tech.call("POST", `${A}/users/${id}/mfa-reset`)).status).toBe(403);
  });
});

describe("Passkeys", () => {
  test("anmelden, zweiter Faktor, umbenennen, entfernen; Zähler, Herkunft und Benutzerprüfung", async () => {
    const { email, client } = await person();
    const { key, id, recoveryCodes } = await addPasskey(client);
    expect(recoveryCodes).toHaveLength(10);
    const request = async () => ok(await post("/auth/passkey/options"));
    const login = await post("/auth/passkey", key.sign(await request()));
    ok(login);
    const session = await signedIn(login.res);
    expect(ok(await session.get(`${A}/me/security`))).toMatchObject({ method: "passkey", passkeys: [{ name: "Laptop" }] });
    expect(ok(await session.get(`${A}/me/security`)).passkeys[0].lastUsedAt).not.toBeNull();

    // Aufforderung gilt einmal
    const once = await request(), answer = key.sign(once);
    ok(await post("/auth/passkey", answer));
    expect((await post("/auth/passkey", answer)).body.error.code).toBe("PASSKEY_EXPIRED");
    // Zähler steht oder fällt: Kopie des Schlüssels
    expect((await post("/auth/passkey", key.sign(await request(), 0))).status).toBe(401);
    expect(ok(await owner.get(`${A}/security/events?group=factor`)).value[0].action).toBe("passkey_counter");
    key.counter += 5;
    // Ohne Benutzerprüfung, von fremder Herkunft, mit fremdem Schlüssel
    key.verified = false; expect((await post("/auth/passkey", key.sign(await request()))).status).toBe(401); key.verified = true;
    key.origin = "http://evil.example"; expect((await post("/auth/passkey", key.sign(await request()))).status).toBe(401); key.origin = "http://localhost:3000";
    const other = new Authenticator(); other.id = key.id;
    expect((await post("/auth/passkey", other.sign(await request()))).status).toBe(401);

    // Als zweiter Faktor nach dem Passwort
    const first = await post("/auth/login", { email, password: PASSWORD });
    expect([first.status, first.body.error.code, first.body.factor.passkey]).toEqual([401, "MFA_REQUIRED", true]);
    expect((await post("/auth/login", { email, password: "falsch-falsch-falsch" })).body.factor).toBeUndefined();
    ok(await post("/auth/login", { email, password: PASSWORD, passkey: key.sign(first.body.factor.request) }));
    // Ein fremder Passkey ersetzt den zweiten Faktor nicht, auch nicht mit einer Aufforderung, die für sein eigenes Konto gilt
    const thief = await person(), stolen = await addPasskey(thief.client);
    const theirs = (await post("/auth/login", { email: thief.email, password: PASSWORD })).body.factor.request;
    expect((await post("/auth/login", { email, password: PASSWORD, passkey: stolen.key.sign(theirs) })).body.error?.code).toBe("AUTH_INVALID");
    // Aufforderung der Anmeldung taugt nicht als zweiter Faktor
    expect((await post("/auth/login", { email, password: PASSWORD, passkey: key.sign(await request()) })).status).toBe(401);

    ok(await session.call("PATCH", `${A}/me/passkeys/${id}`, { name: "Büro" }));
    const second = await addPasskey(session, "Telefon");
    expect(second.recoveryCodes).toBeUndefined();
    ok(await session.call("DELETE", `${A}/me/passkeys/${id}`));
    expect(ok(await session.get(`${A}/me/security`)).passkeys.map((k: any) => k.name)).toEqual(["Telefon"]);
    expect((await owner.call("DELETE", `${A}/me/passkeys/${second.id}`)).status).toBe(404);
    ok(await session.call("DELETE", `${A}/me/passkeys/${second.id}`));
    expect(ok(await session.get(`${A}/me/security`))).toMatchObject({ passkeys: [], recoveryCodes: 0 });
  });
});

describe("Erneute Bestätigung", () => {
  test("die Liste trifft nur vorhandene Routen", async () => {
    for (const r of SENSITIVE_ROUTES) expect([r.method, r.url, sys.app.hasRoute({ method: r.method, url: r.url })]).toEqual([r.method, r.url, true]);
  });
  test("heikle Aktionen verlangen eine frische Bestätigung, andere nicht", async () => {
    const { client } = await person("owner");
    await stale(client);
    expect((await client.get("/odata/v4/BusinessPartners")).status).toBe(200);
    for (const [method, url] of [["GET", "/exports/partners"], ["POST", "/finance/release"], ["PUT", "/security/policy"], ["POST", "/me/passkeys/options"]] as const)
      expect((await client.call(method, A + url, method === "GET" ? undefined : {})).body.error.code).toBe("STEP_UP_REQUIRED");
    expect(ok(await client.get(`${A}/me/confirm`))).toMatchObject({ fresh: false, password: true, code: false });
    expect((await client.call("POST", `${A}/me/confirm`, { password: "falsch" }, from())).status).toBe(403);
    expect((await client.get(`${A}/exports/partners`)).status).toBe(403);
    ok(await client.call("POST", `${A}/me/confirm`, { password: PASSWORD }, from()));
    expect((await client.get(`${A}/exports/partners`)).status).toBe(200);
    // Mit zweitem Faktor genügt das Passwort nicht mehr
    const { key } = await addPasskey(client);
    await stale(client);
    expect((await client.call("POST", `${A}/me/confirm`, { password: PASSWORD }, from())).body.error.code).toBe("MFA_REQUIRED");
    const request = ok(await client.call("POST", `${A}/me/confirm/passkey`));
    ok(await client.call("POST", `${A}/me/confirm`, { passkey: key.sign(request) }, from()));
    expect(ok(await client.get(`${A}/me/confirm`)).fresh).toBe(true);
  });
});

describe("Eigene Rollen", () => {
  test("anlegen, Wirkung ansehen, ändern, löschen; keine Ausweitung über eigene Rechte", async () => {
    const { client } = await person();
    const source = (await roles()).find((r) => r.key === "technician")!;
    const reduced = source.permissions.filter((x: string) => x !== "stock.write");
    const { id } = ok(await owner.call("POST", `${A}/roles`, { name: "Technik ohne Lager", external: false, permissions: reduced }), 201);
    expect((await owner.call("POST", `${A}/roles`, { name: "technik OHNE Lager", external: false, permissions: reduced })).status).toBe(409);
    expect(ok(await owner.call("POST", `${A}/roles/${source.id}/preview`, { permissions: reduced })).value.find((v: any) => v.displayName === "Test Person")).toMatchObject({ gains: [], losses: ["stock.write"] });
    const user = ok(await owner.get(`${A}/users`)).value.find((u: any) => u.email && u.displayName === "Test Person" && u.active);
    ok(await owner.call("PATCH", `${A}/users/${user.id}`, { version: user.version, roleIds: [id] }));
    const role = (await roles()).find((r) => r.id === id)!;
    expect(role).toMatchObject({ name: "Technik ohne Lager", system: false, members: 1 });
    expect((await owner.call("DELETE", `${A}/roles/${id}`, undefined, { "if-match": `W/"${role.version}"` })).body.error.code).toBe("IN_USE");
    expect(ok(await owner.call("POST", `${A}/roles/${id}/preview`, { permissions: [...reduced, "audit.read"] })).value).toMatchObject([{ gains: ["audit.read"], losses: [] }]);
    expect((await owner.call("PATCH", `${A}/roles/${id}`, { name: "X" })).status).toBe(428);
    ok(await owner.call("PATCH", `${A}/roles/${id}`, { permissions: [...reduced, "audit.read"] }, { "if-match": `W/"${role.version}"` }));
    expect((await owner.call("PATCH", `${A}/roles/${id}`, { name: "X" }, { "if-match": `W/"${role.version}"` })).status).toBe(412);
    // Standardrollen sind fest, auch direkt in der Datenbank der Anwendung
    expect((await owner.call("PATCH", `${A}/roles/${source.id}`, { name: "X" }, { "if-match": "*" })).body.error.code).toBe("ROLE_SYSTEM");
    // Kundenrolle bleibt extern
    const external = await owner.call("POST", `${A}/roles`, { name: "Kunde Finanzen", external: true, permissions: ["partner.read", "finance.read"] });
    expect(external.status).toBe(422);
    expect((await client.call("POST", `${A}/roles`, { name: "Y", external: false, permissions: ["partner.read"] })).status).toBe(403);
    // Wer weniger darf, vergibt auch nur weniger
    const limited = ok(await owner.call("POST", `${A}/roles`, { name: "Zugangsverwaltung", external: false, permissions: ["partner.read", "user.manage", "security.manage"] }), 201);
    const admin = await person();
    const adminUser = ok(await owner.get(`${A}/users`)).value.find((u: any) => u.email === admin.email);
    ok(await owner.call("PATCH", `${A}/users/${adminUser.id}`, { version: adminUser.version, roleIds: [limited.id] }));
    const limitedClient = await sys.login(admin.email, PASSWORD);
    expect((await limitedClient.call("POST", `${A}/roles`, { name: "Mehr", external: false, permissions: ["finance.write"] })).body.error.code).toBe("ROLE_ESCALATION");
    expect((await limitedClient.call("PATCH", `${A}/roles/${id}`, { permissions: ["partner.read"] }, { "if-match": "*" })).body.error.code).toBe("ROLE_ESCALATION");
    const ownerSession = ok(await limitedClient.get(`${A}/security/sessions`)).value.find((s: any) => s.email === "inhaber@nordlicht.example");
    expect((await limitedClient.call("DELETE", `${A}/security/sessions/${ownerSession.id}`)).body.error.code).toBe("ROLE_ESCALATION");
    expect((await limitedClient.get(`${A}/security/sso`)).body.error.code).toBe("OWNER_REQUIRED");
    expect((await limitedClient.get(`${A}/security/events`)).status).toBe(403);
  });
});

describe("Sitzungen, Geräte, Schalter, Protokoll", () => {
  test("fremde Sitzungen ansehen und beenden, Hinweis bei neuem Gerät", async () => {
    const { email, client } = await person();
    const headers = { "x-forwarded-for": "192.0.2.7", "user-agent": "Mozilla/5.0 (Windows NT 10.0) Firefox/140.0" };
    ok(await post("/auth/login", { email, password: PASSWORD }, headers));
    const notes = ok(await client.get(`${A}/notifications`)).value.filter((n: any) => JSON.stringify(n).includes("new_device"));
    expect(notes).toHaveLength(1);
    ok(await post("/auth/login", { email, password: PASSWORD }, { ...headers, "x-forwarded-for": "192.0.2.99" }));
    expect(ok(await client.get(`${A}/notifications`)).value.filter((n: any) => JSON.stringify(n).includes("new_device"))).toHaveLength(1);
    const open = ok(await owner.get(`${A}/security/sessions`)).value.filter((s: any) => s.email === email);
    expect(open.length).toBe(3);
    expect(JSON.stringify(open)).not.toMatch(/192\.0\.2|token/);
    ok(await owner.call("DELETE", `${A}/security/sessions/${open.at(-1).id}`));
    const sued = await sys.login("inhaber@suedwind.example");
    expect((await sued.call("DELETE", `${A}/security/sessions/${open[0].id}`)).status).toBe(404);
    const member = ok(await owner.get(`${A}/users`)).value.find((u: any) => u.email === email);
    expect(ok(await owner.call("POST", `${A}/security/members/${member.id}/sessions/end`)).ended).toBe(2);
    expect((await client.get(`${A}/me`)).status).toBe(401);
  });

  test("Funktionsschalter wirken auf dem Server", async () => {
    const toggle = async (key: string, enabled: boolean) => {
      const f = ok(await owner.get(`${A}/security/features`)).value.find((x: any) => x.key === key);
      return ok(await owner.call("PUT", `${A}/security/features/${key}`, { enabled }, { "if-match": `W/"${f.version}"` }));
    };
    const mara = await sys.login("mara@lindental.example");
    await toggle("bulk_export", false); await toggle("customer_portal", false);
    expect((await owner.call("PUT", `${A}/security/features/bulk_export`, { enabled: true }, { "if-match": 'W/"0"' })).status).toBe(412);
    expect((await owner.get(`${A}/exports/partners`)).body.error.code).toBe("FEATURE_OFF");
    expect((await mara.get(`${A}/me`)).status).toBe(401);
    expect((await post("/auth/login", { email: "mara@lindental.example", password: DEMO_PASSWORD })).body.error.code).toBe("FEATURE_OFF");
    await toggle("bulk_export", true); await toggle("customer_portal", true);
    expect((await mara.get(`${A}/me`)).status).toBe(200);
    expect((await owner.call("PUT", `${A}/security/features/unknown`, { enabled: true })).status).toBe(400);
  });

  test("Protokoll filtert und enthält keine Geheimnisse", async () => {
    const all = ok(await owner.get(`${A}/security/events`));
    expect(all.value.length).toBeGreaterThan(10);
    const logins = ok(await owner.get(`${A}/security/events?group=login&q=petersen`)).value;
    expect(logins.length > 0 && logins.every((e: any) => `${e.actorName}${e.subject}`.includes("Petersen"))).toBe(true);
    expect(ok(await owner.get(`${A}/security/events?from=2099-01-01`)).value).toEqual([]);
    const raw = JSON.stringify((await sys.owner.query("SELECT changes FROM audit_event WHERE entity = 'app_user' OR entity LIKE 'sso%'")).rows);
    expect(raw).not.toMatch(/totp_secret|password_hash|client_secret|recovery_code"|credential|public_key/);
  });
});

describe("Anmeldung der App (Authorization Code mit PKCE)", () => {
  const REDIRECT = "nexoraone://oauth/callback";
  const start = (values: Record<string, string> = {}) => sys.app.inject({
    method: "GET", headers: from(), url: `/oauth/authorize?${new URLSearchParams({ client_id: "nexora-ios", redirect_uri: REDIRECT, response_type: "code", state: "zustand-1234", code_challenge_method: "S256", device_name: "iPhone Test", ...values }).toString()}`,
  });
  const token = async (values: Record<string, string>, url = "/oauth/token") => {
    const res = await sys.app.inject({ method: "POST", url, payload: new URLSearchParams({ client_id: "nexora-ios", ...values }).toString(), headers: { "content-type": "application/x-www-form-urlencoded", ...from() } });
    return { status: res.statusCode, body: res.json() as any, headers: res.headers };
  };
  const bearer = (access: string, method: "GET" | "POST" | "PATCH" = "GET", url = `${A}/me`, payload?: object) => sys.app.inject({ method, url, ...(payload ? { payload } : {}), headers: { authorization: `Bearer ${access}` } });
  async function code(client: TestClient, verifier: string) {
    const res = await start({ code_challenge: createHash("sha256").update(verifier).digest("base64url") });
    expect(res.statusCode).toBe(302);
    const id = String(res.headers.location).split("/").at(-1)!;
    expect(ok(await client.get(`${A}/oauth/requests/${id}`))).toMatchObject({ deviceName: "iPhone Test" });
    const back = new URL(ok(await client.call("POST", `${A}/oauth/requests/${id}/approve`)).location);
    expect(back.searchParams.get("state")).toBe("zustand-1234");
    return back.searchParams.get("code")!;
  }
  const redeem = (value: string, verifier: string) => token({ grant_type: "authorization_code", code: value, code_verifier: verifier, redirect_uri: REDIRECT });

  test("Rücksprungadresse und PKCE sind Pflicht", async () => {
    expect((await start({ redirect_uri: "https://evil.example/" })).statusCode).toBe(400);
    expect((await start({ client_id: "fremd" })).statusCode).toBe(400);
    for (const values of [{ code_challenge: "" }, { code_challenge: "a".repeat(43), code_challenge_method: "plain" }, { code_challenge: "a".repeat(43), state: "" }] as Record<string, string>[]) {
      const res = await start(values);
      expect(String(res.headers.location)).toMatch(/^nexoraone:\/\/oauth\/callback\?error=invalid_request/);
    }
  });

  test("Token gilt mit denselben Rechten, ohne CSRF; Erneuerung rotiert; Wiederverwendung sperrt das Gerät", async () => {
    const { client, email } = await person(), verifier = randomBytes(32).toString("base64url");
    const value = await code(client, verifier);
    const first = await redeem(value, verifier);
    ok(first);
    expect(first.headers["cache-control"]).toBe("no-store");
    expect(first.body).toMatchObject({ token_type: "Bearer", expires_in: 900 });
    expect((await bearer(first.body.access_token)).json().email).toBe(email);
    expect((await bearer(first.body.access_token, "GET", `${A}/users`)).statusCode).toBe(403);
    expect((await bearer(first.body.access_token, "PATCH", `${A}/me`, { theme: "dark" })).statusCode).toBe(200);
    // Zugriffstoken taugt nicht als Cookie und Cookie nicht als Token
    expect((await new TestClient(sys.app, `nexora=${first.body.access_token}`).get(`${A}/me`)).status).toBe(401);
    expect((await bearer(client.cookie.split("=")[1]!)).statusCode).toBe(401);
    // Die App bestätigt keine heiklen Aktionen von selbst und schaltet keine weiteren Geräte frei
    expect((await bearer(first.body.access_token, "POST", `${A}/me/passkeys/options`)).json().error.code).toBe("STEP_UP_REQUIRED");

    const second = ok(await token({ grant_type: "refresh_token", refresh_token: first.body.refresh_token }));
    expect((await bearer(first.body.access_token)).statusCode).toBe(401);
    expect((await bearer(second.access_token)).statusCode).toBe(200);
    expect(ok(await client.get(`${A}/me/security`)).devices).toMatchObject([{ name: "iPhone Test" }]);
    // Altes Erneuerungstoken noch einmal: gestohlen
    expect((await token({ grant_type: "refresh_token", refresh_token: first.body.refresh_token })).body).toEqual({ error: "invalid_grant" });
    expect((await bearer(second.access_token)).statusCode).toBe(401);
    expect((await token({ grant_type: "refresh_token", refresh_token: second.refresh_token })).status).toBe(400);
    expect(ok(await client.get(`${A}/me/security`)).devices).toEqual([]);
    expect(JSON.stringify(ok(await client.get(`${A}/notifications`)).value)).toContain("token_reuse");
    const stored = JSON.stringify((await sys.owner.query("SELECT * FROM audit_event WHERE action LIKE 'app_%'")).rows);
    for (const t of [value, first.body.access_token, second.refresh_token]) expect(stored).not.toContain(t);
  });

  test("falscher Prüfwert und doppelter Code werden abgelehnt; Widerruf, Passwortwechsel und Abmelden beenden das Gerät", async () => {
    const { client } = await person(), verifier = randomBytes(32).toString("base64url");
    expect((await redeem(await code(client, verifier), randomBytes(32).toString("base64url"))).status).toBe(400);
    const value = await code(client, verifier), one = ok(await redeem(value, verifier));
    expect((await redeem(value, verifier)).status).toBe(400);
    expect((await bearer(one.access_token)).statusCode).toBe(401);
    const two = ok(await redeem(await code(client, verifier), verifier));
    ok(await token({ token: two.refresh_token }, "/oauth/revoke"));
    ok(await token({ token: "unbekannt" }, "/oauth/revoke"));
    expect((await bearer(two.access_token)).statusCode).toBe(401);
    const three = ok(await redeem(await code(client, verifier), verifier));
    expect((await bearer(three.access_token, "POST", `${A}/auth/logout`)).statusCode).toBe(200);
    expect((await token({ grant_type: "refresh_token", refresh_token: three.refresh_token })).status).toBe(400);
    const four = ok(await redeem(await code(client, verifier), verifier));
    ok(await client.call("POST", `${A}/me/password`, { currentPassword: PASSWORD, newPassword: "Noch-ein-Passwort-43" }));
    expect((await bearer(four.access_token)).statusCode).toBe(401);
    expect((await token({ grant_type: "password" })).body).toEqual({ error: "unsupported_grant_type" });
  });

  test("Kunden können keine App verbinden", async () => {
    const mara = await sys.login("mara@lindental.example");
    const res = await start({ code_challenge: "a".repeat(43) });
    expect((await mara.call("POST", `${A}/oauth/requests/${String(res.headers.location).split("/").at(-1)}/approve`)).status).toBe(403);
  });
});
