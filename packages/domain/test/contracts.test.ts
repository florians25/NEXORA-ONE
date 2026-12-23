import { describe, expect, test } from "vitest";
import {
  addMonths, chargesFor, consumerHints, contractTerm, costPlus, decideCoverage, expiring, isDue, marginPercent, monthlyValue, periodsUntil, pickRate, priceMinutes, splitQuota, sumOf, surchargeMinutes,
  validateContract, type CoverageRule, type HourlyRate, type Period, type PriceVersion, type SurchargeRule, type TermRule,
} from "../src/index.ts";

const v = (validFrom: string, unitPrice: string, quantity = "1", more: Partial<PriceVersion> = {}): PriceVersion => ({ validFrom, unitPrice, quantity, ...more });
const months = (start: string, until: string, end: string | null = null, intervalMonths = 1, alignment: "calendar" | "start" = "calendar") => periodsUntil({ start, end, intervalMonths, alignment }, until);
const amounts = (p: Period, versions: PriceVersion[], rule: "daily" | "thirtieth" | "full" | "free" = "daily", pauses: { from: string; to: string | null }[] = []) => chargesFor(p, versions, rule, pauses).map((s) => s.amount);

describe("Perioden", () => {
  test("Monatsverschiebung behält den Ursprungstag über kurze Monate", () => {
    expect([1, 2, 13, -2].map((n) => addMonths("2027-12-31", n))).toEqual(["2028-01-31", "2028-02-29", "2029-01-31", "2027-10-31"]);
    expect(addMonths("2028-02-29", 1, 31)).toBe("2028-03-31");
  });
  test("Jahr mit zwölf Perioden, lückenlos", () => {
    const list = months("2027-01-01", "2027-12-31");
    expect(list).toHaveLength(12);
    expect(list.at(1)).toEqual({ key: "2027-02-01", fullFrom: "2027-02-01", fullTo: "2027-02-28", from: "2027-02-01", to: "2027-02-28" });
    expect(list.at(-1)!.to).toBe("2027-12-31");
  });
  test("Beginn am 15.: Kalenderausrichtung beginnt angebrochen, Vertragsausrichtung mit voller Periode", () => {
    expect(months("2027-01-15", "2027-02-01").map((p) => [p.key, p.from, p.to])).toEqual([["2027-01-01", "2027-01-15", "2027-01-31"], ["2027-02-01", "2027-02-01", "2027-02-28"]]);
    expect(months("2027-01-15", "2027-02-20", null, 1, "start").map((p) => [p.from, p.to])).toEqual([["2027-01-15", "2027-02-14"], ["2027-02-15", "2027-03-14"]]);
  });
  test("Beginn am Monatsletzten bleibt lückenlos, auch im Schaltjahr", () => {
    expect(months("2028-01-31", "2028-04-30", null, 1, "start").map((p) => [p.from, p.to])).toEqual([["2028-01-31", "2028-02-28"], ["2028-02-29", "2028-03-30"], ["2028-03-31", "2028-04-29"], ["2028-04-30", "2028-05-30"]]);
  });
  test("Quartale und Jahre folgen dem Kalender, freie Rhythmen dem ersten Monat", () => {
    expect(months("2027-02-10", "2027-04-01", null, 3).map((p) => p.key)).toEqual(["2027-01-01", "2027-04-01"]);
    expect(months("2027-02-10", "2028-01-01", null, 12).map((p) => p.key)).toEqual(["2027-01-01", "2028-01-01"]);
    expect(months("2027-02-10", "2027-08-01", null, 5).map((p) => p.key)).toEqual(["2027-02-01", "2027-07-01"]);
  });
  test("Vorzeitiges Ende kürzt die letzte Periode, der Schlüssel bleibt; keine Periode danach", () => {
    const list = months("2027-01-01", "2027-12-31", "2027-03-10");
    expect(list.at(-1)).toMatchObject({ key: "2027-03-01", to: "2027-03-10", fullTo: "2027-03-31" });
    expect(list).toHaveLength(3);
  });
  test("Fälligkeit: im Voraus am ersten, nachträglich am letzten Tag", () => {
    const [p] = months("2027-01-01", "2027-01-01") as [Period];
    expect([isDue(p, "advance", "2027-01-01"), isDue(p, "arrears", "2027-01-30"), isDue(p, "arrears", "2027-01-31")]).toEqual([true, false, true]);
    expect(() => months("2027-01-01", "2027-01-01", null, 0)).toThrow(RangeError);
  });
});

describe("Anteilige Berechnung", () => {
  test("Beginn am 15. nach jeder Regel", () => {
    const [p] = months("2027-01-15", "2027-01-15") as [Period];
    expect(amounts(p, [v("2027-01-15", "100")])).toEqual(["54.84"]); // 17/31
    expect(amounts(p, [v("2027-01-15", "100")], "thirtieth")).toEqual(["53.33"]); // 16/30
    expect(amounts(p, [v("2027-01-15", "100")], "full")).toEqual(["100.00"]);
    expect(amounts(p, [v("2027-01-15", "100")], "free")).toEqual([]);
  });
  test("Schaltjahr: Februar mit 29 Tagen, Jahr mit 366", () => {
    const feb = (year: number) => months(`${year}-02-15`, `${year}-02-15`)[0]!;
    expect(amounts(feb(2028), [v("2028-02-15", "290")])).toEqual(["150.00"]);
    expect(amounts(feb(2027), [v("2027-02-15", "280")])).toEqual(["140.00"]);
    expect(chargesFor(months("2028-03-01", "2028-03-01", null, 12)[0]!, [v("2028-03-01", "366")], "daily")[0]).toMatchObject({ amount: "306.00", days: 306, totalDays: 366 });
    expect(amounts(feb(2028), [v("2028-02-15", "300")], "thirtieth")).toEqual(["160.00"]); // voller Februar zählt 30 Tage
  });
  test("Restcent fällt in den letzten Abschnitt, die Summe stimmt", () => {
    const [p] = months("2027-04-01", "2027-04-01") as [Period];
    const parts = amounts(p, [v("2027-04-01", "100"), v("2027-04-11", "100"), v("2027-04-21", "100")]);
    expect(parts).toEqual(["33.33", "33.34", "33.33"]);
    expect(sumOf(parts)).toBe("100.00");
    for (let day = 2; day <= 30; day++) expect(sumOf(amounts(p, [v("2027-04-01", "99.99"), v(`2027-04-${String(day).padStart(2, "0")}`, "99.99")]))).toBe("99.99");
  });
  test("Seat-Wechsel zum Stichtag teilt die Periode taggenau", () => {
    const [p] = months("2027-06-01", "2027-06-01") as [Period];
    const sections = chargesFor(p, [v("2027-06-01", "20", "10"), v("2027-06-16", "20", "15")], "daily");
    expect(sections).toMatchObject([{ from: "2027-06-01", to: "2027-06-15", quantity: "10", amount: "100.00", days: 15, whole: false }, { from: "2027-06-16", to: "2027-06-30", quantity: "15", amount: "150.00" }]);
    // Volle-Periode-Regel: die Änderung wirkt erst ab der nächsten Periode
    expect(amounts(p, [v("2027-06-01", "20", "10"), v("2027-06-16", "20", "15")], "full")).toEqual(["200.00"]);
  });
  test("Tarifwechsel mit Rabatt und Mindestmenge", () => {
    const [p] = months("2027-06-01", "2027-06-01") as [Period];
    expect(amounts(p, [v("2027-06-01", "10", "3", { minQuantity: "5" }), v("2027-06-16", "12", "8", { minQuantity: "5", discountPercent: "10" })])).toEqual(["25.00", "43.20"]);
    expect(chargesFor(p, [v("2027-06-01", "10", "3", { minQuantity: "5" })], "daily")).toMatchObject([{ quantity: "5", amount: "50.00", whole: true }]);
  });
  test("Vorzeitige Kündigung und Pause mindern anteilig", () => {
    const last = months("2027-01-01", "2027-12-31", "2027-03-10").at(-1)!;
    expect(amounts(last, [v("2027-01-01", "310")])).toEqual(["100.00"]);
    const [june] = months("2027-06-01", "2027-06-01") as [Period];
    expect(chargesFor(june, [v("2027-06-01", "300")], "daily", [{ from: "2027-06-11", to: "2027-06-20" }])).toMatchObject([{ from: "2027-06-01", to: "2027-06-10", amount: "100.00" }, { from: "2027-06-21", to: "2027-06-30", amount: "100.00" }]);
    expect(amounts(june, [v("2027-06-01", "300")], "full", [{ from: "2027-05-01", to: null }])).toEqual([]);
    expect(amounts(june, [v("2027-07-01", "300")])).toEqual([]);
  });
  test("Ist-Kosten mit Aufschlag, Kennzahlen", () => {
    expect(costPlus(["80", "12.50", "-10.00"], "25")).toBe("103.13");
    expect(monthlyValue(v("2027-01-01", "1200"), 12)).toBe("100.00");
    expect([marginPercent("100", "80"), marginPercent("0", "5")]).toEqual(["20.0", null]);
  });
});

describe("Laufzeit", () => {
  const rule: TermRule = { start: "2025-01-01", minTermMonths: 24, renewalMonths: 12, noticeCount: 3, noticeUnit: "month", noticeTo: "term_end", consumer: false };
  test("Verlängerung und Frist aus dem Vertragsbeginn", () => {
    expect(contractTerm(rule, "2026-05-01")).toEqual({ termEnd: "2026-12-31", noticeBy: "2026-09-30", earliestEnd: "2026-12-31", renewsOn: "2027-01-01" });
    expect(contractTerm(rule, "2026-10-01").earliestEnd).toBe("2027-12-31"); // Frist versäumt
    expect(contractTerm(rule, "2027-01-01")).toMatchObject({ termEnd: "2027-12-31", noticeBy: "2027-09-30" });
  });
  test("Ohne Verlängerung läuft der Vertrag unbefristet weiter; festes Ende geht vor", () => {
    expect(contractTerm({ ...rule, renewalMonths: 0, noticeTo: "month_end" }, "2027-02-10")).toEqual({ termEnd: null, noticeBy: null, earliestEnd: "2027-05-31", renewsOn: null });
    expect(contractTerm({ ...rule, end: "2026-06-30" }, "2026-01-01")).toMatchObject({ termEnd: "2026-06-30", renewsOn: null });
    expect(contractTerm({ ...rule, noticeUnit: "day", noticeCount: 30 }, "2026-01-01").noticeBy).toBe("2026-12-01");
  });
  test("Verbraucher ab März 2022: keine feste Verlängerung, höchstens ein Monat Frist; Hinweise statt stiller Anwendung", () => {
    const consumer = { ...rule, consumer: true };
    expect(contractTerm(consumer, "2026-05-01")).toMatchObject({ termEnd: "2026-12-31", noticeBy: "2026-11-30", renewsOn: null });
    expect(contractTerm(consumer, "2027-02-10")).toMatchObject({ termEnd: null, earliestEnd: "2027-03-10" });
    expect(consumerHints(consumer)).toEqual(["CONSUMER_BUTTON", "CONSUMER_RENEWAL", "CONSUMER_NOTICE"]);
    expect(consumerHints({ ...consumer, minTermMonths: 36, renewalMonths: 0, noticeCount: 1 })).toEqual(["CONSUMER_BUTTON", "CONSUMER_TERM"]);
    expect(consumerHints(rule)).toEqual([]);
    // Altvertrag vor dem Stichtag
    expect(contractTerm({ ...consumer, start: "2021-01-01" }, "2023-05-01")).toMatchObject({ termEnd: "2023-12-31", renewsOn: "2024-01-01" });
  });
  test("Eingaben", () => {
    const ok = { PartnerID: "x", Title: "T", StartDate: "2027-01-01", Kind: "support", NoticeUnit: "month", NoticeTo: "term_end", MinTermMonths: 12, RenewalMonths: 12, NoticeCount: 3 };
    expect(validateContract(ok)).toEqual([]);
    expect(validateContract({ ...ok, MinTermMonths: 0, EndDate: "2026-01-01", Kind: "x" }).map((i) => i.field)).toEqual(["Kind", "EndDate", "MinTermMonths"]);
  });
});

describe("Deckung und Kontingent", () => {
  const r = (contract: string, mode: "included" | "quota" | "excluded", activityTypeId: string | null, more: Partial<CoverageRule> = {}): CoverageRule =>
    ({ contractId: contract, contractNumber: contract, ruleId: contract + mode, activityTypeId, mode, accountId: null, devicesOnly: false, deviceIds: [], ...more });
  test("Gerät vor Leistungsart vor Art der Deckung", () => {
    expect(decideCoverage([], "a", [])).toEqual({ state: "uncovered", rule: null });
    expect(decideCoverage([r("1", "included", null), r("2", "quota", "a")], "a", []).rule!.contractId).toBe("2");
    expect(decideCoverage([r("1", "included", "a"), r("2", "quota", null, { deviceIds: ["d"] })], "a", ["d"]).rule!.contractId).toBe("2");
    expect(decideCoverage([r("2", "included", null), r("1", "quota", null)], "a", []).state).toBe("included");
  });
  test("Ausschluss einer Leistungsart und fremde Geräte", () => {
    expect(decideCoverage([r("1", "included", null), r("1", "excluded", "a")], "a", [])).toMatchObject({ state: "uncovered", rule: { mode: "excluded" } });
    expect(decideCoverage([r("1", "included", null, { devicesOnly: true, deviceIds: ["d"] })], "a", ["x"]).state).toBe("uncovered");
  });
  test("Mehrverbrauch nach Überziehungsregel", () => {
    expect(splitQuota("90", "60", "bill")).toEqual({ covered: "60.00", excess: "30.00" });
    expect(splitQuota("90", "60", "allow", "20")).toEqual({ covered: "80.00", excess: "10.00" });
    expect(splitQuota("90", "-5", "block")).toEqual({ covered: "0.00", excess: "90.00" });
  });
  test("Verfall nur mit Vertragsklausel", () => {
    expect([expiring("50", "expire", null, ""), expiring("50", "expire", null, "§ 4"), expiring("50", "limit", "20", "§ 4"), expiring("50", "keep", null, "§ 4"), expiring("-5", "expire", null, "§ 4")])
      .toEqual(["0.00", "50.00", "30.00", "0.00", "0.00"]);
  });
});

describe("Stundensätze und Zuschläge", () => {
  const rate = (id: string, more: Partial<HourlyRate>): HourlyRate => ({ id, price: "100", validFrom: "2026-01-01", validTo: null, contractId: null, partnerId: null, qualificationId: null, activityTypeId: null, ...more });
  const context = { day: "2027-05-05", contractId: "c", partnerId: "p", qualificationIds: ["q"], activityTypeId: "a" };
  test("Vorrang Vertrag, Kunde, Qualifikation, Leistungsart; Zeitraum entscheidet", () => {
    const all = [rate("allgemein", {}), rate("art", { activityTypeId: "a" }), rate("qual", { qualificationId: "q" }), rate("kunde", { partnerId: "p" }), rate("vertrag", { contractId: "c" })];
    for (const id of ["vertrag", "kunde", "qual", "art", "allgemein"]) {
      expect(pickRate(all, context)!.id).toBe(id);
      all.splice(all.findIndex((x) => x.id === id), 1);
    }
    expect(pickRate([rate("alt", { validTo: "2027-05-04" })], context)).toBeNull();
    expect(pickRate([rate("alt", {}), rate("neu", { validFrom: "2027-05-01" }), rate("fremd", { partnerId: "x" })], context)!.id).toBe("neu");
  });
  const rules: SurchargeRule[] = [
    { id: "e", name: "Abend", kind: "time", percent: "25", fromTime: "18:00", toTime: "06:00" }, { id: "s", name: "Sonntag", kind: "sunday", percent: "50", fromTime: null, toTime: null },
    { id: "h", name: "Feiertag", kind: "holiday", percent: "100", fromTime: null, toTime: null },
  ];
  const at = (iso: string) => Date.parse(iso);
  test("Abend anteilig, höchster Zuschlag gewinnt, Feiertag je Bundesland", () => {
    const evening = [{ from: at("2027-05-05T17:00+02:00"), to: at("2027-05-05T19:00+02:00") }];
    expect(surchargeMinutes(evening, rules, "Europe/Berlin", "DE-HH", 120).map((x) => [x.rule.id, x.minutes])).toEqual([["e", 60]]);
    // aufgerundete Abrechnungszeit verteilt sich im Verhältnis der Rohzeit
    expect(surchargeMinutes([{ from: at("2027-05-05T17:50+02:00"), to: at("2027-05-05T18:20+02:00") }], rules, "Europe/Berlin", "DE-HH", 45).map((x) => x.minutes)).toEqual([30]);
    const reformation = [{ from: at("2027-10-31T20:00+01:00"), to: at("2027-10-31T21:00+01:00") }];
    expect(surchargeMinutes(reformation, rules, "Europe/Berlin", "DE-HH", 60).map((x) => x.rule.id)).toEqual(["h"]);
    expect(surchargeMinutes(reformation, rules, "Europe/Berlin", "DE-BY", 60).map((x) => x.rule.id)).toEqual(["s"]);
  });
  test("über Mitternacht in einen Sonntag, Zeitumstellung zählt echte Dauer", () => {
    expect(surchargeMinutes([{ from: at("2027-05-08T23:00+02:00"), to: at("2027-05-09T01:00+02:00") }], rules, "Europe/Berlin", null, 120).map((x) => [x.rule.id, x.minutes])).toEqual([["s", 60], ["e", 60]]);
    expect(surchargeMinutes([{ from: at("2027-03-28T00:00+01:00"), to: at("2027-03-28T04:00+02:00") }], rules, "Europe/Berlin", null, 180)).toMatchObject([{ minutes: 180 }]);
    expect(surchargeMinutes([], rules, "Europe/Berlin", null, 0)).toEqual([]);
  });
  test("Minutenpreise bleiben centgenau", () => {
    expect(priceMinutes(90, "120")).toEqual({ quantity: "1.500", unit: "h", unitPrice: "120.0000", amount: "180.00" });
    expect(priceMinutes(5, "95")).toEqual({ quantity: "1", unit: "flat", unitPrice: "7.92", amount: "7.92" });
    expect(priceMinutes(60, "95", "25")).toMatchObject({ amount: "23.75", unitPrice: "23.7500" });
  });
});
