import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { buildApp } from "../app.ts";
import { Database } from "../db.ts";
import { model } from "../modules/model.ts";
import { toCsdl } from "../odata/edm.ts";

/** Erzeugt die Schnittstellenverträge aus dem Code, ohne Datenbankzugriff. */
export async function generateContracts() {
  const db = new Database("postgres://unused@127.0.0.1:1/unused");
  const app = await buildApp({
    databaseUrl: "", encryptionKey: Buffer.alloc(32), publicUrl: new URL("https://nexora.example"), host: "", port: 0, trustProxy: false, webDist: undefined, logLevel: "silent",
  }, db);
  await app.ready();
  const openapi = `${JSON.stringify(app.swagger(), null, 2)}\n`;
  await app.close();
  await db.pool.end();
  return { "openapi.json": openapi, "metadata.xml": toCsdl(model) };
}
export const CONTRACTS_DIR = new URL("../../../../packages/contracts/", import.meta.url);

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  for (const [name, content] of Object.entries(await generateContracts())) await writeFile(new URL(name, CONTRACTS_DIR), content);
