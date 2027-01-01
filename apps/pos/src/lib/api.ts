import { request } from "nexora/ui/service/Api";
import { confirmPerson } from "#portal/lib/feedback";

const C = "/api/v1/cash";
export interface Register {
  id: string; code: string; name: string; serialNumber: string; mode: "training" | "live"; active: boolean; receiptFooter: string; /** Adresse als QR-Code unten auf dem Bon */ receiptLink: string; receiptLinkText: string; /** Kunden laden den Bon über einen QR-Code */ receiptDownload: boolean; /** Coupons als eigener Zettel statt unter dem Bon */ couponCut: boolean; liveSince: string | null; reportedOn: string | null; version: number;
  tse: { provider: string | null; environment: string | null; ready: boolean; serial: string; started: boolean }; shift: { id: string; number: number; training: boolean; openedAt: string; openedBy: string } | null;
}
export interface Product { id: string; number: string; /** Kurznummer zum Eintippen */ plu?: string | null; manufacturerNumber?: string; name: string; unit: string; gtin: string | null; serial: boolean; available: string | null; gross: string; groupId: string | null; /** Normalpreis während einer Aktion */ regular?: string | null; /** letzter Tag der Aktion */ until?: string | null }
export interface Group { id: string; name: string; /** Untergruppen */ children?: Group[] }
export interface Customer { id: string; number: string; name: string; street: string; postalCode: string; city: string }
export interface NewCustomer { kind: "person" | "company"; name?: string; firstName?: string; lastName?: string; phone?: string; email?: string; street?: string; postalCode?: string; city?: string; separate?: boolean }
export interface OpenInvoice { id: string; number: string; partnerName: string; date: string; dueOn: string | null; open: string }
export type Method = "cash" | "card";
export interface Receipt {
  id: string; number: number; kind: string; status: string; training: boolean; finishedAt: string; operator: string; gross: string; /** gewährter Rabatt, in gross schon abgezogen */ discount: string; tendered: string | null; change: string | null; partnerName: string; invoiceNumber: string; registerId: string; registerCode: string;
  reversesNumber: number | null; voidedBy: number | null; note: string; voidable: boolean; returnable: boolean; email: string; tse: { state: string }; lines: { position: number; businessCase: string; name: string; quantity: string; unit: string; gross: string; discount: string; productId: string | null; /** noch nicht zurückgegeben */ left: string; serials: string[] }[]; payments: { method: Method; amount: string }[];
  /** vor eingelösten Gutscheinen */ total: string; /** `sold` = auf diesem Beleg ausgegeben, sonst eingelöst */ vouchers: { id: string; position: number; sold: boolean; hint: string; amount: string; balance: string; expiresOn: string }[];
  /** Abholschein für die Warenausgabe */ pickup: { id: string; number: string; status: string } | null; slip: { id: string; number: string; seller: string } | null; orderNumber: string | null;
}
export interface ReceiptRow { id: string; number: number; kind: string; status: string; training: boolean; finishedAt: string; gross: string; partnerName: string; invoiceNumber: string; operator: string; tseState: string; method: Method | "split" | null; voided: boolean }
export interface Redeemed { code: string; balance: string; /** hier eingelöst */ amount: string; left: string }
/** `gross` ist der Preis der Ware; `due` bleibt nach Gutscheinen zu zahlen, verkaufte Gutscheine eingeschlossen */
/** `problem`: zählt noch nicht, etwa weil der Mindesteinkauf fehlt */
export interface CouponUsed { title: string; hint: string; amount: string; problem: string | null }
export interface Coupon {
  id: string; kind: "advert" | "coupon"; title: string; text: string; percent: string | null; amount: string | null; minimum: string; groupId: string | null; group: string; excludesReduced: boolean; singleUse: boolean; code: string | null; validDays: number | null; validTo: string | null;
  printFrom: string | null; printTo: string | null; printMinimum: string; status: "active" | "ended" | "blocked"; state: "planned" | "active" | "ended" | "blocked"; /** schon gedruckt oder eingelöst: Wert und Bedingungen stehen fest */ fixed: boolean; printed: number; used: number; granted: string; revenue: string; createdBy: string; version: number;
}
export interface CouponInfo { title: string; value: string; terms: string[]; validTo: string; training: boolean; problem: string | null; receipt: string | null; hint: string }
export interface Preview { net: string; tax: string; gross: string; discount: string; needsCustomer: boolean; voucherSales: string; redeemed: Redeemed[]; due: string; /** Nachlass aus dem Coupon, schon im Rabatt enthalten */ coupon: CouponUsed | null; /** `item` = Stelle auf dem Bon, null bei Auftrag und Anzahlung; ein Paket hat mehrere Zeilen */ lines: { item: number | null; name: string; quantity: string; unit: string; gross: string; discount: string }[] }
export interface Shift {
  id: string; registerId: string; number: number; training: boolean; openedAt: string; openedBy: string; opening: string; closedAt: string | null; closedBy: string; expected: string; counted: string | null; difference: string | null; note: string;
  counts: { sales: number; voids: number; aborted: number; unsigned: number }; summary: { cases: { businessCase: string; taxRate: string; taxKey: number; gross: string }[]; revenue: string; cash: string; card: string };
}
export interface ShiftRow { id: string; number: number; training: boolean; openedAt: string; closedAt: string | null; closedBy: string; expected: string; counted: string | null; revenue: string }
export interface Qr { size: number; path: string }
/** Nachlass: entweder Prozent oder Betrag mit Steuer */
export interface Discount { percent?: string; gross?: string }
export interface BonLine { text?: string; right?: string; bold?: boolean; big?: boolean; center?: boolean; rule?: true; double?: boolean; space?: true; qr?: Qr; caption?: string; barcode?: { text: string; widths: number[] }; logo?: string; cells?: string[]; /** Papier schneiden */ cut?: true }
export interface Bon { title: string; lines: BonLine[] }
export interface Page<T> { value: T[]; more: boolean }

/** Auswertung eines Zeitraums; Beträge brutto, Rückgaben und Stornos sind abgezogen */
export interface Report {
  revenue: string; net: string; sales: number; average: string; cash: string; card: string; returns: string;
  hours: { hour: number; gross: string; sales: number }[]; days: { day: string; gross: string; sales: number }[]; groups: { name: string; gross: string }[]; operators: { name: string; gross: string; sales: number }[]; /** Verkäufer, deren Kaufzettel bezahlt wurden */ sellers: { name: string; gross: string; sales: number }[]; /** ausstehende Gutscheine */ vouchers: { count: number; balance: string };
  products: { number: string; name: string; quantity: string; unit: string; gross: string }[];
}

/** `card` = Teil, der bei Barzahlung am Kartengerät bezahlt wird */
export type Pay = { payment: Method; tendered?: string; card?: string };
export type TaxClass = "standard" | "reduced";
export interface SaleItem { productId?: string; quantity: string; serials?: string[]; discountPercent?: string; discountGross?: string; name?: string; gross?: string; taxClass?: TaxClass; unit?: string }
export interface SaleBody {
  items?: SaleItem[]; discount?: Discount; partnerId?: string; customer?: NewCustomer; /** einzulösen */ vouchers?: string[]; /** höchstens ein Coupon */ coupon?: string; /** Beträge neuer Gutscheine */ voucherSales?: string[]; slipId?: string; pickup?: boolean; pickupNote?: string;
  order?: { orderId: string; items: { salesItemId: string; quantity: string; serials?: string[] }[] }; deposit?: { orderId: string; gross: string };
}

/** Artikelauskunft */
export interface ProductInfo {
  id: string; number: string; name: string; description: string; unit: string; manufacturer: string; manufacturerNumber: string; gtin: string; group: string; stocked: boolean; serial: boolean; active: boolean; /** an der Kasse verkäuflich */ forShop: boolean; gross: string; available: string | null; reserved: string | null; onOrder: string | null;
  locations: { code: string; name: string; quantity: string }[]; incoming: { expectedOn: string | null; quantity: string }[]; components: { number: string; name: string; quantity: string; unit: string }[];
  regular: string | null; until: string | null; /** Garantie des Herstellers */ warrantyMonths: number | null; /** am Lager aus derselben Warengruppe */ alternatives: { id: string; number: string; name: string; unit: string; available: string; gross: string }[];
}
/** Verkaufte Position zum Nachweis ohne Bon */
export interface Purchase { receiptId: string; receipt: string; registerId: string; training: boolean; voided: boolean; at: string; position: number; number: string; name: string; quantity: string; /** noch nicht zurückgegeben */ left: string; unit: string; gross: string; serials: string[]; customer: string; invoice: string; warrantyUntil: string | null }
/** Ladenpreis; mit Enddatum eine Aktion */
/** Aktion im Laden; der Server leitet den Zustand aus Freigabe und Datum ab */
export interface Promotion { id: string; title: string; validFrom: string; validTo: string; note: string; status: "draft" | "planned" | "active" | "ended"; count: number; releasedAt: string | null; releasedBy: string; createdBy: string; version: number }
export interface PromotionItem { id: string; productId: string; number: string; plu: string; gtin: string; name: string; unit: string; group: string; gross: string; regular: string; lowest: string; percent: string; planned: string | null; available: string | null; problem: string | null; conflict: string | null }
export type PromotionFull = Promotion & { items: PromotionItem[] };
interface PromotionFigures { quantity: string; revenue: string; saved: string; before: string; margin?: string | null; marginPercent?: string | null }
export interface PromotionReport {
  from: string; to: string; until: string; beforeFrom: string; beforeTo: string; receipts: number; totals: PromotionFigures;
  rows: (PromotionFigures & { promotionId: string; promotion: string; number: string; plu: string; name: string; unit: string; gross: string; regular: string; planned: string | null; change: string | null; available: string | null })[];
}
export interface ShopPrice { /** gehört zu einer Aktion und endet mit ihr */ promotionId: string | null; id: string; productId: string; number: string; name: string; gross: string; regular: string; validFrom: string; validTo: string | null; status: "active" | "planned" | "ended"; note: string; createdBy: string; version: number }
/** Kaufzettel vom Verkäuferplatz */
export interface SlipRow { id: string; number: string; status: "open" | "paid" | "cancelled"; partnerId: string | null; customerName: string; customerNumber: string | null; pickup: boolean; note: string; discountPercent: string | null; discountGross: string | null; gross: string; seller: string; createdAt: string; version: number; receiptId: string | null; receipt: string | null; positions: number }
export interface SlipItem { position: number; productId: string | null; number: string; gtin: string; name: string; ownName: boolean; ownPrice: boolean; quantity: string; unit: string; unitGross: string; gross: string; taxClass: TaxClass | null; discountPercent: string | null; discountGross: string | null; serials: string[]; serial: boolean; available: string | null; location: string }
export interface Slip extends SlipRow { items: SlipItem[] }
export interface SlipBody { items: SaleItem[]; discount?: Discount; partnerId?: string; customerName?: string; pickup?: boolean; note?: string }
/** Abholschein der Warenausgabe */
export interface PickupRow { id: string; number: string; status: "open" | "done" | "cancelled"; receiptId: string; receipt: string; training: boolean; customerName: string; note: string; collectedBy: string; doneAt: string | null; doneBy: string; createdBy: string; createdAt: string; version: number }
export interface Pickup extends PickupRow { items: { position: number; number: string; gtin: string; name: string; quantity: string; unit: string; serials: string[]; location: string }[] }
export interface OrderRow { id: string; number: string; partnerId: string; partnerName: string; phone: string; date: string; deliveryDate: string | null; gross: string; goods: boolean; /** alles Offene liegt bereit */ ready: boolean }
export interface OrderItem { id: string; productId: string | null; number: string; name: string; unit: string; serial: boolean; quantity: string; delivered: string; open: string; /** jetzt da */ ready: string; onOrder: string; expectedOn: string | null }
export interface Order extends OrderRow { items: OrderItem[]; advances: { id: string; number: string; gross: string; open: string }[] }
/** Den ganzen Code zeigt nur der gedruckte Gutschein; `hint` sind die letzten vier Ziffern */
export interface VoucherRow { id: string; hint: string; training: boolean; origin: "sale" | "refund"; amount: string; balance: string; expiresOn: string; blocked: boolean; note: string; version: number; createdAt: string; receipt: string; receiptId: string; status: "active" | "empty" | "expired" | "blocked" }
export interface Voucher extends VoucherRow { entries: { receiptId: string; receipt: string; kind: string; at: string; amount: string; operator: string }[] }
export type ScanHit = { type: "slip" | "pickup" | "voucher" | "coupon" | "receipt" | "order" | "product"; id: string };
const list = async <T>(url: string) => (await request<{ value: T[] }>("GET", url)).value, search = (q: string) => encodeURIComponent(q);
const match = (version: number) => ({ "If-Match": `W/"${version}"` }), paged = <T>(path: string, q: string, status = "", skip = 0) => request<Page<T>>("GET", `${C}/${path}?q=${search(q)}${status && `&status=${status}`}&skip=${skip}`), print = (path: string) => request<Bon>("GET", `${C}/${path}/print`);

type PromotionScope = { id: string } | { from: string; to: string };
const reportUrl = (x: PromotionScope, format = "json") => ("id" in x ? `${C}/promotions/${x.id}/report?format=${format}` : `${C}/promotions/report?from=${x.from}&to=${x.to}&format=${format}`);
/** Adressen fertiger Dateien: Der Browser öffnet sie im eigenen Fenster und druckt von dort */
export const file = { promotionReport: reportUrl, scanList: (filter: Record<string, string>) => `${C}/scan-list?${new URLSearchParams({ ...filter, format: "pdf" }).toString()}` };
export const api = {
  registers: () => list<Register>(`${C}/registers`),
  register: (id: string) => request<Register>("GET", `${C}/registers/${id}`),
  create: (body: { code: string; name: string }) => request<Register>("POST", `${C}/registers`, body),
  change: (r: Register, body: object) => request<Register>("PATCH", `${C}/registers/${r.id}`, body, match(r.version)),
  tse: (id: string, body: object) => request<Register>("POST", `${C}/registers/${id}/tse`, body),
  live: (id: string) => request<Register>("POST", `${C}/registers/${id}/live`),
  open: (id: string) => request<Register>("POST", `${C}/registers/${id}/open`),
  close: (id: string, body: { counted: string; note: string; denominations?: Record<string, number> }) => request<Shift>("POST", `${C}/registers/${id}/close`, body),
  shift: (id: string) => request<Shift>("GET", `${C}/shifts/${id}`),
  shifts: (id: string, skip = 0) => request<Page<ShiftRow>>("GET", `${C}/registers/${id}/shifts?skip=${skip}`),
  products: (q: string, groupId = "") => list<Product>(`${C}/products?q=${search(q)}${groupId && `&groupId=${groupId}`}`),
  groups: () => request<{ value: Group[]; ungrouped: boolean }>("GET", `${C}/product-groups`),
  serials: (id: string) => list<{ number: string; location: string }>(`${C}/products/${id}/serials`),
  customers: (q: string) => list<Customer>(`${C}/customers?q=${search(q)}`),
  invoices: (q: string) => list<OpenInvoice>(`${C}/invoices?q=${search(q)}`),
  preview: (registerId: string, body: SaleBody) => request<Preview>("POST", `${C}/preview`, { ...body, registerId }),
  /** Preise am Verkäuferplatz: wie beim Verkauf gerechnet, aber auch für Ware, die gerade nicht da ist */
  quote: async (body: SaleBody): Promise<Preview> => { const q = await request<Pick<Preview, "lines" | "gross" | "discount">>("POST", `${C}/quote`, body); return { ...q, net: "", tax: "", needsCustomer: false, voucherSales: "0.00", redeemed: [], coupon: null, due: q.gross }; },
  product: (id: string) => request<ProductInfo>("GET", `${C}/products/${id}`),
  scan: (code: string) => request<ScanHit>("GET", `${C}/scan?code=${search(code)}`),
  slips: (q: string, status: string, skip = 0) => paged<SlipRow>("slips", q, status, skip),
  slip: (id: string) => request<Slip>("GET", `${C}/slips/${id}`),
  saveSlip: (body: SlipBody, known?: { id: string; version: number }) => (known ? request<Slip>("PUT", `${C}/slips/${known.id}`, body, match(known.version)) : request<Slip>("POST", `${C}/slips`, body)),
  cancelSlip: (s: Pick<SlipRow, "id" | "version">) => request<Slip>("POST", `${C}/slips/${s.id}/cancel`, {}, match(s.version)),
  slipBon: (id: string) => print(`slips/${id}`),
  pickups: (q: string, status: string, skip = 0) => paged<PickupRow>("pickups", q, status, skip),
  pickup: (id: string) => request<Pickup>("GET", `${C}/pickups/${id}`),
  handOut: (p: PickupRow, body: { collectedBy: string; note?: string }) => request<Pickup>("POST", `${C}/pickups/${p.id}/hand-out`, body, match(p.version)),
  pickupBon: (id: string) => print(`pickups/${id}`),
  orders: (q: string, _status = "", skip = 0) => paged<OrderRow>("orders", q, "", skip),
  order: (id: string) => request<Order>("GET", `${C}/orders/${id}`),
  createOrder: (body: { items: SaleItem[]; discount?: Discount; partnerId?: string; customer?: NewCustomer; deliveryDate?: string; note?: string }) => request<Order>("POST", `${C}/orders`, body),
  orderBon: (id: string) => print(`orders/${id}`),
  purchases: (q: string, skip = 0) => paged<Purchase>("purchases", q, "", skip),
  prices: (q: string, status: string, skip = 0) => paged<ShopPrice>("prices", q, status, skip),
  addPrice: (body: { productId: string; gross: string; validFrom: string; validTo?: string; note?: string }) => request<ShopPrice>("POST", `${C}/prices`, body),
  promotions: (q: string, status: string, skip = 0) => paged<Promotion>("promotions", q, status, skip),
  coupons: (q: string, status: string, skip = 0) => paged<Coupon>("coupons", q, status, skip),
  coupon: (id: string) => request<Coupon>("GET", `${C}/coupons/${id}`),
  addCoupon: (body: object) => request<Coupon>("POST", `${C}/coupons`, body),
  changeCoupon: (a: Coupon, body: object) => request<Coupon>("PATCH", `${C}/coupons/${a.id}`, body, match(a.version)),
  dropCoupon: (a: Coupon) => request<undefined>("DELETE", `${C}/coupons/${a.id}`, undefined, match(a.version)),
  couponStatus: (a: Coupon, status: Coupon["status"]) => request<Coupon>("POST", `${C}/coupons/${a.id}/status`, { status }, match(a.version)),
  handOutCoupon: (id: string) => request<{ id: string }>("POST", `${C}/coupons/${id}/hand-out`),
  couponBon: (id: string) => print(`coupon-prints/${id}`),
  findCoupon: (code: string) => request<CouponInfo>("POST", `${C}/coupons/lookup`, { code }),
  promotion: (id: string) => request<PromotionFull>("GET", `${C}/promotions/${id}`),
  addPromotion: (body: object) => request<PromotionFull>("POST", `${C}/promotions`, body),
  changePromotion: (a: Promotion, body: object) => request<PromotionFull>("PATCH", `${C}/promotions/${a.id}`, body, match(a.version)),
  dropPromotion: (a: Promotion) => request<undefined>("DELETE", `${C}/promotions/${a.id}`, undefined, match(a.version)),
  releasePromotion: (a: Promotion) => request<PromotionFull>("POST", `${C}/promotions/${a.id}/release`, undefined, match(a.version)),
  endPromotion: (a: Promotion) => request<PromotionFull>("POST", `${C}/promotions/${a.id}/end`, undefined, match(a.version)),
  addPromotionItems: (a: Promotion, body: object) => request<PromotionFull>("POST", `${C}/promotions/${a.id}/items`, body, match(a.version)),
  changePromotionItem: (a: Promotion, item: string, body: object) => request<PromotionFull>("PATCH", `${C}/promotions/${a.id}/items/${item}`, body, match(a.version)),
  dropPromotionItem: (a: Promotion, item: string) => request<PromotionFull>("DELETE", `${C}/promotions/${a.id}/items/${item}`, undefined, match(a.version)),
  promotionReport: (scope: PromotionScope) => request<PromotionReport>("GET", reportUrl(scope)),
  endPrice: (p: ShopPrice) => request<undefined>("POST", `${C}/prices/${p.id}/end`, {}, match(p.version)),
  vouchers: (q: string, _status = "", skip = 0) => paged<VoucherRow>("vouchers", q, "", skip),
  voucher: (id: string) => request<Voucher>("GET", `${C}/vouchers/${id}`),
  findVoucher: (code: string) => request<Voucher>("POST", `${C}/vouchers/lookup`, { code }),
  changeVoucher: (v: VoucherRow, body: { blocked?: boolean; note?: string }) => request<Voucher>("PATCH", `${C}/vouchers/${v.id}`, body, match(v.version)),
  voucherBon: (id: string) => print(`vouchers/${id}`),
  start: (id: string, receipt: string) => request("POST", `${C}/registers/${id}/receipts/${receipt}/start`),
  abort: (id: string, receipt: string) => request("POST", `${C}/registers/${id}/receipts/${receipt}/abort`),
  sale: (id: string, receipt: string, body: SaleBody & Pay) => request<Receipt>("PUT", `${C}/registers/${id}/receipts/${receipt}/sale`, body),
  payInvoice: (id: string, receipt: string, body: { invoiceId: string; amount: string; vouchers?: string[] } & Pay) => request<Receipt>("PUT", `${C}/registers/${id}/receipts/${receipt}/invoice`, body),
  move: (id: string, receipt: string, body: { type: string; amount: string; note: string }) => request<Receipt>("PUT", `${C}/registers/${id}/receipts/${receipt}/movement`, body),
  void: (id: string, receipt: string, body: { receiptId: string; reason: string; goods: string }) => request<Receipt>("PUT", `${C}/registers/${id}/receipts/${receipt}/void`, body),
  giveBack: (id: string, receipt: string, body: { receiptId: string; reason: string; goods: string; payment: Method | "voucher"; items: { position: number; quantity: string; serials?: string[] }[] }) => request<Receipt>("PUT", `${C}/registers/${id}/receipts/${receipt}/return`, body),
  link: (id: string) => request<{ url: string; qr: Qr; expiresOn: string }>("POST", `${C}/receipts/${id}/link`),
  mail: (id: string, body: { operationId: string; recipient: string; confirmUndeliverable?: boolean }) => request<{ status: string; recipient: string }>("POST", `${C}/receipts/${id}/mail`, body),
  report: (id: string, from: string, to: string) => request<Report>("GET", `${C}/registers/${id}/report?from=${from}&to=${to}`),
  pin: () => request<{ set: boolean }>("GET", `${C}/pin`),
  setPin: (pin: string) => request("PUT", `${C}/pin`, { pin }),
  dropPin: () => request("DELETE", `${C}/pin`),
  unlock: (pin: string) => request("POST", `${C}/unlock`, { pin }),
  receipts: (id: string, q: string, skip = 0) => request<Page<ReceiptRow>>("GET", `${C}/registers/${id}/receipts?q=${search(q)}&skip=${skip}`),
  receipt: (id: string) => request<Receipt>("GET", `${C}/receipts/${id}`),
  receiptBon: (id: string, copy: boolean) => request<Bon>("GET", `${C}/receipts/${id}/print?copy=${copy ? 1 : 0}`),
  giftBon: (id: string) => request<Bon>("GET", `${C}/receipts/${id}/print?gift=1`),
  shiftBon: (id: string) => request<Bon>("GET", `${C}/shifts/${id}/print`),
  askTse: (id: string, body: { from: string; to: string }) => request<{ id: string }>("POST", `${C}/registers/${id}/tse-exports`, body),
  tseState: (id: string, file: string) => request<{ state: string }>("GET", `${C}/registers/${id}/tse-exports/${file}`),
};
/** Dateien lädt der Browser selbst. Verlangt der Server vorher eine Bestätigung der Person, fragt sie die Kasse. */
async function download(url: string) {
  if (!(await request<{ fresh: boolean }>("GET", "/api/v1/me/confirm")).fresh && !(await confirmPerson())) return;
  const a = document.createElement("a");
  a.href = url; a.download = "";
  a.click();
}
export const downloadCash = (id: string, from: string, to: string) => download(`${C}/registers/${id}/export?from=${from}&to=${to}`);
export const downloadTse = (id: string, file: string) => download(`${C}/registers/${id}/tse-exports/${file}/file`);

const bare = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
/** Der Artikel zu einer ganzen Nummer: PLU, GTIN, Artikelnummer, sonst eindeutig die Herstellernummer */
export function exactProduct(hits: Product[], q: string): Product | undefined {
  const maker = bare(q).length > 2 ? hits.filter((p) => bare(p.manufacturerNumber ?? "") === bare(q)) : [];
  return hits.find((p) => p.plu === q) ?? hits.find((p) => p.gtin === q || p.number.toLowerCase() === q.toLowerCase()) ?? (maker.length === 1 ? maker[0] : undefined);
}
/** Auswahlliste mit „Warengruppe / Untergruppe“ */
export const flatGroups = (groups: Group[]): Group[] => groups.flatMap((g) => [g, ...(g.children ?? []).map((u) => ({ id: u.id, name: `${g.name} / ${u.name}` }))]);
