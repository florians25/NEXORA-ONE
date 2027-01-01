import { ServerError } from "../api.ts";
import type { App } from "../app.ts";
import { SEARCH, word } from "../format.ts";
import { canOpen, open } from "./open.ts";
import { openReceipt, openSeller } from "./cash.ts";
import { lookup, pickupCard, slipCard, voucherCard } from "./shop.ts";

const KIND = { ...SEARCH, claim: "Reklamation", delivery: "Lieferung", inboundDelivery: "Anlieferung", goodsReceipt: "Wareneingang", stockCount: "Zählliste", stockSerial: "Seriennummer", purchaseAgreement: "Rahmenvertrag", supplierInvoice: "Eingangsrechnung" };
/** Gescannter Strichcode: Passt genau ein Beleg, geht er sofort auf. `false` heißt: normal weitersuchen. */
export async function scan(app: App, code: string): Promise<boolean> {
  if (code.length < 2 || code.length > 300) return false;
  // Ohne das nötige Recht bleibt die gewöhnliche Suche
  const r = await app.run(async () => { try { return await app.api.get<{ value: { type: string; id: string; number: string }[] }>(`/api/v1/scan?code=${encodeURIComponent(code)}`); } catch (e) { if (e instanceof ServerError && (e.status === 403 || e.status === 404)) return { value: [] }; throw e; } });
  if (!r) return true;
  const hit = r.value[0];
  // Codes aus dem Laden: Kaufzettel, Abholschein, Gutschein, Kassenbeleg
  if (!hit && app.api.may("cash.sell") && /^(\d{7}|98\d{14}|[A-Za-z0-9]{1,12}-\d{1,9})$/.test(code)) {
    const shop = await lookup(app, code), show = shop && { slip: () => slipCard(app, shop.id, undefined, (a, s) => openSeller(a, s)), pickup: () => pickupCard(app, shop.id), voucher: () => voucherCard(app, shop.id), receipt: () => openReceipt(app, shop.id) }[shop.type];
    if (show) { await show(); return true; }
  }
  if (!hit || r.value.length > 1) return false;
  if (canOpen(hit.type)) await open(app, hit.type, hit.id); else app.say(`${word(KIND, hit.type)} ${hit.number || code} gibt es hier nicht als Maske. In der Weboberfläche geht der Beleg auf.`, "bad");
  return true;
}
