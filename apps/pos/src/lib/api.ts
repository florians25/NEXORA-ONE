import { request } from "nexora/ui/service/Api";
import { confirmPerson } from "#portal/lib/feedback";

const C = "/api/v1/cash";
export interface Register {
  id: string; code: string; name: string; serialNumber: string; mode: "training" | "live"; active: boolean; receiptFooter: string; liveSince: string | null; reportedOn: string | null; version: number;
  tse: { provider: string | null; environment: string | null; ready: boolean; serial: string; started: boolean }; shift: { id: string; number: number; training: boolean; openedAt: string; openedBy: string } | null;
}
export interface Product { id: string; number: string; name: string; unit: string; gtin: string | null; serial: boolean; available: string | null; gross: string; groupId: string | null }
export interface Group { id: string; name: string }
export interface Customer { id: string; number: string; name: string; street: string; postalCode: string; city: string }
export interface NewCustomer { kind: "person" | "company"; name?: string; firstName?: string; lastName?: string; phone?: string; email?: string; street?: string; postalCode?: string; city?: string; separate?: boolean }
export interface OpenInvoice { id: string; number: string; partnerName: string; date: string; dueOn: string | null; open: string }
export type Method = "cash" | "card";
export interface Receipt {
  id: string; number: number; kind: string; status: string; training: boolean; finishedAt: string; operator: string; gross: string; tendered: string | null; change: string | null; partnerName: string; invoiceNumber: string;
  reversesNumber: number | null; voidedBy: number | null; note: string; voidable: boolean; tse: { state: string }; lines: { position: number; name: string; quantity: string; unit: string; gross: string; productId: string | null }[]; payments: { method: Method; amount: string }[];
}
export interface ReceiptRow { id: string; number: number; kind: string; status: string; training: boolean; finishedAt: string; gross: string; partnerName: string; invoiceNumber: string; operator: string; tseState: string; method: Method | null; voided: boolean }
export interface Preview { net: string; tax: string; gross: string; needsCustomer: boolean; /** `item` = Stelle auf dem Bon; ein Paket hat mehrere Zeilen */ lines: { item: number; name: string; quantity: string; unit: string; gross: string }[] }
export interface Shift {
  id: string; registerId: string; number: number; training: boolean; openedAt: string; openedBy: string; opening: string; closedAt: string | null; closedBy: string; expected: string; counted: string | null; difference: string | null; note: string;
  counts: { sales: number; voids: number; aborted: number; unsigned: number }; summary: { cases: { businessCase: string; taxRate: string; taxKey: number; gross: string }[]; revenue: string; cash: string; card: string };
}
export interface ShiftRow { id: string; number: number; training: boolean; openedAt: string; closedAt: string | null; closedBy: string; expected: string; counted: string | null; revenue: string }
export interface BonLine { text?: string; right?: string; bold?: boolean; big?: boolean; center?: boolean; rule?: true; space?: true; qr?: { size: number; path: string } }
export interface Bon { title: string; lines: BonLine[] }
export interface Page<T> { value: T[]; more: boolean }

type Pay = { payment: Method; tendered?: string };
export type SaleBody = { items: { productId: string; quantity: string; serials?: string[]; discountPercent?: string }[]; partnerId?: string; customer?: NewCustomer };
const list = async <T>(url: string) => (await request<{ value: T[] }>("GET", url)).value, search = (q: string) => encodeURIComponent(q);

export const api = {
  registers: () => list<Register>(`${C}/registers`),
  register: (id: string) => request<Register>("GET", `${C}/registers/${id}`),
  create: (body: { code: string; name: string }) => request<Register>("POST", `${C}/registers`, body),
  change: (r: Register, body: object) => request<Register>("PATCH", `${C}/registers/${r.id}`, body, { "If-Match": `W/"${r.version}"` }),
  tse: (id: string, body: object) => request<Register>("POST", `${C}/registers/${id}/tse`, body),
  live: (id: string) => request<Register>("POST", `${C}/registers/${id}/live`),
  open: (id: string) => request<Register>("POST", `${C}/registers/${id}/open`),
  close: (id: string, body: { counted: string; note: string }) => request<Shift>("POST", `${C}/registers/${id}/close`, body),
  shift: (id: string) => request<Shift>("GET", `${C}/shifts/${id}`),
  shifts: (id: string, skip = 0) => request<Page<ShiftRow>>("GET", `${C}/registers/${id}/shifts?skip=${skip}`),
  products: (q: string, groupId = "") => list<Product>(`${C}/products?q=${search(q)}${groupId && `&groupId=${groupId}`}`),
  groups: () => request<{ value: Group[]; ungrouped: boolean }>("GET", `${C}/product-groups`),
  serials: (id: string) => list<{ number: string; location: string }>(`${C}/products/${id}/serials`),
  customers: (q: string) => list<Customer>(`${C}/customers?q=${search(q)}`),
  invoices: (q: string) => list<OpenInvoice>(`${C}/invoices?q=${search(q)}`),
  preview: (body: SaleBody) => request<Preview>("POST", `${C}/preview`, body),
  start: (id: string, receipt: string) => request("POST", `${C}/registers/${id}/receipts/${receipt}/start`),
  abort: (id: string, receipt: string) => request("POST", `${C}/registers/${id}/receipts/${receipt}/abort`),
  sale: (id: string, receipt: string, body: SaleBody & Pay) => request<Receipt>("PUT", `${C}/registers/${id}/receipts/${receipt}/sale`, body),
  payInvoice: (id: string, receipt: string, body: { invoiceId: string; amount: string } & Pay) => request<Receipt>("PUT", `${C}/registers/${id}/receipts/${receipt}/invoice`, body),
  move: (id: string, receipt: string, body: { type: string; amount: string; note: string }) => request<Receipt>("PUT", `${C}/registers/${id}/receipts/${receipt}/movement`, body),
  void: (id: string, receipt: string, body: { receiptId: string; reason: string; goods: string }) => request<Receipt>("PUT", `${C}/registers/${id}/receipts/${receipt}/void`, body),
  receipts: (id: string, q: string, skip = 0) => request<Page<ReceiptRow>>("GET", `${C}/registers/${id}/receipts?q=${search(q)}&skip=${skip}`),
  receipt: (id: string) => request<Receipt>("GET", `${C}/receipts/${id}`),
  receiptBon: (id: string, copy: boolean) => request<Bon>("GET", `${C}/receipts/${id}/print?copy=${copy ? 1 : 0}`),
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
