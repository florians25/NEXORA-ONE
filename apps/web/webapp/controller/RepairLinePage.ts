import type Control from "sap/ui/core/Control";
import { parseDecimal, showDecimal } from "../model/salesFormatter";
import { request } from "../service/Api";
import LinePage from "./LinePage";
import { readableNumber } from "./LineEditor";
import { R } from "./OrderBase";
import type RepairLines from "./RepairLines";
import type { RepairRow } from "./RepairLines";
import { lineFacts, type Facts } from "../service/lineFacts";

interface Fields { description: string; qty: string; price: string }

/** Position eines Voranschlags: Artikel, Menge, Preis und Beschaffung, dazu Lieferanten und letzte Verkäufe an diesen Kunden */
export default class RepairLinePage extends LinePage<RepairLines, RepairRow, Fields> {
	protected readonly fragment = "RepairLine";
	protected readonly controls = { quantity: "qty", unitPrice: "price", description: "name" };

	protected fields(row: RepairRow): Fields { return { description: row.description, qty: row.qty, price: row.price }; }
	protected extras(row: RepairRow) {
		const { host } = this.lines, purchase = host.session().permissions.includes("purchase.read");
		void this.look(row);
		return {
			title: row.name, repairNumber: host.repairNumber(), productNumber: row.productNumber, unit: row.unit, taxText: host.text(`sal.tax.${row.taxClass}`), internal: host.session().permissions.includes("sales.internal"), marginText: "–", costText: row.cost ? this.money(row.cost) : "–", facts: null,
			standing: this.lines.standing(row), purchases: this.lines.purchases(row).map((x) => ({ ...x, may: purchase })), place: host.text("sal.lineOf", [row.no ?? "", String(this.lines.rows().length)])
		};
	}
	private async look(row: RepairRow) {
		const { host } = this.lines, quantity = parseDecimal(row.qty) || "1";
		if (!row.productId || !host.session().permissions.includes("product.read")) return;
		try {
			const facts = await request<Facts>("GET", `${R}/repairs/${this.lines.orderId()}/estimate-products/${row.productId}/facts?quantity=${/^\d{1,11}(\.\d{1,3})?$/.test(quantity) && /[1-9]/.test(quantity) ? quantity : "1"}`);
			if (this.row === row) this.model.setProperty("/facts", lineFacts(host, facts));
		} catch (e) { host.showError(e); }
	}
	onSold = (event: { getSource(): Control }) => {
		const { id } = event.getSource().getBindingContext("p")!.getObject() as { id: string };
		this.jump(() => { this.lines.host.router().navTo("salesOrder", { id }); });
	};
	onPurchase = (event: { getSource(): Control }) => {
		const { id } = event.getSource().getBindingContext("p")!.getObject() as { id: string };
		this.jump(() => { this.lines.host.router().navTo("purchaseOrder", { id }); });
	};
	/** Neue Positionen entstehen nur über die Artikelnummer */
	protected fresh(row: RepairRow) { return row; }
	protected check(f: Fields) {
		const errors: Record<string, string> = {}, text = (key: string) => this.lines.host.text(key);
		if (!f.qty.trim()) errors.quantity = text("order.required");
		else if (!readableNumber(f.qty, 3)) errors.quantity = text("sal.invalidNumber");
		if (!readableNumber(f.price, 4)) errors.unitPrice = text("sal.invalidNumber");
		return errors;
	}
	protected assign(row: RepairRow, f: Fields) { Object.assign(row, { description: f.description.trim(), qty: f.qty, price: f.price }); }
	protected async evaluate(f: Fields, current: () => boolean) {
		const { nets, costs, totals } = await this.lines.calculated([{ ...this.row, qty: f.qty, price: f.price }]);
		if (!current()) return;
		this.model.setProperty("/net", nets[0]);
		this.model.setProperty("/costText", costs?.[0] ? this.money(costs[0]) : "–");
		this.model.setProperty("/marginText", costs?.[0] && totals.margin !== undefined ? [this.money(totals.margin), totals.marginPercent && `${showDecimal(totals.marginPercent)} %`].filter(Boolean).join(" · ") : "–");
	}
	money = (value: string) => this.lines.host.of.money(value);
}
