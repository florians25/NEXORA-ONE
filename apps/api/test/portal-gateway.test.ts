import type { FastifyInstance } from "fastify";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { buildApp } from "../src/app.ts";
import { DEMO_PASSWORD } from "../src/cli/seed.ts";
import { loadConfig, portalUrl } from "../src/config.ts";
import { buildGateway } from "../src/portal/gateway.ts";
import { allowed } from "../src/portal/routes.ts";
import { startTestSystem, type TestSystem } from "./harness.ts";

const PORTAL = "https://portal.nordlicht.example", ID = "0b0c4f0e-1111-4222-8333-444455556666";
let t: TestSystem, api: FastifyInstance, gateway: FastifyInstance, dist: string, base: string;

beforeAll(async () => {
  dist = await mkdtemp(join(tmpdir(), "nexora-portal-"));
  await mkdir(join(dist, "assets"));
  await writeFile(join(dist, "index.html"), "<title>Portal</title>");
  await writeFile(join(dist, "assets/a.js"), "1");
  t = await startTestSystem({ config: { publicUrl: new URL("https://intern.nordlicht.example"), portalAddress: new URL(PORTAL) }, webDist: dist, portalDist: dist });
  api = await buildApp({ ...t.config, site: "portal", webDist: undefined }, t.db);
  await api.listen({ host: "127.0.0.1", port: 0 });
  gateway = await buildGateway({ apiUrl: new URL(`http://127.0.0.1:${(api.server.address() as AddressInfo).port}`), allowed, dist, isSecure: true, logLevel: "silent" });
  await gateway.listen({ host: "127.0.0.1", port: 0 });
  base = `http://127.0.0.1:${(gateway.server.address() as AddressInfo).port}`;
});
afterAll(async () => { await gateway?.close(); await api?.close(); await t?.stop(); await rm(dist, { recursive: true, force: true }); });

const json = { "content-type": "application/json", origin: PORTAL };
const login = (email: string, headers: Record<string, string> = json) => fetch(`${base}/api/v1/auth/login`, { method: "POST", headers, body: JSON.stringify({ email, password: DEMO_PASSWORD }) });
async function customer(email = "mara@lindental.example") {
  const res = await login(email);
  expect(res.status).toBe(200);
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const csrf = (await fetch(`${base}/api/v1/me`, { headers: { cookie, "x-csrf-token": "Fetch" } })).headers.get("x-csrf-token")!;
  return { cookie, csrf, send: (method: string, path: string, body?: string | Buffer<ArrayBuffer>, headers: Record<string, string> = json) => fetch(base + path, { method, headers: { ...headers, cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body }) }) };
}

describe("Freigabeliste", () => {
  test("deckt jeden Aufruf im Quelltext des Portals", async () => {
    const root = resolve(import.meta.dirname, "../../portal/src"), missing: string[] = [];
    let seen = 0;
    for (const file of (await readdir(root, { recursive: true })).filter((f) => /\.tsx?$/.test(f))) {
      const code = await readFile(join(root, file), "utf8");
      const constants = Object.fromEntries([...code.matchAll(/\b([A-Z]+) = "(\/(?:api|odata)[^"]*)"/g)].map((m) => [m[1]!, m[2]!]));
      for (const m of code.matchAll(/(?:"(GET|POST|PUT|PATCH|DELETE)", *)?[`"]((?:\$\{[A-Z]+\}|\/api\/|\/odata\/)[^`"?]*)/g)) {
        const path = m[2]!.replace(/\$\{([A-Z]+)\}/g, (all, name: string) => constants[name] ?? all);
        if (!/^\/(api|odata)/.test(path) || path.includes("${path}") || path.includes("${ask.path}") || Object.values(constants).includes(path) && !m[1]) continue;
        const url = path.replace(/public\/status\/\$\{\w+\}/, `public/status/${"a".repeat(43)}`).replace(/\$\{f\.source\}/, "file").replace(/\$\{p\.event\}/, "ticket_created").replace(/\$\{[^}]*\}?/g, ID).replace(/\(+[^()]*$/, `(${ID})`);
        seen++;
        if (!allowed(m[1] ?? "GET", url)) missing.push(`${file}: ${m[1] ?? "GET"} ${url}`);
      }
    }
    expect(missing).toEqual([]);
    expect(seen).toBeGreaterThan(60);
  });
  test("lässt nichts Internes und keine Umwege durch", () => {
    for (const [method, url] of [
      ["GET", "/api/v1/users"], ["GET", "/api/v1/tenant"], ["GET", "/api/v1/finance/invoices"], ["GET", "/odata/v4/Invoices"], ["GET", "/odata/v4/$metadata"], ["POST", "/odata/v4/$batch"],
      ["POST", "/odata/v4/Tickets"], ["PATCH", `/odata/v4/Tickets(${ID})`], ["DELETE", `/odata/v4/Tickets(${ID})`], ["GET", `/odata/v4/Tickets(${ID})/Messages/x`], ["GET", "/api/openapi.json"], ["GET", "/api/v1/calendar.ics"],
      ["GET", "/api/v1/portal/../users"], ["GET", "/api/v1/portal/%2e%2e/users"], ["GET", "/api/v1/portal/..%2fusers"], ["GET", "/api/v1/me/../users"], ["GET", "//api/v1/me"], ["GET", "/api/v1/me/./x"], ["GET", "/api/v1/me\\x"],
    ] as const) expect(allowed(method, url), `${method} ${url}`).toBe(false);
    expect(allowed("GET", "/api/v1/me?x=/../users")).toBe(true);
  });
});

describe("Kundenportal unter eigener Adresse", () => {
  test("Kunden melden sich dort an, bekommen ein eigenes Cookie und sehen ihre Daten", async () => {
    const c = await customer();
    expect(c.cookie).toMatch(/__Host-nexora-portal=/);
    expect(c.cookie).not.toMatch(/__Host-nexora=/);
    const me = await (await c.send("GET", "/api/v1/me")).json() as { external: boolean; partner: { name: string } };
    expect(me).toMatchObject({ external: true });
    expect((await c.send("GET", "/api/v1/portal/home")).status).toBe(200);
    // Von außen gibt es die übrige Schnittstelle nicht, in der Anwendung sehr wohl
    const beyond = await c.send("GET", "/api/v1/users");
    expect([beyond.status, (await beyond.json() as { error: { code: string } }).error.code]).toEqual([404, "NOT_FOUND"]);
  });
  test("Anliegen mit Anhang: Inhalte laufen unverändert durch", async () => {
    const c = await customer();
    const made = await c.send("POST", "/api/v1/portal/tickets", JSON.stringify({ type: "incident", title: "Über das getrennte Portal", description: "Test", siteId: null, deviceIds: [], impact: 3, urgency: 3 }));
    expect(made.status).toBe(201);
    const { id: ticket } = await made.json() as { id: string };
    const content = Buffer.from("Größe zählt\n".repeat(5000));
    const up = await c.send("POST", `/api/v1/tickets/${ticket}/attachments?fileName=notiz.txt`, content, { origin: PORTAL, "content-type": "application/octet-stream" });
    expect(up.status, await up.clone().text()).toBe(201);
    const { id } = await up.json() as { id: string };
    const back = await c.send("GET", `/api/v1/attachments/${id}/content`);
    expect(Buffer.from(await back.arrayBuffer()).equals(content)).toBe(true);
  });
  test("Mitarbeitende kommen dort nicht hinein, Kunden nicht in die interne Anwendung", async () => {
    const staff = await login("inhaber@nordlicht.example");
    expect([staff.status, (await staff.json() as { error: { code: string } }).error.code, staff.headers.getSetCookie()]).toEqual([403, "LOGIN_STAFF", []]);
    await expect(t.login("mara@lindental.example")).rejects.toThrow(/403.*LOGIN_PORTAL/);
    // Falsches Passwort verrät nicht, zu welcher Seite ein Zugang gehört
    const wrong = await fetch(`${base}/api/v1/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email: "inhaber@nordlicht.example", password: "falsch-falsch-1" }) });
    expect((await wrong.json() as { error: { code: string } }).error.code).toBe("AUTH_INVALID");
    // Eine interne Sitzung gilt im Portal auch dann nicht, wenn jemand ihr Cookie umbenennt, und umgekehrt
    const owner = await t.login("inhaber@nordlicht.example"), token = owner.cookie.split("=")[1]!;
    expect((await fetch(`${base}/api/v1/me`, { headers: { cookie: `__Host-nexora-portal=${token}` } })).status).toBe(401);
    const c = await customer(), theirs = /nexora-portal=([^;]+)/.exec(c.cookie)![1]!;
    expect((await t.app.inject({ url: "/api/v1/me", headers: { cookie: `__Host-nexora=${theirs}` } })).statusCode).toBe(401);
  });
  test("fremde Herkunft wird abgelehnt, auch die der internen Anwendung", async () => {
    for (const origin of ["https://intern.nordlicht.example", "https://boese.example"]) expect((await login("mara@lindental.example", { ...json, origin })).status).toBe(403);
  });
  test("Seiten, alte Adressen und Links", async () => {
    const page = await fetch(`${base}/`);
    expect(await page.text()).toContain("Portal");
    expect(page.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect((await fetch(`${base}/assets/a.js`)).headers.get("cache-control")).toContain("immutable");
    expect((await fetch(`${base}/portal/`, { redirect: "manual" })).headers.get("location")).toBe("/");
    expect((await fetch(`${base}/../../package.json`)).status).toBe(404);
    const old = await t.app.inject({ url: "/portal/" });
    expect([old.statusCode, old.headers.location]).toEqual([302, `${PORTAL}/`]);
    expect(portalUrl(t.config, "tickets")).toBe(`${PORTAL}/#/tickets`);
    expect(portalUrl({ publicUrl: t.config.publicUrl }, "tickets")).toBe("https://intern.nordlicht.example/portal/#/tickets");
  });
});

test("Weitergereicht wird nur Nötiges; steht die Anwendung, antwortet der Dienst selbst", async () => {
  let got: http.IncomingHttpHeaders = {};
  const stub = http.createServer((req, res) => { got = req.headers; res.setHeader("connection", "close"); res.end("{}"); });
  await new Promise<void>((done) => { stub.listen(0, "127.0.0.1", done); });
  const alone = await buildGateway({ apiUrl: new URL(`http://127.0.0.1:${(stub.address() as AddressInfo).port}`), allowed, dist, isSecure: false, logLevel: "silent" });
  try {
    const url = await alone.listen({ host: "127.0.0.1", port: 0 });
    await fetch(`${url}/api/v1/me`, { headers: { authorization: "Bearer abcdefghijklmnopqrstuvwxyz", "x-internal": "1", "x-forwarded-for": "203.0.113.7", cookie: "a=b" } });
    expect(got).toMatchObject({ cookie: "a=b", "x-forwarded-for": "203.0.113.7, 127.0.0.1" });
    expect(got.authorization).toBeUndefined();
    expect(got["x-internal"]).toBeUndefined();
    await new Promise((done) => { stub.close(done); stub.closeAllConnections(); });
    expect((await fetch(`${url}/readyz`)).status).toBe(503);
    const down = await fetch(`${url}/api/v1/me`);
    expect([down.status, (await down.json() as { error: { code: string } }).error.code]).toEqual([503, "UNAVAILABLE"]);
    expect((await fetch(`${url}/`)).status).toBe(200);
  } finally { await alone.close(); stub.close(); }
});

test("Während einer Wartung zeigt der Dienst die Wartungsseite", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nexora-wartung-"));
  const port = (api.server.address() as AddressInfo).port;
  const site = await buildGateway({ apiUrl: new URL(`http://127.0.0.1:${port}`), allowed, dist, maintenanceDir: dir, isSecure: true, logLevel: "silent" });
  try {
    await writeFile(join(dir, "index.html"), "<title>Wartung</title>");
    const url = await site.listen({ host: "127.0.0.1", port: 0 });
    expect([(await fetch(`${url}/`)).status, (await fetch(`${url}/readyz`)).status, (await fetch(`${url}/wartung/status.json`)).status]).toEqual([200, 200, 404]);
    // Die Statusseite liegt unter ihrer festen Adresse, ohne Anmeldung
    const fixed = await fetch(`${url}/status`), slash = await fetch(`${url}/status/`, { redirect: "manual" }), long = await fetch(`${url}/portal/status`, { redirect: "manual" });
    expect([fixed.status, fixed.headers.get("content-type"), slash.status, slash.headers.get("location"), long.status, long.headers.get("location")]).toEqual([200, expect.stringContaining("text/html"), 308, "/status", 308, "/status"]);
    await writeFile(join(dir, "aktiv"), "");
    await writeFile(join(dir, "status.json"), JSON.stringify({ state: "now" }));
    const page = await fetch(`${url}/`);
    expect([page.status, await page.text(), page.headers.get("content-security-policy")]).toEqual([503, "<title>Wartung</title>", expect.stringContaining("script-src 'unsafe-inline'")]);
    expect([(await fetch(`${url}/readyz`)).status, await (await fetch(`${url}/wartung/status.json`)).json()]).toEqual([503, { state: "now" }]);
    expect((await fetch(`${url}/wartung/aktiv`)).status).toBe(404);
  } finally { await site.close(); await rm(dir, { recursive: true, force: true }); }
});

test("Einstellungen werden beim Start geprüft", () => {
  const env = { DATABASE_URL: "postgres://x", APP_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"), PUBLIC_URL: "https://x.example" };
  expect(loadConfig(env).portalAddress).toBeUndefined();
  expect(loadConfig({ ...env, PORTAL_URL: "https://portal.x.example" })).toMatchObject({ portalAddress: new URL("https://portal.x.example"), portalApiPort: 3001 });
  expect(() => loadConfig({ ...env, PORTAL_URL: "https://x.example/portal" })).toThrow(/PORTAL_URL/);
  expect(() => loadConfig({ ...env, NODE_ENV: "production", PORTAL_URL: "http://portal.x.example" })).toThrow(/https/);
});
