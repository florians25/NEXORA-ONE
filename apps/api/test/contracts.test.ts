import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { localDay, sumOf } from "@nexora/domain";
import type { Principal } from "../src/db.ts";
import { creditAccount, lockAccount, postEntry } from "../src/modules/contracts/accounts.ts";
import { planContracts } from "../src/modules/contracts/billing.ts";
import { createSupplierInvoice } from "../src/modules/erp.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

/* eslint-disable @typescript-eslint/no-explicit-any -- Antworten der API werden Feld für Feld geprüft */
let sys: TestSystem;
let nord: TestClient, sued: TestClient, mara: TestClient, voss: TestClient, tech: TestClient, books: TestClient;
let owner: Principal, bakery: string, office: string, consumer: string, supplier: string, onsite: string, remote: string;
const O = "/odata/v4", R = "/api/v1", any = { "if-match": "*" };
beforeAll(async () => {
  sys = await startTestSystem();
  [nord, sued, mara, voss, tech, books] = await Promise.all(["inhaber@nordlicht.example", "inhaber@suedwind.example", "mara@lindental.example", "h.voss@voss-partner.example", "technik@nordlicht.example", "buchhaltung@nordlicht.example"].map((e) => sys.login(e))) as
    [TestClient, TestClient, TestClient, TestClient, TestClient, TestClient];
  const partners = (await nord.get(`${O}/BusinessPartners?$select=ID,Name`)).body.value as { ID: string; Name: string }[];
  [bakery, office, consumer, supplier] = ["Bäckerei", "Kanzlei", "Tarek", "Serverwerk"].map((n) => partners.find((p) => p.Name.includes(n))!.ID) as [string, string, string, string];
  const types = (await nord.get(`${O}/ActivityTypes`)).body.value;
  [onsite, remote] = ["Service vor Ort", "Fernwartung"].map((n) => types.find((t: { Name: string }) => t.Name === n).ID) as [string, string];
  const m = (await sys.owner.query("SELECT m.tenant_id, m.user_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@nordlicht.example'")).rows[0];
  owner = { tenantId: m.tenant_id, userId: m.user_id, membershipId: "", partnerId: null, permissions: new Set() };
});
afterAll(() => sys?.stop());

const ok = (res: { status: number; body: any }, status = 201) => { expect([res.status, res.body?.error ?? null]).toEqual([status, null]); return res.body; };
const post = (url: string, body: object = {}, who = nord) => who.call("POST", `${R}/${url}`, body, any);
/** Eigener Kunde je Test, damit Läufe und Verträge einander nicht berühren. */
const customer = async (name = "Testkunde", more: object = {}) => ok(await nord.call("POST", `${O}/BusinessPartners`, { Name: `${name} ${randomUUID().slice(0, 6)}`, IsCustomer: true, ...more })).ID as string;
const contract = async (partnerId: string, more: object = {}) => ok(await nord.call("POST", `${O}/Contracts`, { PartnerID: partnerId, Title: "Testvertrag", StartDate: "2025-01-01", ...more })).ID as string;
const item = async (contractId: string, more: object = {}) => ok(await post(`contracts/${contractId}/items`, { name: "Leistung", proration: "daily", unitPrice: "100", ...more })).id as string;
const account = async (contractId: string, more: object = {}) => ok(await nord.call("POST", `${O}/ContractAccounts`, { ContractID: contractId, Name: "Budget", Unit: "money", ...more })).ID as string;
const activate = async (contractId: string, body: object = {}) => ok(await post(`contracts/${contractId}/activate`, body), 204);
const overview = async (contractId: string, who = nord) => ok(await who.get(`${R}/contracts/${contractId}/overview`), 200);
const credit = (accountId: string, amount: string, key: string = randomUUID()) => sys.db.asPrincipal(owner, (c) => creditAccount(c, owner, { accountId, amount, key, bookedOn: "2025-01-02", document: { type: "invoice", id: randomUUID(), label: "RE-1" } }));
const run = async (contractId: string, asOf: string) => {
  const { id } = ok(await post("billing-runs", { asOf, contractId }));
  const preview = ok(await nord.get(`${R}/billing-runs/${id}`), 200);
  if (preview.lineCount) { ok(await post(`billing-runs/${id}/approve`), 204); await sys.worker.drain(); }
  return { id: id as string, preview, result: ok(await nord.get(`${R}/billing-runs/${id}`), 200) };
};
const billables = async (partnerId: string) => (await sys.owner.query("SELECT name, quantity, unit_price, net_amount, status, block_reason, source_key, cost_amount, service_from::text AS f, service_to::text AS t FROM billable_item WHERE partner_id = $1 AND status <> 'cancelled' ORDER BY service_from, source_key", [partnerId])).rows;
const entries = async (accountId: string) => (await sys.owner.query("SELECT id, type, amount, reserved, balance_after, reserved_after, document_type, document_id, document_label, rule, origin_id, service_from::text AS f, service_to::text AS t, created_by_name, approved_by_name FROM contract_entry WHERE account_id = $1 ORDER BY seq", [accountId])).rows;
const balance = async (accountId: string) => (await entries(accountId)).at(-1)?.balance_after;
let bill = 0;
const invoice = async (items: { name: string; net: string; from?: string; to?: string }[], more: object = {}) => {
  const net = sumOf(items.map((i) => i.net));
  const { id } = await sys.db.asPrincipal(owner, (c) => createSupplierInvoice(c, owner, {
    supplierId: supplier, supplierNumber: `T-${++bill}`, invoiceDate: "2025-02-01", receivedOn: "2025-02-02", netTotal: net, taxTotal: "0", grossTotal: net, channel: "manual",
    items: items.map((i) => ({ name: i.name, quantity: "1", unitPrice: i.net, netAmount: i.net, taxRate: "19", serviceFrom: i.from ?? "2025-01-01", serviceTo: i.to ?? "2025-01-31" })), ...more,
  }));
  await sys.owner.query("UPDATE supplier_invoice SET status = 'approved' WHERE id = $1", [id]);
  return { id, items: (await sys.owner.query("SELECT id FROM supplier_invoice_item WHERE invoice_id = $1 ORDER BY position", [id])).rows.map((r) => r.id as string) };
};
const allocate = async (itemId: string, lines: object[], more: object = {}) => {
  const { id } = ok(await post("cost-allocations", { itemId, method: "count", basis: "Testregel", lines, ...more }));
  return { id: id as string, res: await post(`cost-allocations/${id}/approve`, {}) };
};
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const timeEntry = async (target: object, minutes: number, activityTypeId = onsite) =>
  ok(await tech.call("POST", `${R}/time-entries`, { id: randomUUID(), activityTypeId, billable: true, segments: [{ kind: "work", startedAt: ago((offset += minutes + 5)), endedAt: ago(offset - minutes) }], ...target }));
let offset = 60;
const decide = (entryId: string, decision: string, who = nord) => post(`time-entries/${entryId}/decision`, { decision, note: "Test" }, who);
const order = async (partnerId: string) => ok(await nord.call("POST", `${O}/ServiceOrders`, { PartnerID: partnerId, Title: "Einsatz" })).ID as string;
const entryOf = async (orderId: string) => (await sys.owner.query("SELECT id FROM time_entry WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1", [orderId])).rows[0].id as string;

describe("Vorschau ohne Sperre", () => {
  test("Ansicht wartet nicht auf eine laufende Buchung und rechnet wie der Abrechnungslauf", async () => {
    const partner = await customer(), k = await contract(partner), a = await account(k, { PlannedAmount: 1200, GrantAmount: 60, GrantIntervalMonths: 1 }), other = await contract(await customer());
    await item(k, { settlement: "account", accountId: a });
    await item(k, { name: "Pauschale", unitPrice: "30" });
    await item(other, { unitPrice: "7" });
    await activate(k); await activate(other);
    await credit(a, "50");
    const plans = (ids: string[]) => sys.db.asPrincipal(owner, (c) => planContracts(c, ids, "2025-03-31"));
    const blocker = await sys.owner.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT 1 FROM contract WHERE id = $1 FOR UPDATE", [k]);
      await blocker.query("SELECT 1 FROM contract_account WHERE id = $1 FOR UPDATE", [a]);
      const [first, second] = await plans([k, other]);
      expect([first!.contract.id, second!.contract.id]).toEqual([k, other]);
      expect(second!.lines.map((l) => l.amount)).toEqual(["7.00", "7.00", "7.00"]);
      expect(first).toEqual((await plans([k]))[0]);
    } finally { await blocker.query("ROLLBACK"); blocker.release(); }
    const seen = ok(await nord.get(`${R}/contracts/${k}/preview?asOf=2025-03-31`), 200).value as any[];
    const { preview, result } = await run(k, "2025-03-31");
    const line = (l: any) => [l.kind, l.name, l.periodKey, l.amount, l.excess ?? l.excessAmount];
    expect(seen.map(line).sort()).toEqual(preview.lines.map(line).sort());
    expect(result.lines.every((l: any) => l.status === "done")).toBe(true);
    expect((await plans([k]))[0]!.lines).toEqual([]);
    expect((await nord.get(`${R}/contracts/${randomUUID()}/preview`)).status).toBe(404);
  });
});

describe("Akzeptanzfälle 12.1", () => {
  test("Jahreszahlung mit zwölf Perioden: 1.200 € werden monatlich um 100 € verbraucht", async () => {
    const partner = await customer(), k = await contract(partner), a = await account(k, { PlannedAmount: 1200 });
    await item(k, { settlement: "account", accountId: a });
    await activate(k);
    await credit(a, "1200");
    const { preview, result } = await run(k, "2025-12-31");
    expect(preview).toMatchObject({ status: "preview", lineCount: 12, invoiceTotal: "0.00", accountTotal: "1200.00" });
    expect(result.status).toBe("done");
    const journal = await entries(a);
    expect(journal.slice(1).map((e) => e.balance_after)).toEqual(["1100.00", "1000.00", "900.00", "800.00", "700.00", "600.00", "500.00", "400.00", "300.00", "200.00", "100.00", "0.00"]);
    // Verbrauch ist keine Zahlung und erzeugt keine Rechnungsposition
    expect(await billables(partner)).toEqual([]);
    expect(journal[2]).toMatchObject({ type: "consumption", rule: "agreed_price", document_type: "contract", document_id: k, f: "2025-02-01", t: "2025-02-28" });
    expect((await run(k, "2025-12-31")).preview.lineCount).toBe(0);
  });

  test("Beginn am 15. eines Monats: erste Periode taggenau, danach voll", async () => {
    const partner = await customer(), k = await contract(partner, { StartDate: "2025-01-15" });
    await item(k);
    await activate(k);
    await run(k, "2025-02-01");
    expect(await billables(partner)).toMatchObject([
      { net_amount: "54.84", f: "2025-01-15", t: "2025-01-31", quantity: "1.000" }, { net_amount: "100.00", f: "2025-02-01", t: "2025-02-28", unit_price: "100.0000" },
    ]);
  });

  test("Vorzeitige Kündigung: bereits berechnete Zeit nach dem Ende wird gutgeschrieben, danach entsteht nichts mehr", async () => {
    const partner = await customer(), k = await contract(partner, { MinTermMonths: 12, RenewalMonths: 12, NoticeCount: 3 });
    await item(k, { intervalMonths: 12, unitPrice: "1200" });
    await activate(k);
    await run(k, "2025-01-01");
    const early = { receivedOn: "2025-05-02", endsOn: "2025-06-30", by: "customer", reason: "Geschäftsaufgabe" };
    expect((await post(`contracts/${k}/terminate`, early)).body.error.details[0]).toMatchObject({ target: "endsOn", code: "NOTICE_PERIOD" });
    ok(await post(`contracts/${k}/terminate`, { ...early, extraordinary: true }), 204);
    await run(k, "2025-12-31");
    expect(await billables(partner)).toMatchObject([{ net_amount: "1200.00" }, { net_amount: "-604.93", source_key: expect.stringContaining("/r2/") }]); // 184 von 365 Tagen
    expect((await run(k, "2026-01-01")).preview.lineCount).toBe(0);
    expect((await overview(k)).status).toBe("ended");
  });

  test("Tarif- und Seat-Wechsel: künftige Änderung teilt die Periode, rückwirkende ergibt eine Differenzzeile", async () => {
    const partner = await customer(), k = await contract(partner), i = await item(k, { quantity: "10", unitPrice: "20", unit: "Platz" });
    await activate(k);
    ok(await post(`contracts/${k}/items/${i}/change`, { validFrom: "2025-02-15", quantity: "14", reason: "Vier neue Plätze" }), 204);
    await run(k, "2025-02-28");
    expect((await billables(partner)).map((b) => [b.net_amount, b.f])).toEqual([["200.00", "2025-01-01"], ["100.00", "2025-02-01"], ["140.00", "2025-02-15"]]);
    // Rückwirkend: ab 1. Januar galt schon der neue Tarif
    ok(await post(`contracts/${k}/items/${i}/change`, { validFrom: "2025-01-01", unitPrice: "22", reason: "Tarif falsch erfasst" }), 204);
    const { preview } = await run(k, "2025-02-28");
    expect(preview.lines.map((l: any) => [l.kind, l.periodKey, l.revision, l.amount])).toEqual([["correction", "2025-01-01", 2, "20.00"], ["correction", "2025-02-01", 2, "10.00"]]);
    expect(preview.lines[0].description).toContain("neu 220,00 €, bisher 200,00 €");
    expect(sumOf((await billables(partner)).map((b) => b.net_amount))).toBe("470.00");
    const detail = await overview(k);
    expect(detail.history.map((h: any) => h.change)).toEqual(["item_changed", "item_changed", "activation"]);
    expect(detail.items[0].versions).toHaveLength(2);
    expect(detail.monthlyValue).toBe("280.00"); // 14 × 20: die Fassung ab 15. Februar gilt weiter
  });

  test("Restcent und Schaltjahr: geteilter Februar 2024 ergibt exakt den Monatspreis", async () => {
    const partner = await customer(), k = await contract(partner, { StartDate: "2024-02-01" }), i = await item(k, { unitPrice: "99.99" });
    await activate(k);
    for (const validFrom of ["2024-02-10", "2024-02-20"]) ok(await post(`contracts/${k}/items/${i}/change`, { validFrom, quantity: "1", reason: "Nur neue Bezeichnung" }), 204);
    await run(k, "2024-02-29");
    const rows = await billables(partner);
    expect(rows.map((b) => [b.f, b.t])).toEqual([["2024-02-01", "2024-02-09"], ["2024-02-10", "2024-02-19"], ["2024-02-20", "2024-02-29"]]);
    expect(rows.map((b) => b.net_amount)).toEqual(["31.03", "34.48", "34.48"]);
    expect(sumOf(rows.map((b) => b.net_amount))).toBe("99.99");
  });

  test("Teilzahlung: jede Rate einzeln und nur einmal; offener Rest bleibt sichtbar", async () => {
    const k = await contract(await customer()), a = await account(k, { PlannedAmount: 1200 });
    const first = await credit(a, "500", "zahlung-1"), again = await credit(a, "500", "zahlung-1");
    expect([first.created, again.created, again.id]).toEqual([true, false, first.id]);
    await expect(credit(a, "400", "zahlung-1")).rejects.toThrow("DUPLICATE"); // gleicher Schlüssel, anderer Betrag
    await credit(a, "300", "zahlung-2");
    expect((await overview(k)).accounts[0]).toMatchObject({ balance: "800.00", paid: "800.00", outstanding: "400.00", plannedAmount: "1200.00" });
  });

  test("Getrennt gebuchte 80-EUR-Lieferantenkosten bei 100-EUR-Verbrauch: Marge 20 €, Kunde unberührt", async () => {
    const partner = await customer(), k = await contract(partner), a = await account(k), i = await item(k, { settlement: "account", accountId: a, plannedCost: "75", supplierId: supplier });
    await activate(k);
    await credit(a, "1200");
    const { items: [server] } = await invoice([{ name: "Server", net: "80.00" }]);
    // Die Eingangsrechnung allein bewirkt nichts beim Kunden
    expect([await balance(a), await billables(partner)]).toEqual(["1200.00", []]);
    expect((await allocate(server!, [{ partnerId: partner, contractId: k, contractItemId: i }])).res.status).toBe(204);
    expect([await balance(a), await billables(partner)]).toEqual(["1200.00", []]);
    await run(k, "2025-01-31");
    expect(await balance(a)).toBe("1100.00");
    const margin = (await sys.owner.query("SELECT (SELECT sum(amount) FROM billing_run_line WHERE contract_id = $1 AND status = 'done') AS revenue, (SELECT sum(l.amount) FROM cost_allocation_line l WHERE l.contract_id = $1) AS cost", [k])).rows[0];
    expect(margin).toEqual({ revenue: "100.00", cost: "80.00" });
  });

  test("Vertraglich vereinbarter Ist-Kosten-Fall: freigegebene Kosten zuzüglich Aufschlag bestimmen den Verbrauch", async () => {
    const partner = await customer(), k = await contract(partner), a = await account(k), i = await item(k, { priceModel: "cost_plus", markupPercent: "25", settlement: "account", accountId: a });
    const agreed = await item(k, { name: "Festpreis" });
    await activate(k);
    await credit(a, "500");
    const { items: [cloud, rest] } = await invoice([{ name: "Cloud", net: "80.00" }, { name: "Nicht weiterberechenbar", net: "11.00" }]);
    const target = { partnerId: partner, contractId: k, contractItemId: i, rechargeable: true };
    // Weiterberechnen verlangt eine Ist-Kosten-Position
    expect((await post("cost-allocations", { itemId: cloud, method: "count", basis: "x", lines: [{ ...target, contractItemId: agreed }] })).body.error.details[0].code).toBe("NOT_RECHARGEABLE");
    const draft = ok(await post("cost-allocations", { itemId: cloud, method: "count", basis: "Allein genutzt", lines: [target] }));
    expect((await run(k, "2025-01-31")).preview.lines.filter((l: any) => l.settlement === "account")).toEqual([]); // Entwurf zählt nicht
    ok(await post(`cost-allocations/${draft.id}/approve`), 204);
    await allocate(rest!, [{ ...target, rechargeable: false }]);
    await run(k, "2025-01-31");
    expect((await entries(a)).at(-1)).toMatchObject({ type: "consumption", amount: "-100.00", balance_after: "400.00", rule: "cost_plus" });
  });

  test("Auf drei Kunden gesplittete Anbieterrechnung: Summe stimmt auf den Cent, Regel ist nachgewiesen", async () => {
    const partners = [await customer("A"), await customer("B"), await customer("C")];
    const { id, items: [cloud] } = await invoice([{ name: "Cloudpaket", net: "100.00" }]);
    const targets = await Promise.all(partners.map(async (partnerId) => ({ partnerId, contractId: await contract(partnerId) })));
    const { res } = await allocate(cloud!, targets, { basis: "Zu gleichen Teilen" });
    expect(res.status).toBe(204);
    const view = ok(await nord.get(`${R}/cost-allocations/items/${cloud}`), 200);
    expect(view.allocations[0].lines.map((l: any) => l.amount)).toEqual(["33.34", "33.33", "33.33"]);
    expect(view).toMatchObject({ cost: "100.00", allocated: "100.00", open: "0.00" });
    expect(view.allocations[0]).toMatchObject({ basis: "Zu gleichen Teilen", method: "count", approvedByName: "Kim Petersen" });
    expect((await sys.owner.query("SELECT count(*)::int AS n FROM document_flow WHERE from_type = 'supplier_invoice' AND from_id = $1 AND to_type = 'contract'", [id])).rows[0].n).toBe(3);
    // Nochmals zuordnen geht nicht; nach Menge und Laufzeit rechnet der Server selbst
    expect((await post("cost-allocations", { itemId: cloud, method: "count", basis: "x", lines: targets })).body.error.code).toBe("ALLOCATION_MISMATCH");
    const other = await invoice([{ name: "Lizenzen", net: "90.00" }, { name: "Anteilige Laufzeit", net: "31.00" }]);
    await allocate(other.items[0]!, targets.map((t, i) => ({ ...t, weight: ["1", "2", "6"][i] })), { method: "quantity", basis: "Anzahl Benutzer" });
    await allocate(other.items[1]!, [{ ...targets[0], serviceFrom: "2025-01-01", serviceTo: "2025-01-10" }, { ...targets[1], serviceFrom: "2025-01-11", serviceTo: "2025-01-31" }], { method: "duration", basis: "Nutzungstage" });
    const amounts = async (itemId: string) => ok(await nord.get(`${R}/cost-allocations/items/${itemId}`), 200).allocations[0].lines.map((l: any) => l.amount);
    expect([await amounts(other.items[0]!), await amounts(other.items[1]!)]).toEqual([["10.00", "20.00", "60.00"], ["10.00", "21.00"]]);
  });

  test("Lieferantengutschrift: Rückbelastung nach alter Verteilung, Ist-Kosten-Verbrauch wird nachberechnet", async () => {
    const partner = await customer(), k = await contract(partner), i = await item(k, { priceModel: "cost_plus", markupPercent: "10" });
    await activate(k);
    const original = await invoice([{ name: "Speicher", net: "200.00" }]);
    await allocate(original.items[0]!, [{ partnerId: partner, contractId: k, contractItemId: i, rechargeable: true }]);
    await run(k, "2025-01-31");
    const credited = await invoice([{ name: "Speicher", net: "50.00" }], { kind: "credit_note", invoiceDate: "2025-03-01" });
    await sys.owner.query("UPDATE supplier_invoice SET corrects_id = $2 WHERE id = $1", [credited.id, original.id]);
    const { cost, suggestion } = ok(await nord.get(`${R}/cost-allocations/items/${credited.items[0]}`), 200);
    expect(cost).toBe("-50.00");
    expect(suggestion.lines).toMatchObject([{ contractItemId: i, rechargeable: true, serviceFrom: "2025-01-01" }]);
    const { partnerId, contractId, contractItemId, rechargeable, serviceFrom, serviceTo } = suggestion.lines[0];
    expect((await allocate(credited.items[0]!, [{ partnerId, contractId, contractItemId, rechargeable, serviceFrom, serviceTo }], { templateId: suggestion.template.id })).res.body.error.code).toBe("ALLOCATION_DEVIATES");
    const draft = ok(await nord.get(`${R}/cost-allocations/items/${credited.items[0]}`), 200).allocations[0];
    ok(await post(`cost-allocations/${draft.id}/approve`, { deviationNote: "Teilgutschrift wegen Ausfall" }), 204);
    await run(k, "2025-01-31");
    expect((await billables(partner)).map((b) => b.net_amount)).toEqual(["220.00", "-55.00"]);
  });

  test("Mehrverbrauch: gedeckter Teil vom Konto, Rest je Regel berechnet, zur Klärung gesperrt oder überzogen", async () => {
    for (const [rule, limit, left, open, blocked] of [["bill", 0, "0.00", "60.00", null], ["block", 0, "0.00", null, "60.00"], ["allow", 50, "-50.00", "10.00", null]] as const) {
      const partner = await customer(rule), k = await contract(partner), a = await account(k, { OverdraftRule: rule, OverdraftLimit: limit });
      await item(k, { settlement: "account", accountId: a });
      await activate(k);
      await credit(a, "40");
      expect((await run(k, "2025-01-01")).preview.lines).toMatchObject([{ amount: "100.00", excessAmount: open ?? blocked }]);
      const rows = await billables(partner);
      expect([await balance(a), rows.find((b) => b.status === "open")?.net_amount ?? null, rows.find((b) => b.status === "blocked")?.net_amount ?? null]).toEqual([left, open, blocked]);
      if (rule === "allow") {
        // Ausgleich der Überziehung über den Fakturavorrat
        ok(await post(`contract-accounts/${a}/settle-overdraft`));
        expect([await balance(a), (await billables(partner)).map((b) => b.net_amount).sort()]).toEqual(["0.00", ["10.00", "50.00"]]);
      }
    }
  });

  test("Unterbrochener Job mit Retry: erledigte Verträge bleiben, offene folgen, nichts doppelt", async () => {
    const partner = await customer(), [one, two] = [await contract(partner), await contract(partner)];
    for (const k of [one, two]) { await item(k); await activate(k); }
    await sys.owner.query(`CREATE FUNCTION test_crash() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.reference_id = '${two}' AND NEW.service_from = '2025-02-01' THEN RAISE EXCEPTION 'Stromausfall'; END IF; RETURN NEW; END $$`);
    await sys.owner.query("CREATE TRIGGER test_crash BEFORE INSERT ON billable_item FOR EACH ROW EXECUTE FUNCTION test_crash()");
    const { id } = ok(await post("billing-runs", { asOf: "2025-03-31", partnerId: partner }));
    ok(await post(`billing-runs/${id}/approve`), 204);
    await sys.worker.drain();
    // Vertrag zwei fiel mitten in der Arbeit aus: seine Transaktion ist vollständig verworfen
    expect((await billables(partner)).length).toBe(3);
    expect(ok(await nord.get(`${R}/billing-runs/${id}`), 200)).toMatchObject({ status: "running", message: expect.stringContaining("Stromausfall") });
    await sys.owner.query("DROP TRIGGER test_crash ON billable_item");
    await sys.owner.query("UPDATE job SET run_at = now() WHERE kind = 'contract.billing' AND status = 'queued'");
    await sys.worker.drain();
    const done = ok(await nord.get(`${R}/billing-runs/${id}`), 200);
    expect([done.status, done.lines.every((l: any) => l.status === "done"), (await billables(partner)).length]).toEqual(["done", true, 6]);
    // Auch eine zweite Ausführung derselben Aufgabe bucht nichts nach
    await sys.owner.query("UPDATE billing_run SET status = 'running' WHERE id = $1", [id]);
    await sys.owner.query("UPDATE job SET status = 'queued', run_at = now(), attempts = 0 WHERE kind = 'contract.billing' AND ref_id = $1", [id]);
    await sys.worker.drain();
    expect((await billables(partner)).length).toBe(6);
  });

  test("Konkurrierende Buchungen: gleichzeitige Verbräuche, Läufe und Kostenfreigaben überziehen nie", async () => {
    const partner = await customer(), k = await contract(partner), a = await account(k);
    await credit(a, "250");
    const results = await Promise.allSettled(Array.from({ length: 6 }, (_, n) => sys.db.asPrincipal(owner, async (c) => {
      const row = (await c.query("SELECT id, partner_id, contract_id FROM contract_account WHERE id = $1", [a])).rows[0];
      return postEntry(c, owner, row, { type: "consumption", amount: "-100", key: `parallel-${n}`, rule: "agreed_price", bookedOn: "2025-01-02" });
    })));
    expect([results.filter((r) => r.status === "fulfilled").length, await balance(a)]).toEqual([2, "50.00"]);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason.code).toBe("NX131");
    // Zwei Läufe über dieselben Perioden
    await item(k);
    await activate(k);
    const runs = await Promise.all([1, 2].map(() => post("billing-runs", { asOf: "2025-02-28", contractId: k })));
    for (const r of runs) ok(await post(`billing-runs/${r.body.id}/approve`), 204);
    await sys.worker.drain();
    expect((await billables(partner)).map((b) => b.net_amount)).toEqual(["100.00", "100.00"]);
    const states = await Promise.all(runs.map(async (r) => ok(await nord.get(`${R}/billing-runs/${r.body.id}`), 200).lines.map((l: any) => l.status)));
    expect(states.flat().sort()).toEqual(["done", "done", "skipped", "skipped"]);
    // Zwei Aufteilungen derselben Rechnungsposition: nur eine Freigabe gewinnt
    const { items: [server] } = await invoice([{ name: "Server", net: "80.00" }]);
    const drafts = await Promise.all([1, 2].map(async () => ok(await post("cost-allocations", { itemId: server, method: "count", basis: "x", lines: [{ partnerId: partner, contractId: k }] })).id));
    const approvals = await Promise.all(drafts.map((id) => post(`cost-allocations/${id}/approve`)));
    expect(approvals.map((r) => r.status).sort()).toEqual([204, 409]);
    expect(approvals.find((r) => r.status === 409)!.body.error.code).toBe("ALLOCATION_MISMATCH");
  });

  test("Storno und Rückerstattung: Folgebuchungen mit Ursprung, keine zweite Rechnung, jede Bewegung rückverfolgbar", async () => {
    const partner = await customer(), k = await contract(partner), a = await account(k);
    await item(k, { settlement: "account", accountId: a });
    await activate(k);
    const book = async (type: string, amount: string, extra: object = {}) => {
      const { id } = ok(await post(`contract-accounts/${a}/bookings`, { type, amount, bookedOn: "2025-01-02", documentLabel: `Beleg ${type}`, ...extra }));
      return post(`contract-bookings/${id}/decision`, { decision: "approve" }, books);
    };
    ok(await book("payment", "300", { grossAmount: "357", taxAmount: "57" }), 204);
    await run(k, "2025-01-31");
    const line = (await overview(k)).lines[0];
    ok(await post(`billing-run-lines/${line.id}/withdraw`, { reason: "Server war nicht in Betrieb" }), 204);
    expect(await balance(a)).toBe("300.00");
    // Nur freies Guthaben ist erstattbar
    expect((await book("refund", "301")).body.error.code).toBe("ACCOUNT_OVERDRAWN");
    ok(await book("refund", "300"), 204);
    const journal = await entries(a);
    expect(journal.map((e) => [e.type, e.amount, e.balance_after])).toEqual([["payment", "300.00", "300.00"], ["consumption", "-100.00", "200.00"], ["reversal", "100.00", "300.00"], ["refund", "-300.00", "0.00"]]);
    expect(journal[2]!.origin_id).toBe(journal[1]!.id);
    for (const e of journal) expect(e.rule && e.created_by_name && e.document_label).toBeTruthy();
    expect(journal[0]).toMatchObject({ approved_by_name: "Robin Sommer", document_label: "Beleg payment" });
    expect(await billables(partner)).toEqual([]);
    // Storno einer Zahlung genau einmal; Verbräuche nur an ihrem Ursprung
    ok(await post(`contract-entries/${journal[0]!.id}/reverse`, { reason: "Rücklastschrift" }));
    expect((await post(`contract-entries/${journal[0]!.id}/reverse`, { reason: "nochmal" })).status).toBe(409);
    expect((await post(`contract-entries/${journal[1]!.id}/reverse`, { reason: "x" })).body.error.code).toBe("REVERSE_AT_SOURCE");
    await expect(sys.owner.query("UPDATE contract_entry SET amount = 1 WHERE account_id = $1", [a])).rejects.toThrow(/append-only/);
    await expect(sys.owner.query("DELETE FROM contract_entry WHERE account_id = $1", [a])).rejects.toThrow(/append-only/);
    // Die zurückgenommene Periode ist wieder offen und bekommt eine neue Fassung
    expect((await run(k, "2025-01-31")).preview.lines).toMatchObject([{ kind: "regular", revision: 2, amount: "100.00", excessAmount: "100.00" }]);
  });
});

describe("Vertrag", () => {
  test("Entwurf, Aktivierung, feste Angaben, ETag und Verwerfen", async () => {
    const partner = await customer(), k = await contract(partner);
    expect((await post(`contracts/${k}/activate`)).body.error.code).toBe("CONTRACT_EMPTY");
    const i = await item(k);
    ok(await nord.call("PUT", `${R}/contracts/${k}/items/${i}`, { name: "Neu", proration: "full", unitPrice: "50", quantity: "3" }, any), 204);
    expect((await nord.call("POST", `${R}/contracts/${k}/activate`, {})).status).toBe(428);
    expect((await nord.call("POST", `${R}/contracts/${k}/activate`, {}, { "if-match": 'W/"1"' })).status).toBe(412);
    ok(await nord.call("POST", `${R}/contracts/${k}/activate`, {}, { "if-match": (await overview(k)).etag }), 204);
    expect(ok(await nord.get(`${O}/Contracts(${k})`), 200)).toMatchObject({ Status: "active", MonthlyValue: 150, Number: expect.stringMatching(/^VT-\d{6}$/), Consumer: false });
    expect((await nord.call("PATCH", `${O}/Contracts(${k})`, { StartDate: "2025-02-01" }, any)).body.error.code).toBe("CONTRACT_ACTIVE");
    expect((await nord.call("DELETE", `${R}/contracts/${k}/items/${i}`, undefined, any)).body.error.code).toBe("CONTRACT_ACTIVE");
    await expect(sys.owner.query("DELETE FROM contract_item_version WHERE item_id = $1", [i])).rejects.toThrow(/final/);
    ok(await nord.call("PATCH", `${O}/Contracts(${k})`, { NoticeCount: 6, Title: "Umbenannt" }, any), 200);
    expect((await overview(k)).history[0]).toMatchObject({ change: "terms", summary: "NoticeCount" });
    const draft = await contract(partner);
    await item(draft);
    ok(await post(`contracts/${draft}/discard`), 204);
    expect((await post(`contracts/${draft}/items`, { name: "x", proration: "daily", unitPrice: "1" })).body.error.code).toBe("CONTRACT_CLOSED");
    // Rechtsform und Rolle
    expect((await nord.call("POST", `${O}/Contracts`, { PartnerID: supplier, Title: "x", StartDate: "2025-01-01" })).body.error.details[0].code).toBe("NOT_A_CUSTOMER");
  });

  test("Verbraucher: Hinweise müssen bestätigt werden, feste Verlängerung wird nicht still angewandt", async () => {
    const k = await contract(consumer, { MinTermMonths: 12, RenewalMonths: 12, NoticeCount: 3 });
    await item(k);
    const refused = await post(`contracts/${k}/activate`);
    expect([refused.status, refused.body.error.code, refused.body.error.details.map((d: any) => d.code)]).toEqual([422, "CONSUMER_REVIEW", ["CONSUMER_BUTTON", "CONSUMER_RENEWAL", "CONSUMER_NOTICE"]]);
    await activate(k, { acknowledgeConsumer: true });
    expect(await overview(k)).toMatchObject({ consumer: true, consumerConfirmedBy: "Kim Petersen", term: { termEnd: null, renewsOn: null } });
  });

  test("Pause, Fortsetzung, Add-on, Ende einer Position und Rücknahme der Kündigung", async () => {
    const partner = await customer(), k = await contract(partner), i = await item(k, { unitPrice: "310" });
    await activate(k);
    ok(await post(`contracts/${k}/pause`, { from: "2025-01-11", reason: "Umbau" }), 204);
    expect((await overview(k)).status).toBe("paused");
    expect((await post(`contracts/${k}/pause`, { from: "2025-02-01", reason: "doppelt" })).body.error.code).toBe("PAUSE_OVERLAP");
    ok(await post(`contracts/${k}/resume`, { lastDay: "2025-01-20" }), 204);
    ok(await post(`contracts/${k}/items`, { name: "Add-on", proration: "daily", unitPrice: "28", validFrom: "2025-02-15" }));
    ok(await post(`contracts/${k}/items/${i}/end`, { validTo: "2025-01-31", reason: "Entfällt" }), 204);
    await run(k, "2025-02-28");
    expect((await billables(partner)).map((b) => [b.name, b.net_amount])).toEqual([["Leistung", "100.00"], ["Leistung", "110.00"], ["Add-on", "14.00"]]);
    ok(await post(`contracts/${k}/terminate`, { receivedOn: "2027-01-05", by: "provider", reason: "Auslauf" }), 204);
    expect((await overview(k)).termination).toMatchObject({ endsOn: "2027-02-05", by: "provider" });
    ok(await post(`contracts/${k}/withdraw-termination`, { reason: "Einigung" }), 204);
    expect((await overview(k)).termination).toBeNull();
  });

  test("Mindestmenge, Rabatt und Quartal im Voraus auf der Rechnungszeile", async () => {
    const partner = await customer(), k = await contract(partner);
    await item(k, { intervalMonths: 3, quantity: "3", minQuantity: "5", unitPrice: "10.5", discountPercent: "10" });
    await activate(k);
    await run(k, "2025-01-01");
    expect(await billables(partner)).toMatchObject([{ quantity: "5.000", unit_price: "10.5000", net_amount: "47.25", f: "2025-01-01", t: "2025-03-31" }]);
  });

  test("Zwischen Vorschau und Ausführung geänderte Zeilen werden übersprungen; berechnete bleiben unantastbar", async () => {
    const partner = await customer(), k = await contract(partner), i = await item(k);
    await activate(k);
    const { id } = ok(await post("billing-runs", { asOf: "2025-01-31", contractId: k }));
    ok(await post(`contracts/${k}/items/${i}/change`, { validFrom: "2025-01-01", unitPrice: "120", reason: "Preis" }), 204);
    ok(await post(`billing-runs/${id}/approve`), 204);
    await sys.worker.drain();
    expect(ok(await nord.get(`${R}/billing-runs/${id}`), 200).lines).toMatchObject([{ status: "skipped", message: "changed" }]);
    await run(k, "2025-01-31");
    await sys.owner.query("UPDATE billable_item SET status = 'invoiced' WHERE partner_id = $1", [partner]);
    const [line] = (await overview(k)).lines;
    expect((await post(`billing-run-lines/${line.id}/withdraw`, { reason: "x" })).body.error.code).toBe("ALREADY_INVOICED");
    ok(await post(`billing-runs/${ok(await post("billing-runs", { asOf: "2025-02-28", contractId: k })).id}/cancel`), 204);
  });
});

describe("Kontingent und Leistung", () => {
  const quota = async (more: object = {}, coverage: object = {}) => {
    const partner = await customer(), k = await contract(partner), a = await account(k, { Unit: "time", Name: "Stunden", ...more });
    ok(await nord.call("POST", `${O}/ContractCoverages`, { ContractID: k, ActivityTypeID: onsite, Mode: "quota", AccountID: a, ...coverage }));
    ok(await nord.call("POST", `${O}/ContractCoverages`, { ContractID: k, ActivityTypeID: remote, Mode: "included" }));
    await activate(k);
    await sys.owner.query("UPDATE surcharge_rule SET valid_to = valid_from"); // Zuschläge prüft ein eigener Test
    return { partner, k, a };
  };

  test("Freigabe verbraucht das Kontingent, der Überhang wird berechnet, Rücknahme storniert sauber", async () => {
    const { partner, k, a } = await quota();
    await credit(a, "90");
    const o = await order(partner);
    const before = ok(await nord.get(`${R}/contracts/coverage?orderId=${o}`), 200);
    expect(before.activities.find((x: any) => x.activityTypeId === onsite)).toMatchObject({ state: "quota", account: { free: "90.00", unit: "time" }, rate: "115.0000" });
    expect(before.activities.find((x: any) => x.activityTypeId === remote).state).toBe("included");
    expect(before.overall).toBe("mixed");
    await timeEntry({ orderId: o }, 120);
    const entryId = await entryOf(o);
    ok(await decide(entryId, "release"), 204);
    expect(await balance(a)).toBe("0.00");
    expect(await billables(partner)).toMatchObject([{ name: "Service vor Ort über Kontingent", quantity: "0.500", net_amount: "57.50", status: "open" }]);
    expect((await overview(k)).settled).toMatchObject([{ state: "over_quota", minutes: 120, consumed: "90.00", billedAmount: "57.50" }]);
    expect((await nord.get(`${R}/contracts/coverage?orderId=${o}`)).body.settled).toHaveLength(1);
    ok(await decide(entryId, "withdraw"), 204);
    expect([await balance(a), await billables(partner)]).toEqual(["90.00", []]);
    // Erneute Freigabe bucht unter neuer Kennung; auf der Rechnung ist die Rücknahme gesperrt
    ok(await decide(entryId, "release"), 204);
    expect((await billables(partner)).map((b) => b.source_key)).toEqual(["g2/excess"]);
    await sys.owner.query("UPDATE billable_item SET status = 'drafted' WHERE partner_id = $1 AND status = 'open'", [partner]);
    expect((await decide(entryId, "withdraw")).body.error.code).toBe("ALREADY_INVOICED");
    expect((await sys.owner.query("SELECT status FROM time_entry WHERE id = $1", [entryId])).rows[0].status).toBe("released");
  });

  test("Enthaltene, nicht umfasste und nicht abrechenbare Zeit; fehlender Preis wird geklärt", async () => {
    const { partner } = await quota();
    const o = await order(partner);
    await timeEntry({ orderId: o }, 30, remote);
    ok(await decide(await entryOf(o), "release"), 204);
    expect(await billables(partner)).toEqual([]);
    const other = await customer(), free = await order(other);
    await timeEntry({ orderId: free }, 60, remote);
    ok(await decide(await entryOf(free), "release"), 204);
    expect(await billables(other)).toMatchObject([{ net_amount: "98.00", quantity: "1.000" }]);
    await sys.owner.query("UPDATE hourly_rate SET valid_to = '2025-12-31' WHERE partner_id IS NULL");
    const late = await customer(), unpriced = await order(late);
    await timeEntry({ orderId: unpriced }, 60, remote);
    ok(await decide(await entryOf(unpriced), "release"), 204);
    await sys.owner.query("UPDATE hourly_rate SET valid_to = NULL WHERE partner_id IS NULL");
    expect(await billables(late)).toMatchObject([{ status: "blocked", block_reason: "Kein Stundensatz hinterlegt", net_amount: "0.00" }]);
    const [open] = ok(await nord.get(`${R}/service-settlements/open`), 200).value.filter((s: any) => s.orderId === unpriced);
    expect((await post(`service-settlements/${open.id}/resolve`, { action: "bill", reason: "x" })).body.error.code).toBe("PRICE_MISSING");
    ok(await post(`service-settlements/${open.id}/resolve`, { action: "reprice", reason: "Satz ergänzt" }), 204);
    expect(await billables(late)).toMatchObject([{ status: "open", net_amount: "98.00" }]);
  });

  test("Geldkontingent mit Reservierung: der Auftrag nutzt seine Reservierung, anderes bleibt frei", async () => {
    const partner = await customer(), k = await contract(partner), a = await account(k, { OverdraftRule: "block" });
    ok(await nord.call("POST", `${O}/ContractCoverages`, { ContractID: k, Mode: "quota", AccountID: a }));
    await activate(k);
    await credit(a, "200");
    const [mine, other] = [await order(partner), await order(partner)];
    const reserve = (orderId: string, amount: string) => post(`contract-accounts/${a}/reservations`, { orderId, amount });
    ok(await reserve(mine, "150"), 204);
    expect((await reserve(other, "60")).body.error.code).toBe("ACCOUNT_OVERDRAWN");
    await timeEntry({ orderId: other }, 60, remote);
    ok(await decide(await entryOf(other), "release"), 204);
    expect(await billables(partner)).toMatchObject([{ net_amount: "48.00", status: "blocked" }]); // 98 € bei 50 € frei
    await timeEntry({ orderId: mine }, 60, remote);
    ok(await decide(await entryOf(mine), "release"), 204);
    expect((await entries(a)).at(-1)).toMatchObject({ type: "consumption", amount: "-98.00", balance_after: "52.00", reserved_after: "52.00" });
    ok(await reserve(mine, "0"), 204);
    expect((await overview(k)).accounts[0]).toMatchObject({ balance: "52.00", reserved: "0.00", free: "52.00" });
    const [blocked] = ok(await nord.get(`${R}/service-settlements/open`), 200).value.filter((s: any) => s.orderId === other);
    ok(await post(`service-settlements/${blocked.id}/resolve`, { action: "waive", reason: "Kulanz" }), 204);
    expect(await billables(partner)).toEqual([]);
  });

  test("Zuschläge stehen als eigene Zeile; Vorrang des Vertragssatzes", async () => {
    const partner = await customer(), k = await contract(partner);
    await item(k);
    ok(await nord.call("POST", `${O}/ContractCoverages`, { ContractID: k, Mode: "excluded" }));
    await activate(k);
    ok(await nord.call("POST", `${O}/HourlyRates`, { Name: "Vertrag", Price: 80, ContractID: k, ValidFrom: "2025-01-01" }));
    await sys.owner.query("INSERT INTO surcharge_rule (tenant_id, name, kind, percent, from_time, to_time, valid_from) VALUES ($1, 'Rund um die Uhr', 'time', 30, '00:00', '24:00', '2025-01-01')", [owner.tenantId]);
    const o = await order(partner);
    await timeEntry({ orderId: o }, 60);
    ok(await decide(await entryOf(o), "release"), 204);
    await sys.owner.query("DELETE FROM surcharge_rule WHERE name = 'Rund um die Uhr'");
    expect((await billables(partner)).map((b) => [b.name, b.unit_price, b.net_amount])).toEqual([["Service vor Ort", "80.0000", "80.00"], ["Zuschlag Rund um die Uhr", "24.0000", "24.00"]]);
  });

  test("Auftragspositionen bei Fertigstellung: Kilometer, Spesen, Fremdleistung; Material nicht; Wiederöffnen storniert", async () => {
    const partner = await customer(), o = await order(partner);
    const day = localDay(Date.now(), "Europe/Berlin");
    for (const [Kind, Description, Quantity, Unit, Cost, Billable] of [["mileage", "Anfahrt", 42, "km", null, true], ["expense", "Parkhaus", 1, "Beleg", 12.5, true], ["external", "Kranwagen", 1, "Einsatz", 100, true], ["material", "Kabel", 2, "Stück", 5, true], ["expense", "Eigenanteil", 1, "Beleg", 3, false]] as const)
      ok(await tech.call("POST", `${O}/ServiceOrderPositions`, { OrderID: o, Kind, Description, Quantity, Unit, Cost, Billable, IncurredOn: day }));
    const move = (status: string) => post(`service-orders/${o}/status`, { status, workSummary: "Fertig", note: "x" }, tech);
    ok(await move("in_progress"), 204);
    ok(await move("completed"), 204);
    expect((await billables(partner)).map((b) => [b.name, b.net_amount, b.cost_amount]).sort()).toEqual([["Anfahrt", "27.30", null], ["Kranwagen", "112.00", "100.00"], ["Parkhaus", "12.50", "12.50"]]);
    ok(await move("in_progress"), 204);
    expect(await billables(partner)).toEqual([]);
    ok(await move("completed"), 204);
    expect(await billables(partner)).toHaveLength(3);
  });

  test("Periodenkontingent: Gutschrift, Verfall nur nach Klausel, Übertrag auf Folgekonto", async () => {
    const k = await contract(await customer());
    expect((await nord.call("POST", `${O}/ContractAccounts`, { ContractID: k, Name: "x", Unit: "time", RolloverRule: "expire" })).body.error.details[0]).toMatchObject({ target: "RolloverClause", code: "REQUIRED" });
    const a = await account(k, { Unit: "time", GrantAmount: 120, RolloverRule: "limit", RolloverLimit: 30, RolloverClause: "§ 5" }), keep = await account(k, { Unit: "time", GrantAmount: 60, Name: "ohne Verfall" });
    await activate(k);
    await run(k, "2025-03-01");
    expect((await entries(a)).map((e) => [e.type, e.amount, e.balance_after])).toEqual([["grant", "120.00", "120.00"], ["expiry", "-90.00", "30.00"], ["grant", "120.00", "150.00"], ["expiry", "-120.00", "30.00"], ["grant", "120.00", "150.00"]]);
    expect(await balance(keep)).toBe("180.00");
    ok(await post(`contract-accounts/${a}/transfer`, { targetId: keep, amount: "50", reason: "Verlängerung" }), 204);
    expect([await balance(a), await balance(keep)]).toEqual(["100.00", "230.00"]);
    expect((await run(k, "2025-03-31")).preview.lineCount).toBe(0);
  });
});

describe("Auswertung, Warnungen und Rechte", () => {
  test("Kennzahlen, Plan-Ist-Vergleich und Marge aus gebuchten Daten; Kosten nur mit Recht", async () => {
    const full = ok(await nord.get(`${R}/contracts/analytics`), 200);
    expect(full.margin.contracts.find((m: any) => m.title.startsWith("Managed Services Bäckerei"))).toMatchObject({ cost: "156.00" });
    expect(Number(full.mrr) > 0 && full.arr === (Number(full.mrr) * 12).toFixed(2)).toBe(true);
    expect(full.margin.planned.some((x: any) => x.planned === "98.00" && x.actual === "104.00" && x.difference === "6.00")).toBe(true);
    const plain = ok(await tech.get(`${R}/contracts/analytics`), 200);
    expect([plain.margin, plain.unreconciled]).toEqual([null, []]);
    const k = full.margin.contracts[0].id;
    expect((await overview(k, tech)).costs).toBeNull();
    expect(JSON.stringify(await overview(k, tech))).not.toMatch(/plannedCost|supplierId/);
  });

  test("Warnungen erreichen das Benachrichtigungszentrum einmal je Anlass", async () => {
    const k = await contract(await customer()), a = await account(k, { LowBalance: 100 });
    await activate(k);
    await credit(a, "60");
    const watch = async () => { await sys.owner.query("UPDATE job SET status = 'queued', run_at = now() WHERE kind = 'contract.watch'"); await sys.worker.drain(); };
    await watch(); await watch();
    const rows = (await sys.owner.query("SELECT u.email, n.data FROM notification n JOIN app_user u ON u.id = n.user_id WHERE n.event = 'contract_alert' AND n.data ->> 'contractId' = $1", [k])).rows;
    expect(rows.map((r) => [r.email, r.data.alert, r.data.free]).sort()).toEqual([["buchhaltung@nordlicht.example", "low_balance", "60.00"], ["inhaber@nordlicht.example", "low_balance", "60.00"], ["vertrieb@nordlicht.example", "low_balance", "60.00"]]);
    const seeded = ok(await nord.get(`${R}/contracts/analytics`), 200).alerts.map((x: any) => x.kind);
    expect(seeded).toEqual(expect.arrayContaining(["notice", "low_balance"]));
  });

  test("Fehlende Lieferantenrechnung und auffällige Kostensteigerung", async () => {
    const partner = await customer(), now = new Date(), month = (back: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)).toISOString().slice(0, 10);
    const k = await contract(partner, { StartDate: month(3) }), i = await item(k, { plannedCost: "50", supplierId: supplier });
    await activate(k);
    const { items: [x] } = await invoice([{ name: "Teuer", net: "75.00", from: month(3), to: month(3) }]);
    await allocate(x!, [{ partnerId: partner, contractId: k, contractItemId: i }]);
    const mine = ok(await nord.get(`${R}/contracts/analytics`), 200).alerts.filter((a: any) => a.contractId === k).map((a: any) => a.kind);
    expect(mine).toEqual(expect.arrayContaining(["cost_increase", "missing_invoice"]));
  });

  test("Vorschlag aus wiederkehrender Rechnung; Rücknahme gibt den Betrag frei; Jahreskosten auf Monate", async () => {
    const partner = await customer(), k = await contract(partner);
    const first = await invoice([{ name: "Monitoring Paket", net: "40.00" }]);
    const { id } = await allocate(first.items[0]!, [{ partnerId: partner, contractId: k }]);
    const second = await invoice([{ name: "monitoring paket", net: "42.00", from: "2025-02-01", to: "2025-02-28" }]);
    const view = ok(await nord.get(`${R}/cost-allocations/items/${second.items[0]}`), 200);
    expect(view.suggestion).toMatchObject({ template: { id }, deviationPercent: "5.0", needsNote: false, lines: [{ contractId: k, serviceFrom: "2025-02-01" }] });
    expect((await post(`cost-allocations/${id}/reverse`, { reason: " " })).status).toBe(422);
    ok(await post(`cost-allocations/${id}/reverse`, { reason: "Falscher Kunde" }), 204);
    expect(ok(await nord.get(`${R}/cost-allocations/items/${first.items[0]}`), 200).open).toBe("40.00");
    await expect(sys.owner.query("UPDATE cost_allocation SET total = 1 WHERE id = $1", [id])).rejects.toThrow(/final/);
    const i = await item(k);
    await activate(k);
    const yearly = await invoice([{ name: "Jahreslizenz", net: "365.00", from: "2025-01-01", to: "2025-12-31" }]);
    await allocate(yearly.items[0]!, [{ partnerId: partner, contractId: k }], { method: "duration", monthly: true });
    expect(ok(await nord.get(`${R}/cost-allocations/targets`), 200).contracts.find((x: any) => x.id === k)).toMatchObject({ partnerId: partner, items: [{ id: i, costPlus: false }] });
    const amounts = ok(await nord.get(`${R}/cost-allocations/items/${yearly.items[0]}`), 200).allocations[0].lines.map((l: any) => l.amount);
    expect([amounts.length, amounts[0], amounts[1]]).toEqual([12, "31.00", "28.00"]);
  });

  test("Rechte: Technik liest, Buchhaltung gibt frei, Kunden und fremde Mandanten kommen nicht heran", async () => {
    const k = await contract(bakery);
    await item(k);
    expect((await post(`contracts/${k}/activate`, {}, tech)).status).toBe(403);
    expect((await post("billing-runs", { asOf: "2025-01-01" }, tech)).status).toBe(403);
    expect((await post(`contracts/${k}/activate`, {}, books)).status).toBe(403);
    expect((await tech.get(`${R}/cost-allocations/items`)).status).toBe(403);
    expect((await sued.get(`${R}/contracts/${k}/overview`)).status).toBe(404);
    expect((await sued.get(`${O}/Contracts(${k})`)).status).toBe(404);
    for (const url of [`contracts/${k}/overview`, "contracts/analytics", `contracts/${k}/preview`, `contracts/coverage?orderId=${k}`]) expect([url, (await mara.get(`${R}/${url}`)).status]).toEqual([url, 403]);
    for (const set of ["Contracts", "ContractAccounts", "ContractEntries", "HourlyRates", "BillingRuns", "PositionPrices"]) expect([set, (await mara.get(`${O}/${set}`)).body.value]).toEqual([set, []]);
    const asMara = { ...owner, userId: "", partnerId: bakery } as Principal;
    await sys.db.asPrincipal(asMara, async (c) => {
      for (const t of ["contract", "contract_item", "contract_item_version", "contract_account", "contract_entry", "contract_booking", "contract_version", "contract_coverage", "contract_ci", "contract_pause", "billing_run", "billing_run_line", "hourly_rate", "surcharge_rule", "position_price", "service_settlement", "cost_allocation", "cost_allocation_line"])
        expect([t, (await c.query(`SELECT 1 FROM ${t}`)).rowCount]).toEqual([t, 0]);
    });
  });
});

describe("Portal", () => {
  test("Kunde sieht eigene Verträge mit Guthaben und Periodenverbrauch, nie Kosten, Entwürfe oder Fremdes", async () => {
    const list = ok(await mara.get(`${R}/portal/contracts`), 200).value;
    const managed = list.find((x: any) => x.title.startsWith("Managed Services"));
    expect(list.every((x: any) => x.status !== "draft")).toBe(true);
    expect(managed).toMatchObject({ monthlyValue: "490.00", accounts: expect.arrayContaining([expect.objectContaining({ name: "Jahresbudget Server", balance: "400.00", plannedAmount: "1200.00" })]) });
    const detail = ok(await mara.get(`${R}/portal/contracts/${managed.id}`), 200);
    expect(detail.usage.filter((u: any) => u.consumed === "100.00")).toHaveLength(8);
    expect(detail.items.map((i: any) => i.name)).toEqual(["Managed Server", "Betreuter Arbeitsplatz"]);
    expect(detail.entries.length).toBeGreaterThan(9);
    expect(detail.options).toEqual({ refill: true, renewal: false });
    // Feste Feldliste: weder Kosten noch Lieferant, Marge, interne Notiz oder Namen von Beschäftigten
    const text = JSON.stringify([list, detail]);
    expect(text).not.toMatch(/cost|margin|supplier|planned_?cost|internal|note"|Serverwerk|Kim Petersen|createdBy|approvedBy|SH-20/i);
    expect(Object.keys(detail.items[0]).sort()).toEqual(["active", "addon", "changes", "description", "discountPercent", "id", "intervalMonths", "minQuantity", "name", "priceModel", "proration", "quantity", "settlement", "timing", "unit", "unitPrice", "validFrom", "validTo"]);
    expect((await voss.get(`${R}/portal/contracts/${managed.id}`)).status).toBe(404);
    expect(ok(await voss.get(`${R}/portal/contracts`), 200).value.map((x: any) => x.title)).toEqual(["Hosting und Datensicherung Kanzlei Voss"]);
    expect((await nord.get(`${R}/portal/contracts`)).status).toBe(403);
  });

  test("Storno mindert den Verbrauch der ursprünglichen Periode", async () => {
    const k = await contract(office), a = await account(k);
    await item(k, { settlement: "account", accountId: a });
    await activate(k);
    await credit(a, "500");
    await run(k, "2025-01-31");
    ok(await post(`billing-run-lines/${(await overview(k)).lines[0].id}/withdraw`, { reason: "Ausfall" }), 204);
    const detail = ok(await voss.get(`${R}/portal/contracts/${k}`), 200);
    expect(detail.usage).toEqual([{ accountId: a, period: "2025-01", consumed: "0.00", credited: "500.00" }]);
    expect(await sys.db.asPrincipal(owner, (c) => lockAccount(c, a))).toMatchObject({ balance: "500.00", free: "500.00" });
  });
});

describe("SLA aus dem Vertrag", () => {
  const always = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((d) => [d, [["00:00", "24:00"]]]));
  const policy = async (name: string, resolution: number) => ok(await post("sla-policies", { name, isDefault: false, hours: always, observeHolidays: false, closedDays: [], responseMinutes: [5, 5, 5, 5], resolutionMinutes: [resolution, resolution, resolution, resolution], pauseReasons: [] })).id as string;
  const ticket = async (partnerId: string) => ok(await nord.call("POST", `${O}/Tickets`, { PartnerID: partnerId, Type: "incident", Title: "Störung", Description: "Test" })).ID as string;
  const target = async (id: string) => (await sys.owner.query("SELECT target_minutes AS n FROM sla_clock WHERE task_id = $1 AND target = 'resolution'", [id])).rows[0].n as number;

  test("Vertrag geht vor Kunde; Entwurf, abgelaufener und fremder Vertrag zählen nicht; Gerätevertrag nur mit Gerät", async () => {
    const [byCustomer, byContract, byDevice] = [await policy(`Kunde ${randomUUID()}`, 700), await policy(`Vertrag ${randomUUID()}`, 300), await policy(`Gerät ${randomUUID()}`, 500)];
    const partner = await customer("SLA", { SlaPolicyID: byCustomer });
    expect(await target(await ticket(partner))).toBe(700);
    const draft = await contract(partner, { SlaPolicyID: byContract });
    expect(await target(await ticket(partner))).toBe(700);
    await item(draft);
    await activate(draft);
    const running = await ticket(partner);
    expect(await target(running)).toBe(300);
    expect(await target(await ticket(await customer("Anderer", { SlaPolicyID: byCustomer })))).toBe(700);

    const ci = ok(await nord.call("POST", `${O}/ConfigurationItems`, { PartnerID: partner, Name: "Server", Type: "server" })).ID;
    const special = await contract(partner, { SlaPolicyID: byDevice, DevicesOnly: true });
    await item(special);
    ok(await nord.call("POST", `${O}/ContractAssets`, { ContractID: special, CiID: ci }));
    await activate(special);
    const t = await ticket(partner);
    expect(await target(t)).toBe(300);
    // Zugesagt ist die Frist für dieses Gerät, auch wenn sie länger ist als die allgemeine
    ok(await nord.call("POST", `${O}/TicketItems`, { TicketID: t, CiID: ci }));
    expect(await target(t)).toBe(500);

    // Vertrag endete vor der Meldung
    await sys.owner.query("UPDATE contract SET end_date = '2025-06-30' WHERE id = $1", [draft]);
    expect(await target(await ticket(partner))).toBe(700);
  });
});
describe("Aufladung über das Finanzmodul", () => {
  const F = `${R}/finance`, today = new Date().toLocaleDateString("sv", { timeZone: "Europe/Berlin" });
  const topUp = async (accountId: string, body: object) => ok(await post(`contract-accounts/${accountId}/top-ups`, { operationId: randomUUID(), ...body })).billableId as string;
  const version = (x: { version: number }) => ({ "if-match": `W/"${x.version}"` });
  const bill2 = async (partnerId: string, billableItemIds: string[]) => {
    const inv = ok(await books.call("POST", `${R}/invoices`, { partnerId, billableItemIds }));
    ok(await books.call("POST", `${R}/invoices/${inv.id}/issue`, undefined, version(inv)), 200);
    return ok(await books.get(`${R}/invoices/${inv.id}`), 200);
  };
  const pay = async (inv: any, amount: string, more: object = {}) => ok(await books.call("POST", `${F}/payments`, { partnerId: inv.partnerId, paidOn: today, amount, allocations: [{ openItemId: inv.openItem.id, amount, ...more }] })).id as string;
  const setup = async (more: object = {}) => {
    const partner = await customer("Aufladung"), k = await contract(partner), a = await account(k, more);
    await sys.owner.query("INSERT INTO site (tenant_id, partner_id, name, street, postal_code, city, country, is_primary) VALUES ($1,$2,'Zentrale','Weg 1','26789','Leer','DE',true)", [owner.tenantId, partner]);
    await item(k);
    await activate(k);
    return { partner, k, a };
  };
  beforeAll(async () => {
    ok(await nord.call("POST", `${F}/release`, { advisorName: "Test-Steuerberatung", approvedOn: "2025-01-01", scope: "Testfreigabe für automatisierte Prüfungen", scheme: "regular", accounting: "accrual", treatments: ["standard"], confirmed: true }));
  });

  test("Teilzahlungen schreiben anteilig und genau einmal gut; Rücklastschrift nimmt nur ihren Teil zurück", async () => {
    const { partner, k, a } = await setup();
    const id = await topUp(a, { amount: "100" }), operationId = randomUUID();
    const inv = await bill2(partner, [id]);
    expect(inv.totals.gross).toBe("119.00");
    expect(await entries(a)).toEqual([]); // Rechnung allein ist kein Guthaben
    const first = await pay(inv, "39.67");
    expect((await entries(a)).at(-1)).toMatchObject({ type: "payment", amount: "33.34", rule: "payment_received", document_type: "payment", document_id: first });
    const second = await pay(inv, "39.67"), third = await pay(inv, "39.66");
    expect(await balance(a)).toBe("100.00");
    expect(await entries(a)).toHaveLength(3);
    expect((await overview(k)).topUps).toMatchObject([{ status: "invoiced", invoiceNumber: inv.number, amount: "100.00", credited: "100.00" }]);
    // Von Hand lässt sich die Buchung nicht zurücknehmen, sonst wäre die Zahlung weg
    expect((await post(`contract-entries/${(await entries(a))[0]!.id}/reverse`, { reason: "x" })).body.error.code).toBe("REVERSE_AT_SOURCE");
    ok(await books.call("POST", `${F}/payments/${second}/chargeback`, { returnedOn: today, reason: "Rücklastschrift" }));
    expect((await entries(a)).at(-1)).toMatchObject({ type: "correction", amount: "-33.34", rule: "payment_returned", balance_after: "66.66" }); // Restcent: 79,33 von 119 €
    expect((await books.call("POST", `${F}/payments/${second}/chargeback`, { returnedOn: today, reason: "Rücklastschrift" })).status).toBe(409);
    ok(await books.call("POST", `${F}/payments/${third}/release`, { reason: "falsch zugeordnet" }), 204);
    ok(await books.call("POST", `${F}/payments/${third}/allocations`, { allocations: [{ openItemId: inv.openItem.id, amount: "39.66" }] }), 204);
    expect(await balance(a)).toBe("66.66");
    // Wiederholung des Aufrufs legt nichts Zweites an
    const again = [await post(`contract-accounts/${a}/top-ups`, { operationId, amount: "10" }), await post(`contract-accounts/${a}/top-ups`, { operationId, amount: "10" })];
    expect(again.map((r) => r.status)).toEqual([201, 200]);
    expect(again[0]!.body.billableId).toBe(again[1]!.body.billableId);
  });

  test("Storno nimmt das Guthaben zurück, die neue Rechnung lädt wieder auf; Korrektur mindert", async () => {
    const { partner, k, a } = await setup();
    const inv = await bill2(partner, [await topUp(a, { amount: "200" })]);
    await pay(inv, "238");
    expect(await balance(a)).toBe("200.00");
    const cancel = ok(await books.call("POST", `${R}/invoices/${inv.id}/cancel`, { reason: "falscher Empfänger" }, version(inv)));
    expect((await entries(a)).at(-1)).toMatchObject({ type: "reversal", amount: "-200.00", balance_after: "0.00" });
    const next = (await sys.owner.query("SELECT id FROM billable_item WHERE partner_id = $1 AND source_type = 'invoice_cancellation'", [partner])).rows[0].id as string;
    const second = await bill2(partner, [next]), credit = ok(await books.get(`${R}/invoices/${cancel.id}`), 200);
    // Das Guthaben aus dem Storno begleicht die neue Rechnung
    ok(await books.call("POST", `${F}/clearings`, { debitItemId: second.openItem.id, creditItemId: credit.openItem.id }));
    expect(await balance(a)).toBe("200.00");
    expect((await overview(k)).topUps.map((t: any) => [t.status, t.credited])).toEqual([["invoiced", "200.00"], ["cancelled", "0.00"]]);
    const fix = ok(await books.call("POST", `${R}/invoices/${second.id}/correction`, { reason: "nur die Hälfte" }));
    const half = ok(await books.call("PATCH", `${R}/invoices/${fix.id}/items/${fix.items[0].id}`, { quantity: "-0.5" }, version(fix)), 200);
    ok(await books.call("POST", `${R}/invoices/${fix.id}/issue`, undefined, version(half)), 200);
    expect((await entries(a)).at(-1)).toMatchObject({ type: "correction", amount: "-100.00", rule: "payment_returned", balance_after: "100.00" });
  });

  test("Stundenkonto erhält Minuten; Ausbuchung ist keine Zahlung; Rechte und Mandant", async () => {
    const { partner, a } = await setup({ Unit: "time" });
    expect((await post(`contract-accounts/${a}/top-ups`, { operationId: randomUUID(), amount: "10" })).body.error.details[0].target).toBe("unitPrice");
    const inv = await bill2(partner, [await topUp(a, { amount: "10", unitPrice: "90" })]);
    expect(inv.totals.net).toBe("900.00");
    await pay(inv, "535.5", { writeOff: "535.5", note: "Vergleich" });
    expect(await balance(a)).toBe("300.00");
    const body = { operationId: randomUUID(), amount: "1", unitPrice: "1" };
    expect((await post(`contract-accounts/${a}/top-ups`, body, tech)).status).toBe(403);
    expect((await post(`contract-accounts/${a}/top-ups`, body, mara)).status).toBe(403);
    expect((await post(`contract-accounts/${a}/top-ups`, body, sued)).status).toBe(404);
  });
});

test("Artikel an der Position: Vorschlag aus Stamm und Preisliste, Preis bleibt änderbar, Artikelrecht und Mandant", async () => {
  const partner = await customer(), k = await contract(partner);
  const product = ok(await nord.call("POST", `${O}/Products`, { Name: "Firewall-Betreuung", Kind: "service", Unit: "Monat", UnitCode: "MON", SalesPrice: 49.9, TaxClass: "reduced" })).ID as string;
  await sys.owner.query("INSERT INTO product_price (tenant_id, product_id, partner_id, min_quantity, unit_price) VALUES ($1,$2,$3,1,45)", [owner.tenantId, product, partner]);
  const url = `${R}/contracts/${k}/products/${product}`;
  expect(ok(await nord.get(`${url}?day=2025-03-01`), 200)).toMatchObject({ name: "Firewall-Betreuung", unit: "Monat", unitCode: "MON", taxClass: "reduced", unitPrice: expect.stringMatching(/^45(\.0+)?$/) });
  const id = await item(k, { name: "Betreuung Kasse", productId: product, unitPrice: "47.5" });
  expect((await overview(k)).items).toMatchObject([{ id, name: "Betreuung Kasse", productId: product, productNumber: expect.any(String), productName: "Firewall-Betreuung", unit: "Monat", unitPrice: "47.5000" }]);
  expect((await tech.get(url)).status).toBe(403);
  expect((await sued.get(url)).status).toBe(404);
  expect((await sued.call("POST", `${R}/contracts/${k}/items`, { proration: "daily", productId: product }, any)).status).toBe(404);
});
