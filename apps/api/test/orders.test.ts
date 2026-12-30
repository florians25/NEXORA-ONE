import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem;
let nord: TestClient, sued: TestClient, mara: TestClient, voss: TestClient, tech: TestClient, books: TestClient;
let bakery: string, office: string, alex: string, kim: string, robin: string;
const O = "/odata/v4", R = "/api/v1";
beforeAll(async () => {
  sys = await startTestSystem();
  [nord, sued, mara, voss, tech, books] = await Promise.all(["inhaber@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example",
    "h.voss@voss-partner.example", "technik@nordlicht.example", "buchhaltung@nordlicht.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient, TestClient];
  const { value } = (await nord.get(`${O}/BusinessPartners?$select=ID,Name`)).body;
  [bakery, office] = ["Bäckerei", "Kanzlei"].map((n) => value.find((p: { Name: string }) => p.Name.startsWith(n)).ID) as [string, string];
  const agents = (await nord.get(`${O}/Agents`)).body.value as { ID: string; DisplayName: string }[];
  [alex, kim, robin] = ["Alex", "Kim", "Robin"].map((n) => agents.find((a) => a.DisplayName.startsWith(n))!.ID) as [string, string, string];
});
afterAll(() => sys?.stop());

const any = { "if-match": "*" };
const order = async (more: object = {}, who = nord) => {
  const res = await who.call("POST", `${O}/ServiceOrders`, { PartnerID: bakery, Title: "Server prüfen", Type: "onsite", ...more });
  expect(res.status).toBe(201);
  return res.body;
};
const load = async (who: TestClient, id: string, query = "") => (await who.get(`${O}/ServiceOrders(${id})${query}`)).body;
const move = (who: TestClient, id: string, body: object, match = "*") => who.call("POST", `${R}/service-orders/${id}/status`, body, { "if-match": match });
/** Dienstag, 5. Oktober 2027, Ortszeit Berlin (UTC+2) */
const slot = (from: string, to: string, day = "2027-10-05") => ({ startsAt: `${day}T${from}:00+02:00`, endsAt: `${day}T${to}:00+02:00` });
const book = (id: string, technicianIds: string[], time: object, more: object = {}, who = nord) => who.call("POST", `${R}/service-orders/${id}/appointments`, { technicianIds, ...time, ...more });
const codes = (res: { body: { value: { code: string }[] } }) => res.body.value.map((c) => c.code);

describe("Auftrag", () => {
  test("aus dem Ticket: Nummer, Geräte des Tickets, Status nach Regeln, Historie", async () => {
    const link = (await nord.get(`${O}/TicketItems?$top=1`)).body.value[0];
    const o = await order({ TicketID: link.TicketID });
    expect(o).toMatchObject({ Status: "new", Priority: 3, PlannedMinutes: 60, CreatedByName: "Kim Petersen" });
    expect(o.Number).toMatch(/^15\d{5}$/);
    expect((await load(nord, o.ID, "?$expand=Assets")).Assets.map((a: { CiID: string }) => a.CiID)).toEqual([link.CiID]);

    expect((await move(tech, o.ID, { status: "completed", workSummary: "x" })).body.error.code).toBe("TRANSITION_INVALID");
    expect((await nord.call("POST", `${R}/service-orders/${o.ID}/status`, { status: "in_progress" })).status).toBe(428);
    expect((await move(tech, o.ID, { status: "in_progress" }, 'W/"99"')).status).toBe(412);
    expect((await move(tech, o.ID, { status: "in_progress" }, o["@odata.etag"])).status).toBe(204);
    expect(await load(nord, o.ID)).toMatchObject({ Status: "in_progress", LeadID: alex });
    expect((await move(tech, o.ID, { status: "on_hold" })).body.error.details[0]).toMatchObject({ target: "note", code: "REQUIRED" });

    const item = (await tech.call("POST", `${O}/ServiceOrderItems`, { OrderID: o.ID, Title: "Sicherung geprüft", Required: true })).body;
    expect((await move(tech, o.ID, { status: "completed", workSummary: "Fertig" })).body.error.details[0].code).toBe("CHECKLIST_OPEN");
    expect((await tech.call("PATCH", `${O}/ServiceOrderItems(${item.ID})`, { State: "not_applicable" }, any)).status).toBe(422);
    expect((await tech.call("PATCH", `${O}/ServiceOrderItems(${item.ID})`, { State: "done" }, any)).body).toMatchObject({ DoneByName: "Alex Brandt", DoneAt: expect.any(String) });
    expect((await move(tech, o.ID, { status: "completed" })).body.error.details[0].target).toBe("workSummary");
    expect((await move(tech, o.ID, { status: "completed", workSummary: "Netzteil getauscht" })).status).toBe(204);

    // Danach ruht alles, auch bei direktem Löschen
    for (const res of [
      await tech.call("PATCH", `${O}/ServiceOrders(${o.ID})`, { Title: "X" }, any), await tech.call("PATCH", `${O}/ServiceOrderItems(${item.ID})`, { Title: "X" }, any),
      await tech.call("DELETE", `${O}/ServiceOrderItems(${item.ID})`, undefined, any), await tech.call("POST", `${O}/ServiceOrderPositions`, { OrderID: o.ID, Kind: "material", Description: "Kabel", Quantity: 1, Unit: "Stück", IncurredOn: "2026-01-02" }),
      await book(o.ID, [alex], slot("09:00", "10:00")),
    ]) expect([res.status, res.body.error.code]).toEqual([409, "ORDER_CLOSED"]);
    expect((await move(tech, o.ID, { status: "in_progress" })).status).toBe(422);
    expect((await move(tech, o.ID, { status: "in_progress", note: "Nacharbeit" })).status).toBe(204);
    const log = (await nord.get(`${O}/AuditEvents?$filter=EntityID eq ${o.ID}`)).body.value.map((e: { Changes: string }) => JSON.parse(e.Changes).status?.new).filter(Boolean);
    expect(log).toEqual(["in_progress", "completed", "in_progress", "new"]);
  });

  test("Vorlage, Positionen mit genauen Beträgen, Bezüge nur vom selben Kunden", async () => {
    const o = await order();
    const template = (await nord.get(`${O}/ChecklistTemplates`)).body.value[0];
    expect((await tech.call("POST", `${R}/service-orders/${o.ID}/checklist`, { templateId: template.ID })).status).toBe(204);
    const { Items } = await load(nord, o.ID, "?$expand=Items");
    expect(Items.map((i: { Title: string; Required: boolean }) => [i.Title, i.Required])).toEqual([["Datensicherung geprüft", true], ["Updates eingespielt", true], ["Speicherplatz kontrolliert", false], ["Ereignisprotokoll gesichtet", false]]);
    const position = (body: object) => tech.call("POST", `${O}/ServiceOrderPositions`, { OrderID: o.ID, Kind: "mileage", Description: "Anfahrt", Quantity: 1, Unit: "km", IncurredOn: "2026-10-01", ...body }, { accept: "application/json;IEEE754Compatible=true" });
    expect((await position({ Quantity: "42.105", Cost: "12.30" })).body).toMatchObject({ Quantity: "42.105", Cost: "12.30", Billable: true, CreatedByName: "Alex Brandt" });
    for (const body of [{ Quantity: "0" }, { Cost: "-1" }, { Kind: "invoice" }, { Unit: "" }]) expect((await position(body)).status).toBe(422);
    const foreignSite = (await nord.get(`${O}/BusinessPartners(${office})/Sites`)).body.value[0].ID;
    expect((await nord.call("PATCH", `${O}/ServiceOrders(${o.ID})`, { SiteID: foreignSite }, any)).body.error.code).toBe("REFERENCE_INVALID");
    const maraId = (await sys.owner.query("SELECT id FROM app_user WHERE email = 'mara@lindental.example'")).rows[0].id;
    expect((await nord.call("PATCH", `${O}/ServiceOrders(${o.ID})`, { LeadID: maraId }, any)).body.error.code).toBe("REFERENCE_INVALID");
  });

  test("Wartungsplan: erzeugt fällige Aufträge genau einmal, Monatsende wandert nicht", async () => {
    const plan = (await nord.call("POST", `${O}/MaintenancePlans`, { PartnerID: office, Title: "Monatswartung", IntervalUnit: "month", FirstDue: "2026-08-31", LeadDays: 0 })).body;
    // Zwei gleichzeitige Läufe
    const runs = await Promise.all([nord.call("POST", `${R}/maintenance-plans/run`), nord.call("POST", `${R}/maintenance-plans/run`)]);
    expect(runs.map((r) => r.status)).toEqual([200, 200]);
    const rows = (await nord.get(`${O}/ServiceOrders?$filter=PlanID eq ${plan.ID}&$orderby=PlanDay&$select=PlanDay,DueOn,Type`)).body.value;
    expect(rows.slice(0, 3).map((r: { PlanDay: string }) => r.PlanDay)).toEqual(["2026-08-31", "2026-09-30", "2026-10-31"]);
    expect(new Set(rows.map((r: { PlanDay: string }) => r.PlanDay)).size).toBe(rows.length);
    expect((await nord.call("POST", `${R}/maintenance-plans/run`)).body.created).toEqual([]);
    expect((await tech.call("POST", `${R}/maintenance-plans/run`)).status).toBe(403);
  });
});

describe("Termine", () => {
  test("Konflikte: Überschneidung, Abwesenheit, Arbeitszeit, Feiertag, Qualifikation; Ausnahme nur mit Begründung", async () => {
    const [a, b] = [await order(), await order({ Title: "Zweiter" })];
    const first = await book(a.ID, [alex, kim], slot("09:00", "11:00"));
    expect(first).toMatchObject({ status: 201, body: { conflicts: [] } });
    expect((await load(nord, a.ID)).Status).toBe("scheduled");
    expect((await book(b.ID, [alex], slot("11:00", "12:00"))).status).toBe(201); // Anschluss ist kein Konflikt

    const check = (time: object, technicianIds = [alex], orderId = b.ID) => nord.call("POST", `${R}/appointments/check`, { orderId, technicianIds, ...time });
    expect(codes(await check(slot("10:00", "11:00")))).toEqual(["OVERLAP"]);
    expect(codes(await check(slot("16:00", "18:00")))).toEqual(["OUTSIDE_HOURS"]);
    expect(codes(await check(slot("09:00", "10:00", "2027-10-09")))).toEqual(["OUTSIDE_HOURS"]); // Samstag
    expect(codes(await check(slot("09:00", "10:00", "2027-05-06")))).toEqual(["OUTSIDE_HOURS"]); // Himmelfahrt
    expect((await nord.call("POST", `${O}/Absences`, { UserID: alex, FirstDay: "2027-10-06", LastDay: "2027-10-07", Kind: "vacation" })).status).toBe(201);
    expect(codes(await check(slot("09:00", "10:00", "2027-10-07")))).toEqual(["ABSENCE"]);
    // Halber Tag: nur der betroffene Teil sperrt, und die Kapazität sinkt um die Hälfte
    const capacity = async () => (await nord.get(`${R}/dispatch?from=2027-10-13&days=1`)).body.technicians.find((t: { id: string }) => t.id === alex).capacityMinutes, whole = await capacity();
    expect((await nord.call("POST", `${O}/Absences`, { UserID: alex, FirstDay: "2027-10-13", Part: "am", Kind: "vacation" })).status).toBe(201);
    expect(codes(await check(slot("11:00", "12:00", "2027-10-13")))).toEqual(["ABSENCE"]);
    expect(codes(await check(slot("12:00", "13:00", "2027-10-13")))).toEqual([]);
    expect(await capacity()).toBe(whole / 2);
    const skill = (await nord.get(`${O}/Qualifications?$filter=Name eq 'Netzwerktechnik'`)).body.value[0].ID;
    await nord.call("POST", `${O}/ServiceOrderQualifications`, { OrderID: b.ID, QualificationID: skill });
    expect(codes(await check(slot("13:00", "14:00"), [alex, kim]))).toEqual(["QUALIFICATION"]);

    const refused = await book(b.ID, [alex], slot("10:00", "11:00"));
    expect(refused.body.error).toMatchObject({ code: "APPOINTMENT_CONFLICT", details: [{ code: "CONFLICT_OVERLAP", target: alex }] });
    expect((await book(b.ID, [alex], slot("10:00", "11:00"), { overrideReason: "  " })).status).toBe(409);
    expect((await book(b.ID, [alex], slot("10:00", "11:00"), { overrideReason: "Kunde wartet, Kollege übernimmt" })).status).toBe(201);
    // Nicht einteilbar: Buchhaltung ohne Zeiterfassung, fremder Mandant
    expect((await book(b.ID, [robin], slot("13:00", "14:00"))).body.error.code).toBe("REFERENCE_INVALID");
    expect((await book(b.ID, [alex], slot("14:00", "13:00"))).status).toBe(422);
    expect((await book(b.ID, [alex], slot("13:00", "14:00"), {}, tech)).status).toBe(403);
  });

  test("Gleichzeitige Planung: die Datenbank lässt genau einen Termin zu", async () => {
    const orders = await Promise.all([1, 2, 3, 4].map(() => order()));
    const results = await Promise.all(orders.map((o) => book(o.ID, [alex], slot("09:00", "10:00", "2027-10-12"))));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
    // Auch an der Anwendung vorbei
    const o = orders[results.findIndex((r) => r.status === 409)]!;
    const tenant = (await sys.owner.query("SELECT tenant_id FROM service_order WHERE id = $1", [o.ID])).rows[0].tenant_id;
    await expect(sys.owner.query(
      `WITH a AS (INSERT INTO appointment (tenant_id, partner_id, order_id, starts_at, ends_at) VALUES ($1,$2,$3,'2027-10-12T07:30Z','2027-10-12T09:30Z') RETURNING id)
       INSERT INTO appointment_technician (tenant_id, partner_id, appointment_id, user_id) SELECT $1,$2,id,$4 FROM a`, [tenant, bakery, o.ID, alex])).rejects.toThrow(/overlap|foreign key/);
  });

  test("Kunde sieht, bestätigt und verschiebt per Vorschlag; Verschieben verlangt neue Bestätigung", async () => {
    const o = await order({ InternalNote: "Schwieriger Kunde" });
    const { id } = (await book(o.ID, [alex], slot("09:00", "10:00", "2027-10-19"), { note: "Bitte Serverraum öffnen" })).body;
    const seen = (await mara.get(`${O}/Appointments(${id})?$expand=Technicians,Order`)).body;
    expect(seen).toMatchObject({ Note: "Bitte Serverraum öffnen", CustomerState: "open", Technicians: [{ Name: "Alex Brandt" }], Order: { Title: "Server prüfen" } });
    for (const hidden of ["OverrideReason"]) expect(seen).not.toHaveProperty(hidden);
    for (const hidden of ["InternalNote", "PlannedMinutes", "LeadID", "Priority", "StatusNote"]) expect(seen.Order).not.toHaveProperty(hidden);
    expect(seen.Technicians[0]).not.toHaveProperty("UserID");

    const answer = (who: TestClient, body: object, match = "*") => who.call("POST", `${R}/appointments/${id}/response`, body, { "if-match": match });
    expect((await answer(voss, { answer: "confirm" })).status).toBe(404);
    expect((await answer(sued, { answer: "confirm", name: "x" })).status).toBe(404);
    expect((await answer(mara, { answer: "confirm" }, 'W/"99"')).status).toBe(412);
    expect((await answer(mara, { answer: "confirm" })).status).toBe(204);
    const get = async () => (await nord.get(`${O}/Appointments(${id})`)).body;
    expect(await get()).toMatchObject({ CustomerState: "confirmed", CustomerName: "Mara Lindental" });

    const put = (time: object) => nord.call("PUT", `${R}/appointments/${id}`, { technicianIds: [alex, kim], ...time }, any);
    expect((await put(slot("10:00", "11:00", "2027-10-19"))).status).toBe(200);
    expect(await get()).toMatchObject({ CustomerState: "open", CustomerName: "", Note: "Bitte Serverraum öffnen" });
    expect((await answer(mara, { answer: "propose", note: "Lieber nachmittags" })).status).toBe(422);
    expect((await answer(mara, { answer: "propose", note: "Lieber nachmittags", ...slot("14:00", "15:00", "2027-10-19") })).status).toBe(204);
    expect(await get()).toMatchObject({ CustomerState: "proposed", ProposedStartsAt: "2027-10-19T12:00:00.000Z" });
    expect((await put(slot("14:00", "15:00", "2027-10-19"))).status).toBe(200);
    expect(await get()).toMatchObject({ CustomerState: "confirmed", ProposedStartsAt: null });

    const ics = await mara.get(`${R}/appointments/${id}/calendar`);
    expect(ics.headers["content-type"]).toMatch(/text\/calendar/);
    expect(ics.body).toContain("DTSTART:20271019T120000Z\r\n");
    expect(ics.body).not.toContain("Schwieriger");
    for (const line of ics.body.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    expect((await voss.get(`${R}/appointments/${id}/calendar`)).status).toBe(404);
    expect((await tech.get(`${R}/me/calendar`)).body).toContain("BEGIN:VCALENDAR");

    const cancel = (reason: string, who = nord) => who.call("POST", `${R}/appointments/${id}/cancel`, { reason }, any);
    expect((await cancel(" ")).status).toBe(422);
    expect((await cancel("x", mara)).status).toBe(403);
    expect((await cancel("Techniker erkrankt")).status).toBe(204);
    expect((await load(nord, o.ID)).Status).toBe("new");
    expect((await answer(mara, { answer: "confirm" })).body.error.code).toBe("APPOINTMENT_CLOSED");
  });

  test("Tafel: Auslastung aus Arbeitszeit, Feiertagen, Abwesenheit und Terminen; Mein Tag", async () => {
    const o = await order({ Title: "Tafelauftrag" });
    await book(o.ID, [kim], { startsAt: "2027-11-03T08:00:00+01:00", endsAt: "2027-11-03T12:30:00+01:00" });
    await nord.call("POST", `${O}/Absences`, { UserID: kim, FirstDay: "2027-11-05" });
    const board = (await nord.get(`${R}/dispatch?from=2027-11-01&days=7`)).body;
    const row = board.technicians.find((t: { id: string }) => t.id === kim);
    // Fünf Arbeitstage zu neun Stunden, einer davon frei (Hamburg: Allerheiligen ist kein Feiertag)
    expect(row).toMatchObject({ capacityMinutes: 4 * 540, plannedMinutes: 270 });
    expect(board.technicians.map((t: { name: string }) => t.name)).toEqual(["Alex Brandt", "Kim Petersen"]);
    expect(board.appointments).toEqual([expect.objectContaining({ title: "Tafelauftrag", technicianIds: [kim], partner: "Bäckerei Lindental GmbH", type: expect.any(String), priority: expect.any(Number) })]);
    // Angaben für die Einzelheiten am Termin und die Auftragstabelle
    for (const key of ["street", "postalCode", "contact", "phone", "note"]) expect(board.appointments[0]).toHaveProperty(key);
    expect((await nord.get(`${R}/dispatch?from=2027-11-01&days=7&q=WLAN`)).body.unscheduled[0]).toHaveProperty("postalCode");
    expect((await nord.get(`${R}/dispatch?from=2027-11-01&days=7&q=access&type=`)).body.unscheduled.length).toBe(0);
    expect((await nord.get(`${R}/dispatch?from=2027-11-01&days=7&q=WLAN`)).body.unscheduled[0]).toMatchObject({ qualifications: ["Netzwerktechnik"] });
    expect((await nord.get(`${R}/my-day?day=2027-11-03`)).body.appointments).toHaveLength(1);
    expect((await tech.get(`${R}/my-day?day=2027-11-03`)).body.appointments).toHaveLength(0);
    for (const url of ["dispatch?from=2027-11-01&days=7", "my-day", "time-entries", "me/calendar"]) expect([url, (await mara.get(`${R}/${url}`)).status]).toEqual([url, 403]);
  });
});

describe("Leistungsnachweis und Trennung", () => {
  test("Versionen sind unveränderlich, Bestätigung bindet an das Dokument, nichts Internes für Kunden", async () => {
    const o = await order({ InternalNote: "GEHEIM-Notiz", Title: "Zażółć Čapek" });
    await tech.call("POST", `${O}/ServiceOrderPositions`, { OrderID: o.ID, Kind: "material", Description: "Netzteil", Quantity: 1, Unit: "Stück", Cost: 77.77, IncurredOn: "2026-10-01" });
    const create = (match = "*") => tech.call("POST", `${R}/service-orders/${o.ID}/reports`, undefined, { "if-match": match });
    expect((await create()).body.error.code).toBe("ORDER_NOT_COMPLETED");
    const preview = await tech.raw("GET", `${R}/service-orders/${o.ID}/report-preview`);
    expect(preview.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    expect((await mara.get(`${R}/service-orders/${o.ID}/report-preview`)).status).toBe(403);
    await move(tech, o.ID, { status: "in_progress" });
    await move(tech, o.ID, { status: "completed", workSummary: "Netzteil getauscht" });
    expect((await tech.call("POST", `${R}/service-orders/${o.ID}/reports`)).status).toBe(428);
    const v1 = (await create()).body, v2 = (await create()).body;
    expect([v1.version, v2.version]).toEqual([1, 2]);

    const file = await mara.raw("GET", `${R}/service-reports/${v2.id}/pdf`);
    expect(file.headers["content-type"]).toBe("application/pdf");
    const { createHash } = await import("node:crypto");
    expect(createHash("sha256").update(file.rawPayload).digest("hex")).toBe(v2.sha256);
    expect((await voss.get(`${R}/service-reports/${v2.id}/pdf`)).status).toBe(404);
    expect((await sued.get(`${R}/service-reports/${v2.id}/pdf`)).status).toBe(404);

    const confirm = (who: TestClient, id: string, body: object) => who.call("POST", `${R}/service-reports/${id}/confirmation`, body);
    expect((await confirm(mara, v1.id, { name: "Mara Lindental", sha256: v1.sha256 })).body.error.code).toBe("REPORT_OUTDATED");
    expect((await confirm(mara, v2.id, { name: "Mara Lindental", sha256: v1.sha256 })).body.error.code).toBe("REPORT_OUTDATED");
    expect((await confirm(voss, v2.id, { name: "x", sha256: v2.sha256 })).status).toBe(404);
    expect((await confirm(books, v2.id, { name: "x", sha256: v2.sha256 })).status).toBe(403);
    expect((await confirm(mara, v2.id, { name: "Mara Lindental", sha256: v2.sha256, signature: "AAAA" })).status).toBe(422);
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    expect((await confirm(mara, v2.id, { name: "Mara Lindental", sha256: v2.sha256, signature: png })).status).toBe(204);
    expect((await confirm(mara, v2.id, { name: "Nochmal", sha256: v2.sha256 })).status).toBe(409);
    const seen = await load(mara, o.ID, "?$expand=Reports($expand=Confirmation)");
    expect(seen.Reports[0]).toMatchObject({ ReportVersion: 2, Sha256: v2.sha256, Confirmation: { Name: "Mara Lindental", Channel: "portal", Sha256: v2.sha256 } });
    expect((await mara.get(`${R}/service-reports/${v2.id}/signature`)).headers["content-type"]).toBe("image/png");
    for (const table of ["service_report", "service_report_confirmation"]) {
      await expect(sys.owner.query(`UPDATE ${table} SET sha256 = repeat('0', 64)`)).rejects.toThrow(/append-only/);
      await expect(sys.owner.query(`DELETE FROM ${table}`)).rejects.toThrow(/append-only/);
    }
    const audit = JSON.stringify((await nord.get(`${O}/AuditEvents?$filter=EntityID eq ${v2.id}`)).body.value);
    expect(audit).toContain(v2.sha256);
    expect(audit).not.toContain("25504446"); // Dateiinhalt gehört nicht ins Protokoll
  });

  test("Kunden sehen nur eigene Aufträge und keine Kosten, Checklisten oder Zeiten; andere Mandanten nichts", async () => {
    const o = await order();
    for (const who of [voss, sued]) {
      expect((await who.get(`${O}/ServiceOrders(${o.ID})`)).status).toBe(404);
      expect((await who.get(`${R}/service-orders/${o.ID}/transitions`)).status).toBe(404);
    }
    expect((await mara.get(`${O}/ServiceOrders(${o.ID})`)).status).toBe(200);
    expect((await mara.get(`${R}/service-orders/${o.ID}/transitions`)).body.value).toEqual([]);
    for (const set of ["ServiceOrderItems", "ServiceOrderPositions", "ServiceOrderAssets", "Absences", "WorkSchedules", "TimeSettings", "MaintenancePlans"]) expect([set, (await mara.get(`${O}/${set}`)).status]).toEqual([set, 403]);
    expect((await mara.get(`${O}/ServiceOrders?$filter=contains(InternalNote,'x')`)).status).toBe(400);
    expect((await mara.call("POST", `${O}/ServiceOrders`, { Title: "x", PartnerID: bakery })).status).toBe(403);
    expect((await sued.call("POST", `${O}/ServiceOrders`, { Title: "x", PartnerID: bakery })).body.error.code).toBe("REFERENCE_INVALID");
    // Abwesenheitsgründe sieht nur die Disposition
    expect((await tech.get(`${O}/Absences`)).body.value[0]).not.toHaveProperty("Kind");
    // Row Level Security ohne Anwendungsprüfung
    const tenant = (await sys.owner.query("SELECT tenant_id FROM service_order WHERE id = $1", [o.ID])).rows[0].tenant_id;
    await sys.db.asPrincipal({ tenantId: tenant, userId: alex, membershipId: "", partnerId: bakery, permissions: new Set() }, async (c) => {
      expect((await c.query("SELECT 1 FROM service_order WHERE partner_id <> $1", [bakery])).rowCount).toBe(0);
      expect((await c.query("UPDATE appointment SET note = 'x'")).rowCount).toBe(0);
      for (const t of ["time_entry", "time_segment", "time_segment_valid", "time_operation", "service_order_position", "service_order_item", "absence", "work_schedule"]) expect([t, (await c.query(`SELECT 1 FROM ${t}`)).rowCount]).toEqual([t, 0]);
    });
  });
});

describe("Funktionen am Auftrag", () => {
  const start = async () => {
    const link = (await nord.get(`${O}/TicketItems?$top=1`)).body.value[0], ticket = (await nord.get(`${O}/Tickets(${link.TicketID})`)).body;
    const o = await order({ PartnerID: ticket.PartnerID, TicketID: link.TicketID, CustomerOrderNo: "PO-4711", CustomerUser: "Frau Berg", CustomerCostCenter: "KST 20" });
    for (const [Title, State] of [["Messen", "done"], ["Kabel tauschen", "open"]]) expect((await nord.call("POST", `${O}/ServiceOrderItems`, { OrderID: o.ID, Title, State })).status).toBe(201);
    return { o, device: link.CiID as string };
  };
  test("Folgeauftrag und Kopie übernehmen Kunde, Angaben, Geräte und Aufgaben", async () => {
    const { o, device } = await start();
    const next = await nord.call("POST", `${R}/service-orders/${o.ID}/copy`, { followUp: true, title: "Kabel nachliefern", assets: true, checklist: true });
    expect([next.status, next.body.number]).toEqual([201, expect.stringMatching(/^15\d{5}$/)]);
    const follow = await load(nord, next.body.id, "?$expand=Items,Assets,Origin($select=Number)");
    expect(follow).toMatchObject({ Title: "Kabel nachliefern", Status: "new", PartnerID: o.PartnerID, TicketID: o.TicketID, OriginID: o.ID, Origin: { Number: o.Number }, CustomerOrderNo: "PO-4711", CustomerUser: "Frau Berg", CustomerCostCenter: "KST 20" });
    expect(follow.Items.map((i: { Title: string }) => i.Title)).toEqual(["Kabel tauschen"]); // nur, was offen blieb
    expect(follow.Assets.map((a: { CiID: string }) => a.CiID)).toEqual([device]);
    const flow = (await nord.get(`${R}/document-flow/service_order/${o.ID}`)).body.nodes as { id: string }[];
    expect(flow.some((n) => n.id === next.body.id)).toBe(true);

    const copy = await nord.call("POST", `${R}/service-orders/${o.ID}/copy`, { checklist: true });
    const same = await load(nord, copy.body.id, "?$expand=Items,Assets");
    expect(same).toMatchObject({ Title: o.Title, TicketID: null, OriginID: null, Assets: [] });
    expect(same.Items.map((i: { Title: string; State: string }) => [i.Title, i.State])).toEqual([["Messen", "open"], ["Kabel tauschen", "open"]]);
  });
  test("Angebot und Reparatur entstehen aus dem Auftrag und sind verknüpft", async () => {
    const { o } = await start();
    const quote = await nord.call("POST", `${R}/service-orders/${o.ID}/quote`, {});
    expect(quote.status).toBe(201);
    expect((await nord.get(`${O}/SalesDocuments(${quote.body.id})`)).body).toMatchObject({ PartnerID: o.PartnerID, CustomerReference: "PO-4711" });
    const repair = await nord.call("POST", `${R}/service-orders/${o.ID}/repair`, { deviceName: "Etikettendrucker", symptom: "Zieht kein Band ein" });
    expect(repair.status).toBe(201);
    expect((await nord.get(`${R}/repairs/${repair.body.id}`)).body).toMatchObject({ serviceOrderId: o.ID, customerOrderNo: "PO-4711", customerUser: "Frau Berg" });
    const ids = ((await nord.get(`${R}/document-flow/service_order/${o.ID}`)).body.nodes as { id: string }[]).map((n) => n.id);
    expect(ids).toEqual(expect.arrayContaining([quote.body.id, repair.body.id]));
  });
  test("Notizen bleiben im Team, der Arbeitsauftrag ist ein PDF", async () => {
    const { o } = await start();
    const note = await tech.call("POST", `${O}/ServiceOrderNotes`, { OrderID: o.ID, Body: "Schlüssel beim Pförtner" });
    expect([note.status, note.body.CreatedByName]).toEqual([201, expect.stringContaining("Alex")]);
    expect((await nord.call("PATCH", `${O}/ServiceOrderNotes(${note.body.ID})`, { Pinned: true })).status).toBe(428);
    expect((await nord.call("PATCH", `${O}/ServiceOrderNotes(${note.body.ID})`, { Pinned: true }, any)).body.Pinned).toBe(true);
    for (const path of [`${O}/ServiceOrderNotes`, `${R}/service-orders/${o.ID}/sheet.pdf`]) expect((await mara.get(path)).status).toBe(403);
    expect((await sued.get(`${R}/service-orders/${o.ID}/sheet.pdf`)).status).toBe(404);
    const pdf = await nord.raw("GET", `${R}/service-orders/${o.ID}/sheet.pdf`);
    expect([pdf.statusCode, pdf.headers["content-type"], pdf.rawPayload.subarray(0, 5).toString()]).toEqual([200, "application/pdf", "%PDF-"]);
  });
});
