import type { FastifyInstance } from "fastify";
import type { Config } from "../../config.ts";
import type { Database } from "../../db.ts";
import type { Model } from "../../odata/edm.ts";
import { assetRoutes } from "./assets.ts";
import { deviceSyncRoutes } from "./device-sync.ts";
import { eventRoutes } from "./events.ts";
import { monitorRoutes } from "./monitor-routes.ts";
import { olaRoutes } from "./ola.ts";
import { processRoutes } from "./processes.ts";
import { publicStatusRoutes } from "./public-status.ts";
import { statusCenterRoutes } from "./status-center.ts";
import { statusMailRoutes } from "./status-mail.ts";
import { qualityRoutes } from "./quality.ts";
import { statusRoutes } from "./status.ts";
import { ticketRoutes } from "./tickets.ts";

/** ITSM-Ausbau: Ticket-Organisation, Problem, Change, Major Incident, Statusseite, Überwachung, Qualität, Lizenzen und Ereigniseingang. */
export async function itsmPlugin(app: FastifyInstance, options: { db: Database; config: Config; model: Model }) {
  ticketRoutes(app, options);
  processRoutes(app, options);
  statusRoutes(app, options);
  publicStatusRoutes(app, options);
  statusCenterRoutes(app, options);
  statusMailRoutes(app, options);
  monitorRoutes(app, options);
  qualityRoutes(app, options);
  olaRoutes(app, options);
  assetRoutes(app, options);
  eventRoutes(app, options);
  deviceSyncRoutes(app, options);
}
