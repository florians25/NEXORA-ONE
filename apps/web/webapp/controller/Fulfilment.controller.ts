import type { Button$PressEvent } from "sap/m/Button";
import MessageToast from "sap/m/MessageToast";
import { toInput } from "../model/supplyFormatter";
import type { Companion, Fulfilment as Order, Reservation, SupplyItem } from "../model/supplyTypes";
import { request } from "../service/Api";
import quantityTable, { quantityRows } from "../service/QuantityTable";
import { etag } from "../service/SupplyDialogs";
import { newId } from "../service/Timer";
import { path } from "../service/workPage";
import { R } from "./OrderBase";
import { openRecord } from "./RecordDialog";
import SupplyBase from "./SupplyBase";

const zero = (v: string) => /^0(\.0+)?$/.test(v);

/**
 * Kundenauftrag aus Sicht des Lagers.
 * @namespace nexora.web.controller
 */
export default class Fulfilment extends SupplyBase {
	onInit() {
		this.workPage("fulfilment", ["partnerCard", "infoCard"], [
			{ id: "buy", text: this.text("pur.buyMissing"), model: "d", path: "/mayBuy", press: () => void this.onBuy() },
			{ id: "inquire", text: this.text("pur.inq.askMissing"), model: "d", path: "/mayBuy", press: () => void this.onInquire() },
			{ id: "order", text: this.text("pur.ff.request"), model: "d", path: "/mayRequest", press: () => void this.onRequest() }
		]);
		this.page("fulfilment", "fulfilment", (o: Order) => {
			const open = o.items.filter((i) => !zero(i.open)), covered = open.length > 0 && open.every((i) => toInput(i.reserved) === toInput(i.open)), short = o.items.some((i) => !zero(i.uncovered));
			const write = this.may("stock.write") && o.status === "open", rest = o.items.filter((i) => !zero(i.free));
			const state = !open.length ? "done" : covered ? "ready" : short ? "uncovered" : "waiting";
			return {
				steps: o.status === "open" || state === "done" ? path(["buy", "receive", "deliver"].map((x) => this.text(`mb.ff.step.${x}`)), { uncovered: 0, waiting: 1, ready: 2, done: 3 }[state]) : null,
				items: o.items.map((i) => ({ ...i, short: !zero(i.uncovered), net: this.net(i), ready: String(this.ready(i)), finished: zero(i.open), waiting: this.ready(i) < Number(i.free), standing: this.standing(i), reopen: write && !zero(i.closed) })), stateText: this.text(`pur.ff.${state}`), stateState: { done: "None", ready: "Success", uncovered: "Error", waiting: "Information" }[state],
				mayDeliver: write && rest.some((i) => this.ready(i) > 0), mayClose: write && rest.length > 0, mayRule: write && open.length > 0, mayReserve: write && open.some((i) => toInput(i.reserved) !== toInput(i.open) && !zero(i.available)), mayRequest: this.may("stock.write") && !this.may("purchase.write") && o.status === "open" && short, mayBuy: this.may("purchase.write") && o.status === "open" && o.items.some((i) => !zero(i.uncovered) || !zero(i.requested))
			};
		}, "order");
	}
	onSalesOrder() { if (this.may("sales.read")) this.router().navTo("salesOrder", { id: this.key }); }
	/** Geliefert abzüglich zurückgegeben: der Server liefert beide Mengen mit höchstens drei Nachkommastellen. */
	private net(i: SupplyItem & { delivered?: string; returned?: string }) { return String(Math.round(Number(i.delivered) * 1000 - Number(i.returned) * 1000) / 1000); }
	/** Sofort lieferbar: noch nicht eingeplant und durch Reservierung oder freien Bestand gedeckt */
	private ready(i: Companion["items"][number]) { return Math.max(0, Math.min(Number(i.free), Math.round((Math.max(0, Number(i.reserved) - Number(i.planned)) + Number(i.available)) * 1000) / 1000)); }
	/** Was mit der offenen Menge ist, in Worten statt in weiteren Spalten */
	private standing(i: SupplyItem) {
		const part = (key: string, value: string | number) => (Number(value) > 0 ? this.text(`pur.standing.${key}`, [this.sf.quantity(String(value))]) : "");
		const parts = [part("planned", i.planned), part("ready", this.ready(i)), part("onOrder", i.onOrder), part("requested", i.requested), part("missing", i.uncovered), part("closed", i.closed)].filter(Boolean);
		return zero(i.open) ? [this.text("pur.standing.done"), part("closed", i.closed)].filter(Boolean).join(", ") : parts.join(", ");
	}
	async onInquire() { const id = await this.supply.inquiry(undefined, { purpose: "order", sourceId: this.key }); if (id) this.router().navTo("supplierInquiry", { id }); }
	async onBuy() { const id = await this.supply.purchaseOrder(undefined, { purpose: "order", salesDocumentId: this.key }); if (id) this.router().navTo("purchaseOrder", { id }); }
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
		const o = this.doc<Order>(), columns = ["pur.openQuantity", "pur.dl.ready"], show = (q: string | number, unit: string) => `${toInput(String(q))} ${unit}`;
		const row = (i: Companion["items"][number], info: string[], extra: boolean) => { const ready = this.ready(i); return { salesItemId: i.id, name: i.name, info: info.filter(Boolean).join(" · "), unit: i.unit, maximum: String(ready), extra, quantity: extra ? "0" : toInput(String(ready)), values: [show(i.free, i.unit), show(ready, i.unit)] }; };
		// Sammellieferung: weitere Aufträge des Kunden stehen darunter und gehen nur mit, wenn jemand eine Menge einträgt
		const more = o.companions.flatMap((x) => x.items.filter((i) => this.ready(i) > 0).map((i) => row(i, [`${this.text("pur.salesOrder")} ${x.number}`, x.completeOnly ? this.text("pur.ff.completeShort") : "", i.productNumber], true)));
		const rows = [...o.items.filter((i) => !zero(i.free)).map((i) => row(i, [i.productNumber], false)), ...more];
		let id = "";
		const saved = await openRecord(this, {
			title: `${this.text("pur.ff.deliver")}: ${o.number}`, saveText: this.text("pur.dl.create"), wide: true, data: { hint: this.text("pur.ff.companions"), plannedOn: "", items: quantityRows(this, columns, rows) },
			fields: [...(more.length ? [{ name: "hint", label: "pur.note", type: "strip", hint: "info" } as const] : []), { name: "plannedOn", label: "pur.plannedOn", type: "date" }],
			extra: [quantityTable(this, { title: "positions", columns, quantity: "pur.dl.quantity" })],
			save: async (v) => {
				const { rows: at, items } = this.supply.quantities<{ salesItemId: string }>(v.items);
				await this.supply.mapped(at, async () => {
					id = (await request<{ id: string }>("POST", `${R}/deliveries`, { salesDocumentId: o.id, plannedOn: v.plannedOn || null, items: items.map((i) => ({ salesItemId: i.salesItemId, quantity: i.quantity })) })).id;
				});
			}
		});
		if (saved) this.router().navTo("delivery", { id });
	}
	/** Der Kunde verzichtet auf einen Rest oder er ist nicht mehr lieferbar */
	onClose() {
		const o = this.doc<Order>(), operationId = newId(), columns = ["pur.openQuantity"];
		void this.after(openRecord(this, {
			title: `${this.text("pur.ff.close")}: ${o.number}`, saveText: this.text("pur.ff.close"), wide: true,
			data: { hint: this.text("pur.ff.closeHint"), reason: "", items: quantityRows(this, columns, o.items.filter((i) => !zero(i.free)).map((i) => ({ salesItemId: i.id, name: i.name, info: i.productNumber, unit: i.unit, maximum: i.free, quantity: "0", values: [`${toInput(i.free)} ${i.unit}`] }))) },
			fields: [{ name: "hint", label: "pur.note", type: "strip" }, { name: "reason", label: "pur.reason", required: true }], extra: [quantityTable(this, { title: "positions", columns, quantity: "pur.ff.closeQuantity" })],
			save: async (v) => {
				if (!(v.reason as string).trim()) throw this.supply.invalid("reason");
				const { rows, items } = this.supply.quantities<{ salesItemId: string }>(v.items);
				await this.supply.mapped(rows, () => this.post(`fulfilment/${o.id}/close`, { operationId, reason: v.reason, items: items.map((i) => ({ salesItemId: i.salesItemId, quantity: i.quantity })) }));
			}
		}));
	}
	onReopen(event: Button$PressEvent) {
		const i = this.row<SupplyItem>(event.getSource()), operationId = newId();
		void this.after(this.supply.reason(this.text("pur.ff.reopen"), (reason) => this.post(`fulfilment/${this.key}/reopen`, { operationId, salesItemId: i.id, reason })));
	}
	onRule() { const o = this.doc<Order>(); void this.change(() => request("PUT", `${R}/fulfilment/${o.id}/rule`, { completeOnly: !o.completeOnly }, etag(o.ruleVersion))); }
	onRequest() {
		const o = this.doc<Order>();
		void this.after(this.supply.demand(o.items.filter((i) => !zero(i.uncovered)).map((i) => ({ productId: i.productId, name: i.name, unit: i.unit, quantity: i.uncovered, salesItemId: i.id })), this.text("pur.ff.request")));
	}
	onRelease(event: Button$PressEvent) { const r = this.row<Reservation>(event.getSource()); void this.change(() => this.post(`stock/reservations/${r.id}/release`, undefined, r.version)); }
	async onReleaseAll() { if (await this.confirm(this.text("pur.ff.releaseConfirm"), this.text("pur.ff.release"))) await this.change(() => this.post(`fulfilment/${this.key}/release`)); }
}
