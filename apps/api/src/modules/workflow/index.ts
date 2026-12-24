import type { FastifyInstance } from "fastify";
import type { Config } from "../../config.ts";
import type { Database } from "../../db.ts";
import type { Model } from "../../odata/edm.ts";
import { approvalRoutes } from "./approvals.ts";
import { assistantRoutes } from "./assistant.ts";
import { customizeRoutes } from "./customize.ts";
import { workflowRoutes } from "./workflows.ts";

/** Abläufe, Genehmigungsketten, eigene Felder, Nummernkreise und KI-Hilfe. */
export async function workflowPlugin(app: FastifyInstance, options: { db: Database; config: Config; model: Model }) {
  workflowRoutes(app, options);
  approvalRoutes(app, options);
  customizeRoutes(app, options);
  assistantRoutes(app, options);
}
