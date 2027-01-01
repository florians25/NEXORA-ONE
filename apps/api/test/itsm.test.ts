import { localDay } from "@nexora/domain";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { signEvent } from "../src/modules/itsm/events.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem;
let owner: TestClient, tech: TestClient, mara: TestClient, voss: TestClient, sued: TestClient;
const O = "/odata/v4", I = "/api/v1/itsm";
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Antworten werden mit toMatchObject geprüft
type Json = any;
const any = { "if-match": "*" };
let lindental: string, kanzlei: string, techId: string;

const create = async (set: string, body: object, client = owner): Promise<Json> => {
  const res = await client.call("POST", `${O}/${set}`, body);
  expect([set, res.status, res.body?.error?.message]).toEqual([set, 201, undefined]);
  return res.body;
};
const ticket = (body: object = {}, client = tech) => create("Tickets", { Type: "incident", ...(client === mara ? {} : { PartnerID: lindental }), Title: "Testfall", Description: "Beschreibung", ...body }, client);
const status = (id: string, body: object, client = tech) => client.call("POST", `/api/v1/tickets/${id}/status`, body, any);
const get = async (url: string, client = owner): Promise<Json> => { const res = await client.get(url); expect([url, res.status]).toEqual([url, 200]); return res.body; };
const notices = async (event: string, client = owner) => { await sys.worker.drain(); return (await get(`/api/v1/notifications?event=${event}`, client)).value; };

beforeAll(async () => {
  sys = await startTestSystem();
  // Das Wartungsfenster aus den Demodaten stünde jedem Test-Change im Weg
  await sys.owner.query("DELETE FROM maintenance_window");
  [owner, tech, mara, voss, sued] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "mara@lindental.example", "h.voss@voss-partner.example", "inhaber@suedwind.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient];
  const partners = (await get(`${O}/BusinessPartners?$select=ID,Name`)).value as { ID: string; Name: string }[];
  lindental = partners.find((p) => p.Name.includes("Lindental"))!.ID;
  kanzlei = partners.find((p) => p.Name.includes("Voss"))!.ID;
  const agents = (await get(`${O}/Agents`)).value as { ID: string; DisplayName: string }[];
  techId = agents.find((a) => a.DisplayName === "Alex Brandt")!.ID;
  await sys.worker.drain();
});
afterAll(() => sys?.stop());

describe("Ticket-Organisation", () => {
  test("Regeln setzen Warteschlange, Person, Priorität und Tag; Testlauf ändert nichts, das Protokoll nennt die Wirkung", async () => {
    const queue = await create("TicketQueues", { Name: "Netz-Team" }), fallback = await create("TicketQueues", { Name: "Allgemein-Team" });
    expect((await owner.call("PUT", `${I}/queues/${queue.ID}/members`, { userIds: [techId] })).status).toBe(204);
    const category = await create("TicketCategories", { Name: "Testkategorie", DefaultQueueID: fallback.ID }), tag = await create("TicketTags", { Name: "Prüfen" });
    await create("AssignmentRules", { Position: 1, Name: "VPN an Netz", Keywords: "vpn", SetQueueID: queue.ID, SetTagID: tag.ID });
    await create("AssignmentRules", { Position: 2, Name: "Lindental dringend", PartnerID: lindental, Sender: "@lindental.example", Keywords: "Totalausfall", SetPriority: 1, SetAssigneeID: techId });
    expect((await owner.call("POST", `${O}/AssignmentRules`, { Name: "Leer" })).body.error.details.map((d: Json) => d.target)).toEqual(["Keywords", "SetQueueID"]);
    expect((await tech.call("POST", `${O}/AssignmentRules`, { Name: "X", Keywords: "x", SetPriority: 1 })).status).toBe(403);

    const before = (await sys.owner.query("SELECT count(*)::int AS n FROM task")).rows[0].n;
    const run = (await tech.call("POST", `${I}/rules/test`, { partnerId: lindental, sender: "mara@lindental.example", title: "VPN Totalausfall", description: "" })).body;
    expect(run.result).toEqual({ queue: "Netz-Team", assignee: "Alex Brandt", priority: 1, tags: ["Prüfen"] });
    expect(run.rules.find((r: Json) => r.name === "Lindental dringend")).toMatchObject({ applied: true, met: ["partner", "sender", "keywords"], failed: [] });
    expect((await tech.call("POST", `${I}/rules/test`, { categoryId: category.ID, title: "x" })).body.result.queue).toBe("Allgemein-Team");
    expect((await tech.call("POST", `${I}/rules/test`, { recent: 50 })).body.matched).toBeGreaterThanOrEqual(0);
    expect((await sys.owner.query("SELECT count(*)::int AS n FROM task")).rows[0].n).toBe(before);

    // Auch Meldungen aus dem Portal laufen durch dieselben Regeln
    const t = await ticket({ Title: "VPN Totalausfall" }, mara);
    expect(t).not.toHaveProperty("QueueID");
    const row = await get(`${O}/Tickets(${t.ID})`, tech);
    expect(row).toMatchObject({ QueueID: queue.ID, AssigneeID: techId, Priority: 1, Tags: "|Prüfen|" });
    const detail = await get(`${I}/tickets/${t.ID}`, tech);
    expect(detail).toMatchObject({ queueName: "Netz-Team", tags: ["Prüfen"] });
    expect(detail.rules.map((r: Json) => [r.name, r.queue, r.assignee, r.priority, r.tags])).toEqual([["VPN an Netz", "Netz-Team", null, null, "Prüfen"], ["Lindental dringend", null, "Alex Brandt", 1, null]]);
    // Die Regelpriorität bleibt bei anderen Änderungen und weicht einer neuen Einstufung
    await tech.call("PATCH", `${O}/Tickets(${t.ID})`, { Title: "VPN Totalausfall Filiale" }, any);
    expect((await get(`${O}/Tickets(${t.ID})`, tech)).Priority).toBe(1);
    await tech.call("PATCH", `${O}/Tickets(${t.ID})`, { Impact: 2 }, any);
    expect((await get(`${O}/Tickets(${t.ID})`, tech)).Priority).toBe(4);
    // Standard der Kategorie, wenn keine Regel greift; Ausdrückliches bleibt
    expect((await get(`${O}/Tickets(${(await ticket({ CategoryID: category.ID })).ID})`)).QueueID).toBe(fallback.ID);
    expect((await get(`${O}/Tickets(${(await ticket({ Title: "VPN", QueueID: fallback.ID })).ID})`)).QueueID).toBe(fallback.ID);
    expect((await get(`${I}/queues`)).value.find((q: Json) => q.name === "Netz-Team")).toMatchObject({ open: 1, members: [{ name: "Alex Brandt" }] });
    // Gefiltert wird über den Tag-Namen
    expect((await get(`${O}/Tickets?$filter=contains(Tags,'|Prüfen|')`)).value).toHaveLength(2);
    await owner.call("PATCH", `${O}/TicketTags(${tag.ID})`, { Name: "Zu prüfen" }, any);
    expect((await get(`${O}/Tickets(${t.ID})`)).Tags).toBe("|Zu prüfen|");
    expect((await tech.call("POST", `/api/v1/tickets/${t.ID}/tags`, { remove: [tag.ID] })).status).toBe(204);
    expect((await get(`${O}/Tickets(${t.ID})`)).Tags).toBe("");
    for (const q of ["$filter=contains(Tags,'x')", "$select=QueueID", "$orderby=ReopenCount"]) expect((await mara.get(`${O}/Tickets?${q}`)).status).toBe(400);
  });

  test("Prioritätsmatrix ist einstellbar, muss aber schlüssig sein", async () => {
    const s = await get(`${I}/settings`), etag = { "if-match": `W/"${s.version}"` }, body = { priorityMatrix: [1, 1, 2, 2, 3, 4, 3, 4, 4], autoCloseDays: null, expiryDays: [30, 7] };
    expect((await owner.call("PUT", `${I}/settings`, body)).status).toBe(428);
    expect((await tech.call("PUT", `${I}/settings`, body, etag)).status).toBe(403);
    expect((await owner.call("PUT", `${I}/settings`, { ...body, priorityMatrix: [2, 1, 2, 2, 3, 4, 3, 4, 4] }, etag)).body.error.details[0].code).toBe("INVALID_MATRIX");
    expect((await owner.call("PUT", `${I}/settings`, body, etag)).status).toBe(200);
    expect((await owner.call("PUT", `${I}/settings`, body, etag)).status).toBe(412);
    expect((await ticket({ Impact: 1, Urgency: 2 })).Priority).toBe(1);
  });

  test("Checkliste, Unter-Tickets, verwandte Tickets", async () => {
    const parent = await ticket(), child = await ticket({ Title: "Teilaufgabe" }), other = await ticket({ PartnerID: kanzlei });
    const template = await create("StepTemplates", { Name: "Arbeitsplatz im Test", Items: "Gerät vorbereiten\n\nBenutzer anlegen" });
    expect((await tech.call("POST", `/api/v1/tickets/${parent.ID}/steps/from-template`, { templateId: template.ID })).status).toBe(204);
    const step = await create("TicketSteps", { TicketID: parent.ID, Title: "Übergabe", DueOn: "2020-01-01" }, tech);
    expect(step.Position).toBe(3);
    await tech.call("PATCH", `${O}/TicketSteps(${step.ID})`, { DoneAt: new Date().toISOString() }, any);
    expect((await get(`${I}/tickets/${parent.ID}`)).steps.map((s: Json) => [s.title, s.doneByName, s.overdue])).toEqual([["Gerät vorbereiten", "", null], ["Benutzer anlegen", "", null], ["Übergabe", "Alex Brandt", false]]);

    expect((await tech.call("POST", `/api/v1/tickets/${other.ID}/parent`, { parentId: parent.ID }, any)).body.error.code).toBe("TICKET_OTHER_PARTNER");
    expect((await tech.call("POST", `/api/v1/tickets/${child.ID}/parent`, { parentId: parent.ID }, any)).status).toBe(204);
    expect((await tech.call("POST", `/api/v1/tickets/${parent.ID}/parent`, { parentId: child.ID }, any)).body.error.code).toBe("TICKET_HIERARCHY");
    await status(parent.ID, { status: "in_progress" });
    expect((await status(parent.ID, { status: "resolved", resolution: "Fertig" })).body.error.code).toBe("CHILDREN_OPEN");
    await status(child.ID, { status: "in_progress" }); await status(child.ID, { status: "resolved", resolution: "Fertig" });
    expect((await status(parent.ID, { status: "resolved", resolution: "Fertig" })).status).toBe(204);

    expect((await tech.call("PUT", `/api/v1/tickets/${other.ID}/related/${parent.ID}`)).status).toBe(204);
    expect((await get(`${I}/tickets/${parent.ID}`)).related.map((r: Json) => r.id)).toEqual([other.ID]);
    expect((await tech.call("DELETE", `/api/v1/tickets/${parent.ID}/related/${other.ID}`)).status).toBe(204);
    expect((await get(`${I}/tickets/${other.ID}`)).related).toEqual([]);
    for (const url of [`${I}/tickets/${parent.ID}`, `${I}/queues`, `${I}/settings`, `${I}/ticket-search?q=T`]) expect([url, (await mara.get(url)).status]).toEqual([url, 403]);
    expect((await sued.get(`${I}/tickets/${parent.ID}`)).status).toBe(404);
  });

  test("Zusammenführen erhält alles und verweist auf das führende Ticket", async () => {
    const a = await ticket({ Title: "Drucker defekt", Description: "Papierstau im Flur" }, mara), b = await ticket({ Title: "Drucker im Flur" });
    const ci = (await get(`${O}/ConfigurationItems?$top=1&$filter=PartnerID eq ${lindental}`)).value[0];
    await create("TicketItems", { TicketID: a.ID, CiID: ci.ID }, tech);
    await create("TicketMessages", { TicketID: a.ID, Body: "Nur intern", Visibility: "internal" }, tech);
    expect((await tech.call("POST", `/api/v1/tickets/${a.ID}/merge`, { targetId: b.ID })).status).toBe(428);
    expect((await mara.call("POST", `/api/v1/tickets/${a.ID}/merge`, { targetId: b.ID }, any)).status).toBe(403);
    expect((await tech.call("POST", `/api/v1/tickets/${a.ID}/merge`, { targetId: b.ID }, any)).status).toBe(204);
    const source = await get(`${O}/Tickets(${a.ID})`);
    expect(source).toMatchObject({ Status: "cancelled", DuplicateOfID: b.ID, Description: "Papierstau im Flur" });
    const target = await get(`${O}/Tickets(${b.ID})?$expand=Items,Messages`);
    expect(target.Items.map((i: Json) => i.CiID)).toEqual([ci.ID]);
    expect(target.Messages[0]).toMatchObject({ Visibility: "internal" });
    expect(target.Messages[0].Body).toContain("Papierstau im Flur");
    expect(target.Messages[0].Body).toContain("Nur intern");
    expect(target.Unanswered).toBe(true);
    // Der Kunde sieht den Verweis, nicht die interne Zusammenfassung
    expect((await get(`${O}/Tickets(${a.ID})/Messages`, mara)).value[0].Body).toContain(b.Number);
    expect((await get(`${O}/Tickets(${b.ID})/Messages`, mara)).value).toEqual([]);
    expect((await get(`${I}/tickets/${b.ID}`)).duplicates.map((d: Json) => d.number)).toEqual([a.Number]);
    // Kette: das führende Ticket wird selbst zum Duplikat
    const c = await ticket({ Title: "Sammelticket" });
    expect((await tech.call("POST", `/api/v1/tickets/${b.ID}/merge`, { targetId: c.ID }, any)).status).toBe(204);
    expect((await get(`${I}/tickets/${c.ID}`)).duplicates).toHaveLength(2);
    expect((await tech.call("POST", `/api/v1/tickets/${b.ID}/merge`, { targetId: c.ID }, any)).body.error.code).toBe("TICKET_CLOSED");
  });

  test("Antwortvorlagen werden für das Ticket ausgefüllt", async () => {
    expect((await owner.call("POST", `${O}/ReplyTemplates`, { Name: "Falsch", Body: "{{geheim}}" })).body.error.details[0].code).toBe("PLACEHOLDER_UNKNOWN");
    await create("ReplyTemplates", { Name: "Rückfrage", Body: "Guten Tag {{contact.name}}, zu {{ticket.number}}: {{ agent.name }}" });
    const t = await ticket();
    expect((await get(`/api/v1/tickets/${t.ID}/reply-templates`, tech)).value.find((r: Json) => r.name === "Rückfrage").body).toBe(`Guten Tag Bäckerei Lindental GmbH, zu ${t.Number}: Alex Brandt`);
  });

  test("gelöste Tickets schließen nach der eingestellten Frist von selbst, andere nicht", async () => {
    const old = await ticket(), fresh = await ticket();
    for (const t of [old, fresh]) { await status(t.ID, { status: "in_progress" }); await status(t.ID, { status: "resolved", resolution: "Fertig" }); }
    await sys.owner.query("UPDATE task SET resolved_at = now() - interval '8 days' WHERE id = $1", [old.ID]);
    await sys.worker.drain();
    expect((await get(`${O}/Tickets(${old.ID})`)).Status).toBe("resolved"); // ausgeschaltet
    await sys.owner.query("UPDATE itsm_settings SET auto_close_days = 7");
    await sys.worker.drain();
    expect((await get(`${O}/Tickets(${old.ID})`)).Status).toBe("closed");
    expect((await get(`${O}/Tickets(${fresh.ID})`)).Status).toBe("resolved");
    await sys.owner.query("UPDATE itsm_settings SET auto_close_days = NULL");
  });
});

describe("Problem, Change und Major Incident", () => {
  test("Problem: Statusautomat, bekannter Fehler als Vorschlag beim nächsten Ticket", async () => {
    const t = await ticket({ Title: "Outlook stürzt beim Kalenderabgleich ab" });
    const made = await tech.call("POST", `${I}/problems/from-ticket/${t.ID}`);
    expect(made.status).toBe(201);
    const url = `${I}/problems/${made.body.id}/status`;
    expect((await tech.call("POST", url, { status: "resolved", cause: "x", solution: "x" }, any)).body.error.code).toBe("TRANSITION_INVALID");
    expect((await tech.call("POST", url, { status: "analysis" }, any)).status).toBe(204);
    expect((await tech.call("POST", url, { status: "known_error", cause: "Add-in" }, any)).body.error.details[0].target).toBe("workaround");
    expect((await tech.call("POST", url, { status: "known_error", cause: "Add-in fehlerhaft", workaround: "Add-in abschalten" }, any)).status).toBe(204);
    const again = await ticket({ Title: "Outlook stürzt ab" });
    expect((await get(`${I}/tickets/${again.ID}`)).suggestions[0]).toMatchObject({ number: made.body.number, workaround: "Add-in abschalten" });
    expect((await get(`${I}/known-errors?q=Kalenderabgleich`)).value).toHaveLength(1);
    expect((await tech.call("POST", `${I}/problems/${made.body.id}/links`, { ticketIds: [again.ID] })).status).toBe(204);
    const p = await get(`${O}/Problems(${made.body.id})`);
    expect(p).toMatchObject({ Status: "known_error", TicketCount: 2, AssigneeID: techId });
    expect((await tech.call("PATCH", `${O}/Problems(${p.ID})`, { Workaround: "" }, any)).status).toBe(422);
    const detail = await get(`${I}/problems/${p.ID}`);
    expect(detail.journal.map((j: Json) => j.state)).toEqual(["known_error", "analysis"]);
    await tech.call("POST", url, { status: "resolved", solution: "Update eingespielt" }, any);
    await tech.call("POST", url, { status: "closed" }, any);
    expect((await tech.call("PATCH", `${O}/Problems(${p.ID})`, { Title: "Neu" }, any)).body.error.code).toBe("ITSM_CLOSED");
    expect((await mara.get(`${O}/Problems`)).status).toBe(403);
    expect((await sued.get(`${O}/Problems(${p.ID})`)).status).toBe(404);
  });

  const plan = { Description: "Update", ImplementPlan: "1. Sichern\n2. Aktualisieren", TestPlan: "Anmeldung prüfen", BackoutPlan: "Sicherung einspielen" };
  test("Normaler Change: Bewertung über die CMDB, Vier-Augen-Genehmigung, fester Plan, Konflikte, Review", async () => {
    const items = (await get(`${O}/ConfigurationItems?$select=ID,Name,Criticality`)).value as { ID: string; Name: string }[];
    const server = items.find((i) => i.Name === "Warenwirtschaftsserver")!.ID, vm = items.find((i) => i.Name === "Kassen-VM")!.ID;
    const at = (hours: number) => new Date(Date.UTC(2031, 2, 4, hours)).toISOString(); // Dienstag
    const ch = await create("Changes", { Type: "normal", Title: "Server aktualisieren", ...plan, Tested: true, Reversible: true, Routine: true, PlannedStart: at(18), PlannedEnd: at(20) }, tech);
    expect(ch.Risk).toBe(3);
    await tech.call("POST", `${I}/changes/${ch.ID}/links`, { itemIds: [server] });
    let d = await get(`${I}/changes/${ch.ID}`, tech);
    expect(d.assessment).toMatchObject({ impact: 1, risk: 2 });
    expect(d.assessment.impactReasons.map((r: Json) => r.code)).toEqual(["OWN", "CRITICALITY"]);
    expect(d.affected.length).toBeGreaterThan(1);

    // Zweiter Change zur selben Zeit am abhängigen Gerät
    const second = await create("Changes", { Type: "normal", Title: "VM vergrößern", ...plan, PlannedStart: at(19), PlannedEnd: at(21) }, tech);
    await tech.call("POST", `${I}/changes/${second.ID}/links`, { itemIds: [vm] });
    await tech.call("POST", `${I}/changes/${second.ID}/status`, { status: "approval" }, any);
    d = await get(`${I}/changes/${ch.ID}`, tech);
    expect(d.conflicts).toMatchObject([{ kind: "dependent_item", number: second.Number, items: ["Kassen-VM"] }]);
    expect((await get(`${I}/changes/${second.ID}`, tech)).conflicts).toEqual([]); // Entwürfe zählen nicht

    // Wartungsfenster: Dienstag 19–22 Uhr Ortszeit passt (18–20 UTC = 19–21 Uhr), Mittwoch nicht
    const w = await create("MaintenanceWindows", { Name: "Mittwoch", Weekday: 3, StartsTime: "18:00", EndsTime: "06:00" }, tech);
    expect((await get(`${I}/changes/${ch.ID}`)).conflicts.map((k: Json) => k.kind)).toEqual(["dependent_item", "outside_window"]);
    await tech.call("PATCH", `${O}/MaintenanceWindows(${w.ID})`, { Weekday: 2, StartsTime: "19:00", EndsTime: "22:00" }, any);
    expect((await get(`${I}/changes/${ch.ID}`)).conflicts.map((k: Json) => k.kind)).toEqual(["dependent_item"]);
    const freeze = await create("MaintenanceWindows", { Kind: "freeze", Name: "Jahresabschluss", StartsOn: "2031-03-01", EndsOn: "2031-03-04" }, tech);
    expect((await get(`${I}/changes/${ch.ID}`)).conflicts.at(-1)).toMatchObject({ kind: "freeze", title: "Jahresabschluss" });
    const calendar = await get(`${I}/calendar?from=2031-03-03T00:00:00Z&to=2031-03-10T00:00:00Z`);
    expect(calendar.changes.map((x: Json) => typeof x.conflict)).toEqual(["boolean", "boolean"]);
    expect(calendar.changes.some((x: Json) => x.conflict)).toBe(true);
    expect(calendar.windows.map((x: Json) => [x.kind, x.startsAt])).toEqual([["freeze", "2031-02-28T23:00:00.000Z"], ["window", "2031-03-04T18:00:00.000Z"]]);
    for (const x of [w, freeze]) expect((await tech.call("DELETE", `${O}/MaintenanceWindows(${x.ID})`, undefined, any)).status).toBe(204);

    const step = (body: object, client = tech) => client.call("POST", `${I}/changes/${ch.ID}/status`, body, any), decide = (body: object, client = owner) => client.call("POST", `${I}/changes/${ch.ID}/decision`, body, any);
    expect((await step({ status: "approved" })).body.error.code).toBe("TRANSITION_INVALID");
    expect((await step({ status: "approval" })).status).toBe(204);
    expect(await notices("itsm_change")).toContainEqual(expect.objectContaining({ data: expect.objectContaining({ id: ch.ID, state: "approval", actor: "Alex Brandt" }) }));
    expect((await tech.call("PATCH", `${O}/Changes(${ch.ID})`, { BackoutPlan: "keiner" }, any)).body.error.code).toBe("CHANGE_PLAN_FIXED");
    expect((await tech.call("POST", `${I}/changes/${ch.ID}/links`, { itemIds: [vm] })).body.error.code).toBe("CHANGE_PLAN_FIXED");
    expect((await decide({ approve: true }, tech)).status).toBe(403);
    expect((await decide({ approve: false })).body.error.details[0].target).toBe("note");
    expect((await decide({ approve: true, note: "Bitte abends" })).status).toBe(204);
    expect((await decide({ approve: true })).body.error.code).toBe("TRANSITION_INVALID");
    expect((await step({ status: "implementing" })).status).toBe(204);
    expect((await step({ status: "review" })).body.error.details[0].target).toBe("outcome");
    expect((await step({ status: "review", outcome: "success" })).status).toBe(204);
    expect((await step({ status: "closed", reviewNote: "Alles wie geplant" })).status).toBe(204);
    expect(await get(`${O}/Changes(${ch.ID})`)).toMatchObject({ Status: "closed", Approval: "approved", ApprovalByName: "Kim Petersen", Outcome: "success", AssigneeID: techId });
    expect((await get(`${I}/items/${server}`, tech)).changes.map((x: Json) => x.number)).toContain(ch.Number);
  });

  test("Standard-Change folgt der genehmigten Vorlage, ein Notfall holt die Genehmigung nach", async () => {
    const templateBody = { Name: "Neustart nach Update", ...plan, PlannedMinutes: 30 };
    expect((await tech.call("POST", `${O}/ChangeTemplates`, templateBody)).status).toBe(403);
    const template = await create("ChangeTemplates", templateBody);
    expect(template.ApprovedByName).toBe("Kim Petersen");
    expect((await tech.call("POST", `${O}/Changes`, { Type: "standard", Title: "Ohne Vorlage" })).status).toBe(422);
    const s = await create("Changes", { Type: "standard", TemplateID: template.ID, PlannedStart: "2031-05-01T18:00:00Z" }, tech);
    expect(s).toMatchObject({ Title: "Neustart nach Update", TestPlan: "Anmeldung prüfen", PlannedEnd: "2031-05-01T18:30:00.000Z" });
    expect((await tech.call("PATCH", `${O}/Changes(${s.ID})`, { TestPlan: "keiner" }, any)).body.error.code).toBe("CHANGE_TEMPLATE_FIXED");
    await owner.call("PATCH", `${O}/ChangeTemplates(${template.ID})`, { TestPlan: "Neu" }, any);
    expect((await tech.call("POST", `${I}/changes/${s.ID}/status`, { status: "approved" }, any)).body.error.code).toBe("CHANGE_TEMPLATE_OUTDATED");
    await owner.call("PATCH", `${O}/ChangeTemplates(${template.ID})`, { TestPlan: "Anmeldung prüfen" }, any);
    expect((await tech.call("POST", `${I}/changes/${s.ID}/status`, { status: "approved" }, any)).status).toBe(204);
    expect((await get(`${O}/Changes(${s.ID})`)).Approval).toBe("preapproved");

    const e = await create("Changes", { Type: "emergency", Title: "Firewall ersetzen", ...plan }, owner), step = (body: object) => owner.call("POST", `${I}/changes/${e.ID}/status`, body, any);
    expect((await step({ status: "implementing" })).status).toBe(204);
    expect((await step({ status: "review", outcome: "success" })).status).toBe(204);
    expect((await step({ status: "closed", reviewNote: "x" })).body.error.code).toBe("CHANGE_APPROVAL_PENDING");
    // Einzige Person mit Genehmigungsrecht: erlaubt; mit zweiter Person greift das Vier-Augen-Prinzip
    await sys.owner.query("UPDATE role SET permissions = permissions || '{change.approve}' WHERE key = 'technician'");
    expect((await owner.call("POST", `${I}/changes/${e.ID}/decision`, { approve: true }, any)).body.error.code).toBe("CHANGE_SELF_APPROVAL");
    await sys.owner.query("UPDATE role SET permissions = array_remove(permissions, 'change.approve') WHERE key = 'technician'");
    expect((await owner.call("POST", `${I}/changes/${e.ID}/decision`, { approve: true }, any)).status).toBe(204);
    expect((await step({ status: "closed", reviewNote: "x" })).status).toBe(204);
  });

  test("Major Incident: ausrufen, Kunden informieren, gesammelt lösen, nachbereiten", async () => {
    const a = await ticket({ Title: "Internet weg" }, mara), b = await ticket({ Title: "Kein Internet", PartnerID: kanzlei }), c = await ticket({ Type: "request", Title: "Zugang" });
    await tech.call("POST", `/api/v1/tickets/${c.ID}/status`, { status: "approval" }, any);
    const made = await tech.call("POST", `${I}/majors`, { title: "Ausfall beim Provider", ticketIds: [a.ID, b.ID, c.ID] });
    expect(made.status).toBe(201);
    const id = made.body.id as string;
    expect((await tech.call("POST", `${I}/majors`, { title: "Zweiter", ticketIds: [a.ID] })).body.error.code).toBe("TICKET_IN_MAJOR");
    expect((await notices("itsm_major"))[0].data).toMatchObject({ id, number: made.body.number });
    expect((await get(`${I}/majors/${id}`)).partners.map((p: Json) => [p.name, p.tickets])).toEqual([["Bäckerei Lindental GmbH", 2], [expect.stringContaining("Voss"), 1]]);
    expect((await tech.call("POST", `${I}/majors/${id}/updates`, { body: "Der Provider arbeitet daran." })).body).toEqual({ tickets: 3 });
    expect((await get(`${O}/Tickets(${a.ID})/Messages`, mara)).value[0].Body).toBe("Der Provider arbeitet daran.");
    expect((await get(`${I}/tickets/${a.ID}`)).major.number).toBe(made.body.number);
    const step = (body: object) => tech.call("POST", `${I}/majors/${id}/status`, body, any);
    expect((await step({ status: "resolved" })).body.error.details[0].target).toBe("resolution");
    const done = await step({ status: "resolved", resolution: "Leitung wieder da", resolveTickets: true });
    expect(done.body).toEqual({ resolved: 2, skipped: [{ number: c.Number, code: "TRANSITION_INVALID" }] });
    expect(await get(`${O}/Tickets(${a.ID})`, mara)).toMatchObject({ Status: "resolved", Resolution: "Leitung wieder da" });
    expect((await step({ status: "closed" })).body.error.details[0].target).toBe("summary");
    expect((await step({ status: "closed", summary: "Ausfall 2 h", lessons: "Zweitleitung" })).status).toBe(200);
    expect((await tech.call("POST", `${I}/majors/${id}/updates`, { body: "x" })).body.error.code).toBe("ITSM_CLOSED");
    expect((await mara.get(`${O}/MajorIncidents`)).status).toBe(403);
  });
});

describe("Statusseite und Zufriedenheit", () => {
  test("Kunden sehen nur Eigenes und allgemein Freigegebenes; Abonnenten werden benachrichtigt", async () => {
    const mail = await create("StatusComponents", { Name: "E-Mail" }), own = await create("StatusComponents", { Name: "Kassensystem Lindental", PartnerID: lindental });
    const names = async (c: TestClient) => (await get("/api/v1/portal/status", c)).components.map((k: Json) => k.name);
    expect(await names(mara)).toEqual(expect.arrayContaining(["E-Mail", "Kassensystem Lindental"]));
    expect(await names(voss)).not.toContain("Kassensystem Lindental");
    expect((await mara.call("PUT", "/api/v1/portal/status/subscription", { all: true, componentIds: [] })).status).toBe(204);
    expect((await voss.call("PUT", "/api/v1/portal/status/subscription", { all: false, componentIds: [own.ID] })).status).toBe(404);
    expect((await voss.call("PUT", "/api/v1/portal/status/subscription", { all: false, componentIds: [mail.ID] })).status).toBe(204);

    const post = (body: object) => tech.call("POST", `${I}/status-events`, { kind: "incident", body: "Wir prüfen.", ...body });
    expect((await post({ title: "Niemand", published: true, componentIds: [mail.ID] })).body.error.details[0].code).toBe("STATUS_NO_AUDIENCE");
    const draft = await post({ title: "Interner Entwurf", general: true, componentIds: [mail.ID] });
    const forMara = await post({ title: "Kasse gestört", severity: "major", published: true, componentIds: [own.ID] });
    const forVoss = await post({ title: "Postfach voll", published: true, componentIds: [mail.ID], partnerIds: [kanzlei] });
    const all = await post({ title: "E-Mail verzögert", published: true, general: true, componentIds: [mail.ID] });
    expect([draft, forMara, forVoss, all].map((r) => r.status)).toEqual([201, 201, 201, 201]);
    const events = async (c: TestClient) => (await get("/api/v1/portal/status", c)).events.map((e: Json) => e.title).sort();
    expect(await events(mara)).toEqual(expect.arrayContaining(["E-Mail verzögert", "Kasse gestört"]));
    expect(await events(mara)).not.toEqual(expect.arrayContaining(["Postfach voll"]));
    expect(await events(voss)).toEqual(expect.arrayContaining(["E-Mail verzögert", "Postfach voll"]));
    const view = await get("/api/v1/portal/status", mara);
    expect(view.overall).toBe("major");
    expect(view.components.find((k: Json) => k.name === "Kassensystem Lindental").state).toBe("major");
    expect(Object.keys(view.events[0]).sort()).toEqual(["components", "endsAt", "final", "general", "id", "kind", "review", "severity", "startsAt", "state", "title", "updates"]);
    await sys.worker.drain();
    expect((await notices("itsm_status", mara)).map((n: Json) => n.data.title).sort()).toEqual(["E-Mail verzögert", "Kasse gestört"]);
    expect((await notices("itsm_status", voss)).map((n: Json) => n.data.title).sort()).toEqual(["E-Mail verzögert", "Postfach voll"]);
    expect((await tech.call("POST", `${I}/status-events/${all.body.id}/updates`, { state: "resolved", body: "Behoben." })).status).toBe(201);
    expect((await tech.call("POST", `${I}/status-events/${all.body.id}/updates`, { state: "identified", body: "x" })).body.error.code).toBe("ITSM_CLOSED");
    expect((await tech.call("PUT", `${I}/status-events/${draft.body.id}`, { title: "Entwurf", published: false, general: true }, { "if-match": 'W/"99"' })).status).toBe(412);
    await sys.worker.drain();
    expect(await notices("itsm_status", voss)).toHaveLength(3);
    for (const url of [`${I}/status-events`, `${O}/StatusComponents`]) expect((await mara.get(url)).status).toBe(403);
  });

  test("Bewertung einmal je Lösung und nur durch den Kunden", async () => {
    const t = await ticket({}, mara), url = `/api/v1/portal/tickets/${t.ID}/rating`;
    expect((await mara.call("POST", url, { score: 5 })).body.error.code).toBe("RATING_NOT_RESOLVED");
    await status(t.ID, { status: "in_progress" }); await status(t.ID, { status: "resolved", resolution: "Fertig" });
    expect((await get(url, mara)).possible).toBe(true);
    expect((await mara.call("POST", url, { score: 6 })).status).toBeGreaterThanOrEqual(400);
    expect((await tech.call("POST", url, { score: 5 })).status).toBe(403);
    expect((await voss.call("POST", url, { score: 1 })).status).toBe(404);
    expect((await mara.call("POST", url, { score: 2, comment: "Hat gedauert" })).status).toBe(201);
    expect((await mara.call("POST", url, { score: 5 })).body.error.code).toBe("RATING_EXISTS");
    // Neue Lösung, neue Bewertung
    await status(t.ID, { status: "in_progress", note: "Doch nicht" }, mara); await status(t.ID, { status: "resolved", resolution: "Jetzt aber" });
    expect((await mara.call("POST", url, { score: 5 })).status).toBe(201);
    expect((await get(`${I}/tickets/${t.ID}`)).ratings.map((r: Json) => r.score)).toEqual([5, 2]);
    expect((await get(`${O}/Tickets(${t.ID})`)).ReopenCount).toBe(1);
  });

  test("Qualitätsbericht zählt nachvollziehbar und exportiert CSV", async () => {
    const today = localDay(Date.now(), "Europe/Berlin"), year = `${today.slice(0, 4)}-01-01`;
    const q = await get(`${I}/quality?from=${year}&to=${today}&group=partner&partnerId=${lindental}`);
    const list = async (filter: string) => (await get(`${O}/Tickets?$count=true&$top=1&$filter=${encodeURIComponent(`PartnerID eq ${lindental} and DuplicateOfID eq null and ${filter}`)}`))["@odata.count"];
    const range = (f: string) => `${f} ge ${q.range.start} and ${f} lt ${q.range.end}`;
    expect(Number(await list(range("CreatedAt")))).toBe(q.total.created);
    expect(Number(await list(range("ResolvedAt")))).toBe(q.total.resolved);
    expect(Number(await list(`${range("ResolvedAt")} and ReopenCount gt 0`))).toBe(q.total.reopened);
    expect(Number(await list(`${range("ResolvedAt")} and ResolutionMet eq true`))).toBe(q.total.resolutionMet);
    expect(q.total.reopened).toBeGreaterThan(0);
    expect(q.rows).toHaveLength(1);
    expect(q.scores.reduce((n: number, s: Json) => n + s.count, 0)).toBe(2);
    const months = await get(`${I}/quality?from=${year}&to=${today}`);
    expect(months.rows.at(-1).backlog).toBe(months.total.backlog);
    expect(months.rows.reduce((n: number, r: Json) => n + r.created, 0)).toBe(months.total.created);
    const csv = await owner.get(`${I}/quality.csv?from=${year}&to=${today}&group=category`);
    expect(csv.status).toBe(200);
    expect(csv.body).toContain("Gesamt");
    expect((await owner.get(`${I}/quality?from=${today}&to=${Number(today.slice(0, 4)) - 1}-12-31`)).status).toBe(422);
    expect((await mara.get(`${I}/quality?from=${year}&to=${today}`)).status).toBe(403);
  });
});

describe("Lizenzen, Ablauf und Import", () => {
  test("Lizenzen zählen Zuweisungen und zeigen Überlizenzierung; nur Einträge desselben Kunden", async () => {
    const l = await create("Licenses", { PartnerID: lindental, Name: "Bürosoftware", Metric: "device", Quantity: 1 }, tech);
    const items = (await get(`${O}/ConfigurationItems?$filter=PartnerID eq ${lindental}`)).value;
    await create("LicenseAssignments", { LicenseID: l.ID, CiID: items[0].ID }, tech);
    const second = await create("LicenseAssignments", { LicenseID: l.ID, CiID: items[1].ID }, tech);
    expect((await tech.call("POST", `${O}/LicenseAssignments`, { LicenseID: l.ID, CiID: items[1].ID })).body.error.code).toBe("DUPLICATE");
    expect((await tech.call("POST", `${O}/LicenseAssignments`, { LicenseID: l.ID })).body.error.details[0].target).toBe("CiID");
    expect(await get(`${O}/Licenses(${l.ID})`)).toMatchObject({ Assigned: 2, Available: -1 });
    await tech.call("DELETE", `${O}/LicenseAssignments(${second.ID})`, undefined, any);
    expect((await get(`${O}/Licenses(${l.ID})`)).Available).toBe(0);
    const foreign = await create("ConfigurationItems", { PartnerID: kanzlei, Name: "Kanzlei-PC", Type: "workstation" }, tech);
    expect((await tech.call("POST", `${O}/LicenseAssignments`, { LicenseID: l.ID, CiID: foreign.ID })).body.error.code).toBe("REFERENCE_INVALID");
    expect((await get(`${I}/items/${items[0].ID}`)).licenses.filter((x: Json) => x.name !== "Bürosoftware Standard").map((x: Json) => x.name)).toEqual(["Bürosoftware"]);
    expect((await mara.get(`${O}/Licenses`)).status).toBe(403);
  });

  test("Ablaufwarnung je Stufe genau einmal", async () => {
    const inDays = (n: number) => localDay(Date.now() + n * 86_400_000, "Europe/Berlin");
    const cert = await create("ConfigurationItems", { PartnerID: lindental, Name: "Zertifikat Shop", Type: "certificate", ExpiresOn: inDays(6) }, tech);
    await create("Licenses", { PartnerID: lindental, Name: "Verlängert sich", Quantity: 5, ExpiresOn: inDays(3), AutoRenew: true }, tech);
    const run = async () => { await sys.owner.query("DELETE FROM job WHERE kind = 'itsm.expiry'"); await sys.owner.query("INSERT INTO job (tenant_id, kind, key) SELECT id, 'itsm.expiry', 'itsm.expiry:test' FROM tenant"); await sys.worker.drain(); };
    await run(); await run();
    const mine = (await notices("itsm_expiry")).filter((n: Json) => n.data.id === cert.ID);
    expect(mine).toHaveLength(1);
    expect(mine[0].data).toMatchObject({ route: "asset", kind: "certificate", due: inDays(6) });
    expect((await notices("itsm_expiry")).some((n: Json) => n.data.title === "Verlängert sich")).toBe(false);
    await tech.call("PATCH", `${O}/ConfigurationItems(${cert.ID})`, { ExpiresOn: inDays(-1) }, any);
    await run();
    expect((await notices("itsm_expiry")).filter((n: Json) => n.data.id === cert.ID)).toHaveLength(2);
    expect((await get(`${I}/expiring?days=30`)).value.map((x: Json) => x.name)).toEqual(expect.arrayContaining(["Zertifikat Shop", "Verlängert sich"]));
  });

  test("Geräteimport: Probelauf, Dubletten, Fehler je Zeile, Protokoll", async () => {
    const file = "Kunde;Name;Typ;Seriennummer;Garantie bis\nBäckerei Lindental GmbH;Büro-PC 7;Arbeitsplatz;SN-1;31.12.2030\nBäckerei Lindental GmbH;Büro-PC 8;PC;SN-1;\nBäckerei Lindental GmbH;Warenwirtschaftsserver;Server;;\nUnbekannt AG;X;Server;;\nBäckerei Lindental GmbH;Y;Raumschiff;;31.02.2030\n";
    const send = (csv: string, query = "", client = tech) => client.call("POST", `/api/v1/imports/items${query}`, Buffer.from(csv), { "content-type": "text/csv" });
    const dry = (await send(file)).body;
    expect(dry).toMatchObject({ dryRun: true, total: 5, created: 1, duplicates: 2, errors: 2 });
    expect(dry.rows.map((r: Json) => r.status)).toEqual(["ok", "duplicate", "duplicate", "error", "error"]);
    expect(dry.rows[4].messages.map((m: Json) => m.column)).toEqual(["Typ", "Garantie bis"]);
    expect((await send(file, "?dryRun=false")).body.error.code).toBe("IMPORT_HAS_ERRORS");
    const good = file.split("\n").slice(0, 4).join("\n");
    expect((await send(good, "?dryRun=false&fileName=geraete.csv")).body).toMatchObject({ created: 1, duplicates: 2, errors: 0 });
    expect((await send(good, "?dryRun=false")).body.error.code).toBe("IMPORT_ALREADY_DONE");
    expect((await get(`${O}/ConfigurationItems?$filter=SerialNumber eq 'SN-1'`)).value).toMatchObject([{ Name: "Büro-PC 7", WarrantyUntil: "2030-12-31" }]);
    expect((await sys.owner.query("SELECT count(*)::int AS n FROM import_row WHERE ci_id IS NOT NULL")).rows[0].n).toBe(1);
    expect((await send("Name\nX")).body.error.code).toBe("IMPORT_ITEM_COLUMNS");
    expect((await send(file, "", mara)).status).toBe(403);
    expect((await owner.get("/api/v1/exports/items")).body).toContain("Büro-PC 7");
  });
});

describe("Ereigniseingang", () => {
  let id: string, key: string;
  const send = async (body: object | string, more: { key?: string; at?: number; signature?: string; id?: string } = {}) => {
    const raw = typeof body === "string" ? body : JSON.stringify(body), at = String(more.at ?? Math.floor(Date.now() / 1000)), used = more.key ?? key;
    const res = await sys.app.inject({
      method: "POST", url: `/api/v1/events/${more.id ?? id}`, payload: raw,
      headers: { "content-type": "application/json", authorization: `Bearer ${used}`, "x-nexora-timestamp": at, "x-nexora-signature": `sha256=${more.signature ?? signEvent(used, at, raw)}` },
    });
    return { status: res.statusCode, body: res.json() };
  };
  let n = 0;
  const alert = (body: object = {}) => ({ key: "disk", severity: "critical", title: "Platte voll", device: "Warenwirtschaftsserver", n: n++, ...body }); // n macht jede Unterschrift eindeutig

  beforeAll(async () => {
    expect((await tech.call("POST", `${I}/event-sources`, { name: "Überwachung" })).status).toBe(403);
    ({ id, key } = (await owner.call("POST", `${I}/event-sources`, { name: "Überwachung" })).body);
  });

  test("der Schlüssel ist nur gehasht gespeichert; falscher Schlüssel, alte Zeit, falsche Unterschrift und Wiederholung scheitern", async () => {
    expect(JSON.stringify((await sys.owner.query("SELECT * FROM event_source WHERE id = $1", [id])).rows)).not.toContain(key);
    expect(JSON.stringify((await sys.owner.query("SELECT changes FROM audit_event WHERE entity = 'event_source'")).rows)).not.toMatch(/key_hash/);
    expect(JSON.stringify(await get(`${O}/EventSources`))).not.toMatch(/hash/i);
    const now = Math.floor(Date.now() / 1000), hash = (await sys.owner.query("SELECT key_hash FROM event_source WHERE id = $1", [id])).rows[0].key_hash;
    const results = [
      await send(alert(), { key: "nxe_falsch" }), await send(alert(), { key: hash }), await send(alert(), { at: now - 400 }), await send(alert(), { at: now + 400 }),
      await send(alert(), { signature: "0".repeat(64) }), await send(alert(), { signature: "kurz" }), await send(alert(), { id: "00000000-0000-4000-8000-000000000000" })];
    expect(results.map((r) => [r.status, r.body.error.code])).toEqual(Array(7).fill([401, "EVENT_REJECTED"]));
    expect((await send("{kaputt")).status).toBe(400);
    expect((await send({ key: "x" })).body.error.details[0].target).toBe("title");
    expect((await get(`${O}/EventDeliveries?$filter=Result eq 'rejected'&$orderby=CreatedAt`)).value.map((d: Json) => d.Reason)).toEqual(["key", "key", "timestamp", "timestamp", "signature", "signature", "json", "content"]);
    const body = alert({ key: "replay", status: "resolved" });
    expect((await send(body, { at: now })).status).toBe(202);
    expect((await send(body, { at: now })).body.error.code).toBe("EVENT_REPLAYED");
  });

  test("Meldung wird Ticket mit Gerät, Wiederholungen bündeln, Entwarnung löst, Rückfall öffnet wieder", async () => {
    const first = (await send(alert())).body;
    expect(first.result).toBe("created");
    const t = (await get(`${O}/Tickets?$filter=Number eq '${first.ticket}'&$expand=Items`)).value[0];
    expect(t).toMatchObject({ PartnerID: lindental, Source: "monitoring", CreatedByName: "Überwachung", Priority: 1, Status: "new" });
    expect(t.Items).toHaveLength(1);
    const more = await Promise.all([send(alert()), send(alert()), send(alert())]);
    expect(more.map((r) => r.body)).toEqual(Array(3).fill({ result: "bundled", ticket: first.ticket }));
    expect((await get(`${I}/tickets/${t.ID}`)).alerts).toMatchObject([{ occurrences: 4, status: "open", source: "Überwachung" }]);
    expect((await send(alert({ status: "resolved" }))).body).toEqual({ result: "resolved", ticket: first.ticket });
    expect(await get(`${O}/Tickets(${t.ID})`)).toMatchObject({ Status: "resolved", Resolution: "Überwachung meldet Entwarnung: Platte voll" });
    expect((await send(alert())).body).toEqual({ result: "repeated", ticket: first.ticket });
    expect(await get(`${O}/Tickets(${t.ID})`)).toMatchObject({ Status: "in_progress", ReopenCount: 1 });
    // Arbeitet jemand daran, bleibt das Ticket offen und erhält nur eine Notiz
    await tech.call("PATCH", `${O}/Tickets(${t.ID})`, { AssigneeID: techId }, any);
    await send(alert({ status: "resolved" }));
    expect((await get(`${O}/Tickets(${t.ID})?$expand=Messages`))).toMatchObject({ Status: "in_progress", Messages: expect.arrayContaining([expect.objectContaining({ Visibility: "internal" })]) });
    expect((await send(alert({ status: "resolved" }))).body.result).toBe("ignored");
    expect((await send(alert({ key: "klein", severity: "low" }))).body).toEqual({ result: "ignored", ticket: null });
  });

  test("Unbekannte Geräte warten auf Zuordnung; danach entsteht das Ticket", async () => {
    expect((await send(alert({ key: "fremd", device: "Unbekannt" }))).body).toEqual({ result: "unassigned", ticket: null });
    const a = (await get(`${O}/EventAlerts?$filter=TicketID eq null and Key eq 'fremd'`)).value[0];
    expect((await notices("itsm_alert"))[0].data).toMatchObject({ id: a.ID, route: "events" });
    expect((await mara.call("POST", `${I}/alerts/${a.ID}/assign`, { partnerId: lindental }, any)).status).toBe(403);
    const made = await tech.call("POST", `${I}/alerts/${a.ID}/assign`, { partnerId: kanzlei }, any);
    expect(made.status).toBe(200);
    expect((await get(`${O}/Tickets(${made.body.id})`)).PartnerID).toBe(kanzlei);
    expect((await send(alert({ key: "fremd", device: "Unbekannt" }))).body).toEqual({ result: "bundled", ticket: made.body.number });
  });

  test("Schlüsselwechsel, Abschalten und Ratenbegrenzung", async () => {
    const old = key;
    key = (await owner.call("POST", `${I}/event-sources/${id}/key`, undefined, any)).body.key;
    expect((await send(alert({ status: "resolved" }), { key: old })).status).toBe(401);
    expect((await send(alert({ status: "resolved" }))).status).toBe(202);
    const codes = [];
    for (let i = 0; i < 125; i++) codes.push((await send("{", { key: "x" })).status);
    expect(codes).toContain(429);
    await owner.call("PATCH", `${O}/EventSources(${id})`, { Active: false }, any);
    expect((await sued.get(`${O}/EventSources(${id})`)).status).toBe(404);
  });
});

describe("Öffentliche Statusseite", () => {
  const S = `${I}/status-page`;
  /** Abruf ganz ohne Anmeldung */
  const open = async (url: string) => sys.app.inject({ method: "GET", url: `/api/v1/public/status/${url.split("/").pop()!}` });
  const put = async (body: object, client = owner) => client.call("PUT", S, body, { "if-match": `W/"${(await get(S)).version}"` });

  test("ist ab Werk aus, nur Verwalter schalten sie, und nur die gültige Adresse öffnet sie", async () => {
    expect(await get(S)).toMatchObject({ enabled: false, url: null });
    expect((await mara.get(S)).status).toBe(403);
    expect((await put({ enabled: true }, tech)).status).toBe(403);
    expect((await owner.call("PUT", S, { enabled: true }, { "if-match": 'W/"999"' })).status).toBe(412);
    const { body: on } = await put({ enabled: true });
    expect(on.url).toMatch(/\/portal\/#\/status-page\/[\w-]{43}$/);
    const page = await open(on.url);
    expect([page.statusCode, page.headers["x-robots-tag"], page.headers["cache-control"]]).toEqual([200, "noindex, nofollow", "no-store"]);
    for (const wrong of ["x", "A".repeat(43)]) expect((await open(wrong)).json().error.code).toBe("LINK_INVALID");
    // Das Geheimnis selbst steht nicht in der Datenbank
    expect(JSON.stringify((await sys.owner.query("SELECT * FROM itsm_settings")).rows)).not.toContain(on.url.split("/").pop());
    expect((await get(S, sued))).toMatchObject({ enabled: false, url: null });

    const { body: renewed } = await put({ enabled: true, renew: true });
    expect(renewed.url).not.toBe(on.url);
    expect([(await open(on.url)).statusCode, (await open(renewed.url)).statusCode]).toEqual([404, 200]);
    expect((await put({ enabled: false })).body).toMatchObject({ enabled: false, url: null });
    expect((await open(renewed.url)).statusCode).toBe(404);
    expect((await put({ enabled: true })).body.url).toBe(renewed.url);
  });

  test("zeigt nur ausdrücklich Öffentliches und nie etwas über Kunden", async () => {
    const shown = await create("StatusComponents", { Name: "Hosting offen", Description: "Webserver", Public: true });
    const hidden = await create("StatusComponents", { Name: "Interner Dienst GEHEIM" }), own = await create("StatusComponents", { Name: "Kasse GEHEIM", PartnerID: lindental });
    expect((await owner.call("PATCH", `${O}/StatusComponents(${own.ID})`, { Public: true }, any)).body.error.details[0].code).toBe("STATUS_PUBLIC_CUSTOMER");
    const post = (body: object) => tech.call("POST", `${I}/status-events`, { kind: "incident", body: "Wir prüfen.", severity: "major", published: true, general: true, ...body });
    expect((await post({ title: "x", public: true, partnerIds: [lindental] })).body.error.details[0].code).toBe("STATUS_PUBLIC_CUSTOMER");
    expect((await post({ title: "x", public: true, componentIds: [own.ID] })).body.error.details[0].code).toBe("STATUS_PUBLIC_CUSTOMER");
    const event = await post({ title: "Webserver langsam", public: true, componentIds: [shown.ID, hidden.ID] });
    expect(event.status).toBe(201);
    // Allgemein für alle Kunden heißt noch nicht öffentlich, und ein Entwurf ist es nie
    expect((await post({ title: "Allgemein GEHEIM", componentIds: [shown.ID] })).status).toBe(201);
    expect((await post({ title: "Nur Kunde GEHEIM", general: false, public: true, partnerIds: [lindental] })).status).toBe(201);
    expect((await post({ title: "Entwurf GEHEIM", published: false, public: true, componentIds: [shown.ID] })).status).toBe(201);
    expect((await tech.call("POST", `${I}/status-events/${event.body.id}/updates`, { state: "identified", body: "Ursache gefunden." })).status).toBe(201);

    const { url } = await get(S), res = await open(url), page = res.json();
    expect(res.body).not.toMatch(/GEHEIM|Lindental|Voss|Alex|10\d{5}/);
    // Kennungen gibt es nur für das Gezeigte: Dienst und Meldung
    expect(new Set(res.body.match(/[0-9a-f]{8}-[0-9a-f-]{27}/g))).toEqual(new Set([shown.ID, event.body.id]));
    expect(Object.keys(page).sort()).toEqual(["checkedAt", "company", "components", "events", "overall", "subscribe", "summary"]);
    expect(page).toMatchObject({ overall: "major", components: [{ name: "Hosting offen", description: "Webserver", state: "major" }] });
    expect(page.components).toHaveLength(1);
    expect(page.events).toHaveLength(1);
    expect(Object.keys(page.events[0]).sort()).toEqual(["components", "endsAt", "final", "id", "kind", "review", "severity", "startsAt", "state", "title", "updates"]);
    expect(page.events[0]).toMatchObject({ title: "Webserver langsam", state: "identified", endsAt: null, components: [{ id: shown.ID, name: "Hosting offen" }] });
    expect(page.events[0].updates.map((u: Json) => Object.keys(u).sort())).toEqual([["at", "body", "state"], ["at", "body", "state"]]);

    // Wird aus dem Dienst einer für einen Kunden, verschwindet die Meldung ganz, auch wenn sie noch als öffentlich gilt
    await owner.call("PATCH", `${O}/StatusComponents(${hidden.ID})`, { PartnerID: lindental }, any);
    expect((await open(url)).json().events).toEqual([]);
    await owner.call("PATCH", `${O}/StatusComponents(${hidden.ID})`, { PartnerID: null }, any);
    // Nicht mehr allgemein heißt nicht mehr öffentlich; die Kundensicht verrät die Kennzeichnung nicht
    expect((await get("/api/v1/portal/status", mara)).events.every((e: Json) => !("public" in e))).toBe(true);
    const { version } = (await get(`${I}/status-events`)).value.find((e: Json) => e.id === event.body.id);
    expect((await tech.call("PUT", `${I}/status-events/${event.body.id}`, { title: "Webserver langsam", published: true, general: false, partnerIds: [kanzlei] }, { "if-match": `W/"${version}"` })).status).toBeLessThan(300);
    expect((await open(url)).json()).toMatchObject({ overall: "operational", events: [] });
  });

  test("begrenzt die Abrufe", async () => {
    const { url } = await get(S), codes = await Promise.all(Array.from({ length: 125 }, () => open(url).then((r) => r.statusCode)));
    expect(codes).toContain(429);
  });
});

test("Statusmeldungen per E-Mail bekommt nur, wer sie einschaltet und die Meldung sehen darf", async () => {
  // Nur aufzeichnen, nichts versenden
  const { version, smtpPasswordSet: _a, imapPasswordSet: _b, suspended: _c, fetch: _d, ...current } = await get("/api/v1/communication/settings");
  expect((await owner.call("PUT", "/api/v1/communication/settings", { ...current, mode: "record", fromAddress: "service@nordlicht.example", smtpHost: "127.0.0.1" }, { "if-match": `W/"${version}"` })).status).toBeLessThan(300);
  const mails = async (title: string) => { await sys.worker.drain(); return (await sys.owner.query("SELECT recipient, subject, body, status FROM mail_outbound WHERE subject LIKE '%' || $1 ORDER BY recipient", [title])).rows as Json[]; };
  const contact = await create("Contacts", { PartnerID: kanzlei, LastName: "Statusleser", Email: "Status@voss-partner.example" });
  expect(contact.StatusMail).toBe(false);
  expect((await voss.get(`${O}/Contacts(${contact.ID})`)).body).not.toHaveProperty("StatusMail");
  const post = async (title: string, body: object) => expect((await tech.call("POST", `${I}/status-events`, { kind: "incident", body: "Wir prüfen.", title, published: true, ...body })).status).toBe(201);
  await mara.call("PUT", "/api/v1/portal/status/subscription", { all: true, componentIds: [] });
  expect((await get("/api/v1/portal/status", mara)).byMail).toBe(false);
  await post("Vor dem Einschalten", { general: true });
  expect(await mails("Vor dem Einschalten")).toEqual([]);

  expect((await mara.call("PUT", "/api/v1/portal/status/subscription", { all: true, componentIds: [], byMail: true })).status).toBe(204);
  expect((await get("/api/v1/portal/status", mara)).byMail).toBe(true);
  expect((await owner.call("PATCH", `${O}/Contacts(${contact.ID})`, { StatusMail: true }, any)).status).toBe(200);
  // Hat jemand einen Zugang, gilt die eigene Einstellung und nicht der Haken am Ansprechpartner
  await create("Contacts", { PartnerID: kanzlei, LastName: "Voss mit Zugang", Email: "h.voss@voss-partner.example", StatusMail: true });
  await post("Für alle", { general: true });
  const all = await mails("Für alle");
  expect(all.map((m) => m.recipient)).toEqual(["mara@lindental.example", "status@voss-partner.example"]);
  expect(all[0]).toMatchObject({ subject: "Wird untersucht: Für alle" });
  expect(all[0].body).toMatch(/Wir prüfen\.[^]*\/portal\/#\/status/);
  await post("Nur Kanzlei", { partnerIds: [kanzlei] });
  expect((await mails("Nur Kanzlei")).map((m) => m.recipient)).toEqual(["status@voss-partner.example"]);
  expect(new Set(all.map((m) => m.status))).toEqual(new Set(["recorded"]));
  const own = await create("StatusComponents", { Name: "Nur für die Bäckerei", PartnerID: lindental });
  await post("Nur Bäckerei", { componentIds: [own.ID] });
  expect((await mails("Nur Bäckerei")).map((m) => m.recipient)).toEqual(["mara@lindental.example"]);
});

describe("Interne Fristen der Teams", () => {
  const detail = async (id: string) => (await get(`${I}/tickets/${id}`, tech)).ola;
  /** Verschiebt den Beginn in die Vergangenheit; die Uhr rechnet rund um die Uhr, damit der Test nicht vom Wochentag abhängt */
  const age = (id: string, minutes: number) => sys.owner.query(
    `UPDATE ola_clock SET started_at = started_at - make_interval(mins => $2), rules = rules || '{"hours":{"1":[["00:00","24:00"]],"2":[["00:00","24:00"]],"3":[["00:00","24:00"]],"4":[["00:00","24:00"]],"5":[["00:00","24:00"]],"6":[["00:00","24:00"]],"7":[["00:00","24:00"]]},"observeHolidays":false}' WHERE task_id = $1 AND ended_at IS NULL`, [id, minutes]);
  const move = async (id: string, body: object) => expect((await tech.call("PATCH", `${O}/Tickets(${id})`, body, any)).status).toBe(200);
  let team: string, plain: string;
  beforeAll(async () => {
    team = (await create("TicketQueues", { Name: "Netzwerkteam", TakeoverMinutes: 120, CompletionMinutes: 480 })).ID;
    plain = (await create("TicketQueues", { Name: "Ohne Fristen" })).ID;
    expect((await owner.call("PUT", `${I}/queues/${team}/members`, { userIds: [techId] })).status).toBe(204);
  });

  test("die Uhr folgt Warteschlange, Übernahme, Pause und Lösung", async () => {
    expect((await owner.call("POST", `${O}/TicketQueues`, { Name: "Falsch", TakeoverMinutes: 0 })).body.error.details[0].target).toBe("TakeoverMinutes");
    const t = await ticket();
    await move(t.ID, { QueueID: plain, AssigneeID: null });
    expect(await detail(t.ID)).toBeNull();
    await move(t.ID, { QueueID: team });
    expect(await detail(t.ID)).toMatchObject({ queue: "Netzwerkteam", takeover: { state: "open", doneAt: null }, completion: { state: "open" } });
    await move(t.ID, { AssigneeID: techId });
    expect(await detail(t.ID)).toMatchObject({ takeover: { state: "met" }, completion: { state: "open" } });
    await status(t.ID, { status: "in_progress" });
    expect((await status(t.ID, { status: "waiting", waitReason: "customer" })).status).toBeLessThan(300);
    expect(await detail(t.ID)).toMatchObject({ completion: { state: "paused" } });
    await status(t.ID, { status: "in_progress" });
    expect((await sys.owner.query("SELECT jsonb_array_length(pauses) AS n, paused_at FROM ola_clock WHERE task_id = $1", [t.ID])).rows).toEqual([{ n: 1, paused_at: null }]);
    await status(t.ID, { status: "resolved", resolution: "Fertig" });
    expect(await detail(t.ID)).toMatchObject({ completion: { state: "met" } });
    // Wieder geöffnet beginnt ein neuer Aufenthalt
    await status(t.ID, { status: "in_progress", note: "Doch noch gestört" });
    expect(await detail(t.ID)).toMatchObject({ takeover: { state: "met" }, completion: { state: "open" } });
    await move(t.ID, { QueueID: plain });
    expect((await sys.owner.query("SELECT count(*)::int AS n FROM ola_clock WHERE task_id = $1 AND ended_at IS NOT NULL", [t.ID])).rows[0].n).toBe(2);
  });

  test("überschrittene Fristen melden sich einmal beim Team und stehen in der Auswertung; Kunden sehen nichts davon", async () => {
    const t = await ticket({}, mara);
    await move(t.ID, { QueueID: team, AssigneeID: null });
    await age(t.ID, 180);
    expect(await detail(t.ID)).toMatchObject({ takeover: { state: "late" }, completion: { state: "open" } });
    const mine = async (client: TestClient) => (await notices("ola_overdue", client)).filter((n: Json) => n.data.number === t.Number);
    await sys.owner.query("SELECT schedule_itsm_jobs()");
    expect(await mine(tech)).toHaveLength(1);
    expect((await mine(tech))[0].data).toMatchObject({ queue: "Netzwerkteam", target: "takeover" });
    expect(await mine(owner)).toHaveLength(0);
    await sys.owner.query("UPDATE job SET finished_at = now() - interval '5 minutes' WHERE kind = 'itsm.ola'");
    await age(t.ID, 400);
    await sys.owner.query("SELECT schedule_itsm_jobs()");
    expect((await mine(tech)).map((n: Json) => n.data.target).sort()).toEqual(["completion", "takeover"]);

    const today = localDay(Date.now(), "Europe/Berlin"), from = localDay(Date.now() - 3 * 86_400_000, "Europe/Berlin"), report = `${I}/ola?from=${from}&to=${today}`;
    const row = (await get(report)).value.find((x: Json) => x.id === team);
    expect(row).toMatchObject({ name: "Netzwerkteam", received: 3, takeoverMet: 2, takeoverTotal: 3, completionMet: 2, completionTotal: 3, late: 1 });
    expect((await owner.get(`${I}/ola?from=${today}&to=${from}`)).status).toBe(422);
    expect((await get(report, sued)).value).toEqual([]);

    // Kunden: weder Auswertung noch Einstellung, Hinweis oder ein Wort im eigenen Ticket
    expect([(await mara.get(report)).status, (await mara.get(`${I}/tickets/${t.ID}`)).status, (await mara.get(`${O}/TicketQueues`)).status]).toEqual([403, 403, 403]);
    expect(await mine(mara)).toHaveLength(0);
    for (const url of [`${O}/Tickets(${t.ID})`, "/api/v1/notifications", "/api/v1/me/notification-preferences"]) expect(JSON.stringify(await get(url, mara))).not.toMatch(/ola|Netzwerkteam|takeover/i);
    const tenantId = (await sys.owner.query("SELECT tenant_id FROM business_partner WHERE id = $1", [lindental])).rows[0].tenant_id;
    await sys.db.asPrincipal({ tenantId, userId: "", membershipId: "", partnerId: lindental, permissions: new Set() }, async (c) => expect((await c.query("SELECT 1 FROM ola_clock")).rowCount).toBe(0));
  });
});

test("Andere Mandanten und Kunden erreichen keine ITSM-Daten", async () => {
  const sets = ["Problems", "Changes", "MajorIncidents", "AssignmentRules", "AssignmentLogs", "TicketTags", "TicketSteps", "Licenses", "LicenseAssignments", "EventSources", "EventAlerts", "TicketRatings", "StatusComponents", "ReplyTemplates"];
  for (const set of sets) {
    expect([set, (await sued.get(`${O}/${set}`)).body.value]).toEqual([set, []]);
    expect([set, (await mara.get(`${O}/${set}`)).status]).toEqual([set, 403]);
  }
  // Auch wenn die Anwendung sich irrte: mit Kundenkontext liefert die Datenbank nichts
  const tenantId = (await sys.owner.query("SELECT tenant_id FROM business_partner WHERE id = $1", [lindental])).rows[0].tenant_id;
  await sys.db.asPrincipal({ tenantId, userId: "", membershipId: "", partnerId: lindental, permissions: new Set() }, async (c) => {
    for (const t of ["problem", "change_request", "major_incident", "itsm_link", "itsm_journal", "assignment_rule", "assignment_log", "ticket_tag", "task_tag", "task_step", "task_relation", "status_event", "status_component", "license", "event_source", "event_alert", "event_delivery"])
      expect([t, (await c.query(`SELECT 1 FROM ${t}`)).rowCount]).toEqual([t, 0]);
  });
  await expect(sys.owner.query("DELETE FROM itsm_journal")).rejects.toThrow(/append-only/);
});

describe("Wiederkehrend, abgetrennt, nachgefasst, geplant", () => {
  const drain = async () => { await sys.owner.query("SELECT schedule_itsm_jobs()"); await sys.worker.drain(); };
  const settings = async (change: object) => {
    const { version, ...rest } = await get(`${I}/settings`);
    return owner.call("PUT", `${I}/settings`, { ...rest, ...change }, { "if-match": `W/"${version}"` });
  };
  const day = (n: number) => new Date(Date.parse(`${localDay(Date.now(), "Europe/Berlin")}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

  test("Wiederholung legt je Termin genau ein Ticket mit Checkliste und Aufwand an, auch nach einer Pause nur eines", async () => {
    const steps = await create("StepTemplates", { Name: "Sicherung prüfen", Items: "Protokoll lesen\nRücksicherung testen" });
    expect((await owner.call("POST", `${O}/TicketSchedules`, { Title: "X" })).body.error.details.map((d: Json) => d.target)).toEqual(["PartnerID", "FirstOn"]);
    expect((await tech.call("POST", `${O}/TicketSchedules`, { Title: "X", PartnerID: lindental, FirstOn: day(0) })).status).toBe(403);
    const later = await create("TicketSchedules", { Title: "Später", PartnerID: lindental, FirstOn: day(3), Unit: "week" });
    expect(later.NextOn).toBe(day(3));
    const s = await create("TicketSchedules", { Title: "Datensicherung prüfen", PartnerID: lindental, FirstOn: day(0), Unit: "week", Count: 2, StepTemplateID: steps.ID, EstimatedMinutes: 45, AssigneeID: techId });
    // Der Dienst war vier Wochen aus: ein Ticket, nicht drei
    await sys.owner.query("UPDATE ticket_schedule SET first_on = first_on - 28, next_on = next_on - 28 WHERE id = $1", [s.ID]);
    await drain(); await drain();
    const made = (await sys.owner.query("SELECT id, type, assignee_id, estimated_minutes FROM task WHERE schedule_id = $1", [s.ID])).rows;
    expect(made).toMatchObject([{ type: "request", assignee_id: techId, estimated_minutes: 45 }]);
    expect(await get(`${I}/tickets/${made[0].id}`, tech)).toMatchObject({ schedule: "Datensicherung prüfen", estimatedMinutes: 45, bookedMinutes: 0, steps: [{ title: "Protokoll lesen" }, { title: "Rücksicherung testen" }] });
    expect(await get(`${O}/TicketSchedules(${s.ID})`)).toMatchObject({ LastOn: day(0), NextOn: day(14), LastError: "" });
    expect((await sys.owner.query("SELECT 1 FROM task WHERE schedule_id = $1", [later.ID])).rowCount).toBe(0);
    // Am selben Tag neu eingeschaltet: kein zweites Ticket
    for (const Active of [false, true]) expect((await owner.call("PATCH", `${O}/TicketSchedules(${s.ID})`, { Active }, any)).status).toBe(200);
    await drain();
    expect((await sys.owner.query("SELECT 1 FROM task WHERE schedule_id = $1", [s.ID])).rowCount).toBe(1);
  });

  test("Eine Wiederholung, die sich nicht anlegen lässt, nennt den Grund und hält die übrigen nicht auf", async () => {
    const gone = await create("BusinessPartners", { Name: "Aufgelöst GmbH", IsCustomer: true });
    const bad = await create("TicketSchedules", { Title: "Alt", PartnerID: gone.ID, FirstOn: day(0) }), good = await create("TicketSchedules", { Title: "Neu", PartnerID: lindental, FirstOn: day(0) });
    await sys.owner.query("UPDATE business_partner SET status = 'archived' WHERE id = $1", [gone.ID]);
    await drain();
    expect((await get(`${O}/TicketSchedules(${bad.ID})`)).LastError).toBe("PARTNER_BLOCKED");
    expect((await get(`${O}/TicketSchedules(${good.ID})`)).LastOn).toBe(day(0));
  });

  test("Abtrennen nimmt eine öffentliche Nachricht in ein neues Ticket mit, nie eine interne Notiz", async () => {
    const t = await ticket({}, mara), text = "Außerdem druckt der Drucker nicht.";
    const said = await create("TicketMessages", { TicketID: t.ID, Body: text }, mara), note = await create("TicketMessages", { TicketID: t.ID, Body: "Nur intern", Visibility: "internal" }, tech);
    const split = (messageId: string, who = tech, id = t.ID) => who.call("POST", `/api/v1/tickets/${id}/split`, { messageId, title: "Drucker druckt nicht" });
    expect((await split(note.ID)).status).toBe(409);
    expect((await split(said.ID, mara)).status).toBe(403);
    expect((await split(said.ID, sued)).status).toBe(404);
    expect((await split(said.ID, tech, (await ticket()).ID)).status).toBe(409);
    const made = await split(said.ID);
    expect(made.status).toBe(201);
    expect(await get(`${O}/Tickets(${made.body.id})`, tech)).toMatchObject({ PartnerID: lindental, Title: "Drucker druckt nicht", Description: text });
    expect((await get(`${I}/tickets/${t.ID}`, tech)).related.map((r: Json) => r.number)).toEqual([made.body.number]);
    // Der Kunde sieht das neue Ticket, aber nicht die internen Verweise
    const seen = (await get(`${O}/TicketMessages?$filter=TicketID eq ${made.body.id}`, mara)).value;
    expect(seen).toEqual([]);
  });

  test("Nachfassen: einmal nachfragen, nach weiterer Wartezeit lösen; eine Antwort des Teams beginnt neu", async () => {
    const t = await ticket({}, mara), quiet = await ticket({}, mara);
    const age = (id: string, days: number) => sys.owner.query("UPDATE task SET waiting_since = waiting_since - make_interval(days => $2), nudged_at = nudged_at - make_interval(days => $2) WHERE id = $1", [id, days]);
    for (const x of [t, quiet]) { await status(x.ID, { status: "in_progress" }); expect((await status(x.ID, { status: "waiting", waitReason: "customer", note: "Bitte Uhrzeit nennen" })).status).toBe(204); }
    const messages = async (id: string) => (await sys.owner.query("SELECT body FROM task_message WHERE task_id = $1 AND visibility = 'public' AND author_id IS NULL", [id])).rows.map((r) => r.body);
    // Die Nachricht des Teams liegt gleich weit zurück
    await sys.owner.query("ALTER TABLE task_message DISABLE TRIGGER USER");
    await sys.owner.query("UPDATE task_message SET created_at = created_at - interval '10 days' WHERE task_id = $1", [t.ID]);
    await sys.owner.query("ALTER TABLE task_message ENABLE TRIGGER USER");
    await age(t.ID, 5); await age(quiet.ID, 1);
    await drain();
    expect(await messages(t.ID)).toEqual([]); // Standard: aus
    expect((await settings({ followupDays: 3, followupCloseDays: 4, followupText: " " })).status).toBe(422);
    expect((await settings({ followupDays: 3, followupCloseDays: 4, followupText: "Bitte melden Sie sich." })).body).toMatchObject({ followupDays: 3, followupCloseDays: 4, followupText: "Bitte melden Sie sich." });
    const again = async () => { await sys.owner.query("UPDATE job SET finished_at = now() - interval '2 hours' WHERE kind = 'itsm.followup'"); await drain(); };
    await drain(); await again();
    expect(await messages(t.ID)).toEqual(["Bitte melden Sie sich."]);
    expect(await messages(quiet.ID)).toEqual([]);
    expect((await get(`${I}/tickets/${t.ID}`, tech)).nudgedAt).not.toBeNull();
    await age(t.ID, 5); await again();
    expect(await get(`${O}/Tickets(${t.ID})`, tech)).toMatchObject({ Status: "resolved", WaitingSince: null, NudgedAt: null });
    // Antwortet der Kunde, ist das Warten vorbei
    await create("TicketMessages", { TicketID: quiet.ID, Body: "10 Uhr passt" }, mara);
    expect((await get(`${O}/Tickets(${quiet.ID})`, tech)).WaitingSince).toBeNull();
    expect((await settings({ followupDays: null, followupCloseDays: null })).body.followupDays).toBeNull();
  });

  test("Belegfluss verbindet Ticket, Major Incident, Problem und Change; ohne Leserecht bleibt nur die Art", async () => {
    const t = await ticket(), problem = await create("Problems", { Title: "Ursache im Netz", Description: "x" }), other = await ticket();
    expect((await tech.call("POST", `${I}/problems/${problem.ID}/links`, { ticketIds: [t.ID] })).status).toBe(204);
    const change = await create("Changes", { Type: "normal", Title: "Switch tauschen", Description: "x" });
    expect((await tech.call("POST", `${I}/changes/${change.ID}/links`, { problemIds: [problem.ID] })).status).toBe(204);
    const major = (await tech.call("POST", `${I}/majors`, { title: "Netz gestört", ticketIds: [other.ID] })).body;
    expect((await tech.call("POST", `${I}/majors/${major.id}/links`, { problemIds: [problem.ID] })).status).toBe(204);
    const flow = async (type: string, id: string, client = owner) => (await get(`/api/v1/document-flow/${type}/${id}`, client)).nodes.map((n: Json) => [n.depth, n.type, n.id, n.readable]);
    expect(await flow("ticket", t.ID)).toEqual([[0, "ticket", t.ID, true], [1, "problem", problem.ID, true], [2, "change", change.ID, true]]);
    expect((await flow("problem", problem.ID)).filter((n: Json) => n[0] !== -2)).toEqual(expect.arrayContaining([[-1, "ticket", t.ID, true], [-1, "major", major.id, true], [1, "change", change.ID, true]]));
    expect(await flow("change", change.ID)).toContainEqual([-1, "problem", problem.ID, true]);
    expect((await get(`/api/v1/document-flow/problem/${problem.ID}`)).nodes.find((n: Json) => n.depth === 0)).toMatchObject({ number: problem.Number, title: "Ursache im Netz", status: "new", route: `problems/${problem.ID}` });
    // Buchhaltung darf keine Probleme lesen, Kunden keinen Belegfluss
    const books = await sys.login("buchhaltung@nordlicht.example");
    for (const c of [books, mara]) expect((await c.get(`/api/v1/document-flow/problem/${problem.ID}`)).status).toBe(403);
    expect((await sued.get(`/api/v1/document-flow/problem/${problem.ID}`)).status).toBe(404);
  });

  test("Geplanter Aufwand steht neben der gebuchten Zeit und bleibt für Kunden unsichtbar", async () => {
    const t = await ticket({ EstimatedMinutes: 90 });
    expect((await tech.call("PATCH", `${O}/Tickets(${t.ID})`, { EstimatedMinutes: 0 }, any)).status).toBe(422);
    expect((await tech.call("PATCH", `${O}/Tickets(${t.ID})`, { EstimatedMinutes: 120 }, any)).status).toBe(200);
    expect(await get(`${O}/Tickets(${t.ID})`, mara)).not.toHaveProperty("EstimatedMinutes");
    expect((await get(`${I}/tickets/${t.ID}`, tech)).estimatedMinutes).toBe(120);
  });
});
