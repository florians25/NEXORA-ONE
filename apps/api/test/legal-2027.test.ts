import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addDays, localDay } from "@nexora/domain";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { Principal } from "../src/db.ts";
import { addBillable, createSupplierInvoice, type Billable } from "../src/modules/erp.ts";
import { startTestSystem, type TestClient, type TestSystem } from "./harness.ts";

// Rechtsstand 2027 über die Dienste hinweg; Quellen und Gültigkeit stehen in docs/07-compliance-matrix.md
type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const R = "/api/v1", O = "/odata/v4", F = `${R}/finance`, today = localDay(Date.now(), "Europe/Berlin"), year = Number(today.slice(0, 4));
const hasPdftotext = spawnSync("pdftotext", ["-v"]).status === 0;
let sys: TestSystem, books: TestClient, owner: TestClient, sales: TestClient, tech: TestClient, mara: TestClient, sued: TestClient, p: Principal, bakery: string, austria: string;

beforeAll(async () => {
  sys = await startTestSystem();
  [books, owner, sales, tech, mara, sued] = await Promise.all(["buchhaltung@nordlicht.example", "inhaber@nordlicht.example", "vertrieb@nordlicht.example", "technik@nordlicht.example", "mara@lindental.example", "inhaber@suedwind.example"].map((e) => sys.login(e))) as [TestClient, TestClient, TestClient, TestClient, TestClient, TestClient];
  const m = (await sys.owner.query("SELECT m.tenant_id, m.user_id FROM membership m JOIN app_user u ON u.id = m.user_id WHERE u.email = 'inhaber@nordlicht.example'")).rows[0];
  p = { tenantId: m.tenant_id, userId: m.user_id, partnerId: null } as unknown as Principal;
  const id = async (name: string) => (await sys.owner.query("SELECT id FROM business_partner WHERE name = $1", [name])).rows[0].id as string;
  [bakery, austria] = [await id("Bäckerei Lindental GmbH"), await id("Alpen Distribution GmbH")];
}, 60_000);
afterAll(() => sys?.stop());

const etag = (x: { version: number }) => ({ "if-match": `W/"${x.version}"` });
const ok = async (r: Promise<{ status: number; body: Json }>, status = 200): Promise<Json> => { const x = await r; expect(x.status, JSON.stringify(x.body)).toBe(status); return x.body; };
const code = async (r: Promise<{ status: number; body: Json }>) => { const x = await r; return [x.status, x.body?.error?.code]; };
const text = (pdf: Buffer) => { const file = join(tmpdir(), `${randomUUID()}.pdf`); writeFileSync(file, pdf); return spawnSync("pdftotext", ["-layout", file, "-"]).stdout.toString(); };
let n = 0;
async function invoice(more: Partial<Billable> = {}, patch: object = {}, by = books) {
  const billable = (await sys.db.asPrincipal(p, (c) => addBillable(c, p, { partnerId: bakery, source: { type: "service_order", id: randomUUID(), key: String(++n) }, name: `Leistung ${n}`, serviceFrom: "2027-01-04", serviceTo: "2027-01-04", quantity: "1", unit: "Std", unitCode: "HUR", unitPrice: "500", ...more }))).id;
  const inv = await ok(by.call("POST", `${R}/invoices`, { partnerId: bakery, billableItemIds: [billable] }), 201);
  return Object.keys(patch).length ? ok(by.call("PATCH", `${R}/invoices/${inv.id}`, patch, etag(inv))) : inv;
}
/** Entwurf mit festem Rechnungsdatum, damit die Regel unabhängig vom Tag des Testlaufs gilt */
async function dated(format: string, unitPrice = "500") {
  const inv = await invoice({ unitPrice }, { format });
  await sys.owner.query("UPDATE invoice SET invoice_date = '2027-01-04' WHERE id = $1", [inv.id]);
  return issues(await ok(books.get(`${R}/invoices/${inv.id}`)));
}
const issues = (inv: Json) => inv.issues.map((i: Json) => i.code);
/** Führt einen Schritt mit dem Bäcker als Verbraucher aus */
async function asConsumer(step: () => Promise<void>) {
  await sys.owner.query("INSERT INTO partner_finance (tenant_id, partner_id, business) VALUES ($1, $2, false) ON CONFLICT (tenant_id, partner_id) DO UPDATE SET business = false", [p.tenantId, bakery]);
  try { await step(); } finally { await sys.owner.query("UPDATE partner_finance SET business = NULL WHERE partner_id = $1", [bakery]); }
}

describe("E-Rechnung und Rechnungsangaben", () => {
  test("PDF ab 2027 nur mit bekanntem Vorjahresumsatz bis 800.000 €", async () => {
    await sys.owner.query("UPDATE finance_settings SET prior_turnover = 900000, prior_turnover_year = 2025 WHERE tenant_id = $1", [p.tenantId]);
    expect(await dated("pdf")).toContain("INVOICE_TURNOVER_UNKNOWN");
    await sys.owner.query("UPDATE finance_settings SET prior_turnover = 900000, prior_turnover_year = 2026 WHERE tenant_id = $1", [p.tenantId]);
    expect(await dated("pdf")).toContain("INVOICE_E_REQUIRED");
    expect(await dated("zugferd")).not.toContain("INVOICE_E_REQUIRED");
    expect(await dated("pdf", "200")).toEqual([]);
    await sys.owner.query("UPDATE finance_settings SET prior_turnover = 800000 WHERE tenant_id = $1", [p.tenantId]);
    expect(await dated("pdf")).toEqual([]);
  });
  test("Vorjahresumsatz trägt sein Jahr; ein älterer Wert gilt nicht weiter", async () => {
    let s = (await ok(books.get(`${F}/settings`))).settings;
    await ok(books.call("PATCH", `${F}/settings`, { priorTurnover: "120000.00" }, etag(s)), 204);
    s = (await ok(books.get(`${F}/settings`))).settings;
    expect(s).toMatchObject({ priorTurnover: "120000.00", priorTurnoverYear: year - 1 });
    await ok(books.call("PATCH", `${F}/settings`, { priorTurnover: "120000.00", priorTurnoverYear: year - 2 }, etag(s)), 204);
    expect((await ok(books.get(`${F}/settings`))).settings.priorTurnover).toBeNull();
  });
  test("Privatkunde: Aufbewahrungshinweis bei Arbeiten vor Ort über 250 €", () => asConsumer(async () => {
    const note = expect.stringContaining("zwei Jahre");
    const onsite = async (unitPrice: string) => { const inv = await invoice({ unitPrice }); await sys.owner.query("UPDATE invoice_item SET supply = 'onsite' WHERE invoice_id = $1", [inv.id]); return ok(books.get(`${R}/invoices/${inv.id}`)); };
    expect((await onsite("500")).notes).toContainEqual(note);
    expect((await onsite("200")).notes).not.toContainEqual(note);
    expect((await invoice()).notes).not.toContainEqual(note);
  }));
  test("Mobilgeräte: ab 5.000 € schuldet das Unternehmen die Steuer", async () => {
    const product = await ok(owner.call("POST", `${O}/Products`, { Name: "Tablet Prüfung", Kind: "goods", SalesPrice: "500", ReverseChargeGoods: true }), 201);
    expect(await code(owner.call("POST", `${O}/Products`, { Name: "Stunde", Kind: "service", SalesPrice: "1", ReverseChargeGoods: true }))).toEqual([422, "VALIDATION"]);
    const treated = async (unitPrice: string) => (await invoice({ productId: product.ID, unitPrice })).items[0].treatment;
    expect([await treated("4999.99"), await treated("5000")]).toEqual(["standard", "reverse_charge_domestic"]);
  });
});

describe("Kleinunternehmer", () => {
  test("Angebot ohne Umsatzsteuer; Festschreiben endet an den Umsatzgrenzen", async () => {
    const partner = (await sued.get(`${O}/BusinessPartners`)).body.value[0].ID as string;
    await ok(sued.call("POST", `${F}/tax-periods`, { validFrom: `${year - 1}-01-01`, scheme: "small_business", accounting: "cash" }), 201);
    const quote = await ok(sued.call("POST", `${O}/SalesDocuments`, { PartnerID: partner, Title: "Beratung" }), 201);
    const saved = (await ok(sued.call("PUT", `${R}/sales/documents/${quote.ID}/items`, { items: [{ kind: "item", name: "Beratung", quantity: "1", unitPrice: "100" }] }, { "if-match": quote["@odata.etag"] }))).document;
    expect(saved.totals).toMatchObject({ net: "100.00", tax: "0.00", gross: "100.00", taxes: [] });
    const pdf = await sued.raw("GET", `${R}/sales/documents/${quote.ID}/preview`);
    expect(pdf.statusCode).toBe(200);
    if (hasPdftotext) { const t = text(pdf.rawPayload); expect(t).toContain("§ 19"); expect(t).not.toContain("19 %"); }

    await sys.owner.query("UPDATE tenant SET street = 'Teststr. 1', postal_code = '70173', city = 'Stuttgart', tax_number = '99/000/00000' WHERE id = (SELECT tenant_id FROM sales_document WHERE id = $1)", [quote.ID]);
    await ok(sued.call("POST", `${F}/bank-accounts`, { name: "Konto", holder: "Südwind", iban: "DE02120300000000202051", isDefault: true }), 201);
    const settings = async () => (await ok(sued.get(`${F}/settings`))).settings;
    const issue = async (unitPrice: string) => {
      let inv = await ok(sued.call("POST", `${R}/invoices`, { partnerId: partner }), 201);
      inv = await ok(sued.call("POST", `${R}/invoices/${inv.id}/items`, { name: "Beratung", quantity: "1", unit: "Std", unitPrice, serviceFrom: today }, etag(inv)));
      return sued.call("POST", `${R}/invoices/${inv.id}/issue`, undefined, etag(inv));
    };
    const first = await issue("100");
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(await code(issue("100000.01"))).toEqual([409, "SMALL_BUSINESS_LIMIT"]);
    await ok(sued.call("PATCH", `${F}/settings`, { priorTurnover: "25000.01" }, etag(await settings())), 204);
    expect(await code(issue("100"))).toEqual([409, "SMALL_BUSINESS_LIMIT"]);
  });
});

describe("Verbraucher im Portal", () => {
  test("Angebot: annehmen nur außerhalb des Portals, ablehnen bleibt möglich", () => asConsumer(async () => {
    const quote = await ok(sales.call("POST", `${O}/SalesDocuments`, { PartnerID: bakery, Title: "Privat" }), 201);
    const saved = (await ok(sales.call("PUT", `${R}/sales/documents/${quote.ID}/items`, { items: [{ kind: "item", name: "Einrichtung", quantity: "1", unitPrice: "100" }] }, { "if-match": quote["@odata.etag"] }))).document;
    await ok(sales.call("POST", `${R}/sales/documents/${quote.ID}/send`, {}, etag(saved)));
    const seen = await ok(mara.get(`${R}/portal/quotes/${quote.ID}`));
    expect(seen).toMatchObject({ decidable: true, acceptable: false, smallBusiness: false });
    const decide = (decision: string) => mara.call("POST", `${R}/portal/quotes/${quote.ID}/decision`, { decision, name: "Mara Lindental", sha256: seen.sha256 });
    expect(await code(decide("accept"))).toEqual([409, "CONSUMER_ONLINE"]);
    expect(await ok(decide("reject"))).toMatchObject({ status: "rejected" });
  }));
  test("Katalog: Endpreis mit Umsatzsteuer, Bestellung kostenpflichtiger Leistungen gesperrt", async () => {
    const list = async () => (await ok(mara.get(`${R}/catalog`))).services as Json[];
    const service = (await list()).find((s) => s.price !== null)!;
    expect(service).toMatchObject({ priceBasis: "net" });
    await asConsumer(async () => {
      const seen = (await list()).find((s) => s.id === service.id)!, detail = await ok(mara.get(`${R}/catalog/services/${service.id}`));
      expect(seen.priceBasis).toBe("gross");
      expect(Number(seen.price)).toBeCloseTo(Number(service.price) * 1.19, 2);
      expect(detail).toMatchObject({ orderable: false, price: seen.price });
      expect(await code(mara.call("POST", `${R}/catalog/services/${service.id}/orders`, { formVersion: detail.formVersion, answers: {} }))).toEqual([409, "CONSUMER_ONLINE"]);
    });
    expect((await ok(mara.get(`${R}/catalog/services/${service.id}`))).orderable).toBe(true);
  });
  test("Kostenvoranschlag aus dem Verkauf: angemeldet im Portal annehmbar", () => asConsumer(async () => {
    const quote = await ok(sales.call("POST", `${O}/SalesDocuments`, { PartnerID: bakery, Title: "Privat", Estimate: true }), 201);
    const saved = (await ok(sales.call("PUT", `${R}/sales/documents/${quote.ID}/items`, { items: [{ kind: "item", productId: (await sys.owner.query("SELECT id FROM product WHERE name = 'Hauptplatine Kassenterminal K3'")).rows[0].id, name: "Einrichtung", quantity: "1", unitPrice: "100" }] }, { "if-match": quote["@odata.etag"] }))).document;
    await ok(sales.call("POST", `${R}/sales/documents/${quote.ID}/send`, {}, etag(saved)));
    const seen = await ok(mara.get(`${R}/portal/quotes/${quote.ID}`));
    expect(seen).toMatchObject({ estimate: true, decidable: true, acceptable: true, consumer: true });
    expect(await ok(mara.call("POST", `${R}/portal/quotes/${quote.ID}/decision`, { decision: "accept", name: "Mara Lindental", sha256: seen.sha256 }))).toMatchObject({ status: "accepted" });
  }));
  test("Reparatur: Voranschlag im Portal annehmbar, laufend auf der Startseite, Annahmebeleg nennt Bruttopreise und das Wahlrecht", () => asConsumer(async () => {
    const intake = { deviceName: "Notebook privat", serialNumber: "SN-PRIVAT", symptom: "Startet nicht", accessories: "keins", condition: "gut", backupDuty: "customer", accessDuty: "customer_present", receive: true }, any = { "if-match": "*" };
    const create = async (more: object) => (await ok(tech.call("POST", `${R}/repairs`, { partnerId: bakery, ...intake, ...more }), 201)).id as string;
    const paper = async (id: string) => { const pdf = await tech.raw("GET", `${R}/repairs/${id}/intake.pdf`); expect(pdf.statusCode).toBe(200); return text(pdf.rawPayload); };
    const warranty = await create({ billing: "warranty" }), id = await create({ billing: "effort", budgetLimit: "100" });
    if (hasPdftotext) {
      expect(await paper(warranty)).toContain("zwischen Reparatur und Ersatz");
      expect(await paper(id)).toMatch(/119,00 € inkl\. MwSt\./);
    }
    await ok(tech.call("POST", `${R}/repairs/${id}/status`, { status: "diagnosis" }, any));
    await ok(tech.call("PATCH", `${R}/repairs/${id}`, { diagnosis: "Netzteil defekt" }, any));
    await ok(tech.call("POST", `${R}/repairs/${id}/estimates`, { items: [{ productId: (await sys.owner.query("SELECT id FROM product WHERE name = 'Hauptplatine Kassenterminal K3'")).rows[0].id, quantity: "1", unitPrice: "120" }] }, any), 201);
    const { estimate } = await ok(mara.get(`${R}/portal/repairs/${id}`));
    expect(estimate).toMatchObject({ decidable: true, consumer: true, gross: "142.80", covered: false });
    const decide = (decision: string) => mara.call("POST", `${R}/portal/repairs/${id}/estimate-decision`, { decision, name: "Mara Lindental", estimateId: estimate.id, sha256: estimate.sha256 });
    const home = (await ok(mara.get(`${R}/portal/home`))).repairs;
    expect(home.count).toBeGreaterThanOrEqual(2);
    expect(home.value.find((r: Json) => r.id === id)).toMatchObject({ device: "Notebook privat", status: "waiting_approval", waiting: true });
    expect(await ok(decide("accept"))).toMatchObject({ status: "accepted" });
    expect((await ok(mara.get(`${R}/portal/home`))).repairs.value.find((r: Json) => r.id === id)).toMatchObject({ waiting: false });
  }));
});

describe("Finanzen und Betrieb", () => {
  test("Auslandsrechnung ohne Steuer erscheint zur Prüfung der Steuerschuld", async () => {
    const day = addDays(today, -1);
    await sys.db.asPrincipal(p, (c) => createSupplierInvoice(c, p, { supplierId: austria, supplierNumber: "AT-2027", invoiceDate: day, receivedOn: day, channel: "manual", items: [{ name: "Cloud", quantity: "1", unit: "Stück", unitCode: "C62", unitPrice: "100", netAmount: "100.00", taxRate: "0" }], netTotal: "100.00", taxTotal: "0.00", grossTotal: "100.00" } as never));
    const found = await ok(books.get(`${F}/ledger/reverse-charge?from=${day}&to=${today}`));
    expect(found.value).toEqual([expect.objectContaining({ supplierNumber: "AT-2027", country: "AT", net: "100.00" })]);
    expect((await tech.get(`${F}/ledger/reverse-charge?from=${day}&to=${today}`)).status).toBe(403);
  });
  test("Sofortabschreibung über 800 € verlangt eine Begründung", async () => {
    const asset = (cost: string, description = "") => books.call("POST", `${F}/fixed-assets`, { name: "Bildschirm", cost, description, purchasedOn: today, inServiceOn: today, method: "immediate", months: 0 });
    expect((await asset("800.00")).status).toBe(201);
    expect((await asset("800.01")).body.error).toMatchObject({ code: "VALIDATION", details: [expect.objectContaining({ code: "ASSET_LOW_VALUE", target: "description" })] });
    expect((await asset("800.01", "Digitales Gut, Nutzungsdauer ein Jahr")).status).toBe(201);
  });
  test("Basiszinssatz, Verzeichnisentwürfe und Pflichtlinks", async () => {
    expect((await sys.owner.query("SELECT DISTINCT rate::text FROM base_rate WHERE valid_from = '2027-01-01'")).rows).toEqual([{ rate: "2.02" }]);
    const drafts = (await sys.owner.query("SELECT status, count(*)::int AS n FROM doc_processing WHERE name IN ('Controlling und Auslastung', 'KI-Hilfe') GROUP BY status")).rows, tenants = (await sys.owner.query("SELECT count(*)::int AS n FROM tenant")).rows[0].n;
    expect(drafts).toEqual([{ status: "draft", n: 2 * tenants }]);
    expect(await ok(mara.get(`${R}/auth/methods`))).toMatchObject({ imprintUrl: null, privacyUrl: null });
  });
});
