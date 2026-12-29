import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { randomUUID } from "node:crypto";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem;
let owner: TestClient, tech: TestClient, books: TestClient, seller: TestClient, sued: TestClient, mara: TestClient, voss: TestClient;
const R = "/api/v1", O = "/odata/v4", any = { "if-match": "*" };
const partners: Record<string, string> = {}, people: Record<string, string> = {};
let activity: string, center: string, today: string;

beforeAll(async () => {
  sys = await startTestSystem();
  [owner, tech, books, seller, sued, mara, voss] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "buchhaltung@nordlicht.example", "vertrieb@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example", "h.voss@voss-partner.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient, TestClient, TestClient];
  for (const p of (await owner.get(`${O}/BusinessPartners?$select=ID,Name`)).body.value) partners[p.Name.split(" ")[0]] = p.ID;
  for (const p of (await owner.get(`${O}/Agents`)).body.value) people[p.DisplayName] = p.ID;
  activity = (await sys.owner.query("SELECT id FROM activity_type WHERE billable AND active AND tenant_id = (SELECT tenant_id FROM business_partner WHERE id = $1) ORDER BY lower(name) LIMIT 1", [partners["Kanzlei"]])).rows[0].id;
  center = (await owner.get(`${O}/CostCenters?$filter=Code eq 'INT-100'`)).body.value[0].ID;
  today = (await sys.owner.query("SELECT (now() AT TIME ZONE 'Europe/Berlin')::date::text AS d")).rows[0].d;
});
afterAll(() => sys?.stop());

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ok = async (call: Promise<{ status: number; body: any }>, status: number) => { const r = await call; expect([r.status, r.status === status ? "" : r.body]).toEqual([status, ""]); return r.body; };
const code = async (call: Promise<{ status: number; body: { error?: { code: string } } }>) => { const r = await call; return `${r.status} ${r.body.error?.code}`; };
const create = async (body: object, c = owner): Promise<string> => (await ok(c.call("POST", `${R}/projects`, body), 201)).id;
const item = async (project: string, kind: string, name: string, more: object = {}): Promise<string> => (await ok(owner.call("POST", `${R}/projects/${project}/items`, { kind, name, ...more }), 201)).id;
const depend = (project: string, fromId: string, toId: string, more: object = {}) => owner.call("POST", `${R}/projects/${project}/dependencies`, { fromId, toId, ...more });
const status = (project: string, s: string, note?: string) => owner.call("POST", `${R}/projects/${project}/status`, { status: s, ...(note ? { note } : {}) }, any);
const report = (id: string, body: object, c = owner) => c.call("POST", `${R}/project-items/${id}/status`, body, any);
const plan = async (project: string) => (await ok(owner.get(`${R}/projects/${project}/plan`), 200)).items as { id: string; name: string; start: string; end: string; slack: number; critical: boolean; progress: number; status: string; etag: string }[];
let slot = 0;
/** Trägt Zeit nach; jede Buchung liegt an einem eigenen Dienstag um 9 Uhr UTC, damit keine Zuschläge greifen. */
const book = async (c: TestClient, body: object, minutes = 60) => {
  const from = Date.parse("2026-02-03T09:00:00Z") + slot++ * 7 * 86_400_000;
  return c.call("POST", `${R}/time-entries`, { id: randomUUID(), activityTypeId: activity, segments: [{ kind: "work", startedAt: new Date(from).toISOString(), endedAt: new Date(from + minutes * 60_000).toISOString() }], ...body });
};
const release = (id: string, decision = "release", note = "geprüft") => owner.call("POST", `${R}/time-entries/${id}/decision`, { decision, note }, any);
const billables = async (source: string) => (await sys.owner.query("SELECT source_type, reference_type, status, net_amount, block_reason FROM billable_item WHERE source_id = $1 ORDER BY created_at", [source])).rows;
async function order(lines: { name: string; quantity: number; unitCode?: string; price: string }[]): Promise<{ id: string; items: { id: string; name: string }[] }> {
  const id = (await ok(owner.call("POST", `${O}/SalesDocuments`, { PartnerID: partners["Kanzlei"], Title: "Projektauftrag" }), 201)).ID;
  await ok(owner.call("PUT", `${R}/sales/documents/${id}/items`, { items: lines.map((l) => ({ kind: "item", name: l.name, quantity: String(l.quantity), unit: l.unitCode === "HUR" ? "Stunde" : "pauschal", unitCode: l.unitCode ?? "LS", unitPrice: l.price })) }, any), 200);
  await sys.owner.query("UPDATE sales_document SET sent_at = now(), status = 'sent' WHERE id = $1", [id]);
  await sys.owner.query("UPDATE sales_document SET decided_at = now(), status = 'accepted' WHERE id = $1", [id]);
  const created = await owner.call("POST", `${R}/sales/documents/${id}/order`, {}, any);
  const orderId = created.body.id as string;
  return { id: orderId, items: (await ok(owner.get(`${R}/sales/documents/${orderId}`), 200)).items };
}

describe("Strukturplan und Termine", () => {
  test("Abhängigkeiten, Puffer, Verschiebung und Kreisprüfung, auch gleichzeitig", async () => {
    const p = await create({ title: "Terminprobe", partnerId: partners["Kanzlei"], startDate: "2027-01-04" });
    const phase = await item(p, "phase", "Phase"), pack = await item(p, "package", "Paket", { parentId: phase });
    const a = await item(p, "task", "A", { parentId: pack, durationDays: 3 }), b = await item(p, "task", "B", { parentId: phase, durationDays: 4 }), c = await item(p, "task", "C", { parentId: phase, durationDays: 1 }), m = await item(p, "milestone", "M", { parentId: phase });
    for (const [x, y] of [[a, b], [a, c], [b, m], [c, m]] as const) await ok(depend(p, x, y), 201);
    let rows = Object.fromEntries((await plan(p)).map((i) => [i.name, i]));
    // Dreikönig (6. Januar) ist in Schleswig-Holstein/Hamburg kein Feiertag; das Wochenende zählt nicht
    expect(rows).toMatchObject({ A: { start: "2027-01-04", end: "2027-01-06", slack: 0, critical: true }, B: { start: "2027-01-07", end: "2027-01-12", critical: true }, C: { slack: 3, critical: false }, M: { end: "2027-01-12" }, Phase: { start: "2027-01-04", end: "2027-01-12" } });
    expect(await code(depend(p, b, a))).toBe("409 PROJECT_CYCLE");
    expect(await code(depend(p, a, a))).toBe("409 PROJECT_CYCLE");
    expect(await code(depend(p, phase, a))).toBe("409 PROJECT_STRUCTURE");
    expect(await code(owner.call("PATCH", `${R}/project-items/${phase}`, { parentId: pack }, any))).toBe("409 PROJECT_STRUCTURE");
    await ok(owner.call("PATCH", `${R}/project-items/${a}`, { durationDays: 5 }, any), 204);
    rows = Object.fromEntries((await plan(p)).map((i) => [i.name, i]));
    expect(rows.M!.end).toBe("2027-01-14");
    // Zwei Richtungen zugleich: genau eine gewinnt
    const [x, y] = [await item(p, "task", "X"), await item(p, "task", "Y")];
    const results = await Promise.all([depend(p, x, y), depend(p, y, x)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    // Auch am Dienst vorbei lehnt die Datenbank ab
    await expect(sys.owner.query("INSERT INTO project_dependency (tenant_id, project_id, from_id, to_id) SELECT tenant_id, project_id, $1, $2 FROM project_item WHERE id = $1", [m, a])).rejects.toThrow(/cycle/);
    expect(await code(owner.call("PATCH", `${R}/project-items/${a}`, { name: "Neu" }))).toBe("428 PRECONDITION_REQUIRED");
    expect(await code(owner.call("PATCH", `${R}/project-items/${a}`, { name: "Neu" }, { "if-match": 'W/"1"' }))).toBe("412 CONFLICT_VERSION");
  });

  test("Fortschritt rollt hoch; zuständige Person meldet, andere nicht", async () => {
    const p = await create({ title: "Meldung", billingType: "internal", costCenterId: center, startDate: today });
    const phase = await item(p, "phase", "Phase"), mine = await item(p, "task", "Eigene", { parentId: phase, assigneeId: people["Alex Brandt"], effortMinutes: 300 }), other = await item(p, "task", "Fremde", { parentId: phase, assigneeId: people["Kim Petersen"], effortMinutes: 100 });
    await ok(status(p, "active"), 204);
    await ok(report(mine, { progress: 100 }, tech), 204);
    expect(await code(report(other, { progress: 10 }, tech))).toBe("403 FORBIDDEN");
    expect(await code(tech.call("PATCH", `${R}/project-items/${mine}`, { name: "X" }, any))).toBe("403 FORBIDDEN");
    expect((await plan(p)).find((i) => i.id === phase)).toMatchObject({ progress: 75, status: "in_progress" });
    expect(await code(report(other, { status: "blocked" }))).toBe("422 VALIDATION");
    await ok(report(other, { status: "blocked", note: "Warten auf Zugang" }), 204);
    expect((await ok(tech.get(`${R}/projects/my-tasks`), 200)).value.map((t: { name: string }) => t.name)).toContain("Eigene");
    expect(await code(status(p, "completed"))).toBe("409 PROJECT_OPEN_WORK");
    await ok(report(other, { status: "done" }), 204);
    await ok(status(p, "completed"), 204);
    expect(await code(owner.call("POST", `${R}/projects/${p}/items`, { kind: "task", name: "Nachzügler" }))).toBe("409 PROJECT_CLOSED");
    expect(await code(owner.call("POST", `${O}/ProjectRisks`, { ProjectID: p, Title: "Zu spät", Probability: 1, Impact: 1 }))).toBe("409 PROJECT_CLOSED");
    expect(await code(status(p, "active"))).toBe("422 VALIDATION"); // Wiedereröffnen nur mit Grund
    await ok(status(p, "active", "Nacharbeit"), 204);
  });

  test("Vorlage kopieren: Plan, Abhängigkeiten und Termine kommen mit, Stand und Personen nicht", async () => {
    const template = (await ok(owner.get(`${O}/Projects?$filter=Template eq true`), 200)).value[0].ID;
    expect(await code(status(template, "active"))).toBe("409 TRANSITION_INVALID");
    const p = await create({ copyFrom: template, title: "Rollout", partnerId: partners["Kanzlei"], startDate: "2027-03-01" });
    const [from, to] = [await ok(owner.get(`${R}/projects/${template}/plan`), 200), await ok(owner.get(`${R}/projects/${p}/plan`), 200)];
    expect([to.items.length, to.dependencies.length, to.start]).toEqual([from.items.length, from.dependencies.length, "2027-03-01"]);
    expect(to.items.every((i: { assigneeId: string | null; start: string }) => i.assigneeId === null && i.start >= "2027-03-01")).toBe(true);
  });
});

describe("Zeiten", () => {
  test("Projekt, Aufgabe und Kostenstelle; Kunde und Abrechenbarkeit folgen dem Projekt", async () => {
    const p = await create({ title: "Zeitprobe intern", billingType: "internal", costCenterId: center, startDate: today }), task = await item(p, "task", "Aufgabe");
    expect(await code(book(tech, { projectId: p }))).toBe("409 PROJECT_TIME"); // noch Entwurf
    await ok(status(p, "active"), 204);
    const { id } = await ok(book(tech, { projectId: p, projectItemId: task }), 201);
    const entry = (await ok(owner.get(`${R}/time-entries?projectId=${p}`), 200)).value[0];
    expect(entry).toMatchObject({ id, projectId: p, projectItemId: task, partnerId: null, billable: false, costCenterId: center, costCenterName: "Interne Organisation", projectItemName: "Aufgabe" });
    expect((await plan(p))[0]).toMatchObject({ status: "in_progress" });
    // reine Kostenstelle ohne Projekt
    const alone = await ok(book(tech, { costCenterId: center }), 201);
    expect((await sys.owner.query("SELECT cost_center_id, partner_id, billable FROM time_entry WHERE id = $1", [alone.id])).rows[0]).toEqual({ cost_center_id: center, partner_id: null, billable: false });
    const customer = await create({ title: "Mit Kunde", partnerId: partners["Kanzlei"], billingType: "fixed", startDate: today });
    await ok(status(customer, "active"), 204);
    expect(await code(book(tech, { projectId: customer, costCenterId: center }))).toBe("422 VALIDATION");
    expect(await code(book(tech, { projectId: customer, projectItemId: task }))).toBe("409 PROJECT_TIME");
    expect(await code(book(tech, { projectId: customer, orderId: randomUUID() }))).toBe("422 VALIDATION");
    // Umbuchen auf das Kundenprojekt setzt den Kunden und löst die Kostenstelle
    await ok(tech.call("PATCH", `${R}/time-entries/${id}`, { projectId: customer }, any), 204);
    expect((await sys.owner.query("SELECT partner_id, cost_center_id, project_item_id FROM time_entry WHERE id = $1", [id])).rows[0]).toEqual({ partner_id: partners["Kanzlei"], cost_center_id: null, project_item_id: null });
    await expect(sys.owner.query("UPDATE time_entry SET partner_id = $2 WHERE id = $1", [id, partners["Bäckerei"]])).rejects.toThrow(/does not fit/);
  });

  test("Festpreis berechnet Zeit nicht, Aufwand über die Zeitabrechnung genau einmal", async () => {
    const fixed = await create({ title: "Fest", partnerId: partners["Kanzlei"], billingType: "fixed", startDate: today }), effort = await create({ title: "Aufwand", partnerId: partners["Kanzlei"], billingType: "time_material", startDate: today });
    for (const p of [fixed, effort]) await ok(status(p, "active"), 204);
    const a = (await ok(book(tech, { projectId: fixed, billable: true }), 201)).id, b = (await ok(book(tech, { projectId: effort, billable: true }, 90), 201)).id;
    await ok(release(a), 204); await ok(release(b), 204);
    expect(await billables(a)).toEqual([]);
    expect((await sys.owner.query("SELECT state, project_id FROM service_settlement WHERE source_id = $1", [a])).rows).toEqual([{ state: "not_billable", project_id: fixed }]);
    const rows = await billables(b);
    expect(rows).toEqual([expect.objectContaining({ reference_type: "project", source_type: "time_entry" })]);
    // Zurücknehmen und erneut freigeben: alte Zeile storniert, eine gültig
    await ok(release(b, "withdraw", "Korrektur"), 204); await ok(release(b), 204);
    expect((await billables(b)).map((r) => r.status === "cancelled")).toEqual([true, false]);
    // Rohzeit bleibt neben der Abrechnungszeit
    expect((await sys.owner.query("SELECT work_seconds, billable_minutes FROM time_entry WHERE id = $1", [b])).rows[0]).toEqual({ work_seconds: 5400, billable_minutes: 90 });
  });

  test("Ein zugeordneter Serviceauftrag wird im Festpreisprojekt nicht mehr einzeln berechnet", async () => {
    const id = (await ok(owner.call("POST", `${O}/ServiceOrders`, { PartnerID: partners["Kanzlei"], Title: "Einsatz im Projekt" }), 201)).ID;
    const entry = (await ok(book(tech, { orderId: id, billable: true }), 201)).id;
    await ok(release(entry), 204);
    expect((await billables(entry)).filter((r) => r.status !== "cancelled")).toHaveLength(1);
    const p = await create({ title: "Fest mit Einsatz", partnerId: partners["Kanzlei"], billingType: "fixed", startDate: today });
    const link = await ok(owner.call("POST", `${R}/projects/${p}/links`, { type: "service_order", targetId: id }), 201);
    expect((await billables(entry)).filter((r) => r.status !== "cancelled")).toHaveLength(0);
    expect(await code(owner.call("POST", `${R}/projects/${p}/links`, { type: "service_order", targetId: id }))).toBe("409 DUPLICATE");
    const flow = await ok(owner.get(`${R}/document-flow/project/${p}`), 200);
    expect(flow.nodes.find((n: { type: string }) => n.type === "service_order")).toMatchObject({ depth: 1, route: `orders/${id}` });
    expect(await code(owner.call("PATCH", `${O}/Projects(${p})`, { BillingType: "time_material" }, any))).toBe("409 STATE_INVALID");
    expect((await ok(owner.get(`${R}/time-entries?projectId=${p}`), 200)).value).toHaveLength(1);
    await ok(owner.call("DELETE", `${R}/project-links/${link.id}`, undefined, any), 204);
    expect((await billables(entry)).filter((r) => r.status !== "cancelled")).toHaveLength(1);
  });
});

describe("Aus Kundenauftrag und Angebot", () => {
  test("Aufwand zählt gegen die Auftragsposition, darüber hinaus gesperrt zur Klärung", async () => {
    const o = await order([{ name: "Technikerstunden", quantity: 2, unitCode: "HUR", price: "100" }, { name: "Pauschale", quantity: 1, price: "500" }]);
    const p = await create({ documentId: o.id, billingType: "time_material", startDate: today });
    await ok(status(p, "active"), 204); // einzige Stundenposition wird gewählt
    expect((await ok(owner.get(`${R}/projects/${p}/overview`), 200)).timeItemName).toBe("Technikerstunden");
    const first = (await ok(book(tech, { projectId: p, billable: true }, 90), 201)).id, second = (await ok(book(tech, { projectId: p, billable: true }, 60), 201)).id;
    await ok(release(first), 204); await ok(release(second), 204);
    expect(await billables(first)).toEqual([]);
    const progress = async () => (await sys.owner.query("SELECT billed_quantity, billed_amount FROM sales_item_progress WHERE id = $1", [o.items[0]!.id])).rows[0];
    expect(await progress()).toEqual({ billed_quantity: "1.500", billed_amount: "150.00" });
    expect(await billables(second)).toEqual([expect.objectContaining({ status: "blocked", block_reason: "Auftragsmenge überschritten: Klärung nötig" })]);
    await ok(release(first, "withdraw", "falsch"), 204);
    expect((await progress()).billed_quantity).toBe("0");
  });

  test("Raten zählen prozentual gegen den Auftrag und nie doppelt", async () => {
    const o = await order([{ name: "Einführung", quantity: 1, price: "1000" }]);
    const p = await create({ documentId: o.id, billingType: "fixed", startDate: today });
    const m = await item(p, "milestone", "Etappe", { acceptanceRequired: true }), end = await item(p, "milestone", "Ende");
    const [rate] = (await ok(owner.call("POST", `${R}/projects/${p}/billings`, { itemId: m, percent: "40" }), 201)).ids;
    await ok(owner.call("POST", `${R}/projects/${p}/billings`, { itemId: end, percent: "60" }), 201);
    expect(await code(owner.call("POST", `${R}/projects/${p}/billings`, { itemId: end, percent: "1" }))).toBe("409 SALES_QUANTITY");
    expect(await code(owner.call("POST", `${R}/projects/${p}/billings`, { itemId: end, amount: "10" }))).toBe("422 VALIDATION");
    await ok(status(p, "active"), 204);
    const bill = () => owner.call("POST", `${R}/project-billings/${rate}/bill`, {}, any);
    expect(await code(bill())).toBe("409 PROJECT_MILESTONE_OPEN");
    await ok(report(m, { status: "done" }), 204);
    expect(await code(bill())).toBe("409 PROJECT_NOT_ACCEPTED");
    const accept = (result: string, note = "") => owner.call("POST", `${R}/projects/${p}/acceptances`, { itemId: m, result, name: "H. Voss", note, channel: "onsite" }, any);
    await ok(accept("rejected", "Suche fehlt"), 201);
    expect(await code(bill())).toBe("409 PROJECT_NOT_ACCEPTED");
    await ok(accept("accepted_with_defects", "Suche wird nachgereicht"), 201);
    expect((await Promise.all([bill(), bill()])).map((r) => r.status).sort()).toEqual([204, 409]);
    expect((await sys.owner.query("SELECT billed_percent, billed_amount FROM sales_item_progress WHERE id = $1", [o.items[0]!.id])).rows[0]).toEqual({ billed_percent: "40.00", billed_amount: "400.00" });
    expect(await code(report(m, { status: "open" }))).toBe("409 PROJECT_BILLED");
    await ok(owner.call("POST", `${R}/project-billings/${rate}/withdraw`, undefined, any), 204);
    expect((await sys.owner.query("SELECT billed_amount FROM sales_item_progress WHERE id = $1", [o.items[0]!.id])).rows[0].billed_amount).toBe("0");
    await ok(bill(), 204);
    // Belegfluss in beide Richtungen
    const flow = await ok(owner.get(`${R}/document-flow/order/${o.id}`), 200);
    expect(flow.nodes.map((n: { type: string }) => n.type)).toContain("project");
  });

  test("Aus einem Angebot planen, starten erst mit Auftrag; feste Beträge ohne Auftrag", async () => {
    const quote = (await sys.owner.query("SELECT id FROM sales_document WHERE kind = 'quote' AND status = 'sent' LIMIT 1")).rows[0].id;
    const p = await create({ documentId: quote, startDate: today });
    expect(await code(status(p, "active"))).toBe("409 PROJECT_ORDER_MISSING");
    const free = await create({ title: "Ohne Auftrag", partnerId: partners["Kanzlei"], billingType: "fixed", startDate: today }), m = await item(free, "milestone", "Fertig");
    const [rate] = (await ok(owner.call("POST", `${R}/projects/${free}/billings`, { itemId: m, amount: "750.50" }), 201)).ids;
    await ok(status(free, "active"), 204); await ok(report(m, { status: "done" }), 204);
    await ok(owner.call("POST", `${R}/project-billings/${rate}/bill`, {}, any), 204);
    await ok(owner.call("POST", `${R}/project-billings/${rate}/withdraw`, undefined, any), 204);
    await ok(owner.call("POST", `${R}/project-billings/${rate}/bill`, {}, any), 204);
    expect((await billables(rate)).map((b) => [b.status, b.net_amount])).toEqual([["cancelled", "750.50"], ["open", "750.50"]]);
    expect(await code(create({ title: "Fremd", documentId: randomUUID() }).then(() => ({ status: 201, body: {} }), () => ({ status: 409, body: {} })))).toBe("409 undefined");
  });
});

describe("Budget, Kosten, Änderungen", () => {
  test("Plan, Ist zum internen Satz, gebunden, Prognose; nur mit internem Recht", async () => {
    const p = await create({ title: "Budgetprobe", partnerId: partners["Kanzlei"], billingType: "fixed", startDate: today, dueDate: "2027-06-30" });
    const phase = await item(p, "phase", "Bau"), task = await item(p, "task", "Bauen", { parentId: phase, effortMinutes: 600 });
    await ok(owner.call("PUT", `${R}/projects/${p}/budget`, { itemId: phase, minutes: 600, labour: "520", material: "100", external: "300", revenue: "2000" }), 204);
    expect(await code(owner.call("PUT", `${R}/projects/${p}/budget`, { itemId: phase, minutes: 1, labour: "1", material: "0", external: "0", revenue: "0" }))).toBe("428 PRECONDITION_REQUIRED");
    await ok(status(p, "active"), 204);
    await ok(book(tech, { projectId: p, projectItemId: task }, 120), 201);
    await ok(report(task, { progress: 50 }), 204);
    const cost = await ok(owner.call("POST", `${R}/projects/${p}/costs`, { kind: "material", name: "Schrauben", amount: "40.10", itemId: phase }), 201);
    const get = async (c = owner) => ok(c.get(`${R}/projects/${p}/budget`), 200);
    // Technik kostet 52 €/h: 2 h Ist, 5 h Rest
    expect((await get()).rows[0]).toMatchObject({ name: "Bau", spent: { labour: "104.00", material: "40.10", external: "0.00" }, actual: "144.10", forecast: "764.00", plan: "920.00", state: "ok", actualMinutes: 120, remainingMinutes: 300 });
    for (const c of [tech]) expect(await code(c.get(`${R}/projects/${p}/budget`))).toBe("403 FORBIDDEN");
    expect((await get(books)).total).toMatchObject({ revenue: "2000.00", margin: "1236.00" });
    expect(await code(books.call("PUT", `${R}/projects/${p}/budget`, { itemId: null, minutes: 0, labour: "0", material: "0", external: "0", revenue: "0" }))).toBe("403 FORBIDDEN");
    await expect(sys.owner.query("UPDATE project_cost SET amount = 1 WHERE id = $1", [cost.id])).rejects.toThrow(/append-only/);
    await ok(owner.call("POST", `${R}/projects/${p}/costs`, { reversesId: cost.id }), 201);
    expect(await code(owner.call("POST", `${R}/projects/${p}/costs`, { reversesId: cost.id }))).toBe("409 DUPLICATE");
    expect((await get()).rows[0].spent.material).toBe("0.00");

    // Bestellung bindet, die zugeordnete Rechnung löst sie ab
    const tenant = (await sys.owner.query("SELECT tenant_id FROM project WHERE id = $1", [p])).rows[0].tenant_id;
    const supplierId = (await sys.owner.query("SELECT id FROM business_partner WHERE is_supplier AND tenant_id = $1 LIMIT 1", [tenant])).rows[0].id;
    const po = (await sys.owner.query("INSERT INTO purchase_order (tenant_id, number, supplier_id, order_date, status, approval_kind, net_total) VALUES ($1,'BE-T1',$2,$3,'draft','none',250) RETURNING id", [tenant, supplierId, today])).rows[0].id;
    const line = (await sys.owner.query("INSERT INTO purchase_order_item (tenant_id, order_id, position, name, quantity, unit, unit_price, net_amount) VALUES ($1,$2,1,'Subunternehmer',1,'pauschal',250,250) RETURNING id", [tenant, po])).rows[0].id;
    await sys.owner.query("UPDATE purchase_order SET status = 'approved' WHERE id = $1", [po]);
    await sys.owner.query("UPDATE purchase_order SET status = 'ordered' WHERE id = $1", [po]);
    await ok(owner.call("POST", `${R}/projects/${p}/commitments`, { orderItemId: line, itemId: phase }), 201);
    expect((await get()).rows[0]).toMatchObject({ committed: "250.00", ordered: { external: "250.00" } });
    const invoice = (await sys.owner.query("INSERT INTO supplier_invoice (tenant_id, number, supplier_id, supplier_number, invoice_date, received_on, net_total, tax_total, gross_total, channel, status) VALUES ($1,'ER-T1',$2,'S-1',$3,$3,260,0,260,'manual','review') RETURNING id", [tenant, supplierId, today])).rows[0].id;
    const position = (await sys.owner.query("INSERT INTO supplier_invoice_item (tenant_id, invoice_id, position, name, quantity, unit, unit_price, net_amount, tax_rate, order_item_id) VALUES ($1,$2,1,'Subunternehmer',1,'pauschal',260,260,0,$3) RETURNING id", [tenant, invoice, line])).rows[0].id;
    await sys.owner.query("UPDATE supplier_invoice SET status = 'approved' WHERE id = $1", [invoice]);
    expect(await code(seller.call("POST", `${R}/projects/${p}/allocations`, { invoiceItemId: position }))).toBe("403 FORBIDDEN");
    await ok(owner.call("POST", `${R}/projects/${p}/allocations`, { invoiceItemId: position, itemId: phase }), 201);
    expect((await get()).rows[0]).toMatchObject({ committed: "0.00", spent: { external: "260.00" } });
    expect((await owner.call("POST", `${R}/projects/${p}/allocations`, { invoiceItemId: position, itemId: phase, amount: "5" })).status).toBe(409);

    // Änderungsantrag: Kosten nur mit internem Recht, Genehmigung wirkt auf Plan und Termin und ist endgültig
    const change = (await ok(owner.call("POST", `${O}/ProjectChanges`, { ProjectID: p, Title: "Mehr Umfang", Reason: "Kundenwunsch", CostEffect: "100", RevenueEffect: "300", DaysEffect: 10 }), 201)).ID;
    expect((await ok(tech.get(`${O}/ProjectChanges(${change})`), 200))).not.toHaveProperty("CostEffect");
    await ok(owner.call("POST", `${R}/project-changes/${change}/decision`, { decision: "approved" }, any), 204);
    expect((await get()).total).toMatchObject({ plan: "1020.00", revenue: "2300.00" });
    expect((await ok(owner.get(`${O}/Projects(${p})`), 200)).DueDate).toBe("2027-07-10");
    expect(await code(owner.call("PATCH", `${O}/ProjectChanges(${change})`, { Title: "Anders" }, any))).toBe("409 PROJECT_CLOSED");
  });

  test("Interne Sätze: lesen nur mit project.internal, ändern nur Verwaltung", async () => {
    expect((await tech.get(`${O}/InternalRates`)).status).toBe(403);
    expect((await ok(books.get(`${O}/InternalRates`), 200)).value.length).toBeGreaterThan(1);
    expect((await books.call("POST", `${O}/InternalRates`, { Rate: "1", ValidFrom: today })).status).toBe(403);
  });
});

test("Auslastung: Abwesenheit senkt die verfügbare Zeit, Überlast wird benannt", async () => {
  const p = await create({ title: "Lastprobe", billingType: "internal", costCenterId: center, startDate: "2027-02-01" });
  await item(p, "task", "Viel Arbeit", { assigneeId: people["Alex Brandt"], effortMinutes: 60 * 60, durationDays: 5 });
  const get = async () => (await ok(owner.get(`${R}/projects/workload?from=2027-02-03&weeks=2&projectId=${p}`), 200));
  const before = await get();
  expect(before.weeks).toEqual(["2027-02-01", "2027-02-08"]);
  expect(before.value).toHaveLength(1);
  expect(before.value[0].cells[0]).toMatchObject({ planned: 3600, overload: true, absent: false });
  await ok(owner.call("POST", `${O}/Absences`, { UserID: people["Alex Brandt"], Kind: "vacation", FirstDay: "2027-02-01", LastDay: "2027-02-02" }), 201);
  const after = await get();
  expect(after.value[0].cells[0].absent).toBe(true);
  expect(after.value[0].cells[0].capacity).toBeLessThan(before.value[0].cells[0].capacity);
});

describe("Kundenportal", () => {
  test("Kunde sieht nur freigegebene Angaben eigener Projekte und nimmt genau den gesehenen Stand ab", async () => {
    const list = (await ok(voss.get(`${R}/portal/projects`), 200)).value;
    expect(list).toHaveLength(1);
    const id = list[0].id, d = await ok(voss.get(`${R}/portal/projects/${id}`), 200);
    expect(JSON.stringify(d)).not.toMatch(/Übernahme der Altakten dauert|slack|critical|budget|Risi|effort|Altakten übernehmen/);
    expect(await code(mara.get(`${R}/portal/projects/${id}`))).toBe("404 NOT_FOUND");
    expect((await ok(voss.get(`${O}/Projects`), 200)).value).toEqual([]);
    for (const url of [`projects/${id}/plan`, `projects/${id}/overview`, `projects/${id}/budget`, "projects/my-tasks", `projects/workload?from=${today}`]) expect([url, (await voss.get(`${R}/${url}`)).status]).toEqual([url, 403]);
    const m = d.milestones.find((x: { acceptable: boolean }) => x.acceptable);
    expect(m.name).toBe("System bereit zur Prüfung");
    const accept = (body: object, match: string, c = voss) => c.call("POST", `${R}/portal/projects/${id}/acceptances`, { itemId: m.id, result: "accepted", name: "Helena Voss", ...body }, { "if-match": match });
    expect(await code(accept({}, 'W/"0"'))).toBe("412 CONFLICT_VERSION");
    expect(await code(accept({ result: "rejected" }, m.etag))).toBe("422 VALIDATION");
    expect(await code(accept({}, m.etag, mara))).toBe("404 NOT_FOUND");
    expect(await code(accept({ itemId: null }, d.etag))).toBe("409 STATE_INVALID");
    await ok(accept({}, m.etag), 201);
    expect((await ok(voss.get(`${R}/portal/projects/${id}`), 200)).milestones.find((x: { id: string }) => x.id === m.id)).toMatchObject({ acceptable: false, acceptance: { result: "accepted", name: "Helena Voss" } });
    await expect(sys.owner.query("UPDATE project_acceptance SET name = 'X'")).rejects.toThrow(/append-only/);
    await sys.worker.drain();
    expect((await ok(owner.get(`${R}/notifications`), 200)).value.map((n: { event: string }) => n.event)).toContain("project_acceptance");
    // abgenommene Rate ist jetzt abrechenbar
    const rate = (await ok(owner.get(`${R}/projects/${id}/billings`), 200)).value.find((r: { itemId: string }) => r.itemId === m.id);
    expect(rate).toMatchObject({ amount: "4200.00", acceptance: "accepted" });
    expect((await ok(tech.get(`${R}/projects/${id}/billings`), 200)).value[0]).not.toHaveProperty("amount");
    await ok(owner.call("POST", `${R}/project-billings/${rate.id}/bill`, {}, { "if-match": rate.etag }), 204);
  });

  test("Statusbericht: unveränderlich, im Portal nur ausdrücklich freigegebene", async () => {
    const id = (await ok(voss.get(`${R}/portal/projects`), 200)).value[0].id;
    const inside = await ok(owner.call("POST", `${R}/projects/${id}/reports`, { summary: "Interner Stand" }, any), 201), open = await ok(owner.call("POST", `${R}/projects/${id}/reports`, { summary: "Alles läuft", portalVisible: true }, any), 201);
    expect((await owner.raw("GET", `${R}/project-reports/${inside.id}/pdf`)).rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    expect((await voss.raw("GET", `${R}/portal/project-reports/${open.id}/pdf`)).statusCode).toBe(200);
    expect((await voss.raw("GET", `${R}/portal/project-reports/${inside.id}/pdf`)).statusCode).toBe(404);
    expect((await mara.raw("GET", `${R}/portal/project-reports/${open.id}/pdf`)).statusCode).toBe(404);
    expect((await voss.raw("GET", `${R}/project-reports/${open.id}/pdf`)).statusCode).toBe(403);
    await expect(sys.owner.query("DELETE FROM project_report")).rejects.toThrow(/append-only/);
  });
});

test("Mandanten: fremde Projekte und ihre Teile sind unsichtbar", async () => {
  const p = (await ok(owner.get(`${O}/Projects?$top=1&$filter=Template eq false`), 200)).value[0].ID;
  const i = (await plan(p))[0]!;
  for (const set of ["Projects", "ProjectItems", "ProjectRisks", "ProjectChanges", "InternalRates", "CostCenters"]) expect([set, (await sued.get(`${O}/${set}`)).body.value]).toEqual([set, []]);
  for (const url of [`projects/${p}/plan`, `projects/${p}/overview`, `projects/${p}/budget`]) expect([url, (await sued.get(`${R}/${url}`)).status]).toEqual([url, 404]);
  expect((await sued.call("POST", `${R}/project-items/${i.id}/status`, { progress: 1 }, any)).status).toBe(404);
  expect((await sued.call("POST", `${R}/projects`, { title: "Fremd", partnerId: partners["Kanzlei"], billingType: "fixed" })).status).toBe(422);
  expect((await sued.call("POST", `${R}/projects`, { title: "Fremd", copyFrom: p, billingType: "internal" })).status).toBe(409);
  const own = (await ok(sued.call("POST", `${R}/projects`, { title: "Eigenes", billingType: "internal" }), 201));
  expect(own.number).toBe("PR-100001");
});

describe("Planstände und Plan als Datei", () => {
  test("Der Start hält den ersten Planstand fest; der Vergleich nennt Verschobenes, Neues und Entfallenes", async () => {
    const p = await create({ title: "Vergleichsprobe", partnerId: partners["Kanzlei"], startDate: "2027-02-01" }), lists = async () => (await ok(owner.get(`${R}/projects/${p}/baselines`), 200)).value;
    expect(await code(owner.call("POST", `${R}/projects/${p}/baselines`, { name: "leer" }))).toBe("409 STATE_INVALID");
    const a = await item(p, "task", "A", { durationDays: 2, effortMinutes: 120 }), b = await item(p, "task", "B", { durationDays: 1 }), x = await item(p, "task", "X", { durationDays: 1 });
    await ok(depend(p, a, b), 201);
    await ok(status(p, "active"), 204);
    const [first] = await lists();
    expect(first).toMatchObject({ number: 1, name: "Projektstart", plannedEnd: "2027-02-03" });
    await ok(owner.call("PATCH", `${R}/project-items/${a}`, { durationDays: 4 }, any), 204);
    await ok(owner.call("DELETE", `${R}/project-items/${x}`, undefined, any), 204);
    const n = await item(p, "milestone", "Neu");
    const seen = await ok(owner.get(`${R}/projects/${p}/baselines/${first.id}/comparison`), 200);
    expect(seen).toMatchObject({ days: 2, baseEnd: "2027-02-03", end: "2027-02-05", moved: 2, added: 1, removed: 1 });
    expect(Object.fromEntries(seen.items.map((i: { id: string; change: string; days: number }) => [i.id, [i.change, i.days]]))).toEqual({ [a]: ["moved", 2], [b]: ["moved", 2], [n]: ["added", null], [x]: ["removed", null] });
    await ok(owner.call("POST", `${R}/projects/${p}/baselines`, { name: " Nach Umplanung " }), 201);
    expect((await lists()).map((r: { name: string }) => r.name)).toEqual(["Nach Umplanung", "Projektstart"]);
    // Ein Planstand ändert sich nie und bleibt im Mandanten; Lesende halten keinen fest
    await expect(sys.owner.query("UPDATE project_baseline SET name = 'x' WHERE id = $1", [first.id])).rejects.toThrow(/append-only/);
    expect((await sued.get(`${R}/projects/${p}/baselines/${first.id}/comparison`)).status).toBe(404);
    expect((await sued.get(`${R}/projects/${p}/baselines`)).status).toBe(404);
    expect(await code(tech.call("POST", `${R}/projects/${p}/baselines`, { name: "x" }))).toBe("403 FORBIDDEN");
    expect((await mara.get(`${R}/projects/${p}/baselines`)).status).toBe(403);
    await ok(status(p, "cancelled", "Test"), 204);
    expect(await code(owner.call("POST", `${R}/projects/${p}/baselines`, { name: "zu spät" }))).toBe("409 PROJECT_CLOSED");
  });

  test("Export und Import übertragen einen Plan; der Probelauf ändert nichts, Fehler verhindern alles", async () => {
    const csv = { "content-type": "text/csv" }, from = await create({ title: "Quelle", partnerId: partners["Kanzlei"], startDate: "2027-02-01" }), to = await create({ title: "Ziel", partnerId: partners["Kanzlei"], startDate: "2027-03-01" });
    const phase = await item(from, "phase", "Aufbau"), pack = await item(from, "package", "Netz", { parentId: phase }), a = await item(from, "task", "Kabel", { parentId: pack, durationDays: 3, effortMinutes: 450, assigneeId: people["Tom Berger"] ?? Object.values(people)[0] }), b = await item(from, "task", "Test", { parentId: phase }), m = await item(from, "milestone", "Fertig");
    await ok(depend(from, a, b, { type: "SS", lagDays: 1 }), 201); await ok(depend(from, b, m), 201);
    const file = await owner.get(`${R}/projects/${from}/plan.csv`);
    expect([file.status, file.headers["content-disposition"]]).toEqual([200, expect.stringMatching(/^attachment; filename="PR-\d+-plan\.csv"$/)]);
    const text = String(file.body), load = (body: string, dry: boolean, c = owner, project = to) => c.call("POST", `${R}/projects/${project}/plan-import?dryRun=${dry}&fileName=plan.csv`, Buffer.from(body), csv);
    expect(text).toContain("3;3;Aufgabe;Kabel;;3;7,5;");
    expect(await ok(load(text, true), 200)).toMatchObject({ dryRun: true, total: 5, created: 5, errors: 0, unknownColumns: [], importedAt: null });
    expect(await plan(to)).toEqual([]);
    expect(await ok(load(text, false), 200)).toMatchObject({ dryRun: false, created: 5 });
    const shape = async (id: string) => { const x = await ok(owner.get(`${R}/projects/${id}/plan`), 200), name = (i: string | null) => x.items.find((r: { id: string }) => r.id === i)?.name ?? null; return { items: x.items.map((i: Record<string, unknown>) => [i.kind, i.name, name(i.parentId as string), i.durationDays, i.effortMinutes, i.assigneeId]).sort(), links: x.dependencies.map((d: { fromId: string; toId: string; type: string; lagDays: number }) => [name(d.fromId), name(d.toId), d.type, d.lagDays]).sort() }; };
    expect(await shape(to)).toEqual(await shape(from));
    expect((await plan(to)).find((i) => i.name === "Kabel")).toMatchObject({ start: "2027-03-01", end: "2027-03-03" });
    expect((await ok(load(text, true), 200)).importedAt).not.toBeNull();
    // Fehler stehen an ihrer Zeile, übernommen wird nichts
    const bad = "Nr.;Ebene;Art;Vorgang;Vorgänger;Zuständig\n1;1;Aufgabe;Eins;2;\n2;1;Aufgabe;Zwei;1;\n3;2;Aufgabe;Unter Aufgabe;;\n4;1;Aufgabe;Vier;;Niemand Bekannt\n5;1;Phase;Fünf;1;";
    const report = await ok(load(bad, true), 200);
    expect(report.rows.map((r: { messages: { column: string }[] }) => r.messages.map((x) => x.column).join())).toEqual(["", "Vorgänger", "Ebene", "Zuständig", "Vorgänger"]);
    const failed = await load(bad, false);
    expect([failed.status, failed.body.error.code, failed.body.report.created]).toEqual([422, "IMPORT_HAS_ERRORS", 0]);
    expect((await plan(to)).length).toBe(5);
    expect(await code(load("Dauer\n1", true))).toBe("422 PLAN_NO_NAME");
    expect((await load(text, true, tech)).status).toBe(403);
    expect((await load(text, true, sued)).status).toBe(404);
    expect((await sued.get(`${R}/projects/${from}/plan.csv`)).status).toBe(404);
    expect((await sys.owner.query("SELECT count(*)::int AS n FROM project_plan_import WHERE project_id = $1", [to])).rows[0].n).toBe(1);
  });
});
