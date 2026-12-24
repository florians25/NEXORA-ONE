// Entfernt Entwicklungsdateien und ungenutzte Themes aus einem Auslieferungspaket (Vorgabe: ./dist).
import { readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";

const KEEP_THEMES = new Set(["base", "sap_fiori_3", "sap_fiori_3_dark", "sap_fiori_3_hcb", "sap_fiori_3_hcw"]);
const root = resolve(process.argv[2] ?? "dist");
await rm(join(root, "test-resources"), { recursive: true, force: true });
async function walk(dir) {
  await Promise.all((await readdir(dir, { withFileTypes: true })).map(async (entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (dir.endsWith("/themes") && !KEEP_THEMES.has(entry.name)) return rm(path, { recursive: true });
      return walk(path);
    }
    if (/-dbg(\.\w+)*\.js$|\.map$|\.less$|\.source\.less$|\.ts$/.test(entry.name)) await rm(path);
  }));
}
await walk(root);
