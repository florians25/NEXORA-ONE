import type { InputBase$ChangeEvent } from "sap/m/InputBase";
import type Control from "sap/ui/core/Control";
import { toDecimal, toInput } from "../model/supplyFormatter";
import type { Count, CountItem } from "../model/supplyTypes";
import { ApiError, request } from "../service/Api";
import linesEditor, { lineOptions, type LineField } from "../service/LinesEditor";
import { etag } from "../service/SupplyDialogs";
import { path } from "../service/workPage";
import { R } from "./OrderBase";
import { openRecord } from "./RecordDialog";
import SupplyBase from "./SupplyBase";

type Row = CountItem & { input: string; reasonInput: string; needsReason: boolean };
const same = (a: string | null, b: string | null) => a !== null && b !== null && toInput(a) === toInput(b);

/**
 * Zählliste einer Inventur.
 * @namespace nexora.web.controller
 */
export default class StockCount extends SupplyBase {
	onInit() {
		this.setJson("ui", { dirty: false });
		this.workPage("stockCount", ["infoCard"], [], false);
		this.page("stockCount", "stock/counts", (n: Count) => {
			this.json("ui").setProperty("/dirty", false);
			const items = n.items.map((i): Row => ({ ...i, input: toInput(i.counted), reasonInput: i.reason, needsReason: i.expected !== null && i.counted !== null && !same(i.expected, i.counted) && !i.reason }));
			const at = n.status === "posted" ? 2 : n.items.some((i) => i.counted === null) ? 0 : 1;
			return { steps: n.status === "cancelled" ? null : path(["count", "post"].map((x) => this.text(`mb.cnt.step.${x}`)), at), items, open: n.status === "open", total: n.items.length, done: n.items.filter((i) => i.counted !== null).length, differences: n.items.filter((i) => i.counted !== null && i.expected !== null && !same(i.counted, i.expected)).length };
		});
	}
	onArticle(event: { getSource(): Control }) { this.go("product", this.row<{ productId: string }>(event.getSource()).productId); }
	onNavBack() { this.router().navTo("stockCounts"); }
	onCounted(_event: InputBase$ChangeEvent) { this.json("ui").setProperty("/dirty", true); }
	onAsExpected() {
		this.patchModel("d", { items: (this.json("d").getProperty("/items") as Row[]).map((i) => ({ ...i, input: i.input === "" ? toInput(i.expected) : i.input })) });
		this.json("ui").setProperty("/dirty", true);
	}
	async onSave() {
		const n = this.doc<Omit<Count, "items"> & { items: Row[] }>();
		const counted = n.items.filter((i) => i.input !== toInput(i.counted) || i.reasonInput !== i.reason).map((i) => ({ id: i.id, quantity: i.input.trim() === "" ? null : toDecimal(i.input), reason: i.reasonInput }));
		const bad = counted.find((i) => i.quantity !== null && !/^\d{1,11}(\.\d{1,3})?$/.test(i.quantity));
		// Eingaben bleiben stehen, wenn das Sichern misslingt
		if (await this.run(() => (bad ? Promise.reject(new ApiError(422, "VALIDATION", this.text("pur.count.badNumber"))) : request("PUT", `${R}/stock/counts/${n.id}/items`, { counted }, etag(n.version))))) { this.toast(); await this.reload(); }
	}
	async onFound() {
		const n = this.doc<Count>();
		const fields: LineField[] = [
			{ name: "name", label: "pur.product", type: "product", required: true, wide: true, hint: "pur.productHint" }, { name: "quantity", label: "pur.quantity", type: "number", required: true, visible: "${r>tracking} !== 'serial'" }, { name: "serial", label: "pur.serial", required: true, maxLength: 100, visible: "${r>tracking} === 'serial'" },
			{ name: "batch", label: "pur.batch", required: true, maxLength: 100, visible: "${r>tracking} === 'batch'" }, { name: "state", label: "pur.stateLabel", type: "select", options: this.options("pur.state.", ["available", "blocked", "defective"]) }, { name: "reason", label: "pur.reason", required: true, wide: true }
		];
		await this.after(openRecord(this, {
			title: this.text("pur.count.found"), saveText: this.text("save"), fields: [], wide: true, data: { found: [{ name: "", nameId: "", quantity: "1", serial: "", batch: "", state: "available", reason: "", tracking: "none" }], options: lineOptions("found", fields) },
			extra: [linesEditor(this, {
				path: "found", title: "pur.count.foundHint", heading: "{= ${r>name} || ${i18n>pur.newLine} }", fields,
				changed: (name, line, model, path) => { if (name === "name") model.setProperty(`${path}/tracking`, (model.getProperty("/products") as { ID: string; Tracking: string }[] | undefined)?.find((p) => p.ID === line.nameId)?.Tracking ?? "none"); }
			})],
			save: (v) => {
				const x = (v.found as Record<string, string>[])[0];
				if (!x.nameId) throw this.supply.invalid("found/0/name");
				return request("PUT", `${R}/stock/counts/${n.id}/items`, { found: { productId: x.nameId, quantity: x.tracking === "serial" ? "1" : toDecimal(x.quantity), state: x.state, reason: x.reason, ...(x.tracking === "serial" ? { serial: x.serial } : {}), ...(x.tracking === "batch" ? { batch: { number: x.batch } } : {}) } }, etag(n.version));
			}
		}));
	}
	async onPost() {
		const n = this.doc<Count>();
		if (await this.confirm(this.text("pur.count.postConfirm"), this.text("pur.count.post"))) await this.change(() => this.post(`stock/counts/${n.id}/post`, undefined, n.version));
	}
	async onCancel() {
		const n = this.doc<Count>();
		if (await this.confirm(this.text("pur.count.cancelConfirm"), this.text("pur.count.cancel"))) await this.change(() => this.post(`stock/counts/${n.id}/cancel`, undefined, n.version));
	}
}
