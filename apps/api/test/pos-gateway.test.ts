import type { FastifyInstance } from "fastify";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { buildApp } from "../src/app.ts";
import { DEMO_PASSWORD } from "../src/cli/seed.ts";
import { loadConfig } from "../src/config.ts";
import { buildGateway } from "../src/portal/gateway.ts";
import { allowed } from "../src/pos/routes.ts";
import { startTestSystem, type TestSystem } from "./harness.ts";

const POS = "https://kasse.nordlicht.example", ID = "0b0c4f0e-1111-4222-8333-444455556666", json = { "content-type": "application/json", origin: POS };
let t: TestSystem, api: FastifyInstance, gateway: FastifyInstance, dist: string, base: string;
beforeAll(async () => {
  dist = await mkdtemp(join(tmpdir(), "nexora-pos-"));
  await writeFile(join(dist, "index.html"), "<title>Kasse</title>");
  t = await startTestSystem({ config: { publicUrl: new URL("https://intern.nordlicht.example"), posAddress: new URL(POS), posDist: dist }, webDist: dist });
  api = await buildApp({ ...t.config, site: "pos", webDist: undefined }, t.db);
  await api.listen({ host: "127.0.0.1", port: 0 });
  gateway = await buildGateway({ apiUrl: new URL(`http://127.0.0.1:${(api.server.address() as AddressInfo).port}`), allowed, dist, isSecure: true, logLevel: "silent" });
  await gateway.listen({ host: "127.0.0.1", port: 0 });
  base = `http://127.0.0.1:${(gateway.server.address() as AddressInfo).port}`;
});
afterAll(async () => { await gateway?.close(); await api?.close(); await t?.stop(); await rm(dist, { recursive: true, force: true }); });
const login = (email: string) => fetch(`${base}/api/v1/auth/login`, { method: "POST", headers: json, body: JSON.stringify({ email, password: DEMO_PASSWORD }) });

test("Freigabeliste deckt die Aufrufe der Kasse, sonst nichts", async () => {
  const code = await readFile(resolve(import.meta.dirname, "../../pos/src/lib/api.ts"), "utf8"), calls = [...code.matchAll(/(?:"(GET|POST|PUT|PATCH)", *)?`\$\{C\}([^`?]*)/g)];
  expect(calls.length).toBeGreaterThan(25);
  for (const [, method = "GET", path] of calls) expect(allowed(method, `/api/v1/cash${path!.replace(/\$\{[^}]*\}/g, ID)}`), path).toBe(true);
  // Andere Dateien der Kasse rufen nur Anmeldung und Bestätigung auf
  for (const file of (await readdir(resolve(import.meta.dirname, "../../pos/src"), { recursive: true })).filter((f) => /\.tsx?$/.test(f) && f !== join("lib", "api.ts")))
    for (const [, method, path] of (await readFile(resolve(import.meta.dirname, "../../pos/src", file), "utf8")).matchAll(/"(GET|POST|PUT|PATCH|DELETE)", "(\/api[^"]*)"/g)) expect(allowed(method!, path!), path).toBe(true);
  for (const [method, url] of [["GET", "/api/v1/users"], ["GET", "/odata/v4/BusinessPartners"], ["POST", "/api/v1/finance/payments"], ["GET", "/api/v1/cash/../users"], ["GET", "/api/v1/cash/%2e%2e/users"], ["PATCH", "/api/v1/me"], ["POST", "/api/v1/auth/accept-invite"]] as const) expect(allowed(method, url), url).toBe(false);
});
test("Mitarbeitende melden sich mit eigenem Cookie an, Kunden nicht", async () => {
  const res = await login("vertrieb@nordlicht.example"), cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  expect([res.status, cookie]).toEqual([200, expect.stringMatching(/__Host-nexora-pos=/)]);
  expect((await fetch(`${base}/api/v1/cash/registers`, { headers: { cookie } })).status).toBe(200);
  expect((await fetch(`${base}/api/v1/users`, { headers: { cookie } })).status).toBe(404);
  // Sitzungen der Hauptanwendung und der Kasse gelten nicht füreinander, solange niemand das Cookie umbenennt
  expect((await t.app.inject({ url: "/api/v1/me", headers: { cookie } })).statusCode).toBe(401);
  const customer = await login("mara@lindental.example");
  expect([customer.status, (await customer.json() as { error: { code: string } }).error.code]).toEqual([403, "LOGIN_PORTAL"]);
});
test("Seite, Weiterleitung und Adressen", async () => {
  expect(await (await fetch(`${base}/`)).text()).toContain("Kasse");
  const old = await t.app.inject({ url: "/kasse/" });
  expect([old.statusCode, old.headers.location]).toEqual([302, `${POS}/`]);
  const env = { DATABASE_URL: "postgres://x", APP_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"), PUBLIC_URL: "https://a.example", PORTAL_URL: "https://b.example" };
  expect(loadConfig({ ...env, POS_URL: "https://c.example" }).posAddress?.href).toBe("https://c.example/");
  for (const POS_URL of ["https://a.example", "https://b.example"]) expect(() => loadConfig({ ...env, POS_URL })).toThrow(/POS_URL/);
});
