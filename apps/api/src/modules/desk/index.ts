import type { FastifyInstance } from "fastify";
import type { Database } from "../../db.ts";
import type { ODataService } from "../../odata/service.ts";
import { callRoutes } from "./calls.ts";
import { followUpRoutes } from "./follow-ups.ts";

/** Telefonannahme: Anrufer erkennen, Gespräch in einem Schritt abschließen, Rückrufe verfolgen. */
export async function deskPlugin(app: FastifyInstance, options: { db: Database; odata: ODataService }) {
  callRoutes(app, options);
  followUpRoutes(app, options);
}
