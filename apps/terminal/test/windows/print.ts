// Druckt unter Windows ein Blatt über den eingebauten PDF-Drucker und legt das erwartete PDF daneben. print.py vergleicht beide.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { printDirect, printers } from "../../src/direct.ts";
import { layout } from "../../src/forms.ts";
import { pdf } from "../../src/pdf.ts";

const folder = process.argv[2]!, name = "Microsoft Print to PDF", { names, standard } = await printers();
console.log("Drucker:", names, "Standard:", standard);
const pages = [...layout({ title: "Rechnung", number: "4100012", address: ["Bäckerei Lindental GmbH", "Mühlenweg 3", "14467 Potsdam"], refs: [["Datum", "30.12.2026"], ["Kunde", "10001"]], blocks: [{ text: "Grüße für Größe: ÄÖÜ äöüß" }, { text: "Zweiter Absatz mit 1.234,56 EUR" }] }, { name: "Nordlicht IT-Service", street: "Hafenstraße 1", city: "20457 Hamburg", phone: "", email: "" }, "30.12.2026 21:00", "d"), ["Blatt 2", "", "Ende"]];
writeFileSync(join(folder, "soll.pdf"), pdf(pages, "Rechnung", { letter: true }));
process.env.NEXORA_PRINT_FILE = join(folder, "ist.pdf");
const done = await printDirect(pages, "Rechnung 4100012 für Bäckerei", { printer: name, letter: true });
const missing = await printDirect(pages, "Test", { printer: "Gibt es nicht" });
console.log("Druck:", done, "Fehlender Drucker:", missing);
if (done !== "ok" || missing !== "fehlt") process.exit(1);
