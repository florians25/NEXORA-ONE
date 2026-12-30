import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { maintenanceActive, maintenanceNotice } from "../src/modules/operations/maintenance.ts";
import { startTestSystem, type TestSystem } from "./harness.ts";

let t: TestSystem, dir: string;
const none = { state: "none", at: null, text: "" };
const write = (s: object | string) => writeFile(join(dir, "status.json"), typeof s === "string" ? s : JSON.stringify(s));
const inMinutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "nexora-wartung-"));
  t = await startTestSystem({ config: { maintenanceDir: dir } });
});
afterAll(async () => { await t?.stop(); if (dir) await rm(dir, { recursive: true, force: true }); });
beforeEach(() => rm(join(dir, "status.json"), { force: true }));

describe("Angekündigte Wartung", () => {
  const get = async () => { const r = await t.app.inject({ url: "/api/v1/maintenance" }); expect(r.statusCode).toBe(200); return r.json() as unknown; };

  test("ist ohne Anmeldung lesbar und nennt nur Zeitpunkt und Text", async () => {
    expect(await get()).toEqual(none);
    const at = inMinutes(15);
    await write({ state: "planned", kind: "update", phase: "", at, since: inMinutes(0), text: "Neue \"Funktionen\"", geheim: "x" });
    expect(await get()).toEqual({ state: "planned", at, text: "Neue \"Funktionen\"" });
  });
  test("ohne Zeitpunkt oder nach dem Beginn heißt es nur noch: in Kürze", async () => {
    await write({ state: "planned", at: "", since: inMinutes(-5) });
    expect(await get()).toEqual({ state: "planned", at: null, text: "" });
    await write({ state: "planned", at: inMinutes(-1), since: inMinutes(-20) });
    expect(await get()).toEqual({ state: "planned", at: null, text: "" });
  });
  test("liegen gebliebene, laufende und beschädigte Angaben zeigen nichts an", async () => {
    for (const s of [{ state: "planned", at: "", since: inMinutes(-61) }, { state: "planned", at: inMinutes(-61) }, { state: "planned" }, { state: "now", since: inMinutes(0) }, "{kaputt", "null", "[]"]) {
      await write(s);
      expect(await maintenanceNotice(dir)).toEqual(none);
    }
    expect(await maintenanceNotice(undefined)).toEqual(none);
  });
});

test("Während der Wartung schweigt der Alarm, nach zwei Stunden gilt sie als vergessen", async () => {
  expect(await maintenanceActive(dir)).toBe(false);
  expect(await maintenanceActive(undefined)).toBe(false);
  await writeFile(join(dir, "aktiv"), "");
  expect(await maintenanceActive(dir)).toBe(true);
  const old = new Date(Date.now() - 121 * 60_000);
  await utimes(join(dir, "aktiv"), old, old);
  expect(await maintenanceActive(dir)).toBe(false);
});

describe("Fehlerseiten", () => {
  const open = (url: string, headers: Record<string, string> = {}) => t.app.inject({ url, headers: { accept: "text/html,application/xhtml+xml,*/*;q=0.8", ...headers } });

  test("im Browser erscheint eine verständliche Seite, Programme erhalten weiter JSON", async () => {
    const page = await open("/gibt/es/nicht");
    expect(page.statusCode).toBe(404);
    expect(page.headers["content-type"]).toContain("text/html");
    expect(page.body).toContain("Seite nicht gefunden");
    expect(page.body).toContain('href="/"');
    expect((await open("/gibt/es/nicht", { "accept-language": "en" })).body).toContain("Page not found");
    const json = await t.app.inject({ url: "/gibt/es/nicht" });
    expect(json.json()).toMatchObject({ error: { code: "NOT_FOUND" } });
  });
  test("abgelaufene Sitzung führt zur Anmeldung", async () => {
    const page = await open("/api/v1/me");
    expect(page.statusCode).toBe(401);
    expect(page.body).toContain("Bitte melden Sie sich an");
  });
  test("Adressen aus der Anfrage kommen nicht in die Seite", async () => {
    expect((await open("/<script>alert(1)</script>")).body).not.toContain("<script>");
  });
  test("ein Systemfehler nennt nur eine Nummer, keine Einzelheiten", async () => {
    // Die Datenbank fällt für diese eine Anfrage aus
    const page = await brokenRequest();
    expect(page.statusCode).toBe(500);
    expect(page.body).toContain("Es ist ein Fehler aufgetreten");
    expect(page.body).toMatch(/Fehlernummer für den Support: [0-9a-f]{32}/);
    expect(page.body).not.toContain("geheime Einzelheit");
  });
  const brokenRequest = async () => {
    const db = t.db as unknown as { asAuth: unknown };
    const real = db.asAuth;
    db.asAuth = () => Promise.reject(new Error("geheime Einzelheit"));
    try { return await open("/api/v1/me", { cookie: "nexora=abc; __Host-nexora=abc" }); } finally { db.asAuth = real; }
  };
});
