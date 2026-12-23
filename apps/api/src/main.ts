import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { Database } from "./db.ts";
import { assertSchemaMatches } from "./schema.ts";
import { buildInfo } from "./version.ts";

const config = loadConfig();
const db = new Database(config.databaseUrl);
await db.assertSafeRole();
await assertSchemaMatches(db.pool).catch((error: Error) => {
  console.error(`Start abgebrochen: ${error.message}`);
  process.exit(1);
});
const app = await buildApp(config, db);
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, async () => {
    await app.close();
    await db.pool.end();
    process.exit(0);
  });
app.log.info(buildInfo, "Nexora One startet");
await app.listen({ host: config.host, port: config.port });
