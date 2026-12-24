import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem;
let nord: TestClient, sued: TestClient, tech: TestClient, books: TestClient, mara: TestClient, voss: TestClient;
const O = "/odata/v4";
let bakery: string, office: string;
beforeAll(async () => {
  sys = await startTestSystem();
  [nord, sued, tech, books, mara, voss] = await Promise.all(["inhaber@nordlicht.example", "inhaber@suedwind.example", "technik@nordlicht.example", "buchhaltung@nordlicht.example", "mara@lindental.example", "h.voss@voss-partner.example"]
    .map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient, TestClient];
  const id = async (name: string) => (await nord.get(`${O}/BusinessPartners?$filter=startswith(Name,'${name}')`)).body.value[0].ID;
  [bakery, office] = [await id("Bäckerei"), await id("Kanzlei")];
});
afterAll(() => sys?.stop());

const report = async (who: TestClient, more: object = {}) =>
  (await who.call("POST", `${O}/Tickets`, { Type: "incident", Title: "Störung", Description: "x", ...(who === mara ? {} : { PartnerID: bakery }), ...more })).body;
const move = (who: TestClient, id: string, body: object) => who.call("POST", `/api/v1/tickets/${id}/status`, body, { "if-match": "*" });
const userId = async (email: string) => (await sys.owner.query("SELECT id FROM app_user WHERE email = $1", [email])).rows[0].id as string;

describe("Startseite", () => {
  test("Bereiche folgen den Rechten: Service Desk, Technik, Büro, Kunde", async () => {
    const seen = await Promise.all([nord, tech, books, mara].map(async (c) => (await c.get("/api/v1/cockpit")).body));
    expect(seen.map((s) => s.workspace)).toEqual(["desk", "technician", "office", "customer"]);
    expect(seen[0].flow).toHaveLength(14);
    expect(seen[0].flow.at(-1)).toEqual({ day: new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date()), created: 3, resolved: 0 });
    expect(seen[0].counts).toMatchObject({ open: 3, unassigned: 3, overdue: 0, mine: 0 });
    expect(seen[0].backlog.reduce((n: number, r: { count: number }) => n + r.count, 0)).toBe(3);
    expect(seen[0].workload).toEqual([{ id: null, name: null, overdue: 0, waiting: 0, open: 3 }]);
    expect(seen[0].expiring).toMatchObject([{ name: "lindental.example", kind: "expiry" }]);
    expect(seen[0].due.map((t: { priority: number }) => t.priority)[0]).toBe(2);
    expect(seen[2].waiting).toEqual([]);
  });

  test("Externe erhalten nur eigene Daten und keine internen Angaben", async () => {
    const t = await report(nord, { PartnerID: office, Title: "Nur für Voss" });
    await nord.call("POST", `${O}/Tickets(${t.ID})/Messages`, { Body: "geheim", Visibility: "internal" });
    const own = (await mara.get("/api/v1/cockpit")).body;
    expect(JSON.stringify(own)).not.toContain("Nur für Voss");
    expect(own.counts).toEqual({ open: 2, resolved: 0, approval: 0, waitingCustomer: 0 });
    for (const key of ["flow", "sla", "workload", "due", "backlog"]) expect(own).not.toHaveProperty(key);
    expect(JSON.stringify(own)).not.toMatch(/dueAt|assignee/);
    const other = (await voss.get("/api/v1/cockpit")).body;
    expect(other.activity.map((a: { kind: string }) => a.kind)).not.toContain("note");
    expect(other.devices).toBe(2); // Notebook und Drucker der Kanzlei aus den Werkstatt-Demodaten
    expect(other.expiring).toEqual([]);
    expect(JSON.stringify((await sued.get("/api/v1/cockpit")).body)).not.toMatch(/Lindental|Voss/);
  });

  test("Wartet auf mich, Fristen und Auslastung zählen nachvollziehbar", async () => {
    const me = await userId("technik@nordlicht.example");
    const late = await report(nord, { Title: "Zu spät", AssigneeID: me });
    const asked = await report(mara, { Title: "Rückfrage" });
    await nord.call("PATCH", `${O}/Tickets(${asked.ID})`, { AssigneeID: me }, { "if-match": "*" });
    await sys.owner.query("UPDATE sla_clock SET started_at = started_at - interval '40 days', due_at = now() - interval '1 hour' WHERE task_id = $1", [late.ID]);
    await sys.owner.query("UPDATE task SET due_at = now() - interval '1 hour', created_at = created_at - interval '5 days' WHERE id = $1", [late.ID]);
    const c = (await tech.get("/api/v1/cockpit")).body;
    expect(c.waiting.map((w: { title: string; reason: string }) => [w.title, w.reason])).toEqual([["Zu spät", "overdue"], ["Rückfrage", "unanswered"]]);
    expect(c.counts).toMatchObject({ mine: 2, mineOverdue: 1, mineUnanswered: 1, overdue: 1 });
    expect(c.workload[0]).toMatchObject({ name: "Alex Brandt", open: 2, overdue: 1 });
    expect(c.due[0]).toMatchObject({ title: "Zu spät", assignee: "Alex Brandt" });
    expect(c.sla).toEqual([{ target: "resolution", met: 0, missed: 1 }, { target: "response", met: 0, missed: 1 }]);
    await move(nord, late.ID, { status: "cancelled", note: "Doppelt" });
    expect((await tech.get("/api/v1/cockpit")).body.sla).toEqual([]);

    const request = await report(nord, { Type: "request", Title: "Neuer Bildschirm" });
    await move(nord, request.ID, { status: "approval" });
    expect((await nord.get("/api/v1/cockpit")).body.waiting).toMatchObject([{ title: "Neuer Bildschirm", reason: "approval" }]);
    expect((await mara.get("/api/v1/cockpit")).body.waiting).toMatchObject([{ title: "Neuer Bildschirm", reason: "approval" }]);
  });
});

describe("Ansichten und Einstellungen", () => {
  const view = { list: "tickets", name: "Dringend", shared: false, state: { prio: "1,2", sort: "DueAt" } };

  test("Eigene und geteilte Ansichten, Standard, Versionsschutz", async () => {
    const mine = await nord.call("POST", "/api/v1/views", view);
    expect(mine).toMatchObject({ status: 201, body: { name: "Dringend", own: true, author: "Kim Petersen", state: view.state } });
    expect((await nord.call("POST", "/api/v1/views", view)).body.error.code).toBe("DUPLICATE");
    expect((await nord.call("POST", "/api/v1/views", { ...view, name: "  " })).status).toBe(422);
    expect((await tech.get("/api/v1/views?list=tickets")).body).toEqual({ value: [], defaultId: null });

    const url = `/api/v1/views/${mine.body.id}`;
    const change = { name: "Dringend", shared: true, state: { prio: "1" } };
    expect((await nord.call("PUT", url, change)).status).toBe(428);
    expect((await nord.call("PUT", url, change, { "if-match": 'W/"1"' })).body).toMatchObject({ shared: true, version: 2, state: { prio: "1" } });
    expect((await nord.call("PUT", url, change, { "if-match": 'W/"1"' })).status).toBe(412);
    expect((await tech.get("/api/v1/views?list=tickets")).body.value).toMatchObject([{ own: false, author: "Kim Petersen" }]);
    expect((await tech.get("/api/v1/views?list=partners")).body.value).toEqual([]);
    expect((await tech.call("PUT", url, change, { "if-match": "*" })).status).toBe(403);
    expect((await tech.call("DELETE", url, undefined, { "if-match": "*" })).status).toBe(403);

    expect((await tech.call("PUT", "/api/v1/me/preferences/view:tickets", { value: mine.body.id })).status).toBe(200);
    expect((await tech.get("/api/v1/views?list=tickets")).body.defaultId).toBe(mine.body.id);
    expect((await nord.get("/api/v1/views?list=tickets")).body.defaultId).toBeNull();
    for (const who of [sued, mara]) {
      expect((await who.get("/api/v1/views?list=tickets")).body.value).toEqual([]);
      expect((await who.call("DELETE", url, undefined, { "if-match": "*" })).status).toBe(404);
    }
    // Verwaltung räumt geteilte Ansichten anderer auf
    const team = (await tech.call("POST", "/api/v1/views", { ...view, name: "Team", shared: true })).body;
    expect((await nord.call("DELETE", `/api/v1/views/${team.id}`, undefined, { "if-match": 'W/"1"' })).status).toBe(204);
    expect((await nord.call("DELETE", url, undefined, { "if-match": 'W/"2"' })).status).toBe(204);
  });

  test("Externe speichern für sich, teilen aber nicht – auch nicht direkt in der Datenbank", async () => {
    expect((await mara.call("POST", "/api/v1/views", { ...view, shared: true })).status).toBe(403);
    expect((await mara.call("POST", "/api/v1/views", view)).status).toBe(201);
    expect((await nord.get("/api/v1/views?list=tickets")).body.value).toEqual([]);
    expect((await voss.get("/api/v1/views?list=tickets")).body.value).toEqual([]);
    const u = (await sys.owner.query("SELECT tenant_id, user_id FROM membership WHERE user_id = $1", [await userId("mara@lindental.example")])).rows[0];
    const p = { tenantId: u.tenant_id, userId: u.user_id, membershipId: "", partnerId: bakery, permissions: new Set<string>() };
    await expect(sys.db.asPrincipal(p, (c) => c.query("UPDATE saved_view SET shared = true"))).rejects.toThrow(/row-level security/);
    await expect(sys.db.asPrincipal({ ...p, partnerId: null }, (c) => c.query("INSERT INTO saved_view (tenant_id, user_id, list, name, shared, state) SELECT $1, user_id, 'x', 'x', true, '{}' FROM membership WHERE user_id <> $2", [u.tenant_id, u.user_id]))).rejects.toThrow(/row-level security/);
  });

  test("Einstellungen sind persönlich; Inhalte stehen nicht im Protokoll", async () => {
    const value = { order: ["sla", "flow"], hidden: ["recent"] };
    expect((await nord.call("PUT", "/api/v1/me/preferences/home", { value })).body).toEqual({ value });
    expect((await nord.call("PUT", "/api/v1/me/preferences/home", { value: { ...value, hidden: [] } })).status).toBe(200);
    expect((await nord.get("/api/v1/cockpit")).body.layout).toEqual({ ...value, hidden: [] });
    expect((await tech.get("/api/v1/me/preferences/home")).body).toEqual({ value: null });
    expect((await nord.call("PUT", "/api/v1/me/preferences/Ungültig", { value })).status).toBe(400);
    const log = (await nord.get(`${O}/AuditEvents?$filter=Entity eq 'user_preference' or Entity eq 'saved_view'`)).body.value;
    expect(log.length).toBeGreaterThan(0);
    expect(JSON.stringify(log)).not.toMatch(/"(state|value)\\"/);
  });
});

describe("Zeitachse, Kundenkopf, Service-Map, Sortierung", () => {
  test("Zeitachse: Status und Priorität für alle, Zuständigkeit nur intern", async () => {
    const t = await report(mara);
    await move(tech, t.ID, { status: "in_progress" });
    await nord.call("PATCH", `${O}/Tickets(${t.ID})`, { Impact: 1, Urgency: 1 }, { "if-match": "*" });
    await move(tech, t.ID, { status: "waiting", waitReason: "customer", note: "Bitte melden" });
    const staff = (await nord.get(`/api/v1/tickets/${t.ID}/timeline`)).body.value;
    expect(staff[0]).toMatchObject({ actor: "Alex Brandt", status: { old: "in_progress", new: "waiting" }, waitReason: "customer" });
    expect(staff.some((e: { assignee?: { new: string } }) => e.assignee?.new === "Alex Brandt")).toBe(true);
    const customer = (await mara.get(`/api/v1/tickets/${t.ID}/timeline`)).body.value;
    expect(customer.map((e: { status?: { new: string }; priority?: { new: number } }) => e.status?.new ?? e.priority?.new)).toEqual(["waiting", 1, "in_progress"]);
    expect(JSON.stringify(customer)).not.toMatch(/assign/);
    for (const who of [voss, sued]) expect((await who.get(`/api/v1/tickets/${t.ID}/timeline`)).status).toBe(404);
  });

  test("Kennzahlen je Partner; Externe ohne interne Angaben und nur für sich", async () => {
    const all = (await nord.get(`/api/v1/partners/${bakery}/summary`)).body;
    expect(all).toMatchObject({ devices: 5, expiring: 1 });
    expect(all.open).toBe(Number((await nord.get(`${O}/Tickets/$count?$filter=PartnerID eq ${bakery} and Status ne 'resolved' and Status ne 'closed' and Status ne 'cancelled' and Status ne 'rejected'`)).body));
    expect(all).toHaveProperty("overdue");
    const own = (await mara.get(`/api/v1/partners/${bakery}/summary`)).body;
    expect(own.open).toBe(all.open);
    expect(own).not.toHaveProperty("overdue");
    expect((await mara.get(`/api/v1/partners/${office}/summary`)).status).toBe(404);
    expect((await sued.get(`/api/v1/partners/${bakery}/summary`)).status).toBe(404);
  });

  test("Service-Map: zwei Schritte in beide Richtungen, fremde Geräte 404", async () => {
    const server = (await nord.get(`${O}/ConfigurationItems?$filter=Name eq 'Warenwirtschaftsserver'`)).body.value[0].ID;
    const map = (await mara.get(`/api/v1/configuration-items/${server}/map`)).body;
    expect(map.nodes.map((n: { name: string; depth: number }) => [n.name, n.depth])).toEqual([["Warenwirtschaftsserver", 0], ["Kassen-VM", 1], ["Kasse Filiale Potsdam", 2]]);
    expect(map.edges).toHaveLength(2);
    for (const who of [voss, sued]) expect((await who.get(`/api/v1/configuration-items/${server}/map`)).status).toBe(404);
  });

  test("Sortieren über eine Verknüpfung; ohne Recht am Ziel oder am Verweis abgelehnt", async () => {
    const names = (await nord.get(`${O}/Tickets?$orderby=Partner/Name desc&$expand=Partner($select=Name)`)).body.value.map((t: { Partner: { Name: string } }) => t.Partner.Name);
    expect(names[0]).toBe("Kanzlei Voss & Partner");
    expect(names).toEqual([...names].sort((a, b) => b.localeCompare(a, "de")));
    expect((await nord.get(`${O}/Tickets?$orderby=Assignee/DisplayName`)).status).toBe(200);
    expect((await mara.get(`${O}/Tickets?$orderby=Partner/Name`)).status).toBe(200);
    for (const q of ["Assignee/DisplayName", "Partner/InternalNote", "Messages/Body", "Partner/Nichts"]) expect([q, (await mara.get(`${O}/Tickets?$orderby=${q}`)).status]).toEqual([q, 400]);
  });
});
