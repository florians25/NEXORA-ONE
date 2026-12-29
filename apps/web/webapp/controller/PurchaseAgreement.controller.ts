import type { Button$PressEvent } from "sap/m/Button";
import type { Input$SuggestEvent, Input$SuggestionItemSelectedEvent } from "sap/m/Input";
import type Control from "sap/ui/core/Control";
import { toDecimal, toInput } from "../model/supplyFormatter";
import type { Agreement, AgreementItem } from "../model/supplyTypes";
import { request } from "../service/Api";
import { etag } from "../service/SupplyDialogs";
import { path } from "../service/workPage";
import { isOut, mailAgreement, mailRows } from "../service/SupplyMail";
import { O, R } from "./OrderBase";
import { openRecord } from "./RecordDialog";
import SupplyBase from "./SupplyBase";

/**
 * Rahmenvereinbarung: Gesamtmengen vereinbaren, in Teilen abrufen, sehen, was noch offen ist.
 * @namespace nexora.web.controller
 */
export default class PurchaseAgreement extends SupplyBase {
	private suggestion: ReturnType<typeof setTimeout> | undefined;
	onInit() {
		this.setJson("l", { term: "", products: [] });
		this.workPage("purchaseAgreement", ["supplierCard", "moneyCard", "infoCard"]);
		this.page("purchaseAgreement", "purchase/agreements", (a: Agreement) => {
			const write = this.may("purchase.write"), large = a.approvalLimit !== null && Number(a.total) >= Number(a.approvalLimit);
			return {
				steps: path(["draft", "callOff", "end"].map((x) => this.text(`mb.rv.step.${x}`)), a.status === "draft" ? 0 : a.status === "closed" ? 3 : ["used_up", "expired"].includes(a.phase) ? 2 : 1), ...this.messages(a), draft: write && a.status === "draft", editable: write && a.status !== "closed", callOff: write && a.callable && a.items.some((i) => Number(i.open) > 0), needsApproval: a.status === "draft" && large && !this.may("purchase.approve"),
				mayMail: write && a.status === "active", mailed: a.mails.some(isOut), mailRows: mailRows(this, a.number, a.mails), until: a.validTo ? this.of.day(a.validTo) : this.text("pur.rv.unlimited"),
				items: a.items.map((i) => ({ ...i, quantityInput: toInput(i.quantity), priceInput: toInput(i.unitPrice, 2), info: [i.productNumber, i.manufacturerNumber && this.text("pur.mpn", [i.manufacturerNumber]), i.description.split("\n")[0]].filter(Boolean).join(" · ") }))
			};
		}, "purchase_agreement");
	}
	onExit() { clearTimeout(this.suggestion); }
	private agreement() { return this.doc<Agreement>(); }
	private act(path: string, body?: object) { return this.post(`purchase/agreements/${this.key}/${path}`, body, this.agreement().version); }

	onArticle(event: { getSource(): Control }) { this.go("product", this.row<{ productId: string | null }>(event.getSource()).productId); }
	onNavBack() { this.router().navTo("purchaseAgreements"); }
	onSupplier() { this.go("partner", this.agreement().supplierId); }
	async onEdit() { await this.after(this.supply.agreement(this.agreement())); }
	async onActivate() { if (await this.confirm(this.text("pur.rv.activateConfirm"), this.text("pur.rv.activate"))) await this.change(() => this.act("activate")); }
	onClose() { void this.after(this.supply.reason(this.text(this.agreement().status === "draft" ? "pur.rv.discard" : "pur.rv.close"), (reason) => this.act("close", { reason }), { hint: this.agreement().status === "draft" ? undefined : "pur.rv.closeHint" })); }
	async onMail() { if (await mailAgreement(this, this.agreement())) await this.reload(); }
	onPdf() { this.open(`${R}/purchase/agreements/${this.key}/pdf`); }
	async onCallOff() { const id = await this.supply.callOff(this.agreement()); if (id) this.router().navTo("purchaseOrder", { id }); }

	// ── Positionen: jede Änderung wird gleich gesichert ──
	private save(items: object[]) { return this.change(() => request("PUT", `${R}/purchase/agreements/${this.key}/items`, { items }, etag(this.agreement().version))); }
	private kept() { return (this.agreement().items as (AgreementItem & { quantityInput: string; priceInput: string })[]).map((i) => ({ id: i.id, quantity: toDecimal(i.quantityInput) || "0", unitPrice: toDecimal(i.priceInput) || "0" })); }
	onSuggest(event: Input$SuggestEvent) {
		const term = (event.getParameter("suggestValue") ?? "").trim();
		clearTimeout(this.suggestion);
		this.suggestion = setTimeout(async () => {
			const query = new URLSearchParams({ $select: "ID,Number,Name", $top: "20", $filter: "Active eq true and Kind ne 'bundle'", ...(term ? { $search: term } : {}) });
			try { this.patchModel("l", { products: (await request<{ value: object[] }>("GET", `${O}/Products?${query.toString()}`)).value }); } catch (e) { this.showError(e); }
		}, 250);
	}
	onProduct(event: Input$SuggestionItemSelectedEvent) {
		const id = event.getParameter("selectedItem")?.getKey();
		if (!id) return;
		event.getSource().setValue("");
		void this.save([...this.kept(), { productId: id, quantity: "1" }]);
	}
	onLine() { void this.save(this.kept()); }
	onRemoveItem(event: Button$PressEvent) { const { id } = this.row<AgreementItem>(event.getSource()); void this.save(this.kept().filter((i) => i.id !== id)); }
	onAddFree() {
		void this.after(openRecord(this, {
			title: this.text("sal.addFree"), saveText: this.text("pur.inq.add"), data: { name: "", quantity: "1", unit: "Stück", unitPrice: "", manufacturerNumber: "", description: "" },
			fields: [{ name: "name", label: "pur.product", required: true, maxLength: 200 }, { name: "quantity", label: "pur.rv.agreed", type: "number", required: true }, { name: "unit", label: "pur.unit", maxLength: 20 }, { name: "unitPrice", label: "pur.unitPrice", type: "number", required: true }, { name: "manufacturerNumber", label: "pur.manufacturerNumber", maxLength: 100 }, { name: "description", label: "description", type: "area" }],
			save: (v) => {
				if (!(v.name as string).trim()) throw this.supply.invalid("name");
				for (const field of ["quantity", "unitPrice"]) if (["", ...(field === "quantity" ? ["0"] : [])].includes(toDecimal(v[field] as string))) throw this.supply.invalid(field);
				return this.supply.lastLine(() => request("PUT", `${R}/purchase/agreements/${this.key}/items`, { items: [...this.kept(), { name: v.name, manufacturerNumber: v.manufacturerNumber, unit: v.unit, description: v.description, quantity: toDecimal(v.quantity as string), unitPrice: toDecimal(v.unitPrice as string) }] }, etag(this.agreement().version)));
			}
		}));
	}
}
