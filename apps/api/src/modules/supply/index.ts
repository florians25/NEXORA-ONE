import type { FastifyInstance } from "fastify";
import type { Config } from "../../config.ts";
import type { Database } from "../../db.ts";
import type { Model } from "../../odata/edm.ts";
import { storageOf } from "../communication/index.ts";
import { Stores } from "../communication/storage.ts";
import { agreementModel, agreementPlugin } from "./agreements.ts";
import { claimModel, claimsPlugin } from "./claims.ts";
import { deliveriesPlugin, deliveryModel } from "./deliveries.ts";
import { inquiryModel, inquiryPlugin } from "./inquiries.ts";
import { partsFlowPlugin } from "./parts-flow.ts";
import { repliesPlugin } from "./replies.ts";
import { inboundModel, inboundPlugin } from "./inbound.ts";
import { invoiceModel, supplierInvoicesPlugin } from "./invoices.ts";
import { purchasingModel, purchasingPlugin } from "./purchasing.ts";
import { supplierLinkPlugin } from "./supplier-link.ts";
import { stockModel, stockPlugin } from "./stock.ts";

/** Einkauf und Lager: Bestand, Bestellung, Wareneingang, Lieferung, Eingangsrechnung */
export async function supplyPlugin(app: FastifyInstance, { db, config, model }: { db: Database; config: Config; model: Model }) {
  const storage = storageOf(config);
  await app.register(stockPlugin, { db });
  await app.register(purchasingPlugin, { db, config });
  await app.register(inboundPlugin, { db });
  await app.register(supplierLinkPlugin, { db, config });
  await app.register(inquiryPlugin, { db, config });
  await app.register(agreementPlugin, { db, config });
  await app.register(deliveriesPlugin, { db });
  await app.register(claimsPlugin, { db });
  await app.register(partsFlowPlugin, { db });
  await app.register(repliesPlugin, { db, config, model });
  await app.register(supplierInvoicesPlugin, { db, stores: new Stores(storage), storage });
}
export const supplyModel: Model = { ...stockModel, ...purchasingModel, ...inboundModel, ...inquiryModel, ...agreementModel, ...deliveryModel, ...invoiceModel, ...claimModel };
