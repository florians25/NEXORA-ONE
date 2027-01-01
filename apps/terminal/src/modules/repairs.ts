import { quiet, today, type App, type Field } from "../app.ts";
import type { Row } from "../api.ts";
import { COPY, type Paper } from "../forms.ts";
import { amount, BILLING, day, minutes, money, PRIORITY, price, priorityTone, REPAIR, REPAIR_OUTCOME, stamp, str, typed, until, word } from "../format.ts";
import { serviceForm } from "./blanks.ts";
import { openList } from "../list.ts";
import { openFile } from "../output.ts";
import { openRecord, type Block, type Fact, type RecordView } from "../record.ts";
import { S } from "../screen.ts";
import { ask, ifMatch, partnerAddress, positions, serials, serialsAt, step, stockProducts, locations } from "./common.ts";
import { mayCreate, newArticle } from "./article.ts";
import { buyFor, outcome } from "./demand.ts";
import { flowOf, flowTable } from "./flow.ts";
import { editLines, type GridLine } from "./grid.ts";
import { ServerError } from "../api.ts";
import { articleId, articleInfo, articles, customers, deviceFields, map, options } from "./lookups.ts";
import { open, register } from "./open.ts";
import { newClaim } from "./supply.ts";

const R = "/api/v1/repairs";
const BACKUP = { not_needed: "Nicht nötig", customer: "Kunde sichert selbst", provider: "Wir sichern" }, ACCESS = { not_needed: "Nicht nötig", customer_present: "Kunde gibt selbst ein", on_request: "Auf Nachfrage", vault: "Im Tresor hinterlegt" }, RESULT = { open: "Offen", passed: "Bestanden", failed: "Nicht bestanden", not_applicable: "Entfällt" }, LABOR = { repair: "Reparatur", diagnosis: "Diagnose", quality: "Prüfung" }, WAY = { pickup: "Abholung", delivery: "Lieferung", shipping: "Versand", disposed: "Entsorgt" }, ESTIMATE: Record<string, string> = { sent: "Ausgestellt", accepted: "Angenommen", rejected: "Abgelehnt", superseded: "Ersetzt", expired: "Abgelaufen" };
const MODE: Record<string, string> = { agreed: "Wie angenommen", agreed_plus: "Wie angenommen, Mehrzeit zusätzlich", effort: "Nach gebuchter Zeit" }, PART: Record<string, string> = { work: "Leistungen", parts: "Teile", other: "Versand und Weiteres" };
/** Angenommener Voranschlag gegen den Stand; über dem Voranschlag rot */
const against = (r: Repair) => { const e = r.estimateState; return !e ? [] : [
  { head: `Voranschlag Fassung ${e.revision}: ${word(MODE, e.mode)}` }, { table: [{ title: "Kosten", width: 1, grow: true }, { title: "Angenommen", width: 12, right: true }, { title: "Stand", width: 12, right: true }], rows: [...e.rows, { kind: "", agreed: e.agreed, current: e.current, over: false }].map((x) => [x.kind ? word(PART, x.kind) : "Summe netto EUR", money(x.agreed), money(x.current)]) },
  ...(e.plannedMinutes === null ? [] : [{ text: `Gebucht ${minutes(e.bookedMinutes)} von ${minutes(e.plannedMinutes)} laut Voranschlag${e.excessMinutes ? `, ${minutes(e.excessMinutes)} zu viel${e.mode === "agreed" ? " (wird nicht berechnet)" : ""}` : ""}`, tone: e.excessMinutes ? S.bad : S.dim }]),
]; };
const left = (r: Repair) => { const e = r.estimateState; return e?.plannedMinutes == null ? "" : e.plannedMinutes > e.bookedMinutes ? `Laut Voranschlag noch ${minutes(e.plannedMinutes - e.bookedMinutes)} von ${minutes(e.plannedMinutes)} frei.` : `Die ${minutes(e.plannedMinutes)} aus dem Voranschlag sind schon gebucht.`; };
/** Was vor einem Statuswechsel fehlt */
const MISSING: Record<string, string> = { symptom: "Fehlerbeschreibung", serialNumber: "Seriennummer oder Grund", backupDuty: "Verantwortung für die Datensicherung", accessDuty: "Zugang zum Gerät", diagnosis: "Diagnose", workSummary: "ausgeführte Arbeiten", note: "Begründung", REPAIR_ESTIMATE_MISSING: "Kostenvoranschlag", REPAIR_BUDGET: "neue Freigabe wegen Mehrkosten", REPAIR_NOT_AUTHORISED: "Freigabe des Kunden", REPAIR_MATERIAL_OPEN: "Angabe je Teil, verwendet oder nicht", REPAIR_MATERIAL_ISSUED: "Rückgabe entnommener Teile", REPAIR_CHECKS_FAILED: "nicht bestandene Prüfung", REPAIR_CHECKS_OPEN: "offene Prüfungen", REPAIR_RMA_OPEN: "offener RMA-Vorgang", REPAIR_LOAN_OPEN: "Rückgabe des Leihgeräts", REPAIR_OLD_PART_OPEN: "Verbleib der Altteile", REPAIR_ERASURE_OPEN: "offene Löschfreigabe", REPAIR_OUTCOME_REQUIRED: "Ergebnis" };
interface Part { id: string; productId: string; productNumber: string; tracking: string; name: string; unit: string; quantity: string; unitPrice: string; reserved: string; issued: string; missing: string; unused: string; unusedReason: string; orders?: { id: string; number: string; expectedOn: string | null }[] }
interface Estimate { id: string; revision: number; status: string; note: string; validUntil: string | null; net: string; tax: string; gross: string; sha256: string; createdAt: string; decidedBy: string | null; items: { name: string; number: string; description: string; quantity: string; unit: string; unitPrice: string; net: string }[] }
interface BookedTime { planned: number; booked: number; excess: number }
interface Check { id: string; version: number; phase: string; title: string; required: boolean; unit: string; result: string; measured: string | null; note: string }
interface Repair {
  id: string; version: number; number: string; status: string; outcome: string | null; partnerId: string; taskId: string | null; ciId: string | null; siteId: string | null; deviceName: string; manufacturer: string; model: string; serialNumber: string; serialMissingReason: string; symptom: string; accessories: string; condition: string; backupDuty: string; accessDuty: string; internalNote: string; priority: number; assigneeId: string | null; storagePlace: string; customerOrderNo: string; promisedOn: string | null; diagnosis: string; workSummary: string; billing: string; flatPrice: string | null; budgetLimit: string | null; partnerName: string; partnerNumber: string; siteAddress: string; contactPhone: string; contactEmail: string; contactName: string | null; taskNumber: string | null; assigneeName: string | null; faultCode: string | null; receivedAt: string | null; createdBy: string; createdAt: string; walkIn: boolean;
  estimateState: { revision: number; mode: string; plannedMinutes: number | null; bookedMinutes: number; excessMinutes: number; agreed: string; current: string; rows: { kind: string; agreed: string; current: string; over: boolean }[] } | null;
  transitions: { to: string; issues: string[] }[]; approval: { limit: string | null; authorised: boolean; total: string }; net: string; checks: Check[]; labor: { kind: string; description: string; workOn: string; minutes: number; userName: string }[]; parts: Part[]; costLines: { name: string; quantity: string; unit: string; unitPrice: string; net: string; kind: string }[]; charges: { description?: string; name?: string; net?: string }[]; estimates: Estimate[]; events: { kind: string; from: string | null; to: string | null; note: string; createdBy: string; createdAt: string }[]; history: { id: string; number: string; status: string; symptom?: string; createdAt?: string }[]; papers: { kind: string; number: string; revision: number }[]; rmas: { rmaNumber: string; status: string; supplierName: string; itemName: string; shippedOn: string | null; expectedOn: string | null }[];
  customerUser: string; customerCostCenter: string; finishedAt: string | null; costs?: { total: string | null }; loans: { productName: string; serial: string; issuedOn: string; dueOn: string | null; returnedOn: string | null; overdue: boolean }[]; oldParts: { name: string; condition: string; disposition: string; settledAt: string | null }[]; visits: { number: string; startsAt: string | null }[];
  billables?: { name: string; quantity: string; unit: string; net: string; status: string; invoiceId?: string | null; invoiceNumber?: string | null }[]; movements: { kind: string; productName: string; quantity: string; unit: string; location: string; serial: string | null; createdBy: string; createdAt: string }[]; handover: { way: string; name: string; handedOverAt: string; accessories: string; note: string } | null;
}

export async function repairList(app: App, search = "", filter?: string) {
  const live = "Status ne 'closed' and Status ne 'cancelled' and Status ne 'handed_over'";
  await openList<Row>(app, {
    title: "Reparaturen", search, ...(filter ? { filter } : {}),
    filters: [{ id: live, name: "In der Werkstatt" }, { id: "Status eq 'waiting_approval'", name: "Wartet auf Freigabe" }, { id: "Status eq 'parts'", name: "Wartet auf Teile" }, { id: "Status eq 'ready'", name: "Abholbereit" }, { id: `${live} and Overdue eq true`, name: "Zusage überschritten" }, { id: "", name: "Alle" }],
    load: (q, skip, filter) => app.api.list("Repairs", { search: q, filter, orderby: "CreatedAt desc", top: 100, skip, count: true }),
    columns: [{ title: "Nummer", width: 8, get: (r) => str(r.Number) }, { title: "Gerät", width: 3, grow: true, get: (r) => str(r.DeviceName) }, { title: "Seriennummer", width: 15, minor: true, get: (r) => str(r.SerialNumber) }, { title: "Kunde", width: 3, grow: true, get: (r) => str(r.PartnerName) }, { title: "Status", width: 17, get: (r) => word(REPAIR, r.Status), tone: (r) => (r.Status === "ready" ? S.good : r.Status === "waiting_approval" ? S.strong : undefined) }, { title: "Zusage", width: 10, get: (r) => day(r.PromisedOn), tone: (r) => (r.Overdue ? S.bad : undefined) }],
    open: (r) => repair(app, str(r.ID)),
    ...(app.api.may("repair.write") ? { batch: [{ label: "Etiketten drucken", run: (rows) => openFile(app, "Etiketten", `/api/v1/labels/repairs?ids=${rows.map((r) => str(r.ID)).join(",")}`) }] } : {}),
    actions: app.api.may("repair.write") ? [{ key: "f2", label: "Annahme", free: true, run: async (_r, view) => { await intake(app); await view.load(app, true); } }, { key: "f6", label: "Etikett", run: (r) => openFile(app, `Etikett ${str(r.Number)}`, `/api/v1/labels/repairs?ids=${str(r.ID)}`) }] : [],
  });
}
const KINDS: Record<string, string> = { workstation: "Arbeitsplatz, Notebook", server: "Server", printer: "Drucker", network: "Netzwerkgerät", mobile: "Mobilgerät", other: "Sonstiges" };
export async function intake(app: App, partner?: { id: string; name: string }) {
  const walk = (v: Record<string, unknown>) => v.who !== "known", firm = (v: Record<string, unknown>) => v.who === "company", known = (v: Record<string, unknown>) => v.who === "known", types = map(KINDS);
  const whose = deviceFields(app, { key: "partnerId", label: "Name oder Nummer", kind: "lookup", required: true, find: customers(app), when: known, ...(partner ? { value: partner.id, shown: partner.name } : {}) }, {},
    (d) => ({ who: "known", deviceName: str(d.Name), manufacturer: str(d.Manufacturer), model: str(d.Model), serialNumber: str(d.SerialNumber), ...(str(d.Type) in KINDS ? { type: str(d.Type) } : {}) }));
  const made = await app.form("Geräteannahme", [
    { key: "who", label: "Kunde", kind: "select", required: true, options: [{ id: "known", name: "Vorhandener Kunde" }, { id: "person", name: "Neu: Privatperson" }, { id: "company", name: "Neu: Firma" }] },
    whose.partner,
    { key: "company", label: "Firma", required: true, max: 200, when: firm }, { key: "firstName", label: "Vorname", max: 100, when: walk }, { key: "lastName", label: "Nachname", required: true, max: 100, when: (v) => v.who === "person" }, { key: "contact", label: "Ansprechpartner", max: 100, when: firm }, { key: "phone", label: "Telefon", max: 50, when: walk }, { key: "email", label: "E-Mail", max: 254, when: walk }, { key: "street", label: "Straße, Nr.", max: 200, when: walk }, { key: "postalCode", label: "PLZ", max: 20, when: walk }, { key: "city", label: "Ort", max: 100, when: walk },
    { key: "h1", label: "Gerät", kind: "head" }, ...whose.device, { key: "deviceName", label: "Gerät", required: true, max: 200 }, { key: "type", label: "Art", kind: "select", required: true, options: types }, { key: "manufacturer", label: "Hersteller", max: 100 }, { key: "model", label: "Modell", max: 100 }, { key: "serialNumber", label: "Seriennummer", max: 100 }, { key: "serialMissingReason", label: "Warum keine Nummer?", required: true, max: 200, when: (v) => !v.serialNumber },
    { key: "h2", label: "Annahme", kind: "head" }, { key: "symptom", label: "Fehler", kind: "long", required: true }, { key: "condition", label: "Zustand", max: 2000, help: "Kratzer, Risse, Feuchtigkeit" }, { key: "accessories", label: "Zubehör", max: 2000 },
    { key: "backupDuty", label: "Datensicherung", kind: "select", required: true, options: map(BACKUP) }, { key: "accessDuty", label: "Zugang", kind: "select", required: true, options: map(ACCESS), help: "Passwörter gehören nicht in die Notiz." }, { key: "budgetLimit", label: "Freigabe bis EUR netto", kind: "number", help: "Voranschläge bis zu diesem Betrag gelten sofort als angenommen. Leer: kein Limit." }, { key: "promisedOn", label: "Zugesagt bis", kind: "date" }, { key: "storagePlace", label: "Lagerplatz", max: 100 },
    ...(app.api.may("ticket.create") ? [{ key: "ticket", label: "Ticket dazu", kind: "select" as const, required: true, value: "auto", options: [{ id: "auto", name: "Automatisch (nach Einstellung)" }, { id: "yes", name: "Anlegen" }, { id: "no", name: "Nicht anlegen" }] }] : []),
  ], (v) => {
    const { who, partnerId, company, contact, ticket, firstName, lastName, phone, email, street, postalCode, city, type, ciId, ...rest } = v;
    return app.api.call<{ id: string; number: string }>("POST", R, { ...Object.fromEntries(Object.entries(rest).filter(([, x]) => x !== null && x !== "")), ...(who === "known" ? { partnerId, ...(ciId ? { ciId } : {}) } : { customer: { kind: who, ...(who === "company" ? { name: company, lastName: contact ?? "" } : { lastName }), firstName, phone, email, street, postalCode, city } }), device: { type }, receive: true, openTicket: !ticket || ticket === "auto" ? "auto" : ticket === "yes" });
  }, "Annehmen");
  if (!made) return;
  app.say(`Reparatur ${str(made.number)} angenommen. F12 druckt den Annahmeschein.`, "good");
  await repair(app, made.id);
}

const RMA: Record<string, string> = { requested: "Beantragt", approved: "Genehmigt", shipped: "Unterwegs", at_supplier: "Beim Hersteller", returning: "Auf Rückweg", received: "Zurück", closed: "Erledigt", rejected: "Abgelehnt", cancelled: "Verworfen" }, OLD: Record<string, string> = { dispose: "Entsorgen", customer: "An den Kunden", supplier: "An Lieferanten", keep: "Aufbewahren" };
const partState = (x: Part) => (Number(x.missing) > 0 ? (x.orders?.length ? `bestellt ${day(x.orders[0]!.expectedOn)}`.trim() : "fehlt") : Number(x.reserved) > 0 ? "bereit" : Number(x.issued) > 0 ? "verwendet" : "");
/** Wann das letzte fehlende Teil erwartet wird */
const lastArrival = (r: Repair) => r.parts.flatMap((x) => (x.orders ?? []).map((o) => o.expectedOn ?? "")).sort().at(-1) ?? "";
const STEP: Record<string, string> = { received: "Gerät annehmen", diagnosis: "Diagnose beginnen", in_repair: "Reparatur beginnen", quality: "Endprüfung", ready: "Abholbereit melden", handed_over: "Übergabe an den Kunden", closed: "Abschluss" };
/** Der nächste Bearbeitungsschritt mit Taste und dem, was dafür noch offen ist */
function nextStep(r: Repair): string {
  const lack = r.parts.filter((x) => Number(x.missing) > 0), sent = r.estimates.find((e) => e.status === "sent"), when = lastArrival(r), loose = lack.filter((x) => !(x.orders ?? []).length).length, items = (n: number) => `${n} ${n === 1 ? "Position" : "Positionen"}`;
  if (r.status === "cancelled") return "Keiner, Auftrag storniert";
  if (r.status === "closed") return "Keiner, Auftrag abgeschlossen";
  if (sent) return `Kundenentscheidung erfassen, Voranschlag ${money(sent.gross)} EUR (F3)`;
  if (lack.length && r.status === "parts") return loose ? `Ersatzteile bestellen, ${items(loose)} (F9)` : `Wareneingang ${items(lack.length)}${when ? `, Liefertermin ${day(when)}` : ""}`;
  if (r.status === "external") return "Rücklieferung vom Hersteller, danach Status ändern (F2)";
  const to = ({ registered: "received", received: "diagnosis", diagnosis: "in_repair", waiting_approval: "in_repair", parts: "in_repair", in_repair: "quality", quality: "ready", ready: "handed_over", handed_over: "closed" } as Record<string, string>)[r.status], next = r.transitions.find((x) => x.to === to), open_ = next?.issues.filter((i) => i !== "note" && i !== "REPAIR_OUTCOME_REQUIRED") ?? [];
  if (!to || !next) return "Status ändern (F2)";
  return open_.length ? `${STEP[to]!}, noch offen: ${open_.map((i) => MISSING[i] ?? i).join(", ")}` : `${STEP[to]!} (F2)`;
}
async function repair(app: App, id: string) {
  const write = app.api.may("repair.write"), url = `${R}/${id}`;
  await openRecord(app, async () => {
    const brief = Boolean(quiet.getStore()), r = await app.api.get<Repair>(url), v = ifMatch(r.version), sent = r.estimates.find((e) => e.status === "sent"), closed = ["handed_over", "closed", "cancelled"].includes(r.status), ready = r.parts.filter((p) => Number(p.reserved) > 0);
    const flow = await flowOf(app, "repair", id);
    const last = r.estimates[0], late = Boolean(r.promisedOn && r.promisedOn < today() && !closed), booked = r.labor.reduce((n, l) => n + l.minutes, 0);
    return {
      flow: ["repair", id], title: `Reparatur ${r.number}`, status: { text: `${word(REPAIR, r.status)}${r.outcome ? `, ${word(REPAIR_OUTCOME, r.outcome)}` : ""}`, ...(r.status === "ready" ? { tone: S.good } : {}) },
      tabs: [
        { name: "Übersicht", blocks: [
          { panels: [
            { title: "Kunde", minor: ["Kostenstelle"], facts: [["Kunden-Nr.", r.partnerNumber], ["Name", r.partnerName], ["Anschrift", r.siteAddress], ["Kontaktperson", r.contactName ?? ""], ["Telefon", r.contactPhone], ["E-Mail", r.contactEmail], ["Bestell-Nr.", r.customerOrderNo], ["Kostenstelle", [r.customerCostCenter, r.customerUser].filter(Boolean).join(", ")]] },
            { title: "Gerät", facts: [["Bezeichnung", r.deviceName], ["Hersteller", r.manufacturer], ["Modell", r.model], ["Serien-Nr.", r.serialNumber || r.serialMissingReason], ["Fehlercode", r.faultCode ?? ""], ["Zubehör", r.accessories], ["Zustand", r.condition], ["Sicherung", word(BACKUP, r.backupDuty)]] },
            { title: "Auftrag", minor: ["Fertig", "Lagerplatz"], facts: [["Angenommen", `${stamp(r.receivedAt)}${r.createdBy ? ` ${r.createdBy}` : ""}`], ["Zugesagt", r.promisedOn ? `${day(r.promisedOn)}${closed ? "" : until(r.promisedOn)}` : "", late ? S.bad : undefined], ["Fertig", stamp(r.finishedAt)], ["Techniker", r.assigneeName ?? ""], ["Priorität", word(PRIORITY, r.priority), priorityTone(r.priority)], ["Lagerplatz", r.storagePlace], ["Ticket", str(r.taskNumber)], ...(r.visits.length ? [["Vor Ort", r.visits.map((x) => `${x.number}${x.startsAt ? ` ${stamp(x.startsAt)}` : ""}`).join(", ")]] as Fact[] : [])] },
            { title: "Abrechnung", minor: ["Prüfungen", "Eigene Kosten", "RMA", "Leihgerät"], facts: [["Art", `${word(BILLING, r.billing)}${r.flatPrice ? ` ${money(r.flatPrice)} EUR` : ""}`], ["Freigabe", r.approval.limit !== null ? `bis ${money(r.approval.limit)} EUR netto` : sent ? "Antwort offen" : r.approval.authorised ? "ohne Voranschlag" : "fehlt", r.approval.authorised ? undefined : S.strong], ["Voranschlag", last ? `${money(last.net)} EUR netto, ${word(ESTIMATE, last.status)}` : ""], ["Arbeitszeit", `${minutes(booked)} Std${r.estimateState?.plannedMinutes ? ` von ${minutes(r.estimateState.plannedMinutes)}` : ""}`, r.estimateState?.excessMinutes ? S.bad : undefined], ["Prüfungen", r.checks.length ? `${r.checks.filter((c) => c.result !== "open").length} von ${r.checks.length} erledigt` : ""], ["Eigene Kosten", r.costs?.total != null ? `${money(r.costs.total)} EUR` : ""], ["Rechnung", [...new Set((r.billables ?? []).map((b) => b.invoiceNumber).filter(Boolean))].join(", ") || (r.billables?.length ? "offen" : "")], ...(r.rmas.length ? [["RMA", r.rmas.map((x) => x.rmaNumber || x.supplierName).join(", ")]] as Fact[] : []), ...(r.loans.some((l) => !l.returnedOn) ? [["Leihgerät", r.loans.filter((l) => !l.returnedOn).map((l) => `${l.productName} bis ${day(l.dueOn)}`).join(", ")]] as Fact[] : [])] },
          ] },
          ...(brief ? [] : [{ text: "" }, { text: `Nächster Schritt: ${nextStep(r)}`, tone: S.strong }] as Block[]),
          { head: "Positionen" }, { table: [{ title: "Pos", width: 3, right: true }, { title: "Artikel", width: 7 }, { title: "Bezeichnung", width: 1, grow: true }, { title: "Menge", width: 11, right: true }, { title: "Teilestatus", width: 21 }, { title: "E-Preis", width: 9, right: true }, { title: "Netto EUR", width: 10, right: true }], rows: r.costLines.map((c, i) => { const x = r.parts.find((y) => y.name === c.name); return [String(i + 1), x?.productNumber ?? "", c.name, `${amount(c.quantity)} ${c.unit}`, x ? partState(x) : "", price(c.unitPrice), money(c.net)]; }), empty: "Keine Positionen erfasst.", ...(write && !closed ? { open: (n: number) => { const x = r.parts.find((y) => y.name === r.costLines[n]!.name); return x ? part(app, view(), x) : undefined; } } : {}) },
          { sum: [["Netto EUR", money(r.net), r.approval.limit !== null && Number(r.net) > Number(r.approval.limit) ? S.bad : S.strong]] },
          { head: "Fehler" }, { text: r.symptom },
          { head: "Diagnose" }, { text: r.diagnosis || "Nicht erfasst (F4).", ...(r.diagnosis ? {} : { tone: S.dim }) }, ...(r.workSummary ? [{ head: "Ausgeführte Arbeiten" }, { text: r.workSummary, tone: S.good }] : []), ...(r.internalNote ? [{ head: "Interne Notiz" }, { text: r.internalNote, tone: S.strong }] : []),
          ...(r.handover ? [{ head: "Übergabe" }, { text: `${stamp(r.handover.handedOverAt)}  ${word(WAY, r.handover.way)} an ${r.handover.name}. ${r.handover.note}` }] : []),
        ] },
        { name: "Teile & Arbeit", blocks: [
          { head: "Teile" }, { table: [{ title: "Artikel", width: 8 }, { title: "Bezeichnung", width: 1, grow: true }, { title: "Menge", width: 6, right: true }, { title: "Bereit", width: 6, right: true }, { title: "Verw.", width: 6, right: true }, { title: "Fehlt", width: 6, right: true }, { title: "Bestellt", width: 19 }, { title: "Preis", width: 10, right: true }], rows: r.parts.map((p) => [p.productNumber, p.name, amount(p.quantity), amount(p.reserved), amount(p.issued), amount(p.missing), (p.orders ?? []).map((o) => `${o.number}${o.expectedOn ? ` ${day(o.expectedOn)}` : ""}`).join(", "), price(p.unitPrice)]), empty: "Keine Teile geplant.", ...(write && !closed ? { open: (n: number) => part(app, view(), r.parts[n]!) } : {}) }, ...r.parts.filter((p) => Number(p.unused) > 0).map((p) => ({ text: `Nicht verwendet: ${amount(p.unused)} ${p.unit} ${p.name}. ${p.unusedReason}`, tone: S.dim })),
          { head: "Arbeit" }, { table: [{ title: "Tag", width: 10 }, { title: "Art", width: 10 }, { title: "Tätigkeit", width: 1, grow: true }, { title: "Dauer", width: 6, right: true }, { title: "Von", width: 14 }], rows: r.labor.map((l) => [day(l.workOn), word(LABOR, l.kind), l.description, minutes(l.minutes), l.userName]), empty: "Noch keine Arbeit gebucht." }, ...against(r),
        ] },
        { name: "Prüfungen", blocks: [{ table: [{ title: "Phase", width: 9 }, { title: "Prüfung", width: 2, grow: true }, { title: "Ergebnis", width: 15 }, { title: "Messwert", width: 10 }, { title: "Bemerkung", width: 1, grow: true }], rows: r.checks.map((c) => [c.phase === "quality" ? "Endprüf." : "Diagnose", `${c.title}${c.required ? " *" : ""}`, word(RESULT, c.result), c.measured ? `${str(c.measured)} ${c.unit}` : "", c.note]), empty: "Keine Prüfungen. F9 ergänzt sie.", ...(write && !closed ? { open: (n: number) => check(app, view(), r.checks[n]!) } : {}) }] },
        { name: "Voranschläge", blocks: r.estimates.length ? r.estimates.flatMap((e) => [{ head: `Fassung ${e.revision}, ${word(ESTIMATE, e.status)}${e.decidedBy ? ` durch ${e.decidedBy}` : ""}, gültig bis ${day(e.validUntil)}` }, { table: [{ title: "Bezeichnung", width: 1, grow: true }, { title: "Menge", width: 12, right: true }, { title: "Preis", width: 10, right: true }, { title: "Netto EUR", width: 11, right: true }], rows: e.items.map((i) => [i.name, `${amount(i.quantity)} ${i.unit}`, price(i.unitPrice), money(i.net)]), open: () => openFile(app, `Kostenvoranschlag ${r.number}-${e.revision}`, `/api/v1/repair-estimates/${e.id}/pdf`) }, { text: `Netto ${money(e.net)}   MwSt. ${money(e.tax)}   GESAMT EUR ${money(e.gross)}`, tone: S.strong }]) : [{ text: "Noch kein Kostenvoranschlag. F9 erstellt ihn.", tone: S.dim }] },
        { name: "Vorgänge", blocks: [
          { head: "Tickets, Aufträge und Belege" }, flow ? flowTable(flow, app) : { text: "Kein Leserecht.", tone: S.dim },
          ...(r.rmas.length ? [{ head: "Garantie und Hersteller (RMA)" }, { table: [{ title: "RMA", width: 16 }, { title: "Lieferant", width: 1, grow: true }, { title: "Artikel", width: 1, grow: true }, { title: "Status", width: 12 }, { title: "Versandt", width: 10 }, { title: "Erwartet", width: 10 }], rows: r.rmas.map((x) => [x.rmaNumber, x.supplierName, x.itemName, word(RMA, x.status), day(x.shippedOn), day(x.expectedOn)]) }] : []),
          ...(r.loans.length ? [{ head: "Leihgeräte" }, { table: [{ title: "Gerät", width: 1, grow: true }, { title: "Seriennummer", width: 18 }, { title: "Ausgegeben", width: 10 }, { title: "Rückgabe bis", width: 12 }, { title: "Zurück", width: 10 }], rows: r.loans.map((l) => [l.productName, l.serial, day(l.issuedOn), `${day(l.dueOn)}${l.overdue ? " !" : ""}`, day(l.returnedOn)]) }] : []),
          ...(r.oldParts.length ? [{ head: "Altteile" }, { table: [{ title: "Teil", width: 1, grow: true }, { title: "Zustand", width: 1, grow: true }, { title: "Verbleib", width: 16 }, { title: "Erledigt", width: 12 }], rows: r.oldParts.map((x) => [x.name, x.condition, word(OLD, x.disposition), stamp(x.settledAt) || "offen"]) }] : []),
          ...(r.billables?.length ? [{ head: "Abrechnung" }, { table: [{ title: "Position", width: 1, grow: true }, { title: "Menge", width: 14, right: true }, { title: "Netto EUR", width: 11, right: true }, { title: "Rechnung", width: 12 }], rows: (r.billables ?? []).map((b) => [b.name, `${amount(b.quantity)} ${b.unit}`, money(b.net), b.invoiceNumber ?? (b.invoiceId ? "Entwurf" : b.status === "cancelled" ? "entfällt" : "offen")]) }] : []),
          ...(r.movements.length ? [{ head: "Lagerbewegungen" }, { table: [{ title: "Zeit", width: 12 }, { title: "Artikel", width: 1, grow: true }, { title: "Menge", width: 10, right: true }, { title: "Ort", width: 8 }, { title: "Seriennummer", width: 16 }, { title: "Von", width: 14 }], rows: r.movements.map((x) => [stamp(x.createdAt), `${x.kind === "issue_return" ? "Zurück: " : ""}${x.productName}`, `${amount(x.quantity)} ${x.unit}`, x.location, x.serial ?? "", x.createdBy]) }] : []),
        ] },
        { name: "Verlauf", blocks: [{ table: [{ title: "Zeit", width: 12 }, { title: "Vorgang", width: 1, grow: true }, { title: "Von", width: 16 }], rows: r.events.map((e) => [stamp(e.createdAt), [e.to ? word(REPAIR, e.to) : word(EVENT, e.kind), e.note].filter(Boolean).join(": "), e.createdBy]) }, { head: "Frühere Reparaturen" }, { table: [{ title: "Nummer", width: 9 }, { title: "Fehler", width: 1, grow: true }, { title: "Status", width: 18 }], rows: r.history.map((x) => [x.number, str(x.symptom), word(REPAIR, x.status)]), empty: "Keine.", open: (n) => repair(app, r.history[n]!.id) }] },
      ],
      actions: [
        ...(write && r.transitions.length ? [{ key: "f2", label: "Status", run: (w: RecordView) => status(app, r, w) }] : []),
        ...(write && !closed ? [{ key: "f4", label: "Diagnose", run: (w: RecordView) => ask(app, w, "Diagnose und Arbeiten", [{ key: "diagnosis", label: "Diagnose", kind: "long", value: r.diagnosis }, { key: "workSummary", label: "Ausgeführte Arbeiten", kind: "long", value: r.workSummary, help: "Steht im Reparaturbericht für den Kunden." }], "Gespeichert.", (x) => app.api.call("PATCH", url, x, v)) }, { key: "f6", label: "Teil", run: (w: RecordView) => ask(app, w, "Teil einplanen", [{ key: "productId", label: "Artikel", kind: "lookup", required: true, find: stockProducts(app) }, { key: "quantity", label: "Menge", kind: "number", required: true, value: "1" }], "Teil eingeplant. Fehlender Bestand geht als Bedarf an den Einkauf.", (x) => app.api.call("POST", `${url}/parts`, x), "Einplanen") }] : []),
        ...(app.api.may("repair.write") && !closed ? [{ key: "f7", label: "Arbeit", run: async (w: RecordView) => { let time: BookedTime | undefined; if (await ask(app, w, "Arbeit buchen", [{ key: "kind", label: "Art", kind: "select", required: true, value: r.status === "diagnosis" ? "diagnosis" : r.status === "quality" ? "quality" : "repair", options: map(LABOR) }, { key: "minutes", label: "Dauer in Minuten", kind: "number", required: true, value: "15", ...(left(r) ? { help: left(r) } : {}) }, { key: "description", label: "Was wurde gemacht?", kind: "long", required: true }, { key: "workOn", label: "Tag", kind: "date", value: today() }], "Arbeit gebucht.", async (x) => { ({ time } = await app.api.call<{ time?: BookedTime }>("POST", `${url}/labor`, { ...x, minutes: Number(x.minutes) })); }, "Buchen") && time?.excess) app.say(`Arbeit gebucht. ${minutes(time.booked)} statt ${minutes(time.planned)} laut Voranschlag, ${minutes(time.excess)} zu viel.`, "bad"); } }] : []),
        ...(write && sent ? [{ key: "f3", label: "Voranschlag annehmen", run: async (w: RecordView) => { let accepted = false; const ok = await ask(app, w, `Voranschlag über ${money(sent.gross)} EUR`, [{ key: "decision", label: "Antwort", kind: "select", required: true, value: "accept", options: [{ id: "accept", name: "Angenommen" }, { id: "reject", name: "Abgelehnt" }] }, { key: "name", label: "Wer hat entschieden?", required: true, max: 200, value: r.contactName ?? "" }, { key: "channel", label: "Weg", kind: "select", required: true, options: [{ id: "phone", name: "Telefon" }, { id: "onsite", name: "Am Tresen" }, { id: "written", name: "Schriftlich" }] }, { key: "note", label: "Bemerkung", kind: "long" }], "Entscheidung festgehalten.", (x) => { accepted = x.decision === "accept"; return app.api.call("POST", `/api/v1/repair-estimates/${sent.id}/decision`, { ...x, sha256: sent.sha256 }); }); if (ok && accepted) { await outcome(app, `Voranschlag angenommen, Reparatur ${r.number}`, `repairId=${id}`); await w.refresh(app); } } }] : []),
        ...(ready.length && write && !closed && !sent ? [{ key: "f3", label: "Teile verwendet", run: async (w: RecordView) => { const operationId = crypto.randomUUID(); if (ready.some((p) => p.tracking !== "none")) return issue(app, w, ready.find((p) => p.tracking !== "none")!); await step(app, w, "Alle bereitliegenden Teile als verwendet gebucht.", () => app.api.call("POST", `${url}/parts/issue-ready`, { operationId })); } }] : []),
        { key: "f8", label: "Kunde", run: () => open(app, "partner", r.partnerId) },
      ],
      more: [
        ...(!closed && app.api.may("order.write", "repair.write") ? [{ label: "Vor-Ort-Termin", hint: "Serviceauftrag", run: async (w: RecordView) => {
          const visit = await app.run(() => app.api.call<{ id: string; created: boolean }>("POST", `${url}/visit`));
          if (!visit) return;
          await w.refresh(app);
          app.greeting = visit.created ? "Serviceauftrag für den Termin angelegt. Zeit und Teile rechnet die Reparatur ab. F3 plant den Termin." : "Zu dieser Reparatur gibt es schon einen offenen Serviceauftrag.";
          await open(app, "order", visit.id);
        } }] : []),
        ...(!closed && app.api.may("purchase.write", "stock.read") && r.parts.some((p) => Number(p.missing) > 0) ? [{ label: "Fehlende Teile bestellen", run: async (w: RecordView) => { await buyFor(app, `repairId=${id}`); await w.refresh(app); } }] : []),
        ...(write && !closed ? [{ label: "Kostenvoranschlag erstellen", run: (w: RecordView) => estimate(app, r, w) },
          { label: "Prüfung ergänzen", run: (w: RecordView) => ask(app, w, "Prüfung", [{ key: "title", label: "Prüfung", required: true, max: 200 }, { key: "phase", label: "Phase", kind: "select", required: true, options: [{ id: "quality", name: "Endprüfung" }, { id: "diagnosis", name: "Diagnose" }] }, { key: "required", label: "Pflicht", kind: "check", value: true }, { key: "unit", label: "Einheit", max: 20, help: "Nur für Messwerte, etwa V" }], "Prüfung ergänzt.", (x) => app.api.call("POST", `${url}/checks`, { items: [x] }), "Ergänzen") },
          { label: "Prüfungen aus Vorlage", run: async (w: RecordView) => { const list = await app.run(() => options(app, "ChecklistTemplates")); if (!list) return; if (!list.length) return app.say("Es gibt noch keine Vorlage.", "bad"); const t = await app.choose("Vorlage", list.map((x) => ({ label: x.name, value: x.id }))); if (t) await step(app, w, "Prüfungen übernommen.", () => app.api.call("POST", `${url}/checks`, { templateId: t, phase: "quality" })); } },
          ...(r.estimateState && r.estimateState.mode !== "effort" ? [{ label: "Voranschlag abrechnen", hint: MODE[r.estimateState.mode] ?? "", run: (w: RecordView) => ask(app, w, "Angenommenen Voranschlag abrechnen", [{ key: "estimateBilling", label: "Abrechnung", kind: "select", required: true, value: r.estimateState!.mode, options: map(MODE), help: "Mehrzeit bitte vorher mit dem Kunden absprechen." }], "Gespeichert.", (x) => app.api.call("PATCH", url, x, v)) }] : []),
          { label: "Annahmedaten ändern", run: (w: RecordView) => ask(app, w, "Reparatur ändern", [{ key: "symptom", label: "Fehler", kind: "long", required: true, value: r.symptom }, { key: "condition", label: "Zustand", max: 2000, value: r.condition }, { key: "accessories", label: "Zubehör", max: 2000, value: r.accessories }, { key: "serialNumber", label: "Seriennummer", max: 100, value: r.serialNumber }, { key: "storagePlace", label: "Lagerplatz", max: 100, value: r.storagePlace }, { key: "budgetLimit", label: "Freigabe bis EUR netto", kind: "number", value: typed(r.budgetLimit), help: "Voranschläge bis zu diesem Betrag gelten sofort als angenommen. Leer: kein Limit." }, { key: "promisedOn", label: "Zugesagt bis", kind: "date", value: r.promisedOn }, { key: "internalNote", label: "Interne Notiz", kind: "long", value: r.internalNote }], "Gespeichert.", (x) => app.api.call("PATCH", url, x, v)) }] : []),
        ...(app.api.may("stock.write", "stock.read") ? [{ label: "Reklamation anlegen", hint: "Ware des Kunden", run: () => newClaim(app, { side: "customer", query: { partnerId: r.partnerId }, ...(r.taskId ? { ticketId: r.taskId } : {}) }) }] : []),
        ...(!r.taskId && app.api.may("repair.write", "ticket.read") ? [{ label: "Ticket zuordnen", hint: "offene des Kunden", run: async (w: RecordView) => {
          const list = await app.run(() => app.api.list("Tickets", { select: "ID,Number,Title", filter: `PartnerID eq ${r.partnerId} and Status ne 'resolved' and Status ne 'closed' and Status ne 'rejected' and Status ne 'cancelled'`, orderby: "CreatedAt desc", top: 50 }));
          if (!list) return;
          if (!list.rows.length) return app.say("Dieser Kunde hat kein offenes Ticket.", "bad");
          const taskId = await app.choose("Ticket", list.rows.map((t) => ({ label: `${str(t.Number)} ${str(t.Title)}`.slice(0, 60), value: str(t.ID) })));
          if (taskId) await step(app, w, "Ticket zugeordnet.", () => app.api.call("PATCH", url, { taskId }, v));
        } }] : []),
        ...(r.taskId ? [{ label: "Ticket öffnen", hint: str(r.taskNumber), run: () => open(app, "ticket", r.taskId) }] : []), ...(r.ciId ? [{ label: "Gerät öffnen", run: () => open(app, "asset", r.ciId) }] : []),
        ...(app.api.may("repair.write") ? [{ label: "Etikett als PDF", run: () => openFile(app, `Etikett ${r.number}`, `/api/v1/labels/repairs?ids=${id}`) }] : []),
      ],
      forms: [{ name: "Annahmeschein", paper: () => receipt(r) }, { name: "Reparaturzettel", paper: () => sheet(r) }, { name: "Serviceschein zum Ausfüllen", paper: () => serviceForm({ number: r.number, address: homeOf(r), contact: str(r.contactName), phone: r.contactPhone, device: r.deviceName, serial: r.serialNumber, technician: str(r.assigneeName), customerOrder: r.customerOrderNo, billing: r.billing, task: r.symptom }) }, ...r.estimates.map((e) => ({ name: `Kostenvoranschlag, Fassung ${e.revision}`, paper: () => quoteSheet(app, r, e) }))],
      originals: [...(r.papers.some((p) => p.kind === "intake") ? [{ name: "Annahmeschein, festgeschrieben", path: `${url}/intake.pdf` }] : []), ...(r.handover ? [{ name: "Reparaturbericht, festgeschrieben", path: `${url}/report.pdf` }] : [])],
    };
  });
  /** Zeilen öffnen ihre Maske aus der gerade obersten Akte heraus */
  function view(): RecordView { return app.top as RecordView; }
}
register("repair", repair);
const EVENT: Record<string, string> = { status: "Status", estimate: "Kostenvoranschlag", decision: "Entscheidung", part: "Teil", exchange: "Gerät getauscht", rma: "RMA", loan: "Leihgerät", erasure: "Datenlöschung", handover: "Übergabe", template: "Vorlage übernommen", rework: "Nachbesserung", reminder: "An Abholung erinnert" };

async function status(app: App, r: Repair, view: RecordView) {
  const t = await app.choose("Neuer Status", r.transitions.map((x) => { const open_ = x.issues.filter((i) => !["note", "diagnosis", "workSummary", "REPAIR_OUTCOME_REQUIRED"].includes(i)); return { label: word(REPAIR, x.to), ...(open_.length ? { hint: "fehlt etwas", disabled: `Es fehlt noch: ${open_.map((i) => MISSING[i] ?? i).join(", ")}.` } : {}), value: x }; }));
  if (!t) return;
  if (t.to === "handed_over") return void (await ask(app, view, "Übergabe", [{ key: "way", label: "Weg", kind: "select", required: true, options: map(WAY) }, { key: "name", label: "Empfänger", required: true, max: 200, value: r.contactName ?? "" }, { key: "accessories", label: "Mitgegebenes Zubehör", max: 2000, value: r.accessories }, { key: "trackingNumber", label: "Sendungsnummer", max: 100, when: (v) => v.way === "shipping" }, { key: "reason", label: "Grund ohne Unterschrift", required: true, max: 2000, when: (v) => v.way !== "shipping", help: "Hier gibt es kein Unterschriftsfeld, etwa: Unterschrift auf Papier." }, { key: "note", label: "Bemerkung", max: 2000, when: (v) => v.way === "shipping" }], "Übergeben. F12 druckt den Zettel, der Bericht ist festgeschrieben.", (x) => app.api.call("POST", `${R}/${r.id}/handover`, { ...Object.fromEntries(Object.entries({ ...x, reason: "", note: x.way === "shipping" ? x.note : x.reason }).filter(([, y]) => y)), handedOverAt: new Date().toISOString() }, ifMatch(r.version)), "Übergeben"));
  const found = t.issues.includes("diagnosis"), summary = t.issues.includes("workSummary"), outcome = t.issues.includes("REPAIR_OUTCOME_REQUIRED"), note = t.issues.includes("note") || t.to === "cancelled" || outcome, fields: Field[] = [
    ...(found ? [{ key: "diagnosis", label: "Diagnose", kind: "long" as const, required: true, value: r.diagnosis }] : []),
    ...(summary ? [{ key: "workSummary", label: "Ausgeführte Arbeiten", kind: "long" as const, required: true, value: r.workSummary }] : []),
    ...(outcome ? [{ key: "outcome", label: "Ergebnis", kind: "select" as const, required: true, options: map(REPAIR_OUTCOME, ["no_fault", "not_repairable", "declined"]) }] : []), ...(note ? [{ key: "note", label: "Begründung", kind: "long" as const, required: true }] : []),
  ];
  const send = async (x: Record<string, unknown>) => {
    let version: unknown = r.version;
    if (found || summary) version = (await app.api.call<{ version: number }>("PATCH", `${R}/${r.id}`, { ...(found ? { diagnosis: x.diagnosis } : {}), ...(summary ? { workSummary: x.workSummary } : {}) }, ifMatch(version))).version;
    await app.api.call("POST", `${R}/${r.id}/status`, { status: t.to, ...(x.outcome ? { outcome: x.outcome } : {}), ...(x.note ? { note: x.note } : {}) }, ifMatch(version));
  };
  if (fields.length) await ask(app, view, word(REPAIR, t.to), fields, `Status: ${word(REPAIR, t.to)}.`, send); else await step(app, view, `Status: ${word(REPAIR, t.to)}.`, () => send({}));
}
async function check(app: App, view: RecordView, c: Check) {
  await ask(app, view, c.title, [{ key: "result", label: "Ergebnis", kind: "select", required: true, value: c.result === "open" ? "passed" : c.result, options: map(RESULT, ["passed", "failed", "not_applicable", "open"]) }, ...(c.unit ? [{ key: "measured", label: `Messwert in ${c.unit}`, kind: "number" as const, value: c.measured }] : []), { key: "note", label: "Bemerkung", kind: "long", value: c.note }], "Prüfung gespeichert.", (x) => app.api.call("PATCH", `/api/v1/repair-checks/${c.id}`, x, ifMatch(c.version)));
}
/** Ein Teil entnehmen; Serien und Chargen brauchen die genaue Angabe */
async function used(app: App, view: RecordView, p: Part) {
  if (p.tracking !== "none") return issue(app, view, p);
  const operationId = crypto.randomUUID();
  await step(app, view, `Verwendet: ${p.name}.`, () => app.api.call("POST", `/api/v1/repair-parts/${p.id}/use`, { operationId }));
}
/** Nicht gebraucht: mit Begründung ins Ersatzteillager, ohne Berechnung */
async function unused(app: App, view: RecordView, p: Part) {
  const operationId = crypto.randomUUID(), open = Number(p.quantity) - Number(p.issued), many = p.tracking === "serial" && Number(p.issued) > 1;
  let place = "";
  if (await ask(app, view, `Nicht verwendet: ${p.name}`, [{ key: "reason", label: "Begründung", kind: "long", required: true, max: 2000, help: "Mindestens 10 Zeichen. Das Teil geht ins Ersatzteillager und wird nicht berechnet." }, ...(Number(p.quantity) > 1 ? [{ key: "quantity", label: "Menge", kind: "number" as const, required: true, value: typed(open > 0 ? String(open) : p.issued) }] : []), ...(many ? [{ key: "serials", label: "Seriennummern", max: 2000, help: "Die zurückgegebenen, mit Komma getrennt" }] : [])], "Nicht verwendet.", async (x) => {
    const serials = str(x.serials).split(/[\s,;]+/).filter(Boolean), done = await app.api.call<{ location: string | null }>("POST", `/api/v1/repair-parts/${p.id}/unused`, { operationId, reason: x.reason, ...(x.quantity ? { quantity: x.quantity } : {}), ...(serials.length ? { serials } : {}) });
    place = done.location ?? "";
  }, "Buchen")) app.say(place ? `Nicht verwendet, gebucht auf ${place}.` : "Nicht verwendet, Bedarf entfällt.", "good");
}
/** Enter auf einem Teil: der eine Weg oder der andere */
async function part(app: App, view: RecordView, p: Part) {
  const open = Number(p.quantity) > Number(p.issued), way = await app.choose(p.name, [...(open ? [{ label: "Verwendet", hint: `${amount(String(Number(p.quantity) - Number(p.issued)))} ${p.unit}`, value: "used" }] : []), ...(Number(p.quantity) > 0 ? [{ label: "Nicht verwendet", hint: "ins Ersatzteillager", value: "unused" }] : []), ...(open ? [{ label: "Anderer Lagerort oder Teilmenge", value: "issue" }] : [])]);
  if (way === "used") await used(app, view, p); else if (way === "unused") await unused(app, view, p); else if (way === "issue") await issue(app, view, p);
}
async function issue(app: App, view: RecordView, p: Part) {
  const operationId = crypto.randomUUID(), v = await app.form(`Verwendet: ${p.name}`, [{ key: "quantity", label: "Menge", kind: "number", required: true, value: typed(Number(p.reserved) > 0 ? p.reserved : "1") }, { key: "locationId", label: "Lagerort", kind: "lookup", required: true, find: locations(app) }, ...(p.tracking === "batch" ? [{ key: "batch", label: "Charge", required: true, max: 100 }] : [])], async (x) => x, "Weiter");
  if (!v) return;
  const known = p.tracking === "serial" ? await app.run(() => serialsAt(app, p.productId, str(v.locationId))) : [], list = known && (await serials(app, p.tracking, p.name, str(v.quantity), known));
  if (list) await step(app, view, "Teil als verwendet gebucht.", () => app.api.call("POST", `/api/v1/repair-parts/${p.id}/issue`, { operationId, quantity: v.quantity, locationId: v.locationId, ...(list.length ? { serials: list } : {}), ...(v.batch ? { batch: { number: v.batch } } : {}) }));
}
/** Arbeitsstand vom Server: gebuchte Zeit, geplante Teile, Kosten. Ausgestellt wird eine unveränderliche Fassung. */
async function estimate(app: App, r: Repair, view: RecordView) {
  if (!["diagnosis", "waiting_approval", "parts", "in_repair"].includes(r.status)) return app.say("Voranschläge gibt es ab dem Status In Diagnose bis zur Fertigmeldung. F2 ändert den Status.", "bad");
  interface Draft { productId: string | null; number: string; name: string; label: string; description: string; quantity: string; unit: string; unitPrice: string; taxClass: string }
  const url = `${R}/${r.id}`, line = (x: Draft): GridLine => ({ kind: "item", number: x.number, name: x.productId ? x.name : draft?.free ? x.label : `(Artikel fehlt) ${x.label}`, description: x.description, quantity: x.quantity, unit: x.unit, unitPrice: x.unitPrice, discountPercent: "0", taxClass: x.taxClass, rest: { productId: x.productId } });
  let issueWith: object[] = [], version = r.version, accepted = false;
  const draft = await app.run(() => app.api.get<{ free: boolean; items: Draft[] }>(`${url}/estimate-draft`)), pick = async (id: string, quantity: string) => [line(await app.api.get<Draft>(`${url}/estimate-products/${id}?quantity=${quantity}`))], items = (rows: GridLine[]) => rows.map((x) => ({ productId: x.rest.productId, quantity: x.quantity, unitPrice: x.unitPrice }));
  if (!draft) return;
  const done = await editLines(app, {
    title: `Kostenvoranschlag ${r.number}`, lines: draft.items.map(line), texts: false, info: articleInfo(app), articles: true, free: draft.free, ...(mayCreate(app) ? { create: (text: string) => newArticle(app, { text }) } : {}), action: "Ausstellen", search: articles(app), pick,
    article: async (text, quantity) => { const id = await articleId(app, text); return id ? pick(id, quantity) : undefined; },
    calculate: async (rows) => { const c = await app.api.call<{ nets: string[]; totals: { net: string; tax: string; gross: string } }>("POST", `${url}/estimate-calculate`, { items: items(rows) }); return { nets: c.nets, ...c.totals }; },
    save: async (rows) => {
      if (!draft.free && rows.some((x) => !x.rest.productId)) throw new ServerError(0, "PRODUCT", "Zu einer Zeile fehlt der Artikel. F3 nimmt sie heraus, F4 sucht einen Artikel.");
      const list = items(rows); issueWith = rows.map((x, i) => ({ ...list[i]!, ...(x.rest.productId ? {} : { label: x.name, unit: x.unit }), ...(x.description ? { description: x.description } : {}) }));
    },
  });
  if (done) await ask(app, view, `Kostenvoranschlag ${r.number} ausstellen`, [...(r.diagnosis.trim() ? [] : [{ key: "diagnosis", label: "Diagnose", kind: "long" as const, required: true, help: "Ohne Diagnose gibt es keinen Voranschlag. Sie steht danach auch in der Reparatur." }]), { key: "note", label: "Hinweis für den Kunden", kind: "long" }, { key: "validUntil", label: "Gültig bis", kind: "date", value: today(14) }], "Voranschlag ausgestellt. Enter im Reiter Voranschläge öffnet das PDF.", async (v) => {
    if (v.diagnosis) { version = (await app.api.call<{ version: number }>("PATCH", url, { diagnosis: v.diagnosis }, ifMatch(version))).version; }
    ({ accepted } = await app.api.call<{ accepted: boolean }>("POST", `${url}/estimates`, { items: issueWith, ...(v.note ? { note: v.note } : {}), validUntil: v.validUntil }, ifMatch(version)));
  }, "Ausstellen");
  if (accepted) app.say(`Voranschlag automatisch angenommen: Er liegt in der Freigabe bis ${money(r.budgetLimit)} EUR. Teile sind eingeplant.`, "good");
}
const quoteSheet = async (app: App, r: Repair, e: Estimate): Promise<Paper> => ({ title: "Kostenvoranschlag", number: `${r.number}/${e.revision}`, code: r.number, mark: COPY, address: await partnerAddress(app, r.partnerId), refs: [["Reparatur", r.number], ["Fassung", String(e.revision)], ["Gültig bis", day(e.validUntil)], ["Stand", word(ESTIMATE, e.status)]], blocks: [positions(e.items.map((i, n) => ({ position: n + 1, name: i.name, quantity: i.quantity, unit: i.unit, unitPrice: i.unitPrice, netAmount: i.net }))), { sums: [{ label: "Netto", value: money(e.net) }, { label: "MwSt.", value: money(e.tax) }, { label: "GESAMT EUR", value: money(e.gross), strong: true }] }, { signatures: ["Datum", "Auftrag erteilt"] }] });
const choices = (names: Record<string, string>, on: string): [string, boolean][] => Object.entries(names).map(([id, name]) => [name, id === on]);
const homeOf = (r: Repair) => [r.partnerName, ...r.siteAddress.split(", ")].filter(Boolean);
/** Annahmeschein für den Kunden: was übergeben wurde, in welchem Zustand und was vereinbart ist. Der Abschnitt unten ist sein Abholschein. */
const receipt = (r: Repair): Paper => ({
  title: "Annahmeschein", number: r.number, address: homeOf(r),
  refs: [["Reparatur", r.number], ["Angenommen", stamp(r.receivedAt)], ["Kunden-Nr.", r.partnerNumber], ["Kontakt", str(r.contactName)], ["Telefon", r.contactPhone], ["Ihre Nummer", r.customerOrderNo], ["Anwender", r.customerUser], ["Kostenstelle", r.customerCostCenter]],
  blocks: [
    { text: "Wir haben folgendes Gerät zur Prüfung und Reparatur angenommen." },
    { head: "Gerät" }, { pairs: [["Gerät", r.deviceName], ["Hersteller", r.manufacturer], ["Modell", r.model], ["Serien-Nr.", r.serialNumber || r.serialMissingReason]] },
    { head: "Gemeldeter Fehler" }, { text: r.symptom },
    { head: "Übergabe" }, { facts: [["Zubehör", r.accessories || "keines"], ["Zustand", r.condition || "ohne Angabe"]] }, { blank: 1 }, { checks: "Datensicherung", options: choices(BACKUP, r.backupDuty) }, { checks: "Zugang", options: choices(ACCESS, r.accessDuty) },
    { head: "Vereinbarung" }, { checks: "Abrechnung", options: choices(BILLING, r.billing) },
    { facts: [["Pauschalpreis", r.billing === "flat" && r.flatPrice ? `${money(r.flatPrice)} EUR netto` : ""], ["Freigabe", r.budgetLimit !== null ? `bis ${money(r.budgetLimit)} EUR netto` : r.billing === "effort" ? "Vor der Reparatur erhalten Sie einen Kostenvoranschlag." : ""], ["Zugesagt bis", day(r.promisedOn)]] },
    { blank: 1 }, { text: `Kennwörter und PINs nehmen wir nicht in den Unterlagen auf.${r.backupDuty === "customer" ? " Bitte sichern Sie Ihre Daten vor der Abgabe. Bei der Reparatur können Daten verloren gehen." : ""}` },
    { text: "Angaben geprüft, Gerät übergeben." },
    { signatures: ["Datum, Unterschrift Kunde", "Angenommen durch"] },
    { tear: "ABHOLSCHEIN - bitte zur Abholung mitbringen", facts: [["Reparatur", r.number], ["Gerät", r.deviceName], ["Kunde", r.partnerName], ["Serien-Nr.", r.serialNumber], ["Angenommen", stamp(r.receivedAt)], ["Zugesagt bis", day(r.promisedOn)]] },
  ],
});
/** Zettel am Gerät */
const sheet = (r: Repair): Paper => ({
  title: "Reparaturzettel", number: r.number, address: [r.partnerName, ...r.siteAddress.split(", ")].filter(Boolean),
  refs: [["Reparatur", r.number], ["Angenommen", stamp(r.receivedAt)], ["Kunden-Nr.", r.partnerNumber], ["Telefon", r.contactPhone], ["Zugesagt bis", day(r.promisedOn)], ["Freigabe bis", r.budgetLimit === null ? "" : `${money(r.budgetLimit)} EUR netto`], ["Ihre Nummer", r.customerOrderNo], ["Techniker", str(r.assigneeName)], ["Lagerplatz", r.storagePlace]],
  blocks: [{ facts: [["Gerät", r.deviceName], ["Hersteller, Modell", [r.manufacturer, r.model].filter(Boolean).join(" ")], ["Seriennummer", r.serialNumber || r.serialMissingReason], ["Zubehör", r.accessories], ["Zustand", r.condition], ["Datensicherung", word(BACKUP, r.backupDuty)], ["Zugang", word(ACCESS, r.accessDuty)], ["Abrechnung", word(BILLING, r.billing)], ...(r.approval.limit ? [["Kostengrenze", `${money(r.approval.limit)} EUR`] as [string, string]] : [])] },
    { head: "Gemeldeter Fehler" }, { text: r.symptom },
      { head: "Diagnose" }, r.diagnosis ? { text: r.diagnosis } : { write: 2 }, ...(r.parts.length ? [{ head: "Teile" }, { table: [{ title: "Art.-Nr.", width: 9 }, { title: "Bezeichnung", width: 1, grow: true }, { title: "Menge", width: 8, right: true }, { title: "Entnommen", width: 9, right: true }], rows: r.parts.map((p) => ({ cells: [p.productNumber, p.name, amount(p.quantity), amount(p.issued)] })) }] : [{ head: "Verbaute Teile: Artikel, Menge" }, { write: 2 }]),
      ...(r.labor.length ? [{ head: "Arbeit" }, { table: [{ title: "Tag", width: 10 }, { title: "Tätigkeit", width: 1, grow: true }, { title: "Dauer", width: 6, right: true }, { title: "Von", width: 15 }], rows: r.labor.map((l) => ({ cells: [day(l.workOn), l.description, minutes(l.minutes), l.userName] })) }] : [{ head: "Arbeitszeit: Tag, von, bis, Name" }, { write: 2 }]),
      ...(r.checks.length ? [{ head: "Prüfungen" }, { table: [{ title: "Prüfung", width: 1, grow: true }, { title: "Ergebnis", width: 16 }, { title: "Messwert", width: 12 }], rows: r.checks.map((c) => ({ cells: [c.title, word(RESULT, c.result), c.measured ? `${c.measured} ${c.unit}` : ""] })) }] : []),
      { head: "Ausgeführte Arbeiten" }, r.workSummary ? { text: r.workSummary } : { write: 2 }, { signatures: ["Datum, Techniker", "Endprüfung durch"] },
    ],
});
