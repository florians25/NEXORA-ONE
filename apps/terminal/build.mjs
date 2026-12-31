/* global fetch, Buffer */
// Baut nexora-dos.exe (Windows) und nexora-dos (Linux, zum Prüfen): Programm, Schriften und Laufzeit in einer Datei.
// Die Laufzeit ist auf Fassung und Prüfsumme festgelegt; bei einem Wechsel beides aus https://nodejs.org/dist/<Fassung>/SHASUMS256.txt übernehmen.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { rolldown } from "rolldown";
import { assetNames, assetPath } from "./src/assets.ts";

const VERSION = "v26.15.1", FILES = {
  "win-x64/node.exe": "b1ace379282a421fdd144e7b4b6870bec23daba268f8919e3405b307d7c5500e",
  "node-v26.15.1-linux-x64.tar.xz": "382e7f8a496c242fcfa2063d23d7904cb5b0629a6cb059e26548f047511e41ae",
};
const here = dirname(fileURLToPath(import.meta.url)), dist = join(here, "dist"), work = join(dist, "bau");
if (process.platform !== "linux" || process.arch !== "x64") throw new Error("Der Bau läuft unter Linux x64, auch für das Windows-Programm.");

/** Lädt einmal und prüft bei jedem Bau; eine Datei mit falscher Prüfsumme bleibt nicht liegen */
async function runtime(name) {
  const file = join(work, name.replace("/", "-")), sum = (data) => createHash("sha256").update(data).digest("hex");
  if (existsSync(file) && sum(readFileSync(file)) === FILES[name]) return file;
  const r = await fetch(`https://nodejs.org/dist/${VERSION}/${name}`);
  if (!r.ok) throw new Error(`${name}: ${r.status}`);
  const data = Buffer.from(await r.arrayBuffer());
  if (sum(data) !== FILES[name]) throw new Error(`${name}: Prüfsumme stimmt nicht.`);
  writeFileSync(file, data);
  return file;
}

/** Kennzeichnet das Programm als Fensterprogramm (Feld „Subsystem“ im Kopf der EXE), sonst öffnet Windows dazu ein Terminal */
function windowed(file) {
  const data = readFileSync(file), at = data.readUInt32LE(0x3c) + 24 + 68;
  if (data.toString("latin1", at - 92, at - 88) !== "PE\0\0" || data.readUInt16LE(at) !== 3) throw new Error("Unerwarteter Aufbau der EXE.");
  data.writeUInt16LE(2, at); writeFileSync(file, data);
}

mkdirSync(work, { recursive: true });
const built = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" }).format(new Date()).replace(",", "");
const bundle = await rolldown({ input: join(here, "src/main.ts"), platform: "node", transform: { define: { "process.env.NEXORA_STAND": JSON.stringify(built) } } });
await bundle.write({ file: join(work, "main.cjs"), format: "cjs", minify: true, codeSplitting: false });
await bundle.close();

const archive = await runtime(Object.keys(FILES)[1]), windows = await runtime(Object.keys(FILES)[0]);
execFileSync("tar", ["-xJf", archive, "-C", work, "--strip-components=2", `node-${VERSION}-linux-x64/bin/node`]);
const node = join(work, "node");
for (const [name, executable] of [["nexora-dos", node], ["nexora-dos.exe", windows]]) {
  const output = join(dist, name), config = join(work, `${name}.json`);
  rmSync(output, { force: true });
  writeFileSync(config, JSON.stringify({ main: join(work, "main.cjs"), output, executable, disableExperimentalSEAWarning: true, useSnapshot: false, useCodeCache: false, execArgvExtension: "none", assets: Object.fromEntries(assetNames.map((a) => [a, assetPath(a)])) }));
  // Eigenes node der festgelegten Fassung, damit Programm und Laufzeit zueinander passen
  execFileSync(node, ["--build-sea", config], { stdio: "inherit" });
  if (name.endsWith(".exe")) windowed(output);
  console.log(`${output}  ${(statSync(output).size / 1048576).toFixed(0)} MB  sha256 ${createHash("sha256").update(readFileSync(output)).digest("hex")}`);
}
