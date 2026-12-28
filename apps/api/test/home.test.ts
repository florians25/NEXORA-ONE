import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { assertPeriod, PERIOD_MAX, periodDays, periodRange, periodStep, previousPeriod } from "../src/modules/period.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem;
let nord: TestClient, sued: TestClient, tech: TestClient, mara: TestClient;
const O = "/odata/v4", T = "/api/v1/me/home-tiles";
beforeAll(async () => {
  sys = await startTestSystem();
  [nord, sued, tech, mara] = await Promise.all(["inhaber@nordlicht.example", "inhaber@suedwind.example", "technik@nordlicht.example", "mara@lindental.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient];
});
afterAll(() => sys?.stop());

const berlin = (days = 0) => new Date(Date.parse(new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date())) + days * 86_400_000).toISOString().slice(0, 10);
const choose = (who: TestClient, name: string, value: unknown) => who.call("PUT", `/api/v1/me/preferences/period:${name}`, { value });

describe("Zeitraum, reine Regeln", () => {
  test("Vorgaben zählen beide Randtage; die Vorperiode ist gleich lang und schließt an", () => {
    expect(periodRange({ preset: "14" }, "2026-03-10")).toEqual({ preset: "14", from: "2026-02-25", to: "2026-03-10" });
    expect(periodRange({ preset: "60" }, "2026-03-10", true)).toEqual({ preset: "60", from: "2026-03-10", to: "2026-05-09" });
    expect(periodRange({ preset: "year" }, "2026-03-10")).toMatchObject({ from: "2026-01-01", to: "2026-03-10" });
    expect(periodRange({ preset: "year" }, "2026-03-10", true)).toMatchObject({ from: "2026-03-10", to: "2026-12-31" });
    for (const span of [{ from: "2026-02-25", to: "2026-03-10" }, { from: "2024-02-29", to: "2024-02-29" }, { from: "2025-10-20", to: "2025-11-02" }]) {
      const before = previousPeriod(span);
      expect(periodDays(before.from, before.to)).toBe(periodDays(span.from, span.to));
      expect(periodDays(before.to, span.from)).toBe(2);
    }
  });
  test("Grenzen: von ≤ bis, höchstens zwei Jahre, nur echte Tage", () => {
    expect(() => assertPeriod("2026-03-10", "2026-03-10")).not.toThrow();
    expect(PERIOD_MAX).toBe(periodDays("2024-01-01", "2025-12-31"));
    expect(() => assertPeriod("2024-01-01", "2025-12-31")).not.toThrow();
    for (const [from, to] of [["2026-03-11", "2026-03-10"], ["2024-01-01", "2026-01-01"], ["2026-02-30", "2026-03-10"], [undefined, "2026-03-10"]]) expect(() => assertPeriod(from, to)).toThrow();
  });
  test("Balken je Tag, Woche oder Monat", () => {
    expect([periodStep({ from: "2026-01-01", to: "2026-03-03" }), periodStep({ from: "2026-01-01", to: "2026-03-04" }), periodStep({ from: "2025-01-01", to: "2026-03-03" })]).toEqual(["day", "week", "month"]);
  });
});

describe("Zeitraum je Auswertung", () => {
  test("Vorgabe bleibt; die Wahl gilt nur für die Person und nur für diese Auswertung", async () => {
    expect((await nord.get("/api/v1/cockpit")).body).toMatchObject({ periods: { flow: { preset: "14", from: berlin(-13), to: berlin() }, sla: { preset: "30" }, expiring: { preset: "60", from: berlin(), to: berlin(60) } }, flowStep: "day" });
    expect((await choose(nord, "home-flow", { preset: "7" })).status).toBe(200);
    const mine = (await nord.get("/api/v1/cockpit")).body;
    expect(mine.flow).toHaveLength(7);
    expect(mine.flowBefore).toMatchObject({ from: berlin(-13), to: berlin(-7) });
    expect([mine.periods.sla.preset, (await tech.get("/api/v1/cockpit")).body.periods.flow.preset]).toEqual(["30", "14"]);
    expect((await choose(nord, "home-flow", null)).status).toBe(200);
    expect((await nord.get("/api/v1/cockpit")).body.flow).toHaveLength(14);
  });

  test("Eigener Zeitraum zählt genau seine Tage in Europe/Berlin, die Vorperiode gleich lang", async () => {
    const partner = (await nord.get(`${O}/BusinessPartners?$filter=startswith(Name,'Bäckerei')`)).body.value[0].ID;
    const at = async (instant: string) => {
      const { ID } = (await nord.call("POST", `${O}/Tickets`, { Type: "incident", Title: "Zeitraum", Description: "x", PartnerID: partner })).body;
      await sys.owner.query("ALTER TABLE task DISABLE TRIGGER task_touch"); // sonst bleibt created_at unverändert
      await sys.owner.query("UPDATE task SET created_at = $2 WHERE id = $1", [ID, instant]);
      await sys.owner.query("ALTER TABLE task ENABLE TRIGGER task_touch");
    };
    // 31.01. 23:30 Uhr UTC ist in Berlin schon der 1. Februar; 28.02. 23:30 Uhr UTC der 1. März
    await at("2025-01-31T23:30:00Z"); await at("2025-02-28T22:30:00Z"); await at("2025-02-28T23:30:00Z"); await at("2025-01-10T12:00:00Z");
    await choose(nord, "home-flow", { preset: "own", from: "2025-02-01", to: "2025-02-28" });
    const c = (await nord.get("/api/v1/cockpit")).body;
    expect(c.flow).toHaveLength(28);
    expect(c.flow.filter((d: { created: number }) => d.created)).toEqual([{ day: "2025-02-01", created: 1, resolved: 0 }, { day: "2025-02-28", created: 1, resolved: 0 }]);
    expect(c.flowBefore).toEqual({ from: "2025-01-04", to: "2025-01-31", created: 1, resolved: 0 });
    await choose(nord, "home-flow", { preset: "own", from: "2024-07-15", to: "2025-06-30" });
    const long = (await nord.get("/api/v1/cockpit")).body;
    expect([long.flowStep, long.flow.length, long.flow[0].day]).toEqual(["month", 12, "2024-07-15"]);
    expect(long.flow.reduce((n: number, d: { created: number }) => n + d.created, 0)).toBe(4);
    await choose(nord, "home-flow", { preset: "own", from: "2025-01-01", to: "2025-04-30" });
    const weeks = (await nord.get("/api/v1/cockpit")).body;
    expect([weeks.flowStep, weeks.flow[0].day, weeks.flow[1].day]).toEqual(["week", "2025-01-01", "2025-01-06"]);
    expect(weeks.flow.reduce((n: number, d: { created: number }) => n + d.created, 0)).toBe(4);
    await choose(nord, "home-flow", null);
  });

  test("Ablauf: eigener Zeitraum gilt genau von–bis, Vorgaben zeigen Abgelaufenes weiter", async () => {
    const { ID } = (await nord.call("POST", `${O}/ConfigurationItems`, { Type: "domain", Name: "alt.example", PartnerID: (await nord.get(`${O}/BusinessPartners?$filter=startswith(Name,'Bäckerei')`)).body.value[0].ID, ExpiresOn: berlin(-20) })).body;
    expect(ID).toBeTruthy();
    const names = async () => (await nord.get("/api/v1/cockpit")).body.expiring.map((e: { name: string }) => e.name);
    expect(await names()).toEqual(expect.arrayContaining(["alt.example", "lindental.example"]));
    await choose(nord, "home-expiring", { preset: "own", from: berlin(-30), to: berlin(-10) });
    expect(await names()).toEqual(["alt.example"]);
    await choose(nord, "home-expiring", { preset: "own", from: berlin(300), to: berlin(301) });
    expect(await names()).toEqual([]);
    await choose(nord, "home-expiring", null);
  });

  test("Fristen: nur im Zeitraum erledigte, dazu laufende überfällige", async () => {
    const task = (await sys.owner.query("SELECT task_id AS id, target FROM sla_clock WHERE stopped_at IS NULL LIMIT 1")).rows[0];
    await sys.owner.query("UPDATE sla_clock SET started_at = '2025-02-01T08:00Z', due_at = '2025-02-02T08:00Z', stopped_at = '2025-02-02T07:00Z', paused_at = NULL WHERE task_id = $1 AND target = $2", [task.id, task.target]);
    await choose(nord, "home-sla", { preset: "own", from: "2025-02-01", to: "2025-02-28" });
    expect((await nord.get("/api/v1/cockpit")).body.sla).toEqual([{ target: task.target, met: 1, missed: 0 }]);
    await choose(nord, "home-sla", { preset: "own", from: "2025-03-01", to: "2025-03-31" });
    expect((await nord.get("/api/v1/cockpit")).body.sla).toEqual([]);
    await choose(nord, "home-sla", null);
  });

  test("Ungültiges speichert der Server nicht und nennt den Grund", async () => {
    const code = async (value: unknown, name = "home-flow") => { const r = await choose(nord, name, value); return [r.status, r.body.error?.details?.[0]?.code]; };
    expect(await code({ preset: "own", from: "2026-02-02", to: "2026-02-01" })).toEqual([422, "PERIOD_ORDER"]);
    expect(await code({ preset: "own", from: "2023-01-01", to: "2025-06-01" })).toEqual([422, "PERIOD_TOO_LONG"]);
    expect(await code({ preset: "own", from: "2026-02-30", to: "2026-03-01" })).toEqual([422, "INVALID_VALUE"]);
    expect(await code({ preset: "own" })).toEqual([422, "INVALID_VALUE"]);
    expect(await code({ preset: "15" })).toEqual([422, "INVALID_VALUE"]);
    expect(await code("x")).toEqual([422, "INVALID_VALUE"]);
    expect(await code({ preset: "7" }, "gibt-es-nicht")).toEqual([422, "INVALID_VALUE"]);
    expect((await nord.get("/api/v1/me/preferences/period:home-flow")).body.value).toBeNull();
  });

  test("Alle Auswertungen mit Von und Bis haben dieselben Grenzen", async () => {
    for (const path of ["itsm/quality", "itsm/ola", "repairs/analytics"]) {
      expect([path, (await nord.get(`/api/v1/${path}?from=2024-01-01&to=2025-12-31`)).status]).toEqual([path, 200]);
      expect([path, (await nord.get(`/api/v1/${path}?from=2024-01-01&to=2026-01-01`)).body.error.details[0].code]).toEqual([path, "PERIOD_TOO_LONG"]);
      expect([path, (await nord.get(`/api/v1/${path}?from=2025-01-02&to=2025-01-01`)).body.error.details[0].code]).toEqual([path, "PERIOD_ORDER"]);
    }
  });

  test("Abschlussquote und Ausführungen folgen der gespeicherten Wahl", async () => {
    const closed = async () => { const { period, pipeline } = (await nord.get("/api/v1/sales/overview")).body; return [period.preset, pipeline.won + pipeline.lost]; };
    const stage = (await nord.get(`${O}/PipelineStages?$filter=Kind eq 'won'`)).body.value[0].ID, partner = (await nord.get(`${O}/BusinessPartners?$filter=IsCustomer eq true&$top=1`)).body.value[0].ID;
    const [, before] = await closed();
    const chance = (await nord.call("POST", `${O}/Opportunities`, { PartnerID: partner, Title: "Alt gewonnen" })).body.ID;
    await sys.owner.query("UPDATE opportunity SET stage_id = $2, closed_at = now() - interval '200 days' WHERE id = $1", [chance, stage]);
    expect(await closed()).toEqual(["90", before]);
    await choose(nord, "pipeline", { preset: "own", from: berlin(-300), to: berlin(-150) });
    expect(await closed()).toEqual(["own", 1]);
    await choose(nord, "workflows", { preset: "7" });
    const flows = (await nord.get("/api/v1/workflows")).body;
    expect(flows.period).toEqual({ preset: "7", from: berlin(-6), to: berlin() });
  });
});

describe("Eigene Kennzahlen", () => {
  const view = async (who: TestClient, name: string, more: object = {}) => (await who.call("POST", "/api/v1/views", { list: "tickets", name, shared: false, state: { view: "all" }, ...more })).body as { id: string; version: number };
  const add = (who: TestClient, viewId: string, title = "Offen", threshold: number | null = null) => who.call("POST", T, { title, viewId, threshold });

  test("Anlegen, umbenennen, umordnen, entfernen; nur für die Person selbst", async () => {
    const v = await view(nord, "Alle"), p = await view(nord, "Kunden", { list: "partners", state: {} });
    const a = await add(nord, v.id, " Alle Tickets ", 5), b = await add(nord, p.id, "Kunden");
    expect([a.status, a.body.title, a.body.list, a.body.threshold, a.body.view]).toEqual([201, "Alle Tickets", "tickets", 5, { id: v.id, name: "Alle", state: { view: "all" } }]);
    const url = `${T}/${a.body.id}`, change = { title: "Tickets", viewId: v.id, threshold: null };
    expect((await nord.call("PUT", url, change)).status).toBe(428);
    expect((await nord.call("PUT", url, change, { "if-match": 'W/"9"' })).status).toBe(412);
    const renamed = (await nord.call("PUT", url, change, { "if-match": 'W/"1"' })).body;
    expect(renamed).toMatchObject({ title: "Tickets", threshold: null, version: 2 });
    const order = (tiles: { id: string; version: number }[]) => nord.call("POST", `${T}/order`, { tiles: tiles.map(({ id, version }) => ({ id, version })) });
    expect((await order([b.body])).status).toBe(412);
    expect((await order([b.body, a.body])).status).toBe(412); // überholte Version
    expect((await order([b.body, b.body])).status).toBe(412);
    const sorted = (await order([b.body, renamed])).body;
    expect(sorted.value.map((t: { title: string }) => t.title)).toEqual(["Kunden", "Tickets"]);
    for (const who of [tech, sued]) {
      expect((await who.get(T)).body).toEqual({ value: [], limit: 12 });
      expect((await who.call("DELETE", url, undefined, { "if-match": "*" })).status).toBe(404);
    }
    expect((await nord.call("DELETE", url, undefined, { "if-match": `W/"${sorted.value[1].version}"` })).status).toBe(204);
    expect((await nord.call("DELETE", `${T}/${b.body.id}`, undefined, { "if-match": "*" })).status).toBe(204);
    expect((await nord.get(T)).body.value).toEqual([]);
  });

  test("Gelöschte und nicht mehr geteilte Ansichten ergeben eine Kachel ohne Ansicht", async () => {
    const own = await view(nord, "Eigene"), shared = await view(tech, "Team", { shared: true }), hidden = await view(tech, "Privat");
    expect((await add(nord, hidden.id)).body.error.details[0]).toMatchObject({ target: "viewId", code: "REFERENCE_INVALID" });
    await add(nord, own.id, "Eigene"); await add(nord, shared.id, "Vom Team");
    await nord.call("DELETE", `/api/v1/views/${own.id}`, undefined, { "if-match": "*" });
    await tech.call("PUT", `/api/v1/views/${shared.id}`, { name: "Team", shared: false, state: {} }, { "if-match": "*" });
    const { value } = (await nord.get(T)).body;
    expect(value.map((t: { title: string; list: string; view: unknown }) => [t.title, t.list, t.view])).toEqual([["Eigene", "tickets", null], ["Vom Team", "tickets", null]]);
    // Umordnen und Entfernen gehen weiter, neu zuordnen auch
    const next = await view(nord, "Neu");
    expect((await nord.call("PUT", `${T}/${value[0].id}`, { title: "Eigene", viewId: next.id }, { "if-match": `W/"${value[0].version}"` })).body.view.name).toBe("Neu");
    for (const t of (await nord.get(T)).body.value) await nord.call("DELETE", `${T}/${t.id}`, undefined, { "if-match": "*" });
  });

  test("Höchstens zwölf, auch bei gleichzeitigen Anfragen; Eingaben werden geprüft", async () => {
    const v = await view(nord, "Viele");
    const results = await Promise.all(Array.from({ length: 14 }, (_, i) => add(nord, v.id, `Kachel ${i}`)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(12);
    expect(results.find((r) => r.status !== 201)!.body.error.code).toBe("HOME_TILE_LIMIT");
    expect((await add(tech, v.id)).status).toBe(422);
    const own = await view(tech, "Prüfung");
    expect((await add(tech, own.id, "  ")).body.error.details[0].code).toBe("REQUIRED");
    for (const threshold of [0, -1, 1.5, 2_000_000]) expect((await add(tech, own.id, "x", threshold)).status).toBe(400);
    expect((await add(tech, own.id, "x".repeat(61))).status).toBe(400);
  });

  test("Externe haben keine Kennzahlen, auch nicht über die Datenbank; das Protokoll nennt keine Bezeichnung", async () => {
    expect([(await mara.get(T)).status, (await mara.call("POST", T, { title: "x", viewId: (await view(mara, "Meine")).id })).status]).toEqual([403, 403]);
    const u = (await sys.owner.query("SELECT m.tenant_id, m.user_id, t.id FROM home_tile t JOIN membership m ON m.user_id = t.user_id AND m.tenant_id = t.tenant_id LIMIT 1")).rows[0];
    const as = (partnerId: string | null, userId: string) => sys.db.asPrincipal({ tenantId: u.tenant_id, userId, membershipId: "", partnerId, permissions: new Set<string>() }, async (c) => (await c.query("SELECT 1 FROM home_tile WHERE id = $1", [u.id])).rowCount);
    expect([await as(null, u.user_id), await as(u.id, u.user_id), await as(null, u.id)]).toEqual([1, 0, 0]);
    const log = (await nord.get(`${O}/AuditEvents?$filter=Entity eq 'home_tile'`)).body.value;
    expect(log.length).toBeGreaterThan(0);
    expect(JSON.stringify(log)).not.toContain("Kachel 1");
  });
});

test("Mehrfachaktion Reparaturen: Die Fassung aus der Liste gilt für If-Match, eine überholte wird abgelehnt", async () => {
  const row = (await nord.get(`${O}/Repairs?$top=1&$filter=Status ne 'closed' and Status ne 'cancelled' and Status ne 'handed_over'`)).body.value[0], url = `/api/v1/repairs/${row.ID}`;
  const patch = () => nord.call("PATCH", url, { priority: row.Priority === 2 ? 3 : 2 }, { "if-match": `W/"${row.Version}"` });
  expect((await patch()).status).toBeLessThan(300);
  expect((await patch()).status).toBe(412);
  expect((await nord.get(`${O}/Repairs(${row.ID})`)).body.Version).toBeGreaterThan(row.Version);
});
