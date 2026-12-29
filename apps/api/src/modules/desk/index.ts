import type { FastifyInstance } from "fastify";
import type { Config } from "../../config.ts";
import type { Database } from "../../db.ts";
import type { ODataService } from "../../odata/service.ts";
import { callRoutes } from "./calls.ts";
import { followUpRoutes } from "./follow-ups.ts";
import { ticketFunctionRoutes } from "./ticket-functions.ts";
import { ticketTeamRoutes } from "./ticket-team.ts";
import { ticketWorkRoutes } from "./ticket-work.ts";
import { telephonyRoutes } from "./telephony.ts";

/** Telefonannahme: Anrufer erkennen, Gespräch in einem Schritt abschließen, Rückrufe verfolgen. */
export async function deskPlugin(app: FastifyInstance, options: { db: Database; odata: ODataService; config: Config }) {
  callRoutes(app, options);
  followUpRoutes(app, options);
  telephonyRoutes(app, options);
  ticketFunctionRoutes(app, options);
  ticketTeamRoutes(app, options);
  ticketWorkRoutes(app, options);
}
