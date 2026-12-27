import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem;
let nord: TestClient, sued: TestClient, mara: TestClient, voss: TestClient, tech: TestClient, books: TestClient;
let bakery: string, office: string;
const O = "/odata/v4";
beforeAll(async () => {
  sys = await startTestSystem();
  [nord, sued, mara, voss, tech, books] = await Promise.all(["inhaber@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example",
    "h.voss@voss-partner.example", "technik@nordlicht.example", "buchhaltung@nordlicht.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient, TestClient];
  const { value } = (await nord.get(`${O}/BusinessPartners?$select=ID,Name`)).body;
  [bakery, office] = ["Bäckerei", "Kanzlei"].map((n) => value.find((p: { Name: string }) => p.Name.startsWith(n)).ID) as [string, string];
});
afterAll(() => sys?.stop());

const report = async (who: TestClient, more: object = {}) => {
  const res = await who.call("POST", `${O}/Tickets`, { Type: "incident", Title: "Drucker streikt", Description: "Papierstau", ...(who === mara || who === voss ? {} : { PartnerID: bakery }), ...more });
  expect(res.status).toBe(201);
  return res.body;
};
const load = async (who: TestClient, id: string, query = "") => (await who.get(`${O}/Tickets(${id})${query}`)).body;
const move = async (who: TestClient, id: string, body: object, match = "*") => who.call("POST", `/api/v1/tickets/${id}/status`, body, { "if-match": match });
const say = (who: TestClient, id: string, Body: string, Visibility = "public") => who.call("POST", `${O}/Tickets(${id})/Messages`, { Body, Visibility });
const clocks = async (id: string) => {
  const { rows } = await sys.owner.query("SELECT target, started_at, due_at, paused_at, stopped_at, paused_ms::int, target_minutes FROM sla_clock WHERE task_id = $1", [id]);
  return Object.fromEntries(rows.map((r) => [r.target, r])) as Record<"response" | "resolution", Record<string, Date & number>>;
};

describe("Ablauf", () => {
  test("Incident ohne Angebot: melden, bearbeiten, rückfragen, lösen, bestätigen", async () => {
    const t = await report(mara, { Impact: 2, Urgency: 1 });
    expect(t).toMatchObject({ Status: "new", Priority: 2, PartnerID: bakery, CreatedByName: "Mara Lindental" });
    expect(t.Number).toMatch(/^INC-\d{6}$/);
    expect(await load(nord, t.ID, "?$expand=Incident,Request")).toMatchObject({ Source: "portal", Unanswered: true, Incident: { Cause: "" }, Request: null });

    expect((await move(tech, t.ID, { status: "in_progress" })).status).toBe(204);
    expect((await load(nord, t.ID, "?$expand=Assignee")).Assignee.DisplayName).toBe("Alex Brandt");
    expect((await say(tech, t.ID, "Welches Modell?")).status).toBe(201);
    expect((await move(tech, t.ID, { status: "waiting", waitReason: "customer" })).status).toBe(204);
    expect((await clocks(t.ID)).response.stopped_at).toBeInstanceOf(Date);
    expect((await clocks(t.ID)).resolution.paused_at).toBeInstanceOf(Date);
    expect((await load(nord, t.ID)).DueAt).toBeNull();

    expect((await say(mara, t.ID, "Modell X200")).status).toBe(201);
    expect(await load(nord, t.ID)).toMatchObject({ Status: "in_progress", WaitReason: null, Unanswered: true });
    expect((await clocks(t.ID)).resolution.paused_at).toBeNull();

    expect((await move(tech, t.ID, { status: "resolved" })).body.error.details[0]).toMatchObject({ target: "resolution", code: "REQUIRED" });
    expect((await move(tech, t.ID, { status: "resolved", resolution: "Walze gereinigt", cause: "Verschleiß" })).status).toBe(204);
    expect((await move(mara, t.ID, { status: "in_progress", note: "Staut schon wieder" })).status).toBe(204);
    expect(await load(nord, t.ID)).toMatchObject({ Status: "in_progress", ResolvedAt: null, Unanswered: true });
    await move(tech, t.ID, { status: "resolved", resolution: "Walze getauscht" });
    expect((await move(mara, t.ID, { status: "closed" })).status).toBe(204);
    expect(await load(mara, t.ID)).toMatchObject({ Status: "closed", Resolution: "Walze getauscht" });
    for (const res of [await say(mara, t.ID, "Danke"), await say(nord, t.ID, "Gern"), await nord.call("PATCH", `${O}/Tickets(${t.ID})`, { Title: "X" }, { "if-match": "*" })])
      expect(res.body.error.code).toBe("TICKET_CLOSED");
    expect((await move(nord, t.ID, { status: "in_progress", note: "x" })).body.error.code).toBe("TRANSITION_INVALID");
    const log = (await nord.get(`${O}/AuditEvents?$filter=EntityID eq ${t.ID} and Entity eq 'task'`)).body.value;
    expect(log.some((e: { Changes: string; ActorName: string }) => JSON.parse(e.Changes).status?.new === "closed" && e.ActorName === "Mara Lindental")).toBe(true);
  });

  test("Service Request: Genehmigung nur durch Berechtigte, Uhr steht währenddessen", async () => {
    const t = await report(nord, { Type: "request", Title: "Notebook" });
    expect((await move(tech, t.ID, { status: "approval" })).status).toBe(204);
    expect((await clocks(t.ID)).resolution.paused_at).toBeInstanceOf(Date);
    expect((await move(tech, t.ID, { status: "in_progress" })).body.error.code).toBe("TRANSITION_INVALID");
    expect((await mara.get(`/api/v1/tickets/${t.ID}/transitions`)).body.value).toEqual(["in_progress", "rejected"]);
    expect((await move(mara, t.ID, { status: "in_progress" })).status).toBe(204);
    expect((await load(mara, t.ID, "?$expand=Request")).Request).toMatchObject({ Approval: "approved", ApprovalByName: "Mara Lindental" });
    const other = await report(nord, { Type: "request" });
    await move(nord, other.ID, { status: "approval" });
    expect((await move(mara, other.ID, { status: "rejected" })).status).toBe(422);
    expect((await move(mara, other.ID, { status: "rejected", note: "Kein Budget" })).status).toBe(204);
    expect((await load(nord, other.ID, "?$expand=Messages")).Messages[0]).toMatchObject({ Body: "Kein Budget", FromCustomer: true });
    expect((await move(nord, (await report(nord)).ID, { status: "approval" })).body.error.code).toBe("TRANSITION_INVALID");
  });

  test("Versionsschutz: fehlend 428, veraltet 412, gleichzeitig gewinnt genau einer", async () => {
    const t = await report(nord);
    expect((await nord.call("POST", `/api/v1/tickets/${t.ID}/status`, { status: "in_progress" })).status).toBe(428);
    const etag = (await load(nord, t.ID))["@odata.etag"];
    const results = await Promise.all([move(nord, t.ID, { status: "in_progress" }, etag), move(tech, t.ID, { status: "in_progress" }, etag)]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 412]);
  });

  test("Zuständig sind nur aktive interne Benutzer; Bezüge gehören zum Kunden", async () => {
    const t = await report(nord);
    const patch = (body: object) => nord.call("PATCH", `${O}/Tickets(${t.ID})`, body, { "if-match": "*" });
    const user = async (email: string) => (await sys.owner.query("SELECT id FROM app_user WHERE email = $1", [email])).rows[0].id;
    expect((await patch({ AssigneeID: await user("technik@nordlicht.example") })).status).toBe(200);
    for (const email of ["mara@lindental.example", "inhaber@suedwind.example"]) expect((await patch({ AssigneeID: await user(email) })).body.error.code).toBe("REFERENCE_INVALID");
    const foreignSite = (await nord.get(`${O}/BusinessPartners(${office})/Sites`)).body.value[0].ID;
    expect((await patch({ SiteID: foreignSite })).body.error.code).toBe("REFERENCE_INVALID");
    expect((await patch({ Status: "closed" })).status).toBe(400);
    const agents = (await nord.get(`${O}/Agents`)).body.value.map((a: { DisplayName: string }) => a.DisplayName);
    expect(agents).toEqual(["Alex Brandt", "Jule Hansen", "Kim Petersen", "Robin Sommer"]);
  });
});

describe("Trennung", () => {
  test("Fremde Tickets sind für andere Kunden und Mandanten nicht vorhanden", async () => {
    const t = await report(mara);
    await say(mara, t.ID, "Vertraulich");
    for (const who of [voss, sued]) {
      expect((await who.get(`${O}/Tickets(${t.ID})`)).status).toBe(404);
      expect((await who.get(`${O}/Tickets(${t.ID})/Messages`)).status).toBe(404);
      expect((await who.get(`${O}/TicketMessages?$filter=TicketID eq ${t.ID}`)).body.value).toEqual([]);
      expect((await who.get(`/api/v1/tickets/${t.ID}/transitions`)).status).toBe(404);
      expect((await move(who, t.ID, { status: "cancelled", note: "x" })).status).toBe(404);
      expect((await say(who, t.ID, "Hallo")).status).toBe(404);
      expect((await who.call("POST", `${O}/TicketMessages`, { TicketID: t.ID, Body: "Hallo" })).status).toBe(404);
      expect((await who.get(`/api/v1/search?q=${t.Number}`)).body.value).toEqual([]);
    }
    expect((await voss.call("POST", `${O}/Tickets`, { Type: "incident", PartnerID: bakery, Title: "x", Description: "x" })).status).toBe(403);
    expect((await sued.call("POST", `${O}/Tickets`, { Type: "incident", PartnerID: bakery, Title: "x", Description: "x" })).body.error.code).toBe("REFERENCE_INVALID");
  });

  test("Interne Notizen, Fristen und Zuständigkeit bleiben auch bei direktem API-Aufruf verborgen", async () => {
    const t = await report(mara);
    expect((await say(nord, t.ID, "Kunde zahlt schlecht", "internal")).status).toBe(201);
    expect((await clocks(t.ID)).response.stopped_at).toBeNull(); // eine interne Notiz ist keine Reaktion
    expect((await load(mara, t.ID, "?$expand=Messages")).Messages).toEqual([]);
    expect((await mara.get(`${O}/TicketMessages/$count`)).body).toBe(String((await mara.get(`${O}/TicketMessages`)).body.value.length));
    expect((await mara.get(`${O}/TicketMessages?$filter=Visibility eq 'internal'`)).body.value).toEqual([]);
    expect(await load(mara, t.ID)).not.toHaveProperty("DueAt");
    for (const q of ["$filter=DueAt ne null", "$orderby=AssigneeID", "$select=Unanswered"]) expect((await mara.get(`${O}/Tickets?${q}`)).status).toBe(400);
    for (const q of ["Assignee", "SlaClocks", "Incident", "Category"]) expect((await mara.get(`${O}/Tickets(${t.ID})?$expand=${q}`)).status).toBe(403);
    for (const set of ["SlaClocks", "Incidents", "Agents", "TicketCategories"]) expect((await mara.get(`${O}/${set}`)).status).toBe(403);
    expect((await say(mara, t.ID, "x", "internal")).status).toBe(403);
    expect((await mara.call("PATCH", `${O}/Tickets(${t.ID})`, { Title: "X" }, { "if-match": "*" })).status).toBe(403);
    expect(Object.keys((await mara.get("/api/v1/tickets/summary")).body)).toEqual(["open", "resolved", "approval", "waitingCustomer"]);
    expect((await mara.get("/api/v1/sla-policies")).status).toBe(403);
  });

  test("Die Datenbank selbst verweigert externe Änderungen", async () => {
    const t = await report(mara);
    await say(nord, t.ID, "geheim", "internal");
    const tenantId = (await sys.owner.query("SELECT tenant_id FROM task WHERE id = $1", [t.ID])).rows[0].tenant_id;
    const p = { tenantId, userId: "", membershipId: "", partnerId: bakery, permissions: new Set<string>() };
    await sys.db.asPrincipal(p, async (c) => {
      expect((await c.query("UPDATE task SET priority = 1")).rowCount).toBe(0);
      expect((await c.query("SELECT 1 FROM task_message WHERE visibility = 'internal'")).rowCount).toBe(0);
      for (const table of ["sla_clock", "sla_policy", "incident", "ticket_category", "agent"]) expect((await c.query(`SELECT 1 FROM ${table}`)).rowCount).toBe(0);
    });
    await expect(sys.db.asPrincipal(p, (c) => c.query("INSERT INTO task_message (tenant_id, partner_id, task_id, visibility, body) VALUES ($1,$2,$3,'internal','x')", [tenantId, bakery, t.ID]))).rejects.toThrow(/row-level security/);
    await expect(sys.owner.query("UPDATE task_message SET body = 'x'")).rejects.toThrow(/append-only/);
    const audit = (await nord.get(`${O}/AuditEvents?$filter=Entity eq 'task_message'`)).body.value;
    expect(audit.length).toBeGreaterThan(0);
    expect(JSON.stringify(audit)).not.toContain("geheim");
  });

  test("Nur Leserechte: Buchhaltung liest, schreibt aber nicht", async () => {
    const t = await report(nord);
    expect((await load(books, t.ID)).ID).toBe(t.ID);
    expect((await say(books, t.ID, "x")).status).toBe(403);
    expect((await move(books, t.ID, { status: "in_progress" })).body.error.code).toBe("TRANSITION_INVALID");
    expect((await books.get(`/api/v1/tickets/${t.ID}/transitions`)).body.value).toEqual([]);
  });
});

describe("SLA-Uhr", () => {
  const always = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((d) => [d, [["00:00", "24:00"]]]));
  const policy = { name: "Rund um die Uhr", isDefault: false, hours: always, observeHolidays: false, closedDays: [], responseMinutes: [15, 30, 60, 120], resolutionMinutes: [60, 120, 240, 480], pauseReasons: ["customer"] };
  /** Verschiebt alle gespeicherten Zeitpunkte in die Vergangenheit: entspricht verstrichener Zeit samt Neustart. */
  const elapse = (id: string, min: number) => sys.owner.query(
    `UPDATE sla_clock SET started_at = started_at - $2 * interval '1 min', due_at = due_at - $2 * interval '1 min',
       paused_at = paused_at - $2 * interval '1 min', stopped_at = stopped_at - $2 * interval '1 min' WHERE task_id = $1`, [id, min]);
  const net = (k: Record<string, Date & number>) => Math.round((k.due_at!.getTime() - k.started_at!.getTime()) / 60_000);

  test("Kundenregel, Pause, Prioritätswechsel und Wiedereröffnung", async () => {
    const created = await nord.call("POST", "/api/v1/sla-policies", policy);
    expect(created.status).toBe(201);
    expect((await nord.call("PATCH", `${O}/BusinessPartners(${office})`, { SlaPolicyID: created.body.id }, { "if-match": "*" })).status).toBe(200);
    const t = await report(nord, { PartnerID: office, Impact: 3, Urgency: 3 });
    expect(net((await clocks(t.ID)).resolution)).toBe(480);

    await nord.call("PATCH", `${O}/Tickets(${t.ID})`, { Impact: 1, Urgency: 1 }, { "if-match": "*" });
    expect(net((await clocks(t.ID)).resolution)).toBe(60);
    expect(net((await clocks(t.ID)).response)).toBe(15);

    await move(nord, t.ID, { status: "waiting", waitReason: "supplier" }); // hält nach dieser Regel nicht an
    expect((await clocks(t.ID)).resolution.paused_at).toBeNull();
    await move(nord, t.ID, { status: "in_progress" });
    await move(nord, t.ID, { status: "waiting", waitReason: "customer" });
    await elapse(t.ID, 45);
    await say(voss, t.ID, "Bin zurück");
    let k = await clocks(t.ID);
    expect(net(k.resolution)).toBe(105); // 60 Minuten Ziel + 45 Minuten Pause
    expect(k.resolution.due_at!.getTime() - Date.now()).toBeGreaterThan(58 * 60_000);

    await move(nord, t.ID, { status: "resolved", resolution: "Erledigt" });
    await elapse(t.ID, 30);
    await move(voss, t.ID, { status: "in_progress", note: "Doch nicht" });
    k = await clocks(t.ID);
    expect(net(k.resolution)).toBe(135);
    expect(k.resolution.stopped_at).toBeNull();
    expect(k.response.stopped_at).not.toBeNull(); // die erste Reaktion bleibt gemessen

    await elapse(t.ID, 200);
    await move(nord, t.ID, { status: "waiting", waitReason: "supplier" });
    expect((await load(nord, t.ID)).DueAt < new Date().toISOString()).toBe(true);
    expect((await nord.get("/api/v1/tickets/summary")).body.overdue).toBe(1);
    // Eine Pause heilt eine bereits überschrittene Frist nicht
    await move(nord, t.ID, { status: "in_progress" });
    await move(nord, t.ID, { status: "waiting", waitReason: "customer" });
    await elapse(t.ID, 60);
    await move(nord, t.ID, { status: "in_progress" });
    expect((await load(nord, t.ID)).DueAt < new Date().toISOString()).toBe(true);
  });

  test("Regeln verwalten: Rechte, Prüfung, Version, genau ein Standard", async () => {
    expect((await tech.call("POST", "/api/v1/sla-policies", policy)).status).toBe(403);
    expect((await nord.call("POST", "/api/v1/sla-policies", { ...policy, name: "X", hours: { 1: [["17:00", "08:00"]] } })).body.error.details[0].code).toBe("INVALID_HOURS");
    expect((await nord.call("POST", "/api/v1/sla-policies", { ...policy, name: "X", hours: { 1: [["08:00", "08:01"]] } })).body.error.details[0].code).toBe("INVALID_HOURS");
    const [standard] = (await nord.get("/api/v1/sla-policies")).body.value;
    const { id, version, ...body } = standard;
    expect((await nord.call("PUT", `/api/v1/sla-policies/${id}`, body)).status).toBe(428);
    expect((await nord.call("PUT", `/api/v1/sla-policies/${id}`, { ...body, isDefault: false }, { "if-match": `W/"${version}"` })).body.error.code).toBe("DEFAULT_REQUIRED");
    expect((await sued.call("PUT", `/api/v1/sla-policies/${id}`, body, { "if-match": "*" })).status).toBe(404);
    expect((await nord.call("POST", "/api/v1/sla-policies", { ...policy, name: "Neu", isDefault: true })).status).toBe(201);
    expect((await nord.get("/api/v1/sla-policies")).body.value.filter((x: { isDefault: boolean }) => x.isDefault)).toHaveLength(1);
  });
});

describe("Eigene Status", () => {
  const set = (who: TestClient, id: string, stateId: string | null, match = "*") => who.call("POST", `/api/v1/tickets/${id}/state`, { stateId }, { "if-match": match });
  const own = async (Name: string, more: object) => (await nord.call("POST", `${O}/TicketStates`, { Name, ...more })).body.ID as string;
  let part: string, bench: string;
  beforeAll(async () => {
    part = await own("Ersatzteil bestellt", { Status: "waiting", WaitReason: "supplier" });
    bench = await own("Auf der Werkbank", { Status: "in_progress" });
  });

  test("setzt den festen Status mit, hält Fristen an und endet mit dem nächsten Wechsel", async () => {
    const t = await report(mara);
    expect((await set(tech, t.ID, bench)).status).toBe(204);
    expect(await load(tech, t.ID)).toMatchObject({ Status: "in_progress", StateName: "Auf der Werkbank", StateID: bench });
    expect((await set(tech, t.ID, part)).status).toBe(204);
    expect(await load(tech, t.ID)).toMatchObject({ Status: "waiting", WaitReason: "supplier", StateName: "Ersatzteil bestellt" });
    // Anderer Wartegrund bei gleichem festen Status
    const call = await own("Rückruf erbeten", { Status: "waiting", WaitReason: "customer" });
    expect((await set(tech, t.ID, call)).status).toBe(204);
    expect(await load(tech, t.ID)).toMatchObject({ WaitReason: "customer", StateName: "Rückruf erbeten" });
    expect((await clocks(t.ID)).resolution.paused_at).toBeInstanceOf(Date);
    // Die Antwort des Kunden beendet das Warten und damit den eigenen Status
    expect((await say(mara, t.ID, "Bin da")).status).toBe(201);
    expect(await load(tech, t.ID)).toMatchObject({ Status: "in_progress", StateID: null, StateName: "" });
    const timeline = (await nord.get(`/api/v1/tickets/${t.ID}/timeline`)).body.value;
    expect(timeline.flatMap((e: { ownState?: string }) => e.ownState ?? [])).toEqual(["Rückruf erbeten", "Ersatzteil bestellt", "Auf der Werkbank"]);
  });

  test("Umbenennen wirkt an laufenden Tickets, der feste Status bleibt gesperrt, gelöscht wird nie, nur stillgelegt", async () => {
    const t = await report(nord), any = { "if-match": "*" };
    await set(tech, t.ID, bench);
    expect((await nord.call("PATCH", `${O}/TicketStates(${bench})`, { Name: "In der Werkstatt" }, any)).status).toBe(200);
    expect(await load(tech, t.ID)).toMatchObject({ StateName: "In der Werkstatt" });
    expect((await nord.call("PATCH", `${O}/TicketStates(${bench})`, { Status: "waiting" }, any)).status).toBeGreaterThanOrEqual(400);
    expect((await nord.call("DELETE", `${O}/TicketStates(${bench})`, undefined, any)).status).toBe(405);
    expect((await set(tech, t.ID, null)).status).toBe(204);
    expect(await load(tech, t.ID)).toMatchObject({ Status: "in_progress", StateName: "" });
    await nord.call("PATCH", `${O}/TicketStates(${bench})`, { Active: false }, any);
    expect((await set(tech, t.ID, bench)).status).toBe(409);
  });

  test("Rechte, Mandanten, Prüfungen und Kundensicht", async () => {
    const t = await report(mara);
    expect((await set(mara, t.ID, part)).status).toBe(403);
    expect((await set(books, t.ID, part)).status).toBe(403);
    expect((await set(sued, t.ID, part)).status).toBe(404);
    expect((await set(tech, t.ID, part, 'W/"99"')).status).toBe(412);
    expect((await tech.call("POST", `/api/v1/tickets/${t.ID}/state`, { stateId: part })).status).toBe(428);
    expect((await tech.call("POST", `${O}/TicketStates`, { Name: "x", Status: "in_progress" })).status).toBe(403);
    expect((await mara.get(`${O}/TicketStates`)).status).toBe(403);
    expect((await sued.get(`${O}/TicketStates`)).body.value).toEqual([]);
    for (const bad of [{ Status: "resolved" }, { Status: "waiting" }, { Status: "in_progress", WaitReason: "customer" }])
      expect((await nord.call("POST", `${O}/TicketStates`, { Name: "Falsch", ...bad })).status).toBe(422);
    expect((await nord.call("POST", `${O}/TicketStates`, { Name: "ersatzteil bestellt", Status: "in_progress" })).status).toBe(409);
    await set(tech, t.ID, part);
    const seen = await load(mara, t.ID);
    expect(seen).toMatchObject({ Status: "waiting", WaitReason: "supplier" });
    expect(JSON.stringify(seen)).not.toContain("Ersatzteil bestellt");
    expect(JSON.stringify((await mara.get(`/api/v1/tickets/${t.ID}/timeline`)).body)).not.toContain("Ersatzteil bestellt");
    expect((await move(tech, t.ID, { status: "in_progress" })).status).toBe(204);
    expect((await move(tech, t.ID, { status: "resolved", resolution: "Getauscht" })).status).toBe(204);
    expect((await set(tech, t.ID, part)).status).toBe(409);
  });
});
