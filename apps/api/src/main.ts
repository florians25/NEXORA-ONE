import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { Database } from "./db.ts";
import { assertSchemaMatches } from "./schema.ts";
import { buildInfo } from "./version.ts";
import { createWorker } from "./modules/communication/index.ts";
import { startMonitor } from "./modules/operations/monitor.ts";
import { startMetrics } from "./observability.ts";
import { model } from "./modules/model.ts";

const config = loadConfig();
const db = new Database(config.databaseUrl);
await db.assertSafeRole();
await assertSchemaMatches(db.pool).catch((error: Error) => {
  console.error(`Start abgebrochen: ${error.message}`);
  process.exit(1);
});
const app = await buildApp(config, db);
// Zweite Instanz für den getrennten Portaldienst: eigene Herkunft, eigene Cookies, nur Kundenzugänge. Davor steht immer mindestens er.
const portal = config.portalAddress ? await buildApp({ ...config, site: "portal", trustProxy: config.trustProxy || ((_address, hop) => hop === 0), webDist: undefined }, db) : null;
// Ebenso für die Kasse unter eigener Adresse: eigene Cookies, nur Mitarbeitende
const pos = config.posAddress ? await buildApp({ ...config, site: "pos", trustProxy: config.trustProxy || ((_address, hop) => hop === 0), webDist: undefined }, db) : null;
const worker = createWorker(db, config, model, app.log);
const monitor = startMonitor(db, config, app.log);
const metrics = await startMetrics(db, config);
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, async () => {
    metrics?.close();
    await portal?.close();
    await pos?.close();
    await app.close();
    await monitor.stop();
    await worker.stop(); // laufende Aufgaben beenden, bevor die Datenbank schließt
    await db.pool.end();
    process.exit(0);
  });
app.log.info(buildInfo, "Nexora One startet");
await app.listen({ host: config.host, port: config.port });
await portal?.listen({ host: config.host, port: config.portalApiPort! });
await pos?.listen({ host: config.host, port: config.posApiPort! });
if (config.worker !== false) worker.start();
