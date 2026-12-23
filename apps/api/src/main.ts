import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { Database } from "./db.ts";
import { createWorker } from "./modules/communication/index.ts";
import { model } from "./modules/model.ts";

const config = loadConfig();
const db = new Database(config.databaseUrl);
await db.assertSafeRole();
const app = await buildApp(config, db);
const worker = createWorker(db, config, model, app.log);
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, async () => {
    await app.close();
    await worker.stop(); // laufende Aufgaben beenden, bevor die Datenbank schließt
    await db.pool.end();
    process.exit(0);
  });
await app.listen({ host: config.host, port: config.port });
if (config.worker !== false) worker.start();
