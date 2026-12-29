import Localization from "./localization";
import { hasText, lookup, t } from "./i18n";

export type Tone = "success" | "warning" | "error" | "info" | "none";
type Text = string | null | undefined;
const lang = () => Localization.getLanguage();
const cache = new Map<string, unknown>();
/** Intl-Objekte sind teuer; je Sprache und Einstellung genügt eines. */
function intl<T>(make: new (locale: string, options: object) => T, options: object): T {
  const key = `${make.name} ${lang()} ${JSON.stringify(options)}`;
  if (!cache.has(key)) cache.set(key, new make(lang(), options));
  return cache.get(key) as T;
}
const date = (options: Intl.DateTimeFormatOptions) => intl(Intl.DateTimeFormat, options);

// ── Zeit ──
export const dateTime = (value: Text) => (value ? date({ dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : "–");
/** Kalendertag YYYY-MM-DD in der Sprache der Oberfläche */
export const day = (value: Text) => (value ? date({ dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`)) : "–");
export const month = (value: Text) => (value ? date({ month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${value}-01T00:00:00Z`)) : "");
const berlin = (value: string) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat(lang(), { timeZone: "Europe/Berlin", weekday: "short", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(value)).map((p) => [p.type, p.value])) as Record<string, string>;
  return { day: `${parts.weekday!.replace(".", "")}, ${parts.day}.${parts.month}.${parts.year}`, time: `${parts.hour}:${parts.minute}` };
};
/** Termine immer in Berliner Ortszeit, auch wenn das Gerät in einer anderen Zeitzone steht */
export const dayTime = (value: Text) => { if (!value) return "–"; const b = berlin(value); return `${b.day} ${b.time}`; };
export function span(from: Text, to: Text): string {
  if (!from || !to) return "–";
  const a = berlin(from), b = berlin(to);
  return `${a.day} ${a.time} – ${a.day === b.day ? b.time : `${b.day} ${b.time}`}`;
}
const STEPS: [Intl.RelativeTimeFormatUnit, number][] = [["second", 60], ["minute", 60], ["hour", 24], ["day", 7], ["week", 4.345], ["month", 12], ["year", Infinity]];
export function relative(value: string): string {
  let amount = (Date.parse(value) - Date.now()) / 1000;
  for (const [unit, size] of STEPS) {
    if (Math.abs(Math.round(amount)) < size) return intl(Intl.RelativeTimeFormat, { numeric: "auto", style: "short" }).format(Math.round(amount), unit);
    amount /= size;
  }
  return "";
}
export const period = (from: Text, to: Text) => (from ? (to && to !== from ? `${day(from)} – ${day(to)}` : day(from)) : "");
/** Minuten als "4:30 Std." */
export function hours(value: Text): string {
  if (value === null || value === undefined) return "–";
  const minutes = Math.round(Number(value)), abs = Math.abs(minutes);
  return t("por.hours", [`${minutes < 0 ? "-" : ""}${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, "0")}`]);
}

/** Dauer mit höchstens zwei Einheiten: „1 Std. 35 Min.“, mindestens eine Minute */
export function lasting(minutes: number): string {
  const all = Math.max(1, Math.round(minutes)), parts = [[Math.floor(all / 1440), "day"], [Math.floor(all / 60) % 24, "hour"], [all % 60, "minute"]] as const;
  return parts.filter(([n]) => n > 0).slice(0, 2).map(([n, unit]) => intl(Intl.NumberFormat, { style: "unit", unit, unitDisplay: "short" }).format(n)).join(" ");
}

// ── Zahlen ──
const zero = (value: Text) => !value || /^-?0*(\.0*)?$/.test(value);
/** Beträge bleiben von der Datenbank bis zur Ausgabe Zeichenketten: Intl stellt die Zeichenkette dar, ohne sie in eine Gleitkommazahl zu wandeln. */
const number = (value: string, max: number, min = 0) => intl(Intl.NumberFormat, { minimumFractionDigits: min, maximumFractionDigits: max }).format(value as Intl.StringNumericLiteral);
export const decimal = (value: Text) => (value ? number(value, 3) : "");
export const money = (value: Text) => (value === null || value === undefined ? "–" : `${number(value, 2, 2)}\u00a0€`);
export const negativeMoney = (value: Text) => (zero(value) ? money(value) : money(`-${value}`));
export const quantity = (value: Text, unit?: Text) => (value ? [number(value, 3), unit].filter(Boolean).join("\u00a0") : "");
export const percent = (value: Text) => (value ? `${number(value, 2)}\u00a0%` : "");
/** Betrag oder Zeit, je nachdem, worin ein Vertragskonto geführt wird */
export const amount = (value: Text, unit: Text) => (unit === "time" ? hours(value) : money(value));
export const signed = (value: Text, unit: Text) => `${zero(value) || value!.startsWith("-") ? "" : "+"}${amount(value, unit)}`;
/** "2 Stück × 98,00 €, 5 % Rabatt" */
export const calculation = (count: Text, unit: Text, price: Text, discount: Text) => (!count ? "" : [
  price ? `${quantity(count, unit)} × ${number(price, 4, 2)}\u00a0€` : quantity(count, unit), !zero(discount) && t("por.discountOf", [number(discount!, 2)]),
].filter(Boolean).join(", "));
export const taxLabel = (rate: Text, base: Text) => t("por.taxOf", [number(rate ?? "0", 2), money(base)]);
/** Preis und Hinweis im Katalog */
export const price = (value: Text, note: Text) => [value ? money(value) : "", note].filter(Boolean).join(" ") || t("por.priceOnRequest");
export function size(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return "";
  const at = bytes < 1000 ? 0 : bytes < 1e6 ? 1 : bytes < 1e9 ? 2 : 3;
  return `${number(String(bytes / 1000 ** at), 1)} ${["Byte", "KB", "MB", "GB"][at]!}`;
}

// ── Texte ──
export const address = (street: Text, postalCode: Text, city: Text, country: Text) =>
  [street, [postalCode, city].filter(Boolean).join(" "), country === "DE" ? "" : country].filter(Boolean).join(", ");
export const iban = (value: Text) => (value ?? "").replace(/(.{4})(?=.)/g, "$1 ");
export const duration = (days: number | null) => (days ? t(days === 1 ? "por.oneDay" : "por.days", [days]) : "");
export const interval = (months: number | null) => (months ? (hasText(`por.interval.${months}`) ? t(`por.interval.${months}`) : t("por.interval.n", [months])) : "");
export const roles = (keys: string[] | null, names?: Record<string, string> | null) => (keys ?? []).map((k) => names?.[k] ?? lookup("role.", k)).join(", ");

// ── Zustände: Text und Farbe ──
type Status = { text: string; tone: Tone };
const tone = (map: Record<string, Tone>, value: Text, other: Tone = "none"): Tone => map[value ?? ""] ?? other;
/** Status in Worten, die sagen, wer am Zug ist */
export const ticketStatus = (status: string, waitReason: Text): Status => {
  const mine = status === "waiting" && waitReason === "customer";
  return { text: lookup("por.status.", mine ? "waiting_customer" : status), tone: mine ? "warning" : tone({ approval: "warning", resolved: "warning", in_progress: "info", closed: "success" }, status) };
};
/** Stand eines Termins aus Sicht des Kunden */
export const appointment = (status: string, customerState: string, endsAt: Text): Status => (status !== "planned" ? { text: lookup("por.appointment.", status), tone: "none" } : {
  text: lookup("por.appointment.", customerState === "open" && endsAt && Date.parse(endsAt) < Date.now() ? "past" : customerState), tone: tone({ confirmed: "success", proposed: "info" }, customerState, "warning"),
});
export const repairStatus = (status: string): Status => ({ text: lookup("por.repairStatus.", status), tone: tone({ waiting_approval: "warning", ready: "success", handed_over: "success", closed: "success", cancelled: "none" }, status, "info") });
export const projectStatus = (status: string): Status => ({ text: lookup("por.prj.status.", status), tone: tone({ completed: "success", on_hold: "warning" }, status, "info") });
export const quoteStatus = (status: string, decidable: boolean | null): Status => ({ text: lookup("por.quoteStatus.", status === "sent" && decidable ? "decide" : status), tone: tone({ sent: "warning", accepted: "success" }, status) });
export const payState = (state: string): Status => ({ text: lookup("por.payState.", state), tone: tone({ open: "warning", partial: "warning", overdue: "error", settled: "success", credit: "info" }, state) });
export const contractStatus = (status: string): Status => ({ text: lookup("por.contractStatus.", status), tone: tone({ active: "success", paused: "warning", terminated: "warning" }, status) });
/** Eingabe YYYY-MM-DDTHH:mm in Berliner Ortszeit als Zeitpunkt; passend zur Ausgabe von span */
export function fromBerlin(local: string): Date {
  const wall = Date.parse(`${local}:00Z`);
  const offset = (at: number) => Date.parse(`${new Date(at).toLocaleString("sv-SE", { timeZone: "Europe/Berlin" }).replace(" ", "T")}Z`) - at;
  return new Date(wall - offset(wall - offset(wall)));
}

type Notice = Record<string, string> | null | undefined;
/** Text einer Benachrichtigung aus Kundensicht */
export function notice(event: string, data: Notice, createdAt: Text): string {
  if (!data) return "";
  const words = event === "security" ? t(`comm.notice.security.${data.kind}`, [data.detail ?? ""])
    : event === "visit" || event === "repair_update" ? t(`comm.notice.${event}.${data.kind}`, [event === "visit" ? span(data.startsAt, data.endsAt) : ""])
    : t(event === "ticket_created" ? "comm.notice.ticket_created_own" : `comm.notice.${event}`, [data.actor ?? "", data.status ? lookup("por.status.", data.status) : event === "itsm_status" ? lookup("por.status.service.", data.state) : data.file ?? ""]);
  return [words, createdAt && relative(createdAt)].filter(Boolean).join(" · ");
}
export const noticeTitle = (data: Notice) => [data?.number, data?.title].filter(Boolean).join(" · ");
