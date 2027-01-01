import { randomUUID } from "node:crypto";
import { add, addDays, addMonths, compare, localDay, monthEnd, subtract, sumOf } from "@nexora/domain";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Principal } from "../src/db.ts";
import { documentView, lockDocument, transferItems } from "../src/modules/sales/documents.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

/* eslint-disable @typescript-eslint/no-explicit-any -- Antworten der API werden Feld für Feld geprüft */
let sys: TestSystem;
let owner: TestClient, books: TestClient, tech: TestClient, seller: TestClient, sued: TestClient, mara: TestClient, p: Principal, center: Record<string, string>;
const R = "/api/v1", C = `${R}/controlling`, any = { "if-match": "*" }, ROWS = ["revenue", "material", "external", "gross_profit", "labour", "contribution", "overhead", "labour_internal", "allocation", "result"];
const today = localDay(Date.now(), "Europe/Berlin"), first = (n: number) => addMonths(`${today.slice(0, 7)}-01`, n), month = (n: number) => first(n).slice(0, 7);
const quarter = `from=${first(-3)}&to=${monthEnd(first(-1))}`, year = `from=${first(-11)}&to=${monthEnd(today)}`;

beforeAll(async () => {
  sys = await startTestSystem();
  [owner, books, tech, seller, sued, mara] = await Promise.all(["inhaber@nordlicht.example", "buchhaltung@nordlicht.example", "technik@nordlicht.example", "vertrieb@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example"].map((x) => sys.login(x))) as [TestClient, TestClient, TestClient, TestClient, TestClient, TestClient];
  const m = (await sys.owner.query("SELECT m.tenant_id, m.user_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@nordlicht.example'")).rows[0];
  p = { tenantId: m.tenant_id, userId: m.user_id, membershipId: "", partnerId: null, permissions: new Set() };
  center = Object.fromEntries((await sys.owner.query("SELECT code, id FROM cost_center WHERE tenant_id = $1", [p.tenantId])).rows.map((r) => [r.code, r.id]));
}, 60_000);
afterAll(() => sys?.stop());

const ok = async (call: Promise<{ status: number; body: any }>, status = 200) => { const r = await call; expect([r.status, r.status === status ? "" : r.body]).toEqual([status, ""]); return r.body; };
const get = (url: string, who = owner) => ok(who.get(`${C}/${url}`));
const send = (method: string, url: string, body?: object, headers: Record<string, string> = {}, who = books) => who.call(method, `${C}/${url}`, body, headers);
const fails = async (call: Promise<{ status: number; body: any }>, status: number, code: string) => { const r = await call; expect([r.status, r.body.error?.code]).toEqual([status, code]); return r.body.error; };
const sheet = (code: string) => ({ code, name: `Stelle ${code}`, kind: "main", parentId: null as string | null, responsibleId: null as string | null, validFrom: null as string | null, validTo: null as string | null, active: true, note: "" });

describe("Ergebnisrechnung", () => {
  test("Spalten, Übrige und Summe gehen je Zeile auf den Cent auf, in jeder Aufteilung und mit jedem Schlüssel", async () => {
    const cockpit = (await get(`cockpit?${year}`)).figures;
    for (const column of ["month", "partner", "contract", "project", "cost_center", "product_group", "product"]) for (const spread of ["revenue", "hours", "direct"]) {
      const r = await get(`result?${year}&column=${column}&spread=${spread}&top=2&compare=year`);
      expect(r.columns.length).toBeGreaterThan(0);
      for (const row of ROWS) {
        const parts = [...r.columns, ...(r.other ? [r.other] : [])].map((x: any) => x.cells[row]);
        expect([column, spread, row, sumOf(parts.map((x) => x.value))]).toEqual([column, spread, row, r.total[row].value]);
        if (cockpit[row] !== undefined) expect([column, row, r.total[row].value]).toEqual([column, row, cockpit[row]]);
      }
      for (const x of [...r.columns, r]) { const v = (k: string) => (x.cells ?? x.total)[k].value; expect(v("result")).toBe(subtract(subtract(subtract(v("contribution"), v("overhead")), v("labour_internal")), v("allocation"))); }
    }
  });
  test("Gemeinkosten folgen dem Schlüssel; ohne Bezugsgröße bleiben sie unverteilt", async () => {
    const by = async (spread: string) => (await get(`result?${quarter}&column=partner&spread=${spread}`)).columns as any[];
    const a = await by("revenue"), withRevenue = a.filter((x) => Number(x.cells.revenue.value) > 0);
    expect(withRevenue.length).toBeGreaterThan(1);
    expect(withRevenue.every((x) => Number(x.cells.overhead.value) > 0)).toBe(true);
    expect((await by("hours")).map((x) => x.cells.overhead.value)).not.toEqual(a.map((x) => x.cells.overhead.value));
  });
  test("Zellen führen zu Belegen mit derselben Summe, auch je Artikelgruppe", async () => {
    for (const [column, filter] of [["product_group", "productGroupId"], ["cost_center", "costCenterId"], ["partner", "partnerId"]] as const)
      for (const x of (await get(`result?${quarter}&column=${column}`)).columns)
        for (const metric of ["revenue", "material", "labour", "contribution"]) expect([column, x.label, metric, (await get(`lines?${quarter}&metric=${metric}&${filter}=${x.key ?? "none"}`)).total]).toEqual([column, x.label, metric, x.cells[metric].value]);
  });
  test("Vergleich, Plan und Umlage je Monat und Kostenstelle", async () => {
    const m = await get(`result?${quarter}&column=month&compare=previous`), before = await get(`result?from=${first(-6)}&to=${monthEnd(first(-4))}&column=month`);
    expect(m.columns.map((x: any) => x.key)).toEqual([month(-3), month(-2), month(-1)]);
    expect(m.columns.map((x: any) => x.cells.revenue.compared)).toEqual(before.columns.map((x: any) => x.cells.revenue.value));
    const z = await get(`result?${quarter}&column=cost_center`), cell = (code: string) => z.columns.find((x: any) => x.key === center[code])!.cells;
    expect(z.runs).toBe(1);
    expect(Number(cell("100").allocation.value)).toBeLessThan(0);
    expect(Number(cell("210").allocation.value)).toBeGreaterThan(0);
    expect(z.total.allocation.value).toBe("0.00");
    if (z.hasPlan) expect(cell("210").revenue.plan).toBe("7200.00");
    // Belegdatum und angebrochene Monate kennen keine Umlage
    expect((await get(`result?${quarter}&column=cost_center&basis=booking`)).columns.every((x: any) => x.cells.allocation.value === "0.00")).toBe(true);
  });
  test("Eingaben und Export", async () => {
    await fails(owner.get(`${C}/result?from=2026-02-01&to=2026-01-01`), 422, "VALIDATION");
    await fails(owner.get(`${C}/result?from=2020-01-01&to=2026-01-01&column=month`), 422, "VALIDATION");
    expect((await owner.get(`${C}/result?${quarter}&column=user`)).status).toBe(400);
    const x = await get(`result?${quarter}&column=partner`), csv = (await owner.raw("GET", `${C}/result/export?${quarter}&column=partner&format=csv`)).rawPayload.toString("utf8");
    expect(csv).toContain("Deckungsbeitrag III");
    expect(csv).toContain(x.total.result.value.replace(".", ","));
    const file = await owner.raw("GET", `${C}/result/export?${quarter}&format=xlsx`);
    expect(file.headers["content-type"]).toContain("spreadsheetml");
    expect(file.rawPayload.subarray(0, 2).toString()).toBe("PK");
  });
});

describe("Kostenstellen", () => {
  test("anlegen, umhängen, Versionsstand, Gültigkeit und Zuständigkeit", async () => {
    const { id } = await ok(send("POST", "cost-centers", { ...sheet("T-1"), parentId: center["200"], responsibleId: p.userId, validFrom: first(-1), note: "Test" }), 201);
    await fails(send("POST", "cost-centers", sheet("T-1")), 409, "DUPLICATE");
    expect((await fails(send("POST", "cost-centers", { ...sheet("mit Leer"), name: " ", validFrom: today, validTo: addDays(today, -1) }), 422, "VALIDATION")).details.map((x: any) => x.target ?? x.field).sort()).toEqual(["code", "name", "validTo"]);
    const outsider = (await sys.owner.query("SELECT id FROM app_user WHERE email = 'mara@lindental.example'")).rows[0].id, foreign = (await sys.owner.query("SELECT id FROM app_user WHERE email = 'inhaber@suedwind.example'")).rows[0].id;
    for (const responsibleId of [outsider, foreign, randomUUID()]) await fails(send("POST", "cost-centers", { ...sheet("T-9"), responsibleId }), 422, "VALIDATION");
    const row = (await get(`cost-centers?month=${month(-1)}`)).value.find((x: any) => x.id === id);
    expect(row).toMatchObject({ level: 1, parentId: center["200"], valid: true });
    await fails(send("PUT", `cost-centers/${id}`, { ...sheet("T-1"), name: "Neu" }), 428, "PRECONDITION_REQUIRED");
    await fails(send("PUT", `cost-centers/${id}`, { ...sheet("T-1"), name: "Neu" }, { "if-match": 'W/"77"' }), 412, "CONFLICT_VERSION");
    await ok(send("PUT", `cost-centers/${id}`, { ...sheet("T-1"), name: "Neu", active: false }, { "if-match": row.etag }), 204);
    expect((await get(`cost-centers/${id}?month=${month(-1)}`)).center).toMatchObject({ name: "Neu", active: false, parentId: null });
    expect((await sys.owner.query("SELECT 1 FROM audit_event WHERE entity = 'cost_center' AND entity_id = $1", [id])).rowCount).toBeGreaterThanOrEqual(2);
  });
  test("kein Kreis in der Hierarchie, auch nicht direkt in der Datenbank", async () => {
    const service = (await get(`cost-centers?month=${month(-1)}`)).value.find((x: any) => x.code === "200"), body = { ...sheet("200"), kind: "auxiliary" };
    for (const parentId of [service.id, center["210"]]) await fails(send("PUT", `cost-centers/${service.id}`, { ...body, parentId }, { "if-match": service.etag }), 409, "CTL_CENTER_CYCLE");
    await expect(sys.db.asPrincipal(p, (c) => c.query("UPDATE cost_center SET parent_id = $2 WHERE id = $1", [service.id, center["220"]]))).rejects.toMatchObject({ code: "NX212" });
    // Zwei gleichzeitige Umhängungen, die erst zusammen einen Kreis ergäben
    const [a, b] = [(await ok(send("POST", "cost-centers", sheet("K-A")), 201)).id, (await ok(send("POST", "cost-centers", sheet("K-B")), 201)).id];
    const both = await Promise.all([send("PUT", `cost-centers/${a}`, { ...sheet("K-A"), parentId: b }, any), send("PUT", `cost-centers/${b}`, { ...sheet("K-B"), parentId: a }, any)]);
    expect(both.map((r) => r.status).sort()).toEqual([204, 409]);
  });
  test("Kostenstellenblatt: Ist, Plan, Abweichung, Unterstellen und Verlauf", async () => {
    const list = await get(`cost-centers?month=${month(-2)}`), parent = list.value.find((x: any) => x.code === "200"), children = list.value.filter((x: any) => x.parentId === parent.id);
    expect(parent.total.costs).toBe(sumOf([parent.own.costs, ...children.map((x: any) => x.total.costs)]));
    expect(sumOf([...list.value.map((x: any) => x.own.costs), list.unassigned.costs])).toBe(list.sum.costs);
    expect(list.sum.allocation).toBe("0.00");
    const own = await get(`cost-centers/${parent.id}?month=${month(-2)}`), all = await get(`cost-centers/${parent.id}?month=${month(-2)}&children=true`);
    expect(own.monthCells.overhead).toMatchObject({ value: own.monthCells.overhead.value });
    expect(Number(own.monthCells.overhead.value)).toBeGreaterThan(0);
    expect(own.trend).toHaveLength(12);
    expect(own.trend.at(-1).costs).toBe(parent.own.costs);
    expect(all.monthCells.result.value).toBe(parent.total.result);
    expect(own.allocations.map((x: any) => x.cycle)).toContain("Serviceleitung auf Teams");
    // Innerhalb der Gruppe hebt sich die Umlage auf
    expect(all.monthCells.allocation.value).toBe(sumOf([own.monthCells.allocation.value, ...children.map((x: any) => x.own.allocation)]));
    if (own.monthCells.overhead.plan) expect(own.monthCells.overhead.plan).toBe("220.00");
    expect((await owner.get(`${C}/cost-centers/${randomUUID()}?month=${month(-1)}`)).status).toBe(404);
  });
});

describe("Umlagen", () => {
  const cycle = () => ({ name: `Zyklus ${randomUUID().slice(0, 8)}`, position: 30, senderId: center["300"], percent: "50", basis: "percent", statisticId: null as string | null, validFrom: month(-3), validTo: null as string | null, active: true, note: "", receivers: [{ costCenterId: center["210"], percent: "33.33" as string | null }, { costCenterId: center["220"], percent: "66.67" as string | null }] });
  test("Zyklen werden vollständig geprüft", async () => {
    const x = cycle(), bad = async (more: object, field: string) => expect((await fails(send("POST", "allocations/cycles", { ...x, ...more }), 422, "VALIDATION")).details[0].target ?? "").toBe(field);
    await bad({ receivers: [{ costCenterId: center["210"], percent: "99.99" }] }, "receivers");
    await bad({ receivers: [{ costCenterId: center["300"], percent: "100" }] }, "receivers");
    await bad({ basis: "statistic" }, "statisticId");
    await bad({ validTo: month(-4) }, "validTo");
    await bad({ percent: "0" }, "percent");
  });
  test("Vorschau und Lauf stimmen überein, die Summe bleibt gleich, jede Zeile auf den Cent", async () => {
    const x = await get(`allocations?month=${month(-1)}`);
    expect(x).toMatchObject({ ended: true, run: null, problems: [] });
    expect(x.sheet.steps.map((s: any) => s.name)).toEqual(["Verwaltung nach Kopfzahl", "Serviceleitung auf Teams"]);
    expect(x.sheet.total.after).toBe(x.sheet.total.primary);
    expect(x.sheet.total.steps).toEqual(["0.00", "0.00"]);
    for (const r of x.sheet.rows) expect(r.after).toBe(add(r.primary, ...r.steps));
    const row = (code: string) => x.sheet.rows.find((r: any) => r.code === code);
    // Hilfskostenstellen sind entlastet; die Leitung gibt auch ihren Anteil an der Verwaltung weiter
    expect([row("100").after, row("200").after]).toEqual(["0.00", "0.00"]);
    expect(compare(x.sheet.steps[1].amount, row("200").primary)).toBe(1);
    await fails(send("POST", "allocations/runs", { month: month(-1), fingerprint: "0".repeat(64) }), 409, "CTL_ALLOC_CHANGED");
    const { id } = await ok(send("POST", "allocations/runs", { month: month(-1), fingerprint: x.fingerprint, note: "Monatsabschluss" }), 201);
    await fails(send("POST", "allocations/runs", { month: month(-1), fingerprint: x.fingerprint }), 409, "CTL_ALLOC_POSTED");
    const saved = await get(`allocations/runs/${id}`);
    expect(saved.sheet).toEqual(x.sheet);
    expect(saved.lines).toEqual(x.lines.map((l: any) => ({ ...l, weight: expect.any(String) })));
    expect(saved.run).toMatchObject({ status: "posted", revision: 1, createdBy: "Robin Sommer", note: "Monatsabschluss" });
    // Interne Verrechnung: das Journal bleibt leer
    expect((await sys.owner.query("SELECT 1 FROM journal_entry WHERE source_type LIKE 'ctl%'")).rowCount).toBe(0);
  });
  test("nachträgliche Kosten erscheinen als Differenz; Storno statt Löschen, danach neuer Lauf", async () => {
    const before = await get(`allocations?month=${month(-1)}`);
    expect(before.drift).toEqual({ centers: 0, amount: "0.00" });
    const activity = (await sys.owner.query("SELECT id FROM activity_type WHERE tenant_id = $1 LIMIT 1", [p.tenantId])).rows[0].id;
    await sys.db.asPrincipal(p, (c) => c.query("INSERT INTO time_entry (tenant_id, user_id, cost_center_id, activity_type_id, description, billable, status, source, day, work_seconds) VALUES ($1,$2,$3,$4,'Nachgetragen',false,'recorded','manual',$5,3600)", [p.tenantId, p.userId, center["100"], activity, addDays(first(-1), 12)]));
    const after = await get(`allocations?month=${month(-1)}`);
    expect(after.drift).toEqual({ centers: 1, amount: "68.00" });
    expect(after.sheet).toEqual(before.sheet);
    const run = after.run;
    await fails(send("POST", `allocations/runs/${run.id}/reverse`, { reason: "Nachtrag" }), 428, "PRECONDITION_REQUIRED");
    await fails(send("POST", `allocations/runs/${run.id}/reverse`, { reason: "  " }, any), 422, "VALIDATION");
    await ok(send("POST", `allocations/runs/${run.id}/reverse`, { reason: "Nachgetragene Zeit" }, { "if-match": run.etag }), 204);
    await fails(send("POST", `allocations/runs/${run.id}/reverse`, { reason: "nochmal" }, any), 409, "CTL_ALLOC_FINAL");
    const fresh = await get(`allocations?month=${month(-1)}`);
    expect(fresh.run).toBeNull();
    expect(subtract(fresh.sheet.total.primary, before.sheet.total.primary)).toBe("68.00");
    await ok(send("POST", "allocations/runs", { month: month(-1), fingerprint: fresh.fingerprint }), 201);
    const runs = (await get("allocations/runs")).value.filter((r: any) => r.month === month(-1));
    expect(runs.map((r: any) => [r.revision, r.status, r.reverseReason])).toEqual([[2, "posted", ""], [1, "reversed", "Nachgetragene Zeit"]]);
  });
  test("jede neue Tabelle schreibt das Audit", async () => {
    const seen = new Set((await sys.owner.query("SELECT DISTINCT entity FROM audit_event WHERE tenant_id = $1 AND entity LIKE 'ctl%'", [p.tenantId])).rows.map((r) => r.entity as string));
    for (const t of ["ctl_statistic", "ctl_statistic_value", "ctl_alloc_cycle", "ctl_alloc_receiver", "ctl_alloc_run", "ctl_alloc_primary", "ctl_alloc_line", "ctl_scenario", "ctl_rate_scheme"]) expect([t, seen.has(t)]).toEqual([t, true]);
  });
  test("Läufe sind auch in der Datenbank fest", async () => {
    const id = (await sys.owner.query("SELECT id FROM ctl_alloc_run WHERE tenant_id = $1 AND status = 'posted' LIMIT 1", [p.tenantId])).rows[0].id;
    const run = (sql: string) => sys.db.asPrincipal(p, (c) => c.query(sql, [id]));
    await expect(run("UPDATE ctl_alloc_run SET note = 'x' WHERE id = $1")).rejects.toMatchObject({ code: "NX213" });
    await expect(run("DELETE FROM ctl_alloc_run WHERE id = $1")).rejects.toMatchObject({ code: "42501" });
    await expect(run("UPDATE ctl_alloc_line SET amount = 1 WHERE run_id = $1")).rejects.toMatchObject({ code: "42501" });
    await expect(run("INSERT INTO ctl_alloc_primary (tenant_id, run_id, cost_center_id, overhead, labour_internal) SELECT tenant_id, id, NULL, 1, 1 FROM ctl_alloc_run WHERE id = $1")).rejects.toMatchObject({ code: "NX213" });
    for (const t of ["ctl_alloc_run", "ctl_alloc_line", "ctl_alloc_primary"]) await expect(sys.owner.query(`DELETE FROM ${t}`)).rejects.toMatchObject({ code: "NX213" });
  });
  test("laufender Monat, gesperrte Kostenstelle, leere Bezugsgröße, verwendete Einträge", async () => {
    const now = await get(`allocations?month=${month(0)}`);
    expect(now.ended).toBe(false);
    await fails(send("POST", "allocations/runs", { month: month(0), fingerprint: now.fingerprint }), 409, "CTL_ALLOC_MONTH");
    const used = (await get("allocations/cycles")).value[0];
    await fails(send("DELETE", `allocations/cycles/${used.id}`, undefined, any), 409, "CTL_ALLOC_USED");
    const statistic = (await get("allocations/cycles")).statistics[0];
    await fails(send("DELETE", `statistics/${statistic.id}`, undefined, any), 409, "CTL_ALLOC_USED");
    // Kennzahl ohne Werte: der Zyklus verteilt nichts und wird gemeldet
    const empty = (await ok(send("POST", "statistics", { name: "Fläche", unit: "m²", values: [] }), 201)).id;
    const { id } = await ok(send("POST", "allocations/cycles", { ...cycle(), name: "Nach Fläche", basis: "statistic", statisticId: empty }), 201);
    expect((await get(`allocations?month=${month(-3)}`)).problems).toContainEqual({ key: "basis", cycle: "Nach Fläche", center: "", blocking: false });
    const own = (await get("allocations/cycles")).statistics.find((x: any) => x.id === empty);
    await ok(send("PUT", `statistics/${empty}`, { name: "Fläche", unit: "m²", values: [{ costCenterId: center["210"], validFrom: month(-3), value: "40.5" }, { costCenterId: center["220"], validFrom: month(-3), value: "10" }, { costCenterId: center["220"], validFrom: month(-1), value: "90" }] }, { "if-match": own.etag }), 204);
    const weights = async (n: number) => (await get(`allocations?month=${month(n)}`)).lines.filter((l: any) => l.cycle === "Nach Fläche").map((l: any) => Number(l.weight));
    expect(await weights(-3)).toEqual([40.5, 10]);
    await ok(send("PUT", `cost-centers/${center["220"]}`, { ...sheet("220"), name: "Betreuung und Betrieb", parentId: center["200"], validTo: monthEnd(first(-4)) }, any), 204);
    const x = await get(`allocations?month=${month(-3)}`);
    expect(x.problems.some((q: any) => q.key === "center" && q.blocking)).toBe(true);
    await fails(send("POST", "allocations/runs", { month: month(-3), fingerprint: x.fingerprint }), 409, "CTL_ALLOC_CENTER");
    await ok(send("PUT", `cost-centers/${center["220"]}`, { ...sheet("220"), name: "Betreuung und Betrieb", parentId: center["200"] }, any), 204);
    await ok(send("DELETE", `allocations/cycles/${id}`, undefined, any), 204);
    await ok(send("DELETE", `statistics/${empty}`, undefined, any), 204);
  });
  test("Umlage nach Umsatz und Stunden; Export", async () => {
    const { id } = await ok(send("POST", "allocations/cycles", { ...cycle(), name: "Vertrieb nach Umsatz", basis: "revenue" }), 201), x = await get(`allocations?month=${month(-3)}`), revenue = (await get(`result?from=${first(-3)}&to=${monthEnd(first(-3))}&column=cost_center`)).columns;
    const lines = x.lines.filter((l: any) => l.cycle === "Vertrieb nach Umsatz");
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l.weight).toBe(revenue.find((r: any) => r.label === l.receiver).cells.revenue.value);
    await ok(send("PUT", `allocations/cycles/${id}`, { ...cycle(), name: "Vertrieb nach Stunden", basis: "hours", receivers: [{ costCenterId: center["100"], percent: null }, { costCenterId: center["200"], percent: null }] }, any), 204);
    expect((await get(`allocations?month=${month(-2)}`)).run).not.toBeNull();
    expect((await get("allocations/cycles")).value.find((z: any) => z.id === id)).toMatchObject({ basis: "hours", used: false, receivers: [{ percent: null }, { percent: null }] });
    await ok(send("DELETE", `allocations/cycles/${id}`, undefined, any), 204);
    const csv = (await owner.raw("GET", `${C}/allocations/export?month=${month(-2)}&format=csv`)).rawPayload.toString("utf8");
    expect(csv).toContain("Betriebsabrechnungsbogen");
    expect(csv).toContain("keine Buchung im Journal");
  });
});

describe("Umlage im Plan", () => {
  // Der Plan des Testlaufs gilt für das laufende Jahr; im Januar liegt der umgelegte Monat noch im alten
  const shift = async (from: string, to: string) => { 
    if (from === to) return;
    await sys.owner.query("ALTER TABLE ctl_plan DISABLE TRIGGER USER");
    await sys.owner.query("UPDATE ctl_plan SET year = $3 WHERE tenant_id = $1 AND year = $2", [p.tenantId, from, to]);
    await sys.owner.query("ALTER TABLE ctl_plan ENABLE TRIGGER USER");
  };
  beforeAll(() => shift(today.slice(0, 4), month(-1).slice(0, 4)));
  afterAll(() => shift(month(-1).slice(0, 4), today.slice(0, 4)));
  test("Planwerte je Kostenstelle nach Umlage: Summe null, Hilfskostenstellen entlastet, Istläufe unverändert", async () => {
    const runs = await get("allocations/runs"), x = await get(`allocations/plan?year=${month(-1).slice(0, 4)}`);
    expect(x.plan).toMatchObject({ revision: expect.any(Number) });
    expect(x.sheet.steps.map((s: any) => s.name)).toContain("Verwaltung nach Kopfzahl");
    expect(x.sheet.total.allocated).toBe("0.00");
    expect(x.sheet.total.after).toBe(x.sheet.total.primary);
    expect(compare(x.sheet.total.primary, "0")).toBe(1);
    for (const r of x.sheet.rows) expect(r.after).toBe(add(r.primary, ...r.steps));
    expect((await get("allocations/runs")).value).toEqual(runs.value);
    expect(await get("allocations/plan?year=2001")).toMatchObject({ plan: null, sheet: { rows: [] } });
  });
  test("Plan und Ist stehen je Kostenstelle auf derselben Stufe, die Summe aller Kostenstellen bleibt null", async () => {
    const y = month(-1).slice(0, 4), r = await get(`result?from=${first(-1)}&to=${monthEnd(first(-1))}&column=cost_center&top=99`), cells = r.columns.map((k: any) => k.cells.allocation);
    expect(r.runs).toBe(1);
    expect(sumOf(cells.map((v: any) => v.plan ?? "0"))).toBe("0.00");
    expect(cells.some((v: any) => v.plan && Number(v.plan) !== 0)).toBe(true);
    // Ohne festgeschriebenen Lauf bleibt auch der Plan ohne Umlage
    const open = (await sys.owner.query("SELECT to_char(m, 'YYYY-MM-DD') AS m FROM generate_series($1::date, $2::date, '1 month') m WHERE NOT EXISTS (SELECT 1 FROM ctl_alloc_run a WHERE a.month = m AND a.status = 'posted') LIMIT 1", [`${y}-01-01`, `${y}-12-01`])).rows[0].m as string;
    const bare = await get(`result?from=${open}&to=${monthEnd(open)}&column=cost_center&top=99`);
    expect(bare.columns.every((k: any) => Number(k.cells.allocation.plan ?? 0) === 0)).toBe(true);
  });
});

describe("Prognose", () => {
  const Y = Number(today.slice(0, 4)), total = (x: any) => sumOf(x.months.map((m: any) => m.total));
  test("Monate, Quellen und Szenarien gehen auf; gebucht ist der Umsatz nach Leistungszeitraum", async () => {
    const x = await get(`forecast?year=${Y}`), booked = (await get(`cockpit?from=${Y}-01-01&to=${Y}-12-31`)).figures.revenue, expected = x.scenarios.find((s: any) => s.key === "expected");
    expect(x.months).toHaveLength(12);
    expect(expected.sources.booked).toBe(booked);
    expect(total(x)).toBe(expected.total);
    expect(x.months.at(-1).cumulated).toBe(expected.total);
    expect(sumOf(Object.values(expected.sources))).toBe(expected.total);
    expect(x.plan).toBe("54000.00");
    expect(new Set(x.items.map((i: any) => i.class))).toEqual(new Set(["agreed", ...(x.items.some((i: any) => i.source === "pipeline") ? ["assumed"] : [])]));
    const next = await get(`forecast?year=${Y + 1}`);
    expect(next.items.some((i: any) => i.source === "contract")).toBe(true);
    const [low, mid, high] = next.scenarios;
    expect(low.sources.pipeline).toBe("0.00");
    expect(compare(mid.total, low.total)).toBeGreaterThanOrEqual(0);
    expect(compare(high.total, mid.total)).toBeGreaterThanOrEqual(0);
    await fails(owner.get(`${C}/forecast?year=2001`), 422, "VALIDATION");
  });
  test("keine Doppelzählung: Übergabe verschiebt Auftragsbestand in den Vorrat, die Summe bleibt", async () => {
    const both = async () => { const [a, b] = await Promise.all([get(`forecast?year=${Y}`), get(`forecast?year=${Y + 1}`)]); const of = (k: string) => sumOf([a, b].map((x: any) => x.scenarios.find((s: any) => s.key === "expected").sources[k])); return { backlog: of("backlog"), billable: of("billable"), all: sumOf([a, b].map(total)) }; };
    const order = (await sys.owner.query("SELECT d.id, d.version FROM sales_document d WHERE d.tenant_id = $1 AND d.kind = 'order' AND d.status = 'open' AND d.title = 'Wartung und Umbau Backstube'", [p.tenantId])).rows[0], before = await both();
    expect(Number(before.backlog)).toBeGreaterThan(0);
        await sys.db.asPrincipal(p, async (c) => { const v = await documentView(c, { ...p, permissions: new Set(["sales.internal"]) }, order.id); await transferItems(c, p, await lockDocument(c, order.id), [{ id: v.items.find((i: any) => Number(i.openBilling) >= 3)!.id, quantity: "3" }], today, today); });
    const after = await both();
    expect(compare(after.billable, before.billable)).toBe(1);
    expect(subtract(before.backlog, after.backlog)).toBe(subtract(after.billable, before.billable));
    expect(after.all).toBe(before.all);
  });
  test("Verkaufschancen zählen nur offen, terminiert und ohne Auftrag; Gesperrtes wird genannt", async () => {
    const x = await get(`forecast?year=${Y}`), stale = x.excluded.find((e: any) => e.key === "undated");
    expect(stale.count).toBeGreaterThanOrEqual(1);
    expect(x.excluded.find((e: any) => e.key === "blocked").amount).toBe("315.00");
    const all = [...x.items, ...(await get(`forecast?year=${Y + 1}`)).items].filter((i: any) => i.source === "pipeline"), open = (await sys.owner.query("SELECT number, probability, expected_value FROM opportunity WHERE tenant_id = $1 AND closed_at IS NULL AND expected_on >= $2 AND extract(year FROM expected_on) <= $3", [p.tenantId, today, Y + 1])).rows;
    expect(new Set(all.map((i: any) => i.number))).toEqual(new Set(open.map((o) => o.number)));
    const one = open[0], item = all.find((i: any) => i.number === one.number);
    expect(Number(item.weighted)).toBeCloseTo((Number(one.expected_value) * one.probability) / 100, 2);
  });
  test("Gewichtung einstellbar, mit Grenzen und Versionsstand", async () => {
    const own = async () => (await get(`forecast?year=${Y + 1}&scenario=cautious`)).scenarios.find((s: any) => s.key === "cautious"), s = await own(), body = { billable: "90", contract: "80", backlog: "50", pipeline: "0", minProbability: 60 };
    await fails(send("PUT", "forecast/scenarios/cautious", body), 428, "PRECONDITION_REQUIRED");
    await fails(send("PUT", "forecast/scenarios/cautious", { ...body, contract: "101" }, any), 422, "VALIDATION");
    await ok(send("PUT", "forecast/scenarios/cautious", body, { "if-match": s.etag }), 204);
    const n = await own();
    expect(n).toMatchObject({ contract: "80.00", minProbability: 60 });
    expect(Number(n.sources.contract) / Number(s.sources.contract)).toBeCloseTo(0.8, 2);
  });
});

describe("Kostenprognose", () => {
  const Y = Number(today.slice(0, 4)), O = "/odata/v4", KIND = ["material", "external", "labour", "overhead", "labour_internal"];
  let hoster: string, article: string;
  const state = async (year = Y, scenario = "expected") => { const x = await get(`forecast?year=${year}&scenario=${scenario}`); return { ...x, now: x.scenarios.find((s: any) => s.key === scenario) }; };
  const post = (url: string, body: object, who = owner) => who.call("POST", `${R}/${url}`, body, any);
  const excluded = (x: any, key: string) => x.costExcluded.find((e: any) => e.key === key)?.amount ?? "0.00";
  beforeAll(async () => {
    hoster = (await sys.owner.query("SELECT id FROM business_partner WHERE tenant_id = $1 AND is_supplier ORDER BY name LIMIT 1", [p.tenantId])).rows[0].id;
    article = (await ok(owner.call("POST", `${O}/Products`, { Name: "Prüflizenz", Kind: "license", Unit: "Stück", UnitCode: "H87", SalesPrice: "10", PurchasePrice: "8" }), 201)).ID;
  });

  test("gebucht ist die Kostenseite des Cockpits; Monate, Quellen, Posten und Ergebnis gehen in jedem Szenario auf", async () => {
    const figures = (await get(`cockpit?from=${Y}-01-01&to=${Y}-12-31`)).figures;
    for (const scenario of ["cautious", "expected", "optimistic"]) for (const y of [Y, Y + 1]) {
      const x = await state(y, scenario), { costs } = x.now;
      if (y === Y) expect(costs.sources.booked).toBe(sumOf(KIND.map((k) => figures[k])));
      expect(sumOf(Object.values(costs.sources))).toBe(costs.total);
      expect(sumOf(x.months.map((m: any) => m.costs.total))).toBe(costs.total);
      expect(x.months.at(-1).costs.cumulated).toBe(costs.total);
      expect(x.now.result.total).toBe(subtract(x.now.total, costs.total));
      expect(x.months.at(-1).result.cumulated).toBe(x.now.result.total);
      if (scenario === "expected" && x.now.contract === "100.00" && x.now.backlog === "100.00") expect(sumOf(x.costItems.map((i: any) => i.year))).toBe(subtract(costs.total, costs.sources.booked));
      for (const i of x.costItems) expect(i.class).toBe(["backlog", "plan"].includes(i.source) ? "assumed" : "agreed");
    }
  });
  test("Bestellung, Rechnung in Prüfung und freigegebene Rechnung zählen zusammen genau einmal", async () => {
    const own = (x: any) => sumOf(x.costItems.filter((i: any) => i.label === "Prüflizenz").map((i: any) => i.amount)), start = await state(), plan = (x: any) => x.now.costs.sources.plan;
    const { id } = await ok(post("purchase/orders", { supplierId: hoster, expectedOn: today, items: [{ productId: article, name: "Prüflizenz", quantity: "10", unitPrice: "80" }] }), 201);
    expect(own(await state())).toBe("0.00");
    if ((await ok(post(`purchase/orders/${id}/submit`, {}))).status === "approval") await ok(post(`purchase/orders/${id}/approve`, {}));
    await ok(post(`purchase/orders/${id}/order`, {}));
    const line = (await get(`../purchase/orders/${id}`)).items[0].id, ordered = await state();
    expect(ordered.costItems.find((i: any) => i.id === id)).toMatchObject({ source: "purchase_order", class: "agreed", kind: "overhead", amount: "800.00", docType: "purchase_order" });
    const bill = await ok(post("supplier-invoices", { supplierId: hoster, supplierNumber: "PROGNOSE-1", invoiceDate: today, receivedOn: today, netTotal: "320.00", taxTotal: "60.80", grossTotal: "380.80", items: [{ name: "Prüflizenz", orderItemId: line, productId: article, quantity: "4", unitPrice: "80", netAmount: "320.00", taxRate: "19" }] }), 201);
    const review = await state();
    expect(review.costItems.filter((i: any) => i.label === "Prüflizenz").map((i: any) => [i.source, i.amount]).sort()).toEqual([["invoice", "320.00"], ["purchase_order", "480.00"]]);
    expect(review.now.costs.total).toBe(ordered.now.costs.total);
    await ok(post(`supplier-invoices/${bill.id}/approve`, { note: "geprüft" }));
    const approved = await state();
    expect(own(approved)).toBe("480.00");
    expect(subtract(approved.now.costs.sources.booked, start.now.costs.sources.booked)).toBe("320.00");
    expect(approved.now.costs.total).toBe(ordered.now.costs.total);
    // Höhere Kosten als bisher erwartet senken höchstens den Planrest, nie doppelt
    expect(sumOf([start.now.costs.total, "800.00"])).toBe(sumOf([ordered.now.costs.total, subtract(plan(start), plan(ordered))]));
  });
  test("wiederkehrende Kosten: netto, nach Kostenart, einmal je Zeitraum und nicht neben der Rechnung des Lieferanten", async () => {
    const day = `${Y + 1}-03-10`, make = async (more: object) => (await ok(books.call("POST", `${O}/RecurringCosts`, { Name: "Prognoseprobe", Amount: "119", TaxPercent: "19", IntervalMonths: 1, FirstOn: day, LastOn: `${Y + 1}-05-10`, ...more }), 201)).ID as string;
    const items = async () => { const x = await state(Y + 1); return { x, list: x.costItems.filter((i: any) => i.label === "Prognoseprobe") }; }, before = await state(Y + 1), patch = (id: string, body: object) => ok(books.call("PATCH", `${O}/RecurringCosts(${id})`, body, any));
    const id = await make({}), open = await items();
    expect(open.list).toEqual([]);
    expect(subtract(excluded(open.x, "unclassified"), excluded(before, "unclassified"))).toBe("300.00");
    await patch(id, { CostType: "overhead" });
    expect((await items()).list.map((i: any) => [i.source, i.kind, i.amount])).toEqual(Array(3).fill(["recurring", "overhead", "100.00"]));
    await patch(id, { CostType: "none" });
    const none = await items();
    expect([none.list, excluded(none.x, "unclassified")]).toEqual([[], excluded(before, "unclassified")]);
    await patch(id, { CostType: "overhead", SupplierID: hoster });
    await ok(post("supplier-invoices", { supplierId: hoster, supplierNumber: "PROGNOSE-2", invoiceDate: today, receivedOn: today, netTotal: "95.00", taxTotal: "18.05", grossTotal: "113.05", items: [{ name: "Miete April", category: "service", quantity: "1", unitPrice: "95", netAmount: "95.00", taxRate: "19", serviceFrom: `${Y + 1}-04-01`, serviceTo: `${Y + 1}-04-30` }] }), 201);
    const covered = await items();
    expect(covered.list.map((i: any) => i.from.slice(5, 7))).toEqual(["03", "05"]);
    expect(subtract(excluded(covered.x, "covered"), excluded(before, "covered"))).toBe("100.00");
    // Löhne zählen als Lücke über der gebuchten Zeit, nicht als eigener Posten daneben
    await patch(id, { CostType: "personnel", SupplierID: null });
    const wages = await items();
    expect(wages.list).toEqual([]);
    expect(subtract(wages.x.now.costs.sources.recurring, none.x.now.costs.sources.recurring)).toBe("300.00");
    for (const body of [{ CostType: "x" }, { TaxPercent: "31" }]) await fails(books.call("PATCH", `${O}/RecurringCosts(${id})`, body, any), 422, "VALIDATION");
    expect((await sued.call("POST", `${O}/RecurringCosts`, { Name: "Fremd", Amount: "5", FirstOn: today, SupplierID: hoster })).status).toBeGreaterThanOrEqual(400);
  });
  test("vertragliche Fremdkosten je Periode, bis die Rechnung des Lieferanten sie belegt", async () => {
    const item = (await sys.owner.query("SELECT i.id, i.name, i.contract_id FROM contract_item i JOIN contract k ON k.id = i.contract_id WHERE i.tenant_id = $1 AND k.status = 'active' AND k.effective_end IS NULL AND i.valid_to IS NULL AND i.interval_months = 1 LIMIT 1", [p.tenantId])).rows[0], own = async () => { const x = await state(Y + 1); return { x, list: x.costItems.filter((i: any) => i.source === "contract" && i.id === item.contract_id && i.label === item.name) }; };
    await sys.owner.query("UPDATE contract_item SET planned_cost = 41, supplier_id = $2 WHERE id = $1", [item.id, hoster]);
    const { list, x } = await own();
    // Im April liegt schon eine Rechnung dieses Lieferanten
    expect(list.map((i: any) => i.amount)).toEqual(Array(11).fill("41.00"));
    expect(Number(excluded(x, "covered"))).toBeGreaterThanOrEqual(41);
    await sys.owner.query("UPDATE contract_item SET planned_cost = 0, supplier_id = NULL WHERE id = $1", [item.id]);
  });
  test("laufende Projekte bis Projektende mit den Zahlen des Projektbudgets", async () => {
    const { value } = await get("forecast/projects");
    expect(value.length).toBeGreaterThan(1);
    for (const j of value) {
      expect(sumOf([j.booked, j.ordered, j.assumed])).toBe(j.costs);
      if (j.result !== null) expect(j.result).toBe(subtract(j.revenue, j.costs));
    }
    expect((await get("forecast/projects", sued)).value).toEqual([]);
  });
});

describe("Artikel an Zeiten", () => {
  const O = "/odata/v4";
  test("die Zeit übernimmt den Artikel der Leistungsart, frühere Zeiten bleiben stehen, DB II je Artikel zeigt die Zeitkosten", async () => {
    const make = async (body: object) => (await ok(owner.call("POST", `${O}/Products`, { Unit: "Stunde", UnitCode: "HUR", SalesPrice: "90", ...body }), 201)).ID as string;
    const service = await make({ Name: "Prüfstunde", Kind: "service" }), goods = await make({ Name: "Prüfware", Kind: "goods" });
    await fails(owner.call("POST", `${O}/ActivityTypes`, { Name: "Prüfung falsch", ProductID: goods }), 422, "VALIDATION");
    const activity = (await ok(owner.call("POST", `${O}/ActivityTypes`, { Name: "Prüfung" }), 201)).ID as string;
    const job = (await sys.owner.query("SELECT id, partner_id FROM project WHERE tenant_id = $1 AND partner_id IS NOT NULL AND time_item_id IS NULL AND status = 'active' LIMIT 1", [p.tenantId])).rows[0];
    const book = async () => (await sys.db.asPrincipal(p, (c) => c.query("INSERT INTO time_entry (tenant_id, user_id, partner_id, project_id, activity_type_id, description, billable, status, source, day, work_seconds) VALUES ($1,$2,$3,$4,$5,'Artikelprobe',true,'recorded','manual',$6,3600) RETURNING id, product_id", [p.tenantId, p.userId, job.partner_id, job.id, activity, addDays(first(-1), 3)]))).rows[0];
    const old = await book();
    expect(old.product_id).toBeNull();
    await ok(owner.call("PATCH", `${O}/ActivityTypes(${activity})`, { ProductID: service }, any));
    const entry = await book();
    expect(entry.product_id).toBe(service);
    expect((await sys.owner.query("SELECT product_id FROM time_entry WHERE id = $1", [old.id])).rows[0].product_id).toBeNull();
    const r = await get(`result?from=${first(-1)}&to=${monthEnd(first(-1))}&column=product&top=99`), of = (key: string | null) => r.columns.find((k: any) => k.key === key)!.cells;
    expect(of(service)).toMatchObject({ labour: { value: "68.00" }, contribution: { value: "-68.00" } });
    expect(Number(of(null).labour.value)).toBeGreaterThanOrEqual(68);
    // Ändert sich nur die Leistungsart, bleibt der Artikel an vorhandenen Zeiten
    await ok(owner.call("PATCH", `${O}/ActivityTypes(${activity})`, { ProductID: null }, any));
    expect((await sys.owner.query("SELECT product_id FROM time_entry WHERE id = $1", [entry.id])).rows[0].product_id).toBe(service);
    const foreign = await owner.call("PATCH", `${O}/ActivityTypes(${activity})`, { ProductID: randomUUID() }, any);
    expect(foreign.status).toBe(422);
  });
});

describe("ABC-Analyse", () => {
  test("Summen, Klassen und Konzentration; Artikel nur nach Umsatz und DB I", async () => {
    const x = await get(`abc?${year}`), r = await get(`result?${year}&column=partner&top=99`), revenue = r.columns.filter((k: any) => k.key).map((k: any) => k.cells.revenue.value);
    expect(x.total).toBe(sumOf(revenue));
    expect(x.rows.map((k: any) => k.class).join("")).toMatch(/^A+B*C*$/);
    expect(x.largest).toBe(x.rows[0].share);
    expect(x.classes.reduce((n: number, k: any) => n + k.count, 0)).toBe(x.rows.length);
    const all = await get(`abc?${year}&a=99&b=100`);
    expect(all.rows.filter((k: any) => k.class === "A").length).toBeGreaterThanOrEqual(x.rows.filter((k: any) => k.class === "A").length);
    const products = await get(`abc?${year}&by=product&metric=gross_profit`);
    expect(products.rows.length).toBeGreaterThan(3);
    expect(products.unassigned).not.toBe("0.00");
    for (const q of ["a=95&b=80", "a=0&b=80", "a=80&b=101", "by=product&metric=contribution"]) await fails(owner.get(`${C}/abc?${year}&${q}`), 422, "VALIDATION");
    expect((await owner.raw("GET", `${C}/abc/export?${year}&format=xlsx`)).statusCode).toBe(200);
  });
});

describe("Stundensatz-Kalkulation", () => {
  const input = { salary: "48000", social: "22", workdays: "260", vacation: "28", sick: "8", holidays: "10", hoursPerDay: "8", productive: "75", overhead: "35", profit: "12" };
  test("rechnen, speichern, vergleichen und löschen", async () => {
    const live = await ok(send("POST", "rate-schemes/calculate", input));
    expect(live).toMatchObject({ labour: "45.61", cost: "61.57", sales: "68.96", internal: { rate: "52.00", own: false, toLabour: "6.39", toCost: "-9.57" } });
    const role = (await sys.owner.query("INSERT INTO qualification (tenant_id, name) VALUES ($1, 'Leitstand') RETURNING id", [p.tenantId])).rows[0].id;
    await sys.owner.query("INSERT INTO internal_rate (tenant_id, qualification_id, rate, valid_from) VALUES ($1,$2,60,$3)", [p.tenantId, role, addDays(today, -5)]);
    const body = { ...input, name: "Netzwerk", qualificationId: role, note: "" }, { id } = await ok(send("POST", "rate-schemes", body), 201), own = async () => (await get("rate-schemes")).value.find((s: any) => s.id === id);
    expect((await own()).result).toMatchObject({ sales: "68.96", internal: { rate: "60.00", own: true } });
    expect((await fails(send("POST", "rate-schemes", { ...body, name: "X", vacation: "250" }), 422, "VALIDATION")).details[0].target).toBe("workdays");
    await fails(send("PUT", `rate-schemes/${id}`, body), 428, "PRECONDITION_REQUIRED");
    await ok(send("PUT", `rate-schemes/${id}`, { ...body, profit: "0" }, { "if-match": (await own()).etag }), 204);
    expect((await own()).result.sales).toBe("61.57");
    await ok(send("DELETE", `rate-schemes/${id}`, undefined, any), 204);
  });
});

describe("Rechte", () => {
  test("nur Berechtigte lesen und schreiben; Fremdmandant sieht nichts", async () => {
    const run = (await get("allocations/runs")).value[0].id, scheme = (await get("rate-schemes")).value[0].id, cycle = (await get("allocations/cycles")).value[0].id;
    const urls = [`result?${year}`, `cost-centers?month=${month(-1)}`, `cost-centers/${center["100"]}?month=${month(-1)}`, `allocations?month=${month(-1)}`, "allocations/runs", `allocations/runs/${run}`, "allocations/cycles", `forecast?year=${today.slice(0, 4)}`, "forecast/projects", `allocations/plan?year=${today.slice(0, 4)}`, `abc?${year}`, "rate-schemes", `result/export?${year}&format=csv`, `abc/export?${year}&format=csv`, `allocations/export?month=${month(-1)}&format=csv`];
    for (const who of [mara, tech, seller]) for (const url of urls) expect([url, (await who.get(`${C}/${url}`)).status]).toEqual([url, 403]);
    for (const url of [`cost-centers/${center["100"]}?month=${month(-1)}`, `allocations/runs/${run}`]) expect((await sued.get(`${C}/${url}`)).status).toBe(404);
    for (const url of ["allocations/runs", "allocations/cycles", "rate-schemes", `cost-centers?month=${month(-1)}`]) expect([url, (await get(url, sued)).value]).toEqual([url, []]);
    expect((await get(`forecast?year=${today.slice(0, 4)}`, sued)).items).toEqual([]);
    for (const [method, url, body] of [["PUT", `cost-centers/${center["100"]}`, sheet("100")], ["DELETE", `allocations/cycles/${cycle}`, undefined], ["POST", `allocations/runs/${run}/reverse`, { reason: "x" }], ["DELETE", `rate-schemes/${scheme}`, undefined]] as const) expect([url, (await send(method, url, body, any, sued)).status]).toEqual([url, 404]);
    await fails(send("POST", "cost-centers", { ...sheet("S-1"), parentId: center["100"] }, {}, sued), 422, "VALIDATION");
  });
  test("Lesen allein genügt nicht zum Schreiben, Sätze brauchen ihr eigenes Recht", async () => {
    await sys.owner.query("UPDATE role SET permissions = array_append(permissions, 'controlling.read') WHERE tenant_id = $1 AND key = 'sales'", [p.tenantId]);
    const plain = await sys.login("vertrieb@nordlicht.example");
    await get(`result?${year}`, plain);
    expect((await get(`cost-centers?month=${month(-1)}`, plain)).people).toEqual([]);
    expect((await plain.get(`${C}/rate-schemes`)).status).toBe(403);
    for (const [method, url, body] of [["POST", "cost-centers", sheet("S-2")], ["POST", "allocations/runs", { month: month(-1), fingerprint: "0".repeat(64) }], ["PUT", "forecast/scenarios/expected", { billable: "1", contract: "1", backlog: "1", pipeline: "1", minProbability: 0 }], ["POST", "statistics", { name: "x", unit: "", values: [] }]] as const) expect([url, (await send(method, url, body, any, plain)).status]).toEqual([url, 403]);
    await sys.owner.query("UPDATE role SET permissions = array_remove(permissions, 'controlling.read') || 'controlling.rates'::text WHERE tenant_id = $1 AND key = 'sales'", [p.tenantId]);
    const rates = await sys.login("vertrieb@nordlicht.example"), scheme = (await get("rate-schemes", rates)).value[0];
    expect((await send("DELETE", `rate-schemes/${scheme.id}`, undefined, any, rates)).status).toBe(403);
  });
});
