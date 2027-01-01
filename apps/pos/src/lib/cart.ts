import { api, type Customer, type Discount, type NewCustomer, type Preview, type Product, type SaleBody, type SaleItem, type Slip, type TaxClass } from "./api";
import { cents, text } from "./money";
import { recall, remember } from "./store";
import { t } from "#portal/lib/i18n";

// Der laufende Vorgang an Kasse und Verkäuferplatz und wie er zum Server geht

export interface Line { product: Product; quantity: string; serials: string[]; /** Prozent */ discount: string; /** oder Betrag auf die ganze Position */ less?: string; /** eigener Text und Preis dieser Position */ name?: string; price?: string; /** nur bei freien Positionen */ tax?: TaxClass }
export interface SlipRef { id: string; number: string; version: number; seller: string; gross: string; customerName: string; note: string }
export interface Cart {
  receiptId: string; lines: Line[]; partner?: Customer | undefined; customer?: NewCustomer | undefined; /** auf den ganzen Bon */ discount?: Discount;
  /** Beträge neuer Gutscheine */ sold?: string[]; /** einzulösende Gutscheine */ vouchers?: string[]; /** Code des Coupons auf die Ware */ coupon?: string;
  /** geladener Kaufzettel */ slip?: SlipRef; /** Die Warenausgabe gibt die Ware gegen Abholschein heraus */ pickup?: boolean; pickupNote?: string;
  /** statt eigener Positionen: Ware eines Kundenauftrags oder eine Anzahlung darauf */ order?: { id: string; number: string; partnerName: string; items: { salesItemId: string; quantity: string; serials?: string[] }[] }; deposit?: { orderId: string; number: string; partnerName: string; gross: string };
}
export interface Parked { cart: Cart; gross: string; at: string; shiftId: string }

export const emptyCart = (): Cart => ({ receiptId: crypto.randomUUID(), lines: [] });
export const titleOf = (l: Line) => l.name ?? l.product.name;
export const priceOf = (l: Line) => l.price ?? l.product.gross;
export const nameOf = (c: Cart) => c.partner?.name ?? c.customer?.name ?? (c.customer ? `${c.customer.firstName ?? ""} ${c.customer.lastName ?? ""}`.trim() : c.order?.partnerName ?? c.deposit?.partnerName ?? "");
/** Auftrag oder Anzahlung; dann gibt es keine eigenen Positionen */
export const docOf = (c: Cart) => c.order ?? c.deposit;
export const isFilled = (c: Cart) => c.lines.length > 0 || !!docOf(c) || !!c.sold?.length;
/** Ein Satz für Listen: woraus der Vorgang besteht */
export const describe = (c: Cart) => [...c.lines.map(titleOf), ...(docOf(c) ? [t(c.deposit ? "pos.depositFor" : "pos.orderOf", [docOf(c)!.number])] : []), ...(c.sold?.length ? [t("pos.voucher")] : [])].join(", ");
/** Vom Code eines Gutscheins stehen auf dem Bildschirm nur die letzten vier Ziffern */
export const hintOf = (code: string) => `… ${code.slice(-4)}`;

export const itemsOf = (c: Cart): SaleItem[] => c.lines.map((l) => ({ ...(l.tax ? { taxClass: l.tax, unit: l.product.unit } : { productId: l.product.id }), quantity: l.quantity, ...(l.name ? { name: l.name } : {}), ...(l.price ? { gross: l.price } : {}), ...(l.serials.length ? { serials: l.serials } : {}), ...(l.less ? { discountGross: l.less } : l.discount ? { discountPercent: l.discount } : {}) }));
const offOfCart = (c: Cart) => (c.discount?.percent || c.discount?.gross ? { discount: c.discount } : {});
/** Kaufzettel und Preisauskunft: nur Ware, Rabatt und ein schon bekannter Kunde */
export const quoteOf = (c: Cart) => ({ items: itemsOf(c), ...offOfCart(c), ...(c.partner ? { partnerId: c.partner.id } : {}) });
export const bodyOf = (c: Cart): SaleBody => ({
  ...(c.order ? { order: { orderId: c.order.id, items: c.order.items } } : c.deposit ? { deposit: { orderId: c.deposit.orderId, gross: c.deposit.gross } } : { ...(c.lines.length ? { items: itemsOf(c), ...offOfCart(c) } : {}), ...(c.partner ? { partnerId: c.partner.id } : c.customer ? { customer: c.customer } : {}) }),
  ...(c.sold?.length ? { voucherSales: c.sold } : {}), ...(c.vouchers?.length ? { vouchers: c.vouchers } : {}), ...(c.coupon && c.lines.length ? { coupon: c.coupon } : {}), ...(c.slip ? { slipId: c.slip.id } : {}),
  ...(c.pickup || c.slip ? { pickup: !!c.pickup } : {}), ...(c.pickup && c.pickupNote ? { pickupNote: c.pickupNote } : {}),
});

/** Mehr verlangt, als da ist: gleich beim Namen nennen, statt auf die Absage des Servers zu warten */
export const shortOf = (lines: Line[]) => lines.find((l) => l.product.available !== null && lines.filter((x) => x.product.id === l.product.id).reduce((n, x) => n + Number(x.quantity), 0) > Number(l.product.available));
/** Position, zu der noch Seriennummern fehlen, etwa aus einem Kaufzettel */
export const serialsMissing = (lines: Line[]) => lines.findIndex((l) => l.product.serial && l.serials.length !== Number(l.quantity));
const sumOf = (p: Preview, at: number, of: (l: Preview["lines"][number]) => bigint) => text(p.lines.filter((l) => l.item === at).reduce((n, l) => n + of(l), 0n));
/** Betrag der Position vor dem Rabatt, wie auf dem Bon; der Rabatt steht darunter */
export const fullOf = (p: Preview, at: number) => sumOf(p, at, (l) => cents(l.gross) + cents(l.discount)), offOf = (p: Preview, at: number) => sumOf(p, at, (l) => cents(l.discount));

const plain = (n: string) => String(Number(n));
/** Kaufzettel als laufender Vorgang. Gerechnet wird neu; der Betrag des Zettels dient nur dem Vergleich. */
export async function cartOf(s: Slip): Promise<Cart> {
  const lines = await Promise.all(s.items.map(async (i): Promise<Line> => {
    // Text und Preis des Artikels selbst: Daran erkennt die Maske, was nur für diesen Verkauf gilt
    const info = i.productId && (i.ownName || i.ownPrice) ? await api.product(i.productId) : undefined, percent = i.discountPercent ? plain(i.discountPercent) : "";
    return {
      product: { id: i.productId ?? crypto.randomUUID(), number: i.number, name: info?.name ?? i.name, unit: i.unit, gtin: i.gtin || null, serial: i.serial, available: i.available, gross: info?.gross ?? i.unitGross, groupId: null },
      quantity: plain(i.quantity), serials: i.serials, discount: percent, ...(i.discountGross ? { less: i.discountGross } : {}), ...(i.ownName || !i.productId ? { name: i.name } : {}), ...(i.ownPrice || !i.productId ? { price: i.unitGross } : {}), ...(i.productId ? {} : { tax: i.taxClass ?? "standard" }),
    };
  }));
  return {
    receiptId: crypto.randomUUID(), lines, slip: { id: s.id, number: s.number, version: s.version, seller: s.seller, gross: s.gross, customerName: s.customerName, note: s.note },
    ...(s.partnerId ? { partner: { id: s.partnerId, number: s.customerNumber ?? "", name: s.customerName, street: "", postalCode: "", city: "" } } : {}),
    ...(s.discountPercent ? { discount: { percent: plain(s.discountPercent) } } : s.discountGross ? { discount: { gross: s.discountGross } } : {}), ...(s.pickup ? { pickup: true, ...(s.note ? { pickupNote: s.note } : {}) } : {}),
  };
}

/** Übergabe zwischen den Seiten: Die nächste Seite holt sich beim Öffnen, was die vorige oder der Scanner gefunden hat */
export type Handover = { to: "sale" | "desk"; slipId: string } | { to: "sale"; cart: Cart } | { to: "sale"; voucher: true } | { to: "slips" | "pickups" | "orders" | "vouchers" | "receipts"; id: string };
/** was die Zielseite bekommt */ type Arrived<T extends Handover["to"]> = T extends "sale" ? { slipId: string } | { cart: Cart } | { voucher: true } : T extends "desk" ? { slipId: string } : { id: string };
export function goTo(h: Handover) { remember("handover", h); window.location.hash = `#/${h.to}`; }
export function arrived<T extends Handover["to"]>(to: T): Arrived<T> | undefined {
  const h = recall<Handover | null>("handover", null);
  if (h?.to !== to) return undefined;
  remember("handover", null);
  return h as unknown as Arrived<T>;
}
