// Legt die Strichcode-Bibliothek samt Lizenz neben die Oberfläche; der Browser lädt sie erst beim ersten Kamerascan.
import { copyFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const from = join(dirname(createRequire(import.meta.url).resolve("@zxing/library/package.json")), "."), to = join(import.meta.dirname, "webapp/thirdparty");
await mkdir(to, { recursive: true });
await Promise.all([copyFile(join(from, "umd/index.min.js"), join(to, "zxing.js")), copyFile(join(from, "LICENSE"), join(to, "zxing.LICENSE.txt"))]);
