import { request } from "node:http";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Api } from "../src/api.ts";
import { App, FormView } from "../src/app.ts";
import { Screen, S } from "../src/screen.ts";
import { displayOpen, runDisplay } from "../src/display.ts";
import { secondScreen } from "../src/place.ts";
import { attachWindow, browsers, framer, inputs, windowArgs } from "../src/window.ts";

const app = new App(new Api("http://127.0.0.1:1"));
let base = "", start = "", cookie = "", detach: () => Promise<void>;
const call = (method: string, path: string, headers: Record<string, string> = {}, body = "") => new Promise<{ status: number; headers: Record<string, unknown>; text: string }>((resolve, reject) => {
  const url = new URL(path, base), r = request(url, { method, headers }, (res) => { let text = ""; if (path === "/out") { resolve({ status: res.statusCode!, headers: res.headers, text }); return; } res.setEncoding("utf8").on("data", (d: string) => { text += d; }).on("end", () => { resolve({ status: res.statusCode!, headers: res.headers, text }); }); });
  r.once("error", reject); r.end(body);
});
const send = (list: unknown, more: Record<string, string> = {}) => call("POST", "/in", { cookie, origin: base, "content-type": "application/json", ...more }, JSON.stringify(list));

beforeAll(async () => {
  process.env.NEXORA_CONFIG_DIR = mkdtempSync(join(tmpdir(), "nexora-")); process.env.NEXORA_FENSTER = "adresse";
  const print = vi.spyOn(process.stdout, "write").mockImplementation((s) => { const m = /http:\/\/127\.0\.0\.1:\d+(\/start\/\S+)/.exec(String(s)); if (m) { base = new URL(m[0]).origin; start = m[1]!; } return true; });
  const opened = attachWindow(app);
  while (!start) await new Promise((r) => { setTimeout(r, 5); });
  print.mockRestore();
  expect((await call("GET", "/")).status).toBe(403);
  const first = await call("GET", start);
  expect(first.status).toBe(303); expect(String(first.headers["set-cookie"])).toContain("HttpOnly; SameSite=Strict");
  cookie = String(first.headers["set-cookie"]).split(";")[0]!;
  expect((await send([{ size: [120, 40] }])).status).toBe(204);
  detach = await opened;
});
afterAll(async () => { await detach(); delete process.env.NEXORA_FENSTER; });

describe("Eigenes Fenster", () => {
  it("öffnet nur einmal und nur für dieses Programm", async () => {
    expect((await call("GET", start)).status).toBe(403);
    expect((await call("GET", "/", { cookie: "nexora=falsch" })).status).toBe(403);
    expect((await call("GET", "/", { cookie, host: "fremd.example" })).status).toBe(403);
    expect((await send([], { origin: "https://fremd.example" })).status).toBe(403);
    expect((await call("POST", "/in", { cookie, "content-type": "application/json" }, "[]")).status).toBe(404);
    const page = await call("GET", "/", { cookie });
    expect(page.status).toBe(200); expect(page.text).toContain("page.js"); expect(String(page.headers["content-security-policy"])).toContain("default-src 'none'");
    for (const f of ["/page.js", "/page.css", "/icon.svg", "/mono.ttf"]) expect((await call("GET", f, { cookie })).status, f).toBe(200);
    expect((await call("GET", "/__proto__", { cookie })).status).toBe(404);
  });
  it("übernimmt Größe, Tasten und Text der Reihe nach", async () => {
    expect([app.screen.width, app.screen.height]).toEqual([120, 40]);
    const got = vi.fn(async (v: Record<string, unknown>) => v), view = new FormView("Probe", [{ key: "a", label: "A" }, { key: "b", label: "B" }], got, "Sichern"), done = app.open(view);
    await send([{ text: "Ä@" }, { text: "xy" }, { key: { name: "enter" } }, { text: "2" }]); await send([{ key: { name: "f10" } }]);
    expect(await done).toEqual({ a: "Ä@xy", b: "2" });
  });
  it("lehnt Fremdes ab", async () => {
    expect((await send({ key: "x" })).status).toBe(400);
    expect((await call("POST", "/in", { cookie, origin: base, "content-type": "application/json" }, "{")).status).toBe(400);
    expect(inputs('[{"key":{"name":"rm -rf"}},{"size":[1,9]},{"size":["a",3]},{"text":"a\\u001b[A"}]')).toEqual({ keys: [{ name: "a", text: "a" }, { name: "[", text: "[" }, { name: "a", text: "A" }], size: undefined });
  });
  it("endet mit dem Fenster", async () => {
    const quit = vi.fn(); app.onQuit = quit;
    await call("POST", "/bye", { cookie, origin: base });
    await vi.waitFor(() => { expect(quit).toHaveBeenCalledOnce(); }, 6000);
  }, 10_000);
  it("schickt nur, was sich geändert hat", () => {
    const f = framer(), s = new Screen(80, 25); s.fill(0, 0, 80, 25, S.desk);
    expect(f.frame(s)).toMatchObject({ width: 80, height: 25 }); expect(f.frame(s)).toBeNull();
    const t = new Screen(80, 25); t.fill(0, 0, 80, 25, S.desk); t.put(3, 2, "Neu", S.strong);
    expect(f.frame(t)).toEqual({ runs: [[3, 2, "Neu", 14, 1]], cursor: null });
    f.reset(); expect(f.frame(t)).toMatchObject({ width: 80 });
  });
  it("zeigt die Kundenanzeige mit 40 × 11 Zeichen", async () => {
    mkdirSync(join(process.env.NEXORA_CONFIG_DIR!, "Nexora"), { recursive: true }); writeFileSync(join(process.env.NEXORA_CONFIG_DIR!, "Nexora", "anzeige.json"), JSON.stringify({ state: "sale", company: "Beispiel GmbH", lines: [{ quantity: "1 Stück", text: "Toner", gross: "79,90" }], discount: "", gross: "79,90", given: "", change: "" }));
    const own = new App(new Api("http://127.0.0.1:1")), print = vi.spyOn(process.stdout, "write"); let url = "";
    print.mockImplementation((s) => { url ||= /http:\/\/\S+\/start\/\S+/.exec(String(s))?.[0] ?? ""; return true; });
    const opened = attachWindow(own, "Nexora One - Kundenanzeige", true);
    while (!url) await new Promise((r) => { setTimeout(r, 5); });
    print.mockRestore();
    const at = new URL(url), first = await fetch(at, { redirect: "manual" }), headers = { cookie: first.headers.get("set-cookie")!.split(";")[0]!, origin: at.origin, "content-type": "application/json" };
    expect((await fetch(`${at.origin}/in`, { method: "POST", headers, body: '[{"size":[40,11]}]' })).status).toBe(204);
    const close = await opened, end = runDisplay(own), rows = () => own.screen.text().split("\n");
    expect([own.screen.width, own.screen.height]).toEqual([40, 11]);
    expect(rows()[0]).toContain("Beispiel GmbH"); expect(rows().join("\n")).toMatch(/1\s+Toner\s+79,90/); expect(rows().at(-1)).toMatch(/S U M M E.*7 9 , 9 0/);
    expect(displayOpen()).toBe(true); end(); expect(displayOpen()).toBe(false); await close();
  });
  it("erkennt den zweiten Bildschirm, auch links vom ersten", () => {
    expect(secondScreen("True 0 0\r\nFalse -1024 120\r\n")).toEqual({ x: -1024, y: 120 });
    expect(secondScreen("True 0 0\r\n")).toBeNull();
  });
  it("sucht Edge vor Chrome und gibt ihm ein eigenes Profil", () => {
    const list = browsers({ "ProgramFiles(x86)": "C:/P86", ProgramFiles: "C:/P" });
    expect(list[0]).toContain("msedge.exe"); expect(list.at(-1)).toContain("chrome.exe"); expect(list).toHaveLength(4);
    expect(windowArgs("http://127.0.0.1:1/start/x", "C:/Profil")).toEqual(expect.arrayContaining(["--app=http://127.0.0.1:1/start/x", "--user-data-dir=C:/Profil"]));
  });
});
