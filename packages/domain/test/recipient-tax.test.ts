import { describe, expect, test } from "vitest";
import { matchOrderLines, recipientTaxAmount, recipientTaxDay, suggestRecipientTax, type OrderCandidate } from "../src/index.ts";

describe("Steuerschuld des Empfängers", () => {
  test("Entstehung: EU-Leistung mit der Ausführung, sonst mit der Rechnung, spätestens Ende des Folgemonats", () => {
    expect(recipientTaxDay("in_eu_service", "2027-04-10", "2027-03-31")).toBe("2027-03-31");
    expect(recipientTaxDay("in_eu_service", "2027-03-01", "2027-12-31")).toBe("2027-03-01");
    expect(recipientTaxDay("in_eu_service", "2027-03-01", null)).toBe("2027-03-01");
    expect(recipientTaxDay("in_eu_acquisition", "2027-02-20", "2027-01-15")).toBe("2027-02-20");
    expect(recipientTaxDay("in_eu_acquisition", "2027-04-20", "2027-01-31")).toBe("2027-02-28");
    expect(recipientTaxDay("in_foreign_service", "2028-02-02", "2027-12-05")).toBe("2028-01-31");
    expect(recipientTaxAmount("-10.55")).toBe("-2.00");
  });
  test("Vorschlag aus Land, Ware und Steuerkategorie", () => {
    const x = (country: string, goods: boolean, ...categories: string[]) => suggestRecipientTax({ country, goods, categories });
    expect([x("AT", false), x("AT", true), x("AT", true, "AE"), x("AT", false, "K"), x("US", false), x("CH", true), x("DE", false), x("DE", false, "AE"), x("", false)])
      .toEqual(["in_eu_service", "in_eu_acquisition", "in_eu_service", "in_eu_acquisition", "in_foreign_service", "", "", "in_domestic", ""]);
  });
});

describe("Rechnungspositionen zur Bestellung", () => {
  const c = (id: string, orderNumber: string, more: Partial<OrderCandidate> = {}): OrderCandidate => ({ id, orderNumber, supplierNumber: "", productNumber: "", manufacturerNumber: "", gtin: "", name: id, ...more });
  const line = (more: object) => ({ name: "", description: "", quantity: "1", unitCode: "C62", unitPrice: "1", netAmount: "1", category: "S", rate: "19", ...more });
  const match = (orderReference: string, lines: object[], candidates: OrderCandidate[]) => matchOrderLines({ orderReference, buyerReference: "", lines: lines.map(line) } as never, candidates);
  test("Nummern gehen vor Namen, Schreibweise egal, jede Position nur einmal", () => {
    const list = [c("a", "BE-100001", { supplierNumber: "AB-12.3" }), c("b", "BE-100001", { gtin: "4006381333931" }), c("Kabel", "BE-100001")];
    expect(match("", [{ sellerNumber: "ab 123" }, { gtin: "4006381333931" }, { name: "kabel" }, { name: "Kabel" }], list)).toEqual(["a", "b", "Kabel", null]);
  });
  test("mehrdeutig bleibt offen, die genannte Bestellung entscheidet", () => {
    const list = [c("a", "BE-100001", { supplierNumber: "X1" }), c("b", "BE-1000012", { supplierNumber: "X1" })];
    expect(match("", [{ sellerNumber: "X1" }], list)).toEqual([null]);
    expect(match("Ihre Bestellung BE-100001-2", [{ sellerNumber: "X1" }], list)).toEqual(["a"]);
    expect(match("BE-1000012", [{ sellerNumber: "X1" }], list)).toEqual(["b"]);
    expect(match("", [{ sellerNumber: "X1", orderReference: "BE-1000012" }], list)).toEqual(["b"]);
  });
});
