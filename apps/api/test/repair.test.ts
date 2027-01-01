import { localDay } from "@nexora/domain";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { code128 } from "../src/modules/code128.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

let sys: TestSystem;
let nord: TestClient, tech: TestClient, sued: TestClient, mara: TestClient, jonas: TestClient, voss: TestClient, books: TestClient;
let tenant: string, bakery: string, supplier: string, main: string, van: string, alex: string, work: string, flatRate: string;
const O = "/odata/v4", R = "/api/v1", any = { "if-match": "*" };
const one = async (sql: string, values: unknown[] = []) => (await sys.owner.query(sql, values)).rows[0];
const all = async (sql: string, values: unknown[] = []) => (await sys.owner.query(sql, values)).rows;

beforeAll(async () => {
  sys = await startTestSystem();
  [nord, tech, sued, mara, jonas, voss, books] = await Promise.all(["inhaber@nordlicht.example", "technik@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example", "jonas@lindental.example", "h.voss@voss-partner.example", "buchhaltung@nordlicht.example"]
    .map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient, TestClient, TestClient];
  const partner = (name: string) => one("SELECT id, tenant_id FROM business_partner WHERE name LIKE $1", [`${name}%`]);
  ({ id: bakery, tenant_id: tenant } = await partner("Bäckerei"));
  supplier = (await partner("Alpen Distribution")).id;
  const at = async (kind: string) => (await one("SELECT id FROM stock_location WHERE tenant_id = $1 AND kind = $2 ORDER BY code LIMIT 1", [tenant, kind])).id;
  main = await at("warehouse"); van = await at("vehicle");
  alex = (await one("SELECT id FROM app_user WHERE email = 'technik@nordlicht.example'")).id;
  [work, flatRate] = await Promise.all(["Werkstattarbeit", "Einrichtung je Arbeitsplatz"].map(async (name) => (await one("SELECT id FROM product WHERE tenant_id = $1 AND name = $2", [tenant, name])).id)) as [string, string];
});
afterAll(() => sys?.stop());
afterEach(async () => { expect((await sys.owner.query("SELECT * FROM stock_reconciliation")).rows).toEqual([]); });

let count = 0;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
const ok = async (call: Promise<{ status: number; body: Json }>, status = 201): Promise<Json> => {
  const res = await call;
  if (res.status !== status) throw new Error(`${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
};
const code = async (call: Promise<{ status: number; body: Json }>) => { const r = await call; return [r.status, r.body.error?.code]; };
const post = (who: TestClient, path: string, body: object = {}) => who.call("POST", `${R}/${path}`, body, any);
const product = async (tracking = "none", more: Record<string, unknown> = {}) => {
  const row = { tenant_id: tenant, number: `R-${++count}`, kind: "goods", name: `Ersatzteil ${count}`, unit: "Stück", stocked: true, tracking, sales_price: "80.00", purchase_price: "50", ...more };
  const keys = Object.keys(row);
  return (await one(`INSERT INTO product (${keys.join(",")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(",")}) RETURNING id`, Object.values(row))).id as string;
};
const opening = (id: string, quantity: string, more: object = {}) => ok(nord.call("POST", `${R}/stock/postings`, { operationId: randomUUID(), kind: "opening", productId: id, quantity, toLocationId: main, reason: "Anfangsbestand", ...more }));
const device = async (partner = bakery, more: object = {}) => (await ok(nord.call("POST", `${O}/ConfigurationItems`, { PartnerID: partner, Name: `Gerät ${++count}`, Type: "workstation", Manufacturer: "Norvik", Model: "Testmodell", SerialNumber: `SN-${count}`, ...more }))).ID as string;
const intake = { deviceName: "Notebook", serialNumber: "SN-1", symptom: "startet nicht", accessories: "Netzteil", condition: "Kratzer am Deckel", backupDuty: "customer", accessDuty: "customer_present" };
const load = (id: string, who = tech): Promise<Json> => ok(who.get(`${R}/repairs/${id}`), 200);
const status = (id: string, to: string, more: object = {}, who = tech) => post(who, `repairs/${id}/status`, { status: to, ...more });
const patch = (id: string, body: object, who = tech) => who.call("PATCH", `${R}/repairs/${id}`, body, any);
/** Reparatur bis zur Diagnose mit Befund */
const diagnosed = async (more: object = {}) => {
  const { id } = await ok(tech.call("POST", `${R}/repairs`, { partnerId: bakery, ...intake, receive: true, ...more }));
  await ok(status(id, "diagnosis"), 200);
  await ok(patch(id, { diagnosis: "Netzteil defekt" }), 200);
  return id as string;
};
const estimate = async (id: string, items: object[]) => ok(tech.call("POST", `${R}/repairs/${id}/estimates`, { items }, any));
const quality = async (id: string) => {
  await ok(post(tech, `repairs/${id}/checks`, { phase: "quality", items: [{ title: "Dauertest" }] }));
  const check = (await load(id)).checks.find((x: Json) => x.phase === "quality");
  await ok(tech.call("PATCH", `${R}/repair-checks/${check.id}`, { result: "passed" }, any), 200);
};
const billed = (id: string) => all("SELECT name, net_amount::text AS net, status, source_type AS source, source_key AS key FROM billable_item WHERE reference_type = 'repair' AND reference_id = $1 ORDER BY source_type, created_at", [id]);
const issue = async (part: Json, more: object = {}) => ok(post(tech, `repair-parts/${part.id}/issue`, { operationId: randomUUID(), quantity: part.quantity, locationId: main, ...more }));

describe("Annahme", () => {
  test("verlangt Pflichtangaben, erzeugt den Annahmebeleg und setzt das Gerät in Reparatur", async () => {
    const ci = await device();
    const { id, number } = await ok(tech.call("POST", `${R}/repairs`, { partnerId: bakery, ciId: ci, deviceName: "", symptom: "aus" }));
    expect(number).toMatch(/^70\d{5}$/);
    const refused = await status(id, "received");
    expect(refused.status).toBe(422);
    expect(refused.body.error.details.map((d: Json) => d.target)).toEqual(["backupDuty", "accessDuty"]);
    expect((await tech.call("PATCH", `${R}/repairs/${id}`, { condition: "gut" })).status).toBe(428);
    expect((await tech.call("PATCH", `${R}/repairs/${id}`, { condition: "gut" }, { "if-match": 'W/"99"' })).status).toBe(412);
    await ok(patch(id, { backupDuty: "provider", accessDuty: "vault", vaultReference: "Tresor: Notebook" }), 200);
    await ok(status(id, "received"), 200);
    expect((await one("SELECT status FROM configuration_item WHERE id = $1", [ci])).status).toBe("in_repair");
    const pdf = await tech.raw("GET", `${R}/repairs/${id}/intake.pdf`);
    expect([pdf.statusCode, pdf.headers["content-type"], pdf.rawPayload.subarray(0, 5).toString()]).toEqual([200, "application/pdf", "%PDF-"]);
    // dasselbe Gerät liegt nicht zweimal in der Werkstatt
    expect(await code(tech.call("POST", `${R}/repairs`, { partnerId: bakery, ciId: ci, deviceName: "" }))).toEqual([409, "REPAIR_ACTIVE"]);
    // Storno stellt den Gerätestatus wieder her
    expect((await status(id, "cancelled")).status).toBe(422);
    await ok(status(id, "cancelled", { note: "Kunde holt ab" }), 200);
    expect((await one("SELECT status FROM configuration_item WHERE id = $1", [ci])).status).toBe("active");
    expect(await code(patch(id, { internalNote: "x" }))).toEqual([409, "REPAIR_SETTLED"]);
  });
  test("Kennwörter werden abgelehnt, nirgends gespeichert und nicht wiederholt", async () => {
    const secret = "Winterzauber99";
    const res = await tech.call("POST", `${R}/repairs`, { partnerId: bakery, ...intake, symptom: `startet nicht, Passwort: ${secret}` });
    expect([res.status, res.body.error.details]).toMatchObject([422, [{ code: "SECRET_IN_TEXT", target: "symptom" }]]);
    expect(JSON.stringify(res.body)).not.toContain(secret);
    const id = await diagnosed();
    expect((await post(tech, `repairs/${id}/checks`, { items: [{ title: `PIN: ${secret}` }] })).status).toBe(422);
    expect((await one("SELECT count(*)::int AS n FROM audit_event WHERE changes::text LIKE $1", [`%${secret}%`])).n).toBe(0);
  });
  test("aus dem Ticket: Belegfluss und Rechte", async () => {
    const ticket = await one("SELECT id, partner_id FROM task WHERE title LIKE 'Kasse in der Filiale%'");
    const { id } = await ok(tech.call("POST", `${R}/repairs`, { partnerId: ticket.partner_id, taskId: ticket.id, ...intake }));
    const flow = await ok(nord.get(`${R}/document-flow/repair/${id}`), 200);
    expect(flow.nodes.map((n: Json) => n.type).sort()).toEqual(["repair", "ticket"]);
    // Der Kunde findet beides gegenseitig, aber nur mit Zugriff auf das Anliegen
    const buyer = ticket.partner_id === bakery ? mara : voss, other = buyer === mara ? voss : mara;
    expect((await ok(buyer.get(`${R}/portal/repairs/${id}`), 200)).ticket).toMatchObject({ id: ticket.id, title: expect.stringContaining("Kasse") });
    const linked = await ok(buyer.get(`${R}/portal/tickets/${ticket.id}/repairs`), 200);
    expect(linked.value).toMatchObject([{ id, status: "registered" }]);
    expect(Object.keys(linked.value[0])).not.toContain("internalNote");
    expect([(await other.get(`${R}/portal/tickets/${ticket.id}/repairs`)).status, (await tech.get(`${R}/portal/tickets/${ticket.id}/repairs`)).status]).toEqual([404, 403]);
    expect((await books.call("POST", `${R}/repairs`, { partnerId: bakery, ...intake })).status).toBe(403);
    expect((await books.get(`${R}/repairs/${id}`)).status).toBe(200);
  });
});

describe("Reparatur mit Voranschlag, Freigabe, Teilen, Qualitätsprüfung und Abrechnung", () => {
  test("ohne Voranschlag und Limit genügt der Auftrag: Teil entnehmen, reparieren, prüfen, abrechnen", async () => {
    const part = await product();
    await opening(part, "1");
    const id = await diagnosed();
    const line = await ok(post(tech, `repairs/${id}/parts`, { productId: part, quantity: "1" }));
    expect((await load(id)).approval).toMatchObject({ source: "order", limit: null, authorised: true, overBudget: false });
    await ok(status(id, "in_repair"), 200);
    await ok(post(tech, `repair-parts/${line.id}/issue`, { operationId: randomUUID(), quantity: "1", locationId: main }));
    await ok(patch(id, { workSummary: "Teil getauscht" }), 200);
    await ok(status(id, "quality"), 200); await ok(status(id, "ready"), 200);
    const done = await load(id);
    expect([done.status, done.outcome]).toEqual(["ready", "repaired"]);
    expect(Number(done.net)).toBeGreaterThan(0);
    expect(done.estimates).toEqual([]);
  });
  test("Hauptablauf vom Portal bis zum Fakturavorrat", async () => {
    const part = await product();
    await opening(part, "2");
    const id = await diagnosed();
    const planned = await ok(post(tech, `repairs/${id}/parts`, { productId: part, quantity: "1" }));
    expect([planned.reserved, planned.requested]).toEqual(["1.000", "0"]);
    const [line] = (await load(id)).parts;
    await estimate(id, [{ productId: work, quantity: "1", unitPrice: "92" }, { productId: part, quantity: "1", unitPrice: "80" }]);
    // Solange der Voranschlag auf Antwort wartet, bleibt das Teil im Regal und die Reparatur beginnt nicht
    expect(await code(post(tech, `repair-parts/${line.id}/issue`, { operationId: randomUUID(), quantity: "1", locationId: main }))).toEqual([409, "STATE_INVALID"]);
    expect(await code(status(id, "in_repair"))).toEqual([409, "REPAIR_NOT_AUTHORISED"]);

    // Kunde sieht und entscheidet genau die Fassung mit der Prüfsumme
    const seen = await ok(mara.get(`${R}/portal/repairs/${id}`), 200);
    expect(seen).toMatchObject({ status: "waiting_approval", waiting: true, estimate: { revision: 1, net: "172.00", tax: "32.68", gross: "204.68", decidable: true } });
    for (const hidden of ["internalNote", "costs", "vaultReference", "assigneeName", "margin"]) expect(seen).not.toHaveProperty(hidden);
    expect((await ok(mara.get(`${R}/portal/home`), 200)).waiting).toContainEqual(expect.objectContaining({ kind: "repair", id }));
    const body = { decision: "accept", name: "Mara Lindental", estimateId: seen.estimate.id, sha256: seen.estimate.sha256 };
    expect(await code(mara.call("POST", `${R}/portal/repairs/${id}/estimate-decision`, { ...body, sha256: "0".repeat(64) }))).toEqual([409, "ESTIMATE_OUTDATED"]);
    expect((await jonas.call("POST", `${R}/portal/repairs/${id}/estimate-decision`, body)).status).toBe(403);
    expect((await voss.call("POST", `${R}/portal/repairs/${id}/estimate-decision`, body)).status).toBe(404);
    // Zwei gleichzeitige Klicks ergeben eine Entscheidung
    const twice = await Promise.all([1, 2].map(() => mara.call("POST", `${R}/portal/repairs/${id}/estimate-decision`, body)));
    expect(twice.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await load(id)).status).toBe("in_repair"); // das Teil liegt bereit, es wartet niemand
    await sys.worker.drain();
    expect((await one("SELECT count(*)::int AS n FROM notification WHERE event = 'repair_decision' AND user_id = $1 AND data->>'route' = $2", [alex, `workshop/repairs/${id}`])).n).toBe(1);

    // Entnahme ist idempotent
    const operationId = randomUUID(), take = { operationId, quantity: "1", locationId: main };
    const [first, again] = [await ok(post(tech, `repair-parts/${line.id}/issue`, take)), await ok(post(tech, `repair-parts/${line.id}/issue`, take))];
    expect(again).toEqual(first);
    expect((await load(id)).parts[0]).toMatchObject({ issued: "1.000", reserved: "0.000", missing: "0.000" });
    await ok(post(tech, `repairs/${id}/labor`, { minutes: 45, description: "Netzteil getauscht" }));
    await ok(post(tech, `repairs/${id}/old-parts`, { partId: line.id, name: "Altes Netzteil", disposition: "supplier", returnDueOn: "2027-01-31", depositAmount: "15" }));
    await ok(patch(id, { workSummary: "Netzteil getauscht" }), 200);
    await ok(status(id, "quality"), 200);
    // Zurückstellen geht nur mit Begründung, Durchbuchen ohne jeden Prüfpunkt
    expect((await status(id, "in_repair")).status).toBe(422);
    await ok(status(id, "in_repair", { note: "Lüfter läuft unrund" }), 200);
    await ok(status(id, "quality"), 200);
    await ok(status(id, "ready"), 200);
    expect(await billed(id)).toEqual([{ name: "Werkstattarbeit", net: "92.00", status: "open", source: "repair_estimate_item", key: "g0" }, { name: expect.stringContaining("Ersatzteil"), net: "80.00", status: "open", source: "repair_part", key: "g0" }]);

    // Nach der Freigabe ruht der Inhalt; Wiederöffnen storniert und rechnet neu ab
    expect(await code(post(tech, `repairs/${id}/labor`, { minutes: 5 }))).toEqual([409, "REPAIR_SETTLED"]);
    expect(await code(patch(id, { diagnosis: "anders" }))).toEqual([409, "REPAIR_SETTLED"]);
    expect((await status(id, "in_repair")).status).toBe(422);
    await ok(status(id, "in_repair", { note: "Lüfter vergessen" }), 200);
    expect((await billed(id)).map((b) => b.status)).toEqual(["cancelled", "cancelled"]);
    await ok(status(id, "quality"), 200);
    await ok(status(id, "ready"), 200);
    expect((await billed(id)).filter((b) => b.status === "open").map((b) => [b.net, b.key])).toEqual([["92.00", "g1"], ["80.00", "g1"]]);

    // Übergabe mit Unterschrift, danach Abschluss erst ohne offene Altteile
    expect(await code(status(id, "handed_over"))).toEqual([409, "TRANSITION_INVALID"]);
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    expect((await post(tech, `repairs/${id}/handover`, { way: "pickup", name: "Mara", handedOverAt: new Date().toISOString() })).status).toBe(422);
    await ok(post(tech, `repairs/${id}/handover`, { way: "pickup", name: "Mara Lindental", handedOverAt: new Date().toISOString(), signature: png }), 200);
    expect((await mara.raw("GET", `${R}/portal/repairs/${id}/report.pdf`)).statusCode).toBe(200);
    expect((await voss.get(`${R}/portal/repairs/${id}/report.pdf`)).status).toBe(404);
    expect(await code(status(id, "closed"))).toEqual([409, "REPAIR_OLD_PART_OPEN"]);
    const [old] = (await load(id)).oldParts;
    await ok(post(tech, `repair-old-parts/${old.id}/settle`, { note: "zurückgesendet" }), 200);
    await ok(status(id, "closed"), 200);
    const full = await load(id, nord);
    expect(full).toMatchObject({ status: "closed", outcome: "repaired", progress: 100, net: "172.00", costs: { labor: "34.50", parts: "50.00", total: "84.50" } });
    expect(await load(id)).not.toHaveProperty("costs"); // Technik sieht keine Kosten
  });

  test("Garantie: freie Positionen ohne Artikel, immer mit Preis 0; sonst bleibt der Artikel Pflicht", async () => {
    const id = await diagnosed({ billing: "warranty" }), url = `${R}/repairs/${id}`, free = { label: "Kleinteile und Reinigung", unit: "Satz", quantity: "2", unitPrice: "0" };
    expect((await ok(tech.get(`${url}/estimate-draft`), 200)).free).toBe(true);
    expect((await ok(tech.get(`${url}/estimate-products/${flatRate}`), 200)).unitPrice).toBe("0");
    const save = (items: object[], version: number) => tech.call("PUT", `${url}/estimate-draft`, { items }, { "if-match": `W/"${version}"` });
    expect((await save([{ ...free, unitPrice: "5" }], 0)).body.error).toMatchObject({ details: [{ target: "items/0/unitPrice", code: "ESTIMATE_FREE_PRICE" }] });
    expect((await save([{ quantity: "1", unitPrice: "0" }], 0)).status).toBe(422);
    await ok(save([free], 0), 200);
    expect((await ok(tech.get(`${url}/estimate-draft`), 200)).items).toMatchObject([{ productId: null, label: "Kleinteile und Reinigung", unit: "Satz", quantity: "2.000" }]);
    expect((await tech.call("POST", `${url}/estimates`, { items: [{ ...free, unitPrice: "1" }] }, any)).status).toBe(422);
    expect((await tech.call("POST", `${url}/estimates`, { items: [{ ...free, label: " " }] }, any)).status).toBe(422);
    await estimate(id, [free, { productId: flatRate, quantity: "1", unitPrice: "0" }]);
    const o = await load(id);
    expect(o.estimates[0]).toMatchObject({ net: "0.00", items: [{ productId: null, name: "Kleinteile und Reinigung", unit: "Satz" }, { productId: flatRate }] });
    expect(o.costLines).toEqual([]);
    await expect(sys.owner.query("INSERT INTO repair_estimate_item (tenant_id, estimate_id, position, kind, name, quantity, unit, unit_price, net_amount) SELECT tenant_id, id, 9, 'charge', 'x', 1, 'Stk', 1, 1 FROM repair_estimate WHERE id = $1", [o.estimates[0].id])).rejects.toMatchObject({ code: "23514" });
    // Zahlt der Kunde, bleibt der Artikel Pflicht
    const paid = await diagnosed();
    expect((await tech.call("POST", `${R}/repairs/${paid}/estimates`, { items: [free] }, any)).body.error).toMatchObject({ details: [{ target: "items/0/name", code: "ESTIMATE_PRODUCT_REQUIRED" }] });
  });
  test("Mehrkosten verlangen eine neue Freigabe; Fassungen sind unveränderlich", async () => {
    const id = await diagnosed({ budgetLimit: "100" });
    await ok(status(id, "in_repair"), 200); // das Limit aus der Annahme genügt
    await ok(post(tech, `repairs/${id}/charges`, { kind: "external", name: "Gehäuse lackieren", amount: "150.00", costAmount: "90" }));
    await ok(patch(id, { workSummary: "x" }), 200);
    expect(await code(status(id, "quality"))).toEqual([409, "REPAIR_BUDGET"]);
    expect((await load(id)).approval).toMatchObject({ limit: "100.00", total: "150.00", overBudget: true });
    await estimate(id, [{ productId: flatRate, description: "Lackieren", quantity: "1", unitPrice: "150" }]);
    await estimate(id, [{ productId: flatRate, description: "Lackieren und Versand", quantity: "1", unitPrice: "160" }]);
    const { estimates } = await load(id);
    expect(estimates.map((e: Json) => [e.revision, e.status])).toEqual([[2, "sent"], [1, "superseded"]]);
    expect(await code(tech.call("POST", `${R}/repair-estimates/${estimates[1].id}/decision`, { decision: "accept", name: "M", channel: "phone", sha256: estimates[1].sha256 }))).toEqual([409, "ESTIMATE_FINAL"]);
    await ok(tech.call("POST", `${R}/repair-estimates/${estimates[0].id}/decision`, { decision: "accept", name: "Mara Lindental", channel: "phone", sha256: estimates[0].sha256 }), 200);
    expect((await load(id)).status).toBe("in_repair");
    await ok(status(id, "quality"), 200);
    await expect(sys.owner.query("UPDATE repair_estimate SET net_total = 1 WHERE id = $1", [estimates[0].id])).rejects.toMatchObject({ code: "NX172" });
    await expect(sys.owner.query("UPDATE repair_estimate_decision SET name = 'x'")).rejects.toThrow(/append-only/);
  });

  test("Ablehnung im Portal führt zurück zur Diagnose; berechnet wird nur die Diagnosepauschale", async () => {
    const id = await diagnosed();
    await ok(post(tech, `repairs/${id}/labor`, { minutes: 60 }));
    await estimate(id, [{ productId: flatRate, quantity: "1", unitPrice: "500" }]);
    const { estimate: e } = await ok(mara.get(`${R}/portal/repairs/${id}`), 200);
    await ok(mara.call("POST", `${R}/portal/repairs/${id}/estimate-decision`, { decision: "reject", name: "Mara", note: "zu teuer", estimateId: e.id, sha256: e.sha256 }), 200);
    expect((await load(id)).status).toBe("diagnosis");
    expect(await code(status(id, "ready"))).toEqual([409, "REPAIR_OUTCOME_REQUIRED"]);
    await ok(status(id, "ready", { outcome: "declined", note: "Kunde lehnt ab" }), 200);
    expect((await billed(id)).map((b) => [b.name, b.net])).toEqual([["Diagnosepauschale", "39.00"]]);
  });

  test("Pauschale deckt Arbeit und Teile; Vertrag, Garantie und Kulanz sind kostenfrei", async () => {
    const part = await product();
    await opening(part, "5");
    for (const [terms, expected] of [[{ billing: "flat", flatPrice: "120" }, [["Reparaturpauschale", "120.00"]]], [{ billing: "warranty" }, []], [{ billing: "goodwill", billingReason: "Stammkunde" }, []]] as const) {
      const id = await diagnosed({ ...terms, ...("flatPrice" in terms ? { budgetLimit: "120" } : {}) });
      const { id: partId } = await ok(post(tech, `repairs/${id}/parts`, { productId: part, quantity: "1" }));
      await issue({ id: partId, quantity: "1" });
      await ok(status(id, "in_repair"), 200);
      await ok(post(tech, `repairs/${id}/labor`, { minutes: 30 }));
      await ok(patch(id, { workSummary: "x" }), 200);
      await ok(status(id, "quality"), 200);
      await quality(id);
      await ok(status(id, "ready"), 200);
      expect((await billed(id)).map((b) => [b.name, b.net])).toEqual(expected);
    }
    expect(await code(tech.call("POST", `${R}/repairs`, { partnerId: bakery, ...intake, billing: "goodwill" }))).toEqual([422, "VALIDATION"]);
  });

  test("Rechnung aus der Reparatur: Entwurf aus offenen Positionen, beide zeigen aufeinander", async () => {
    const id = await diagnosed({ billing: "flat", flatPrice: "120.00", budgetLimit: "500" });
    await ok(status(id, "in_repair"), 200);
    await ok(patch(id, { workSummary: "Lüfter getauscht" }), 200);
    await ok(status(id, "quality"), 200);
    await quality(id);
    await ok(status(id, "ready"), 200);
    const o = await load(id, nord), open = o.billables.filter((b: Json) => b.status === "open");
    expect(open.map((b: Json) => [b.net, b.invoiceId])).toEqual([["120.00", null]]);
    expect((await load(id)).billables?.[0] ?? {}).not.toHaveProperty("invoiceId"); // Technik sieht keine Rechnungen
    const invoice = await ok(nord.call("POST", `${R}/invoices`, { partnerId: o.partnerId, billableItemIds: open.map((b: Json) => b.id), title: "Reparatur", reference: { type: "repair", id, label: o.number } }));
    expect((await load(id, nord)).billables).toMatchObject([{ status: "drafted", invoiceId: invoice.id, invoiceNumber: null }]);
    const flow = (await nord.get(`${R}/document-flow/repair/${id}`)).body;
    expect(flow.nodes.filter((n: Json) => n.type === "invoice").map((n: Json) => [n.id, n.status])).toEqual([[invoice.id, "draft"]]);
    expect(flow.edges).toHaveLength(1);
  });
  test("Zeiten aus der Zeiterfassung werden nicht doppelt berechnet", async () => {
    const order = await one("SELECT id, partner_id FROM service_order WHERE title LIKE 'Bondrucker%'"), type = await one("SELECT id FROM activity_type WHERE tenant_id = $1 AND billable LIMIT 1", [tenant]);
    const entry = await one("INSERT INTO time_entry (tenant_id, user_id, partner_id, order_id, activity_type_id, billable, status, source, day, work_seconds, billable_minutes) VALUES ($1,$2,$3,$4,$5,true,'released','manual',(now() AT TIME ZONE 'Europe/Berlin')::date,3600,60) RETURNING id", [tenant, alex, order.partner_id, order.id, type.id]);
    const id = await diagnosed({ budgetLimit: "0" });
    await ok(post(tech, `repairs/${id}/labor`, { timeEntryId: entry.id }));
    expect((await load(id)).net).toBe("0.00");
    const other = await diagnosed();
    expect(await code(post(tech, `repairs/${other}/labor`, { timeEntryId: entry.id }))).toEqual([409, "DUPLICATE"]);
  });
});

describe("Aufwand über dem angenommenen Voranschlag", () => {
  const accepted = async (id: string) => {
    const e = (await load(id)).estimates[0];
    await ok(post(tech, `repair-estimates/${e.id}/decision`, { decision: "accept", name: "Mara Lindental", sha256: e.sha256, channel: "phone" }), 200);
  };
  const notices = async (id: string) => (await all("SELECT user_id, data FROM notification WHERE event = 'estimate_overrun' AND data->>'route' = $1", [`workshop/repairs/${id}`]));
  const inform = (id: string, body: object = {}, who = tech, headers: Record<string, string> = any) => who.call("POST", `${R}/repairs/${id}/estimate-overrun/informed`, body, headers);

  test("warnt einmal über der Schwelle, schweigt nach „Kunde informiert“ und meldet sich bei erneutem Anstieg", async () => {
    const id = await diagnosed();
    expect((await load(id)).overrun).toBeNull();
    await estimate(id, [{ productId: flatRate, quantity: "1", unitPrice: "100" }]);
    await accepted(id);
    expect((await load(id)).overrun).toMatchObject({ accepted: "100.00", current: "100.00", excess: "0.00", threshold: 15, warn: false, informed: null });
    expect(await code(inform(id))).toEqual([409, "ESTIMATE_NOT_OVER"]);
    const charge = (amount: string) => ok(post(tech, `repairs/${id}/charges`, { kind: "shipping", name: "Versand", amount }));
    await charge("15");
    expect((await load(id)).overrun).toMatchObject({ current: "115.00", percent: "15", warn: false });
    await sys.worker.drain();
    expect(await notices(id)).toEqual([]);

    await charge("5.50");
    expect((await load(id)).overrun).toMatchObject({ current: "120.50", excess: "20.50", percent: "20", warn: true });
    await sys.worker.drain();
    await charge("1");
    await sys.worker.drain();
    const first = await notices(id);
    expect(first).toEqual([{ user_id: alex, data: { number: expect.stringMatching(/^70/), title: "Notebook", percent: "20", route: `workshop/repairs/${id}` } }]);

    // Rechte, Stand und Mandant
    expect([(await mara.call("POST", `${R}/repairs/${id}/estimate-overrun/informed`, {}, any)).status, (await inform(id, {}, sued)).status, (await inform(id, {}, tech, {})).status, (await inform(id, {}, tech, { "if-match": 'W/"1"' })).status]).toEqual([403, 404, 428, 412]);
    await ok(inform(id, { note: "Telefonat, einverstanden" }), 200);
    const now = await load(id);
    expect(now.overrun).toMatchObject({ warn: false, current: "121.50", informed: { net: "121.50", note: "Telefonat, einverstanden", by: expect.stringMatching(/\S/), at: expect.any(String) } });
    // Der Verlauf nennt den Schritt ohne Betrag: Er geht auch auf die Geräte der Techniker
    expect(now.events.find((e: Json) => e.note.startsWith("Kunde über"))).toMatchObject({ kind: "estimate", note: "Kunde über den Mehraufwand informiert" });
    await charge("15");
    await sys.worker.drain();
    expect([(await load(id)).overrun.warn, (await notices(id)).length]).toEqual([false, 1]);
    await charge("0.01");
    await sys.worker.drain();
    expect([(await load(id)).overrun.warn, (await notices(id)).length]).toEqual([true, 2]);

    // Der Nachweis bleibt, wie er ist; im Portal steht nichts davon
    await expect(sys.owner.query("UPDATE estimate_overrun SET note = 'x' WHERE informed_at IS NOT NULL")).rejects.toThrow(/append-only/);
    const seen = JSON.stringify(await ok(mara.get(`${R}/portal/repairs/${id}`), 200));
    for (const hidden of ["overrun", "121.50", "136.51", "Mehraufwand"]) expect(seen).not.toContain(hidden);
    expect((await one("SELECT count(*)::int AS n FROM mail_outbound WHERE body ILIKE '%Mehraufwand%'")).n).toBe(0);
  });

  test("gesondert berechnete Zeiten zählen mit, auch bei zurückgenommener Freigabe; die Schwelle stellt der Betrieb ein", async () => {
    const order = await one("SELECT id, partner_id FROM service_order WHERE title LIKE 'Bondrucker%'"), type = await one("SELECT id FROM activity_type WHERE tenant_id = $1 AND name = 'Installation'", [tenant]);
    const entry = await one("INSERT INTO time_entry (tenant_id, user_id, partner_id, order_id, activity_type_id, billable, status, source, day, work_seconds) VALUES ($1,$2,$3,$4,$5,true,'recorded','manual',(now() AT TIME ZONE 'Europe/Berlin')::date,3600) RETURNING id", [tenant, alex, order.partner_id, order.id, type.id]);
    const id = await diagnosed();
    await estimate(id, [{ productId: flatRate, quantity: "1", unitPrice: "80" }]);
    await accepted(id);
    await ok(patch(id, { estimateBilling: "effort" }), 200);
    const decide = (decision: string) => ok(nord.call("POST", `${R}/time-entries/${entry.id}/decision`, { decision, note: "Prüfung" }, any), 204);
    await decide("release");
    await ok(post(tech, `repairs/${id}/labor`, { timeEntryId: entry.id }));
    const billedNet = (await one("SELECT sum(net_amount)::text AS n FROM billable_item WHERE source_type = 'time_entry' AND source_id = $1 AND status <> 'cancelled'", [entry.id])).n;
    expect(Number(billedNet)).toBeGreaterThan(80);
    expect((await load(id)).overrun.current).toBe(billedNet);
    await decide("withdraw");
    expect((await load(id)).overrun.current).toBe(billedNet);

    const own = await ok(nord.get(`${R}/tenant`), 200), set = (estimateOverrunPercent: unknown, who = nord, version = own.version) => who.call("PATCH", `${R}/tenant`, { version, estimateOverrunPercent });
    expect(own.estimateOverrunPercent).toBe(15);
    expect([(await set(0)).status, (await set(101)).status, (await set(50, tech)).status]).toEqual([400, 400, 403]);
    const saved = await ok(set(100), 200);
    expect((await load(id)).overrun).toMatchObject({ threshold: 100, warn: false });
    await ok(set(15, nord, saved.version), 200);
  });
});

describe("Reparatur in der Abrechnung", () => {
  const refs = { customerOrderNo: "PO-4711", customerUser: "Mara Lindental", customerCostCenter: "KST 400" };
  const finished = async (more: object = {}) => {
    const id = await diagnosed(more);
    await estimate(id, [{ productId: work, quantity: "2", unitPrice: "90" }]);
    const e = (await load(id)).estimates[0];
    await ok(post(tech, `repair-estimates/${e.id}/decision`, { decision: "accept", name: "Mara Lindental", sha256: e.sha256, channel: "phone" }), 200);
    await ok(patch(id, { workSummary: "Erledigt" }), 200);
    if ((await load(id)).status !== "in_repair") await ok(status(id, "in_repair"), 200);
    await ok(status(id, "quality"), 200);
    await ok(status(id, "ready"), 200);
    return id;
  };
  const group = async (id: string) => (await ok(books.get(`${R}/finance/billables?referenceId=${id}`), 200)).value[0];

  test("steht nach der Endprüfung von selbst im Vorrat, mit den zugesagten Leistungen und den Angaben des Kunden", async () => {
    const id = await finished({ serialNumber: "SN-8812" }), number = (await load(id)).number;
    // Die Bestellnummer kommt oft erst nach der Arbeit
    await ok(patch(id, refs), 200);
    const g = await group(id);
    expect(g).toMatchObject({ referenceLabel: number, openNet: "180.00", customerRefs: { orderNo: "PO-4711", user: "Mara Lindental", costCenter: "KST 400" } });
    const inv = await ok(books.call("POST", `${R}/invoices`, { partnerId: g.partnerId, billableItemIds: g.items.map((x: Json) => x.id) }));
    expect(inv).toMatchObject({ orderReference: "PO-4711", customerUser: "Mara Lindental", customerCostCenter: "KST 400", reference: { type: "repair", id, label: number } });
    expect(inv.items[0].description).toBe(`Reparatur ${number}, Notebook, Seriennummer SN-8812`);
    const issued = await ok(books.call("POST", `${R}/invoices/${inv.id}/issue`, undefined, { "if-match": `W/"${inv.version}"` }), 200);
    const xml = (await books.raw("GET", `${R}/invoices/${issued.id}/xml`)).body;
    for (const part of ["<ram:IssuerAssignedID>PO-4711</ram:IssuerAssignedID>", "<ram:ReceivableSpecifiedTradeAccountingAccount><ram:ID>KST 400</ram:ID>", "Anwender: Mara Lindental"]) expect(xml.replace(/>\s+</g, "><")).toContain(part);
    expect((await ok(books.get(`${R}/finance/seals`), 200)).ok).toBe(true);
  });

  test("Sammelrechnung: Gemeinsames steht im Kopf, Abweichendes bei der Reparatur", async () => {
    const a = await finished({ ...refs }), b = await finished({ ...refs, customerOrderNo: "PO-4712" }), groups = [await group(a), await group(b)];
    const inv = await ok(books.call("POST", `${R}/invoices`, { partnerId: groups[0].partnerId, billableItemIds: groups.flatMap((g) => g.items.map((x: Json) => x.id)) }));
    expect(inv).toMatchObject({ orderReference: "", customerUser: "Mara Lindental", customerCostCenter: "KST 400" });
    expect(inv.items.map((x: Json) => x.description.split("\n")[1])).toEqual(["Ihre Bestellung: PO-4711", "Ihre Bestellung: PO-4712"]);
  });

  test("Weiterführung: vereinbarte Leistungen gelten, Zeit zählt dagegen, Mehrzeit warnt und wird nur auf Wunsch berechnet", async () => {
    const id = await diagnosed(), hours = [{ productId: work, quantity: "2", unitPrice: "90" }];
    await ok(post(tech, `repairs/${id}/charges`, { kind: "external", name: "Vorprüfung", amount: "20" }));
    await estimate(id, hours);
    const e = (await load(id)).estimates[0];
    await ok(post(tech, `repair-estimates/${e.id}/decision`, { decision: "accept", name: "Mara Lindental", sha256: e.sha256, channel: "phone" }), 200);
    const book = (minutes: number) => ok(post(tech, `repairs/${id}/labor`, { minutes, description: "Getauscht" }));
    expect(await book(30)).toMatchObject({ time: { planned: 120, booked: 30, excess: 0 } });
    // Was schon vor dem Voranschlag erfasst war, steckt in ihm; Späteres kommt hinzu
    expect(await load(id)).toMatchObject({ net: "180.00", costLines: [{ kind: "agreed", net: "180.00" }], estimateState: { mode: "agreed", plannedMinutes: 120, bookedMinutes: 30, excessMinutes: 0, agreed: "180.00", current: "180.00" } });
    await ok(post(tech, `repairs/${id}/charges`, { kind: "shipping", name: "Versand", amount: "9" }));
    expect(await book(150)).toMatchObject({ time: { planned: 120, booked: 180, excess: 60 } });
    expect(await load(id)).toMatchObject({ net: "189.00", estimateState: { excessMinutes: 60, rows: [{ kind: "work", agreed: "180.00", current: "180.00", over: false }, { kind: "other", agreed: "0.00", current: "9.00", over: true }] } });
    // Ein Hinweis je Voranschlag, nicht je Buchung
    await sys.worker.drain(); await book(15); await sys.worker.drain();
    const told = await all("SELECT data FROM notification WHERE event = 'estimate_overrun' AND data->>'route' = $1 AND data ? 'minutes'", [`workshop/repairs/${id}`]);
    expect(told.map((n) => n.data.minutes)).toEqual([60]);

    expect((await patch(id, { estimateBilling: "irgendwie" })).status).toBe(400);
    await ok(patch(id, { estimateBilling: "agreed_plus" }), 200);
    const plus = await load(id);
    expect(plus.costLines).toMatchObject([{ kind: "agreed", net: "180.00" }, { kind: "labor", name: "Werkstattarbeit über dem Voranschlag", quantity: "1.000" }, { kind: "labor", quantity: "0.250" }, { kind: "charge", net: "9.00" }]);
    expect(Number(plus.net)).toBeGreaterThan(189);
    // Mehr als zugesagt verlangt vor der Endprüfung eine neue Freigabe; wie angenommen geht es weiter
    await ok(patch(id, { workSummary: "Getauscht", estimateBilling: "agreed" }), 200);
    const [shipping] = (await load(id)).charges.filter((x: Json) => x.name === "Versand");
    await ok(tech.call("DELETE", `${R}/repair-charges/${shipping.id}`, undefined, any), 204);
    if ((await load(id)).status !== "in_repair") await ok(status(id, "in_repair"), 200);
    await ok(status(id, "quality"), 200); await ok(status(id, "ready"), 200);
    expect((await billed(id)).map((b) => [b.net, b.source])).toEqual([["180.00", "repair_estimate_item"]]);
  });
  test("Zeiten aus der Zeiterfassung werden neben dem Voranschlag nicht noch einmal berechnet", async () => {
    const order = await one("SELECT id, partner_id FROM service_order WHERE title LIKE 'Bondrucker%'"), type = await one("SELECT id FROM activity_type WHERE tenant_id = $1 AND name = 'Installation'", [tenant]);
    const entry = await one("INSERT INTO time_entry (tenant_id, user_id, partner_id, order_id, activity_type_id, billable, status, source, day, work_seconds) VALUES ($1,$2,$3,$4,$5,true,'recorded','manual',(now() AT TIME ZONE 'Europe/Berlin')::date,1800) RETURNING id", [tenant, alex, order.partner_id, order.id, type.id]);
    await ok(nord.call("POST", `${R}/time-entries/${entry.id}/decision`, { decision: "release" }, any), 204);
    const open = async () => (await one("SELECT coalesce(sum(net_amount), 0)::text AS n FROM billable_item WHERE source_type = 'time_entry' AND source_id = $1 AND status <> 'cancelled'", [entry.id])).n;
    expect(Number(await open())).toBeGreaterThan(0);
    const id = await finished();
    await ok(status(id, "in_repair", { note: "Nacharbeit" }), 200);
    await ok(post(tech, `repairs/${id}/labor`, { timeEntryId: entry.id }));
    expect((await load(id)).net).toBe("180.00");
    await ok(status(id, "quality"), 200); await ok(status(id, "ready"), 200);
    expect(Number(await open())).toBe(0);
    expect((await group(id)).openNet).toBe("180.00");
  });
  test("auf Wunsch nach gebuchter Zeit: erfasste Arbeitszeit geht den zugesagten Leistungen vor", async () => {
    const id = await diagnosed();
    await estimate(id, [{ productId: work, quantity: "2", unitPrice: "90" }]);
    const e = (await load(id)).estimates[0];
    await ok(post(tech, `repair-estimates/${e.id}/decision`, { decision: "accept", name: "Mara Lindental", sha256: e.sha256, channel: "phone" }), 200);
    expect((await load(id)).net).toBe("180.00");
    await ok(patch(id, { estimateBilling: "effort" }), 200);
    await ok(post(tech, `repairs/${id}/labor`, { minutes: 30, description: "Getauscht" }));
    expect((await load(id)).costLines).toMatchObject([{ kind: "labor", quantity: "0.500" }]);
  });
});

describe("Teile und Geräte", () => {
  test("bestellte Teile: Teilmengen gehen der Reihe nach an die Reparaturen, Storno nimmt sie zurück", async () => {
    const part = await product("serial"), first = await diagnosed(), second = await diagnosed();
    const [a, b] = [await ok(post(tech, `repairs/${first}/parts`, { productId: part, quantity: "2" })), await ok(post(tech, `repairs/${second}/parts`, { productId: part, quantity: "1" }))];
    const needs = await ok(nord.get(`${R}/purchase/needs?kind=repair&id=${first}`), 200);
    expect(needs.value).toMatchObject([{ productId: part, quantity: "2.000", salesItemId: null }]);
    expect(needs.value[0].requestIds).toHaveLength(1);
    expect((await tech.get(`${R}/purchase/needs?kind=repair&id=${first}`)).status).toBe(403);
    const ids = (await all("SELECT id FROM purchase_request WHERE product_id = $1 ORDER BY created_at", [part])).map((r: Json) => r.id);
    const { orders: [{ id: po }] } = await ok(nord.call("POST", `${R}/purchase/requests/order`, { operationId: randomUUID(), ids, supplierId: supplier }));
    for (const step of ["submit", "order"]) await ok(post(nord, `purchase/orders/${po}/${step}`), 200);
    const order = await ok(nord.get(`${R}/purchase/orders/${po}`), 200), [item] = order.items, numbers = [(await load(first)).number, (await load(second)).number];
    expect(item.quantity).toBe("3.000");
    expect(item.references.map((x: Json) => [x.kind, x.number])).toEqual(numbers.map((n) => ["repair", n]));
    expect((await ok(nord.get(`${O}/PurchaseOrders?$filter=ID eq ${po}`), 200)).value[0].Reference).toBe(numbers.join(", "));
    // Die Bestellung kennt ihre auslösenden Reparaturen, der Artikel seine offenen Vorgänge
    const linked = async (type: string, key: string, who = nord) => (await ok(who.get(`${R}/document-flow/${type}/${key}`), 200)).nodes.map((n: Json) => [n.depth, n.type, n.number]);
    expect(await linked("purchase_order", po)).toEqual(expect.arrayContaining(numbers.map((n) => [-1, "repair", n])));
    expect((await linked("product", part)).slice(1)).toEqual(expect.arrayContaining([[1, "purchase_order", order.number], ...numbers.map((n) => [1, "repair", n])]));
    // Ohne Einkaufsrecht bleibt die Bestellung am Artikel verdeckt
    expect((await linked("product", part, tech)).find((n: unknown[]) => n[1] === "purchase_order")).toEqual([1, "purchase_order", ""]);
    const receive = (serials: string[]) => ok(nord.call("POST", `${R}/purchase/orders/${po}/receipts`, { operationId: randomUUID(), items: [{ orderItemId: item.id, quantity: String(serials.length), locationId: main, serials }] }));
    const state = async () => [(await load(first)).parts[0], (await load(second)).parts[0]].map((x: Json) => [x.reserved, x.missing]);
    await receive(["ET-1"]);
    expect(await state()).toEqual([["1.000", "1.000"], ["0.000", "1.000"]]);
    expect((await load(first)).parts[0].orders).toMatchObject([{ id: po, open: "2.000", status: "ordered" }]);
    const rest = await receive(["ET-2", "ET-3"]);
    expect(await state()).toEqual([["2.000", "0.000"], ["1.000", "0.000"]]);
    expect((await load(second)).parts[0].orders).toEqual([]);
    await ok(nord.call("POST", `${R}/purchase/receipts/${rest.id}/reverse`, { operationId: randomUUID(), reason: "Falsch gebucht" }));
    expect((await one("SELECT sum(quantity)::text AS n FROM stock_balance WHERE product_id = $1 AND state = 'available'", [part])).n).toBe("1.000");
    expect((await state())[1]).toEqual(["0.000", "1.000"]);
    expect([a.requested, b.requested]).toEqual(["2.000", "1.000"]);
  });

  test("Teile des Voranschlags: verwendet per Klick, nicht verwendet mit Begründung ins Ersatzteillager und nicht auf die Rechnung", async () => {
    const [used, spare, none] = [await product(), await product(), await product()];
    await opening(used, "1"); await opening(spare, "2");
    const id = await diagnosed();
    await estimate(id, [[used, "1"], [spare, "2"], [none, "1"]].map(([productId, quantity]) => ({ productId, quantity, unitPrice: "40" })));
    const sent = (await load(id)).estimates[0];
    const part = async (productId: string) => (await load(id)).parts.find((x: Json) => x.productId === productId);
    const use = async (productId: string, more: object = {}) => post(tech, `repair-parts/${(await part(productId)).id}/use`, { operationId: randomUUID(), ...more });
    const drop = async (productId: string, more: object = {}) => post(tech, `repair-parts/${(await part(productId)).id}/unused`, { operationId: randomUUID(), reason: "Fehler lag am Kabel, Teil war nicht nötig", ...more });
    await ok(tech.call("POST", `${R}/repair-estimates/${sent.id}/decision`, { decision: "accept", name: "Mara Linden", channel: "phone", sha256: sent.sha256 }), 200);

    const operationId = randomUUID(), first = await ok(use(used, { operationId }));
    expect(first.quantity).toMatch(/^1/);
    expect(await ok(use(used, { operationId }))).toEqual(first);
    expect(await part(used)).toMatchObject({ quantity: "1.000", issued: "1.000", unused: "0.000" });
    expect(await code(use(used))).toEqual([409, "PART_DONE"]);
    expect(await code(use(none))).toEqual([409, "PARTS_NOT_READY"]);

    // Ohne ausführliche Begründung geht nichts zurück
    expect((await drop(spare, { reason: "unnötig" })).body.error.details).toMatchObject([{ target: "reason", code: "REASON_TOO_SHORT" }]);
    // Ein Stück verwendet und eines nicht: Das zweite wandert ins neu angelegte Ersatzteillager
    await ok(use(spare, { quantity: "1" }));
    const gone = await ok(drop(spare));
    expect(gone).toMatchObject({ quantity: "1.000", location: "ERSATZTEILE · Ersatzteillager", onOrder: false });
    const at = (productId: string) => all("SELECT l.name, b.state, b.quantity::text AS quantity FROM stock_balance b JOIN stock_location l ON l.id = b.location_id WHERE b.product_id = $1 AND b.quantity > 0", [productId]);
    expect(await at(spare)).toEqual([{ name: "Ersatzteillager", state: "available", quantity: "1.000" }]);
    expect(await part(spare)).toMatchObject({ quantity: "1.000", issued: "1.000", reserved: "0.000", unused: "1.000", unusedReason: "Fehler lag am Kabel, Teil war nicht nötig" });
    // Was noch nicht da ist, wird nicht mehr bestellt
    expect(await ok(drop(none))).toMatchObject({ location: null });
    expect(await one("SELECT status FROM purchase_request WHERE repair_order_id = $1 AND product_id = $2", [id, none])).toEqual({ status: "cancelled" });
    expect((await load(id)).open.material).toBe(0);
    // Auch ein schon entnommenes Teil lässt sich noch zurückgeben
    await ok(drop(used));
    expect(await at(used)).toEqual([{ name: "Ersatzteillager", state: "available", quantity: "1.000" }]);

    await ok(patch(id, { workSummary: "Kabel getauscht" }), 200);
    await ok(status(id, "quality"), 200); await ok(status(id, "ready"), 200);
    expect((await billed(id)).filter((x) => x.source === "repair_part")).toEqual([{ name: expect.any(String), net: "40.00", status: "open", source: "repair_part", key: "g0" }]);
    expect((await load(id)).events.filter((e: Json) => e.note.startsWith("Nicht verwendet")).length).toBe(3);
    // Das Kundenportal erfährt weder Lager noch Begründung
    expect(JSON.stringify(await ok(mara.get(`${R}/portal/repairs/${id}`), 200))).not.toMatch(/Ersatzteillager|Fehler lag am Kabel/);
  });

  test("Einzelstücke: das zurückgelegte Exemplar wird verwendet, ein nicht verwendetes kommt mit seiner Nummer zurück; später doch gebraucht", async () => {
    const part = await product("serial");
    await opening(part, "2", { serials: ["VW-1", "VW-2"] });
    const id = await diagnosed({ billing: "warranty" }), { id: line } = await ok(post(tech, `repairs/${id}/parts`, { productId: part, quantity: "2" }));
    const done = await ok(post(tech, `repair-parts/${line}/use`, { operationId: randomUUID() }));
    expect(done.serials.sort()).toEqual(["VW-1", "VW-2"]);
    const drop = (more: object) => post(tech, `repair-parts/${line}/unused`, { operationId: randomUUID(), reason: "Zweites Modul doch nicht nötig", quantity: "1", ...more });
    expect((await drop({})).status).toBe(422);
    await ok(drop({ serials: ["VW-2"] }));
    expect(await one("SELECT s.state, l.name FROM stock_serial s JOIN stock_location l ON l.id = s.location_id WHERE s.number = 'VW-2'")).toEqual({ state: "available", name: "Ersatzteillager" });
    await ok(drop({}));
    expect((await load(id)).parts[0]).toMatchObject({ quantity: "0.000", unused: "2.000", issued: "0.000" });
    expect(await code(tech.call("DELETE", `${R}/repair-parts/${line}`, undefined, any))).toEqual([409, "REPAIR_MATERIAL_ISSUED"]);
    // Doch gebraucht: dieselbe Zeile gilt wieder, der Bestand kommt aus dem Ersatzteillager
    expect(await ok(post(tech, `repairs/${id}/parts`, { productId: part, quantity: "1" }))).toMatchObject({ id: line });
    expect((await load(id)).parts[0]).toMatchObject({ quantity: "1.000", reserved: "1.000", unused: "0.000", unusedReason: "" });
    // Der Ort ist in den Einstellungen gemerkt und wählbar
    const settings = await ok(nord.get(`${R}/repair-settings`), 200);
    expect(settings.spareLocationId).toBeTruthy();
    expect((await nord.call("PATCH", `${R}/repair-settings`, { spareLocationId: randomUUID() }, any)).status).toBe(422);
  });

  test("Fehlbestand wird bestellt; Entnahme aus dem Technikerlager, Rückgabe des unbenutzten Teils", async () => {
    const part = await product();
    await opening(part, "2", { toLocationId: van });
    const id = await diagnosed({ billing: "warranty" });
    const planned = await ok(post(tech, `repairs/${id}/parts`, { productId: part, quantity: "3" }));
    expect([planned.reserved, planned.requested]).toEqual(["2.000", "1.000"]);
    expect(await one("SELECT quantity::text, source, status FROM purchase_request WHERE repair_order_id = $1", [id])).toEqual({ quantity: "1.000", source: "repair", status: "open" });
    // erneutes Decken bestellt nicht doppelt
    expect(await ok(post(tech, `repair-parts/${planned.id}/cover`), 200)).toMatchObject({ reserved: "0", requested: "0" });
    const { movementIds } = await ok(post(tech, `repair-parts/${planned.id}/issue`, { operationId: randomUUID(), quantity: "2", locationId: van }));
    const back = { operationId: randomUUID(), movementId: movementIds[0], quantity: "1", locationId: van };
    await ok(post(tech, `repairs/${id}/parts/return`, back));
    await ok(post(tech, `repairs/${id}/parts/return`, back)); // Wiederholung
    expect(await code(post(tech, `repairs/${id}/parts/return`, { ...back, operationId: randomUUID(), quantity: "2" }))).toEqual([422, "VALIDATION"]);
    await ok(status(id, "in_repair"), 200);
    await ok(patch(id, { workSummary: "x" }), 200);
    expect(await code(status(id, "quality"))).toEqual([409, "REPAIR_MATERIAL_OPEN"]);
    await ok(tech.call("PATCH", `${R}/repair-parts/${planned.id}`, { quantity: "1" }, any), 200);
    expect((await one("SELECT status FROM purchase_request WHERE repair_order_id = $1", [id])).status).toBe("cancelled");
    await ok(status(id, "quality"), 200);
    expect((await one("SELECT sum(quantity)::text AS n FROM stock_balance WHERE product_id = $1 AND state = 'available'", [part])).n).toBe("1.000");
  });

  test("Gerätetausch: alte und neue Seriennummer, Austauschbeziehung, Vertrag geht über", async () => {
    const model = await product("serial", { manufacturer: "Norvik", manufacturer_number: "PL14" });
    await opening(model, "1", { serials: ["NEU-7001"] });
    const ci = await device(bakery, { SerialNumber: "ALT-1" });
    const contract = await one("SELECT id FROM contract WHERE partner_id = $1 LIMIT 1", [bakery]);
    await sys.owner.query("INSERT INTO contract_ci (tenant_id, partner_id, contract_id, ci_id) VALUES ($1,$2,$3,$4)", [tenant, bakery, contract.id, ci]);
    const id = await diagnosed({ ciId: ci, serialNumber: "ALT-1", billing: "warranty" });
    const { id: partId } = await ok(post(tech, `repairs/${id}/parts`, { productId: model, quantity: "1" }));
    await issue({ id: partId, quantity: "1" }, { serials: ["NEU-7001"] });
    const body = { newSerial: "NEU-7001", reason: "Hauptplatine nicht lieferbar", consentBy: "Mara Lindental", dataMigrated: true };
    expect((await post(tech, `repairs/${id}/exchange`, { ...body, consentBy: " " })).status).toBe(422);
    const done = await ok(post(tech, `repairs/${id}/exchange`, body));
    expect(done.contractsMoved).toBe(1);
    expect((await one("SELECT status FROM configuration_item WHERE id = $1", [ci])).status).toBe("retired");
    expect(await one("SELECT status, serial_number, model, warranty_until::text AS until FROM configuration_item WHERE id = $1", [done.ciId])).toEqual({ status: "active", serial_number: "NEU-7001", model: "PL14", until: null });
    expect(await one("SELECT kind FROM ci_relation WHERE source_id = $1 AND target_id = $2", [done.ciId, ci])).toEqual({ kind: "replaces" });
    expect(await one("SELECT s.number, s.status FROM serial_asset a JOIN stock_serial s ON s.id = a.serial_id WHERE a.ci_id = $1", [done.ciId])).toEqual({ number: "NEU-7001", status: "installed" });
    // Beide Geräte zeigen dieselbe Historie
    for (const x of [ci, done.ciId]) expect((await ok(tech.get(`${R}/configuration-items/${x}/service-history`), 200)).repairs.map((r: Json) => r.id)).toContain(id);
    // Vom Lieferantenbeleg bis zum Gerät: das Exemplar kennt die Reparatur
    const trace = await one("SELECT id FROM stock_serial WHERE number = 'NEU-7001'");
    expect(JSON.stringify(await ok(nord.get(`${R}/stock/serials/${trace.id}`), 200))).toContain(id);
  });

  test("Leihgerät: gesperrt im Transit, Abschluss erst nach Rückgabe", async () => {
    const model = await product("serial");
    await opening(model, "1", { serials: ["LEIH-1"] });
    const id = await diagnosed();
    const due = localDay(Date.now() + 7 * 86_400_000, "Europe/Berlin");
    const loan = await ok(post(tech, `repairs/${id}/loans`, { operationId: randomUUID(), serial: "leih-1", dueOn: due, accessories: "Netzteil" }));
    expect((await one("SELECT state FROM stock_serial WHERE number = 'LEIH-1'")).state).toBe("blocked");
    expect(await code(post(tech, `repairs/${id}/loans`, { operationId: randomUUID(), serial: "LEIH-1", dueOn: due }))).toEqual([409, "STOCK_INSUFFICIENT"]);
    await ok(status(id, "ready", { outcome: "no_fault", note: "läuft" }), 200);
    await ok(post(tech, `repairs/${id}/handover`, { way: "shipping", name: "Paketdienst", handedOverAt: new Date().toISOString(), trackingNumber: "P-1" }), 200);
    expect(await code(status(id, "closed"))).toEqual([409, "REPAIR_LOAN_OPEN"]);
    await ok(post(tech, `repair-loans/${loan.id}/return`, { operationId: randomUUID(), locationId: main, conditionIn: "gut" }));
    await ok(status(id, "closed"), 200);
    expect((await one("SELECT state FROM stock_serial WHERE number = 'LEIH-1'")).state).toBe("available");
  });

  test("Ersatzteilkatalog: passende Modelle und Alternativen", async () => {
    const [a, b] = [await product(), await product()];
    const second = await ok(nord.call("POST", `${R}/spare-parts`, { productId: b, models: [] }));
    const first = await ok(nord.call("POST", `${R}/spare-parts`, { productId: a, models: [{ manufacturer: "Norvik", model: "X1", quantity: "2" }], alternatives: [{ id: second.id }] }));
    const { value } = await ok(tech.get(`${R}/spare-parts/compatible?manufacturer=NORVIK&model=x1`), 200);
    expect(value).toMatchObject([{ id: first.id, quantity: "2.000", alternatives: [{ id: second.id }] }]);
    expect((await tech.call("POST", `${R}/spare-parts`, { productId: a, models: [] })).status).toBe(403);
    expect((await nord.call("PUT", `${R}/spare-parts/${first.id}`, { productId: a, models: [] }, { "if-match": 'W/"9"' })).status).toBe(412);
  });
});

test("Garantie-RMA: Ablauf, Gutschrift und kein Umsatz", async () => {
  const id = await diagnosed({ billing: "warranty" });
  const { id: rma } = await ok(post(tech, `repairs/${id}/rmas`, { supplierId: supplier, itemName: "Notebook", serialNumber: "SN-1", reason: "defekt innerhalb der Garantie", advance: true, returnDueOn: "2027-02-01" }));
  const move = (body: object) => tech.call("PATCH", `${R}/repair-rmas/${rma}`, body, any);
  expect((await move({ status: "shipped" })).status).toBe(422); // ohne RMA-Nummer
  await ok(move({ status: "shipped", rmaNumber: "RMA-1", carrier: "Paketdienst", trackingNumber: "T-1" }), 200);
  await ok(status(id, "external"), 200);
  expect(await code(move({ status: "closed" }))).toEqual([409, "TRANSITION_INVALID"]);
  await ok(move({ status: "at_supplier" }), 200);
  await ok(move({ status: "received", replacementSerial: "ERS-1" }), 200);
  await ok(status(id, "in_repair"), 200);
  await ok(patch(id, { workSummary: "Ersatzgerät erhalten" }), 200);
  expect(await code(status(id, "quality"))).toEqual([409, "REPAIR_RMA_OPEN"]);
  expect((await move({ status: "closed", reaction: "credited", costBearer: "supplier" })).status).toBe(422); // Gutschrift fehlt
  const day = "2026-12-01";
  const credit = await ok(nord.call("POST", `${R}/supplier-invoices`, { kind: "credit_note", supplierId: supplier, supplierNumber: "GS-1", invoiceDate: day, receivedOn: day, netTotal: "100.00", taxTotal: "19.00", grossTotal: "119.00", items: [{ name: "Gutschrift", category: "service", quantity: "1", unitPrice: "100", netAmount: "100.00", taxRate: "19" }] }));
  await ok(move({ status: "closed", reaction: "credited", costBearer: "supplier", creditInvoiceId: credit.id }), 200);
  await ok(status(id, "quality"), 200);
  await quality(id);
  await ok(status(id, "ready"), 200);
  expect(await billed(id)).toEqual([]);
  expect(await one("SELECT count(*)::int AS n FROM document_flow WHERE from_id = $1 AND to_id = $2", [id, credit.id])).toEqual({ n: 1 });
});

test("Datenlöschung und Entsorgung nur nach protokollierter Freigabe", async () => {
  const id = await diagnosed();
  const { id: oldPart } = await ok(post(tech, `repairs/${id}/old-parts`, { name: "SSD 512 GB", hasData: true, disposition: "dispose" }));
  expect(await code(post(tech, `repair-old-parts/${oldPart}/settle`))).toEqual([409, "ERASURE_NOT_APPROVED"]);
  const { id: erasure } = await ok(post(tech, `repairs/${id}/erasures`, { action: "erase_dispose", subject: "SSD 512 GB", oldPartId: oldPart }));
  expect(await code(post(tech, `repair-erasures/${erasure}/execute`, { method: "Schreddern" }))).toEqual([409, "ERASURE_NOT_APPROVED"]);
  await expect(sys.owner.query("UPDATE repair_erasure SET status = 'done', executed_at = now(), decided_at = now(), decided_by = 'x', decided_channel = 'onsite' WHERE id = $1", [erasure])).rejects.toMatchObject({ code: "NX173" });
  expect((await voss.call("POST", `${R}/portal/repair-erasures/${erasure}/decision`, { decision: "accept", name: "X" })).status).toBe(404);
  expect((await jonas.call("POST", `${R}/portal/repair-erasures/${erasure}/decision`, { decision: "accept", name: "X" })).status).toBe(403);
  await ok(mara.call("POST", `${R}/portal/repair-erasures/${erasure}/decision`, { decision: "accept", name: "Mara Lindental" }), 200);
  await ok(post(tech, `repair-erasures/${erasure}/execute`, { method: "Mechanisch zerstört" }), 200);
  await ok(post(tech, `repair-old-parts/${oldPart}/settle`), 200);
  expect((await load(id)).erasures[0]).toMatchObject({ status: "done", decidedBy: "Mara Lindental", channel: "portal", executedBy: "Alex Brandt" });
});

test("Messwerte entscheiden gegen ihre Grenzen", async () => {
  const id = await diagnosed();
  await ok(post(tech, `repairs/${id}/checks`, { items: [{ title: "Spannung", unit: "V", minValue: "11.4", maxValue: "12.6" }] }));
  const [check] = (await load(id)).checks, set = (body: object) => tech.call("PATCH", `${R}/repair-checks/${check.id}`, body, any);
  expect((await set({ result: "passed" })).status).toBe(422);
  expect(await ok(set({ measured: "10.9" }), 200)).toMatchObject({ result: "failed" });
  expect(await ok(set({ measured: "12.01" }), 200)).toMatchObject({ result: "passed" });
  expect((await set({ result: "not_applicable" })).status).toBe(422);
});

test("Fotos: Ablage, Freigabe für den Kunden und Dubletten", async () => {
  const id = await diagnosed(), bytes = Buffer.from("kein echtes Bild");
  const upload = (who: TestClient, visible: boolean) => who.raw("POST", `${R}/repairs/${id}/files?fileName=zustand.txt&phase=intake&customerVisible=${visible}`, { payload: bytes, headers: { "content-type": "application/octet-stream" } });
  const res = await upload(tech, false);
  expect(res.statusCode).toBe(201);
  expect((await upload(tech, false)).statusCode).toBe(409);
  const file = JSON.parse(res.body).id;
  expect((await mara.raw("GET", `${R}/portal/repair-files/${file}/content`)).statusCode).toBe(404);
  await ok(tech.call("PATCH", `${R}/repair-files/${file}`, { customerVisible: true }), 204);
  expect((await mara.raw("GET", `${R}/portal/repair-files/${file}/content`)).body).toBe("kein echtes Bild");
  expect((await mara.raw("GET", `${R}/repair-files/${file}/content`)).statusCode).toBe(404);
  expect((await voss.raw("GET", `${R}/portal/repair-files/${file}/content`)).statusCode).toBe(404);
});

describe("Wartung", () => {
  const day = (n: number) => localDay(Date.now() + n * 86_400_000, "Europe/Berlin");
  const plan = async (more: object = {}) => (await ok(nord.call("POST", `${O}/MaintenancePlans`, { PartnerID: bakery, Title: `Wartung ${++count}`, IntervalUnit: "month", IntervalCount: 1, FirstDue: day(-10), LeadDays: 0, Automatic: true, ...more }))) as Json;
  const orders = (id: string) => all("SELECT o.*, o.due_on::text AS due, o.plan_day::text AS plan_day FROM service_order o WHERE plan_id = $1 ORDER BY o.plan_day", [id]);
  const rerun = async () => { await sys.owner.query("UPDATE job SET finished_at = now() - interval '2 hours' WHERE kind = 'maintenance.run'"); await sys.worker.drain(); };

  test("verlangte Qualifikationen gehen vom Plan auf den Auftrag über; andere Mandanten und Unberechtigte kommen nicht heran", async () => {
    const [first, second] = await Promise.all(["Klima", "Aufzug"].map(async (Name) => (await ok(nord.call("POST", `${O}/Qualifications`, { Name: `${Name} ${++count}` }))).ID as string)) as [string, string];
    const p = await plan(), url = `${R}/maintenance-plans/${p.ID}/qualifications`;
    await ok(nord.call("PUT", url, { qualificationIds: [first] }), 204);
    await ok(nord.call("PUT", url, { qualificationIds: [first, second] }), 204);
    expect((await ok(nord.get(`${R}/maintenance-plans/${p.ID}/details`), 200)).qualifications.map((q: Json) => q.id).sort()).toEqual([first, second].sort());
    expect((await nord.call("PUT", url, { qualificationIds: [randomUUID()] })).status).toBe(422);
    expect([(await tech.call("PUT", url, { qualificationIds: [] })).status, (await mara.call("PUT", url, { qualificationIds: [] })).status, (await sued.call("PUT", url, { qualificationIds: [] })).status]).toEqual([403, 403, 404]);
    await rerun();
    const [made] = await orders(p.ID);
    expect((await all("SELECT qualification_id AS id FROM service_order_qualification WHERE order_id = $1", [made.id])).map((q) => q.id).sort()).toEqual([first, second].sort());
    // Die Planliste nennt sie, und die Disposition prüft den erzeugten Auftrag wie jeden anderen
    expect((await ok(nord.get(`${O}/MaintenancePlans(${p.ID})`), 200)).QualificationNames).toMatch(/^Aufzug \d+, Klima \d+$/);
    const slot = { startsAt: `${day(400)}T09:00:00Z`, endsAt: `${day(400)}T10:00:00Z` };
    const found = async () => (await ok(nord.call("POST", `${R}/appointments/check`, { orderId: made.id, technicianIds: [alex], ...slot }), 200)).value.filter((x: Json) => x.code === "QUALIFICATION");
    expect(await found()).toHaveLength(2);
    expect(await code(nord.call("POST", `${R}/service-orders/${made.id}/appointments`, { technicianIds: [alex], ...slot }))).toEqual([409, "APPOINTMENT_CONFLICT"]);
    for (const QualificationID of [first, second]) await ok(nord.call("POST", `${O}/UserQualifications`, { UserID: alex, QualificationID }));
    expect(await found()).toEqual([]);
    await ok(nord.call("PUT", url, { qualificationIds: [] }), 204);
    expect(await all("SELECT 1 FROM service_order_qualification WHERE order_id = $1", [made.id])).toHaveLength(2);
  });

  test("überfällig mit Teilebedarf: genau ein Auftrag, Reservierung, Bedarf und eine Eskalation, auch nach wiederholten Läufen", async () => {
    const part = await product();
    await opening(part, "1");
    const ci = await device();
    const p = await plan({ CiID: ci, EscalationDays: 3 });
    await ok(nord.call("PUT", `${R}/maintenance-plans/${p.ID}/parts`, { items: [{ productId: part, quantity: "3" }] }), 204);
    await rerun(); await rerun();
    await Promise.all([post(nord, "maintenance-plans/run"), post(nord, "maintenance-plans/run")]);
    const made = await orders(p.ID);
    expect(made.map((o) => o.plan_day)).toEqual([day(-10)]);
    expect(await one("SELECT sum(open_quantity)::text AS n FROM stock_reservation WHERE service_order_id = $1", [made[0].id])).toEqual({ n: "1.000" });
    expect(await all("SELECT quantity::text FROM purchase_request WHERE service_order_id = $1", [made[0].id])).toEqual([{ quantity: "2.000" }]);
    expect(await one("SELECT count(*)::int AS n FROM service_order_ci WHERE order_id = $1 AND ci_id = $2", [made[0].id, ci])).toEqual({ n: 1 });
    const kim = await one("SELECT id FROM app_user WHERE email = 'inhaber@nordlicht.example'");
    expect(await one("SELECT count(*)::int AS n FROM notification WHERE event = 'maintenance_overdue' AND user_id = $1 AND data->>'route' = $2", [kim.id, `orders/${made[0].id}`])).toEqual({ n: 1 });
    expect((await ok(nord.get(`${O}/MaintenanceOrders?$filter=PlanID eq ${p.ID}`), 200)).value).toMatchObject([{ Overdue: true, Escalated: true, HasProtocol: false }]);
  });

  test("nicht automatische Pläne lässt der Hintergrunddienst in Ruhe", async () => {
    const p = await plan({ Automatic: false });
    await rerun();
    expect(await orders(p.ID)).toEqual([]);
  });

  test("Verschieben und Auslassen nur mit Begründung; der Rhythmus bleibt", async () => {
    const p = await plan({ FirstDue: day(20) });
    const act = (what: string, body: object, match = "*") => nord.call("POST", `${R}/maintenance-plans/${p.ID}/${what}`, body, { "if-match": match });
    expect((await act("postpone", { dueOn: day(25), reason: " " })).status).toBe(422);
    expect((await act("postpone", { dueOn: day(60), reason: "x" })).status).toBe(422); // hinter der nächsten Fälligkeit
    expect((await act("postpone", { dueOn: day(25), reason: "x" }, 'W/"77"')).status).toBe(412);
    expect((await tech.call("POST", `${R}/maintenance-plans/${p.ID}/skip`, { reason: "x" }, any)).status).toBe(403);
    expect(await ok(act("postpone", { dueOn: day(25), reason: "Betriebsferien" }), 200)).toMatchObject({ nextDue: day(25) });
    const { nextDue } = await ok(act("skip", { reason: "Gerät außer Betrieb" }), 200);
    const expected = await one("SELECT ($1::date + interval '1 month')::date::text AS d", [day(20)]);
    expect(nextDue).toBe(expected.d);
    const { events } = await ok(nord.get(`${R}/maintenance-plans/${p.ID}/details`), 200);
    expect(events.map((e: Json) => [e.kind, e.reason])).toEqual([["skipped", "Gerät außer Betrieb"], ["postponed", "Betriebsferien"]]);
  });

  test("Zählerstand löst aus, läuft nur vorwärts und zählt nach der Wartung weiter", async () => {
    const ci = await device();
    const read = (value: string, more: object = {}) => post(tech, `configuration-items/${ci}/meter-readings`, { unit: "Std.", value, ...more });
    await ok(read("100"));
    const p = await plan({ Trigger: "meter", CiID: ci, MeterUnit: "Std.", MeterInterval: "500" });
    expect(Number(p.NextMeter)).toBe(600);
    await ok(read("599.5"));
    await rerun();
    expect(await orders(p.ID)).toEqual([]);
    expect(await code(read("300"))).toEqual([409, "METER_BACKWARDS"]);
    await ok(read("640"));
    await rerun(); await rerun();
    expect(await orders(p.ID)).toHaveLength(1);
    expect((await one("SELECT next_meter::text AS n FROM maintenance_plan WHERE id = $1", [p.ID])).n).toBe("1140.000");
    expect((await read("5", { reset: true })).status).toBe(422);
    await ok(read("5", { reset: true, note: "Zähler getauscht" }));
  });

  test("Protokoll mit Messwerten, Zählerstand und Folgereparatur; danach unveränderlich", async () => {
    const ci = await device();
    const p = await plan({ CiID: ci, FirstDue: day(0), DowntimeMinutes: 30 });
    await post(nord, "maintenance-plans/run");
    const [o] = await orders(p.ID), path = `maintenance-orders/${o.id}/protocol`;
    const body = { result: "ok", summary: "Gereinigt", measurements: [{ title: "Temperatur", unit: "°C", value: "71", max: "65" }] };
    expect(await code(post(tech, path, { ...body, measurements: [] }))).toEqual([409, "STATE_INVALID"]);
    await ok(tech.call("POST", `${R}/service-orders/${o.id}/status`, { status: "in_progress" }, any), 204);
    expect((await post(tech, path, body)).status).toBe(422); // außerhalb der Grenzen ist nicht „ohne Beanstandung“
    expect((await ok(tech.get(`${R}/${path}`), 200)).downtimeMinutes).toBe(30);
    const made = await ok(post(tech, path, { ...body, result: "defects", followUp: true, downtimeMinutes: 95 }));
    const report = await ok(tech.get(`${R}/maintenance/downtime?from=${day(-1)}&to=${day(1)}`), 200);
    expect(report.value.find((x: Json) => x.planId === p.ID)).toMatchObject({ protocols: 1, recorded: 1, minutes: 95, expected: 30, longest: 95, ciId: ci, lastOn: day(0) });
    expect(report.minutes).toBeGreaterThanOrEqual(95);
    expect((await tech.get(`${R}/maintenance/downtime?from=${day(1)}&to=${day(0)}`)).status).toBe(422);
    expect((await mara.get(`${R}/maintenance/downtime?from=${day(0)}&to=${day(1)}`)).status).toBe(403);
    expect(made.repairNumber).toMatch(/^70/);
    expect((await load(made.repairId))).toMatchObject({ status: "registered", ciId: ci, serviceOrderId: o.id });
    expect(await code(post(tech, path, { ...body, result: "defects" }))).toEqual([409, "DOCUMENT_FINAL"]);
    expect((await tech.raw("GET", `${R}/${path}.pdf`)).rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    await expect(sys.owner.query("UPDATE maintenance_protocol SET summary = 'x'")).rejects.toThrow(/append-only/);
  });

  test("Kalender zeigt Aufträge und kommende Fälligkeiten", async () => {
    const p = await plan({ FirstDue: day(5), IntervalUnit: "week" });
    const { value } = await ok(nord.get(`${R}/maintenance/calendar?from=${day(0)}&to=${day(20)}`), 200);
    expect(value.filter((x: Json) => x.planId === p.ID).map((x: Json) => [x.kind, x.day])).toEqual([["planned", day(5)], ["planned", day(12)], ["planned", day(19)]]);
  });
});

describe("Übersicht und Trennung", () => {
  test("Übersicht und Auswertung mit Einzelnachweis; Kosten nur mit Recht", async () => {
    const overview = await ok(tech.get(`${R}/repairs/overview`), 200);
    expect(overview.value.map((x: Json) => x.status)).toEqual(["registered", "received", "diagnosis", "waiting_approval", "parts", "in_repair", "external", "quality", "ready"]);
    expect(overview.open).toBe(overview.value.reduce((n: number, x: Json) => n + x.count, 0));
    expect(overview.open).toBe((await ok(tech.get(`${O}/Repairs?$count=true&$top=1&$filter=Status ne 'handed_over' and Status ne 'closed' and Status ne 'cancelled'`), 200))["@odata.count"]);
    expect((await ok(tech.get(`${O}/Repairs?$top=1&$orderby=StatusSince`), 200)).value[0]).toMatchObject({ StatusSince: expect.any(String), StoragePlace: expect.any(String) });
    const from = localDay(Date.now() - 5 * 86_400_000, "Europe/Berlin"), to = localDay(Date.now() + 86_400_000, "Europe/Berlin");
    const a = await ok(nord.get(`${R}/repairs/analytics?from=${from}&to=${to}`), 200);
    expect(a.finished).toBe(a.rows.length);
    expect(a.totals.withoutCost).toBe(0);
    const main1 = a.rows.find((r: Json) => r.number === "7000001");
    expect(main1).toMatchObject({ revenue: "357.00", cost: "185.50", result: "171.50" });
    const t = await ok(tech.get(`${R}/repairs/analytics?from=${from}&to=${to}`), 200);
    expect(t).not.toHaveProperty("totals");
    expect(t.rows[0]).not.toHaveProperty("cost");
  });
  test("anderer Mandant und Kunden erreichen nichts über die internen Endpunkte", async () => {
    const id = await diagnosed();
    expect((await sued.get(`${R}/repairs/${id}`)).status).toBe(404);
    expect((await post(sued, `repairs/${id}/status`, { status: "in_repair" })).status).toBe(404);
    expect((await ok(sued.get(`${O}/Repairs`), 200)).value).toEqual([]);
    expect((await mara.get(`${R}/repairs/${id}`)).status).toBe(404);
    expect((await ok(mara.get(`${O}/Repairs`), 200)).value).toEqual([]);
    expect((await mara.get(`${R}/repairs/overview`)).status).toBe(403);
    expect((await voss.get(`${R}/portal/repairs/${id}`)).status).toBe(404);
    expect((await ok(voss.get(`${R}/portal/repairs`), 200)).value.map((r: Json) => r.id)).not.toContain(id);
    expect((await nord.get(`${R}/portal/repairs`)).status).toBe(403);
  });
});

describe("Etiketten", () => {
  test("Strichcode und PDF: eine Seite je Etikett und Kopie, in der Größe des Materials", async () => {
    // 11 Module je Zeichen, dazu Start, Prüfzeichen und Stopp
    expect(code128("1600012")!.reduce((a, b) => a + b, 0)).toBe(11 * 9 + 13);
    expect(code128("Größe")).toBeUndefined();
    const { id } = await ok(tech.call("POST", `${R}/repairs`, { partnerId: bakery, ...intake, receive: true }));
    const { getDocumentProxy } = await import("unpdf");
    const res = await tech.raw("GET", `${R}/labels/repairs?ids=${id}&format=62x50&copies=2`);
    expect([res.statusCode, res.headers["content-type"]]).toEqual([200, "application/pdf"]);
    expect(res.headers["content-security-policy"]).toContain("frame-ancestors 'self'");
    const pdf = await getDocumentProxy(new Uint8Array(res.rawPayload)), page = await pdf.getPage(1);
    expect(pdf.numPages).toBe(2);
    expect(page.view.map((x) => Math.round((x * 25.4) / 72))).toEqual([0, 0, 62, 50]);
    const text = (await page.getTextContent()).items.map((x) => ("str" in x ? x.str : "")).join(" ");
    const { number } = await one("SELECT number FROM repair_order WHERE id = $1", [id]);
    for (const part of [number, "Bäckerei Lindental", "Notebook", "SN SN-1", "Fehler: startet nicht", "Zubehör: Netzteil"]) expect(text).toContain(part);
  });
  test("Schriftband für P-touch: Bandbreite, wichtigste Angaben, nichts im unbedruckbaren Rand", async () => {
    const { id } = await ok(tech.call("POST", `${R}/repairs`, { partnerId: bakery, ...intake, receive: true })), { number } = await one("SELECT number FROM repair_order WHERE id = $1", [id]);
    const { getDocumentProxy } = await import("unpdf");
    for (const [format, high, edge, parts] of [["70x24", 24, 2.9, ["Bäckerei", "Notebook", "startet nicht"]], ["60x12", 12, 1, ["Bäckerei", "Notebook"]]] as const) {
      const page = await (await getDocumentProxy(new Uint8Array((await tech.raw("GET", `${R}/labels/repairs?ids=${id}&format=${format}`)).rawPayload))).getPage(1);
      const items = (await page.getTextContent()).items.flatMap((x) => ("str" in x && x.str.trim() ? [x] : [])), text = items.map((x) => x.str).join(" ");
      expect(Math.round((page.view[3]! * 25.4) / 72)).toBe(high);
      for (const part of [number, ...parts]) expect(text).toContain(part);
      for (const y of items.map((x) => (x.transform[5] * 25.4) / 72)) expect(y).toBeGreaterThan(edge);
    }
  });
  test("Wareneingang: je Teil ein Aufkleber mit Reparatur- und Ticketnummer, verteilt wie die Reservierung; auch für Garantieteile", async () => {
    const { getDocumentProxy } = await import("unpdf");
    const pages = async (path: string) => {
      const res = await nord.raw("GET", `${R}/labels/${path}`);
      expect(res.statusCode).toBe(200);
      const pdf = await getDocumentProxy(new Uint8Array(res.rawPayload));
      return Promise.all(Array.from({ length: pdf.numPages }, async (_, i) => (await (await pdf.getPage(i + 1)).getTextContent()).items.map((x) => ("str" in x ? x.str : "")).join(" ")));
    };
    const task = (await ok(tech.call("POST", `${O}/Tickets`, { Type: "incident", PartnerID: bakery, Title: "Kasse defekt", Description: "aus" }))) as { ID: string; Number: string };
    const part = await product("serial"), first = await diagnosed({ taskId: task.ID }), second = await diagnosed();
    const planned = await ok(post(tech, `repairs/${first}/parts`, { productId: part, quantity: "2" }));
    await ok(post(tech, `repairs/${second}/parts`, { productId: part, quantity: "1" }));
    const ids = (await all("SELECT id FROM purchase_request WHERE product_id = $1 ORDER BY created_at", [part])).map((r: Json) => r.id);
    const { orders: [{ id: po }] } = await ok(nord.call("POST", `${R}/purchase/requests/order`, { operationId: randomUUID(), ids, supplierId: supplier }));
    for (const step of ["submit", "order"]) await ok(post(nord, `purchase/orders/${po}/${step}`), 200);
    const [item] = (await ok(nord.get(`${R}/purchase/orders/${po}`), 200)).items;
    const receive = (serials: string[], more: object = {}) => ok(nord.call("POST", `${R}/purchase/orders/${po}/receipts`, { operationId: randomUUID(), items: [{ orderItemId: item.id, quantity: String(serials.length), locationId: main, serials, ...more }] }));
    const [one1, two] = [(await load(first)).number, (await load(second)).number], a = await receive(["AK-1"]), b = await receive(["AK-2", "AK-3"]);
    const [only, ...none] = await pages(`receipts?ids=${a.id}&format=62x50`);
    expect(none).toEqual([]);
    for (const text of [one1, `Ticket ${task.Number}`, "Bäckerei Lindental", "SN AK-1", "Notebook"]) expect(only).toContain(text);
    const rest = await pages(`receipts?ids=${b.id}&format=62x50`);
    expect(rest.map((x) => [one1, two].find((n) => x.includes(n)))).toEqual([one1, two]);
    expect([rest[0]!.includes("SN AK-2"), rest[1]!.includes("SN AK-3"), rest[1]!.includes("Ticket")]).toEqual([true, true, false]);
    const receipt = await ok(nord.get(`${R}/purchase/receipts/${b.id}`), 200);
    expect(receipt.items[0].usedFor).toEqual([`${one1} · ${task.Number}`, two]);
    expect(receipt.items[0].uses).toMatchObject([{ type: "repair", id: first, number: one1 }, { type: "repair", id: second, number: two }]);
    expect(receipt.supplierId).toEqual(expect.any(String));
    // Auf 24-mm-Band stehen Reparatur, Ticket und Teil
    const [tape] = await pages(`receipts?ids=${a.id}&format=70x24`);
    for (const text of [one1, task.Number, "Ersatzteil"]) expect(tape).toContain(text);
    expect(await pages(`repair-parts?ids=${planned.id}`)).toHaveLength(2);
    // Zurückgenommene Eingänge bekleben nichts mehr, fremde Betriebe und Kunden erhalten nichts
    await ok(nord.call("POST", `${R}/purchase/receipts/${b.id}/reverse`, { operationId: randomUUID(), reason: "Falsch gebucht" }));
    expect((await nord.raw("GET", `${R}/labels/receipts?ids=${b.id}`)).statusCode).toBe(404);
    for (const path of [`receipts?ids=${a.id}`, `repair-parts?ids=${planned.id}`]) {
      expect((await sued.raw("GET", `${R}/labels/${path}`)).statusCode).toBe(404);
      expect((await mara.raw("GET", `${R}/labels/${path}`)).statusCode).toBe(403);
    }
    const rma = await ok(post(tech, `repairs/${first}/rmas`, { supplierId: supplier, itemName: "Mainboard", serialNumber: "MB-9", reason: "Garantie" }));
    await ok(tech.call("PATCH", `${R}/repair-rmas/${rma.id}`, { rmaNumber: "RMA-77", replacementSerial: "MB-10" }, any), 200);
    const [board] = await pages(`repair-rmas?ids=${rma.id}&format=62x50`);
    for (const text of [one1, task.Number, "Mainboard", "SN MB-10", "RMA-77"]) expect(board).toContain(text);
  });
  test("Geräte, Artikel und Rechte: Kunden und fremde Mandanten erhalten nichts", async () => {
    const ci = await device(), item = await product();
    for (const path of [`assets?ids=${ci}`, `products?ids=${item}`]) {
      expect((await nord.raw("GET", `${R}/labels/${path}`)).rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
      expect((await sued.raw("GET", `${R}/labels/${path}`)).statusCode).toBe(404);
      expect((await mara.raw("GET", `${R}/labels/${path}`)).statusCode).toBe(403);
    }
    const { id } = await ok(tech.call("POST", `${R}/repairs`, { partnerId: bakery, ...intake, receive: true }));
    expect((await sued.raw("GET", `${R}/labels/repairs?ids=${id}`)).statusCode).toBe(404);
    expect((await mara.raw("GET", `${R}/labels/repairs?ids=${id}`)).statusCode).toBe(403);
    for (const [format, status] of [["1x1", 400], ["70x8", 422], ["201x24", 422], ["70x24", 200], ["45x9", 200]] as const) expect((await tech.raw("GET", `${R}/labels/repairs?ids=${id}&format=${format}`)).statusCode).toBe(status);
  });
  test("Gescanntes Etikett findet die Reparatur, auch mit US-Tastaturbelegung und als Adresse", async () => {
    const serial = "NX-SCAN-77", { id } = await ok(tech.call("POST", `${R}/repairs`, { partnerId: bakery, ...intake, serialNumber: serial, receive: true }));
    const { number } = await one("SELECT number FROM repair_order WHERE id = $1", [id]);
    const find = async (code: string, who = tech) => (await ok(who.get(`${R}/repairs/find?code=${encodeURIComponent(code)}`), 200)).value.map((x: Json) => x.id);
    for (const code of [number, number.toLowerCase().replace("-", "ß"), serial.toLowerCase(), `https://service.example/#/workshop/repairs/${id}`]) expect(await find(code)).toEqual([id]);
    expect(await find("RA-0")).toEqual([]);
    expect(await find(number, sued)).toEqual([]);
  });
});

describe("Vorlage, Nachbesserung, Abholung, Sammelannahme", () => {
  const template = async (more: object = {}) => ok(nord.call("POST", `${R}/repair-templates`, { name: `Vorlage ${++count}`, diagnosis: "Akku verschlissen", workSummary: "Akku getauscht", diagnosisChecks: "Akkustand messen", qualityChecks: "!Ladetest\nDauertest", ...more }));

  test("Vorlage plant Teile, ergänzt Prüfpunkte und überschreibt nichts; zweimal anwenden verdoppelt nichts", async () => {
    const battery = await product(), screws = await product();
    const t = await template({ flatPrice: "149.00", parts: [{ productId: battery, quantity: "1" }, { productId: screws, quantity: "4" }] });
    expect(await code(books.call("POST", `${R}/repair-templates`, { name: "X" }))).toEqual([403, "FORBIDDEN"]);
    expect((await nord.call("POST", `${R}/repair-templates`, { name: "Doppelt", parts: [{ productId: battery, quantity: "1" }, { productId: battery, quantity: "1" }] })).status).toBe(422);
    expect((await sued.get(`${R}/repair-templates`)).body.value).toEqual([]);
    expect((await mara.get(`${R}/repair-templates`)).status).toBe(403);
    const id = await diagnosed();
    expect(await ok(post(tech, `repairs/${id}/template`, { templateId: t.id }), 200)).toMatchObject({ parts: 2, partsSkipped: 0, flatPrice: true });
    const o = await load(id);
    expect(o).toMatchObject({ diagnosis: "Netzteil defekt", workSummary: "Akku getauscht", billing: "flat", flatPrice: "149.00" });
    expect(o.checks.map((x: Json) => [x.phase, x.title, x.required])).toEqual([["diagnosis", "Akkustand messen", false], ["quality", "Ladetest", true], ["quality", "Dauertest", false]]);
    expect(await ok(post(tech, `repairs/${id}/template`, { templateId: t.id }), 200)).toMatchObject({ parts: 0, partsSkipped: 2, flatPrice: false });
    expect((await load(id)).checks).toHaveLength(3);
    expect((await load(id)).parts).toHaveLength(2);
    // Geändert und stillgelegt: nicht mehr anwendbar
    expect((await nord.call("PUT", `${R}/repair-templates/${t.id}`, { name: "Akku alt", active: false })).status).toBe(428);
    await ok(nord.call("PUT", `${R}/repair-templates/${t.id}`, { name: "Akku alt", active: false }, { "if-match": `W/"${t.version}"` }), 200);
    expect((await post(tech, `repairs/${id}/template`, { templateId: t.id })).status).toBe(422);
  });

  test("Nachbesserung: weist auf die frühere Reparatur hin, berechnet nichts und lässt sich zurücknehmen", async () => {
    const ci = await device(), first = await diagnosed({ ciId: ci });
    await sys.owner.query("ALTER TABLE repair_order DISABLE TRIGGER USER");
    await sys.owner.query("UPDATE repair_order SET status = 'closed', outcome = 'repaired', finished_at = now() - interval '3 months' WHERE id = $1", [first]);
    await sys.owner.query("ALTER TABLE repair_order ENABLE TRIGGER USER");
    const id = await diagnosed({ ciId: ci }), number = (await load(first)).number;
    expect(await load(id)).toMatchObject({ reworkOf: null, reworkCandidate: { id: first, number } });
    const other = await diagnosed();
    expect((await post(tech, `repairs/${id}/rework`, { orderId: other })).status).toBe(422);
    await ok(post(tech, `repairs/${id}/rework`, { orderId: first }), 200);
    expect(await load(id)).toMatchObject({ reworkOf: { id: first, number }, reworkCandidate: null, billing: "warranty", billingReason: `Nachbesserung zu ${number}` });
    await ok(post(tech, `repairs/${id}/rework`, { orderId: null }), 200);
    expect(await load(id)).toMatchObject({ reworkOf: null, billing: "effort", billingReason: "" });
    // Außerhalb der eingestellten Monate kein Hinweis
    const { version } = (await nord.get(`${R}/repair-settings`)).body;
    await ok(nord.call("PATCH", `${R}/repair-settings`, { reworkMonths: 2 }, { "if-match": `W/"${version}"` }), 200);
    expect((await load(id)).reworkCandidate).toBeNull();
    await ok(nord.call("PATCH", `${R}/repair-settings`, { reworkMonths: 24 }, any), 200);
  });

  test("Abholerinnerung: automatisch höchstens dreimal, von Hand nur mit Empfänger und nur bei fertigen Geräten", async () => {
    const id = await diagnosed(), mails = async () => { await sys.worker.drain(); return all("SELECT recipient, body FROM mail_outbound WHERE template = 'customer_repair_pickup' AND subject LIKE $1", [`%${(await load(id)).number}%`]); };
    expect(await code(post(tech, `repairs/${id}/pickup-reminder`))).toEqual([409, "STATE_INVALID"]);
    await ok(status(id, "ready", { outcome: "no_fault", note: "Kein Fehler" }), 200);
    await sys.owner.query("UPDATE business_partner SET email = 'info@lindental.example' WHERE id = $1", [bakery]);
    const later = async () => {
      await sys.owner.query("UPDATE repair_order SET finished_at = finished_at - interval '8 days', pickup_reminded_at = pickup_reminded_at - interval '8 days' WHERE id = $1", [id]);
      await sys.owner.query("UPDATE job SET finished_at = now() - interval '1 day' WHERE kind = 'repair.pickup'");
      await sys.owner.query("SELECT schedule_repair_jobs()");
    };
    await later();
    expect(await mails()).toHaveLength(0); // Standard: aus
    await ok(nord.call("PATCH", `${R}/repair-settings`, { pickupReminderDays: 7 }, any), 200);
    // Versand aus: nichts geht hinaus, also zählt auch nichts
    await later(); await sys.worker.drain();
    expect(await load(id)).toMatchObject({ pickupReminders: 0 });
    expect(await code(post(tech, `repairs/${id}/pickup-reminder`))).toEqual([409, "REPAIR_MAIL_OFF"]);
    await sys.owner.query("UPDATE mail_settings SET mode = 'record', from_address = 'service@nordlicht.example', bound_origin = $1", [sys.config.publicUrl.origin]);
    for (const n of [1, 2, 3, 3]) { await later(); expect(await mails()).toHaveLength(n); }
    expect(await load(id)).toMatchObject({ pickupReminders: 3 });
    expect((await load(id)).events.filter((x: Json) => x.kind === "reminder")).toHaveLength(3);
    await ok(post(tech, `repairs/${id}/pickup-reminder`), 200);
    expect(await mails()).toHaveLength(4);
    await sys.owner.query("UPDATE business_partner SET email = '' WHERE id = $1", [bakery]);
    expect(await code(post(tech, `repairs/${id}/pickup-reminder`))).toEqual([409, "REPAIR_NO_RECIPIENT"]);
    await ok(nord.call("PATCH", `${R}/repair-settings`, { pickupReminderDays: null }, any), 200);
  });

  test("Sammelannahme: alle Geräte oder keines, ein gemeinsames Ticket, Fehler am richtigen Gerät", async () => {
    const item = (n: number, more: object = {}) => ({ deviceName: `Kasse ${n}`, serialNumber: `BATCH-${n}`, symptom: "startet nicht", accessories: "keines", condition: "gebraucht", ...more });
    const batch = (items: object[], more: object = {}, who = tech) => who.call("POST", `${R}/repairs/batch`, { partnerId: bakery, deviceType: "other", backupDuty: "customer", accessDuty: "customer_present", storagePlace: "Regal 4", receive: true, openTicket: true, items, ...more });
    const before = await one("SELECT (SELECT count(*)::int FROM repair_order) AS repairs, (SELECT count(*)::int FROM task) AS tickets, (SELECT count(*)::int FROM configuration_item) AS devices");
    const refused = await batch([item(1), item(2, { symptom: "" })]);
    expect([refused.status, refused.body.error.details.map((d: Json) => d.target)]).toEqual([422, ["items/1/symptom"]]);
    expect(await one("SELECT (SELECT count(*)::int FROM repair_order) AS repairs, (SELECT count(*)::int FROM task) AS tickets, (SELECT count(*)::int FROM configuration_item) AS devices")).toEqual(before);
    const made = await ok(batch([item(1), item(2), item(3)]));
    expect(made.value).toHaveLength(3);
    const orders = await Promise.all(made.value.map((x: Json) => load(x.id)));
    expect(orders.map((o) => [o.deviceName, o.status, o.storagePlace, o.taskId])).toEqual([1, 2, 3].map((n) => [`Kasse ${n}`, "received", "Regal 4", made.taskId]));
    // Aus der Gerätedatenbank gewählt: dieselbe Akte statt einer zweiten; fremde und schon angenommene Geräte lehnt der Server ab
    const known = (await one("INSERT INTO configuration_item (tenant_id, partner_id, number, name, type, status, serial_number) SELECT tenant_id, id, '5099901', 'Kasse 7', 'other', 'active', 'BATCH-7' FROM business_partner WHERE id = $1 RETURNING id", [bakery])).id;
    const again = await ok(batch([item(7, { ciId: known })]));
    expect((await load(again.value[0].id)).ciId).toBe(known);
    expect((await one("SELECT count(*)::int AS n FROM configuration_item WHERE serial_number = 'BATCH-7'")).n).toBe(1);
    expect((await batch([item(7, { ciId: known })])).body.error.code).toBe("REPAIR_ACTIVE");
    expect((await batch([item(9)], {}, mara)).status).toBe(403);
    expect((await batch([item(9)], {}, sued)).status).toBeGreaterThanOrEqual(404);
    expect((await batch([item(9, { symptom: "Passwort: Geheim123" })])).status).toBe(422);
  });
});

describe("Voranschlag nur aus angelegten Artikeln", () => {
  const draft = async (id: string) => (await ok(tech.get(`${R}/repairs/${id}/estimate-draft`), 200)).items as Json[];
  const send = (id: string, items: object[], who = tech) => who.call("POST", `${R}/repairs/${id}/estimates`, { items }, any);
  const refused = async (call: Promise<{ status: number; body: Json }>) => { const r = await call; return [r.status, r.body.error?.details?.[0]?.target, r.body.error?.details?.[0]?.code]; };
  const settings = async (body: object, who = nord) => who.call("PATCH", `${R}/repair-settings`, body, any);

  test("ohne Artikel, mit inaktivem oder fremdem Artikel gibt es keine Fassung", async () => {
    const id = await diagnosed(), idle = await product("none", { active: false });
    const foreign = (await one("INSERT INTO product (tenant_id, number, kind, name) SELECT id, 'S-KVA', 'service', 'Fremd' FROM tenant WHERE id <> $1 LIMIT 1 RETURNING id", [tenant])).id as string;
    const good = { productId: work, quantity: "1", unitPrice: "92" };
    expect(await refused(send(id, [good, { quantity: "1", unitPrice: "5" }]))).toEqual([422, "items/1/name", "ESTIMATE_PRODUCT_REQUIRED"]);
    expect(await refused(send(id, [{ ...good, productId: null }]))).toEqual([422, "items/0/name", "ESTIMATE_PRODUCT_REQUIRED"]);
    expect(await refused(send(id, [{ ...good, productId: foreign }]))).toEqual([422, "items/0/name", "ESTIMATE_PRODUCT_REQUIRED"]);
    expect(await refused(send(id, [{ ...good, productId: idle }]))).toEqual([422, "items/0/name", "ESTIMATE_PRODUCT_INACTIVE"]);
    // Bezeichnung und Steuerklasse nimmt der Server nicht entgegen
    for (const free of [{ name: "Freitext" }, { taxClass: "exempt" }]) expect((await send(id, [{ ...good, ...free }])).status).toBe(400);
    expect((await send(id, [good], sued)).status).toBe(404);
    expect((await load(id)).estimates).toEqual([]);
    // Auch die Datenbank nimmt keine Zeile ohne Artikel an
    await ok(send(id, [good]));
    await expect(sys.owner.query("INSERT INTO repair_estimate_item (tenant_id, estimate_id, position, kind, name, quantity, unit, unit_price, net_amount) SELECT tenant_id, id, 9, 'flat', 'Freitext', 1, 'Stück', 1, 1 FROM repair_estimate WHERE order_id = $1", [id])).rejects.toMatchObject({ code: "23514" });
  });

  test("Name, Nummer, Art, Einheit und Steuerklasse kommen aus dem Artikel", async () => {
    const id = await diagnosed(), book = await product("none", { name: "Fachbuch", unit: "Exemplar", tax_class: "reduced", stocked: false });
    await ok(send(id, [{ productId: work, description: " Netzteil tauschen ", quantity: "1", unitPrice: "100" }, { productId: book, quantity: "2", unitPrice: "50" }, { productId: flatRate, quantity: "1", unitPrice: "10" }]));
    const [e] = (await load(id)).estimates;
    expect(e).toMatchObject({ net: "210.00", gross: "237.90", items: [
      { kind: "labor", productId: work, name: "Werkstattarbeit", description: "Netzteil tauschen", unit: "Stunde", number: expect.stringMatching(/^412/) }, { kind: "part", productId: book, name: "Fachbuch", unit: "Exemplar" }, { kind: "flat", productId: flatRate },
    ] });
    // Eine spätere Umbenennung ändert die Fassung nicht
    await sys.owner.query("UPDATE product SET name = 'Fachbuch, 2. Auflage', number = 'NEU' WHERE id = $1", [book]);
    expect((await load(id)).estimates[0].items[1]).toMatchObject({ name: "Fachbuch", number: expect.stringMatching(/^R-/) });
    expect((await ok(mara.get(`${R}/portal/repairs/${id}`), 200)).estimate.items[0]).toMatchObject({ name: "Werkstattarbeit", description: "Netzteil tauschen" });
  });

  test("Vorschlag nutzt die Artikel der Einstellungen und nennt, wo einer fehlt", async () => {
    const before = await ok(nord.get(`${R}/repair-settings`), 200), part = await product(), { diagnosisProductId: fee } = before;
    expect(before).toMatchObject({ laborProductId: work, laborProductName: "Werkstattarbeit", diagnosisProductName: "Diagnosepauschale Werkstatt" });
    const id = await diagnosed({ feeCredited: false });
    await ok(post(tech, `repairs/${id}/parts`, { productId: part, quantity: "2" }));
    expect(await draft(id)).toMatchObject([
      { productId: work, name: "Werkstattarbeit", kind: "labor", quantity: "1", unit: "Stunde", unitPrice: "98.0000" }, { productId: fee, name: "Diagnosepauschale Werkstatt", kind: "charge", quantity: "1", unitPrice: "39.00" }, { productId: part, kind: "part", quantity: "2.000", unitPrice: "80.0000" },
    ]);
    await ok(post(tech, `repairs/${id}/labor`, { minutes: 20 }));
    await ok(post(tech, `repairs/${id}/charges`, { kind: "shipping", name: "Versand", amount: "9" }));
    // 20 Minuten sind aufgerundet 0,334 Stunden
    expect((await draft(id)).slice(1)).toMatchObject([{ productId: work, quantity: "0.334", unit: "Stunde" }, { productId: part }, { productId: null, name: "", label: "Versand", kind: "charge", unitPrice: "9.00" }]);
    try {
      await ok(settings({ laborProductId: null, diagnosisProductId: null }), 200);
      expect((await draft(id)).slice(0, 2)).toMatchObject([{ productId: null, name: "", label: "Diagnosepauschale" }, { productId: null, name: "", label: "Werkstattarbeit", unit: "Std." }]);
      // Arbeit wird nach Stunden angesetzt, deshalb passt weder Ware noch eine Pauschale
      for (const wrong of [part, flatRate, randomUUID()]) expect(await refused(settings({ laborProductId: wrong }))).toEqual([422, "laborProductId", "REPAIR_LABOR_PRODUCT"]);
      expect(await refused(settings({ diagnosisProductId: randomUUID() }))).toEqual([422, "diagnosisProductId", "ESTIMATE_PRODUCT_REQUIRED"]);
    } finally { await ok(settings({ laborProductId: work, diagnosisProductId: fee }), 200); }
  });

  test("ein gewählter Artikel bringt den Preis dieses Kunden mit", async () => {
    const id = await diagnosed(), part = await product(), at = (productId: string, who = tech) => who.get(`${R}/repairs/${id}/estimate-products/${productId}`);
    expect(await ok(at(part), 200)).toMatchObject({ productId: part, kind: "part", unit: "Stück", unitPrice: "80.0000", taxClass: "standard" });
    await sys.owner.query("INSERT INTO product_price (tenant_id, product_id, partner_id, discount_percent) VALUES ($1,$2,$3,10)", [tenant, part, bakery]);
    expect((await ok(at(part), 200)).unitPrice).toBe("72.0000");
    // Für Arbeit gilt der Stundensatz der Reparatur, hier die Preisregel des Kunden statt des Artikelpreises von 92
    expect((await ok(at(work), 200)).unitPrice).toBe("98.0000");
    expect([(await at(part, mara)).status, (await at(part, sued)).status, (await at(randomUUID())).status]).toEqual([403, 404, 404]);
  });
});

describe("Voranschlag und Teile gehören zusammen", () => {
  const path = (id: string) => `${R}/repairs/${id}/estimate-draft`;
  const at = async (id: string, who = tech) => (await ok(who.get(path(id)), 200)) as Json;
  const save = (id: string, items: object[], version: number, who = tech) => who.call("PUT", path(id), { items }, { "if-match": `W/"${version}"` });
  const accept = async (id: string) => { const e = (await load(id)).estimates[0]; return ok(post(tech, `repair-estimates/${e.id}/decision`, { decision: "accept", name: "Mara Lindental", sha256: e.sha256, channel: "phone" }), 200); };
  const state = async (id: string) => (await load(id)).parts.map((x: Json) => [x.productId, x.quantity, x.unitPrice, x.requested]);

  test("Arbeitsstand sichern, ersetzen, verwerfen; ausgestellt ist er weg", async () => {
    const id = await diagnosed(), part = await product(), lines = [{ productId: work, description: "Netzteil tauschen", quantity: "1.5", unitPrice: "98" }, { productId: part, quantity: "2", unitPrice: "75" }, { label: "Versand", quantity: "1", unitPrice: "9" }];
    expect(await at(id)).toMatchObject({ version: 0, stored: false });
    expect((await tech.call("PUT", path(id), { items: lines })).status).toBe(428);
    expect((await ok(save(id, lines, 0), 200)).version).toBe(1);
    expect(await at(id)).toMatchObject({ version: 1, stored: true, net: "306.00", nets: ["147.00", "150.00", "9.00"], items: [{ name: "Werkstattarbeit", description: "Netzteil tauschen", quantity: "1.500" }, { productId: part, stocked: true, unit: "Stück" }, { productId: null, label: "Versand" }], totals: { net: "306.00", gross: "364.14" } });
    expect((await load(id)).estimateDraft).toBe(true);
    expect((await save(id, lines, 0)).status).toBe(412);
    expect((await ok(tech.get(`${path(id)}?suggest=true`), 200)).items).toHaveLength(1);
    // Arbeitsstand und Einkaufspreise bleiben unter sich
    expect([(await mara.get(path(id))).status, (await sued.get(path(id))).status, (await save(id, lines, 1, sued)).status]).toEqual([403, 404, 404]);
    expect((await save(id, [{ quantity: "1", unitPrice: "1" }], 1)).body.error.details[0]).toMatchObject({ target: "items/0/name", code: "ESTIMATE_PRODUCT_REQUIRED" });
    const calculate = async (who: typeof tech) => (await ok(who.call("POST", `${R}/repairs/${id}/estimate-calculate`, { items: lines.slice(0, 2).map(({ description: _d, ...x }: Json) => x) }), 200)) as Json;
    expect((await calculate(nord)).totals).toMatchObject({ net: "297.00", withoutCost: expect.any(Number) });
    expect((await ok(save(id, [], 1), 200)).version).toBe(0);
    expect((await at(id)).stored).toBe(false);
    await ok(save(id, lines.slice(0, 2), 0), 200);
    await estimate(id, lines.slice(0, 2));
    expect([(await load(id)).estimateDraft, (await at(id)).stored]).toEqual([false, false]);
  });

  test("Zusage plant die Teile ein: neu, Menge erhöht, Preis vereinbart, mehr Geplantes bleibt", async () => {
    const id = await diagnosed(), [fresh, more, less, book] = [await product(), await product(), await product(), await product("none", { stocked: false })];
    await ok(post(tech, `repairs/${id}/parts`, { productId: more, quantity: "1" }));
    await ok(post(tech, `repairs/${id}/parts`, { productId: less, quantity: "3" }));
    await estimate(id, [{ productId: work, quantity: "4", unitPrice: "98" }, { productId: fresh, quantity: "2", unitPrice: "70" }, { productId: more, quantity: "2", unitPrice: "80" }, { productId: less, quantity: "3", unitPrice: "60" }, { productId: book, quantity: "1", unitPrice: "20" }]);
    // Ausgestellt heißt noch nicht zugesagt: Bestellt wird erst danach, außer jemand plant schon vorher ein
    expect(await state(id)).toHaveLength(2);
    await accept(id);
    const now = await load(id), by = (p: string) => now.parts.find((x: Json) => x.productId === p);
    expect(now.status).toBe("parts");
    expect(now.approval).toMatchObject({ authorised: true, overBudget: false });
    expect(now.parts).toHaveLength(4);
    expect([by(fresh), by(more), by(less)]).toMatchObject([{ quantity: "2.000", unitPrice: "70.0000", requested: "2.000" }, { quantity: "2.000", requested: "2.000" }, { quantity: "3.000", unitPrice: "60.0000", requested: "3.000" }]);
    expect((await ok(post(tech, `repairs/${id}/estimate-parts`), 200)).planned).toBe(0);
  });

  test("Zusage legt auch nicht lagergeführte Ware als Teil an, macht daraus einen Bestellvorschlag und sagt dem Einkauf Bescheid", async () => {
    const id = await diagnosed(), free = await product("none", { stocked: false }), busy = await product("none", { stocked: false });
    // Steht der Artikel ohne Bestand in einer laufenden Bestellung, bleibt seine Führung, wie sie ist
    await sys.owner.query("WITH t AS (SELECT tenant_id FROM product WHERE id = $1), o AS (INSERT INTO purchase_order (tenant_id, number, order_date, supplier_id, currency) SELECT t.tenant_id, 'KVA-LAUFEND', (now() AT TIME ZONE 'Europe/Berlin')::date, (SELECT id FROM business_partner b WHERE b.tenant_id = t.tenant_id AND b.is_supplier LIMIT 1), 'EUR' FROM t RETURNING tenant_id, id) INSERT INTO purchase_order_item (tenant_id, order_id, position, product_id, name, unit, quantity, unit_price, net_amount) SELECT tenant_id, id, 1, $1, 'Laufend', 'Stück', 1, 1, 1 FROM o", [busy]);
    await estimate(id, [{ productId: work, quantity: "1", unitPrice: "98" }, { productId: free, quantity: "2", unitPrice: "70" }, { productId: busy, quantity: "1", unitPrice: "10" }]);
    await accept(id);
    const now = await load(id);
    expect([now.status, await state(id)]).toEqual(["parts", [[free, "2.000", "70.0000", "2.000"]]]);
    expect((await all("SELECT stocked FROM product WHERE id = ANY($1::uuid[]) ORDER BY id = $2", [[free, busy], busy])).map((x) => x.stocked)).toEqual([true, false]);
    expect(await all("SELECT source, status, quantity::text FROM purchase_request WHERE repair_order_id = $1", [id])).toEqual([{ source: "repair", status: "open", quantity: "2.000" }]);
    await sys.worker.drain();
    expect((await all("SELECT DISTINCT data->>'count' AS n FROM notification WHERE event = 'parts_to_order' AND data->>'route' = $1", [`workshop/repairs/${id}`]))).toEqual([{ n: "1" }]);
    expect((await all("SELECT 1 FROM repair_event WHERE order_id = $1 AND note LIKE 'Nicht eingeplant:%'", [id])).length).toBe(1);
  });

  test("Teile vor der Zusage einplanen, Ablehnung plant nichts, ein Teil steht nur einmal", async () => {
    const id = await diagnosed(), part = await product(), line = { productId: part, quantity: "1", unitPrice: "80" };
    const twice = await tech.call("POST", `${R}/repairs/${id}/estimates`, { items: [line, line] }, any);
    expect([twice.status, twice.body.error.details[0].code, twice.body.error.details[0].target]).toEqual([422, "ESTIMATE_PART_TWICE", "items/1/name"]);
    await estimate(id, [line]);
    const e = (await load(id)).estimates[0];
    await ok(post(tech, `repair-estimates/${e.id}/decision`, { decision: "reject", name: "M", sha256: e.sha256, channel: "phone" }), 200);
    expect(await state(id)).toEqual([]);
    await ok(save(id, [line], 0), 200);
    expect((await ok(post(tech, `repairs/${id}/estimate-parts`), 200)).planned).toBe(1);
    expect(await state(id)).toEqual([[part, "1.000", "80.0000", "1.000"]]);
    expect([(await post(mara, `repairs/${id}/estimate-parts`)).status, (await post(sued, `repairs/${id}/estimate-parts`)).status]).toEqual([403, 404]);
    const facts = await ok(tech.get(`${R}/repairs/${id}/estimate-products/${part}/facts?quantity=2`), 200);
    expect(facts).toMatchObject({ id: part, stocked: true, stock: { available: expect.any(String) } });
  });
});

describe("Freigabe bei der Annahme", () => {
  const line = async (price: string) => ({ productId: flatRate, quantity: "1", unitPrice: price });
  const send = async (id: string, price: string) => estimate(id, [await line(price)]);
  test("nimmt einen Voranschlag bis zur Grenze ohne Rückfrage an und plant seine Teile ein", async () => {
    const part = await product();
    await opening(part, "1");
    const id = await diagnosed({ budgetLimit: "250.00" });
    const sent = await estimate(id, [await line("170"), { productId: part, quantity: "1", unitPrice: "80" }]);
    expect(sent.accepted).toBe(true);
    const o = await load(id);
    expect(o).toMatchObject({ status: "in_repair", version: sent.version, approval: { authorised: true, overBudget: false } });
    expect(o.estimates[0]).toMatchObject({ status: "accepted", decision: "accept", channel: "limit", decidedBy: "Freigabe bei Annahme" });
    expect(o.parts[0]).toMatchObject({ productId: part, quantity: "1.000", reserved: "1.000" });
    expect(o.events.map((e: Json) => e.to)).not.toContain("waiting_approval");
    expect(o.events.find((e: Json) => e.kind === "decision").note).toContain("250,00 €");
    expect((await ok(mara.call("GET", `${R}/portal/repairs/${id}`), 200)).estimate).toMatchObject({ status: "accepted", covered: true, decidable: false });
  });
  test("darüber und ohne Grenze entscheidet der Kunde", async () => {
    for (const more of [{ budgetLimit: "100.00" }, {}]) {
      const id = await diagnosed(more), sent = await send(id, "100.01");
      expect(sent.accepted).toBe(false);
      expect(await load(id)).toMatchObject({ status: "waiting_approval", estimates: [{ status: "sent" }] });
    }
  });
  test("ein später angehobener Betrag nimmt den wartenden Voranschlag an; von außen geht dieser Weg nicht", async () => {
    const id = await diagnosed({ budgetLimit: "100.00" }), sent = await send(id, "180"), sha256 = (await load(id)).estimates[0].sha256;
    expect((await post(tech, `repair-estimates/${sent.id}/decision`, { decision: "accept", name: "X", channel: "limit", sha256 })).status).toBe(400);
    await ok(patch(id, { budgetLimit: "150.00" }), 200);
    expect((await load(id)).status).toBe("waiting_approval");
    const { version } = await ok(patch(id, { budgetLimit: "180.00" }), 200);
    expect(await load(id)).toMatchObject({ status: "in_repair", version, estimates: [{ status: "accepted", channel: "limit" }] });
  });
});

describe("Reparatur vor Ort", () => {
  const visit = async (id: string, expected = 201) => ok(post(tech, `repairs/${id}/visit`), expected);
  const activity = async () => (await one("SELECT id FROM activity_type WHERE tenant_id = $1 AND billable ORDER BY name LIMIT 1", [tenant])).id;
  let shift = 0;
  const book = async (orderId: string) => {
    const end = Date.now() - 3_600_000 * 3 * ++shift, entry = randomUUID();
    const { id } = await ok(tech.call("POST", `${R}/time-entries`, { id: entry, activityTypeId: await activity(), orderId, segments: [{ kind: "work", startedAt: new Date(end - 3_600_000).toISOString(), endedAt: new Date(end).toISOString() }] }));
    return id as string;
  };
  const release = (id: string, decision = "release", note = "") => nord.call("POST", `${R}/time-entries/${id}/decision`, { decision, note }, any);
  const bills = async (order: string) => all("SELECT 1 FROM billable_item WHERE reference_type = 'service_order' AND reference_id = $1 AND status <> 'cancelled'", [order]);

  test("legt einen Serviceauftrag mit Kunde, Gerät und Verweis an und nimmt beim zweiten Mal denselben", async () => {
    const ci = await device(), id = await diagnosed({ ciId: ci, customerOrderNo: "B-77" }), made = await visit(id);
    expect(made.number).toMatch(/^15\d{5}$/);
    expect((await visit(id, 200)).id).toBe(made.id);
    expect(await one("SELECT repair_id, partner_id, customer_order_no, type FROM service_order WHERE id = $1", [made.id])).toEqual({ repair_id: id, partner_id: bakery, customer_order_no: "B-77", type: "onsite" });
    expect(await all("SELECT ci_id FROM service_order_ci WHERE order_id = $1", [made.id])).toEqual([{ ci_id: ci }]);
    expect((await load(id)).visits).toMatchObject([{ id: made.id, status: "new", startsAt: null }]);
    expect((await mara.call("POST", `${R}/repairs/${id}/visit`, {}, any)).status).toBe(403);
    expect((await sued.call("POST", `${R}/repairs/${id}/visit`, {}, any)).status).toBe(404);
  });
  test("die Zeit des Termins rechnet allein die Reparatur ab, auch wenn sie noch nicht freigegeben ist", async () => {
    const id = await diagnosed(), { id: order } = await visit(id), first = await book(order);
    expect((await release(first)).status).toBe(204);
    expect((await load(id)).labor).toMatchObject([{ timeEntryId: first, minutes: 60 }]);
    // Zurückgenommen zählt sie nicht mehr
    expect((await release(first, "withdraw", "falsch")).status).toBe(204);
    expect((await load(id)).labor).toEqual([]);
    expect((await release(first)).status).toBe(204);
    const second = await book(order);
    await ok(status(id, "in_repair"), 200);
    await ok(patch(id, { workSummary: "Vor Ort behoben" }), 200);
    await ok(status(id, "quality"), 200);
    await ok(status(id, "ready", {}, nord), 200);
    expect((await load(id)).labor.map((l: Json) => l.timeEntryId).sort()).toEqual([first, second].sort());
    expect((await billed(id)).filter((b) => b.source === "repair_labor")).toHaveLength(2);
    expect(await bills(order)).toEqual([]);
    expect((await release(first, "withdraw", "zu spät")).status).toBe(409);
  });
  test("mit angenommenem Voranschlag kostet die Fahrt nicht extra", async () => {
    const id = await diagnosed({ budgetLimit: "300.00" });
    await estimate(id, [{ productId: work, quantity: "2", unitPrice: "95" }]);
    const { id: order } = await visit(id), time = await book(order);
    await release(time);
    const o = await load(id);
    expect(o.net).toBe("190.00");
    expect(o.estimateState).toMatchObject({ plannedMinutes: 120, bookedMinutes: 60 });
    expect(await bills(order)).toEqual([]);
  });
});
