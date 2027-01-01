import { createHash } from "node:crypto";
import { add, FREE_BILLING, percentOf, TAX_NOTES, taxRateOn, type TaxClass } from "@nexora/domain";
import type { FastifyReply } from "fastify";
import type { Client, Principal } from "../../db.ts";
import { isConsumer } from "../consumer.ts";
import { smallBusinessOn } from "../finance/invoices.ts";
import { PRICED, UNTAXED, type Fact } from "../form.ts";
import { actorName, today } from "../supply/core.ts";
import type { TextKind } from "../letterhead.ts";
import { germanDay, germanNumber, paperTenant, renderPaper, type PaperContent } from "../supply/pdf.ts";
import { loadRepair, type RepairRow } from "./core.ts";

// Belege der Werkstatt. Gespeicherte Fassungen ändern sich nie; ein neuer Stand ergibt eine neue Fassung.
export type PaperKind = "intake" | "estimate" | "report" | "maintenance" | "rma" | "loan";
const BACKUP: Record<string, string> = { customer: "Kunde", provider: "Werkstatt, vor Beginn der Arbeit", not_needed: "nicht erforderlich, keine Daten auf dem Gerät" };
const ACCESS: Record<string, string> = { not_needed: "nicht erforderlich", customer_present: "Kunde meldet sich selbst an", on_request: "auf Anfrage beim Kunden", vault: "Verweis auf den Passwort-Tresor" };
export const OUTCOMES: Record<string, string> = { repaired: "Repariert", no_fault: "Kein Fehler feststellbar", not_repairable: "Nicht reparierbar", declined: "Reparatur nicht gewünscht" };
export const euro = (v: string) => `${germanNumber(v, 2)} €`;
const local = (at: Date, timeZone: string) => new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone }).format(at);
export const measured = (x: { measured: string | null; unit: string }) => (x.measured === null ? "" : `${germanNumber(x.measured)} ${x.unit}`.trim());

export async function savePaper(c: Client, p: Principal, kind: PaperKind, documentId: string, owner: { orderId?: string; protocolId?: string }, content: PaperContent): Promise<{ sha256: string; revision: number }> {
  const file = await renderPaper(content), sha256 = createHash("sha256").update(file).digest("hex");
  const { rows } = await c.query(
    `INSERT INTO repair_paper (tenant_id, kind, document_id, order_id, protocol_id, revision, number, file, sha256)
     SELECT $1,$2,$3,$4,$5,(SELECT coalesce(max(revision), 0) + 1 FROM repair_paper WHERE kind = $2 AND document_id = $3),$6,$7,$8 RETURNING revision`,
    [p.tenantId, kind, documentId, owner.orderId ?? null, owner.protocolId ?? null, content.number, file, sha256]);
  return { sha256, revision: rows[0].revision };
}
export const readPaper = async (c: Client, kind: PaperKind, documentId: string): Promise<{ number: string; file: Buffer; sha256: string } | undefined> =>
  (await c.query("SELECT number, file, sha256 FROM repair_paper WHERE kind = $1 AND document_id = $2 ORDER BY revision DESC LIMIT 1", [kind, documentId])).rows[0];
export const sendPdf = (reply: FastifyReply, name: string, file: Buffer) =>
  reply.header("content-type", "application/pdf").header("content-disposition", `inline; filename="${name}.pdf"`).header("x-content-type-options", "nosniff").header("cache-control", "private, no-store").send(file);

export async function recipient(c: Client, partnerId: string, contactId: string | null, siteId: string | null = null): Promise<string> {
  const r = (await c.query(
    `SELECT b.name, s.street, s.postal_code, s.city, (SELECT trim(first_name || ' ' || last_name) FROM contact WHERE id = $2) AS contact FROM business_partner b
     LEFT JOIN LATERAL (SELECT street, postal_code, city FROM site WHERE partner_id = b.id AND ($3::uuid IS NULL OR id = $3) ORDER BY is_billing DESC, is_primary DESC LIMIT 1) s ON true WHERE b.id = $1`, [partnerId, contactId, siteId])).rows[0];
  return [r.name, r.contact, r.street, [r.postal_code, r.city].filter(Boolean).join(" ")].filter(Boolean).join("\n");
}
async function base(c: Client, p: Principal, o: RepairRow, title: string, number: string, kind?: TextKind): Promise<PaperContent> {
  const createdBy = await actorName(c, p), partner = (await c.query("SELECT coalesce(customer_number, number) AS n FROM business_partner WHERE id = $1", [o.partner_id])).rows[0].n;
  const facts: Fact[] = [["Kunden-Nummer", partner], ["Bearbeiter", createdBy]];
  return { title, ...(kind ? { kind } : {}), number, draft: false, createdAt: new Date(), createdBy, tenant: await paperTenant(c, p), recipient: await recipient(c, o.partner_id, o.contact_id, o.site_id), facts, intro: "", columns: [], rows: [], totals: [], closing: [] };
}
const device = (o: RepairRow): [string, string][] => [["Gerät", o.device_name], ["Hersteller, Modell", [o.manufacturer, o.model].filter(Boolean).join(" ")], ["Seriennummer", o.serial_number || `nicht erfasst: ${o.serial_missing_reason}`]];
const detail = [{ title: "Angabe", width: 0.3 }, { title: "Inhalt", width: 0.7 }];

/** Verbraucher lesen Preise einschließlich Umsatzsteuer (§ 3 PAngV), Unternehmer netto. */
async function customerPrice(c: Client, partnerId: string, day: string): Promise<(net: string) => string> {
  if (await smallBusinessOn(c, day)) return euro;
  if (!(await isConsumer(c, partnerId))) return (net) => `${euro(net)} netto`;
  return (net) => `${euro(add(net, percentOf(net, taxRateOn("standard", day))))} inkl. MwSt.`;
}

/** Annahmebeleg: dokumentiert, was in welchem Zustand übergeben wurde und wer für die Datensicherung zuständig ist. */
export async function intakePaper(c: Client, p: Principal, id: string): Promise<PaperContent> {
  const o = await loadRepair(c, id), paper = await base(c, p, o, "Annahmebeleg", o.number, "repair_intake"), price = await customerPrice(c, o.partner_id, await today(c));
  const terms = o.billing === "flat" ? `Pauschalpreis ${price(o.flat_price!)}` : o.billing === "effort" ? (o.budget_limit ? `nach Aufwand, freigegeben bis ${price(o.budget_limit)}` : "nach Aufwand, vor der Reparatur erhalten Sie einen Kostenvoranschlag")
    : { warranty: "Garantie oder Gewährleistung, vorbehaltlich der Prüfung", contract: "im Rahmen Ihres Vertrags", goodwill: "Kulanz" }[o.billing];
  // § 475 Abs. 4, § 475e Abs. 5 BGB für Käufe ab 31.07.2026
  const choice = o.billing === "warranty" && (await isConsumer(c, o.partner_id)) ? ["Bei einem Mangel können Sie zwischen Reparatur und Ersatz wählen. Wird repariert, verlängert sich die Gewährleistung für Käufe ab dem 31. Juli 2026 einmalig um zwölf Monate."] : [];
  return {
    ...paper, facts: [...paper.facts, ["Angenommen", local(o.received_at ?? new Date(), paper.tenant.timeZone)], ["Zugesagt bis", germanDay(o.promised_on)]], codes: [["Reparatur Nr:", o.number]],
    intro: "Wir haben folgendes Gerät zur Prüfung und Reparatur angenommen.", columns: detail, layout: "fields",
    rows: [...device(o), ["Eigentümer", o.owner_name], ["Fehlerbeschreibung", o.symptom], ["Zubehör", o.accessories], ["Zustand bei Annahme", o.condition], ["Datensicherung", BACKUP[o.backup_duty ?? ""] ?? ""], ["Zugang zum Gerät", ACCESS[o.access_duty ?? ""] ?? ""],
      ["Abrechnung", terms], ["Diagnosepauschale", o.diagnosis_fee === "0.00" || !["effort", "flat"].includes(o.billing) ? "" : `${price(o.diagnosis_fee)}${o.fee_credited || o.billing === "flat" ? ", entfällt bei Reparatur" : ""}`]].filter((r) => r[1]) as string[][],
    sign: { intro: "Angaben geprüft, Gerät übergeben.", labels: ["Ort, Datum", "Unterschrift Kunde", "Unterschrift Annahme"] },
    closing: [...choice, "Kennwörter und PINs nehmen wir nicht in den Unterlagen auf.", ...(o.backup_duty === "customer" ? ["Bitte sichern Sie Ihre Daten vor der Abgabe. Bei der Reparatur können Daten verloren gehen."] : [])],
  };
}

export async function estimatePaper(c: Client, p: Principal, estimateId: string): Promise<PaperContent> {
  const e = (await c.query("SELECT *, valid_until::text AS valid, net_total::text AS net, tax_total::text AS tax, gross_total::text AS gross, (created_at AT TIME ZONE 'Europe/Berlin')::date::text AS day FROM repair_estimate WHERE id = $1", [estimateId])).rows[0];
  const o = await loadRepair(c, e.order_id), paper = await base(c, p, o, "Kostenvoranschlag", `${o.number}-KV${e.revision}`, "repair_estimate");
  const items = (await c.query("SELECT product_number, name, description, quantity::text, unit, unit_price::text AS price, net_amount::text AS net, tax_class FROM repair_estimate_item WHERE estimate_id = $1 ORDER BY position", [estimateId])).rows;
  const small = await smallBusinessOn(c, e.day), gross = (i: { net: string; tax_class: TaxClass }) => add(i.net, percentOf(i.net, taxRateOn(i.tax_class, e.day)));
  const price = await customerPrice(c, o.partner_id, e.day);
  const rates = [...new Set(items.map((i) => taxRateOn(i.tax_class, e.day)))];
  return {
    ...paper, codes: [["Reparatur Nr:", o.number]], facts: [["Datum", germanDay(e.day)], ...paper.facts, ["Auftrag", o.number], ["Fassung", String(e.revision)], ["Gültig bis", germanDay(e.valid)], ["Gerät", o.device_name], ["Seriennummer", o.serial_number]],
    intro: [o.diagnosis && `Befund: ${o.diagnosis}`, e.note].filter(Boolean).join("\n\n"),
    columns: small ? UNTAXED : PRICED,
    rows: items.map((i, n) => [String(n + 1), i.product_number, [i.name, i.description].filter(Boolean).join("\n"), `${germanNumber(i.quantity)} ${i.unit}`, germanNumber(i.price, 2), germanNumber(i.net, 2), ...(small ? [] : [`${germanNumber(taxRateOn(i.tax_class, e.day))} %`, germanNumber(gross(i), 2)])]),
    ...(small ? { carry: items.map((i) => i.net) } : { carry: items.map(gross), net: items.map((i) => i.net) }),
    totals: small ? [["Gesamtpreis", euro(e.gross)]] : [["Gesamtpreis Netto", euro(e.net)], [`MwSt.${rates.length === 1 ? ` ${germanNumber(rates[0]!)} % auf ${euro(e.net)}` : ""}`, euro(e.tax)], ["Gesamtpreis Brutto", euro(e.gross)]],
    closing: [...(small ? [TAX_NOTES.small_business] : []), "Wir beginnen erst nach Ihrer Freigabe. Wird es teurer, erhalten Sie vorher einen neuen Kostenvoranschlag.", ...(o.diagnosis_fee === "0.00" ? [] : [`Ohne Reparatur berechnen wir die Diagnosepauschale von ${price(o.diagnosis_fee)}.`])],
    sign: { intro: `Ich beauftrage die Reparatur nach Kostenvoranschlag ${o.number}-KV${e.revision}.`, labels: ["Ort, Datum", "Name in Druckbuchstaben", "Unterschrift"] },
  };
}

type Choice = [string, [string, boolean][]];
const choose = (label: string, options: Record<string, string>, value: string | null): Choice => [label, Object.entries(options).map(([key, text]) => [text, key === value])];
const blank = (label: string, options: string[]): Choice => [label, options.map((x) => [x, false])];
const CLAIM = { warranty: "Gewährleistung", guarantee: "Herstellergarantie", contract: "Servicevertrag", paid: "kostenpflichtig" }, WISH = { repair: "Reparatur", replace: "Austausch", credit: "Gutschrift", quote: "Kostenvoranschlag" };
const PATTERN = { permanent: "dauerhaft", sporadic: "zeitweise" }, DATA = { none: "keiner", removed: "ausgebaut", erased: "gelöscht", kept: "enthält Daten, nur nach Rücksprache löschen" };

/**
 * Liegt der Sendung an den Hersteller oder Lieferanten bei, immer eine Seite: oben Teil, Fehler und Sendung, unten die Rückmeldung des Empfängers.
 * Name und Anschrift des Kunden stehen bewusst nicht darauf.
 */
export async function rmaPaper(c: Client, p: Principal, rmaId: string): Promise<PaperContent> {
  const x = (await c.query(
    `SELECT r.*, r.return_due_on::text AS due, r.purchased_on::text AS bought, r.warranty_until::text AS warranty, coalesce(r.shipped_on, (now() AT TIME ZONE 'Europe/Berlin')::date)::text AS day, r.expected_on::text AS expected, b.number AS supplier,
       (SELECT count(*) FROM repair_rma y WHERE y.order_id = r.order_id AND (y.created_at, y.id) <= (r.created_at, r.id)) AS n
     FROM repair_rma r JOIN business_partner b ON b.id = r.supplier_id WHERE r.id = $1`, [rmaId])).rows[0];
  const o = await loadRepair(c, x.order_id), number = `${o.number}-R${x.n}`, paper = await base(c, p, o, "RMA-Begleitschein", number), whole = x.item_name === o.device_name;
  const filled = (rows: [string, string][]) => rows.filter((r) => r[1]);
  return {
    ...paper, recipient: await recipient(c, x.supplier_id, null), codes: [["RMA Nr:", x.rma_number], ["Vorgang Nr:", number]],
    facts: [["Datum", germanDay(x.day)], ["RMA-Nummer", x.rma_number || "beantragt"], ["Lieferanten-Nummer", x.supplier], ["Rücksendung bis", germanDay(x.due)], ["Bearbeiter", paper.createdBy]],
    intro: "", onePage: true, columns: detail, layout: "fields", rows: [],
    blocks: [
      { title: x.advance ? "Defektes Teil zum Vorabaustausch" : "Gerät oder Teil", pairs: filled([["Bezeichnung", x.item_name], ["Seriennummer", x.serial_number || "nicht vorhanden"], ["Hersteller, Modell", whole ? [o.manufacturer, o.model].filter(Boolean).join(" ") : ""], ["Artikelnummer", x.article_number],
        ["Gekauft am", germanDay(x.bought)], ["Kaufbeleg", x.purchase_reference], ["Garantie bis", germanDay(x.warranty)], ["Äußerer Zustand", x.condition], ["Ersatz erhalten", x.advance ? x.replacement_serial || "noch nicht" : ""]]) },
      { title: "Anspruch und Fehler", choices: [choose("Anspruch", CLAIM, x.claim), choose("Gewünscht", WISH, x.wish), choose("Fehler tritt auf", PATTERN, x.fault_pattern)], after: filled([["Fehler", x.reason], ["Bereits geprüft", x.tests]]) },
      { title: "Sendung", pairs: filled([["Zubehör liegt bei", x.accessories || "ohne Zubehör"], ["Packstücke", String(x.packages)], ["Versand", [x.carrier, x.tracking_number].filter(Boolean).join(", ")], ["Rückgabe erwartet", germanDay(x.expected)]]), choices: [choose("Datenträger", DATA, x.data_state), blank("Beim Packen geprüft", ["Seriennummer", "Zubehör", "Kaufbeleg", "RMA-Nummer außen"])] },
      { title: "Rückmeldung, bitte ausgefüllt mit zurücksenden", optional: true, choices: [blank("Ergebnis", ["repariert", "ausgetauscht", "Gutschrift", "kein Fehler", "abgelehnt"])], after: [["Befund, Arbeiten", "\n\n"]], sign: { intro: "", labels: ["Neue Seriennummer", "Ort, Datum", "Unterschrift, Firmenstempel"] } },
    ],
    closing: [],
  };
}

/** Quittung für ein Leihgerät: was ausgegeben wurde, in welchem Zustand und bis wann es zurückkommt. */
export async function loanPaper(c: Client, p: Principal, loanId: string): Promise<PaperContent> {
  const x = (await c.query(
    `SELECT l.*, l.issued_on::text AS issued, l.due_on::text AS due, s.number AS serial, a.name AS product, (SELECT count(*) FROM repair_loan y WHERE y.order_id = l.order_id AND (y.created_at, y.id) <= (l.created_at, l.id)) AS n
     FROM repair_loan l JOIN stock_serial s ON s.id = l.serial_id JOIN product a ON a.id = s.product_id WHERE l.id = $1`, [loanId])).rows[0];
  const o = await loadRepair(c, x.order_id), paper = await base(c, p, o, "Leihschein", `${o.number}-L${x.n}`);
  return {
    ...paper, codes: [["Reparatur Nr:", o.number]], facts: [["Datum", germanDay(x.issued)], ...paper.facts, ["Auftrag", o.number], ["Rückgabe bis", germanDay(x.due)]],
    intro: "Für die Dauer der Reparatur überlassen wir Ihnen folgendes Gerät.", columns: detail, layout: "fields",
    rows: [["Leihgerät", x.product], ["Seriennummer", x.serial], ["Zustand bei Ausgabe", x.condition_out], ["Zubehör", x.accessories], ["Für Ihr Gerät", o.device_name]].filter((r) => r[1]) as string[][],
    closing: ["Das Gerät bleibt unser Eigentum. Bitte geben Sie es mit allem Zubehör zurück und löschen Sie vorher Ihre Daten."],
    sign: { intro: "Gerät in diesem Zustand erhalten.", labels: ["Ort, Datum", "Name in Druckbuchstaben", "Unterschrift"] },
  };
}

export async function reportPaper(c: Client, p: Principal, id: string): Promise<PaperContent> {
  const o = await loadRepair(c, id), paper = await base(c, p, o, "Reparaturbericht", o.number, "repair_report");
  const checks = (await c.query("SELECT title, result, unit, measured::text, note FROM repair_check WHERE order_id = $1 AND result <> 'open' ORDER BY phase, position, created_at", [id])).rows;
  const parts = (await c.query("SELECT name, unit, issued::text FROM repair_part_state WHERE order_id = $1 AND issued > 0 ORDER BY name", [id])).rows;
  // Freie Positionen gibt es nur, wenn der Kunde nichts zahlt; sie stehen sonst auf keinem Beleg
  const free = (await c.query(
    `SELECT i.name, i.unit, i.quantity::text, i.description FROM repair_estimate_item i WHERE i.product_id IS NULL AND i.unit_price = 0 AND i.estimate_id = (SELECT id FROM repair_estimate WHERE order_id = $1 AND status IN ('sent', 'accepted') ORDER BY revision DESC LIMIT 1)
     UNION ALL SELECT i.label, i.unit, i.quantity::text, i.description FROM repair_estimate_draft_item i JOIN repair_estimate_draft d ON d.id = i.draft_id WHERE d.order_id = $1 AND i.product_id IS NULL AND $2`, [id, FREE_BILLING.includes(o.billing)])).rows;
  const old = (await c.query("SELECT name, disposition FROM repair_old_part WHERE order_id = $1 ORDER BY created_at", [id])).rows;
  const exchange = (await c.query("SELECT old_serial, new_serial FROM repair_exchange WHERE order_id = $1", [id])).rows[0];
  const erased = (await c.query("SELECT subject, executed_at, executed_by_name, method FROM repair_erasure WHERE order_id = $1 AND status = 'done' ORDER BY executed_at", [id])).rows;
  const h = (await c.query("SELECT name, handed_over_at, accessories, note, signature, tracking_number FROM repair_handover WHERE order_id = $1", [id])).rows[0];
  const RESULT: Record<string, string> = { passed: "bestanden", failed: "nicht bestanden", not_applicable: "entfällt" }, OLD: Record<string, string> = { customer: "an Kunden zurück", supplier: "an Lieferanten zurück", dispose: "wird entsorgt", keep: "bleibt in der Werkstatt" };
  const tz = paper.tenant.timeZone;
  return {
    ...paper, codes: [["Reparatur Nr:", o.number]], facts: [...paper.facts, ["Angenommen", o.received_at ? local(o.received_at, tz) : ""], ["Fertiggestellt", o.finished_at ? local(o.finished_at, tz) : ""], ["Ergebnis", OUTCOMES[o.outcome ?? ""] ?? ""], ["Freigegeben von", o.released_by_name]],
    columns: detail, layout: "fields",
    rows: [...device(o), ["Fehlerbeschreibung", o.symptom], ["Befund", o.diagnosis], ["Ausgeführte Arbeiten", o.outcome === "repaired" ? o.work_summary : ""], ["Verbaute Teile", parts.map((x) => `${germanNumber(x.issued)} ${x.unit} ${x.name}`).join("\n")],
      ["Weitere Positionen", free.map((x) => [`${germanNumber(x.quantity)} ${x.unit || "Stk"} ${x.name}`, x.description].filter(Boolean).join(": ")).join("\n")],
      ["Altteile", old.map((x) => `${x.name}: ${OLD[x.disposition]}`).join("\n")], ["Gerätetausch", exchange ? `Seriennummer ${exchange.old_serial || "unbekannt"} ersetzt durch ${exchange.new_serial}` : ""],
      ["Prüfungen", checks.map((x) => [`${x.title}: ${RESULT[x.result]}`, measured(x), x.note].filter(Boolean).join(", ")).join("\n")],
      ["Datenlöschung", erased.map((x) => `${x.subject}: ${x.method}, ${local(x.executed_at, tz)}, ${x.executed_by_name}`).join("\n")], ["Zubehör zurück", h?.accessories ?? ""], ["Sendungsnummer", h?.tracking_number ?? ""]].filter((r) => r[1]),
    ...(h ? { signature: { name: h.name, at: local(h.handed_over_at, tz), note: h.note, image: h.signature } } : {}),
  };
}

