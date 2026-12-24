import type { FastifyInstance } from "fastify";
import type { Config, StorageConfig } from "../../config.ts";
import type { Database } from "../../db.ts";
import type { Stores } from "../communication/storage.ts";
import { exportRoutes } from "./export.ts";
import { fileRoutes } from "./files.ts";
import { integrityRoutes } from "./integrity.ts";
import { privacyRoutes } from "./privacy.ts";
import { procedureRoutes } from "./procedure.ts";
import { replayRoutes } from "./replay.ts";
import { retentionRoutes } from "./retention.ts";

/** Dokumente, Aufbewahrung und Datenschutz. */
export async function documentsPlugin(app: FastifyInstance, context: { db: Database; stores: Stores; storage: StorageConfig; config: Config }) {
  // Dateien laufen als Strom durch; nur dieses Modul nimmt den Inhaltstyp hier an
  app.addContentTypeParser("application/octet-stream", (_req, payload, done) => done(null, payload));
  fileRoutes(app, context);
  retentionRoutes(app, context);
  integrityRoutes(app, context);
  exportRoutes(app, context);
  privacyRoutes(app, context);
  replayRoutes(app, context);
  procedureRoutes(app, context);
}
