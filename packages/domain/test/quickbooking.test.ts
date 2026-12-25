import { describe, expect, test } from "vitest";
import { mentionsItem, namesDocument, pickRule, ruleMatches, sureMatch, type BookingRule, type MatchSuggestion } from "../src/index.ts";

const rule = (x: Partial<BookingRule>): BookingRule => ({ id: "r", direction: "out", counterparty: "", purpose: "", iban: "", amountMin: null, amountMax: null, accountId: "a", taxKey: "", costCenterId: null, auto: true, ...x });
const e = { amount: "-49.90", counterparty: "Müller Büro GmbH", purpose: "Rechnung 12 Büromaterial", iban: "DE02120300000000202051" };
const match = (itemId: string, reasons: MatchSuggestion["reasons"]): MatchSuggestion => ({ itemId, reasons, score: 85, amount: "49.90", discount: "0.00" });

describe("Buchungsregel", () => {
  test.each<[string, Partial<BookingRule>, boolean]>([
    ["Gegenseite ohne Umlaut und Großschreibung", { counterparty: "muller buro" }, true],
    ["nur ganze Wörter", { counterparty: "Müll" }, false],
    ["Richtung", { counterparty: "Müller", direction: "in" }, false],
    ["alle Merkmale nötig", { counterparty: "Müller", purpose: "Miete" }, false],
    ["IBAN mit Leerzeichen", { iban: "de02 1203 0000 0000 2020 51" }, true],
    ["Betrag an der Grenze", { purpose: "Büromaterial", amountMin: "49.90", amountMax: "49.90" }, true],
    ["Betrag darüber", { purpose: "Büromaterial", amountMax: "49.89" }, false],
    ["nur Satzzeichen trifft nie", { counterparty: "---" }, false],
  ])("%s", (_name, x, expected) => { expect(ruleMatches(e, rule(x))).toBe(expected); });

  test("genaueste Regel gewinnt; gleich genaue mit anderem Ziel sind nicht eindeutig", () => {
    const wide = rule({ id: "weit", counterparty: "Müller" }), iban = rule({ id: "iban", iban: e.iban }), other = rule({ id: "anders", purpose: "Büromaterial", accountId: "b" });
    expect(pickRule(e, [wide, iban])).toMatchObject({ rule: { id: "iban" }, clear: true });
    expect(pickRule(e, [wide, other])).toMatchObject({ clear: false });
    expect(pickRule(e, [wide, { ...wide, id: "doppelt" }])).toMatchObject({ clear: true });
    expect(pickRule(e, [])).toBeNull();
  });
});

test("Eindeutig ist nur ein einziger Posten mit Nummer und Betrag", () => {
  expect(sureMatch([match("1", ["number", "amount"]), match("2", ["amount"])])?.itemId).toBe("1");
  expect(sureMatch([match("1", ["end_to_end", "amount_discount"])])?.itemId).toBe("1");
  expect(sureMatch([match("1", ["number", "amount"]), match("2", ["number", "amount"])])).toBeNull();
  expect(sureMatch([match("1", ["iban", "name", "amount"]), match("2", ["number"])])).toBeNull();
  expect(mentionsItem([match("2", ["number"])])).toBe(true);
  expect(mentionsItem([match("2", ["amount", "iban"])])).toBe(false);
  expect(namesDocument({ purpose: "Nachzahlung RE 1001-A" }, ["RE-1001"])).toBe(true);
  expect(namesDocument({ purpose: "Kundennummer 1234" }, ["1234", ""])).toBe(false);
});
