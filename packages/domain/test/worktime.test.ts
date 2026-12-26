import { describe, expect, test } from "vitest";
import { averageHint, breakMinutes, lacksBreak, monthDays, ruleOn, targetMinutes, workMinutes, worktimeHints, type WorktimeRule, type WorktimeShift } from "../src/worktime.ts";
import { addDays, localDay } from "../src/time.ts";
import { publicHolidays, toInstant } from "../src/calendar.ts";

const zone = "Europe/Berlin", place = { timeZone: zone, state: "DE-HH" };
const rule: WorktimeRule = { validFrom: "1994-07-01", source: "Test", breakAfter: 360, breakMinutes: 30, longBreakAfter: 540, longBreakMinutes: 45, breakPart: 15, maxStretch: 360, dayNormal: 480, dayMax: 600, weekMax: null, averageWeeks: 24, restMinutes: 660 };
const at = (day: string, time: string) => toInstant(Date.parse(`${day}T${time}:00Z`), zone);
/** "08:00-16:30" mit Pausen "12:00-12:30"; ein Ende vor dem Beginn liegt am Folgetag */
function shift(day: string, span: string, ...breaks: string[]): WorktimeShift {
  const pair = (s: string) => { const [a, b] = s.split("-") as [string, string]; const from = at(day, a); return [from, b > a ? at(day, b) : at(addDays(day, 1), b)] as const; };
  const [from, to] = pair(span);
  return { day: localDay(from, zone), from, to, breaks: breaks.map(pair) };
}
const hints = (...s: WorktimeShift[]) => [...worktimeHints(s, [rule], place).values()].at(-1)!;
const codes = (...s: WorktimeShift[]) => hints(...s).map((h) => h.code);
const TUE = "2026-12-01", WED = "2026-12-02";

describe("Pausen (§ 4 ArbZG)", () => {
  test("bis 6 Stunden keine Pause, darüber 30 Minuten, über 9 Stunden 45 Minuten", () => {
    expect(codes(shift(TUE, "08:00-14:00"))).toEqual([]);
    expect(hints(shift(TUE, "08:00-14:01"))).toEqual([{ code: "BREAK_SHORT", minutes: 0, limit: 30 }]);
    expect(codes(shift(TUE, "08:00-16:30", "12:00-12:30"))).toEqual([]);
    expect(codes(shift(TUE, "08:00-17:30", "12:00-12:30"))).toEqual(["DAY_OVER"]); // genau 9 Stunden
    expect(hints(shift(TUE, "08:00-17:31", "12:00-12:30"))[0]).toEqual({ code: "BREAK_SHORT", minutes: 30, limit: 45 });
    expect(codes(shift(TUE, "08:00-17:46", "10:00-10:15", "12:00-12:30"))).toEqual(["DAY_OVER"]);
  });
  test("nur Abschnitte ab 15 Minuten zählen; abgezogen wird, was erfasst ist", () => {
    const short = shift(TUE, "08:00-16:00", "10:00-10:14", "12:00-12:15");
    expect(hints(short)).toEqual([{ code: "BREAK_SHORT", minutes: 15, limit: 30 }]);
    expect([breakMinutes(short), workMinutes(short)]).toEqual([29, 451]);
    expect(codes(shift(TUE, "08:00-16:00", "10:00-10:15", "12:00-12:15"))).toEqual([]);
  });
  test("nie länger als 6 Stunden am Stück", () => {
    expect(hints(shift(TUE, "07:00-15:00", "13:30-14:00"))).toEqual([{ code: "BREAK_LATE", minutes: 390, limit: 360 }]);
    expect(codes(shift(TUE, "07:00-15:00", "13:00-13:30"))).toEqual([]);
  });
  test("die Lücke zwischen zwei Schichten eines Tages ist Pause, keine zu kurze Ruhezeit", () =>
    expect(codes(shift(TUE, "08:00-12:00"), shift(TUE, "12:45-16:45"))).toEqual([]));
});

test("Höchstzeit (§ 3): über 8 und über 10 Stunden, auch aus zwei Schichten", () => {
  expect(hints(shift(TUE, "08:00-17:01", "12:00-13:00"))).toEqual([{ code: "DAY_OVER", minutes: 481, limit: 480 }]);
  expect(codes(shift(TUE, "08:00-19:00", "12:00-13:00"))).toEqual(["DAY_OVER"]);
  expect(codes(shift(TUE, "06:00-12:00"), shift(TUE, "13:00-17:01"))).toEqual(["DAY_MAX"]);
});

test("Ruhezeit (§ 5): elf Stunden bis zur nächsten Schicht, auch nach einer Nachtschicht", () => {
  expect(codes(shift(TUE, "16:00-21:00"), shift(WED, "08:00-12:00"))).toEqual([]);
  expect(hints(shift(TUE, "16:00-21:01"), shift(WED, "08:00-12:00"))).toEqual([{ code: "REST_SHORT", minutes: 659, limit: 660 }]);
  expect(codes(shift(TUE, "22:00-04:00"), shift(WED, "14:00-18:00"))).toEqual(["REST_SHORT"]);
});

test("Sonn- und Feiertag (§ 9), auch nur ein Teil der Schicht; Feiertage nach Bundesland", () => {
  expect(codes(shift("2026-12-05", "20:00-23:59"))).toEqual([]);
  expect(codes(shift("2026-12-05", "20:00-00:30"))).toEqual(["SUNDAY"]);
  expect(codes(shift("2026-10-31", "09:00-12:00"))).toEqual(["HOLIDAY"]);
  expect([...worktimeHints([shift("2026-10-31", "09:00-12:00")], [rule], { ...place, state: "DE-BY" }).values()]).toEqual([[]]);
  expect(codes(shift("2026-12-24", "22:00-01:00"))).toEqual(["HOLIDAY"]);
});

test("Zeitumstellung: Die Nacht hat eine Stunde mehr oder weniger, die Ruhezeit ebenso", () => {
  const autumn = shift("2026-10-24", "22:00-06:00"), spring = shift("2026-03-28", "22:00-06:00");
  expect([workMinutes(autumn), workMinutes(spring)]).toEqual([540, 420]);
  // 20 bis 7 Uhr sind im Frühjahr nur zehn Stunden Ruhe
  expect(hints(shift("2026-03-28", "14:00-20:00"), shift("2026-03-29", "07:00-10:00"))).toContainEqual({ code: "REST_SHORT", minutes: 600, limit: 660 });
});

describe("Grenzwerte mit Gültigkeit", () => {
  const reform: WorktimeRule = { ...rule, validFrom: "2030-01-01", dayNormal: null, dayMax: null, weekMax: 2880 };
  test("es gilt die Fassung des Tages; Wochengrenze statt Tagesgrenze", () => {
    expect(ruleOn([rule, reform], "2029-12-31")).toBe(rule);
    expect(ruleOn([rule, reform], "2030-01-01")).toBe(reform);
    expect(ruleOn([rule], "1990-01-01")).toBeUndefined();
    const week = Array.from({ length: 5 }, (_, i) => shift(addDays("2030-03-04", i), "07:00-18:00", "12:00-13:00"));
    const all = [...worktimeHints(week, [rule, reform], place).values()].map((h) => h.map((x) => x.code));
    expect(all).toEqual([[], [], [], [], ["WEEK_MAX"]]);
  });
});

describe("Ausgleich im Schnitt über 24 Wochen", () => {
  const until = "2026-06-30", from = addDays(until, 1 - 168);
  const weekday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay();
  const days = Array.from({ length: 168 }, (_, i) => addDays(from, i)).filter((d) => weekday(d) !== 0 && !publicHolidays(2026, "DE-HH").has(d));
  const check = (list: WorktimeShift[], first = from, away = (_: string) => 0) => averageHint(list, until, first, [rule], "DE-HH", away);
  test("Samstag gleicht aus; Abwesenheit gleicht nicht aus", () => {
    const nine = days.filter((d) => weekday(d) !== 6).map((d) => shift(d, "08:00-18:00", "12:00-13:00"));
    expect(check(nine)).toBeNull();
    const all = days.map((d) => shift(d, "08:00-17:30", "12:00-13:00"));
    expect(check(all)).toEqual({ code: "AVERAGE_OVER", minutes: 510, limit: 480 });
    const half = all.slice(0, 60), worked = new Set(half.map((s) => s.day));
    expect(check(half)).toBeNull();
    expect(check(half, from, (d) => (worked.has(d) ? 0 : 1))).toMatchObject({ minutes: 510 });
  });
  test("ohne vollen Zeitraum keine Aussage", () => expect(check(days.map((d) => shift(d, "08:00-20:00")), addDays(from, 1))).toBeNull());
});

test("Soll laut Arbeitszeitmodell: Lücke ist Pause, sonst zählt die eingeplante", () => {
  const plain = { 1: [["08:00", "17:00"]], 5: [["08:00", "12:00"]] } as Record<string, [string, string][]>, split = { 1: [["08:00", "12:00"], ["13:00", "17:00"]] } as Record<string, [string, string][]>;
  expect([targetMinutes("2026-12-07", plain, 0), targetMinutes("2026-12-07", plain, 60), targetMinutes("2026-12-11", plain, 60), targetMinutes("2026-12-12", plain, 60), targetMinutes("2026-12-07", split, 60)]).toEqual([540, 480, 240, 0, 480]);
  expect([lacksBreak(plain), lacksBreak(split)]).toEqual([true, false]);
  expect([monthDays("2028-02").length, monthDays("2026-12").at(-1)]).toEqual([29, "2026-12-31"]);
});
