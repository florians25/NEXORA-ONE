import type { Button$PressEvent } from "sap/m/Button";
import MessageToast from "sap/m/MessageToast";
import { toInput } from "../model/supplyFormatter";
import type { Fulfilment as Order, Reservation, SupplyItem } from "../model/supplyTypes";
import { request } from "../service/Api";
import { newId } from "../service/Timer";
import { R } from "./OrderBase";
import SupplyBase from "./SupplyBase";

const zero = (v: string) => /^0(\.0+)?$/.test(v);

/**
 * Kundenauftrag aus Sicht des Lagers.
 * @namespace nexora.web.controller
 */
export default class Fulfilment extends SupplyBase {
	onInit() {
		this.page("fulfilment", "fulfilment", (o: Order) => {
			const open = o.items.filter((i) => !zero(i.open)), covered = open.length > 0 && open.every((i) => toInput(i.reserved) === toInput(i.open)), short = o.items.some((i) => !zero(i.uncovered));
			const write = this.may("stock.write") && o.status === "open", draft = o.deliveries.some((d) => ["draft", "picked"].includes(d.status));
			const state = !open.length ? "done" : covered ? "ready" : short ? "uncovered" : "waiting";
			return {
				items: o.items.map((i) => ({ ...i, short: !zero(i.uncovered), net: this.net(i) })), stateText: this.text(`pur.ff.${state}`), stateState: { done: "None", ready: "Success", uncovered: "Error", waiting: "Information" }[state],
				mayDeliver: write && o.reservations.length > 0 && !draft, mayReserve: write && open.some((i) => toInput(i.reserved) !== toInput(i.open) && !zero(i.available)), mayRequest: this.may("stock.write") && o.status === "open" && short
			};
		});
	}
	/** Geliefert abzüglich zurückgegeben: der Server liefert beide Mengen mit höchstens drei Nachkommastellen. */
	private net(i: SupplyItem & { delivered?: string; returned?: string }) { return String(Math.round(Number(i.delivered) * 1000 - Number(i.returned) * 1000) / 1000); }
	onNavBack() { this.router().navTo("fulfilments"); }
	onPartner() { this.go("partner", this.doc<Order>().partnerId); }
	async onReserve() {
		const operationId = newId();
		await this.run(async () => {
			const { reserved, missing } = await this.post(`fulfilment/${this.key}/reserve`, { operationId }) as { reserved: string; missing: string };
			MessageToast.show(this.text(zero(missing) ? "pur.ff.reservedAll" : "pur.ff.reservedPart", [this.sf.quantity(reserved), this.sf.quantity(missing)]));
		});
		await this.reload();
	}
	async onDeliver() {
		let id = "";
		if (await this.run(async () => { id = (await request<{ id: string }>("POST", `${R}/deliveries`, { salesDocumentId: this.key })).id; })) this.router().navTo("delivery", { id });
	}
	onRequest() {
		const o = this.doc<Order>();
		void this.after(this.supply.demand(o.items.filter((i) => !zero(i.uncovered)).map((i) => ({ productId: i.productId, name: i.name, unit: i.unit, quantity: i.uncovered, salesItemId: i.id })), this.text("pur.ff.request")));
	}
	onRelease(event: Button$PressEvent) { const r = this.row<Reservation>(event.getSource()); void this.change(() => this.post(`stock/reservations/${r.id}/release`, undefined, r.version)); }
	async onReleaseAll() { if (await this.confirm(this.text("pur.ff.releaseConfirm"), this.text("pur.ff.release"))) await this.change(() => this.post(`fulfilment/${this.key}/release`)); }
}
