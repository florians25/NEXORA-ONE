import { createHash, randomBytes, randomUUID } from "node:crypto";
import { add, addDays, localDay, subtract } from "@nexora/domain";
import { afterAll, beforeAll, expect, test } from "vitest";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

// Der ganze Serviceweg an einem Stück, nur über öffentliche Schnittstellen: Anliegen im Portal → Ticket mit SLA → Serviceauftrag mit Termin → App (Zeit, Material, Nachweis) →
// Freigabe → Fakturavorrat → Rechnung → PDF und E-Rechnung → Portal → Zahlung → Controlling → Belegfluss
/* eslint-disable @typescript-eslint/no-explicit-any -- Antworten der API werden Feld für Feld geprüft */
const O = "/odata/v4", R = "/api/v1", M = `${R}/mobile`, REDIRECT = "nexoraone://oauth/callback", any = { "if-match": "*" };
const today = localDay(Date.now(), "Europe/Berlin"), range = `from=${addDays(today, -2)}&to=${today}`;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const tag = (x: { version: number }) => ({ "if-match": `W/"${x.version}"` });
const ok = async (call: Promise<{ status: number; body: any }>, status = 200) => { const r = await call; expect([r.status, r.status === status ? "" : r.body]).toEqual([status, ""]); return r.body; };

let sys: TestSystem;
let owner: TestClient, tech: TestClient, books: TestClient, mara: TestClient, voss: TestClient, sued: TestClient;
beforeAll(async () => {
  sys = await startTestSystem();
  [owner, tech, books, mara, voss, sued] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "buchhaltung@nordlicht.example", "mara@lindental.example", "h.voss@voss-partner.example", "inhaber@suedwind.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient, TestClient];
  await sys.worker.drain();
});
afterAll(() => sys?.stop());

/** Meldet die App an wie auf dem Gerät: Code mit PKCE, danach nur noch Bearer-Token. */
async function connectPhone(client: TestClient) {
  const verifier = randomBytes(32).toString("base64url");
  const start = await sys.app.inject({ method: "GET", url: `/oauth/authorize?${new URLSearchParams({ client_id: "nexora-ios", redirect_uri: REDIRECT, response_type: "code", state: "zustand-1234", code_challenge_method: "S256", device_name: "iPhone Technik", code_challenge: createHash("sha256").update(verifier).digest("base64url") }).toString()}` });
  const back = new URL((await ok(client.call("POST", `${R}/oauth/requests/${String(start.headers.location).split("/").at(-1)!}/approve`))).location);
  const { access_token } = (await sys.app.inject({ method: "POST", url: "/oauth/token", headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: new URLSearchParams({ client_id: "nexora-ios", grant_type: "authorization_code", code: back.searchParams.get("code")!, code_verifier: verifier, redirect_uri: REDIRECT }).toString() })).json();
  return async (method: "GET" | "POST", url: string, payload?: object) => {
    const res = await sys.app.inject({ method, url, ...(payload ? { payload } : {}), headers: { authorization: `Bearer ${access_token}` } });
    return { status: res.statusCode, headers: res.headers, raw: res.rawPayload, body: (/json/.test(String(res.headers["content-type"])) ? res.json() : res.body) as any };
  };
}

test("vom gemeldeten Anliegen bis zur bezahlten Rechnung", async () => {
  const figures = async () => (await ok(owner.get(`${R}/controlling/cockpit?${range}`))).figures as Record<string, string>;
  const before = await figures(), openBefore = (await ok(mara.get(`${R}/portal/open-items`))).total as string;
  await ok(owner.call("POST", `${R}/finance/release`, { advisorName: "Test-Steuerberatung", approvedOn: addDays(today, -10), scope: "Testfreigabe für automatisierte Prüfungen", scheme: "regular", accounting: "accrual", treatments: ["standard", "reduced"], confirmed: true }), 201);

  // Kunde meldet im Portal, das Ticket trägt sofort eine Frist
  const reported = await ok(mara.call("POST", `${R}/portal/tickets`, { type: "incident", title: "WLAN in der Backstube fällt aus", description: "Seit heute früh keine Verbindung", impact: 2, urgency: 1 }), 201);
  const ticketId = (reported.ID ?? reported.id) as string;
  const ticket = await ok(owner.get(`${O}/Tickets(${ticketId})`));
  expect(ticket).toMatchObject({ Source: "portal", Status: "new", Unanswered: true });
  const clocks = async () => (await sys.owner.query("SELECT target, due_at, stopped_at FROM sla_clock WHERE task_id = $1 ORDER BY target DESC", [ticketId])).rows;
  expect((await clocks()).map((k) => [k.target, k.due_at > new Date(), k.stopped_at])).toEqual([["response", true, null], ["resolution", true, null]]);
  expect((await voss.get(`${O}/Tickets(${ticketId})`)).status).toBe(404);

  const alex = (await ok(tech.get(`${R}/me`))).id as string;
  await ok(owner.call("PATCH", `${O}/Tickets(${ticketId})`, { AssigneeID: alex }, any));
  await ok(tech.call("POST", `${R}/tickets/${ticketId}/status`, { status: "in_progress" }, any), 204);
  await ok(tech.call("POST", `${O}/Tickets(${ticketId})/Messages`, { Body: "Wir kommen vorbei.", Visibility: "public" }), 201);
  expect((await clocks())[0].stopped_at).toBeInstanceOf(Date);

  // Serviceauftrag aus dem Ticket mit Termin, den der Kunde bestätigt
  const order = await ok(owner.call("POST", `${O}/ServiceOrders`, { PartnerID: ticket.PartnerID, TicketID: ticketId, Title: "Access Point tauschen", Type: "onsite" }), 201);
  const appointment = await ok(owner.call("POST", `${R}/service-orders/${order.ID}/appointments`, { technicianIds: [alex], startsAt: ago(-24 * 60), endsAt: ago(-26 * 60), overrideReason: "Ausfall, mit dem Kunden vereinbart" }), 201);
  await ok(mara.call("POST", `${R}/appointments/${appointment.id}/response`, { answer: "confirm" }, any), 204);
  expect((await ok(owner.get(`${O}/Appointments(${appointment.id})`))).CustomerState).toBe("confirmed");

  // Techniker arbeitet nur mit der App
  const phone = await connectPhone(tech);
  const snapshot = async () => (await ok(phone("GET", `${M}/snapshot`)));
  const mine = async () => (await snapshot()).orders.find((o: any) => o.id === order.ID);
  expect(await mine()).toMatchObject({ number: order.Number });
  const activities = (await ok(owner.get(`${O}/ActivityTypes`))).value as { ID: string; Name: string }[];
  const work = async (activity: string, from: number, to: number, description: string) => {
    const { entryId } = await ok(phone("POST", `${R}/time/operations`, { id: randomUUID(), action: "start", kind: "work", orderId: order.ID, activityTypeId: activities.find((t) => t.Name === activity)!.ID, occurredAt: ago(from) }));
    await ok(phone("POST", `${R}/time/operations`, { id: randomUUID(), action: "stop", entryId, occurredAt: ago(to), description }));
    return entryId as string;
  };
  // Vor-Ort-Zeit deckt das Kontingent des Vertrags, die Beratung ist gesondert zu berechnen
  const covered = await work("Service vor Ort", 95, 65, "Access Point getauscht"), charged = await work("Installation", 60, 15, "Netzausbau besprochen");
  const stock = (await snapshot()).stock.find((s: any) => s.name === "Access Point AX-300");
  const issue = { operationId: randomUUID(), kind: "issue_service", productId: stock.productId, quantity: "1", locationId: stock.locationId, serials: ["AX3-70012"] };
  for (let i = 0; i < 2; i++) await phone("POST", `${R}/service-orders/${order.ID}/material`, issue).then((r) => expect(r.status, JSON.stringify(r.body)).toBeLessThan(300)); // Wiederholung nach Funkloch
  const act = async (action: string, target: string, data: object, version?: number) => ok(phone("POST", `${M}/operations`, { id: randomUUID(), action, target, data, ...(version ? { ifMatch: `W/"${version}"` } : {}) }));
  await act("order.status", order.ID, { status: "completed", workSummary: "Access Point getauscht und geprüft" }, (await mine()).version);

  // Leistungsnachweis mit Unterschrift, im Portal abrufbar
  const report = await act("report.create", order.ID, {}, (await mine()).version);
  await act("report.confirm", report.id, { name: "Mara Lindental", sha256: report.sha256, signature: PNG });
  const proof = await mara.raw("GET", `${R}/service-reports/${report.id}/pdf`);
  expect(createHash("sha256").update(proof.rawPayload).digest("hex")).toBe(report.sha256);
  await ok(tech.call("POST", `${R}/tickets/${ticketId}/status`, { status: "resolved", resolution: "Access Point getauscht" }, any), 204);

  // Erst die Freigabe durch das Büro bringt die Zeit in den Fakturavorrat, und nur einmal
  const vorrat = async () => ((await ok(books.get(`${R}/finance/billables`))).value.find((b: any) => b.referenceId === order.ID)?.items ?? []) as { id: string; netAmount: string; status: string; name: string }[];
  expect(await vorrat()).toHaveLength(1); // Material ist mit dem Verbrauch abrechenbar
  const release = (who: TestClient, id: string) => who.call("POST", `${R}/time-entries/${id}/decision`, { decision: "release" }, any);
  expect((await release(tech, charged)).status).toBe(403);
  for (const id of [covered, charged]) {
    await ok(release(owner, id), 204);
    expect((await release(owner, id)).status).toBe(409);
  }
  const items = await vorrat();
  // Abends, nachts und an freien Tagen kommen Zuschläge als eigene Zeilen hinzu
  expect(items.filter((i) => !i.name.startsWith("Zuschlag")).map((i) => i.name).sort()).toEqual(["Access Point AX-300", "Installation"]);
  expect(items.every((i) => i.status === "open")).toBe(true);
  const net = items.reduce((sum, i) => add(sum, i.netAmount), "0");

  // Rechnung, festgeschrieben, mit PDF und E-Rechnung
  const draft = await ok(books.call("POST", `${R}/invoices`, { partnerId: ticket.PartnerID, billableItemIds: items.map((i) => i.id) }), 201);
  expect(draft.totals.net).toBe(net);
  expect((await books.call("POST", `${R}/invoices`, { partnerId: ticket.PartnerID, billableItemIds: items.map((i) => i.id) })).status).toBe(409);
  expect((await ok(mara.get(`${R}/portal/invoices`))).value.some((i: any) => i.id === draft.id)).toBe(false);
  const issued = await ok(books.call("POST", `${R}/invoices/${draft.id}/issue`, undefined, tag(draft)));
  expect(issued).toMatchObject({ status: "issued", number: expect.stringMatching(/^RE-/) });
  expect(await vorrat()).toHaveLength(0);

  // Kunde sieht Rechnung, PDF und XML; andere nicht
  const seen = await ok(mara.get(`${R}/portal/invoices/${draft.id}`));
  expect(seen).toMatchObject({ number: issued.number, net, gross: issued.totals.gross, open: issued.totals.gross, state: "open", hasPdf: true });
  expect((await mara.raw("GET", `${R}/portal/invoices/${draft.id}/pdf`)).rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
  const xml = await mara.raw("GET", `${R}/portal/invoices/${draft.id}/xml`);
  expect([xml.statusCode, xml.body.includes(issued.number)]).toEqual([200, true]);
  for (const who of [voss, sued]) for (const suffix of ["", "/pdf", "/xml"]) expect([404, 403]).toContain((await who.get(`${R}/portal/invoices/${draft.id}${suffix}`)).status);

  // Zahlung gleicht den offenen Posten aus
  await ok(books.call("POST", `${R}/finance/payments`, { partnerId: ticket.PartnerID, paidOn: today, amount: issued.totals.gross, allocations: [{ openItemId: issued.openItem.id, amount: issued.totals.gross }] }), 201);
  expect((await ok(books.get(`${R}/invoices/${draft.id}`))).openItem.open).toBe("0.00");
  expect(await ok(mara.get(`${R}/portal/invoices/${draft.id}`))).toMatchObject({ state: "settled", open: "0.00", payments: [{ paidOn: today, amount: issued.totals.gross }] });
  expect((await ok(mara.get(`${R}/portal/open-items`))).total).toBe(openBefore);

  // Controlling: Umsatz und Kosten genau einmal
  const after = await figures(), delta = (k: string) => subtract(after[k]!, before[k]!);
  const cost = (await sys.owner.query("SELECT (quantity * unit_cost)::numeric(14,2)::text AS material FROM stock_movement_list WHERE document_id = $1 AND kind = 'issue_service'", [order.ID])).rows;
  expect(cost).toHaveLength(1);
  const people = (await sys.owner.query("SELECT sum(round((e.work_seconds + e.travel_seconds) / 3600.0 * r.rate, 2))::text AS cost FROM time_entry e JOIN internal_rate_span r ON r.user_id = e.user_id AND r.valid_from <= e.day AND (r.valid_to IS NULL OR r.valid_to > e.day) WHERE e.id = ANY($1)", [[covered, charged]])).rows[0].cost;
  expect({ revenue: delta("revenue"), material: delta("material"), labour: delta("labour") }).toEqual({ revenue: net, material: cost[0].material, labour: people });
  for (const check of (await ok(owner.get(`${R}/controlling/reconciliation?${range}`))).value) if (check.available) expect([check.key, check.difference]).toEqual([check.key, "0.00"]);

  // Belegfluss lückenlos in beide Richtungen
  const flow = async (type: string, id: string) => { const f = await ok(owner.get(`${R}/document-flow/${type}/${id}`)); expect(f.nodes.every((n: any) => n.readable && n.number)).toBe(true); return f.nodes.map((n: any) => `${n.depth}:${n.type}`); };
  expect(await flow("ticket", ticketId)).toEqual(["0:ticket", "1:service_order", "2:invoice", "3:payment"]);
  expect(await flow("invoice", draft.id)).toEqual(["-2:ticket", "-1:service_order", "0:invoice", "1:payment"]);
}, 90_000);
