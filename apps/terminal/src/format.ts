import { germanNumber } from "@nexora/domain";
import { S, type Style } from "./screen.ts";

const zone = { timeZone: "Europe/Berlin" } as const;
const DAY = new Intl.DateTimeFormat("de-DE", { ...zone, day: "2-digit", month: "2-digit", year: "numeric" });
const STAMP = new Intl.DateTimeFormat("de-DE", { ...zone, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const TIME = new Intl.DateTimeFormat("de-DE", { ...zone, hour: "2-digit", minute: "2-digit" });
export const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
export const day = (v: unknown): string => { const t = str(v); return !t ? "" : /^\d{4}-\d{2}-\d{2}$/.test(t) ? t.split("-").reverse().join(".") : DAY.format(new Date(t)); };
export const stamp = (v: unknown): string => (v ? STAMP.format(new Date(str(v))).replace(",", "") : "");
export const time = (v: unknown): string => (v ? TIME.format(new Date(str(v))) : "");
export const money = (v: unknown): string => (str(v) === "" ? "" : germanNumber(str(v), 2));
export const amount = (v: unknown): string => (str(v) === "" ? "" : germanNumber(str(v), 3).replace(/,?0+$/, ""));
export const minutes = (m: number): string => `${Math.floor(m / 60)}:${String(Math.round(m % 60)).padStart(2, "0")}`;
/** Ende einer Frist, die abläuft: Garantie, Gültigkeit, Kündigung */
export const expiry = (on: string): string => { const t = until(on); return `${day(on)}${t.startsWith(" seit") ? " abgelaufen" : t}`; };
/** Tage bis zu einem Termin: „ in 3 Tagen“, „ heute“, „ seit 2 Tagen“ */
export const until = (on: string): string => { const n = Math.round((Date.parse(on) - Date.parse(new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date()))) / 86_400_000); return n === 0 ? " heute" : n < 0 ? ` seit ${-n} ${n === -1 ? "Tag" : "Tagen"}` : ` in ${n} ${n === 1 ? "Tag" : "Tagen"}`; };
/** Verknüpfter Datensatz aus $expand */
export const sub = (row: Record<string, unknown>, name: string): Record<string, unknown> => (row[name] ?? {}) as Record<string, unknown>;
export const subs = (row: Record<string, unknown>, name: string): Record<string, unknown>[] => (row[name] ?? []) as Record<string, unknown>[];

export const PRIORITY: Record<string, string> = { "1": "Kritisch", "2": "Hoch", "3": "Mittel", "4": "Niedrig" };
export const priorityTone = (p: unknown): Style | undefined => (Number(p) === 1 ? S.bad : Number(p) === 2 ? S.strong : undefined);
export const TICKET: Record<string, string> = { new: "Neu", approval: "Genehmigung", in_progress: "In Bearbeitung", waiting: "Wartend", resolved: "Gelöst", closed: "Abgeschlossen", rejected: "Abgelehnt", cancelled: "Storniert" };
export const TICKET_TYPE: Record<string, string> = { incident: "Störung", request: "Serviceanfrage", material: "Materialanforderung" };
export const WAIT: Record<string, string> = { customer: "auf den Kunden", supplier: "auf Lieferanten", appointment: "auf den Termin" };
export const ORDER: Record<string, string> = { new: "Neu", scheduled: "Geplant", in_progress: "In Arbeit", on_hold: "Angehalten", completed: "Erledigt", closed: "Abgeschlossen", cancelled: "Storniert" };
export const ORDER_TYPE: Record<string, string> = { remote: "Fernwartung", onsite: "Vor Ort", installation: "Installation", maintenance: "Wartung", project: "Projekteinsatz" };
export const REPAIR: Record<string, string> = { registered: "Angemeldet", received: "Angenommen", diagnosis: "In Diagnose", waiting_approval: "Wartet auf Freigabe", parts: "Wartet auf Teile", in_repair: "In Reparatur", external: "Beim Hersteller", quality: "Endprüfung", ready: "Abholbereit", handed_over: "Übergeben", closed: "Abgeschlossen", cancelled: "Storniert" };
export const REPAIR_OUTCOME: Record<string, string> = { repaired: "Repariert", no_fault: "Kein Fehler gefunden", not_repairable: "Nicht reparierbar", declined: "Reparatur abgelehnt" };
export const BILLING: Record<string, string> = { effort: "Nach Aufwand", flat: "Festpreis", warranty: "Garantie", contract: "Im Vertrag enthalten", goodwill: "Kulanz" };
export const INVOICE: Record<string, string> = { cancelled: "Storniert", draft: "Entwurf", issued: "Festgeschrieben", open: "Offen", overdue: "Überfällig", paid: "Bezahlt", partial: "Teilweise bezahlt", test: "Testbeleg" };
export const INVOICE_KIND: Record<string, string> = { invoice: "Rechnung", advance: "Abschlagsrechnung", partial: "Teilrechnung", final: "Schlussrechnung", correction: "Rechnungskorrektur", cancellation: "Stornorechnung" };
export const DOC_KIND: Record<string, string> = { quote: "Angebot", order: "Auftrag" };
export const DOC: Record<string, string> = { draft: "Entwurf", sent: "Versendet", accepted: "Angenommen", rejected: "Abgelehnt", expired: "Abgelaufen", superseded: "Ersetzt", open: "Offen", completed: "Abgeschlossen", cancelled: "Storniert" };
export const PURCHASE: Record<string, string> = { draft: "Entwurf", approval: "Freigabe offen", approved: "Freigegeben", ordered: "Bestellt", completed: "Abgeschlossen", cancelled: "Storniert" };
export const word = (map: Record<string, string>, v: unknown): string => map[str(v)] ?? str(v);
export const DELIVERY: Record<string, string> = { draft: "Entwurf", picked: "Kommissioniert", posted: "Gebucht", cancelled: "Verworfen" };
export const SEARCH: Record<string, string> = { partner: "Geschäftspartner", contact: "Ansprechpartner", site: "Standort", ticket: "Ticket", order: "Serviceauftrag", project: "Projekt", repair: "Reparatur", asset: "Gerät", quote: "Angebot, Kostenvoranschlag", contract: "Vertrag", invoice: "Rechnung", product: "Artikel", document: "Dokument", article: "Wissensartikel", claim: "Reklamationen", salesOrder: "Kundenauftrag", purchaseOrder: "Bestellung", supplierInquiry: "Lieferantenanfrage" };
export const CONTRACT_KIND: Record<string, string> = { managed_services: "Managed Services", support: "Support", maintenance: "Wartung", hosting: "Hosting", cloud_license: "Cloud-Lizenzen", backup: "Datensicherung", device_rental: "Gerätemiete", retainer: "Pauschale", hour_quota: "Stundenkontingent", sla: "Servicevereinbarung" };
/** Uhrzeit in Berlin als Zeitpunkt; die Zone hat je nach Tag eine andere Verschiebung */
export function moment(date: string, clock: string): string | null {
  const m = /^(\d{1,2})(?:[:.]?(\d{2}))?$/.exec(clock.trim());
  if (!m || Number(m[1]) > 23 || Number(m[2] ?? 0) > 59) return null;
  const wall = Date.parse(`${date}T${m[1]!.padStart(2, "0")}:${m[2] ?? "00"}:00Z`), shown = (at: number) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { ...zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at).map((x) => [x.type, x.value])); return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`); };
  let at = wall - (shown(wall) - wall);
  at += wall - shown(at);
  return new Date(at).toISOString();
}
export const berlinDay = (at: unknown): string => new Intl.DateTimeFormat("sv-SE", zone).format(new Date(str(at)));
const WEEKDAY = new Intl.DateTimeFormat("de-DE", { ...zone, weekday: "short" });
export const weekday = (d: string): string => WEEKDAY.format(new Date(`${d}T12:00:00Z`)).replace(".", "");
export const plusDays = (d: string, n: number): string => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Montag der Woche */
export const monday = (d: string): string => plusDays(d, -((new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7));
/** Einzelpreis: zwei Stellen, bei Bedarf bis zu vier */
export const price = (v: unknown): string => (str(v) === "" ? "" : germanNumber(str(v), 4).replace(/0{1,2}$/, ""));
/** Zahl für ein Eingabefeld: ohne Tausenderpunkte und ohne überflüssige Nullen */
export const typed = (v: unknown): string => str(v).replace(/^(-?\d+)\.0+$/, "$1").replace(/(\.\d*?[1-9])0+$/, "$1");
/** Woher ein Bestellvorschlag stammt */
export const DEMAND: Record<string, string> = { manual: "Von Hand", minimum_stock: "Mindestbestand", sales_order: "Kundenauftrag", service_order: "Serviceauftrag", repair: "Reparatur" };
export const CI: Record<string, string> = { planned: "Geplant", stock: "Am Lager", active: "Aktiv", in_repair: "In Reparatur", lost: "Verloren", retired: "Ausgemustert", disposed: "Entsorgt" };
export const CONTRACT: Record<string, string> = { draft: "Entwurf", active: "Aktiv", paused: "Pausiert", terminated: "Gekündigt", ended: "Beendet", cancelled: "Verworfen" };
export const PROJECT: Record<string, string> = { draft: "In Planung", active: "Läuft", on_hold: "Pausiert", completed: "Abgeschlossen", cancelled: "Abgebrochen" };
export const CHANGE: Record<string, string> = { draft: "Entwurf", approval: "Genehmigung", approved: "Genehmigt", implementing: "In Umsetzung", review: "In Prüfung", closed: "Abgeschlossen", rejected: "Abgelehnt", cancelled: "Storniert" };
export const INBOUND: Record<string, string> = { announced: "Angekündigt", open: "Angekündigt", received: "Eingegangen", cancelled: "Verworfen" };
export const CLAIM: Record<string, string> = { open: "Angemeldet", received: "Ware eingegangen", sent: "Zurückgesendet", decided: "Entschieden", done: "Erledigt", cancelled: "Zurückgezogen" };
export const RECEIVED: Record<string, string> = { received: "Zu prüfen", review: "In Klärung", approved: "Freigegeben", rejected: "Zurückgewiesen", cancelled: "Verworfen" };
export const SERIAL: Record<string, string> = { in_stock: "Am Lager", delivered: "Ausgeliefert", installed: "Verbaut", scrapped: "Verschrottet", lost: "Verloren", returned_supplier: "Beim Lieferanten", new: "Neu", consumed: "Verbraucht", voided: "Rückgängig" };
/** „3 Tage 4 Std“, darunter „4:20 Std“ */
export const span = (ms: number): string => { const m = Math.round(Math.abs(ms) / 60_000), d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60); return d ? `${d} ${d === 1 ? "Tag" : "Tage"}${h ? ` ${h} Std` : ""}` : `${minutes(m)} Std`; };
export const SOURCE: Record<string, string> = { staff: "Im Haus erfasst", portal: "Kundenportal", email: "E-Mail", monitoring: "Überwachung", phone: "Telefon" };
export const LEVEL: Record<string, string> = { "1": "Hoch", "2": "Mittel", "3": "Niedrig" };
export const TIME_STATE: Record<string, string> = { running: "Läuft", paused: "Pause", recorded: "Zu prüfen", released: "Freigegeben", rejected: "Abgelehnt" };
