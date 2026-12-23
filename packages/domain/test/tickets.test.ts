import { describe, expect, test } from "vitest";
import { addBusinessTime, allowedTransitions, businessTimeBetween, isValidWeeklyHours, priorityOf, publicHolidays, validateStatusChange, type BusinessCalendar } from "../src/index.ts";

const H = 3_600_000;
const week = Object.fromEntries([1, 2, 3, 4, 5].map((d) => [d, [["08:00", "17:00"]]])) as BusinessCalendar["hours"];
const cal = (more: Partial<BusinessCalendar> = {}): BusinessCalendar => ({ hours: week, timeZone: "Europe/Berlin", state: "DE-HH", observeHolidays: true, closedDays: [], ...more });
const add = (from: string, hours: number, c = cal()) => new Date(addBusinessTime(Date.parse(from), hours * H, c)).toISOString().replace(":00.000Z", "Z");

describe("Geschäftszeit", () => {
  test("innerhalb des Tages, über Nacht und übers Wochenende", () => {
    expect(add("2026-07-06T09:00+02:00", 4)).toBe("2026-07-06T11:00Z");
    expect(add("2026-07-06T16:00+02:00", 2)).toBe("2026-07-07T07:00Z");
    expect(add("2026-07-10T16:30+02:00", 1)).toBe("2026-07-13T06:30Z");
    expect(add("2026-07-11T12:00+02:00", 1)).toBe("2026-07-13T07:00Z"); // Meldung am Samstag
    expect(add("2026-07-06T08:00+02:00", 9)).toBe("2026-07-06T15:00Z"); // endet genau bei Geschäftsschluss
  });
  test("Feiertage gelten je Bundesland, freie Tage zusätzlich", () => {
    // Fronleichnam, Donnerstag 04.06.2026: frei in Bayern, nicht in Hamburg
    expect(add("2026-06-03T16:00+02:00", 2, cal({ state: "DE-BY" }))).toBe("2026-06-05T07:00Z");
    expect(add("2026-06-03T16:00+02:00", 2)).toBe("2026-06-04T07:00Z");
    expect(add("2026-12-23T16:00+01:00", 2, cal({ closedDays: ["2026-12-24"] }))).toBe("2026-12-28T08:00Z");
    expect(add("2026-12-24T16:00+01:00", 2, cal({ observeHolidays: false }))).toBe("2026-12-25T08:00Z");
  });
  test("Zeitumstellung: Ortszeit bleibt maßgeblich, durchgehender Betrieb zählt echte Stunden", () => {
    expect(add("2026-03-27T16:00+01:00", 2)).toBe("2026-03-30T07:00Z"); // Montag 09:00 MESZ
    expect(add("2026-10-23T16:00+02:00", 2)).toBe("2026-10-26T08:00Z"); // Montag 09:00 MEZ
    const always = cal({ observeHolidays: false, hours: Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((d) => [d, [["00:00", "24:00"]]])) as BusinessCalendar["hours"] });
    expect(businessTimeBetween(Date.parse("2026-03-29T00:00+01:00"), Date.parse("2026-03-30T00:00+02:00"), always)).toBe(23 * H);
    expect(businessTimeBetween(Date.parse("2026-10-25T00:00+02:00"), Date.parse("2026-10-26T00:00+01:00"), always)).toBe(25 * H);
    expect(add("2026-10-25T01:00+02:00", 24, always)).toBe("2026-10-25T23:00Z");
  });
  test("Dauer und Frist passen zueinander, auch mit Mittagspause", () => {
    const lunch = cal({ hours: { 1: [["08:00", "12:00"], ["13:00", "17:00"]], 3: [["10:00", "14:30"]] } });
    for (const from of ["2026-07-06T07:13+02:00", "2026-07-06T12:30+02:00", "2026-07-08T14:29+02:00"].map((x) => Date.parse(x)))
      for (const ms of [1, 17 * 60_000, 5 * H, 31 * H]) expect(businessTimeBetween(from, addBusinessTime(from, ms, lunch), lunch)).toBe(ms);
    expect(businessTimeBetween(5, 4, lunch)).toBe(0);
  });
  test("gesetzliche Feiertage", () => {
    expect([...publicHolidays(2026, null)].sort()).toEqual(["2026-01-01", "2026-04-03", "2026-04-06", "2026-05-01", "2026-05-14", "2026-05-25", "2026-10-03", "2026-12-25", "2026-12-26"]);
    expect(publicHolidays(2027, "DE-SN").has("2027-11-17")).toBe(true);
    expect(publicHolidays(2026, "DE-SN").has("2026-11-18")).toBe(true);
    expect(publicHolidays(2027, "DE-BE").has("2027-03-08")).toBe(true);
    expect(publicHolidays(2027, "DE-HH").has("2027-03-08")).toBe(false);
    expect(publicHolidays(2027, "DE-HH").has("2027-10-31")).toBe(true);
    expect(publicHolidays(2025, "DE-BE").has("2025-05-08")).toBe(true);
  });
  test("Wochenzeiten werden geprüft", () => {
    expect(isValidWeeklyHours(week)).toBe(true);
    for (const bad of [{}, { 8: [["08:00", "17:00"]] }, { 1: [["17:00", "08:00"]] }, { 1: [["08:00", "12:00"], ["11:00", "17:00"]] }, { 1: [["8", "17:00"]] }, { 1: [] }, null, []])
      expect(isValidWeeklyHours(bad)).toBe(false);
  });
});

describe("Tickets", () => {
  const staff = { external: false, permissions: new Set(["ticket.create", "ticket.write"]) };
  const customer = { external: true, permissions: new Set(["ticket.create"]) };
  test("Priorität aus Auswirkung und Dringlichkeit", () => {
    expect([1, 2, 3].map((i) => [1, 2, 3].map((u) => priorityOf(i, u)))).toEqual([[1, 2, 3], [2, 3, 4], [3, 4, 4]]);
  });
  test("Statusübergänge nach Art, Rolle und Recht", () => {
    expect(allowedTransitions("incident", "new", staff)).toEqual(["in_progress", "waiting", "cancelled"]);
    expect(allowedTransitions("request", "new", staff)).toContain("approval");
    expect(allowedTransitions("request", "approval", staff)).toEqual(["cancelled"]);
    expect(allowedTransitions("request", "approval", { external: true, permissions: new Set(["ticket.create", "ticket.approve"]) })).toEqual(["in_progress", "rejected"]);
    expect(allowedTransitions("request", "approval", customer)).toEqual([]);
    expect(allowedTransitions("incident", "in_progress", customer)).toEqual([]);
    expect(allowedTransitions("incident", "resolved", customer)).toEqual(["in_progress", "closed"]);
    expect(allowedTransitions("incident", "closed", staff)).toEqual([]);
    expect(allowedTransitions("incident", "new", { external: false, permissions: new Set(["ticket.create"]) })).toEqual([]);
  });
  test("Pflichtangaben je Wechsel", () => {
    expect(validateStatusChange("in_progress", { status: "waiting" })).toEqual([{ field: "waitReason", code: "REQUIRED" }]);
    expect(validateStatusChange("in_progress", { status: "resolved", resolution: " " })).toEqual([{ field: "resolution", code: "REQUIRED" }]);
    expect(validateStatusChange("resolved", { status: "in_progress" })).toEqual([{ field: "note", code: "REQUIRED" }]);
    expect(validateStatusChange("new", { status: "in_progress" })).toEqual([]);
  });
});
