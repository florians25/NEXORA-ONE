import { customerRefs, placeRefs } from "./customer-refs.ts";
import {
  add, compare, checkInvoice, decideTax, E_INVOICE_TURNOVER, invoiceTotals, isEmail, isZero, lineAmount, negate, normalizeVatId, paymentDates, SUPPLY_KINDS, TAX_CATEGORY, TAX_CLASSES, TAX_NOTES, TAX_RULES, TAX_RULES_VERSION, TAX_TREATMENTS,
  checkRoutingId, INVOICE_FORMATS, isXRechnung, SMALL_AMOUNT, SMALL_BUSINESS_LIMITS, type InvoiceFormat, type InvoiceKind, type Issue, type SupplyKind, type TaxClass, type TaxScheme, type TaxTreatment, type VatIdStatus,
} from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import { audit, type Client, type Database, type Principal } from "../../db.ts";
import type { Config } from "../../config.ts";
import { AppError, validationError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { enqueue } from "../communication/jobs.ts";
import { assertDeliverable } from "../communication/bounce.ts";
import { effectiveMode, loadSettings, queueMail } from "../communication/mail.ts";
import { documentRoute } from "../document-flow.ts";
import { joinBillable, linkDocuments, splitBillable } from "../erp.ts";
import { syncTopUps } from "../contracts/topup.ts";
import { nextNumber } from "../fields.ts";
import { assertVersion, day as dayType, idOf, idParams, uuid } from "../rest.ts";
import { actorName, exactNumber, hash, loadBlob, oneOf, percent, sendBlob, storeBlob, string, today } from "./base.ts";
import { loadIssuer, loadStyle } from "../letterhead.ts";
import { day, euro, invoicePdf, invoiceXml, TITLES, type DocumentLine, type InvoiceDocument, type PartySnapshot, type SellerSnapshot } from "./documents.ts";
import { ledgerStart, postInvoiceEntry } from "./ledger.ts";
import { clearItems } from "./payments.ts";

// Ausgangsrechnungen: Entwurf, Steuerentscheidung, Festschreibung mit Siegelkette, Folgebelege

export interface InvoiceRow {
  id: string; number: string | null; kind: InvoiceKind; status: "draft" | "issued" | "test"; partner_id: string; title: string; day: string | null; reference_type: string; reference_id: string | null; reference_label: string;
  order_reference: string; customer_user: string; customer_cost_center: string; buyer_reference: string; format: InvoiceFormat; ship_to_country: string | null; net_days: number; discount_days: number; terms_discount_percent: string; due: string | null; discount_until: string | null; discount_percent: string;
  payment_method: "transfer" | "direct_debit" | "card" | "cash"; bank_account_id: string | null; mandate_id: string | null; intro_text: string; closing_text: string; internal_note: string; corrects_id: string | null; correction_reason: string;
  line_total: string; discount_total: string; net_total: string; tax_total: string; gross_total: string; default_notice: boolean; accounting: string | null; seller: SellerSnapshot | null; buyer: PartySnapshot | null;
  pdf_file_id: string | null; xml_file_id: string | null; issued_at: Date | null; issued_by_name: string; version: number;
}
interface ItemRow {
  id: string; position: number; kind: "item" | "deduction"; billable_item_id: string | null; product_id: string | null; cost_center_id: string | null; corrects_item_id: string | null; deducts_invoice_id: string | null; name: string; description: string;
  quantity: string; unit: string; unit_code: string; unit_price: string; discount_percent: string; net_amount: string; from: string | null; to: string | null; tax_class: TaxClass; supply: SupplyKind; treatment: TaxTreatment | null; tax_category: string | null;
  tax_rate: string | null; tax_note: string; tax_rule: string; tax_rules_version: string; tax_manual: boolean; tax_reason: string; tax_decided_by_name: string; tax_decided_at: Date | null; article: string | null;
}
const SELECT = `SELECT i.*, i.invoice_date::text AS day, i.due_on::text AS due, i.discount_on::text AS discount_until FROM invoice i`;
const ITEMS = `SELECT i.*, i.service_from::text AS "from", i.service_to::text AS "to", p.number AS article FROM invoice_item i LEFT JOIN product p ON p.id = i.product_id WHERE i.invoice_id = $1 ORDER BY i.position`;

export async function lockInvoice(c: Client, id: string, status?: "draft" | "issued"): Promise<InvoiceRow> {
  const row = (await c.query(`${SELECT} WHERE i.id = $1 FOR UPDATE`, [id])).rows[0] as InvoiceRow | undefined;
  if (!row) throw new AppError(404, "NOT_FOUND");
  if (status && row.status !== status) throw new AppError(409, status === "draft" ? "INVOICE_ISSUED" : "INVOICE_NOT_ISSUED");
  return row;
}
const loadItems = async (c: Client, id: string) => (await c.query(ITEMS, [id])).rows as ItemRow[];

export interface TaxPeriod { scheme: TaxScheme; accounting: "accrual" | "cash" }
export const taxPeriodOn = async (c: Client, day: string): Promise<TaxPeriod | null> =>
  (await c.query("SELECT scheme, accounting FROM tax_period WHERE valid_from <= $1 ORDER BY valid_from DESC LIMIT 1", [day])).rows[0] ?? null;

/** Welcher Steuermodus einem Entwurf fehlt: Vorschlag ab Jahresbeginn des frühesten offenen Tags mit dem Verfahren, das danach schon gilt */
async function missingTaxMode(c: Client, inv: InvoiceRow, date: string, items: ItemRow[]) {
  if (inv.status !== "draft") return null;
  const days = items.filter((i) => !i.treatment && i.tax_reason === "SCHEME_MISSING").map((i) => i.to ?? date);
  if (!(await taxPeriodOn(c, date))) days.push(date);
  if (!days.length) return null;
  const day = days.sort()[0]!, next = (await c.query("SELECT scheme, accounting FROM tax_period ORDER BY valid_from LIMIT 1")).rows[0] as TaxPeriod | undefined;
  return { day, validFrom: `${day.slice(0, 4)}-01-01`, scheme: next?.scheme ?? "regular", accounting: next?.accounting ?? "accrual" };
}
/** Kleinunternehmer am genannten Tag; ohne hinterlegten Zeitraum gilt die Regelbesteuerung */
export const smallBusinessOn = async (c: Client, day: string): Promise<boolean> => (await taxPeriodOn(c, day))?.scheme === "small_business";

interface PartnerFinance { business: boolean; vatId: string; vatStatus: VatIdStatus; evidence: boolean; country: string; buyer: PartySnapshot; buyerReference: string; format: InvoiceFormat | null }
export async function loadPartner(c: Client, partnerId: string): Promise<PartnerFinance> {
  const b = (await c.query(
    `SELECT b.*, f.business, f.vat_checked_id, f.vat_status, f.evidence, f.invoice_format, f.invoice_email, s.street, s.address_addition, s.postal_code, s.city, s.country
     FROM business_partner b LEFT JOIN partner_finance f ON f.partner_id = b.id
     LEFT JOIN LATERAL (SELECT * FROM site s WHERE s.partner_id = b.id ORDER BY s.is_billing DESC, s.is_primary DESC, s.created_at LIMIT 1) s ON true WHERE b.id = $1`, [partnerId])).rows[0];
  if (!b) throw new AppError(409, "REFERENCE_INVALID");
  const vatId = b.vat_id ? normalizeVatId(b.vat_id) : "";
  return {
    business: b.business ?? b.kind === "company", vatId, evidence: Boolean(b.evidence?.trim()), country: b.country ?? "",
    // Ein Prüfergebnis zählt nur für genau die geprüfte Nummer
    vatStatus: b.vat_status && b.vat_checked_id === vatId ? b.vat_status : "unchecked", buyerReference: b.buyer_reference ?? "", format: b.invoice_format ?? null,
    buyer: { name: b.name, addition: [b.name_addition, b.address_addition].filter(Boolean).join(", "), street: b.street ?? "", postalCode: b.postal_code ?? "", city: b.city ?? "", country: b.country ?? "", vatId, taxNumber: "", number: b.customer_number ?? b.number, email: b.invoice_email || b.email },
  };
}
/** Rechnet einen Entwurf durch: Steuer je Position, Gruppen und Summen. Manuelle und übernommene Entscheidungen bleiben. */
export async function recalculate(c: Client, p: Principal, id: string) {
  const inv = await lockInvoice(c, id, "draft");
  const items = await loadItems(c, id), partner = await loadPartner(c, inv.partner_id);
  const fallback = inv.day ?? today();
  const goods = items.filter((i) => i.supply === "goods_13b");
  const goods13bTotal = add("0", ...goods.map((i) => i.net_amount));
  const cache = new Map<string, TaxPeriod | null>();
  for (const i of items) {
    if (i.tax_manual || i.kind === "deduction" || i.corrects_item_id) continue;
    const serviceDate = i.to ?? fallback;
    if (!cache.has(serviceDate)) cache.set(serviceDate, await taxPeriodOn(c, serviceDate));
    const d = decideTax({
      serviceDate, scheme: cache.get(serviceDate)?.scheme ?? null, supply: i.supply, taxClass: i.tax_class, business: partner.business, shipToCountry: inv.ship_to_country,
      // Privatkunde ohne Anschrift: Übergabe und Leistung vor Ort bestimmen den Ort (§ 3 Abs. 6, § 3a Abs. 1 UStG)
      country: partner.country || (partner.business ? "" : inv.ship_to_country ?? ""),
      vatId: partner.vatId, vatIdStatus: partner.vatStatus, evidence: partner.evidence, goods13bTotal,
    });
    const next = d.status === "decided" ? [d.treatment, d.category, d.rate, d.note, d.ruleId, "", d.version] : [null, null, null, "", "", d.reason, d.version];
    const now = [i.treatment, i.tax_category, i.tax_rate, i.tax_note, i.tax_rule, i.tax_reason, i.tax_rules_version];
    if (next.every((v, n) => (n === 2 && v !== null && now[n] !== null ? compare(v, now[n]!) === 0 : v === now[n]))) continue;
    await c.query("UPDATE invoice_item SET treatment = $2, tax_category = $3, tax_rate = $4, tax_note = $5, tax_rule = $6, tax_reason = $7, tax_rules_version = $8 WHERE id = $1", [i.id, ...next]);
    Object.assign(i, { treatment: next[0], tax_category: next[1], tax_rate: next[2] });
  }
  // Offene Positionen rechnen vorläufig ohne Steuer; festschreiben lassen sie sich nicht
  const totals = invoiceTotals(items.map((i) => ({ netAmount: i.net_amount, category: (i.tax_category ?? "O") as "S", rate: i.tax_rate ?? "0", deduction: i.kind === "deduction" })), inv.discount_percent);
  await c.query("DELETE FROM invoice_tax WHERE invoice_id = $1", [id]);
  for (const g of totals.groups)
    await c.query("INSERT INTO invoice_tax (tenant_id, invoice_id, category, rate, line_total, discount, base, tax) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [p.tenantId, id, g.category, g.rate, g.lineTotal, g.discount, g.base, g.tax]);
  const days = items.filter((i) => i.kind === "item").flatMap((i) => [i.from, i.to]).filter((x): x is string => !!x).sort();
  await c.query("UPDATE invoice SET line_total = $2, discount_total = $3, net_total = $4, tax_total = $5, gross_total = $6, service_from = $7, service_to = $8 WHERE id = $1",
    [id, totals.lineTotal, totals.discount, totals.net, totals.tax, totals.gross, days[0] ?? null, days.at(-1) ?? null]);
}

/** Nach einer Änderung am Steuermodus: Entwürfe rechnen sonst erst bei der nächsten Bearbeitung neu. */
export async function recalculateDrafts(c: Client, p: Principal) {
  for (const { id } of (await c.query("SELECT v.id FROM invoice v WHERE v.status = 'draft' AND EXISTS (SELECT 1 FROM invoice_item i WHERE i.invoice_id = v.id AND i.kind = 'item' AND NOT i.tax_manual AND i.corrects_item_id IS NULL) ORDER BY v.id")).rows) await recalculate(c, p, id);
}

/** Umsatz des Jahres vor dem genannten; null, wenn weder eingetragen noch aus den eigenen Rechnungen sicher über der Grenze */
async function priorTurnover(c: Client, year: number): Promise<string | null> {
  const s = (await c.query("SELECT prior_turnover, prior_turnover_year FROM finance_settings")).rows[0];
  if (s.prior_turnover !== null && s.prior_turnover_year === year - 1) return s.prior_turnover;
  const issued = await turnover(c, String(year - 1));
  return compare(issued, E_INVOICE_TURNOVER) > 0 ? issued : null;
}
/** Umsatz eines Kalenderjahres aus festgeschriebenen Belegen; Abschläge zählen, die Schlussrechnung nur mit dem Rest. */
export const turnover = async (c: Client, year: string): Promise<string> =>
  (await c.query("SELECT coalesce(sum(net_total), 0)::text AS n FROM invoice WHERE status = 'issued' AND invoice_date BETWEEN $1 AND $2", [`${year}-01-01`, `${year}-12-31`])).rows[0].n;
/** Kleinunternehmer dürfen nicht weiter ohne Steuer abrechnen, wenn eine Grenze des § 19 UStG sicher überschritten ist: eingetragener Vorjahresumsatz oder vereinnahmte Entgelte samt dieser Rechnung. */
async function assertSmallBusiness(c: Client, date: string, net: string) {
  if (!(await smallBusinessOn(c, date))) return;
  const year = Number(date.slice(0, 4)), s = (await c.query("SELECT prior_turnover, prior_turnover_year FROM finance_settings")).rows[0];
  const received = (await c.query(
    `SELECT coalesce(sum(a.amount), 0)::text AS n FROM payment_allocation a JOIN payment y ON y.id = a.payment_id JOIN open_item o ON o.id = a.open_item_id WHERE (o.invoice_id IS NOT NULL OR (o.import_id IS NOT NULL AND o.side = 'receivable')) AND y.kind <> 'clearing' AND y.paid_on BETWEEN $1 AND $2`, [`${year}-01-01`, date])).rows[0].n;
  const over = (s.prior_turnover_year === year - 1 && compare(s.prior_turnover ?? "0", SMALL_BUSINESS_LIMITS.previousYear) > 0) || compare(add(received, net), SMALL_BUSINESS_LIMITS.currentYear) > 0;
  if (over) throw new AppError(409, "SMALL_BUSINESS_LIMIT");
}

/** Karte oder Kasse: bezahlt bei der Übergabe */
const paidInShop = (inv: Pick<InvoiceRow, "payment_method">) => inv.payment_method === "card" || inv.payment_method === "cash";
/** Stellt den Beleg für PDF, XML und Prüfung zusammen. */
async function assemble(c: Client, p: Principal, inv: InvoiceRow, mode: InvoiceDocument["mode"], at?: { number: string; date: string }): Promise<{ doc: InvoiceDocument; items: ItemRow[]; issues: Issue[]; business: boolean; accounting: string | null; notice: boolean }> {
  const items = await loadItems(c, inv.id), partner = await loadPartner(c, inv.partner_id);
  const taxes = (await c.query("SELECT category, rate, line_total, discount, base, tax FROM invoice_tax WHERE invoice_id = $1 ORDER BY category, rate DESC", [inv.id])).rows;
  const seller = inv.seller ?? await loadIssuer(c, p, inv.bank_account_id), buyer = inv.buyer ?? partner.buyer;
  const date = at?.date ?? inv.day ?? today();
  const { dueOn, discountOn } = paymentDates(date, { netDays: inv.net_days, discountDays: paidInShop(inv) ? 0 : inv.discount_days, discountPercent: inv.terms_discount_percent });
  const mandate = inv.payment_method === "direct_debit" ? (await c.query("SELECT reference, iban, status FROM sepa_mandate WHERE id = $1", [inv.mandate_id])).rows[0] : null;
  const preceding = inv.corrects_id ? (await c.query("SELECT number, invoice_date::text AS date FROM invoice WHERE id = $1", [inv.corrects_id])).rows : [];
  // Nur die Schlussrechnung zieht ab; ihr Storno nimmt die Abzüge als gewöhnliche Zeilen zurück
  const advances = inv.kind !== "final" ? [] : (await c.query(
    `SELECT a.number, a.invoice_date::text AS date, a.net_total AS net, a.tax_total AS tax, a.gross_total AS gross FROM invoice a WHERE a.id IN (SELECT deducts_invoice_id FROM invoice_item WHERE invoice_id = $1) ORDER BY a.number`, [inv.id])).rows;
  const settings = (await c.query("SELECT default_notice FROM finance_settings")).rows[0];
  const period = await taxPeriodOn(c, date);
  const positive = compare(inv.gross_total, "0") > 0;
  const notice = !partner.business && settings.default_notice && positive && !paidInShop(inv);
  const notes = [...new Set(items.map((i) => i.tax_note).filter(Boolean))];
  // § 14 Abs. 4 Satz 1 Nr. 6a UStG, siehe TAX_RULES INVOICE-CASH-NOTE
  if (period?.accounting === "cash" && date >= TAX_RULES.find((r) => r.id === "INVOICE-CASH-NOTE")!.validFrom && items.some((i) => i.tax_category === "S")) notes.push("Versteuerung nach vereinnahmten Entgelten");
  if (notice) notes.push("Ohne Zahlung kommen Sie spätestens 30 Tage nach Fälligkeit und Zugang dieser Rechnung in Verzug (§ 286 Abs. 3 BGB).");
  // § 14 Abs. 4 Satz 1 Nr. 9 UStG; der Hinweis steht auch bei Leistungen vor Ort ohne Grundstücksbezug, dort schadet er nicht
  if (!partner.business && compare(inv.gross_total, SMALL_AMOUNT) > 0 && items.some((i) => i.supply === "onsite" || i.supply === "construction")) notes.push("Bitte bewahren Sie diese Rechnung zwei Jahre lang auf (§ 14b Abs. 1 Satz 5 UStG).");
  const lines: DocumentLine[] = items.map((i) => ({
    name: i.name, description: i.description, articleNumber: i.article ?? "", quantity: i.quantity, unit: i.unit, unitCode: i.unit_code, unitPrice: i.unit_price, discountPercent: i.discount_percent, netAmount: i.net_amount, serviceFrom: i.from, serviceTo: i.to,
    treatment: i.treatment ?? "not_taxable", category: (i.tax_category ?? "O") as DocumentLine["category"], rate: i.tax_rate ?? "0.00", note: i.tax_note, deduction: i.kind === "deduction",
  }));
  const doc: InvoiceDocument = {
    mode, kind: inv.kind, format: inv.format, number: at?.number ?? inv.number ?? "", date, dueOn: inv.due ?? dueOn, discountOn: inv.status === "draft" ? (positive ? discountOn : null) : inv.discount_until, discountDays: inv.discount_days, termsDiscountPercent: inv.terms_discount_percent,
    title: inv.title, intro: inv.intro_text, closing: inv.closing_text, orderReference: inv.order_reference, customerUser: inv.customer_user, customerCostCenter: inv.customer_cost_center, orderNumber: /^(?:[A-Z]{1,5}-?[\d-]+|\d{7}(?:-\d+)?)(?=$|\s)/.exec(inv.reference_label)?.[0] ?? "", buyerReference: inv.buyer_reference || partner.buyerReference, shipToCountry: inv.ship_to_country, seller, buyer,
    preceding: [...preceding, ...advances.map((a) => ({ number: a.number, date: a.date }))], reason: inv.correction_reason, advances, payment: { method: inv.payment_method, mandateReference: mandate?.reference ?? "", debtorIban: mandate?.iban ?? "" },
    lines, discountPercent: inv.discount_percent, notes,
    totals: { lineTotal: inv.line_total, discount: inv.discount_total, net: inv.net_total, tax: inv.tax_total, gross: inv.gross_total, groups: taxes.map((t) => ({ category: t.category, rate: t.rate, lineTotal: t.line_total, discount: t.discount, base: t.base, tax: t.tax })) },
  };
  const issues = checkInvoice({
    kind: inv.kind, date, seller, buyer: { ...buyer, reference: doc.buyerReference }, format: inv.format, sellerContact: { name: seller.contactName, phone: seller.contactPhone, email: seller.contactEmail }, buyerEmail: buyer.email, iban: seller.iban,
    gross: inv.gross_total, dueOn: doc.dueOn, precedingNumber: preceding[0]?.number ?? null, correctionReason: inv.correction_reason,
    lines: items.map((i) => ({ name: i.name, quantity: i.quantity, unit: i.unit, serviceFrom: i.from, serviceTo: i.to, treatment: i.treatment })),
    business: partner.business, priorTurnover: inv.format === "pdf" ? await priorTurnover(c, Number(date.slice(0, 4))) : null,
  });
  if (isXRechnung(inv.format) && checkRoutingId(doc.buyerReference) === false) issues.push({ field: "buyerReference", code: "INVOICE_ROUTING_ID" });
  if (inv.payment_method === "direct_debit" && (!mandate || mandate.status !== "active" || !seller.creditorId)) issues.push({ field: "mandateId", code: "INVOICE_MANDATE" });
  return { doc, items, issues, business: partner.business, accounting: period?.accounting ?? null, notice };
}

// ── Festschreibung ──

/** Inhalt für das Siegel: feste Spaltenliste und Reihenfolge, damit die Prüfung denselben Text ergibt. */
async function sealContent(c: Client, id: string): Promise<string> {
  const head = (await c.query(
    `SELECT number, kind, partner_id, invoice_date::text, service_from::text, service_to::text, title, order_reference, buyer_reference, format, net_days, discount_days, terms_discount_percent, due_on::text, discount_on::text, discount_percent,
            payment_method, corrects_id, correction_reason, intro_text, closing_text, currency, line_total, discount_total, net_total, tax_total, gross_total, accounting, seller, buyer FROM invoice WHERE id = $1`, [id])).rows[0];
  // Später hinzugekommene Angaben zählen nur, wenn sie gefüllt sind; ältere Siegel bleiben so gültig
  const { customer_user, customer_cost_center } = (await c.query("SELECT customer_user, customer_cost_center FROM invoice WHERE id = $1", [id])).rows[0];
  if (customer_user) head.customer_user = customer_user;
  if (customer_cost_center) head.customer_cost_center = customer_cost_center;
  const items = (await c.query(
    `SELECT position, kind, billable_item_id, product_id, corrects_item_id, deducts_invoice_id, name, description, quantity, unit, unit_code, unit_price, discount_percent, net_amount, service_from::text, service_to::text,
            treatment, tax_category, tax_rate, tax_note, tax_rule, tax_rules_version, tax_manual, tax_reason, tax_decided_by_name FROM invoice_item WHERE invoice_id = $1 ORDER BY position`, [id])).rows;
  const taxes = (await c.query("SELECT category, rate, line_total, discount, base, tax FROM invoice_tax WHERE invoice_id = $1 ORDER BY category, rate", [id])).rows;
  return JSON.stringify({ head, items, taxes });
}
const sealHash = (s: { chainNo: number; number: string; content: string; pdf: string; xml: string; previous: string }) => hash([s.previous, String(s.chainNo), s.number, s.content, s.pdf, s.xml].join("\n"));
const GENESIS = "0".repeat(64);

/** Ohne Steuermodus zum Rechnungsdatum gibt es keine Rechnung */
export async function assertTaxPeriod(c: Client, date: string) {
  if (!(await taxPeriodOn(c, date))) throw new AppError(409, "TAX_PERIOD_MISSING");
}

/** Schreibt einen Entwurf fest: Nummer, Dateien, Siegel, offener Posten, Buchung und Vorrat in einer Transaktion. */
export async function issueInvoice(c: Client, p: Principal, id: string, config: Pick<Config, "einvoiceTools">, version?: string): Promise<{ number: string }> {
  const before = await lockInvoice(c, id, "draft");
  if (version !== undefined) assertVersion(version, before.version);
  await recalculate(c, p, id);
  const inv = await lockInvoice(c, id, "draft"), now = today(), date = inv.day ?? now;
  const check = await assemble(c, p, inv, "issued");
  if (check.issues.length) throw validationError(check.issues);
  await assertTaxPeriod(c, date);
  if (inv.kind !== "correction" && inv.kind !== "cancellation") await assertSmallBusiness(c, date, check.doc.totals.net);
  // Ab hier reihen sich gleichzeitige Festschreibungen auf: beide Kreise teilen sich eine Siegelkette, deshalb sperrt immer der Rechnungskreis
  await c.query("SELECT 1 FROM number_range WHERE object = 'invoice' FOR UPDATE");
  const number = await nextNumber(c, inv.kind === "correction" || inv.kind === "cancellation" ? "invoice_credit" : "invoice");
  const last = (await c.query("SELECT s.chain_no, s.hash, i.invoice_date::text AS day FROM invoice_seal s JOIN invoice i ON i.id = s.invoice_id ORDER BY s.chain_no DESC LIMIT 1")).rows[0];
  if (date > now || (last && date < last.day)) throw validationError([{ field: "date", code: "INVOICE_DATE_ORDER" }]);
  if (inv.corrects_id) await assertCorrectable(c, inv);

  const created = new Date(), name = await actorName(c, p);
  const { doc } = await assemble(c, p, inv, "issued", { number, date });
  const xml = invoiceXml(doc), pdf = await invoicePdf(doc, xml, created, await loadStyle(c));
  const base = `${TITLES[inv.kind]} ${number}`;
  const pdfFile = await storeBlob(c, p, `${base}.pdf`, "application/pdf", pdf);
  const xmlFile = xml ? await storeBlob(c, p, `${base}.xml`, "application/xml", Buffer.from(xml, "utf8")) : null;
  await c.query(
    `UPDATE invoice SET status = 'issued', number = $2, invoice_date = $3, due_on = $4, discount_on = $5, buyer_reference = $6, seller = $7, buyer = $8, accounting = $9, default_notice = $10, pdf_file_id = $11, xml_file_id = $12, issued_at = $13, issued_by_name = $14 WHERE id = $1`,
    [id, number, date, doc.dueOn, doc.discountOn, doc.buyerReference, doc.seller, doc.buyer, check.accounting, check.notice, pdfFile.id, xmlFile?.id ?? null, created, name]);
  const content = await sealContent(c, id), chainNo = (last?.chain_no ?? 0) + 1, previous = last?.hash ?? GENESIS;
  const seal = { chainNo, number, content: hash(content), pdf: pdfFile.sha256, xml: xmlFile?.sha256 ?? "", previous };
  await c.query("INSERT INTO invoice_seal (tenant_id, chain_no, invoice_id, number, content, content_sha256, pdf_sha256, xml_sha256, previous_hash, hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
    [p.tenantId, chainNo, id, number, content, seal.content, seal.pdf, seal.xml, previous, sealHash(seal)]);

  await c.query("UPDATE billable_item SET status = 'invoiced' WHERE id IN (SELECT billable_item_id FROM invoice_item WHERE invoice_id = $1)", [id]);
  for (const s of (await c.query("SELECT i.id AS item, i.quantity, b.source_type, b.source_id, b.reference_type, b.reference_id, t.delivery_id FROM invoice_item i JOIN billable_item b ON b.id = i.billable_item_id LEFT JOIN delivery_item t ON b.source_type = 'delivery_item' AND t.id = b.source_id WHERE i.invoice_id = $1", [id])).rows) {
    // Folgezeilen eines Stornos verweisen auf die ursprüngliche Vorratszeile; die Kette läuft über den stornierten Beleg
    if (s.source_type === "invoice_cancellation") continue;
    // Vorgänger ist der Beleg, nicht seine Position: Auftrag → Lieferung → Rechnung, sonst die Klammer (Auftrag, Vertrag, Serviceauftrag)
    const from = s.delivery_id ? { type: "delivery", id: s.delivery_id } : s.reference_type && s.reference_id ? { type: s.reference_type, id: s.reference_id } : { type: s.source_type, id: s.source_id };
    await linkDocuments(c, p, { ...from, itemId: from.id === s.source_id ? null : s.source_id }, { type: "invoice", id, itemId: s.item }, s.quantity);
  }
  for (const a of (await c.query("SELECT advance_id FROM invoice_deduction WHERE invoice_id = $1", [id])).rows) await linkDocuments(c, p, { type: "invoice", id: a.advance_id }, { type: "invoice", id });
  if (inv.corrects_id) await linkDocuments(c, p, { type: "invoice", id: inv.corrects_id }, { type: "invoice", id });

  if (!isZero(inv.gross_total)) {
    const card = inv.payment_method === "card" && compare(inv.gross_total, "0") > 0;
    const item = (await c.query(
      `INSERT INTO open_item (tenant_id, side, partner_id, invoice_id, number, document_date, due_on, discount_on, discount_percent, amount, open_amount, dunning_blocked, dunning_note) VALUES ($1,'receivable',$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$11) RETURNING id`,
      [p.tenantId, inv.partner_id, id, number, date, doc.dueOn, doc.discountOn, doc.discountOn ? inv.terms_discount_percent : "0", inv.gross_total,
        // Bis der Kartenanbieter auszahlt, bleibt der Posten offen; gemahnt wird der Kunde dafür nicht
        card, card ? "Kartenzahlung laut Vermerk, Gutschrift des Kartenanbieters abwarten" : ""])).rows[0].id;
    // Gutschriften mindern zuerst die berichtigte Rechnung
    if (inv.corrects_id && inv.gross_total.startsWith("-")) {
      const original = (await c.query("SELECT id, open_amount FROM open_item WHERE invoice_id = $1 AND open_amount > 0", [inv.corrects_id])).rows[0];
      if (original) await clearItems(c, p, { partnerId: inv.partner_id, debitId: original.id, creditId: item, day: date, reference: `Verrechnung ${number}` });
    }
  }
  if (inv.kind === "cancellation") await releaseCancelled(c, inv.corrects_id!, id);
  // Storno und Korrektur mindern bereits gutgeschriebenes Guthaben am Vertragskonto
  await syncTopUps(c, p, [id], { day: date, document: { type: "invoice", id, label: number } });
  await postInvoiceEntry(c, p, { id, number, date, partnerId: inv.partner_id, kind: inv.kind, gross: inv.gross_total, cash: check.accounting === "cash" });
  await audit(c, p.tenantId, p.userId, "issue", "invoice", id, { number: { new: number }, hash: { new: sealHash(seal) } });
  if (config.einvoiceTools) await enqueue(c, p.tenantId, "finance.check", `finance.check:${id}`, id, {}, 3);
  return { number };
}

/** Eine Berichtigung darf den ursprünglichen Betrag nicht unter null drücken; stornierte Belege sind abgeschlossen. */
async function assertCorrectable(c: Client, inv: InvoiceRow) {
  const original = await lockInvoice(c, inv.corrects_id!, "issued");
  const others = (await c.query("SELECT kind, gross_total FROM invoice WHERE corrects_id = $1 AND status = 'issued'", [original.id])).rows;
  if (others.some((o) => o.kind === "cancellation")) throw new AppError(409, "INVOICE_CANCELLED");
  const rest = add(original.gross_total, inv.gross_total, ...others.map((o) => o.gross_total));
  if (original.gross_total.startsWith("-") ? compare(rest, "0") > 0 : compare(rest, "0") < 0) throw new AppError(409, "INVOICE_OVERCORRECTED");
  if (inv.kind === "cancellation" && (await c.query("SELECT 1 FROM invoice_deduction WHERE advance_id = $1 AND released_at IS NULL", [original.id])).rowCount) throw new AppError(409, "INVOICE_ADVANCE_USED");
}
/**
 * Regel für den Fakturavorrat: Die abgerechnete Zeile bleibt "invoiced" und behält ihren Beleg. Ein Storno legt für jede Leistung eine neue offene Zeile an
 * (Herkunft invoice_cancellation, Schlüssel = Stornobeleg). Eine Rechnungskorrektur ändert den Vorrat nicht.
 */
async function releaseCancelled(c: Client, originalId: string, cancellationId: string) {
  await c.query(
    `INSERT INTO billable_item (tenant_id, partner_id, source_type, source_id, source_key, reference_type, reference_id, reference_label, product_id, cost_center_id, name, description, service_from, service_to,
       quantity, unit, unit_code, unit_price, discount_percent, net_amount, tax_class, cost_amount)
     SELECT b.tenant_id, b.partner_id, 'invoice_cancellation', b.id, $2, b.reference_type, b.reference_id, b.reference_label, b.product_id, b.cost_center_id, b.name, b.description, b.service_from, b.service_to,
       b.quantity, b.unit, b.unit_code, b.unit_price, b.discount_percent, b.net_amount, b.tax_class, b.cost_amount
     FROM billable_item b WHERE b.id IN (SELECT billable_item_id FROM invoice_item WHERE invoice_id = $1) ON CONFLICT DO NOTHING`, [originalId, cancellationId]);
  await c.query("UPDATE invoice_deduction SET released_at = now() WHERE invoice_id = $1 AND released_at IS NULL", [originalId]);
}

export interface SealReport { ok: boolean; count: number; lastNumber: string; lastHash: string; findings: { number: string; code: string }[] }
/** Prüft Kette, Nummernfolge, Dateien und den heutigen Inhalt jedes festgeschriebenen Belegs. */
export async function verifySeals(c: Client): Promise<SealReport> {
  const findings: SealReport["findings"] = [];
  let previous = GENESIS, count = 0, lastNumber = "";
  const lastValues = new Map<string, number>();
  const seals = (await c.query(
    `SELECT s.*, f.content AS pdf, x.content AS xml FROM invoice_seal s JOIN invoice i ON i.id = s.invoice_id LEFT JOIN finance_file f ON f.id = i.pdf_file_id LEFT JOIN finance_file x ON x.id = i.xml_file_id ORDER BY s.chain_no`)).rows;
  for (const s of seals) {
    const bad = (code: string) => findings.push({ number: s.number, code });
    count++;
    if (s.chain_no !== count) { bad("CHAIN_GAP"); count = s.chain_no; }
    if (s.previous_hash !== previous) bad("CHAIN_BROKEN");
    if (sealHash({ chainNo: s.chain_no, number: s.number, content: s.content_sha256, pdf: s.pdf_sha256, xml: s.xml_sha256, previous: s.previous_hash }) !== s.hash) bad("SEAL_CHANGED");
    if (hash(s.content) !== s.content_sha256 || await sealContent(c, s.invoice_id) !== s.content) bad("CONTENT_CHANGED");
    if (!s.pdf || hash(s.pdf) !== s.pdf_sha256 || (s.xml ? hash(s.xml) : "") !== s.xml_sha256) bad("FILE_CHANGED");
    // Fortlaufend ist jeder Kreis für sich (Kürzel oder die ersten beiden von sieben Stellen); ein Wechsel des Kreises ist keine Lücke
    const [, range = "", digits = ""] = /^(\d\d(?=\d{5}$)|.*?)(\d+)$/.exec(s.number) ?? [], value = Number(digits), before = lastValues.get(range);
    if (before !== undefined && value !== before + 1) bad("NUMBER_GAP");
    lastValues.set(range, value);
    previous = s.hash;
    lastNumber = s.number;
  }
  const missing = (await c.query("SELECT number FROM invoice i WHERE status = 'issued' AND NOT EXISTS (SELECT 1 FROM invoice_seal s WHERE s.invoice_id = i.id)")).rows;
  findings.push(...missing.map((m) => ({ number: m.number, code: "SEAL_MISSING" })));
  return { ok: !findings.length, count, lastNumber, lastHash: count ? previous : "", findings };
}

// ── Entwürfe ──

export interface DraftInput { partnerId: string; kind?: InvoiceKind; title?: string; billableItemIds?: string[]; reference?: { type: string; id: string | null; label: string } }
export async function createDraft(c: Client, p: Principal, d: DraftInput): Promise<string> {
  const b = (await c.query("SELECT b.is_customer, t.net_days, t.discount_days, t.discount_percent FROM business_partner b LEFT JOIN payment_term t ON t.id = b.payment_term_id WHERE b.id = $1", [d.partnerId])).rows[0];
  if (!b?.is_customer) throw new AppError(409, "REFERENCE_INVALID");
  const s = (await c.query("SELECT default_format, invoice_intro, invoice_closing FROM finance_settings")).rows[0], partner = await loadPartner(c, d.partnerId);
  const { rows } = await c.query(
    `INSERT INTO invoice (tenant_id, kind, partner_id, title, reference_type, reference_id, reference_label, buyer_reference, format, net_days, discount_days, terms_discount_percent, intro_text, closing_text)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
    [p.tenantId, d.kind ?? "invoice", d.partnerId, d.title?.trim() ?? "", d.reference?.type ?? "", d.reference?.id ?? null, d.reference?.label ?? "", partner.buyerReference, partner.format ?? s.default_format,
      b.net_days ?? 14, b.discount_days ?? 0, b.discount_percent ?? "0", s.invoice_intro, s.invoice_closing]);
  const id = rows[0].id as string;
  if (d.billableItemIds?.length) await takeBillables(c, p, id, d.partnerId, d.billableItemIds);
  await recalculate(c, p, id);
  return id;
}

/** Übernimmt Leistungen aus dem Vorrat. Zeilensperre und eindeutiger Index schließen eine doppelte Abrechnung aus. */
async function takeBillables(c: Client, p: Principal, invoiceId: string, partnerId: string, ids: string[]) {
  const wanted = [...new Set(ids)];
  const { rows } = await c.query("SELECT *, service_from::text AS sf, service_to::text AS st FROM billable_item WHERE id = ANY($1) ORDER BY id FOR UPDATE", [wanted]);
  if (rows.length !== wanted.length || rows.some((r) => r.partner_id !== partnerId)) throw new AppError(409, "REFERENCE_INVALID");
  if (rows.some((r) => r.status !== "open")) throw new AppError(409, "BILLABLE_TAKEN");
  rows.sort((a, b) => a.reference_label.localeCompare(b.reference_label) || a.sf.localeCompare(b.sf) || a.created_at - b.created_at);
  let position = await nextPosition(c, invoiceId);
  // Rechnung zu genau einem Vorgang: sein Bezug steht im Kopf
  const [one] = rows;
  if (one?.reference_id && position === 1 && rows.every((r) => r.reference_id === one.reference_id))
    await c.query("UPDATE invoice SET reference_type = $2, reference_id = $3, reference_label = $4 WHERE id = $1 AND reference_id IS NULL", [invoiceId, one.reference_type, one.reference_id, one.reference_label]);
  const refs = await placeRefs(c, invoiceId, position === 1, rows.map((r) => r.reference_id));
  /** Angaben des Kunden stehen einmal je Vorgang */
  const own = (id: string | null) => { const text = (id && refs.get(id)) || ""; if (id) refs.delete(id); return text; };
  for (const b of rows)
    await insertItem(c, p, invoiceId, partnerId, {
      position: position++, billableItemId: b.id, productId: b.product_id, costCenterId: b.cost_center_id, name: b.name, description: [b.description, own(b.reference_id)].filter(Boolean).join("\n"), quantity: b.quantity, unit: b.unit, unitCode: b.unit_code, unitPrice: b.unit_price,
      discountPercent: b.discount_percent, netAmount: b.net_amount, serviceFrom: b.sf, serviceTo: b.st, taxClass: b.tax_class, supply: await supplyOf(c, b.product_id),
    });
  await c.query("UPDATE billable_item SET status = 'drafted' WHERE id = ANY($1)", [wanted]);
}
const supplyOf = async (c: Client, productId: string | null): Promise<SupplyKind> => {
  const x = productId ? (await c.query("SELECT kind, construction, reverse_charge_goods FROM product WHERE id = $1", [productId])).rows[0] : undefined;
  return x?.kind === "goods" ? (x.reverse_charge_goods ? "goods_13b" : "goods") : x?.construction ? "construction" : "service";
};
const nextPosition = async (c: Client, invoiceId: string): Promise<number> => (await c.query("SELECT coalesce(max(position), 0)::int + 1 AS n FROM invoice_item WHERE invoice_id = $1", [invoiceId])).rows[0].n;

interface ItemInput {
  position: number; kind?: "item" | "deduction"; billableItemId?: string | null; productId?: string | null; costCenterId?: string | null; correctsItemId?: string | null; deductsInvoiceId?: string | null; name: string; description?: string;
  quantity: string; unit: string; unitCode?: string; unitPrice: string; discountPercent?: string; netAmount?: string; serviceFrom: string | null; serviceTo: string | null; taxClass?: string; supply?: string;
  tax?: { treatment: string; category: string; rate: string; note: string; rule: string; version: string; reason: string };
}
export async function insertItem(c: Client, p: Principal, invoiceId: string, partnerId: string, i: ItemInput): Promise<string> {
  const { rows } = await c.query(
    `INSERT INTO invoice_item (tenant_id, invoice_id, partner_id, position, kind, billable_item_id, product_id, cost_center_id, corrects_item_id, deducts_invoice_id, name, description, quantity, unit, unit_code, unit_price, discount_percent, net_amount,
       service_from, service_to, tax_class, supply, treatment, tax_category, tax_rate, tax_note, tax_rule, tax_rules_version, tax_reason)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29) RETURNING id`,
    [p.tenantId, invoiceId, partnerId, i.position, i.kind ?? "item", i.billableItemId ?? null, i.productId ?? null, i.costCenterId ?? null, i.correctsItemId ?? null, i.deductsInvoiceId ?? null, i.name, i.description ?? "", i.quantity, i.unit, i.unitCode ?? "C62",
      i.unitPrice, i.discountPercent ?? "0", i.netAmount ?? lineAmount(i.quantity, i.unitPrice, i.discountPercent ?? "0"), i.serviceFrom, i.serviceTo, i.taxClass ?? "standard", i.supply ?? "service",
      i.tax?.treatment ?? null, i.tax?.category ?? null, i.tax?.rate ?? null, i.tax?.note ?? "", i.tax?.rule ?? "", i.tax?.version ?? "", i.tax?.reason ?? ""]);
  return rows[0].id;
}
/** Zieht Abschlagsrechnungen in der Schlussrechnung ab. */
export async function deductAdvances(c: Client, p: Principal, inv: Pick<InvoiceRow, "id" | "partner_id">, ids: string[]) {
  let position = await nextPosition(c, inv.id);
  for (const id of [...new Set(ids)].sort()) {
    const a = await lockInvoice(c, id, "issued");
    const taken = (await c.query("SELECT 1 FROM invoice_deduction WHERE advance_id = $1 AND released_at IS NULL UNION ALL SELECT 1 FROM invoice WHERE corrects_id = $1 AND status = 'issued' AND kind = 'cancellation'", [id])).rowCount;
    if (a.kind !== "advance" || a.partner_id !== inv.partner_id) throw new AppError(409, "REFERENCE_INVALID");
    if (taken) throw new AppError(409, "INVOICE_ADVANCE_USED");
    await c.query("INSERT INTO invoice_deduction (tenant_id, invoice_id, advance_id) VALUES ($1,$2,$3)", [p.tenantId, inv.id, id]);
    // Je Steuergruppe eine Abzugszeile, inzwischen berichtigte Beträge eingeschlossen
    const groups = (await c.query(
      `SELECT t.category, t.rate, sum(t.base)::text AS base, (SELECT json_build_object('treatment', x.treatment, 'note', x.tax_note, 'version', x.tax_rules_version) FROM invoice_item x WHERE x.invoice_id = $1 AND x.tax_category = t.category AND x.tax_rate = t.rate LIMIT 1) AS tax
       FROM invoice_tax t JOIN invoice i ON i.id = t.invoice_id WHERE i.status = 'issued' AND (i.id = $1 OR i.corrects_id = $1) GROUP BY t.category, t.rate ORDER BY t.category, t.rate DESC`, [id])).rows;
    for (const g of groups.filter((x) => !isZero(x.base)))
      await insertItem(c, p, inv.id, inv.partner_id, {
        position: position++, kind: "deduction", deductsInvoiceId: id, name: `Abzug Abschlagsrechnung ${a.number} vom ${day(a.day!)}`, quantity: "-1", unit: "pauschal", unitPrice: g.base, serviceFrom: a.day, serviceTo: a.day,
        tax: { treatment: g.tax.treatment, category: g.category, rate: g.rate, note: g.tax.note, rule: "INVOICE-FINAL", version: g.tax.version, reason: "" },
      });
  }
}
const copyTax = (i: ItemRow) => ({ treatment: i.treatment!, category: i.tax_category!, rate: i.tax_rate!, note: i.tax_note, rule: i.tax_rule, version: i.tax_rules_version, reason: i.tax_reason });

/** Folgebeleg mit umgekehrten Mengen; ein Storno nimmt frühere Korrekturen mit zurück. `pick` beschränkt eine Korrektur auf Teilmengen; ohne `net` rechnet die Menge den Betrag. */
export async function createFollowUp(c: Client, p: Principal, original: InvoiceRow, kind: "correction" | "cancellation", reason: string, pick?: (i: { id: string; position: number }) => { quantity: string; net?: string } | null): Promise<string> {
  if (original.kind === "correction" || original.kind === "cancellation") throw new AppError(409, "INVOICE_FOLLOW_UP");
  const related = (await c.query("SELECT id, kind, status FROM invoice WHERE corrects_id = $1 AND status <> 'test' ORDER BY created_at", [original.id])).rows;
  if (related.some((r) => r.kind === "cancellation")) throw new AppError(409, "INVOICE_CANCELLED");
  if (kind === "cancellation" && related.some((r) => r.status === "draft")) throw new AppError(409, "INVOICE_CORRECTION_OPEN");
  const id = (await c.query(
    `INSERT INTO invoice (tenant_id, kind, partner_id, title, reference_type, reference_id, reference_label, order_reference, customer_user, customer_cost_center, buyer_reference, format, ship_to_country, net_days, discount_percent, bank_account_id, corrects_id, correction_reason)
     SELECT tenant_id, $2, partner_id, title, reference_type, reference_id, reference_label, order_reference, customer_user, customer_cost_center, buyer_reference, format, ship_to_country, 0, discount_percent, bank_account_id, id, $3 FROM invoice WHERE id = $1 RETURNING id`, [original.id, kind, reason.trim()])).rows[0].id as string;
  let position = 1;
  for (const source of [original.id, ...(kind === "cancellation" ? related.map((r) => r.id as string) : [])])
    for (const i of await loadItems(c, source)) {
      const part = pick ? pick(i) : { quantity: i.quantity, net: i.net_amount };
      if (!part) continue;
      await insertItem(c, p, id, original.partner_id, {
        // Abzüge der Schlussrechnung werden als gewöhnliche Zeilen zurückgenommen; kind bliebe sonst an den Abschlag gebunden
        position: position++, kind: i.kind, deductsInvoiceId: i.deducts_invoice_id, productId: i.product_id, costCenterId: i.cost_center_id, correctsItemId: i.id, name: i.name, description: i.description, quantity: negate(part.quantity), unit: i.unit, unitCode: i.unit_code,
        unitPrice: i.unit_price, discountPercent: i.discount_percent, ...(part.net === undefined ? {} : { netAmount: negate(part.net) }), serviceFrom: i.from, serviceTo: i.to, taxClass: i.tax_class, supply: i.supply, tax: copyTax(i),
      });
    }
  await recalculate(c, p, id);
  return id;
}

// ── Ansicht ──
export async function viewInvoice(c: Client, p: Principal, id: string) {
  const inv = (await c.query(`${SELECT} WHERE i.id = $1`, [id])).rows[0] as InvoiceRow | undefined;
  if (!inv) throw new AppError(404, "NOT_FOUND");
  const { doc, items, issues, business } = await assemble(c, p, inv, inv.status), taxMode = await missingTaxMode(c, inv, doc.date, items);
  const list = async (sql: string) => (await c.query(sql, [id])).rows;
  const open = (await c.query(`SELECT id, version, amount, open_amount AS open, due_on::text AS "dueOn", discount_on::text AS "discountOn", dunning_level AS "dunningLevel", dunning_blocked AS "dunningBlocked" FROM open_item WHERE invoice_id = $1`, [id])).rows[0] ?? null;
  // Vorgänge, aus denen abgerechnet wird: der Bezug der Rechnung und die der übernommenen Leistungen
  const sources = (await list(`SELECT DISTINCT type, id, label FROM (SELECT reference_type AS type, reference_id AS id, reference_label AS label FROM invoice WHERE id = $1 AND reference_id IS NOT NULL
    UNION ALL SELECT b.reference_type, b.reference_id, b.reference_label FROM invoice_item x JOIN billable_item b ON b.id = x.billable_item_id WHERE x.invoice_id = $1 AND b.reference_id IS NOT NULL) s ORDER BY label LIMIT 50`))
    .filter((s, i, all) => all.findIndex((x) => x.id === s.id) === i).map((s) => ({ ...s, route: documentRoute(p, s.type, s.id) }));
  // Buchungen der Rechnung und ihrer Zahlungen; nur wer Finanzen lesen darf
  const books = p.permissions.has("finance.read");
  const entries = books ? await list(
    `SELECT e.id, e.entry_no AS no, e.posted_on::text AS day, e.source_type AS source, e.text, (SELECT sum(l.debit)::text FROM journal_line l WHERE l.entry_id = e.id) AS total FROM journal_entry e
     WHERE (e.source_type = 'invoice' AND e.source_id = $1) OR (e.source_type = 'payment' AND e.source_id IN (SELECT a.payment_id FROM payment_allocation a JOIN open_item o ON o.id = a.open_item_id WHERE o.invoice_id = $1)) ORDER BY e.entry_no`) : [];
  return {
    sources, entries, ledger: books && (await ledgerStart(c)) !== null,
    id: inv.id, version: inv.version, number: inv.number, kind: inv.kind, status: inv.status, partnerId: inv.partner_id, title: inv.title, date: inv.day, effectiveDate: doc.date, dueOn: doc.dueOn, discountOn: doc.discountOn,
    reference: { type: inv.reference_type, id: inv.reference_id, label: inv.reference_label }, orderReference: inv.order_reference, customerUser: inv.customer_user, customerCostCenter: inv.customer_cost_center, buyerReference: inv.buyer_reference, format: inv.format, shipToCountry: inv.ship_to_country, netDays: inv.net_days, discountDays: inv.discount_days,
    termsDiscountPercent: inv.terms_discount_percent, discountPercent: inv.discount_percent, paymentMethod: inv.payment_method, bankAccountId: inv.bank_account_id, mandateId: inv.mandate_id, intro: inv.intro_text, closing: inv.closing_text, internalNote: inv.internal_note,
    correctsId: inv.corrects_id, correctionReason: inv.correction_reason, business, seller: doc.seller, buyer: doc.buyer, totals: doc.totals, notes: doc.notes, advances: doc.advances, issuedAt: inv.issued_at, issuedBy: inv.issued_by_name, hasXml: Boolean(inv.xml_file_id), taxModeMissing: !!taxMode, taxMode,
    items: items.map((i) => ({
      id: i.id, position: i.position, kind: i.kind, billableItemId: i.billable_item_id, productId: i.product_id, article: i.article, costCenterId: i.cost_center_id, correctsItemId: i.corrects_item_id, name: i.name, description: i.description, quantity: i.quantity, unit: i.unit, unitCode: i.unit_code,
      unitPrice: i.unit_price, discountPercent: i.discount_percent, netAmount: i.net_amount, serviceFrom: i.from, serviceTo: i.to, taxClass: i.tax_class, supply: i.supply, treatment: i.treatment, category: i.tax_category, rate: i.tax_rate, taxNote: i.tax_note,
      taxRule: i.tax_rule, taxSource: TAX_RULES.find((r) => r.id === i.tax_rule)?.source ?? "", taxRulesVersion: i.tax_rules_version, taxManual: i.tax_manual, taxReason: i.tax_reason, taxDecidedBy: i.tax_decided_by_name, taxDecidedAt: i.tax_decided_at,
    })),
    issues: inv.status === "draft" ? issues : [], openItem: open,
    seal: (await list(`SELECT chain_no AS "chainNo", hash, previous_hash AS "previousHash", pdf_sha256 AS "pdfSha256", xml_sha256 AS "xmlSha256", created_at AS "createdAt" FROM invoice_seal WHERE invoice_id = $1`))[0] ?? null,
    checks: await list(`SELECT target, tool, tool_version AS "toolVersion", rules_version AS "rulesVersion", result, messages, file_sha256 AS "fileSha256", created_at AS "createdAt" FROM einvoice_check WHERE invoice_id = $1 ORDER BY created_at DESC, target`),
    related: await list(
      `SELECT DISTINCT i.id, i.number, i.kind, i.status, i.invoice_date::text AS date, i.gross_total AS gross FROM invoice i
       WHERE i.id <> $1 AND (i.corrects_id = $1 OR i.test_of_id = $1 OR i.id = (SELECT corrects_id FROM invoice WHERE id = $1) OR i.id IN (SELECT advance_id FROM invoice_deduction WHERE invoice_id = $1) OR i.id IN (SELECT invoice_id FROM invoice_deduction WHERE advance_id = $1)) ORDER BY i.number NULLS LAST`),
    payments: await list(
      `SELECT p.id, p.kind, p.paid_on::text AS "paidOn", p.reference, a.amount, a.discount, a.write_off AS "writeOff", a.note FROM payment_allocation a JOIN payment p ON p.id = a.payment_id JOIN open_item o ON o.id = a.open_item_id WHERE o.invoice_id = $1 ORDER BY a.created_at`),
    mails: await list(`SELECT DISTINCT m.id, m.recipient, m.status, m.detail, m.bounce, m.bounce_code AS "bounceCode", m.sent_at AS "sentAt", m.created_at AS "createdAt" FROM mail_file f JOIN mail_outbound m ON m.id = f.mail_id WHERE f.invoice_id = $1 ORDER BY "createdAt" DESC`),
    partnerName: doc.buyer.name,
  };
}

/** Bricht die Transaktion ab und trägt das gerechnete Ergebnis hinaus */
export class Preview extends Error { view: unknown; constructor(view: unknown) { super("preview"); this.view = view; } }

export function invoiceRoutes(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  const read = { permission: "invoice.internal" }, write = { permission: "invoice.write" }, issue = { permission: "invoice.issue" };
  const tags = ["invoices"];
  const nullable = <T extends { type: string }>(x: T) => ({ ...x, type: [x.type, "null"] });
  const draftBody = { partnerId: uuid, kind: oneOf(["invoice", "advance", "partial", "final"]), title: string(200), billableItemIds: { type: "array", items: uuid, maxItems: 500 }, reference: { type: "object", additionalProperties: false, required: ["type", "id", "label"], properties: { type: { type: "string", pattern: "^[a-z_]{0,40}$" }, id: nullable(uuid), label: string(200) } } };
  const itemBody = {
    name: { type: "string", minLength: 1, maxLength: 200 }, description: string(4000), quantity: exactNumber(3), unit: { type: "string", minLength: 1, maxLength: 20 }, unitCode: { type: "string", pattern: "^[A-Z0-9]{2,3}$" }, unitPrice: exactNumber(4), discountPercent: percent,
    serviceFrom: nullable(dayType), serviceTo: nullable(dayType), taxClass: oneOf(TAX_CLASSES), supply: oneOf(SUPPLY_KINDS), productId: nullable(uuid), costCenterId: nullable(uuid),
  };
  /** Änderung am Entwurf: sperren, Version prüfen, ausführen, neu rechnen, Ansicht liefern */
  const change = (p: Principal, id: string, ifMatch: string | undefined, fn: (c: Client, inv: InvoiceRow) => Promise<unknown>) => db.asPrincipal(p, async (c) => {
    const inv = await lockInvoice(c, id, "draft");
    assertVersion(ifMatch, inv.version);
    await fn(c, inv);
    await recalculate(c, p, id);
    return viewInvoice(c, p, id);
  });

  app.get("/api/v1/finance/billables", { config: read, schema: { tags, summary: "Offener Fakturavorrat, nach Kunde und Bezug gebündelt", querystring: { type: "object", additionalProperties: false, properties: { referenceId: { ...uuid, description: "Nur Leistungen zu diesem Vorgang" } } } } }, async (req) => { const p = requirePrincipal(req); return db.asPrincipal(p, async (c) => {
    const { rows } = await c.query(
      `SELECT b.partner_id AS "partnerId", p.name AS "partnerName", b.reference_type AS "referenceType", b.reference_id AS "referenceId", b.reference_label AS "referenceLabel", count(*) FILTER (WHERE b.status = 'open')::int AS "openCount",
              count(*) FILTER (WHERE b.status = 'blocked')::int AS "blockedCount", count(*) FILTER (WHERE b.status = 'drafted')::int AS "draftedCount", coalesce(sum(b.net_amount) FILTER (WHERE b.status = 'open'), 0)::text AS "openNet", min(b.service_from)::text AS "from", max(b.service_to)::text AS "to",
              json_agg(json_build_object('id', b.id, 'name', b.name, 'description', b.description, 'serviceFrom', b.service_from, 'serviceTo', b.service_to, 'quantity', b.quantity::text, 'unit', b.unit, 'unitPrice', b.unit_price::text, 'discountPercent', b.discount_percent::text,
                'netAmount', b.net_amount::text, 'taxClass', b.tax_class, 'status', b.status, 'blockReason', b.block_reason, 'version', b.version, 'parts', (SELECT count(*) FROM billable_item y WHERE y.status = 'open' AND b.status = 'open' AND coalesce(y.split_from, y.id) = coalesce(b.split_from, b.id)), 'invoiceId', (SELECT x.invoice_id FROM invoice_item x WHERE x.billable_item_id = b.id)) ORDER BY b.service_from, b.created_at) AS items
       FROM billable_item b JOIN business_partner p ON p.id = b.partner_id WHERE b.status IN ('open', 'blocked', 'drafted') AND ($1::uuid IS NULL OR b.reference_id = $1)
       GROUP BY b.partner_id, p.name, b.reference_type, b.reference_id, b.reference_label ORDER BY lower(p.name), min(b.service_from) LIMIT 500`, [(req.query as { referenceId?: string }).referenceId ?? null]);
    const refs = await customerRefs(c, rows.map((g) => g.referenceId));
    return { value: rows.map((g) => ({ ...g, route: documentRoute(p, g.referenceType, g.referenceId), customerRefs: refs.get(g.referenceId) ?? null })) };
  }); });
  app.post("/api/v1/finance/billables/:id/block", {
    config: write, schema: { tags, summary: "Leistung sperren (mit Begründung) oder freigeben; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["reason"], properties: { reason: { ...string(500), description: "leer = freigeben" } } } },
  }, async (req, reply) => {
    const { reason } = req.body as { reason: string };
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      const b = (await c.query("SELECT status, version FROM billable_item WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!b) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], b.version);
      if (!["open", "blocked"].includes(b.status)) throw new AppError(409, "BILLABLE_TAKEN");
      await c.query("UPDATE billable_item SET status = $2, block_reason = $3 WHERE id = $1", [idOf(req), reason.trim() ? "blocked" : "open", reason.trim()]);
    });
    return reply.code(204).send();
  });

  const part = (id: string, ifMatch: string | undefined, p: Principal, run: (c: Client) => Promise<unknown>) => db.asPrincipal(p, async (c) => {
    const b = (await c.query("SELECT version FROM billable_item WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!b) throw new AppError(404, "NOT_FOUND");
    assertVersion(ifMatch, b.version);
    await run(c);
  });
  app.post("/api/v1/finance/billables/:id/split", {
    config: write, schema: { tags, summary: "Offene Leistung teilen: die Zeile behält die genannte Menge, der Rest wird eine eigene Zeile. Verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["quantity"], properties: { quantity: { type: "string", pattern: "^\\d{1,10}(\\.\\d{1,3})?$" } } } },
  }, async (req, reply) => { await part(idOf(req), req.headers["if-match"], requirePrincipal(req), (c) => splitBillable(c, idOf(req), (req.body as { quantity: string }).quantity)); return reply.code(204).send(); });
  app.post("/api/v1/finance/billables/:id/join", { config: write, schema: { tags, summary: "Offene Teile einer geteilten Leistung wieder zusammenführen; verlangt If-Match", params: idParams } },
    async (req, reply) => { await part(idOf(req), req.headers["if-match"], requirePrincipal(req), (c) => joinBillable(c, idOf(req))); return reply.code(204).send(); });

  app.post("/api/v1/invoices", { config: write, schema: { tags, summary: "Entwurf anlegen, frei oder aus dem Fakturavorrat", body: { type: "object", additionalProperties: false, required: ["partnerId"], properties: draftBody } } }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => viewInvoice(c, p, await createDraft(c, p, req.body as DraftInput))));
  });
  app.post("/api/v1/invoices/preview", { config: write, schema: { tags, summary: "Vorschau einer Sammelrechnung: rechnet vollständig und speichert nichts", body: { type: "object", additionalProperties: false, required: ["partnerId"], properties: draftBody } } }, async (req) => {
    const p = requirePrincipal(req);
    try {
      return await db.asPrincipal(p, async (c) => { throw new Preview(await viewInvoice(c, p, await createDraft(c, p, req.body as DraftInput))); });
    } catch (e) { if (e instanceof Preview) return e.view; throw e; }
  });
  app.get("/api/v1/invoices/:id", { config: read, schema: { tags, summary: "Rechnung mit Positionen, Steuerentscheidungen, Prüfungen, Zahlungen und Belegfluss", params: idParams } }, async (req) => { const p = requirePrincipal(req); return db.asPrincipal(p, (c) => viewInvoice(c, p, idOf(req))); });

  const HEAD: Record<string, string> = {
    title: "title", date: "invoice_date", orderReference: "order_reference", customerUser: "customer_user", customerCostCenter: "customer_cost_center", buyerReference: "buyer_reference", format: "format", shipToCountry: "ship_to_country", netDays: "net_days", discountDays: "discount_days", termsDiscountPercent: "terms_discount_percent",
    discountPercent: "discount_percent", paymentMethod: "payment_method", bankAccountId: "bank_account_id", mandateId: "mandate_id", intro: "intro_text", closing: "closing_text", internalNote: "internal_note", correctionReason: "correction_reason", kind: "kind",
  };
  app.patch("/api/v1/invoices/:id", {
    config: write, schema: {
      tags, summary: "Kopf des Entwurfs ändern; verlangt If-Match", params: idParams, body: {
        type: "object", additionalProperties: false, minProperties: 1, properties: {
          title: string(200), date: nullable(dayType), orderReference: string(100), customerUser: string(100), customerCostCenter: string(100), buyerReference: string(100), format: oneOf(INVOICE_FORMATS), shipToCountry: { type: ["string", "null"], pattern: "^[A-Z]{2}$" }, netDays: { type: "integer", minimum: 0, maximum: 365 }, discountDays: { type: "integer", minimum: 0, maximum: 365 },
          termsDiscountPercent: percent, discountPercent: percent, paymentMethod: { ...oneOf(["transfer", "direct_debit", "card"]), description: "card = Vermerk über eine Zahlung am eigenständigen Kartengerät. Bar gibt es hier nicht: Das bucht nur die Registrierkasse mit TSE (§ 146a AO)" }, bankAccountId: nullable(uuid), mandateId: nullable(uuid), intro: string(4000), closing: string(4000), internalNote: string(4000), correctionReason: string(1000), kind: oneOf(["invoice", "advance", "partial", "final"]),
        },
      },
    },
  }, async (req) => change(requirePrincipal(req), idOf(req), req.headers["if-match"], async (c, inv) => {
    const body = req.body as Record<string, unknown>;
    if (body.kind && inv.corrects_id) throw new AppError(409, "STATE_INVALID");
    if (body.kind && body.kind !== "final" && (await c.query("SELECT 1 FROM invoice_deduction WHERE invoice_id = $1", [inv.id])).rowCount) throw new AppError(409, "INVOICE_ADVANCE_USED");
    if (Number(body.discountDays ?? inv.discount_days) > Number(body.netDays ?? inv.net_days)) throw validationError([{ field: "discountDays", code: "INVALID_VALUE" }]);
    const keys = Object.keys(body);
    await c.query(`UPDATE invoice SET ${keys.map((k, i) => `${HEAD[k]} = $${i + 2}`).join(", ")} WHERE id = $1`, [inv.id, ...keys.map((k) => body[k])]);
  }));
  app.delete("/api/v1/invoices/:id", { config: write, schema: { tags, summary: "Entwurf verwerfen; übernommene Leistungen gehen zurück in den Vorrat. Verlangt If-Match", params: idParams } }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      const inv = await lockInvoice(c, idOf(req), "draft");
      assertVersion(req.headers["if-match"], inv.version);
      await c.query("UPDATE billable_item SET status = 'open' WHERE id IN (SELECT billable_item_id FROM invoice_item WHERE invoice_id = $1)", [inv.id]);
      await c.query("DELETE FROM invoice WHERE id = $1", [inv.id]);
    });
    return reply.code(204).send();
  });

  app.post("/api/v1/invoices/:id/billables", { config: write, schema: { tags, summary: "Weitere Leistungen aus dem Vorrat übernehmen; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["ids"], properties: { ids: { type: "array", minItems: 1, maxItems: 500, items: uuid } } } } },
    async (req) => { const p = requirePrincipal(req); return change(p, idOf(req), req.headers["if-match"], (c, inv) => { if (inv.corrects_id) throw new AppError(409, "STATE_INVALID"); return takeBillables(c, p, inv.id, inv.partner_id, (req.body as { ids: string[] }).ids); }); });
  const checkItem = (b: Record<string, string | null | undefined>) => {
    const issues: Issue[] = [];
    if (b.quantity !== undefined && isZero(b.quantity!)) issues.push({ field: "quantity", code: "INVALID_VALUE" });
    if (b.serviceFrom && b.serviceTo && b.serviceTo < b.serviceFrom) issues.push({ field: "serviceTo", code: "INVALID_VALUE" });
    if (b.discountPercent && compare(b.discountPercent, "100") > 0) issues.push({ field: "discountPercent", code: "INVALID_VALUE" });
    // EN 16931 lässt keine negativen Einzelpreise zu (BR-27); Gutschriften entstehen über die Menge
    if (b.unitPrice?.startsWith("-")) issues.push({ field: "unitPrice", code: "INVALID_VALUE" });
    if (issues.length) throw validationError(issues);
  };
  app.post("/api/v1/invoices/:id/items", { config: write, schema: { tags, summary: "Freie Position ergänzen; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["name", "quantity", "unit", "unitPrice"], properties: itemBody } } }, async (req) => {
    const p = requirePrincipal(req), b = req.body as Omit<ItemInput, "position">;
    checkItem(b as never);
    return change(p, idOf(req), req.headers["if-match"], async (c, inv) => {
      if (inv.kind === "cancellation") throw new AppError(409, "STATE_INVALID");
      return insertItem(c, p, inv.id, inv.partner_id, { ...b, serviceFrom: b.serviceFrom ?? null, serviceTo: b.serviceTo ?? b.serviceFrom ?? null, position: await nextPosition(c, inv.id) });
    });
  });
  const itemParams = { type: "object", required: ["id", "itemId"], properties: { id: uuid, itemId: uuid } } as const;
  const itemId = (req: { params: unknown }) => (req.params as { itemId: string }).itemId;
  const ITEM: Record<string, string> = { name: "name", description: "description", quantity: "quantity", unit: "unit", unitCode: "unit_code", unitPrice: "unit_price", discountPercent: "discount_percent", serviceFrom: "service_from", serviceTo: "service_to", taxClass: "tax_class", supply: "supply", productId: "product_id", costCenterId: "cost_center_id" };
  const ownItem = async (c: Client, inv: InvoiceRow, id: string) => {
    const item = (await loadItems(c, inv.id)).find((i) => i.id === id);
    if (!item) throw new AppError(404, "NOT_FOUND");
    return item;
  };
  app.patch("/api/v1/invoices/:id/items/:itemId", {
    config: write, schema: { tags, summary: "Position ändern oder verschieben; verlangt If-Match der Rechnung", params: itemParams, body: { type: "object", additionalProperties: false, minProperties: 1, properties: { ...itemBody, position: { type: "integer", minimum: 1, maximum: 9999 } } } },
  }, async (req) => {
    const { position, ...body } = req.body as Record<string, string | null> & { position?: number };
    checkItem(body);
    return change(requirePrincipal(req), idOf(req), req.headers["if-match"], async (c, inv) => {
      const item = await ownItem(c, inv, itemId(req));
      if (inv.kind === "cancellation" || (item.kind === "deduction" && Object.keys(body).length)) throw new AppError(409, "STATE_INVALID");
      const keys = Object.keys(body);
      if (keys.length) {
        const next = { quantity: item.quantity, unitPrice: item.unit_price, discountPercent: item.discount_percent, ...body } as Record<string, string>;
        // Eine geänderte Leistung verlangt eine neue Entscheidung
        const tax = item.tax_manual && ["taxClass", "supply", "serviceTo"].some((k) => k in body);
        await c.query(`UPDATE invoice_item SET ${keys.map((k, i) => `${ITEM[k]} = $${i + 3}`).join(", ")}, net_amount = $2${tax ? ", tax_manual = false" : ""} WHERE id = $1`,
          [item.id, lineAmount(next.quantity!, next.unitPrice!, next.discountPercent!), ...keys.map((k) => body[k])]);
      }
      if (position && position !== item.position) {
        const order = (await loadItems(c, inv.id)).filter((i) => i.id !== item.id).map((i) => i.id);
        order.splice(position - 1, 0, item.id);
        await c.query("SET CONSTRAINTS invoice_item_tenant_id_invoice_id_position_key DEFERRED");
        await c.query("UPDATE invoice_item SET position = x.n FROM unnest($1::uuid[]) WITH ORDINALITY x(id, n) WHERE invoice_item.id = x.id", [order]);
      }
    });
  });
  app.delete("/api/v1/invoices/:id/items/:itemId", { config: write, schema: { tags, summary: "Position entfernen; eine Leistung aus dem Vorrat wird wieder offen. Verlangt If-Match der Rechnung", params: itemParams } }, async (req) =>
    change(requirePrincipal(req), idOf(req), req.headers["if-match"], async (c, inv) => {
      const item = await ownItem(c, inv, itemId(req));
      if (inv.kind === "cancellation") throw new AppError(409, "STATE_INVALID");
      if (item.kind === "deduction" && !item.corrects_item_id) await c.query("UPDATE invoice_deduction SET released_at = now() WHERE invoice_id = $1 AND advance_id = $2 AND released_at IS NULL", [inv.id, item.deducts_invoice_id]);
      await c.query(item.kind === "deduction" && !item.corrects_item_id ? "DELETE FROM invoice_item WHERE invoice_id = $1 AND deducts_invoice_id = $2" : "DELETE FROM invoice_item WHERE invoice_id = $1 AND id = $2", [inv.id, item.kind === "deduction" && !item.corrects_item_id ? item.deducts_invoice_id : item.id]);
      if (item.billable_item_id) await c.query("UPDATE billable_item SET status = 'open' WHERE id = $1", [item.billable_item_id]);
      await c.query("SET CONSTRAINTS invoice_item_tenant_id_invoice_id_position_key DEFERRED");
      await c.query("UPDATE invoice_item i SET position = x.n FROM (SELECT id, row_number() OVER (ORDER BY position) AS n FROM invoice_item WHERE invoice_id = $1) x WHERE i.id = x.id", [inv.id]);
    }));

  app.put("/api/v1/invoices/:id/items/:itemId/tax-decision", {
    config: issue, schema: {
      tags, summary: "Steuerliche Behandlung fachlich entscheiden und begründen; verlangt If-Match der Rechnung", params: itemParams, body: {
        type: "object", additionalProperties: false, required: ["treatment", "reason"], properties: { treatment: oneOf(TAX_TREATMENTS), rate: { ...percent, description: "nur bei Regel- oder ermäßigtem Satz" }, note: { ...string(500), description: "Pflichttext auf der Rechnung; ohne Angabe der hinterlegte Text" }, reason: { type: "string", minLength: 10, maxLength: 2000 } },
      },
    },
  }, async (req) => {
    const p = requirePrincipal(req), b = req.body as { treatment: TaxTreatment; rate?: string; note?: string; reason: string };
    const category = TAX_CATEGORY[b.treatment], note = b.note?.trim() || TAX_NOTES[b.treatment];
    const issues: Issue[] = [];
    if (category === "S" ? !b.rate || isZero(b.rate) || compare(b.rate, "100") > 0 : b.rate && !isZero(b.rate)) issues.push({ field: "rate", code: "INVALID_VALUE" });
    if (category !== "S" && !note) issues.push({ field: "note", code: "REQUIRED" });
    if (b.reason.trim().length < 10) issues.push({ field: "reason", code: "REQUIRED" });
    if (issues.length) throw validationError(issues);
    return change(p, idOf(req), req.headers["if-match"], async (c, inv) => {
      const item = await ownItem(c, inv, itemId(req));
      if (inv.corrects_id || item.kind === "deduction") throw new AppError(409, "STATE_INVALID");
      await c.query(
        `UPDATE invoice_item SET treatment = $2, tax_category = $3, tax_rate = $4, tax_note = $5, tax_rule = 'MANUAL', tax_rules_version = $6, tax_manual = true, tax_reason = $7, tax_decided_by_name = $8, tax_decided_at = now() WHERE id = $1`,
        [item.id, b.treatment, category, category === "S" ? b.rate : "0", note, TAX_RULES_VERSION, b.reason.trim(), await actorName(c, p)]);
    });
  });
  app.delete("/api/v1/invoices/:id/items/:itemId/tax-decision", { config: issue, schema: { tags, summary: "Fachliche Entscheidung zurücknehmen; es gilt wieder die Regel. Verlangt If-Match der Rechnung", params: itemParams } }, async (req) =>
    change(requirePrincipal(req), idOf(req), req.headers["if-match"], async (c, inv) => {
      const item = await ownItem(c, inv, itemId(req));
      await c.query("UPDATE invoice_item SET tax_manual = false, tax_reason = '', tax_decided_by_name = '', tax_decided_at = NULL WHERE id = $1 AND tax_manual", [item.id]);
    }));

  // ── Abschläge abziehen ──
  app.get("/api/v1/invoices/:id/advances", { config: read, schema: { tags, summary: "Festgeschriebene Abschlagsrechnungen des Kunden, die noch in keiner Schlussrechnung abgezogen sind", params: idParams } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({
    value: (await c.query(
      `SELECT a.id, a.number, a.title, a.reference_label AS "referenceLabel", a.invoice_date::text AS date, a.net_total AS net, a.tax_total AS tax, a.gross_total AS gross, coalesce(o.open_amount, 0)::text AS open, a.reference_id IS NOT NULL AND a.reference_id = i.reference_id AS suggested
       FROM invoice i JOIN invoice a ON a.partner_id = i.partner_id AND a.kind = 'advance' AND a.status = 'issued' LEFT JOIN open_item o ON o.invoice_id = a.id
       WHERE i.id = $1 AND NOT EXISTS (SELECT 1 FROM invoice_deduction d WHERE d.advance_id = a.id AND d.released_at IS NULL) AND NOT EXISTS (SELECT 1 FROM invoice s WHERE s.corrects_id = a.id AND s.status = 'issued' AND s.kind = 'cancellation') ORDER BY a.invoice_date, a.number`, [idOf(req)])).rows,
  })));
  app.post("/api/v1/invoices/:id/deductions", { config: write, schema: { tags, summary: "Abschlagsrechnungen in der Schlussrechnung abziehen; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["advanceIds"], properties: { advanceIds: { type: "array", minItems: 1, maxItems: 100, items: uuid } } } } }, async (req) => {
    const p = requirePrincipal(req);
    return change(p, idOf(req), req.headers["if-match"], async (c, inv) => {
      if (inv.kind !== "final") throw new AppError(409, "INVOICE_NOT_FINAL");
      await deductAdvances(c, p, inv, (req.body as { advanceIds: string[] }).advanceIds);
    });
  });

  // ── Dateien ──
  const files = (kind: "pdf" | "xml") => app.get(`/api/v1/invoices/:id/${kind}`, { config: read, schema: { tags, summary: kind === "pdf" ? "PDF; Entwürfe tragen den Vermerk „keine Rechnung“" : "E-Rechnung als XML", params: idParams } }, async (req, reply) => {
    const p = requirePrincipal(req);
    const file = await db.asPrincipal(p, async (c) => {
      const inv = (await c.query(`${SELECT} WHERE i.id = $1`, [idOf(req)])).rows[0] as InvoiceRow | undefined;
      if (!inv) throw new AppError(404, "NOT_FOUND");
      if (inv.status !== "draft") return loadBlob(c, kind === "pdf" ? inv.pdf_file_id : inv.xml_file_id);
      const { doc } = await assemble(c, p, inv, "draft", { number: "ENTWURF", date: inv.day ?? today() });
      const xml = invoiceXml(doc);
      if (kind === "xml") { if (!xml) throw new AppError(404, "NOT_FOUND"); return { name: "Entwurf.xml", mime: "application/xml", content: Buffer.from(xml, "utf8") }; }
      return { name: `${TITLES[inv.kind]} Entwurf.pdf`, mime: "application/pdf", content: await invoicePdf(doc, xml, new Date(), await loadStyle(c)) };
    });
    return sendBlob(reply, file);
  });
  files("pdf");
  files("xml");

  app.post("/api/v1/invoices/:id/test-document", { config: write, schema: { tags, summary: "Testbeleg im eigenen Nummernkreis erzeugen: keine Rechnung, kein offener Posten, keine Buchung. Verlangt If-Match", params: idParams } }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const inv = await lockInvoice(c, idOf(req), "draft");
      assertVersion(req.headers["if-match"], inv.version);
      const number = await nextNumber(c, "invoice_test"), date = inv.day ?? today(), created = new Date();
      const { doc, issues, accounting, notice } = await assemble(c, p, inv, "test", { number, date });
      if (issues.length) throw validationError(issues);
      const xml = invoiceXml(doc), pdf = await storeBlob(c, p, `${number}.pdf`, "application/pdf", await invoicePdf(doc, xml, created, await loadStyle(c))), x = xml ? await storeBlob(c, p, `${number}.xml`, "application/xml", Buffer.from(xml, "utf8")) : null;
      const id = (await c.query(
        `INSERT INTO invoice (tenant_id, number, kind, status, partner_id, title, invoice_date, service_from, service_to, reference_type, reference_id, reference_label, order_reference, customer_user, customer_cost_center, buyer_reference, format, ship_to_country, net_days, discount_days, terms_discount_percent, due_on, discount_on,
           discount_percent, payment_method, bank_account_id, mandate_id, intro_text, closing_text, corrects_id, correction_reason, test_of_id, line_total, discount_total, net_total, tax_total, gross_total, default_notice, accounting, seller, buyer, pdf_file_id, xml_file_id, issued_at, issued_by_name)
         SELECT tenant_id, $2, kind, 'test', partner_id, title, $3, service_from, service_to, reference_type, reference_id, reference_label, order_reference, customer_user, customer_cost_center, $4, format, ship_to_country, net_days, discount_days, terms_discount_percent, $5, $6,
           discount_percent, payment_method, bank_account_id, mandate_id, intro_text, closing_text, corrects_id, correction_reason, id, line_total, discount_total, net_total, tax_total, gross_total, $7, $8, $9, $10, $11, $12, $13, $14 FROM invoice WHERE id = $1 RETURNING id`,
        [inv.id, number, date, doc.buyerReference, doc.dueOn, doc.discountOn, notice, accounting, doc.seller, doc.buyer, pdf.id, x?.id ?? null, created, await actorName(c, p)])).rows[0].id as string;
      await c.query(
        `INSERT INTO invoice_item (tenant_id, invoice_id, partner_id, position, kind, product_id, cost_center_id, deducts_invoice_id, name, description, quantity, unit, unit_code, unit_price, discount_percent, net_amount, service_from, service_to, tax_class, supply, treatment, tax_category, tax_rate, tax_note, tax_rule, tax_rules_version, tax_manual, tax_reason, tax_decided_by_name, tax_decided_at)
         SELECT tenant_id, $2, partner_id, position, kind, product_id, cost_center_id, deducts_invoice_id, name, description, quantity, unit, unit_code, unit_price, discount_percent, net_amount, service_from, service_to, tax_class, supply, treatment, tax_category, tax_rate, tax_note, tax_rule, tax_rules_version, tax_manual, tax_reason, tax_decided_by_name, tax_decided_at
         FROM invoice_item WHERE invoice_id = $1`, [inv.id, id]);
      await c.query("INSERT INTO invoice_tax (tenant_id, invoice_id, category, rate, line_total, discount, base, tax) SELECT tenant_id, $2, category, rate, line_total, discount, base, tax FROM invoice_tax WHERE invoice_id = $1", [inv.id, id]);
      if (config.einvoiceTools) await enqueue(c, p.tenantId, "finance.check", `finance.check:${id}`, id, {}, 3);
      return { id, number };
    }));
  });
  app.post("/api/v1/invoices/:id/issue", { config: issue, schema: { tags, summary: "Festschreiben: endgültige Nummer, unveränderlich. Verlangt If-Match", params: idParams } }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => { await issueInvoice(c, p, idOf(req), config, req.headers["if-match"] ?? ""); return viewInvoice(c, p, idOf(req)); });
  });
  const reasonBody = { type: "object", additionalProperties: false, required: ["reason"], properties: { reason: { type: "string", minLength: 3, maxLength: 1000 } } } as const;
  app.post("/api/v1/invoices/:id/cancel", { config: issue, schema: { tags, summary: "Stornieren durch einen festgeschriebenen Folgebeleg; Leistungen werden als neue Zeilen wieder abrechenbar. Verlangt If-Match", params: idParams, body: reasonBody } }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const inv = await lockInvoice(c, idOf(req), "issued");
      assertVersion(req.headers["if-match"], inv.version);
      const id = await createFollowUp(c, p, inv, "cancellation", (req.body as { reason: string }).reason);
      await issueInvoice(c, p, id, config);
      return viewInvoice(c, p, id);
    }));
  });
  app.post("/api/v1/invoices/:id/correction", { config: write, schema: { tags, summary: "Rechnungskorrektur als Entwurf anlegen; alle Positionen sind zunächst mit umgekehrter Menge übernommen", params: idParams, body: reasonBody } }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => viewInvoice(c, p, await createFollowUp(c, p, await lockInvoice(c, idOf(req), "issued"), "correction", (req.body as { reason: string }).reason))));
  });
  app.get("/api/v1/finance/seals", { config: { permission: "finance.read" }, schema: { tags, summary: "Siegelkette prüfen: Nummernfolge, Verkettung, Dateien und Inhalt aller festgeschriebenen Belege" } }, async (req) => db.asPrincipal(requirePrincipal(req), (c) => verifySeals(c)));

  // ── Versand über das Kommunikationsmodul ──
  app.post("/api/v1/invoices/:id/send", {
    config: write, schema: { tags, summary: "Festgeschriebene Rechnung per E-Mail bereitstellen. Ob wirklich gesendet wird, bestimmt der Versandmodus des Mandanten", params: idParams, body: { type: "object", additionalProperties: false, properties: { recipient: string(254), confirmUndeliverable: { type: "boolean", description: "trotz früherem Rückläufer an diese Adresse senden; ohne die Angabe antwortet der Server mit 409 MAIL_UNDELIVERABLE" }, onlyUnsent: { type: "boolean", description: "nur senden, wenn noch keine E-Mail zu dieser Rechnung hinausging; sonst 409 INVOICE_SENT" } } } },
  }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const inv = await lockInvoice(c, idOf(req), "issued");
      const body = req.body as { recipient?: string; confirmUndeliverable?: boolean; onlyUnsent?: boolean } | null;
      // Beim Versand vieler Rechnungen soll niemand dieselbe Rechnung ein zweites Mal bekommen. Nur aufgezeichnete E-Mails zählen nicht: Sie kamen nie an
      if (body?.onlyUnsent && (await c.query("SELECT 1 FROM mail_file f JOIN mail_outbound m ON m.id = f.mail_id WHERE f.invoice_id = $1 AND m.status IN ('queued', 'sent') LIMIT 1", [inv.id])).rowCount) throw new AppError(409, "INVOICE_SENT");
      const recipient = (body?.recipient ?? inv.buyer!.email).trim().toLowerCase();
      if (!isEmail(recipient)) throw validationError([{ field: "recipient", code: "INVALID_EMAIL" }]);
      await assertDeliverable(c, recipient, body?.confirmUndeliverable);
      return queueWithFiles(c, p, config, {
        template: "invoice_sent", eventKey: `invoice:${inv.id}:${(await c.query("SELECT count(*)::int AS n FROM mail_file WHERE invoice_id = $1 AND file_id = $2", [inv.id, inv.pdf_file_id])).rows[0].n + 1}`, recipient, name: inv.buyer!.name,
        // XRechnung ist die Rechnung selbst, bei ZUGFeRD steckt sie im PDF
        files: [inv.pdf_file_id!, ...(isXRechnung(inv.format) && inv.xml_file_id ? [inv.xml_file_id] : [])], invoiceId: inv.id,
        values: { "document.type": TITLES[inv.kind], "document.number": inv.number!, "document.date": day(inv.day!), "document.total": euro(inv.gross_total), "document.due": inv.gross_total.startsWith("-") ? "–" : day(inv.due!), "company.name": inv.seller!.name },
      });
    });
  });
}

/** Legt eine E-Mail mit Finanzdateien ab. Der Modus "off" ergibt eine klare Absage statt eines stillen Erfolgs. */
export async function queueWithFiles(c: Client, p: Principal, config: Config, m: { template: string; eventKey: string; recipient: string; name: string; values: Record<string, string>; files: string[]; invoiceId?: string; noticeId?: string }): Promise<{ status: string; recipient: string }> {
  const settings = await loadSettings(c);
  if (effectiveMode(settings, config) === "off") throw new AppError(409, "MAIL_OFF");
  await queueMail(c, settings, config, { template: m.template, eventKey: m.eventKey, recipient: { address: m.recipient, name: m.name, language: null }, values: m.values });
  const mail = (await c.query("SELECT id, status FROM mail_outbound WHERE event_key = $1 AND recipient = $2", [m.eventKey, m.recipient])).rows[0];
  if (!mail) throw new AppError(409, "DUPLICATE");
  for (const file of m.files) await c.query("INSERT INTO mail_file (tenant_id, mail_id, file_id, invoice_id, notice_id) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING", [p.tenantId, mail.id, file, m.invoiceId ?? null, m.noticeId ?? null]);
  return { status: mail.status, recipient: m.recipient };
}
