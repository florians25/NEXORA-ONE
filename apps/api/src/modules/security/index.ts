import type { FastifyInstance } from "fastify";
import type { Config } from "../../config.ts";
import type { Database } from "../../db.ts";
import { securityAdminRoutes } from "./admin.ts";
import { roleRoutes } from "./roles.ts";
import { ssoAdminRoutes } from "./sso-admin.ts";

/** Verwaltung der Sicherheit. Anmeldung, eigenes Konto und App-Zugriff registriert das Anmeldemodul (auth.ts). */
export async function securityPlugin(app: FastifyInstance, options: { db: Database; config: Config }) {
  await app.register(securityAdminRoutes, options);
  await app.register(roleRoutes, options);
  await app.register(ssoAdminRoutes, options);
}
