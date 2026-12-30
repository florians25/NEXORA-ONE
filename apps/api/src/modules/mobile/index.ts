import type { FastifyInstance } from "fastify";
import type { Config } from "../../config.ts";
import type { Database } from "../../db.ts";
import type { Model } from "../../odata/edm.ts";
import { ODataService } from "../../odata/service.ts";
import { storageOf } from "../communication/index.ts";
import { Stores } from "../communication/storage.ts";
import { counterRoutes } from "./counter.ts";
import { customerRoutes } from "./field.ts";
import { operationRoutes } from "./operations.ts";
import { photoRoutes } from "./photos.ts";
import { closePush, pushRoutes } from "./push.ts";
import { mobileReceiptRoutes } from "./receipts.ts";
import { snapshotRoutes } from "./snapshot.ts";
import { stockRoutes } from "./stock.ts";

/** Schnittstelle der App für iPhone und iPad: Arbeitsstand, wiederholbare Vorgänge, Verkauf im Laden, Fotos, Mitteilungen. */
export async function mobilePlugin(app: FastifyInstance, { db, config, model }: { db: Database; config: Config; model: Model }) {
  const storage = storageOf(config);
  // Dateien laufen als Strom durch; nur diese Routen nehmen den Inhaltstyp an
  app.addContentTypeParser("application/octet-stream", (_req, payload, done) => done(null, payload));
  snapshotRoutes(app, { db });
  stockRoutes(app, { db });
  const stores = new Stores(storage);
  const odata = new ODataService(model, db);
  operationRoutes(app, { db, odata, stores, config });
  customerRoutes(app, { db });
  counterRoutes(app, { db, config, odata });
  photoRoutes(app, { db, stores, storage });
  mobileReceiptRoutes(app, { db, stores, storage });
  pushRoutes(app, { db, config });
  app.addHook("onClose", () => { closePush(config); });
}
