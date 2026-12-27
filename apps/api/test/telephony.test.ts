import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, expect, test } from "vitest";
import { callNumber, fillDial } from "../src/modules/desk/telephony.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

// Ersatzanlage: geprüft ist die eigene Schnittstelle, keine echte Telefonanlage
let sys: TestSystem, pbx: Server, host: string, answer = 200;
let nord: TestClient, tech: TestClient, sued: TestClient, mara: TestClient;
let source: { id: string; key: string }, techId: string, bakery: string;
const seen: { method: string; url: string; body: string; auth: string; type: string }[] = [];
const S = "/api/v1/telephony/sources", D = "/api/v1/desk", any = { "if-match": "*" };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const one = async (sql: string, values: unknown[] = []): Promise<Json> => (await sys.owner.query(sql, values)).rows[0];
const code = async (call: Promise<{ status: number; body: Json }>) => { const r = await call; return [r.status, r.body.error?.code, ...(r.body.error?.details ?? []).map((d: Json) => d.target ?? d.field)]; };
const event = async (values: Record<string, string>, more: { method?: "GET" | "POST"; json?: boolean; key?: string; id?: string } = {}) => {
  const url = `/api/v1/telephony/${more.id ?? source.id}/events?key=${more.key ?? source.key}`;
  if (more.method === "POST") return (await sys.app.inject({ method: "POST", url, payload: more.json ? JSON.stringify(values) : new URLSearchParams(values).toString(), headers: { "content-type": more.json ? "application/json" : "application/x-www-form-urlencoded" } })).statusCode;
  return (await sys.app.inject({ method: "GET", url: `${url}&${new URLSearchParams(values)}` })).statusCode;
};
const incoming = async (who = nord): Promise<Json[]> => (await who.get(`${D}/incoming`)).body.value;
const missed = async () => (await one("SELECT count(*)::int AS n FROM service_call WHERE outcome = 'missed'")).n as number;

beforeAll(async () => {
  pbx = createServer((req, res) => { let body = ""; req.on("data", (d) => (body += d)); req.on("end", () => { seen.push({ method: req.method!, url: req.url!, body, auth: req.headers.authorization ?? "", type: req.headers["content-type"] ?? "" }); res.writeHead(answer).end("{}"); }); });
  await new Promise<void>((r) => pbx.listen(0, "127.0.0.1", r));
  host = `127.0.0.1:${(pbx.address() as { port: number }).port}`;
  sys = await startTestSystem({ config: { outboundPrivateHosts: new Set([host]) } });
  [nord, tech, sued, mara] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient];
  techId = (await one("SELECT id FROM app_user WHERE email = 'technik@nordlicht.example'")).id;
  bakery = (await one("SELECT id FROM business_partner WHERE name LIKE 'Bäckerei%'")).id;
});
afterAll(async () => { await sys?.stop(); pbx?.close(); });

test("Rufnummern aus Anlagen und Platzhalter", () => {
  expect(["sip:0305550101@pbx.example;transport=udp", "<sip:+49305550101@x>", "tel:+49 30 555-0101", "anonymous", "", "sip:anonymous@anonymous.invalid", "1"].map(callNumber)).toEqual(["0305550101", "+49305550101", "+49305550101", "", "", "", ""]);
  const v = { number: '+49 "1"&', extension: "a/b" };
  expect(fillDial("https://x.example/{extension}?n={number}&k={other}", v, "url")).toBe("https://x.example/a%2Fb?n=%2B49%20%221%22%26&k={other}");
  expect(JSON.parse(fillDial('{"n":"{number}"}', v, "json"))).toEqual({ n: v.number });
});

test("Einrichten: nur Verwalter, Schlüssel einmalig, Zugangsdaten nie lesbar", async () => {
  expect((await nord.get(`${D}/incoming`)).body).toEqual({ enabled: false, dial: false, value: [] });
  expect((await tech.call("POST", S, { name: "x" })).status).toBe(403);
  const made = await nord.call("POST", S, { name: "Büro", dialUrl: `http://${host}/calls`, dialBody: '{"from":"{extension}","to":"{number}"}', dialAuth: "Basic Z2VoZWlt" });
  expect(made.status).toBe(201);
  source = made.body;
  const row = await one("SELECT * FROM telephony_source WHERE id = $1", [source.id]);
  for (const text of [JSON.stringify(row), JSON.stringify((await sys.owner.query("SELECT changes FROM audit_event WHERE entity = 'telephony_source'")).rows), JSON.stringify((await nord.get("/odata/v4/TelephonySources")).body)]) {
    expect(text).not.toContain("Z2VoZWlt");
    expect(text).not.toContain(source.key);
  }
  expect(await code(nord.call("POST", S, { name: "b", dialUrl: "http://10.0.0.1/{number}" }))).toEqual([422, "VALIDATION", "dialUrl"]);
  expect(await code(nord.call("POST", S, { name: "b", dialUrl: "https://{extension}.example.com/{number}" }))).toEqual([422, "VALIDATION", "dialUrl"]);
  expect(await code(nord.call("POST", S, { name: "b", dialUrl: "https://pbx.example.com/", dialBody: "{\"a\":}" }))).toEqual([422, "VALIDATION", "dialUrl", "dialBody"]);
  // Gespeicherte Zugangsdaten gehen nicht an einen anderen Rechner
  expect(await code(nord.call("PUT", `${S}/${source.id}`, { name: "Büro", dialUrl: "https://boese.example.com/{number}" }, any))).toEqual([422, "VALIDATION", "dialAuth"]);
  expect((await nord.call("PUT", `${S}/${source.id}`, { name: "Büro" })).status).toBe(428);
  expect((await sued.call("PUT", `${S}/${source.id}`, { name: "Büro" }, any)).status).toBe(404);
  const O = "/odata/v4/TelephonyExtensions";
  expect((await nord.call("POST", O, { SourceID: source.id, Extension: "20", UserID: techId })).status).toBe(201);
  expect((await nord.call("POST", O, { SourceID: source.id, Extension: "a b", UserID: techId })).status).toBe(422);
  expect((await nord.call("POST", O, { SourceID: source.id, Extension: "21", UserID: (await one("SELECT id FROM app_user WHERE email = 'mara@lindental.example'")).id })).status).toBe(422);
  expect((await sued.get(O)).body.value).toEqual([]);
});

test("Falscher Schlüssel, fremde Kennung und unbekanntes Ereignis werden abgewiesen", async () => {
  expect(await event({ event: "ringing", number: "0305550101" }, { key: "falsch" })).toBe(401);
  expect(await event({ event: "ringing", number: "0305550101" }, { id: "11111111-1111-4111-8111-111111111111" })).toBe(401);
  expect(await event({ event: "boom", number: "0305550101" })).toBe(422);
  expect(await incoming()).toEqual([]);
});

test("Klingeln zeigt den Kunden, eine eigene Durchwahl nur der Person; Übernehmen zählt nicht als verpasst", async () => {
  const before = await missed();
  expect(await event({ event: "ringing", number: "sip:0305550101@pbx", call: "A1" })).toBe(204);
  expect(await event({ event: "ringing", number: "0305550101", call: "A1", extension: "11" })).toBe(204);
  const calls = await incoming();
  expect(calls).toMatchObject([{ number: "0305550101", name: "Bäckerei Lindental GmbH", answeredAt: null }]);
  expect(await incoming(tech)).toHaveLength(1);
  expect(await incoming(sued)).toEqual([]);
  expect((await mara.get(`${D}/incoming`)).status).toBe(403);
  expect((await sued.call("POST", `${D}/incoming/${calls[0].id}/take`)).status).toBe(404);
  expect((await tech.call("POST", `${D}/incoming/${calls[0].id}/take`)).body.number).toBe("0305550101");
  expect(await code(nord.call("POST", `${D}/incoming/${calls[0].id}/take`))).toEqual([409, "CALL_TAKEN"]);
  expect(await incoming()).toEqual([]);
  await event({ event: "ended", number: "0305550101", call: "A1" });
  expect(await missed()).toBe(before);
  await event({ event: "ringing", number: "030999", extension: "20" }, { method: "POST" });
  expect([await incoming(), (await incoming(tech)).length]).toEqual([[], 1]);
  await event({ event: "answered", number: "030999", extension: "20" }, { method: "POST", json: true });
  expect((await incoming(tech))[0].answeredAt).not.toBeNull();
  await event({ event: "ended", number: "030999", extension: "20" });
  expect(await missed()).toBe(before);
  expect((await one("SELECT count(*)::int AS n FROM live_call")).n).toBe(0);
});

test("Mehrere Apparate: abgenommen ist abgenommen, auch wenn die anderen später auflegen", async () => {
  const before = await missed();
  for (const extension of ["11", "12", "13"]) await event({ event: "ringing", number: "0305550101", call: "B1", extension });
  await event({ event: "ended", number: "0305550101", call: "B1", extension: "11" });
  expect(await incoming()).toHaveLength(1);
  await event({ event: "answered", number: "0305550101", call: "B1", extension: "12" });
  expect(await incoming()).toEqual([]);
  await event({ event: "ended", number: "0305550101", call: "B1", extension: "12" });
  await event({ event: "ended", number: "0305550101", call: "B1", extension: "13" });
  expect(await missed()).toBe(before);
});

test("Verpasst: Anruf im Verlauf, ein Rückruf je Rufnummer, Wiederholungen zählen nicht doppelt", async () => {
  const before = await missed(), callbacks = async () => (await sys.owner.query("SELECT partner_id, phone, assignee_id, status FROM follow_up WHERE subject = 'Verpasster Anruf'")).rows;
  await event({ event: "ringing", number: "+49 30 5550101", call: "C1", extension: "20" });
  await Promise.all([1, 2].map(() => event({ event: "ended", number: "+49 30 5550101", call: "C1", extension: "20" })));
  expect(await missed()).toBe(before + 1);
  expect(await callbacks()).toEqual([{ partner_id: bakery, phone: "+49305550101", assignee_id: techId, status: "open" }]);
  for (let i = 0; i < 2; i++) await event({ event: "missed", number: "0305550101", call: "C2" });
  expect([await missed(), (await callbacks()).length]).toEqual([before + 2, 1]);
  await event({ event: "missed", number: "anonymous", call: "C3" });
  expect([await missed(), (await callbacks()).length]).toEqual([before + 3, 1]);
  const { version } = await one("SELECT version FROM telephony_source WHERE id = $1", [source.id]);
  expect(version).toBe(1); // Meldungen ändern die Einrichtung nicht
  expect((await nord.call("PUT", `${S}/${source.id}`, { name: "Büro", missedCallback: false, dialUrl: `http://${host}/calls`, dialBody: '{"from":"{extension}","to":"{number}"}' }, { "if-match": 'W/"1"' })).status).toBe(200);
  await event({ event: "missed", number: "0401234567", call: "C4" });
  expect((await callbacks()).length).toBe(1);
  expect(JSON.stringify((await sys.owner.query("SELECT changes FROM audit_event WHERE entity IN ('live_call', 'service_call', 'follow_up')")).rows)).not.toMatch(/5550101|1234567/);
});

test("Wählen: nur mit eigener Durchwahl; Zugangsdaten nur an die Anlage; Fehler verständlich", async () => {
  expect((await tech.get(`${D}/incoming`)).body.dial).toBe(true);
  expect((await tech.call("POST", `${D}/dial`, { number: "030 / 555 01 01" })).body).toEqual({ extension: "20" });
  expect(seen.at(-1)).toEqual({ method: "POST", url: "/calls", body: '{"from":"20","to":"0305550101"}', auth: "Basic Z2VoZWlt", type: "application/json" });
  expect(await code(nord.call("POST", `${D}/dial`, { number: "0305550101" }))).toEqual([409, "DIAL_NOT_CONFIGURED"]);
  expect(await code(tech.call("POST", `${D}/dial`, { number: "anruf" }))).toEqual([422, "VALIDATION", "number"]);
  expect((await mara.call("POST", `${D}/dial`, { number: "0305550101" })).status).toBe(403);
  answer = 500;
  expect(await code(tech.call("POST", `${D}/dial`, { number: "0305550101" }))).toEqual([502, "DIAL_FAILED"]);
  answer = 200;
  await nord.call("PUT", `${S}/${source.id}`, { name: "Büro", dialMethod: "GET", dialUrl: `http://${host}/dial?to={number}&from={extension}`, dialAuth: null }, any);
  await tech.call("POST", `${D}/dial`, { number: "+49 30 5550101" });
  expect(seen.at(-1)).toEqual({ method: "GET", url: "/dial?to=%2B49305550101&from=20", body: "", auth: "", type: "" });
});

test("Neuer Schlüssel und Abschalten gelten sofort", async () => {
  const old = source.key;
  source = (await nord.call("POST", `${S}/${source.id}/key`, undefined, any)).body;
  expect(await event({ event: "ringing", number: "030777" }, { key: old })).toBe(401);
  expect(await event({ event: "ringing", number: "030777" })).toBe(204);
  await nord.call("PUT", `${S}/${source.id}`, { name: "Büro", active: false }, any);
  expect(await event({ event: "ringing", number: "030777" })).toBe(401);
  expect((await tech.get(`${D}/incoming`)).body).toEqual({ enabled: false, dial: false, value: [] });
});
