import { afterAll, beforeAll, expect, test } from "vitest";
import { Secret, TOTP } from "otpauth";
import { DEMO_PASSWORD } from "../src/cli/seed.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem;
let owner: TestClient;
beforeAll(async () => { sys = await startTestSystem(); owner = await sys.login("inhaber@nordlicht.example"); });
afterAll(() => sys?.stop());

const attempt = (email: string, password: string, ip: string, extra: object = {}) =>
  sys.app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password, ...extra }, headers: { "x-forwarded-for": ip } });

test("ohne Sitzung ist jede fachliche Route gesperrt", async () => {
  for (const url of ["/api/v1/me", "/api/v1/users", "/api/v1/home", "/odata/v4/", "/odata/v4/BusinessPartners", "/odata/v4/$metadata", "/%61pi/v1/me", "/odata%2Fv4/BusinessPartners"])
    expect([url, [401, 404].includes((await sys.app.inject({ url })).statusCode)]).toEqual([url, true]);
  expect((await sys.app.inject({ method: "POST", url: "/odata/v4/$batch", headers: { "content-type": "multipart/mixed;boundary=x" }, payload: "--x--" })).statusCode).toBe(401);
});

test("Sitzungscookie ist HttpOnly und SameSite=Strict; Antworten tragen Sicherheitsheader", async () => {
  const res = await attempt("technik@nordlicht.example", DEMO_PASSWORD, "10.9.0.1");
  expect(res.cookies[0]).toMatchObject({ httpOnly: true, sameSite: "Strict", path: "/" });
  expect(res.headers["content-security-policy"]).toContain("default-src 'self'");
  expect(res.headers["cache-control"]).toBe("no-store");
});

test("Schreibzugriffe verlangen CSRF-Token und gleiche Herkunft", async () => {
  const none = await owner.raw("PATCH", "/api/v1/me", { payload: { theme: "dark" }, headers: { "x-csrf-token": "" } });
  expect([none.statusCode, none.headers["x-csrf-token"]]).toEqual([403, "Required"]);
  expect((await owner.raw("PATCH", "/api/v1/me", { payload: { theme: "dark" }, headers: { origin: "https://evil.example" } })).statusCode).toBe(403);
  expect((await owner.call("PATCH", "/api/v1/me", { theme: "dark" })).status).toBe(200);
});

test("Brute Force: fünf Fehlversuche sperren die Quelle, nicht das Konto insgesamt", async () => {
  const email = "buchhaltung@nordlicht.example";
  for (let i = 0; i < 5; i++) expect((await attempt(email, "falsches-passwort", "10.9.1.1")).statusCode).toBe(401);
  expect((await attempt(email, DEMO_PASSWORD, "10.9.1.1")).statusCode).toBe(429);
  expect((await attempt(email, DEMO_PASSWORD, "10.9.1.2")).statusCode).toBe(200);
  const [a, b] = await Promise.all([attempt("unbekannt@nordlicht.example", "x".repeat(12), "10.9.1.3"), attempt(email, "x".repeat(12), "10.9.1.4")]);
  expect(a!.body).toBe(b!.body);
});

test("Einladung: Link gilt einmal, schwache Passwörter werden abgelehnt, Rechte wirken sofort", async () => {
  const roles = (await owner.get("/api/v1/roles")).body.value as { id: string; key: string }[];
  const role = (key: string) => roles.find((r) => r.key === key)!.id;
  const created = await owner.call("POST", "/api/v1/users", { email: "Neu@Nordlicht.example", displayName: "Neu Dabei", roleIds: [role("technician")] });
  expect(created.status).toBe(201);
  const token = created.body.inviteUrl.split("/invite/")[1];
  const accept = (password: string) => sys.app.inject({ method: "POST", url: "/api/v1/auth/accept-invite", payload: { token, password } });
  expect((await accept("kurz")).json().error.details[0].code).toBe("PASSWORD_TOO_SHORT");
  const password = "ein-langer-merksatz-42";
  expect((await accept(password)).statusCode).toBe(200);
  expect((await accept(password)).json().error.code).toBe("LINK_INVALID");

  const user = await sys.login("neu@nordlicht.example", password);
  expect((await user.get("/api/v1/users")).status).toBe(403);
  const member = (await owner.get("/api/v1/users")).body.value.find((u: { email: string }) => u.email === "neu@nordlicht.example");
  expect((await owner.call("PATCH", `/api/v1/users/${member.id}`, { version: member.version, roleIds: [role("owner")] })).status).toBe(200);
  expect((await user.get("/api/v1/users")).status).toBe(200);
  expect((await owner.call("PATCH", `/api/v1/users/${member.id}`, { version: member.version, active: false })).status).toBe(412);
  expect((await owner.call("PATCH", `/api/v1/users/${member.id}`, { version: member.version + 1, active: false })).status).toBe(200);
  expect((await user.get("/api/v1/me")).status).toBe(401);
  // externe Rolle an internen Benutzer
  expect((await owner.call("POST", "/api/v1/users", { email: "x@y.example", displayName: "X", roleIds: [role("customer_admin")] })).status).toBe(422);
  expect((await owner.call("POST", "/api/v1/users", { email: "neu@nordlicht.example", displayName: "X", roleIds: [role("sales")] })).status).toBe(409);
});

test("letzter Inhaber und eigener Zugang sind geschützt", async () => {
  const me = (await owner.get("/api/v1/users")).body.value.find((u: { email: string }) => u.email === "inhaber@nordlicht.example");
  const sales = (await owner.get("/api/v1/roles")).body.value.find((r: { key: string }) => r.key === "sales").id;
  expect((await owner.call("PATCH", `/api/v1/users/${me.id}`, { version: me.version, active: false })).body.error.code).toBe("SELF_LOCKOUT");
  expect((await owner.call("PATCH", `/api/v1/users/${me.id}`, { version: me.version, roleIds: [sales] })).body.error.code).toBe("LAST_OWNER");
});

test("Rechteausweitung: Benutzerverwalter ohne Inhaberrechte kann Inhaber weder ernennen noch übernehmen", async () => {
  await sys.owner.query("UPDATE role SET permissions = '{partner.read,tenant.read,user.manage}' WHERE key = 'dispatcher'");
  const roles = (await owner.get("/api/v1/roles")).body.value as { id: string; key: string }[];
  const role = (key: string) => roles.find((r) => r.key === key)!.id;
  const { inviteUrl } = (await owner.call("POST", "/api/v1/users", { email: "dispo@nordlicht.example", displayName: "Dispo", roleIds: [role("dispatcher")] })).body;
  await sys.app.inject({ method: "POST", url: "/api/v1/auth/accept-invite", payload: { token: inviteUrl.split("/invite/")[1], password: "ein-langer-merksatz-42" } });
  const dispo = await sys.login("dispo@nordlicht.example", "ein-langer-merksatz-42");
  const users = (await dispo.get("/api/v1/users")).body.value;
  const find = (email: string) => users.find((u: { email: string }) => u.email === email);
  const boss = find("inhaber@nordlicht.example"), self = find("dispo@nordlicht.example");
  expect((await dispo.call("POST", `/api/v1/users/${boss.id}/invite`)).body.error.code).toBe("ROLE_ESCALATION");
  expect((await dispo.call("PATCH", `/api/v1/users/${self.id}`, { version: self.version, roleIds: [role("owner")] })).body.error.code).toBe("ROLE_ESCALATION");
});

test("Zwei-Faktor-Anmeldung: Aktivierung, kein Code-Replay, Wiederherstellungscode einmalig", async () => {
  const email = "technik@nordlicht.example";
  const c = await sys.login(email);
  expect((await c.call("POST", "/api/v1/me/mfa/setup", { password: "falsch" })).status).toBe(403);
  const { secret } = (await c.call("POST", "/api/v1/me/mfa/setup", { password: DEMO_PASSWORD })).body;
  const totp = new TOTP({ secret: Secret.fromBase32(secret) });
  const code = totp.generate();
  expect((await c.call("POST", "/api/v1/me/mfa/activate", { code: "000 00" })).status).toBe(422);
  const { recoveryCodes } = (await c.call("POST", "/api/v1/me/mfa/activate", { code })).body;
  expect(recoveryCodes).toHaveLength(10);
  const { rows } = await sys.owner.query("SELECT totp_secret FROM app_user WHERE email = $1", [email]);
  expect(rows[0].totp_secret).not.toContain(secret);

  expect((await attempt(email, DEMO_PASSWORD, "10.9.2.1")).json().error.code).toBe("MFA_REQUIRED");
  expect((await attempt(email, DEMO_PASSWORD, "10.9.2.1", { code })).statusCode).toBe(401); // schon verbraucht
  expect((await attempt(email, DEMO_PASSWORD, "10.9.2.1", { code: totp.generate({ timestamp: Date.now() + 30_000 }) })).statusCode).toBe(200);
  expect((await attempt(email, DEMO_PASSWORD, "10.9.2.1", { code: recoveryCodes[0] })).statusCode).toBe(200);
  expect((await attempt(email, DEMO_PASSWORD, "10.9.2.1", { code: recoveryCodes[0] })).statusCode).toBe(401);
  expect((await c.call("POST", "/api/v1/me/mfa/disable", { password: DEMO_PASSWORD })).status).toBe(200);
});

test("Passwortwechsel beendet andere Sitzungen; Abmelden macht das Cookie wertlos", async () => {
  const email = "buchhaltung@nordlicht.example";
  const [a, b] = [await sys.login(email), await sys.login(email)];
  expect((await a.get("/api/v1/me/sessions")).body.value.length).toBeGreaterThanOrEqual(2);
  expect((await a.call("POST", "/api/v1/me/password", { currentPassword: DEMO_PASSWORD, newPassword: "ein-ganz-anderer-satz" })).status).toBe(200);
  expect([(await a.get("/api/v1/me")).status, (await b.get("/api/v1/me")).status]).toEqual([200, 401]);
  expect((await a.call("POST", "/api/v1/auth/logout")).status).toBe(200);
  expect((await a.get("/api/v1/me")).status).toBe(401);
});

test("abgelaufene und untätige Sitzungen enden", async () => {
  const c = await sys.login("h.voss@voss-partner.example");
  await sys.owner.query("UPDATE app_session SET last_seen_at = now() - interval '9 hours' WHERE user_id = (SELECT id FROM app_user WHERE email = 'h.voss@voss-partner.example')");
  expect((await c.get("/api/v1/me")).status).toBe(401);
});

test("Mandantenwechsel nur in eigene Mandanten; Reset bei mehreren Mandanten gesperrt", async () => {
  const other = (await sys.owner.query("SELECT id FROM tenant WHERE name LIKE 'Südwind%'")).rows[0].id;
  expect((await owner.call("POST", "/api/v1/auth/switch-tenant", { tenantId: other })).status).toBe(404);
  await sys.owner.query(
    `WITH m AS (INSERT INTO membership (tenant_id, user_id) SELECT $1, id FROM app_user WHERE email = 'inhaber@nordlicht.example' RETURNING id)
     INSERT INTO membership_role SELECT $1, m.id, r.id FROM m, role r WHERE r.tenant_id = $1 AND r.key = 'sales'`.replace("SELECT $1, id FROM", "SELECT $1::uuid, id FROM"), [other]);
  const sued = await sys.login("inhaber@suedwind.example");
  const kim = (await sued.get("/api/v1/users")).body.value.find((u: { email: string }) => u.email === "inhaber@nordlicht.example");
  expect((await sued.call("POST", `/api/v1/users/${kim.id}/invite`)).body.error.code).toBe("USER_SHARED");
  expect((await owner.call("POST", "/api/v1/auth/switch-tenant", { tenantId: other })).status).toBe(200);
  expect((await owner.get("/api/v1/me")).status).toBe(401); // alte Sitzung ist beendet
});
