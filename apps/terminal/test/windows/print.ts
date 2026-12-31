// Druckt unter Windows ein Blatt über den eingebauten PDF-Drucker und legt das erwartete PDF daneben. print.py vergleicht beide.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { bonDrawing, type Bon } from "../../src/bon.ts";
import { printBon, printDirect, printers, printRaw } from "../../src/direct.ts";
import { layout } from "../../src/forms.ts";
import { pdf } from "../../src/pdf.ts";

const folder = process.argv[2]!, name = "Microsoft Print to PDF", { names, standard } = await printers();
console.log("Drucker:", names, "Standard:", standard);
const pages = [...layout({ title: "Rechnung", number: "4100012", address: ["Bäckerei Lindental GmbH", "Mühlenweg 3", "14467 Potsdam"], refs: [["Datum", "30.12.2026"], ["Kunde", "10001"]], blocks: [{ text: "Grüße für Größe: ÄÖÜ äöüß" }, { text: "Zweiter Absatz mit 1.234,56 EUR" }] }, { name: "Nordlicht IT-Service", street: "Hafenstraße 1", city: "20457 Hamburg", phone: "", email: "" }, "30.12.2026 21:00", "d"), ["Blatt 2", "", "Ende"]];
writeFileSync(join(folder, "soll.pdf"), pdf(pages, "Rechnung", { letter: true }));
process.env.NEXORA_PRINT_FILE = join(folder, "ist.pdf");
const done = await printDirect(pages, "Rechnung 4100012 für Bäckerei", { printer: name, letter: true });
const missing = await printDirect(pages, "Test", { printer: "Gibt es nicht" });
// Ein Bon über denselben Treiber; print.py sucht Balken, QR-Felder und Logo an ihren Stellen
const logo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAIElEQVR4AYXBAQEAAAiAIPP/53qQMMDykCBBggQJEiQcDFMBD2KE+E8AAAAASUVORK5CYII=", checks = Array.from({ length: 29 * 29 }, (_, i) => i).filter((i) => (i % 29 + Math.floor(i / 29)) % 3 === 0).map((i) => `M${i % 29} ${Math.floor(i / 29)}h1v1h-1z`).join("");
const bon: Bon = { title: "Kassenbeleg", lines: [{ logo }, { text: "Bäckerei Größe", bold: true, big: true, center: true }, { text: "Kabel", right: "12,50 A" }, { rule: true, double: true }, { text: "Summe EUR", right: "12,50", bold: true, big: true }, { barcode: { text: "K1-12", widths: [2, 1, 2, 2, 3, 1, 4, 2, 2] } }, ...Array.from({ length: 60 }, (_, i) => ({ text: `Zeile ${i + 1}`, right: "1,00" })), { qr: { size: 29, path: checks }, caption: "TSE-Prüfcode" }] };
const sheet = bonDrawing(bon, 80); writeFileSync(join(folder, "bon.json"), JSON.stringify(sheet));
process.env.NEXORA_PRINT_FILE = join(folder, "bon.pdf");
const receipt = await printBon(sheet, bon.title, name), raw = await printRaw("Gibt es nicht", Uint8Array.from([7]));
console.log("Bon:", receipt, "Schublade ohne Drucker:", raw);
if (receipt !== "ok" || raw !== "fehlt") process.exit(1);
console.log("Druck:", done, "Fehlender Drucker:", missing);
if (done !== "ok" || missing !== "fehlt") process.exit(1);
