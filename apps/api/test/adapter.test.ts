import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { signEvent } from "../src/modules/itsm/events.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

// Ersatzserver für Geräteliste und Microsoft Graph; die Meldungen bilden den dokumentierten Aufbau nach. Kein echtes System ist beteiligt.
let sys: TestSystem, server: Server, host: string, nord: TestClient, tech: TestClient, sued: TestClient, mara: TestClient;
let bakery: string, other: string;
const seen: { method: string; url: string; body: string; headers: Record<string, unknown> }[] = [];
let answers: Record<string, { status?: number; body: unknown }> = {};
const O = "/odata/v4", R = "/api/v1", any = { "if-match": "*" };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const one = async (sql: string, values: unknown[] = []): Promise<Json> => (await sys.owner.query(sql, values)).rows[0];
const code = (r: { status: number; body: Json }) => [r.status, r.body.error?.code, ...(r.body.error?.details ?? []).map((d: Json) => d.target)];
const ok = (r: { status: number; body: Json }, status = 200): Json => { expect([r.status, r.body?.error]).toEqual([status, undefined]); return r.body; };
const item = async (more: object = {}) => ok(await nord.call("POST", `${O}/ConfigurationItems`, { PartnerID: bakery, Name: "Gerät", Type: "workstation", ...more }), 201);
const source = async (format: string, more: object = {}): Promise<{ id: string; key: string }> => ok(await nord.call("POST", `${R}/itsm/event-sources`, { name: `${format} ${Math.random()}`, format, ...more }), 201);
const send = async (s: { id: string; key: string }, path: string, body: unknown, headers: Record<string, string> = {}) => {
  const r = await sys.app.inject({ method: "POST", url: `${R}/events/${s.id}${path}`, payload: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json", authorization: `Bearer ${s.key}`, ...headers } });
  return { status: r.statusCode, body: r.json() as Json };
};
const reasons = async (id: string) => (await sys.owner.query("SELECT result, reason FROM event_delivery WHERE source_id = $1 ORDER BY created_at", [id])).rows.map((r) => [r.result, r.reason]);

beforeAll(async () => {
  server = createServer((req, res) => { let body = ""; req.on("data", (d) => (body += d)); req.on("end", () => {
    seen.push({ method: req.method!, url: req.url!, body, headers: req.headers });
    const a = answers[req.url!] ?? answers[req.url!.split("?")[0]!] ?? { status: 404, body: {} };
    res.writeHead(a.status ?? 200, { "content-type": "application/json" }).end(typeof a.body === "string" ? a.body : JSON.stringify(a.body));
  }); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  host = `127.0.0.1:${(server.address() as { port: number }).port}`;
  sys = await startTestSystem({ config: { outboundPrivateHosts: new Set([host]), graphEndpoints: { login: `http://${host}`, graph: `http://${host}` } } });
  [nord, tech, sued, mara] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient];
  bakery = (await one("SELECT id FROM business_partner WHERE name LIKE 'Bäckerei%'")).id;
  other = (await one("SELECT id FROM business_partner WHERE name LIKE 'Hofgut%'")).id;
});
afterAll(async () => { await sys?.stop(); server?.close(); });
beforeEach(() => { seen.length = 0; answers = {}; });

describe("Meldungen fremder Überwachungssysteme", () => {
  const alarm = (key: string, more: object = {}) => ({ status: "firing", labels: { alertname: "InstanceDown", severity: "critical", instance: `${key}:9100` }, annotations: { summary: `${key} antwortet nicht` }, startsAt: "2026-03-02T08:00:00Z", endsAt: "0001-01-01T00:00:00Z", generatorURL: "", fingerprint: key, ...more });
  const body = (alerts: object[], more: object = {}) => ({ version: "4", groupKey: "{}", truncatedAlerts: 0, status: "firing", receiver: "nexora", groupLabels: {}, commonLabels: {}, commonAnnotations: {}, externalURL: "", alerts, ...more });
  const tickets = async (title: string) => (await one("SELECT count(*)::int AS n FROM task WHERE title = $1", [title])).n as number;

  test("mehrere Alarme einzeln, Wiederholung ohne Folgen, Entwarnung löst", async () => {
    const s = await source("alertmanager", { partnerId: bakery });
    const first = ok(await send(s, "/alerts", body([alarm("am1"), alarm("am2"), { status: "firing" }])), 202);
    expect(first).toMatchObject({ invalid: 1, truncated: 0, results: [{ key: "am1", result: "created" }, { key: "am2", result: "created" }] });
    expect(ok(await send(s, "/alerts", body([alarm("am1"), alarm("am2")])), 202).results.map((r: Json) => [r.result, r.ticket])).toEqual(first.results.map((r: Json) => ["bundled", r.ticket]));
    const clear = body([alarm("am1", { status: "resolved", endsAt: "2026-03-02T09:00:00Z" })], { status: "resolved" });
    expect(ok(await send(s, "/alerts", clear), 202).results[0].result).toBe("resolved");
    expect(ok(await send(s, "/alerts", clear), 202).results[0].result).toBe("ignored");
    // Verspätete Wiederholung derselben Störung öffnet nichts, eine neue Störung schon
    expect(ok(await send(s, "/alerts", body([alarm("am1")])), 202).results).toEqual([{ key: "am1", result: "ignored", ticket: null }]);
    expect((await one("SELECT status FROM task WHERE number = $1", [first.results[0].ticket])).status).toBe("resolved");
    expect(ok(await send(s, "/alerts", body([alarm("am1", { startsAt: "2026-03-02T10:00:00Z" })])), 202).results[0]).toMatchObject({ result: "repeated", ticket: first.results[0].ticket });
    expect(await tickets("am1 antwortet nicht")).toBe(1);
    // Entwarnung überholt den Alarm
    expect(ok(await send(s, "/alerts", body([alarm("am3", { status: "resolved" })])), 202).results[0].result).toBe("ignored");
    expect(ok(await send(s, "/alerts", body([alarm("am3")])), 202).results[0].result).toBe("ignored");
    expect(await reasons(s.id)).toContainEqual(["rejected", "content"]);
  });

  test("gleichzeitige Zustellungen ergeben ein Ticket", async () => {
    const s = await source("grafana", { partnerId: bakery });
    await Promise.all([1, 2, 3].map(() => send(s, "/alerts", body([alarm("g1"), alarm("g2")]))));
    expect([await tickets("g1 antwortet nicht"), await tickets("g2 antwortet nicht")]).toEqual([1, 1]);
  });

  test("Uptime Kuma: Ausfall, Rückkehr, Probenachricht", async () => {
    await item({ Name: "kuma-web", SerialNumber: "KW-1" });
    const s = await source("uptime_kuma"), monitor = { id: 7, name: "Webshop", hostname: "kuma-web", url: "https://", tags: [] };
    const beat = (status: number, more: object = {}) => ({ monitor, heartbeat: { monitorID: 7, status, time: "2026-03-02 08:00:00.123", msg: "timeout", ...more }, msg: "[Webshop]" });
    expect(ok(await send(s, "/alerts", beat(0)), 202).results[0]).toMatchObject({ key: "monitor:7", result: "created" });
    expect(ok(await send(s, "/alerts", beat(1, { time: "2026-03-02 08:09:00.000", lastDownTime: "2026-03-02 08:00:00.123" })), 202).results[0].result).toBe("resolved");
    expect(ok(await send(s, "/alerts", { monitor: null, heartbeat: null, msg: "Testing" }), 202).results).toEqual([]);
    expect((await reasons(s.id)).at(-1)).toEqual(["ignored", "no_alert"]);
    // Der Kunde folgte aus dem Gerät
    expect((await one("SELECT partner_id FROM event_alert WHERE source_id = $1", [s.id])).partner_id).toBe(bakery);
  });

  test("Art und Nachweis lassen sich nicht vertauschen", async () => {
    const own = await source("nexora"), am = await source("alertmanager", { partnerId: bakery });
    expect(code(await send(own, "/alerts", body([alarm("x")])))).toEqual([401, "EVENT_REJECTED"]);
    const raw = JSON.stringify({ key: "x", title: "x" }), at = String(Math.floor(Date.now() / 1000));
    expect(code(await send(am, "", raw, { "x-nexora-timestamp": at, "x-nexora-signature": signEvent(am.key, at, raw) }))).toEqual([401, "EVENT_REJECTED"]);
    for (const [headers, status] of [[{ authorization: "Bearer falsch" }, 401], [{ authorization: "" }, 401]] as const) expect((await send(am, "/alerts", body([alarm("x")]), headers)).status).toBe(status);
    expect(code(await send({ ...am, id: "00000000-0000-4000-8000-000000000000" }, "/alerts", body([alarm("x")])))).toEqual([401, "EVENT_REJECTED"]);
    for (const wrong of ["{", JSON.stringify({ alerts: "x" }), JSON.stringify(body([{ status: "firing" }]))]) expect([400, 422]).toContain((await send(am, "/alerts", wrong)).status);
    expect((await send(am, "/alerts", "x".repeat(600_000))).status).toBe(413);
    expect((await send(own, "", "x".repeat(70_000))).status).toBe(413);
    expect(await reasons(am.id)).toEqual([["rejected", "format"], ["rejected", "key"], ["rejected", "key"], ["rejected", "json"], ["rejected", "content"], ["rejected", "content"]]);
    // Die Art steht fest
    await nord.call("PATCH", `${O}/EventSources(${own.id})`, { Format: "grafana" }, any);
    expect((await one("SELECT format FROM event_source WHERE id = $1", [own.id])).format).toBe("nexora");
    expect((await nord.call("POST", `${R}/itsm/event-sources`, { name: "x", format: "fremd" })).status).toBe(400);
  });
});

describe("Messwerte und Wartung nach Grenzwert", () => {
  const generate = async () => { await nord.call("POST", `${R}/maintenance-plans/run`); };
  const orders = async (planId: string) => (await sys.owner.query("SELECT id, status FROM service_order WHERE plan_id = $1 ORDER BY created_at", [planId])).rows;
  const plan = async (ci: string, more: object = {}) => ok(await nord.call("POST", `${O}/MaintenancePlans`, { PartnerID: bakery, CiID: ci, Title: "Akku tauschen", Trigger: "limit", MeterUnit: "Akku %", LimitValue: "60", LimitBelow: true, FirstDue: "2026-01-01", ...more }), 201);
  /** Auslösungen eines Tages zählen einmal; für den nächsten Fall wandert der Auftrag einen Tag zurück */
  const yesterday = (id: string) => sys.owner.query("UPDATE service_order SET plan_day = plan_day - 1 - (SELECT count(*)::int FROM service_order x WHERE x.plan_id = service_order.plan_id) WHERE id = $1", [id]);
  const step = async (id: string, status: string) => { if (status === "completed") await sys.owner.query("UPDATE service_order SET status = 'completed', completed_at = clock_timestamp() WHERE id = $1", [id]); else await sys.owner.query("UPDATE service_order SET status = $2, closed_at = clock_timestamp() WHERE id = $1", [id, status]); await yesterday(id); };

  test("löst einmal aus, nach Erledigung erst mit neuem Wert, nach Auslassen erst nach Erholung", async () => {
    const ci = (await item({ Name: "USV", SerialNumber: "USV-1" })).ID, p = await plan(ci);
    const read = async (value: string, more: object = {}) => ok(await tech.call("POST", `${R}/configuration-items/${ci}/meter-readings`, { unit: "Akku %", value, gauge: true, ...more }), 201);
    await generate();
    expect(await orders(p.ID)).toEqual([]);
    await read("80"); await read("60"); await generate();
    expect(await orders(p.ID)).toEqual([]);
    await read("59.9"); await generate(); await generate(); await read("55"); await generate();
    expect(await orders(p.ID)).toHaveLength(1);
    expect((await one("SELECT meter_value::text AS v FROM maintenance_event WHERE plan_id = $1", [p.ID])).v).toBe("59.900");
    await step((await orders(p.ID))[0].id, "completed");
    await generate();
    expect(await orders(p.ID)).toHaveLength(1); // der alte Wert zählt nicht noch einmal
    await read("54"); await generate();
    expect(await orders(p.ID)).toHaveLength(2); // Wartung ohne Wirkung
    await step((await orders(p.ID))[1].id, "cancelled");
    await read("50"); await generate();
    expect(await orders(p.ID)).toHaveLength(2); // ausgelassen
    await read("100"); await generate(); await read("40"); await generate();
    expect(await orders(p.ID)).toHaveLength(3);
    expect(code(await nord.call("POST", `${R}/maintenance-plans/${p.ID}/skip`, { reason: "x" }, any))).toEqual([409, "STATE_INVALID"]);
    expect(code(await nord.call("POST", `${O}/MaintenancePlans`, { PartnerID: bakery, Title: "x", Trigger: "limit", FirstDue: "2026-01-01" }))).toEqual([422, "VALIDATION", "CiID", "MeterUnit", "LimitValue"]);
  });

  test("Zähler und Messwert stören sich nicht; über dem Grenzwert", async () => {
    const ci = (await item({ Name: "Kompressor" })).ID, p = await plan(ci, { MeterUnit: "Grad", LimitValue: "70", LimitBelow: false });
    const read = (body: object) => tech.call("POST", `${R}/configuration-items/${ci}/meter-readings`, body);
    ok(await read({ unit: "Std.", value: "100" }), 201);
    expect(code(await read({ unit: "Std.", value: "90" }))).toEqual([409, "METER_BACKWARDS"]);
    ok(await read({ unit: "Grad", value: "75", gauge: true }), 201);
    ok(await read({ unit: "Grad", value: "65" }), 201); // bleibt Messwert, auch ohne erneute Angabe
    await generate();
    expect(await orders(p.ID)).toEqual([]);
    ok(await read({ unit: "Grad", value: "70.5" }), 201);
    await generate();
    expect(await orders(p.ID)).toHaveLength(1);
  });

  test("maschinell gemeldet: Schlüssel der Quelle, Zuordnung, Wiederholung, Grenzen", async () => {
    const ci = (await item({ Name: "Drucker Lager", SerialNumber: "DR-77" })).ID;
    const s = await source("grafana", { partnerId: bakery }), at = "2026-03-02T08:00:00Z";
    const values = { readings: [{ device: "DR-77", unit: "Seiten", value: 1200, readAt: at }, { device: "dr-77", unit: "Toner %", value: "18", kind: "gauge", readAt: at }] };
    expect(ok(await send(s, "/readings", values), 202)).toEqual({ stored: 2 });
    expect(ok(await send(s, "/readings", values), 202)).toEqual({ stored: 0 });
    const { readings } = ok(await nord.get(`${R}/configuration-items/${ci}/service-history`));
    expect(readings.map((r: Json) => [r.unit, Number(r.value), r.gauge, r.note]).sort()).toEqual([["Seiten", 1200, false, expect.stringContaining("Gemeldet von grafana")], ["Toner %", 18, true, expect.stringContaining("Gemeldet von")]]);
    const bad = (more: object) => send(s, "/readings", { readings: [{ device: "DR-77", unit: "Seiten", value: "1300", ...more }] });
    expect(code(await bad({ value: "900" }))).toEqual([409, "METER_BACKWARDS"]);
    expect(code(await bad({ readAt: "2099-01-01T00:00:00Z" }))).toEqual([422, "VALIDATION", "readings/0/readAt"]);
    expect(code(await bad({ value: "-1", unit: "" }))).toEqual([422, "VALIDATION", "readings/0/unit", "readings/0/value"]);
    expect(code(await bad({ device: "gibt es nicht" }))).toEqual([422, "VALIDATION", "readings/0/device"]);
    expect((await send(s, "/readings", { readings: [] })).status).toBe(422);
    expect((await send(s, "/readings", values, { authorization: "Bearer x" })).status).toBe(401);
    expect((await reasons(s.id)).map((r) => r.join(" ").trim())).toEqual(["reading", "reading", "rejected backwards", "rejected content", "rejected content", "rejected device_unknown", "rejected content", "rejected key"]);
    // Geräte anderer Kunden erreicht eine auf den Kunden begrenzte Quelle nicht
    await item({ PartnerID: other, Name: "Fremd", SerialNumber: "FR-1" });
    expect((await bad({ device: "FR-1" })).status).toBe(422);
    // Eigenes Format: ohne Unterschrift nicht, jede Unterschrift nur einmal
    const own = await source("nexora", { partnerId: bakery }), raw = JSON.stringify({ readings: [{ device: "DR-77", unit: "Seiten", value: "1400" }] }), time = String(Math.floor(Date.now() / 1000));
    const signed = { "x-nexora-timestamp": time, "x-nexora-signature": `sha256=${signEvent(own.key, time, raw)}` };
    expect((await send(own, "/readings", raw)).status).toBe(401);
    expect(ok(await send(own, "/readings", raw, signed), 202)).toEqual({ stored: 1 });
    expect(code(await send(own, "/readings", raw, signed))).toEqual([409, "EVENT_REPLAYED"]);
  });
});

describe("Geräteabgleich", () => {
  const S = `${R}/devices/sources`;
  const fields = { listPath: "data", mapId: "id", mapName: "name", mapSerial: "hw.serial", mapManufacturer: "hw.vendor", mapModel: "hw.model", mapSeen: "seen" };
  const make = async (more: object = {}) => ok(await nord.call("POST", S, { name: `RMM ${Math.random()}`, kind: "json", partnerId: bakery, url: `http://${host}/devices`, authHeader: "X-Api-Key", secret: "geheim-123", ...fields, ...more }), 201);
  const list = (...rows: object[]) => { answers["/devices"] = { body: { data: rows } }; };
  const fetch = async (id: string, who = nord) => who.call("POST", `${S}/${id}/fetch`);
  const pc = (id: string, more: object = {}, hw: object = {}) => ({ id, name: `RMM-${id}`, seen: "2026-03-02T08:00:00Z", hw: { serial: `RS-${id}`, vendor: "Dell", model: "7010", ...hw }, ...more });

  test("Vorschau ändert nichts; übernommen wird nur die Auswahl", async () => {
    const known = await item({ Name: "Kasse", SerialNumber: "rs-1" }), s = await make();
    list(pc("1"), pc("2"), pc("3"), pc("4", {}, { serial: "RS-3" }));
    const before = await one("SELECT count(*)::int AS n FROM configuration_item"), preview = ok(await fetch(s.id, tech));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: "GET", headers: { "x-api-key": "geheim-123" } });
    expect(preview.counts).toEqual({ new: 1, changed: 1, unchanged: 0, missing: 0, unclear: 2 });
    expect(preview.rows[1]).toMatchObject({ key: "1", safe: true, link: true, item: { id: known.ID }, changes: [{ field: "manufacturer", from: "", to: "Dell" }, { field: "model", from: "", to: "7010" }] });
    expect(await one("SELECT count(*)::int AS n FROM configuration_item")).toEqual(before);
    const apply = (previewId: string, keys: string[], who = tech) => who.call("POST", `${S}/${s.id}/apply`, { previewId, keys });
    expect(code(await apply(preview.previewId, ["3"]))).toEqual([422, "VALIDATION", "keys"]); // nicht eindeutig
    expect(code(await apply(preview.previewId, ["unbekannt"]))).toEqual([409, "SYNC_STALE"]);
    expect((await apply(preview.previewId, ["1"], mara)).status).toBe(403);
    expect((await apply(preview.previewId, ["1"], sued)).status).toBe(404);
    expect(ok(await apply(preview.previewId, ["1", "2"]))).toEqual({ created: 1, updated: 1, linked: 2 });
    expect(code(await apply(preview.previewId, ["1"]))).toEqual([409, "SYNC_STALE"]);
    expect(await one("SELECT name, manufacturer, model FROM configuration_item WHERE id = $1", [known.ID])).toEqual({ name: "Kasse", manufacturer: "Dell", model: "7010" });
    expect(await one("SELECT r.kind, r.created_rows FROM import_run r JOIN import_row x ON x.run_id = r.id JOIN configuration_item i ON i.id = x.ci_id WHERE i.serial_number = 'RS-2'")).toEqual({ kind: "assets", created_rows: 1 });
    expect(ok(await nord.get(`${R}/inventory/items/${known.ID}`)).seen).toMatchObject({ at: "2026-03-02T08:00:00.000Z" });

    // Zweiter Abruf: unverändert, Name an der Quelle geändert, fehlt
    list(pc("1", { seen: "2026-03-05T08:00:00Z" }));
    const second = ok(await fetch(s.id));
    expect(second.counts).toEqual({ new: 0, changed: 0, unchanged: 1, missing: 1, unclear: 0 });
    expect(ok(await nord.get(`${R}/inventory/items/${known.ID}`)).seen.at).toBe("2026-03-05T08:00:00.000Z");
    expect((await one("SELECT status FROM configuration_item WHERE serial_number = 'RS-2'")).status).toBe("active");
    expect(code(await apply(second.previewId, ["1"]))).toEqual([422, "VALIDATION", "keys"]);
    list(pc("1", { name: "KASSE-NEU" }), pc("2"));
    const third = ok(await fetch(s.id));
    expect(third.rows[0]).toMatchObject({ status: "changed", safe: false, changes: [{ field: "name", from: "Kasse", to: "KASSE-NEU" }] });
    // Zwischenzeitlich geänderte Geräte überschreibt die Übernahme nicht
    await nord.call("PATCH", `${O}/ConfigurationItems(${known.ID})`, { Name: "Kasse 1" }, any);
    expect(code(await apply(third.previewId, ["1"]))).toEqual([409, "SYNC_STALE"]);
    expect((await one("SELECT name FROM configuration_item WHERE id = $1", [known.ID])).name).toBe("Kasse 1");
  });

  test("Microsoft 365: Anmeldung der Anwendung, seitenweiser Abruf, Token bleibt beim Dienst", async () => {
    const directoryId = "11111111-2222-4333-8444-555555555555", clientId = "66666666-7777-4888-9999-000000000000";
    const s = await make({ kind: "intune", url: undefined, directoryId, clientId, secret: "app-geheimnis" }), page = "/v1.0/deviceManagement/managedDevices";
    const device = (id: string, os: string) => ({ id, deviceName: `M365-${id}`, serialNumber: `MS-${id}`, manufacturer: "Microsoft", model: "Surface", operatingSystem: os, lastSyncDateTime: "2026-03-02T08:00:00Z" });
    answers[`/${directoryId}/oauth2/v2.0/token`] = { body: { token_type: "Bearer", expires_in: 3599, access_token: "tok" } };
    answers[page] = { body: { value: [device("a", "Windows")], "@odata.nextLink": `http://${host}${page}?$skiptoken=2` } };
    answers[`${page}?$skiptoken=2`] = { body: { value: [device("b", "iOS")] } };
    const preview = ok(await fetch(s.id));
    expect(preview.counts.new).toBe(2);
    expect(Object.fromEntries(new URLSearchParams(seen[0]!.body))).toEqual({ client_id: clientId, client_secret: "app-geheimnis", scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials" });
    expect(seen.slice(1).map((r) => [r.method, r.headers.authorization])).toEqual([["GET", "Bearer tok"], ["GET", "Bearer tok"]]);
    expect(ok(await nord.call("POST", `${S}/${s.id}/apply`, { previewId: preview.previewId, keys: ["a", "b"] })).created).toBe(2);
    expect((await sys.owner.query("SELECT type FROM configuration_item WHERE serial_number LIKE 'MS-%' ORDER BY serial_number")).rows.map((r) => r.type)).toEqual(["workstation", "mobile"]);
    answers[page] = { body: { value: [], "@odata.nextLink": "https://boese.example.com/x" } };
    expect(code(await fetch(s.id))).toEqual([502, "SYNC_FAILED"]);
    answers[`/${directoryId}/oauth2/v2.0/token`] = { status: 401, body: { error: "invalid_client" } };
    expect(code(await fetch(s.id))).toEqual([502, "SYNC_AUTH"]);
  });

  test("Geplanter Abruf bereitet nur die Vorschau vor und meldet jede Abweichung einmal", async () => {
    const s = await make({ name: "Nachtabruf", refresh: "daily" }), idle = await make({ name: "Von Hand" });
    // Zeitzone, in der jetzt sicher nach 6 Uhr ist
    const hour = new Date().getUTCHours(), shift = 12 - hour;
    await sys.owner.query("UPDATE tenant SET time_zone = $1 WHERE id = (SELECT tenant_id FROM device_source WHERE id = $2)", [shift ? `Etc/GMT${shift > 0 ? "-" : "+"}${Math.abs(shift)}` : "Etc/GMT", s.id]);
    const state = () => one("SELECT pending, last_error, preview_id IS NOT NULL AS ready, fetched_at IS NOT NULL AS fetched FROM device_source WHERE id = $1", [s.id]);
    const notices = async (who = nord) => ((await who.get(`${R}/notifications`)).body.value as Json[]).filter((n) => n.event === "device_sync").map((n) => n.data);
    // Ein neuer Tag: Abruf und Aufgabe um einen Tag zurückdatieren
    const nextDay = async () => {
      await sys.owner.query("UPDATE device_source SET fetched_at = fetched_at - interval '1 day' WHERE id = $1", [s.id]);
      await sys.owner.query("DELETE FROM job WHERE kind = 'devices.fetch'");
      await sys.worker.drain();
    };
    list(pc("n1"), pc("n2"));
    const before = await one("SELECT count(*)::int AS n FROM configuration_item");
    await sys.worker.drain();
    expect(await state()).toEqual({ pending: 2, last_error: "", ready: true, fetched: true });
    expect(await one("SELECT fetched_at FROM device_source WHERE id = $1", [idle.id])).toEqual({ fetched_at: null });
    expect(await one("SELECT count(*)::int AS n FROM configuration_item")).toEqual(before);
    expect(await notices()).toEqual([{ route: "itsm-settings/devices", title: "Nachtabruf", count: 2 }]);
    expect(await notices(tech)).toEqual([]);
    const calls = seen.length;
    await sys.worker.drain();
    expect(seen.length).toBe(calls); // nur einmal am Tag
    // Die vorbereitete Vorschau lässt sich ansehen und übernehmen, ohne die Quelle erneut zu fragen
    const stored = ok(await tech.get(`${S}/${s.id}/preview`));
    expect(stored.counts.new).toBe(2);
    expect((await mara.get(`${S}/${s.id}/preview`)).status).toBe(403);
    expect((await sued.get(`${S}/${s.id}/preview`)).status).toBe(404);
    ok(await nord.call("POST", `${S}/${s.id}/apply`, { previewId: stored.previewId, keys: ["n1"] }));
    expect(seen.length).toBe(calls);
    expect((await state()).pending).toBe(0);
    expect(code(await nord.get(`${S}/${s.id}/preview`))).toEqual([409, "SYNC_STALE"]);
    // Bewusst nicht übernommen: am nächsten Tag keine zweite Mitteilung, wohl aber für ein neues Gerät
    await nextDay();
    expect([(await state()).pending, (await notices()).length]).toEqual([1, 1]);
    list(pc("n1"), pc("n2"), pc("n3"));
    await nextDay();
    expect((await notices())[0]).toEqual({ route: "itsm-settings/devices", title: "Nachtabruf", count: 1 });
    // Fehler: Grund an der Quelle, eine Mitteilung, die alte Vorschau bleibt
    answers["/devices"] = { status: 403, body: {} };
    await nextDay();
    expect(await state()).toEqual({ pending: 2, last_error: "SYNC_AUTH", ready: true, fetched: true });
    await nextDay();
    expect((await notices()).map((n: Json) => n.error ?? n.count)).toEqual(["SYNC_AUTH", 1, 2]);
    list(pc("n1"), pc("n2"), pc("n3"));
    await nextDay();
    expect([(await state()).last_error, (await notices()).length]).toEqual(["", 3]);
    expect(code(await nord.call("POST", S, { name: "x", kind: "json", partnerId: bakery, url: `http://${host}/devices`, ...fields, refresh: "hourly" }))[0]).toBe(400);
  });

  test("Einrichtung: nur Verwalter, Geheimnis nie lesbar und an den Rechner gebunden", async () => {
    const s = await make({ name: "Prüfquelle", secret: "sehr-geheim" });
    const base = { name: "Prüfquelle", ...fields, url: `http://${host}/devices` };
    for (const text of [JSON.stringify(await one("SELECT * FROM device_source WHERE id = $1", [s.id])), JSON.stringify((await sys.owner.query("SELECT changes FROM audit_event WHERE entity = 'device_source'")).rows), JSON.stringify(ok(await nord.get(`${O}/DeviceSources`)))]) expect(text).not.toContain("sehr-geheim");
    expect((await tech.call("POST", S, { ...base, kind: "json", partnerId: bakery })).status).toBe(403);
    expect((await tech.get(`${O}/DeviceSources`)).status).toBe(403);
    expect((await mara.call("POST", `${S}/${s.id}/fetch`)).status).toBe(403);
    expect((await sued.call("POST", `${S}/${s.id}/fetch`)).status).toBe(404);
    expect((await sued.call("PUT", `${S}/${s.id}`, base, any)).status).toBe(404);
    expect(code(await nord.call("PUT", `${S}/${s.id}`, { ...base, url: "https://boese.example.com/devices" }, any))).toEqual([422, "VALIDATION", "secret"]);
    expect((await nord.call("PUT", `${S}/${s.id}`, base)).status).toBe(428);
    ok(await nord.call("PUT", `${S}/${s.id}`, base, any));
    expect((await one("SELECT secret FROM device_source WHERE id = $1", [s.id])).secret).toMatch(/^v1\./);
    const wrong = async (more: object) => code(await nord.call("POST", S, { name: "f", kind: "json", partnerId: bakery, ...fields, url: "https://rmm.example.com/x", ...more })).slice(2);
    expect(await wrong({ url: "http://10.0.0.1/x" })).toEqual(["url"]);
    expect(await wrong({ url: "https://192.168.1.1/x", mapId: "", authHeader: "Host" })).toEqual(["url", "mapId", "authHeader"]);
    expect(await wrong({ kind: "intune", directoryId: "common", clientId: "x" })).toEqual(["directoryId", "clientId", "secret"]);
    // Fehler der Quelle
    answers["/devices"] = { status: 403, body: {} };
    expect(code(await fetch(s.id))).toEqual([502, "SYNC_AUTH"]);
    answers["/devices"] = { status: 500, body: {} };
    expect(code(await fetch(s.id))).toEqual([502, "SYNC_FAILED"]);
    for (const body of ["<html>", { items: [] }]) { answers["/devices"] = { body }; expect(code(await fetch(s.id))).toEqual([422, "SYNC_FORMAT"]); }
    list(...Array.from({ length: 5001 }, (_x, i) => ({ id: i, name: "x" })));
    expect(code(await fetch(s.id))).toEqual([422, "SYNC_TOO_MANY"]);
    ok(await nord.call("PUT", `${S}/${s.id}`, { ...base, active: false }, any));
    expect(code(await fetch(s.id))).toEqual([409, "STATE_INVALID"]);
  });
});
