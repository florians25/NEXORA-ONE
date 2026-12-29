import type { Button$PressEvent } from "sap/m/Button";
import type FileUploader from "sap/ui/unified/FileUploader";
import type { FileUploader$ChangeEvent } from "sap/ui/unified/FileUploader";
import type Control from "sap/ui/core/Control";
import MessageToast from "sap/m/MessageToast";
import { berlinDay } from "../service/dates";
import { toInput } from "../model/supplyFormatter";
import type { InvoiceCost, InvoiceItem, SupplierInvoice as Invoice } from "../model/supplyTypes";
import { ApiError, upload } from "../service/Api";
import { R } from "./OrderBase";
import SupplyBase from "./SupplyBase";
import { decideRecipientTax } from "../service/RecipientTax";
import { RecordExtras } from "../service/recordExtras";
import { path } from "../service/docPage";

const zero = (v: string | null) => v !== null && /^0(\.0+)?$/.test(v);

/**
 * Eingangsrechnung mit Dreifachabgleich gegen Bestellung und Wareneingang.
 * @namespace nexora.web.controller
 */
export default class SupplierInvoice extends SupplyBase {
	private approval: RecordExtras | undefined;
	onInit() {
		this.workPage("supplierInvoice", ["supplierCard", "moneyCard", "infoCard"], [
			{ id: "coding", text: this.text("acc.coding"), model: "d", path: "/mayCode", press: () => this.onCoding() },
			{ id: "credit", text: this.text("pur.invoice.credit"), model: "d", path: "/mayCredit", press: () => void this.onCredit() }
		]);
		this.page("supplierInvoice", "supplier-invoices", (v: Invoice & { openAmount: string | null }) => ({
			steps: ["rejected", "cancelled"].includes(v.status) ? null : path(["enter", "check", "pay"].map((x) => this.text(`mb.si.step.${x}`)), v.status !== "approved" ? 1 : zero(v.openAmount) ? 3 : 2),
			late: !!v.dueOn && v.dueOn < berlinDay() && !zero(v.openAmount) && !["rejected", "cancelled"].includes(v.status), mayCode: this.may("finance.read") && !["rejected", "cancelled"].includes(v.status), mayCredit: this.may("purchase.write") && v.kind === "invoice" && v.status !== "cancelled",
			open: ["received", "review"].includes(v.status), work: ["received", "review"].includes(v.status), untaxed: /^0(\.0+)?$/.test(v.taxTotal) && !["rejected", "cancelled"].includes(v.status), recipientTaxText: v.recipientTax ? this.text(`fin.tax.${v.recipientTax}`) : "", items: v.items.map((i) => { const x = i as InvoiceItem & { expectedPrice: string | null }; return { ...i, expectedText: x.expectedPrice === null ? "" : `${this.text("pur.ordered")}: ${this.sf.price(x.expectedPrice)}` }; })
		}), "supplier_invoice");
		const load = this.reload;
		this.reload = async () => { await load(); if (this.json("d").getProperty("/state") === "ready") void (this.approval ??= new RecordExtras(this, "supplier_invoice", "side", () => this.reload())).load(this.key); };
	}
	private decide(path: string, note?: string) { const v = this.doc<Invoice>(); return this.post(`supplier-invoices/${v.id}/${path}`, { ...(note ? { note } : {}) }, v.version); }
	onNavBack() { this.router().navTo("supplierInvoices"); }
	onCoding() { this.router().navTo("finCoding", { "?query": { invoice: this.doc<Invoice>().id } }); }
	onRecipientTax() { const v = this.doc<Invoice>(); void decideRecipientTax(this, (task) => this.run(task), { id: v.id, label: v.supplierNumber }).then((ok) => { if (ok) void this.reload(); }); }
	onSupplier() { this.go("partner", this.doc<Invoice>().supplierId); }
	onCorrected() { this.go("supplier_invoice", this.doc<Invoice>().correctsId); }
	onEdit() { void this.after(this.supply.invoice(this.doc<Invoice>())); }
	onApprove() {
		const v = this.doc<Invoice & { createdBy: string }>(), found = v.deviations.map((d) => this.sf.deviation.call(this, d.code, d.position ?? null)), own = v.createdBy === this.session().displayName;
		void this.after(this.supply.reason(this.text("pur.invoice.approve"), (note) => this.decide("approve", note), { required: found.length > 0, label: found.length ? "pur.deviationReason" : "pur.approvalNote", warning: [...found, ...(own ? [this.text("pur.selfApproval")] : [])].join("\n") || undefined })).then(() => this.offerDrafts());
	}
	/** Erst die freigegebene Rechnung macht Entwürfe der Kostenaufteilung freigabefähig */
	private async offerDrafts() {
		const v = this.doc<Invoice>(), drafts = v.costs.flatMap((x) => x.drafts);
		if (v.status !== "approved" || !drafts.length || !(await this.confirm(this.text("pur.cost.approveDrafts", [String(drafts.length)]), this.text("pur.cost.approveDraftsAction")))) return;
		await this.change(async () => { for (const d of drafts) await this.post(`cost-allocations/${d.id}/approve`, {}, d.version); });
	}
	onCost(event: { getSource(): Control }) { this.router().navTo("costAllocation", { id: this.row<InvoiceCost>(event.getSource()).itemId }); }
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
