import { parseDecimal, showDecimal } from "../model/salesFormatter";
import { request } from "../service/Api";
import LineDialog from "./LineDialog";
import { readableNumber } from "./LineEditor";
import { R } from "./OrderBase";
import { UNITS } from "./SalesBase";
import type SalesLines from "./SalesLines";
import type { EditLine } from "./SalesLines";

const TAXES = ["standard", "reduced", "exempt"];
interface Fields { name: string; description: string; qty: string; unitCode: string; price: string; discount: string; taxClass: string; cost: string; optional: boolean }

/** Details einer Position in Angebot und Auftrag */
export default class SalesLineDialog extends LineDialog<SalesLines, EditLine, Fields> {
	protected readonly fragment = "SalesLine";
	protected readonly controls = { name: "name", quantity: "qty", unitPrice: "price", discountPercent: "discount", unitCost: "cost" };

	protected fields(row: EditLine): Fields {
		return { name: row.name, description: row.description, qty: row.qty, unitCode: row.unitCode, price: row.price, discount: row.discount, taxClass: row.taxClass, cost: this.lines.host.internal() ? showDecimal(row.unitCost, 2) : "", optional: row.optional };
	}
	protected extras(row: EditLine) {
		const { host } = this.lines, item = row.kind === "item", units = UNITS.map(([key, text]) => ({ key, text }));
		if (item && !units.some((u) => u.key === row.unitCode)) units.unshift({ key: row.unitCode, text: row.unit });
		return {
			item, internal: host.internal(), units, taxes: TAXES.map((key) => ({ key, text: host.text(`sal.tax.${key}`) })), quote: host.isQuote(),
			title: this.isNew ? host.text(item ? "sal.addFree" : "sal.addText") : row.name || host.text("sal.editLine"), place: item ? host.text("sal.lineOf", [row.no ?? "", String(this.lines.rows().filter((x) => x.kind === "item").length)]) : host.text("sal.textOf"),
			marginText: "–", priceFrom: row.priceSource ? host.sf.priceSource.call(host, row.priceSource) : ""
		};
	}
	protected fresh(row: EditLine) { return this.lines.fresh(row.kind); }
	protected check(f: Fields) {
		const text = (key: string) => this.lines.host.text(key), errors: Record<string, string> = {};
		if (!f.name.trim()) errors.name = text("order.required");
		if (this.row.kind === "item") {
			if (!f.qty.trim()) errors.quantity = text("order.required");
			for (const [field, raw] of [["quantity", f.qty], ["unitPrice", f.price], ["discountPercent", f.discount], ["unitCost", f.cost]]) if (!readableNumber(raw, 6)) errors[field] = text("sal.invalidNumber");
		}
		return errors;
	}
	protected assign(row: EditLine, f: Fields) {
		const internal = this.lines.host.internal();
		if (row.kind === "item") {
			if (row.price !== f.price && internal) row.priceSource = "manual";
			Object.assign(row, {
				qty: f.qty, price: f.price, discount: f.discount, taxClass: f.taxClass, optional: f.optional, unit: f.unitCode === row.unitCode ? row.unit : UNITS.find(([key]) => key === f.unitCode)?.[1] ?? row.unit, unitCode: f.unitCode,
				...(internal ? { unitCost: parseDecimal(f.cost) || null } : {})
			});
		}
		Object.assign(row, { name: f.name.trim(), description: f.description });
	}
	/** Betrag und Marge */
	protected async evaluate(f: Fields, current: () => boolean) {
		if (this.row.kind !== "item") return;
		const { host } = this.lines;
		const body = this.lines.body({ ...this.row, name: f.name || "–", qty: f.qty, price: f.price, discount: f.discount, taxClass: f.taxClass, optional: false, ...(host.internal() ? { unitCost: parseDecimal(f.cost) || null } : {}) });
		const { nets, totals } = await request<{ nets: string[]; totals: { margin?: string; marginPercent?: string | null } }>("POST", `${R}/sales/calculate`, { items: [body], day: host.doc().documentDate });
		if (!current()) return;
		this.model.setProperty("/net", nets[0]);
		this.model.setProperty("/marginText", f.cost && totals.margin !== undefined ? [this.money(totals.margin), totals.marginPercent && `${showDecimal(totals.marginPercent)} %`].filter(Boolean).join(" · ") : "–");
	}
	money = (value: string) => this.lines.host.sf.money(value);
	onPrice = () => {
		if (this.lines.host.internal()) this.model.setProperty("/priceFrom", this.lines.host.text("sal.priceSource.manual"));
		this.onChange();
	};
}
