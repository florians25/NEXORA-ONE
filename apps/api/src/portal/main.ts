import { resolve } from "node:path";
import { buildGateway } from "./gateway.ts";
import { allowed } from "./routes.ts";

/** Start des getrennten Kundenportals. Braucht keine Zugangsdaten, nur die Adresse der Portal-Schnittstelle. */
const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`Umgebungsvariable ${name} fehlt`);
  return value;
};
const root = resolve(import.meta.dirname, "../../../..");
const app = await buildGateway({
  apiUrl: new URL(required("PORTAL_API_URL")), allowed, dist: resolve(root, process.env.PORTAL_DIST || "apps/portal/dist"),
  maintenanceDir: process.env.MAINTENANCE_DIR || undefined,
  isSecure: new URL(required("PORTAL_URL")).protocol === "https:", logLevel: process.env.LOG_LEVEL || "info",
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, async () => { await app.close(); process.exit(0); });
await app.listen({ host: process.env.HOST ?? "127.0.0.1", port: Number(process.env.PORT || 3002) });
