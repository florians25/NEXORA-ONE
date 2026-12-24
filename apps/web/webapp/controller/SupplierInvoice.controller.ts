import type { Button$PressEvent } from "sap/m/Button";
import type FileUploader from "sap/ui/unified/FileUploader";
import type { FileUploader$ChangeEvent } from "sap/ui/unified/FileUploader";
import MessageToast from "sap/m/MessageToast";
import { toInput } from "../model/supplyFormatter";
import type { InvoiceItem, SupplierInvoice as Invoice } from "../model/supplyTypes";
import { ApiError, upload } from "../service/Api";
import { R } from "./OrderBase";
import SupplyBase from "./SupplyBase";
import { RecordExtras } from "../service/recordExtras";

/**
 * Eingangsrechnung mit Dreifachabgleich gegen Bestellung und Wareneingang.
 * @namespace nexora.web.controller
 */
export default class SupplierInvoice extends SupplyBase {
	private approval: RecordExtras | undefined;
	onInit() {
		this.page("supplierInvoice", "supplier-invoices", (v: Invoice) => ({
			open: ["received", "review"].includes(v.status), items: v.items.map((i) => { const x = i as InvoiceItem & { expectedPrice: string | null }; return { ...i, expectedText: x.expectedPrice === null ? "" : `${this.text("pur.ordered")}: ${this.sf.price(x.expectedPrice)}` }; })
		}), "supplier_invoice");
		const load = this.reload;
		this.reload = async () => { await load(); if (this.json("d").getProperty("/state") === "ready") void (this.approval ??= new RecordExtras(this, "supplier_invoice", "page", () => this.reload())).load(this.key); };
	}
	private decide(path: string, note?: string) { const v = this.doc<Invoice>(); return this.post(`supplier-invoices/${v.id}/${path}`, { ...(note ? { note } : {}) }, v.version); }
	onNavBack() { this.router().navTo("supplierInvoices"); }
	onSupplier() { this.go("partner", this.doc<Invoice>().supplierId); }
	onCorrected() { this.go("supplier_invoice", this.doc<Invoice>().correctsId); }
	onEdit() { void this.after(this.supply.invoice(this.doc<Invoice>())); }
	onApprove() {
		const v = this.doc<Invoice & { createdBy: string }>(), found = v.deviations.map((d) => this.sf.deviation.call(this, d.code, d.position ?? null)), own = v.createdBy === this.session().displayName;
		void this.after(this.supply.reason(this.text("pur.invoice.approve"), (note) => this.decide("approve", note), { required: found.length > 0, label: found.length ? "pur.deviationReason" : "pur.approvalNote", warning: [...found, ...(own ? [this.text("pur.selfApproval")] : [])].join("\n") || undefined }));
	}
	onReview() { void this.after(this.supply.reason(this.text("pur.invoice.toReview"), (note) => this.decide("review", note), { label: "pur.question" })); }
	onReject() { void this.after(this.supply.reason(this.text("pur.invoice.reject"), (note) => this.decide("reject", note))); }
	onCancel() { void this.after(this.supply.reason(this.text("pur.invoice.cancel"), (note) => this.decide("cancel", note))); }
	async onCredit() { const v = this.doc<Invoice>(), id = await this.supply.invoice(undefined, { supplierId: v.supplierId, kind: "credit_note", correctsId: v.id }); if (id) this.router().navTo("supplierInvoice", { id }); }
	onUpload(event: FileUploader$ChangeEvent) {
		const file = (event.getParameter("files") as File[] | undefined)?.[0], v = this.doc<Invoice>();
		(event.getSource() as FileUploader).clear();
		if (!file) return;
		void this.change(() => {
			if (file.size > v.maxBytes) return Promise.reject(new ApiError(413, "", this.text("pur.fileTooLarge", [this.sf.size(v.maxBytes)])));
			return upload(`${R}/supplier-invoices/${v.id}/files?fileName=${encodeURIComponent(file.name)}`, file, (percent) => { if (percent < 100) MessageToast.show(`${toInput(String(percent))} %`, { duration: 500 }); });
		});
	}
	onDownload(event: Button$PressEvent) { this.open(`${R}/supplier-invoice-files/${this.row<{ id: string }>(event.getSource()).id}/content`); }
}
