// Läuft im Anwendungscontainer: eine erfundene XRechnung muss die offizielle Prüfung bestehen, eine verfälschte nicht.
import { Buffer } from "node:buffer";
import { writeCii } from "/app/packages/domain/src/index.ts";
import { checkXml } from "/app/apps/api/src/modules/finance/validator.ts";

const contact = { name: "Test Person", phone: "+49 30 5550100", email: "test@example.org" };
const xml = writeCii({
  profile: "xrechnung", number: "PROBE-1", typeCode: "380", date: "2026-01-15", dueOn: "2026-01-29", currency: "EUR", buyerReference: "04011000-12345-34", notes: [], preceding: [],
  seller: { name: "Testfirma GmbH", street: "Musterweg 1", postalCode: "10115", city: "Berlin", country: "DE", vatId: "DE123456788", email: "rechnung@example.org", contact },
  buyer: { name: "Musteramt", street: "Amtsplatz 2", postalCode: "20095", city: "Hamburg", country: "DE", email: "eingang@example.org" },
  payment: { method: "transfer", iban: "DE89370400440532013000", bic: "", holder: "Testfirma GmbH" }, termsText: "Zahlbar bis 29.01.2026", discount: null, discountPercent: "0",
  lines: [{ name: "Wartung", quantity: "1", unitCode: "HUR", unitPrice: "100.00", discountPercent: "0", netAmount: "100.00", category: "S", rate: "19", serviceFrom: "2026-01-10", serviceTo: "2026-01-10" }],
  exemptionReasons: {}, totals: { lineTotal: "100.00", discount: "0.00", net: "100.00", tax: "19.00", gross: "119.00", groups: [{ category: "S", rate: "19", lineTotal: "100.00", discount: "0.00", base: "100.00", tax: "19.00" }] },
});
const tools = { directory: process.env.EINVOICE_TOOLS_DIR, java: process.env.EINVOICE_JAVA };
const good = await checkXml(tools, Buffer.from(xml)), bad = await checkXml(tools, Buffer.from(xml.replace(/(<ram:GrandTotalAmount>)[^<]+/, "$1999.99")));
console.log(good.result, bad.result, JSON.stringify(good.messages.slice(0, 5)));
process.exit(good.result === "accepted" && bad.result === "rejected" ? 0 : 1);
