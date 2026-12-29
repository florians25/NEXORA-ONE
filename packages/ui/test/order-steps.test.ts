import { expect, test } from "vitest";
import { orderSteps, type OrderFacts, type OrderGoods, type OrderProgress } from "../../../apps/web/webapp/service/orderSteps.ts";

const progress = (more: Partial<OrderProgress> = {}): OrderProgress => ({ drafts: [], unbilled: 0, invoiceDrafts: 0, invoicesIssued: 0, paid: false, invoices: [], ...more });
const good = (more: Partial<OrderGoods> = {}): OrderGoods => ({ ordered: "2", open: "2", planned: "0", reserved: "0", available: "0", uncovered: "0", requestIds: [], asked: false, purchases: [], stage: "missing", ...more });
const facts = (more: Partial<OrderFacts> = {}): OrderFacts => ({ status: "open", confirmed: true, hasItems: true, goods: [], openServices: 0, services: 0, progress: progress(), ...more });
const steps = (x: Partial<OrderFacts>, denied: string[] = []) => { const r = orderSteps(facts(x), (p) => !denied.includes(p)); return [r.next, r.also, r.path.filter((p) => p.state === "done").length, r.hint?.key]; };
const ordered = { id: "b", status: "ordered", supplierName: "Alpen", expectedOn: "2027-01-05" };

test.each<[string, Partial<OrderFacts>, unknown[]]>([
  ["neu und auf Lager: bestätigen, liefern geht auch schon", { confirmed: false, goods: [good({ available: "5" })] }, ["confirm", "deliver", 1, undefined]],
  ["auf Lager: gleich liefern", { goods: [good({ available: "5" })] }, ["deliver", undefined, 2, undefined]],
  ["reserviert: liefern", { goods: [good({ reserved: "2" })] }, ["deliver", undefined, 2, undefined]],
  ["fehlt: besorgen", { goods: [good({ uncovered: "2" })] }, ["cover", undefined, 1, undefined]],
  ["ein Teil da: Rest besorgen, der Teil kann schon raus", { goods: [good({ reserved: "1", uncovered: "1" })] }, ["cover", "deliver", 1, undefined]],
  ["ein Teil da, aber nur komplett", { completeOnly: true, goods: [good({ reserved: "1", uncovered: "1" })] }, ["cover", undefined, 1, undefined]],
  ["angefordert: bestellen", { goods: [good({ requestIds: ["r"] })] }, ["order", undefined, 1, undefined]],
  ["Bestellung noch Entwurf", { goods: [good({ purchases: [{ ...ordered, status: "draft" }] })] }, ["release", undefined, 1, undefined]],
  ["bestellt: Wareneingang mit Termin", { goods: [good({ purchases: [ordered] })] }, ["receive", undefined, 1, "ord.hint.awaited"]],
  ["Lieferentwurf buchen", { goods: [good({ planned: "2", reserved: "2" })], progress: progress({ drafts: [{ id: "l", number: "LS-1", status: "draft", plannedOn: null }] }) }, ["postDelivery", undefined, 2, undefined]],
  ["geliefert: Rechnung", { status: "completed", goods: [good({ open: "0" })], progress: progress({ unbilled: 1 }) }, ["invoice", undefined, 3, undefined]],
  ["teilweise geliefert: Rest geht vor, Rechnung ist möglich", { goods: [good({ open: "1", purchases: [ordered] })], progress: progress({ unbilled: 1 }) }, ["receive", "invoice", 1, "ord.hint.awaited"]],
  ["Rechnungsentwurf", { status: "completed", goods: [good({ open: "0" })], progress: progress({ invoiceDrafts: 1 }) }, ["issueInvoice", undefined, 3, undefined]],
  ["bezahlt", { status: "completed", goods: [good({ open: "0" })], progress: progress({ invoicesIssued: 1, paid: true }) }, [undefined, undefined, 5, "ord.hint.paid"]],
  ["Leistung: abrechnen", { services: 1, openServices: 1 }, ["billServices", undefined, 1, undefined]],
  ["Leistung berechnet, Auftrag noch offen", { services: 1, progress: progress({ invoicesIssued: 1 }) }, ["complete", undefined, 3, undefined]],
  ["storniert", { status: "cancelled", goods: [good({ reserved: "2" })] }, [undefined, undefined, 2, undefined]],
  ["ohne Positionen", { confirmed: false, hasItems: false }, [undefined, undefined, 0, undefined]]
])("%s", (_name, x, expected) => { expect(steps(x)).toEqual(expected); });

test("Wer nicht ins Lager darf, erfährt, wer an der Reihe ist", () => {
  expect(steps({ goods: [good({ uncovered: "2" })] }, ["stock.write", "purchase.write"])).toEqual([undefined, undefined, 1, "ord.hint.stock"]);
  expect(steps({ status: "completed", goods: [good({ open: "0" })], progress: progress({ unbilled: 1 }) }, ["invoice.write"])).toEqual([undefined, undefined, 3, "ord.hint.billing"]);
});
