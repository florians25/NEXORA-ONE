import type { FastifyInstance } from "fastify";
import { secretIssues } from "@nexora/domain";
import type { Database } from "../../db.ts";
import { validationError } from "../../errors.ts";
import { countRoutes } from "./counts.ts";
import { handoverRoutes } from "./handovers.ts";
import { itemRoutes } from "./items.ts";
import { portalInventoryRoutes } from "./portal.ts";
import { reportRoutes } from "./report.ts";

/** IT-Inventar der Kunden. Stammdaten der Geräte liefert OData (modules/cmdb.ts); hier stehen die Vorgänge daran. */
export async function inventoryPlugin(app: FastifyInstance, { db }: { db: Database }) {
  // Zugangsdaten gelangen in keinen Text des Inventars; die Meldung nennt nur das Feld
  app.addHook("preHandler", async (req) => {
    const issues = secretIssues(req.body);
    if (issues.length) throw validationError(issues);
  });
  await app.register(itemRoutes, { db });
  await app.register(handoverRoutes, { db });
  await app.register(countRoutes, { db });
  await app.register(reportRoutes, { db });
  await app.register(portalInventoryRoutes, { db });
}
