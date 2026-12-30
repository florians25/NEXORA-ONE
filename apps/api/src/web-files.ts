import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

/** Dateien, deren Inhalt sich mit jedem neuen Stand der Oberfläche ändert */
const MARKS = ["Component-preload.js", "manifest.json", "resources/nexora/ui/library-preload.js", "resources/sap-ui-version.json"];

/**
 * Startseite der internen Anwendung. Alle Dateien darunter erhalten eine Adresse mit Prüfsumme (`v/<Stand>/…`):
 * Ein Browser oder ein Proxy dazwischen, der Dateien länger behält als erlaubt, kann so nach einem Update nie alte mit neuen mischen.
 */
export function webPages(root: string) {
  let known: { at: number; build: string } | undefined;
  const build = async () => {
    const at = await stat(join(root, MARKS[0]!)).then((s) => s.mtimeMs, () => 0);
    if (known?.at === at) return known.build;
    const hash = createHash("sha256");
    for (const name of MARKS) hash.update(await readFile(join(root, name)).catch(() => ""));
    known = { at, build: hash.digest("hex").slice(0, 12) };
    return known.build;
  };
  const start = async () => {
    const [html, v] = await Promise.all([readFile(join(root, "index.html"), "utf8"), build()]);
    return html.replaceAll(/(src|href)="(resources|css)\//g, `$1="v/${v}/$2/`).replace('{"nexora.web": "./"}', `{"nexora.web": "./v/${v}/"}`);
  };
  return { build, start };
}
