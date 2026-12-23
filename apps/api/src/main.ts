import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { Database } from "./db.ts";

const config = loadConfig();
const db = new Database(config.databaseUrl);
await db.assertSafeRole();
const app = await buildApp(config, db);
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, async () => {
    await app.close();
    await db.pool.end();
    process.exit(0);
  });
await app.listen({ host: config.host, port: config.port });
