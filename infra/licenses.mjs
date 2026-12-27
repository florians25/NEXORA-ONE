// Lizenzscan: jede Abhängigkeit aus package-lock.json braucht eine erlaubte Lizenz, sonst Exit 1.
// Aufruf: npm run licenses. Neue Lizenzen erst nach Prüfung eintragen; Einzelfälle mit Begründung unter EXCEPTIONS.
import { readFileSync } from "node:fs";

const ALLOWED = new Set(["0BSD", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "BlueOak-1.0.0", "CC0-1.0", "ISC", "MIT", "MIT-0", "OFL-1.1", "Unlicense", "Zlib"]);
// Werkzeuge, die nicht ausgeliefert werden: zusätzlich mit Namensnennung oder dateibezogenem Copyleft
const ALLOWED_DEV = new Set([...ALLOWED, "CC-BY-3.0", "CC-BY-4.0", "MPL-2.0", "PSF-2.0", "Python-2.0"]);
// Paket → [genau diese Lizenzangabe, nur als Werkzeug, Grund]
const EXCEPTIONS = {
  "dejavu-fonts-ttf": ["SEE LICENSE IN README.md AND LICENSE", false, "Bitstream Vera und Arev: Einbetten und Weitergabe der unveränderten Schrift erlaubt"],
  "@sapui5/types": ["SEE LICENSE IN LICENSE.txt", true, "SAP-Entwicklerlizenz; nur Typen für die Prüfung mit ui5-linter, nie im Abbild"],
  yesno: ["BSD", true, "laut Lizenztext BSD-2-Clause; Werkzeug von UI5 CLI"],
};

/** SPDX-Ausdruck aus Klammern, AND und OR; Unbekanntes gilt als nicht erlaubt */
function permitted(expression, allowed) {
  const tokens = expression.match(/[()]|[^\s()]+/g) ?? [];
  let at = 0;
  const atom = () => {
    if (tokens[at] !== "(") return allowed.has(tokens[at++]);
    at++;
    const value = either();
    return tokens[at++] === ")" && value;
  };
  const both = () => { let value = atom(); while (tokens[at] === "AND") { at++; value = atom() && value; } return value; };
  const either = () => { let value = both(); while (tokens[at] === "OR") { at++; value = both() || value; } return value; };
  return either() && at === tokens.length;
}

const lock = JSON.parse(readFileSync(process.argv[2] ?? "package-lock.json", "utf8"));
const counts = {}, bad = [];
for (const [path, x] of Object.entries(lock.packages)) {
  if (!path.includes("node_modules/") || x.link) continue;
  const name = path.split("node_modules/").at(-1), license = typeof x.license === "string" ? x.license : "", dev = Boolean(x.dev);
  const [known, tool] = Object.hasOwn(EXCEPTIONS, name) ? EXCEPTIONS[name] : [];
  if ((known === license && (dev || !tool)) || permitted(license, dev ? ALLOWED_DEV : ALLOWED)) counts[license] = (counts[license] ?? 0) + 1;
  else bad.push(`${name}@${x.version}: ${license || "keine Angabe"}${dev ? " (nur Werkzeug)" : ""}`);
}
for (const [license, n] of Object.entries(counts).sort((a, b) => b[1] - a[1])) console.log(`${String(n).padStart(5)}  ${license}`);
if (bad.length) {
  console.error(`\nNicht erlaubte oder unbekannte Lizenzen:\n  ${bad.join("\n  ")}`);
  process.exit(1);
}
console.log("Alle Lizenzen sind erlaubt.");
