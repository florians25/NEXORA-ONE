import { expect, test } from "vitest";
import { readReceipt, receiptFits } from "../src/index.ts";

const read = (text: string) => readReceipt(text, { today: "2026-12-26", own: ["Nordlicht IT-Service GmbH"] });

test("Kassenbon mit einem Steuersatz", () => {
  expect(read(`Bürowelt Hansen GmbH
Marktstraße 12, 24103 Kiel
Datum 18.12.2026 14:32 Uhr
Bon-Nr. 4711-0815
Toner schwarz 59,90 A
Zwischensumme 93,82
SUMME EUR 93,82
Gegeben EC-Karte 100,00
Rückgeld 6,18
MwSt A 19% Netto 78,84 14,98`)).toEqual({ amount: "93.82", date: "2026-12-18", seller: "Bürowelt Hansen GmbH", documentNo: "4711-0815", taxes: [{ rate: "19", gross: "93.82" }] });
});
test("Zwei Steuersätze ergeben den Gesamtbetrag", () => {
  const r = read("Frischemarkt\n24103 Kiel\n05.11.26 09:14\nSumme € 34,70\nA 19,00 % 10,00 1,90 11,90\nB 7,00 % 21,31 1,49 22,80");
  expect(r).toMatchObject({ amount: "34.70", date: "2026-11-05", seller: "Frischemarkt", taxes: [{ rate: "19", gross: "11.90" }, { rate: "7", gross: "22.80" }] });
});
test("Pfand bleibt ohne Steuer; unklare Sätze ergeben keinen Vorschlag", () => {
  expect(read("Getränke Nord\nSumme 14,90\nMwSt 19 % 10,00 1,90 11,90").taxes).toEqual([{ rate: "19", gross: "11.90" }, { rate: "0", gross: "3.00" }]);
  expect(read("Getränke Nord\nSumme 14,90\n19% A\n7% B").taxes).toEqual([]);
});
test("Rechnung als PDF: Empfänger ist nicht der Aussteller, Fälligkeit nicht das Datum", () => {
  expect(read(`Telenetz Nord AG · Hafenweg 3 · 20457 Hamburg
Nordlicht IT-Service GmbH
Holstenstraße 1
Rechnungsnummer: TN-2026/884123
Fällig am 30.12.2026
Rechnungsdatum: 3. Dezember 2026
Nettobetrag 1.000,00 €
zzgl. 19 % MwSt. 190,00 €
Rechnungsbetrag
1.190,00 €`)).toEqual({ amount: "1190.00", date: "2026-12-03", seller: "Telenetz Nord AG", documentNo: "TN-2026/884123", taxes: [{ rate: "19", gross: "1190.00" }] });
});
test("Unlesbares, Zukunft und Uraltes werden nicht geraten", () => {
  expect(read("lea NE AG N EN SUSE\nxq tz").seller).toBe("");
  expect(read("~ ,, |\n12 34")).toEqual({ amount: null, date: null, seller: "", documentNo: "", taxes: [] });
  expect(read("Laden\nDatum 27.12.2026").date).toBeNull();
  expect(read("Laden\n31.02.2026 01.05.2019").date).toBeNull();
  // Telefonnummern, Prozente und Mengen sind keine Beträge
  expect(read("Laden\nTel. 0431.12.34\nSumme 19,00 %").amount).toBeNull();
});
test("Kontoumsatz zum Beleg: Betrag genau, Richtung gleich, zeitlich nah", () => {
  const r = { direction: "out", amount: "93.82", receiptDate: "2026-12-18" };
  expect(receiptFits(r, { amount: "-93.82", bookedOn: "2026-12-21" })).toBe(true);
  expect(receiptFits(r, { amount: "93.82", bookedOn: "2026-12-21" })).toBe(false);
  expect(receiptFits(r, { amount: "-93.82", bookedOn: "2026-12-01" })).toBe(false);
  expect(receiptFits({ ...r, receiptDate: null }, { amount: "-93.82", bookedOn: "2026-12-01" })).toBe(true);
  expect(receiptFits({ ...r, amount: null }, { amount: "-93.82", bookedOn: "2026-12-18" })).toBe(false);
});
