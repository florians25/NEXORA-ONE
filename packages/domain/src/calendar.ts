/** Geschäftszeiten in fachlicher Zeitzone. Alle Ergebnisse sind Zeitpunkte (ms seit Epoche) und damit eindeutig in UTC. */

/** Wochentag 1 (Montag) bis 7 (Sonntag) → Zeitfenster "HH:MM" bis "HH:MM"; "24:00" bedeutet Mitternacht am Tagesende. */
export type WeeklyHours = Record<string, [from: string, to: string][]>;

export interface BusinessCalendar {
  hours: WeeklyHours;
  timeZone: string;
  /** Bundesland für gesetzliche Feiertage; null = nur bundesweite */
  state: string | null;
  observeHolidays: boolean;
  /** zusätzliche freie Tage, YYYY-MM-DD */
  closedDays: readonly string[];
}

const DAY = 86_400_000;
const iso = (utcMidnight: number) => new Date(utcMidnight).toISOString().slice(0, 10);

/** Ostersonntag nach der gregorianischen Osterformel (Meeus/Jones/Butcher). */
function easter(year: number): number {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return Date.UTC(year, Math.floor(n / 31) - 1, (n % 31) + 1);
}

const cache = new Map<string, Set<string>>();

/**
 * Gesetzliche Feiertage mit landesweiter Geltung. Nur örtlich geltende Feiertage (z. B. Mariä Himmelfahrt in Teilen
 * Bayerns, Fronleichnam in Teilen Sachsens und Thüringens) gehören in die zusätzlichen freien Tage.
 */
export function publicHolidays(year: number, state: string | null): Set<string> {
  const key = `${year}${state}`;
  const known = cache.get(key);
  if (known) return known;
  const sunday = easter(year);
  const days = new Set<string>(["01-01", "05-01", "10-03", "12-25", "12-26"].map((d) => `${year}-${d}`));
  for (const offset of [-2, 1, 39, 50]) days.add(iso(sunday + offset * DAY)); // Karfreitag, Ostermontag, Himmelfahrt, Pfingstmontag
  const add = (day: string, states: string, since = 0) => {
    if (state && year >= since && states.split(" ").includes(state.slice(3))) days.add(day);
  };
  add(`${year}-01-06`, "BW BY ST");
  add(`${year}-03-08`, "BE", 2019);
  add(`${year}-03-08`, "MV", 2023);
  add(iso(sunday), "BB");
  add(iso(sunday + 49 * DAY), "BB");
  add(iso(sunday + 60 * DAY), "BW BY HE NW RP SL");
  add(`${year}-08-15`, "SL");
  add(`${year}-09-20`, "TH", 2019);
  add(`${year}-10-31`, "BB MV SN ST TH");
  add(`${year}-10-31`, "HB HH NI SH", 2018);
  add(`${year}-11-01`, "BW BY NW RP SL");
  // Buß- und Bettag: Mittwoch vor dem 23. November
  const nov22 = Date.UTC(year, 10, 22);
  add(iso(nov22 - ((new Date(nov22).getUTCDay() + 4) % 7) * DAY), "SN");
  if (year === 2025) add("2025-05-08", "BE");
  if (year === 2028) add("2028-06-17", "BE");
  cache.set(key, days);
  return days;
}

const formats = new Map<string, Intl.DateTimeFormat>();
const offsets = new Map<string, number>(), QUARTER = 900_000;
/** Ortszeit eines Zeitpunkts, als wäre sie UTC. Der Versatz ist je Viertelstunde fest und wird gemerkt: Intl ist für lange Auswertungen zu langsam. */
export function localMs(at: number, timeZone: string): number {
  const slot = Math.floor(at / QUARTER), key = `${timeZone}/${slot}`;
  let offset = offsets.get(key);
  if (offset === undefined) {
    if (offsets.size > 50_000) offsets.clear();
    offsets.set(key, offset = readLocal(slot * QUARTER, timeZone) - slot * QUARTER);
  }
  return at + offset;
}
function readLocal(at: number, timeZone: string): number {
  let format = formats.get(timeZone);
  if (!format)
    formats.set(timeZone, format = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
    }));
  const p = Object.fromEntries(format.formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
}
/** Zeitpunkt zu einer Ortszeit. In der Umstellungslücke im Frühjahr gilt die Zeit nach dem Sprung. */
export function toInstant(local: number, timeZone: string): number {
  const offset = (at: number) => localMs(at, timeZone) - at;
  const first = local - offset(local);
  const second = local - offset(first);
  return localMs(second, timeZone) === local ? second : Math.max(first, second);
}

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/** Geöffnete Zeitspannen ab dem Tag von `from`, aufsteigend. */
export function* openSpans(from: number, cal: BusinessCalendar): Generator<[number, number]> {
  const closed = new Set(cal.closedDays);
  const firstDay = Math.floor(localMs(from, cal.timeZone) / DAY) * DAY;
  for (let i = 0; i < 3700; i++) {
    const day = firstDay + i * DAY;
    const date = new Date(day);
    const key = iso(day);
    if (closed.has(key) || (cal.observeHolidays && publicHolidays(date.getUTCFullYear(), cal.state).has(key))) continue;
    for (const [open, close] of cal.hours[String(date.getUTCDay() || 7)] ?? [])
      yield [toInstant(day + minutes(open) * 60_000, cal.timeZone), toInstant(day + minutes(close) * 60_000, cal.timeZone)];
  }
}

/** Zeitpunkt, an dem ab `from` genau `ms` Geschäftszeit vergangen sind. */
export function addBusinessTime(from: number, ms: number, cal: BusinessCalendar): number {
  let rest = ms;
  for (const [open, close] of openSpans(from, cal)) {
    const start = Math.max(open, from);
    if (close <= start) continue;
    if (close - start >= rest) return start + rest;
    rest -= close - start;
  }
  throw new Error("Geschäftszeiten enthalten keine ausreichende Öffnung");
}

/** Geschäftszeit zwischen zwei Zeitpunkten in Millisekunden. */
export function businessTimeBetween(from: number, to: number, cal: BusinessCalendar): number {
  let sum = 0;
  if (to > from)
    for (const [open, close] of openSpans(from, cal)) {
      if (open >= to) break;
      sum += Math.max(0, Math.min(close, to) - Math.max(open, from));
    }
  return sum;
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Fenster je Tag aufsteigend und überschneidungsfrei, mindestens ein Fenster in der Woche. */
export function isValidWeeklyHours(hours: unknown): hours is WeeklyHours {
  if (typeof hours !== "object" || hours === null || Array.isArray(hours)) return false;
  let count = 0;
  for (const [day, windows] of Object.entries(hours)) {
    if (!/^[1-7]$/.test(day) || !Array.isArray(windows) || windows.length > 6) return false;
    let last = -1;
    for (const w of windows as unknown[]) {
      if (!Array.isArray(w) || w.length !== 2 || !TIME.test(String(w[0])) || !(TIME.test(String(w[1])) || w[1] === "24:00")) return false;
      const [open, close] = [minutes(w[0] as string), minutes(w[1] as string)];
      if (open < last || close <= open) return false;
      last = close;
      count++;
    }
  }
  return count > 0;
}
