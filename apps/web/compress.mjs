// Legt neben jede größere Textdatei eine gepackte Fassung (.br, .gz); der Server liefert sie ohne Rechenzeit je Abruf aus.
// Aufruf: node compress.mjs <Verzeichnis> [--clean]   (--clean entfernt nur die gepackten Fassungen)
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";

const root = resolve(process.argv[2] ?? "dist"), MIN = 4096;
const files = (await readdir(root, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
await Promise.all(files.filter((f) => /\.(br|gz)$/.test(f)).map((f) => rm(f)));
if (!process.argv.includes("--clean")) {
  const todo = files.filter((f) => /\.(js|css|json|properties|svg|xml|html)$/.test(f) && !f.endsWith("index.html"));
  await Promise.all([1, 2, 3, 4].map(async () => {
    for (let file; (file = todo.pop());) {
      const data = await readFile(file);
      if (data.length < MIN) continue;
      const [br, gz] = await Promise.all([
        promisify(brotliCompress)(data, { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_SIZE_HINT]: data.length } }), promisify(gzip)(data, { level: 9 })
      ]);
      await Promise.all([writeFile(`${file}.br`, br), writeFile(`${file}.gz`, gz)]);
    }
  }));
}
