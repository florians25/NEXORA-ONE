export interface StockProduct { id: string; number: string; name: string; unit: string; tracking: string; available: string; minimumStock: string; targetStock: string; locationId: string | null; planningVersion: number; balances: { locationId: string; code: string; name: string; state: string; quantity: string; batch: string | null }[] }
export interface Serial {
	id: string; number: string; productId: string; productName: string; status: string; state: string | null; locationId: string | null; partnerId: string | null; ownerName: string | null; warrantyUntil: string | null; ciId: string | null; version: number;
	links: { type: string; id: string; number: string; label: string; at: string }[]; movements: { documentType: string; documentId: string }[];
}
export interface PurchaseItem {
	references: Reference[]; id: string; position: number; productId: string | null; productNumber: string | null; tracking: string; stocked: boolean; supplierNumber: string; manufacturerNumber: string; name: string; description: string; quantity: string; unit: string; unitPrice: string; discountPercent: string; taxClass: string;
	expectedOn: string | null; confirmedQuantity: string | null; confirmedOn: string | null; confirmedPrice: string | null; salesItemId: string | null; received: string; returned: string; announced: string; open: string; costCenterId: string | null; costCenter: string | null;
	netAmount: string; invoiced: string; closedQuantity: string; closeReason: string; salesDocumentId: string | null; salesNumber: string | null; agreementId: string | null; agreementNumber: string | null; agreementOffer: { id: string; number: string; unitPrice: string } | null;
}
/** Rahmenvereinbarung mit Fortschritt je Position; `phase` ist die Lage in Worten */
export interface AgreementItem { id: string; position: number; productId: string | null; productNumber: string | null; name: string; description: string; manufacturerNumber: string; quantity: string; unit: string; unitPrice: string; netAmount: string; called: string; delivered: string; open: string }
export interface Agreement extends Replies {
	id: string; version: number; number: string; status: string; phase: string; callable: boolean; supplierId: string; supplierName: string; supplierReference: string; validFrom: string; validTo: string | null; note: string; internalNote: string; closeReason: string; total: string; openTotal: string; approvalLimit: string | null;
	items: AgreementItem[]; orders: { id: string; number: string; status: string }[]; mails: SupplierMail[]; supplierEmail: string;
}
/** Versandnachweis an Bestellung oder Anfrage; `revision`: versendete Fassung des Belegs */
export interface SupplierMail { id: string; recipient: string; status: string; detail: string; bounce: string; sentAt: string | null; createdAt: string; createdBy: string; revision: number; kind: "document" | "cancelled" }
/** Antwort eines Lieferanten; `ref` nennt bei Anfragen den angefragten Lieferanten */
export interface ReplyFile { id: string; fileName: string; mimeType: string; size: number; scanStatus: string; documentId: string | null; documentNumber: string | null }
export interface SupplierReply { id: string; version: number; ref: string; from: string; fromName: string; subject: string; body: string; automatic: boolean; receivedAt: string; readAt: string | null; readBy: string; files: ReplyFile[] }
/** Nachricht, die erst nach einer Entscheidung am Beleg steht */
export interface PendingReply { id: string; version: number; ref: string; from: string; fromName: string; subject: string; body: string; reason: string; attachmentCount: number; receivedAt: string }
export interface Replies { replies: SupplierReply[]; pendingReplies: PendingReply[] }
export interface PurchaseOrder extends Replies {
	mails: SupplierMail[]; supplierEmail: string;
	id: string; number: string; revision: number; version: number; status: string; supplierId: string; supplierName: string; contactId: string | null; expectedOn: string | null; paymentTermId: string | null; note: string; internalNote: string; netTotal: string; orderDate: string; totals: { net: string; taxes: { rate: string; net: string; tax: string }[]; gross: string };
	shipPartnerId: string | null; shipPartnerName: string | null; shipSiteId: string | null; salesDocumentId: string | null; salesNumber: string | null; confirmationNumber: string; confirmedOn: string | null; announcedOn: string | null; createdBy: string; approvedBy: string | null;
	orderedAt: string | null; receivedNet: string; invoicedNet: string; receivedPercent: number; openItems: number; items: PurchaseItem[]; references: Reference[]; inbound: { id: string; status: string }[]; receipts: { id: string }[]; invoices: { id: string }[];
}
export interface Receivable {
	id: string; number: string; status: string; supplierName: string; direct: boolean; defaultLocationId: string | null;
	items: { id: string; position: number; name: string; productNumber: string | null; unit: string; quantity: string; open: string; tracking: string; stocked: boolean; locationId: string | null; salesNumber: string | null; announced: string; references: Reference[] }[];
	inbound: { id: string; number: string; expectedOn: string | null; supplierNote: string; items: { orderItemId: string; quantity: string }[] }[];
}
export interface SupplyItem { id: string; productId: string; name: string; unit: string; tracking: string; open: string; reserved: string; onOrder: string; requested: string; available: string; uncovered: string; closed: string; planned: string; free: string; ordered: string; productNumber: string }
export interface Reservation { id: string; salesItemId: string; quantity: string; locationId: string; serial: string | null; batch: string | null; version: number }
export interface Fulfilment { id: string; number: string; title: string; partnerId: string; partnerName: string; siteId: string | null; contactId: string | null; status: string; items: SupplyItem[]; reservations: Reservation[]; deliveries: { status: string }[]; companions: Companion[]; completeOnly: boolean; ruleVersion: number }
/** Weiterer offener Auftrag desselben Kunden mit demselben Ziel */
export interface Companion { id: string; number: string; title: string; completeOnly: boolean; items: Pick<SupplyItem, "id" | "productNumber" | "name" | "unit" | "open" | "reserved" | "planned" | "free" | "available">[] }
export interface DeliveryItem { id: string; position: number; salesItemId: string; productId: string; name: string; quantity: string; unit: string; tracking: string; locationId: string; location: string; batch: string | null; ordered: string | null; returned: string; serials: { id: string; number: string; ciId: string | null; ciNumber: string | null; here: boolean }[] }
export interface Delivery {
	id: string; number: string; kind: string; status: string; version: number; partnerId: string; partnerName: string; siteId: string | null; contactId: string | null; salesDocumentId: string | null; receiptId: string | null; returnsId: string | null; note: string; internalNote: string; shipping: string; carrier: string;
	trackingNumber: string; packages: number | null; receiver: string | null; plannedOn: string | null; splitFromId: string | null; orders: { id: string; number: string }[]; items: DeliveryItem[]; siblings: { id: string }[]; returns: { id: string }[];
}
/** Kundenauftrag, Reparatur oder Serviceauftrag, für den bestellt wurde */
export interface Reference { kind: string; id: string; number: string; partner: string }
export interface Inbound {
	id: string; number: string; version: number; status: string; orderId: string; orderNumber: string; supplierName: string; expectedOn: string | null; supplierNote: string; carrier: string; trackingNumber: string; packages: number | null; note: string; splitFromId: string | null; receiptId: string | null;
	items: { id: string; orderItemId: string; position: number; name: string; unit: string; quantity: string; ordered: string; open: string; maximum: string; productNumber: string | null; supplierNumber: string; manufacturerNumber: string; serial: boolean; salesDocumentId: string | null; salesNumber: string | null }[]; siblings: { id: string }[];
}
export interface InvoiceItem { category: string; productId: string | null; costCenterId: string | null; name: string; description: string; quantity: string; unit: string; unitPrice: string; netAmount: string; taxRate: string; serviceFrom: string | null; serviceTo: string | null; orderItemId: string | null; orderId: string | null; orderNumber: string | null; orderPosition: number | null }
/** Stand der Kostenaufteilung einer Rechnungsposition */
export interface InvoiceCost { itemId: string; name: string; cost: string; allocated: string; drafted: string; open: string; state: string; drafts: { id: string; total: string; version: number }[] }
export interface SupplierInvoice {
	id: string; number: string; version: number; kind: string; status: string; supplierId: string; supplierNumber: string; invoiceDate: string; receivedOn: string; dueOn: string | null; serviceFrom: string | null; serviceTo: string | null; netTotal: string; taxTotal: string; grossTotal: string; recipientTax: string;
	correctsId: string | null; items: InvoiceItem[]; deviations: { code: string; position?: number }[]; files: { id: string; scanStatus: string }[]; maxBytes: number; costs: InvoiceCost[];
}
export interface Billable { id: string; orderNumber: string; position: number; productId: string | null; name: string; unit: string; unitPrice: string; netPrice: string; taxClass: string; stocked: boolean; costCenterId: string | null; received: string; open: string }
export interface MaterialMovement { id: string; kind: string; productName: string; productId: string; quantity: string; unit: string; returned: string; locationId: string; serial: string | null; serialId: string | null; ciId: string | null }
export interface CountItem { id: string; productName: string; serial: string | null; expected: string | null; counted: string | null; reason: string; tracking: string }
export interface Count { id: string; number: string; version: number; status: string; blind: boolean; items: CountItem[] }
/** Lieferantenanfrage mit Angebotsvergleich */
export interface InquiryItem { id: string; position: number; productId: string | null; productNumber: string | null; manufacturerNumber: string; name: string; description: string; quantity: string; unit: string; references: Reference[]; settled: boolean; cheapest: string[] }
export interface InquirySupplier {
	mails: SupplierMail[]; email: string;
	id: string; supplierId: string; name: string; status: string; quoteNumber: string; validUntil: string | null; expired: boolean; shippingCost: string; note: string; orderId: string | null; orderNumber: string | null; goods: string; total: string; offered: number; complete: boolean; best: boolean;
	prices: { itemId: string; unitPrice: string; net: string; availableOn: string | null; awarded: boolean }[];
}
export interface Inquiry extends Replies { id: string; version: number; number: string; status: string; dueOn: string | null; neededOn: string | null; note: string; awardNote: string; quotes: number; items: InquiryItem[]; suppliers: InquirySupplier[] }
