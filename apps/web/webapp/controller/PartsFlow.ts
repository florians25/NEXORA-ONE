import type { Button$PressEvent } from "sap/m/Button";
import Menu from "sap/m/Menu";
import MenuItem from "sap/m/MenuItem";
import MessageToast from "sap/m/MessageToast";
import type VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import Fragment from "sap/ui/core/Fragment";
import type { Part } from "../model/repairTypes";
import orderFormatter from "../model/orderFormatter";
import { price, quantity, toDecimal } from "../model/supplyFormatter";
import { ApiError, request } from "../service/Api";
import linesEditor from "../service/LinesEditor";
import SupplyDialogs from "../service/SupplyDialogs";
import { newId } from "../service/Timer";
import type BaseController from "./BaseController";
import { R } from "./OrderBase";
import { openRecord, type Option, type Values } from "./RecordDialog";

type Stage = "done" | "ready" | "ordered" | "draft" | "requested" | "missing";
interface Purchase { id: string; number: string; status: string; supplierName: string; open: string; expectedOn: string | null }
interface Line {
	origin: { type: "repair" | "order" | "service_order"; id: string; number: string }; productId: string; productNumber: string; name: string; unit: string;
	quantity: string; reserved: string; done: string; missing: string; requestIds: string[]; requested: string; asked: boolean; purchases: Purchase[]; stage: Stage;
}
interface Offer { id: string; name: string; quantity: string; unit: string; supplierId: string | null; offers: { supplierId: string; name: string; price: string; leadDays: number | null }[] }
/** Was die Reparaturseite beisteuert: Planung und Einzelentnahme gehören zu ihr. */
export interface RepairPartsHost { parts: () => Part[]; add: () => void; issue: (x: Part) => void; edit: (x: Part) => void; cover: (x: Part) => void; label: (x: Part) => void }
export interface FlowSource { kind: "repair" | "ticket"; id: string; editable: boolean }

const STEPS: Record<Stage, number> = { missing: 0, requested: 0, draft: 0, ordered: 1, ready: 2, done: 4 };
const positive = (x: string) => Number(x) > 0;

/** Teile von Bedarf bis Einbau: eine Liste an Reparatur und Ticket, je Teil mit dem nächsten Schritt. */
export default class PartsFlow {
	private readonly view: BaseController;
	private readonly changed: () => Promise<void>;
	private readonly repair: RepairPartsHost | undefined;
	private readonly supply: SupplyDialogs;
	private source: FlowSource = { kind: "ticket", id: "", editable: false };
	private lines: Line[] = [];

	constructor(view: BaseController, host: VBox, changed: () => Promise<void>, repair?: RepairPartsHost) {
		this.view = view;
		this.changed = changed;
		this.repair = repair;
		this.supply = new SupplyDialogs(view);
		view.setJson("pf", { lines: [], empty: "" });
		void Fragment.load({ id: view.getView()!.getId(), name: "nexora.web.fragment.PartsFlow", controller: this as never }).then((content) => host.insertItem(content as Control, 0));
	}
	private may(permission: string) { return this.view.session().permissions.includes(permission); }
	private text(key: string, args?: string[]) { return this.view.text(key, args); }

	async load(source: FlowSource) {
		if (source.id !== this.source.id) this.view.setJson("pf", { lines: [], empty: "" });
		this.source = source;
		try {
			const { value } = await request<{ value: Line[] }>("GET", `${R}/parts-flow?${source.kind}Id=${source.id}`);
			if (source.id === this.source.id) { this.lines = value; this.show(); }
		} catch (e) { this.view.showError(e); }
	}
	private show() {
		const { lines, source } = this, stock = this.may("stock.write"), write = source.editable, repair = source.kind === "repair";
		const ids = this.requestIds(), receivable = this.receivable(), ready = lines.filter((l) => positive(l.reserved) && l.origin.type !== "service_order"), count = (n: number) => String(n);
		const orderable = lines.filter((l) => l.requestIds.length).length, left = lines.filter((l) => l.stage !== "done").length;
		this.view.setJson("pf", {
			lines: lines.map((l) => this.row(l)), empty: this.text(repair ? "pf.emptyRepair" : "pf.emptyTicket"), summary: !lines.length ? "" : left ? this.text("pf.open", [count(left), count(lines.length)]) : this.text("pf.allDone"),
			mayOrder: write && ids.length > 0 && this.may("purchase.write"), orderText: this.text("pf.order", [count(orderable)]), mayInquire: write && repair && ids.length > 0 && this.may("purchase.write"),
			mayReceive: stock && receivable.length > 0, receiveText: this.text("pf.receive"),
			mayFinish: write && stock && ready.length > 0 && (!repair || this.may("repair.write")), finishText: this.text(repair ? "pf.issueAll" : "pf.handOver", [count(ready.length)]),
			mayAdd: write && stock && (repair ? this.may("repair.write") : this.may("sales.write"))
		});
	}
	private requestIds() { return this.lines.flatMap((l) => l.requestIds); }
	private receivable() { return [...new Map(this.lines.flatMap((l) => l.purchases).filter((x) => x.status === "ordered").map((x) => [x.id, x])).values()]; }

	private row(l: Line) {
		const n = (q: string) => `${quantity(q)} ${l.unit}`, at = STEPS[l.stage], last = l.origin.type === "repair" ? "pf.step.built" : l.origin.type === "order" ? "pf.step.delivered" : "pf.step.used";
		const steps = ["pf.step.need", "pf.step.ordered", "pf.step.here", last].map((key, i) => ({ text: this.text(key), state: i < at ? "done" : i === at ? "current" : "open" }));
		const due = l.purchases.map((x) => x.expectedOn).filter((x): x is string => !!x).sort()[0];
		const part = positive(l.done) && l.stage !== "done" ? this.text("pf.part.done", [n(l.done)]) : "", here = positive(l.reserved) && l.stage !== "ready" ? this.text("pf.part.here", [n(l.reserved)]) : "";
		const now = { done: this.text("pf.at.done"), ready: this.text("pf.at.ready", [n(l.reserved)]), ordered: due ? this.text("pf.at.expected", [n(l.missing), orderFormatter.day(due)]) : this.text("pf.at.ordered", [n(l.missing)]), draft: this.text("pf.at.draft", [n(l.missing)]), requested: this.text(l.asked ? "pf.at.asked" : "pf.at.requested", [n(l.missing)]), missing: this.text("pf.at.missing", [n(l.missing)]) }[l.stage];
		return {
			...l, steps, quantityText: n(l.quantity), originText: this.source.kind === "ticket" ? l.origin.number : "", standing: [now, here, part].filter(Boolean).join(" · "),
			standingState: { done: "Success", ready: "Success", ordered: "Information", draft: "Warning", requested: "Warning", missing: "Error" }[l.stage],
			purchases: l.purchases.map((x) => ({ ...x, may: this.may("purchase.read"), text: [x.supplierName, x.status === "ordered" ? "" : this.view.text(`pur.po.${x.status}`)].filter(Boolean).join(" · ") })),
			actionText: this.next(l), more: !!this.repair && this.source.editable && this.may("repair.write") && this.may("stock.write")
		};
	}
	/** Der eine nächste Schritt eines Teils */
	private next(l: Line): string {
		const write = this.source.editable, stock = this.may("stock.write");
		if (l.stage === "requested" && l.requestIds.length && write && this.may("purchase.write")) return this.text("pf.do.order");
		if (l.stage === "draft" && this.may("purchase.read")) return this.text("pf.do.open");
		if (l.stage === "ordered" && stock) return this.text("pf.do.receive");
		if (l.stage === "ready" && write && stock) return this.text(l.origin.type === "repair" ? "pf.do.issue" : l.origin.type === "order" ? "pf.do.handOver" : "pf.do.origin");
		if (l.stage === "missing" && write && stock) return this.text(l.origin.type === "repair" && this.repair ? "pf.do.cover" : "pf.do.origin");
		return "";
	}
	private line(event: { getSource(): Control }) { return event.getSource().getBindingContext("pf")!.getObject() as Line; }
	private part(l: Line) { return this.repair?.parts().find((x) => x.productId === l.productId); }
	private go(route: string, id: string) { this.view.router().navTo(route, { id }); }

	onNext(event: Button$PressEvent) {
		const l = this.line(event), part = this.part(l);
		if (l.stage === "requested") void this.order(l.requestIds);
		else if (l.stage === "draft") this.go("purchaseOrder", l.purchases[0].id);
		else if (l.stage === "ordered") void this.receive(l.purchases.filter((x) => x.status === "ordered"));
		else if (l.stage === "ready" && part) this.repair!.issue(part);
		else if (l.stage === "ready" && l.origin.type === "order") void this.handOver([l.origin.id]);
		else if (l.stage === "missing" && part) this.repair!.cover(part);
		else this.open(l);
	}
	onOrigin(event: { getSource(): Control }) { this.open(this.line(event)); }
	private open(l: Line) { this.go({ repair: "repair", order: "fulfilment", service_order: "order" }[l.origin.type], l.origin.id); }
	onPurchase(event: { getSource(): Control }) { this.go("purchaseOrder", (event.getSource().getBindingContext("pf")!.getObject() as Purchase).id); }
	onMore(event: Button$PressEvent) {
		const source = event.getSource(), l = this.line(event), part = this.part(l), host = this.repair;
		if (!part || !host) return;
		const item = (key: string, press: () => void, icon: string) => new MenuItem({ text: this.text(key), icon, press });
		const menu = new Menu({ items: [
			...(positive(l.reserved) && l.stage !== "ready" ? [item("pf.do.issue", () => host.issue(part), "sap-icon://wrench")] : []), item("pf.edit", () => host.edit(part), "sap-icon://edit"),
			...(positive(l.missing) ? [item("rep.cover", () => host.cover(part), "sap-icon://refresh")] : []), item("lbl.part", () => host.label(part), "sap-icon://print")
		] });
		menu.attachClosed(() => { setTimeout(() => { menu.destroy(); }, 0); });
		menu.openBy(source);
	}

	// ── Bestellen ──
	onOrder() { void this.order(this.requestIds()); }
	private async order(ids: string[]) {
		let offers: Offer[] = [], all: Option[] = [];
		if (!(await this.view.run(async () => { [offers, all] = await Promise.all([request<{ value: Offer[] }>("GET", `${R}/parts-flow/offers?requestIds=${ids.join(",")}`).then((r) => r.value), this.supply.suppliers()]); }))) return;
		const operationId = newId(), known = (o: Offer) => new Set(o.offers.map((x) => x.supplierId));
		const say = (x: Offer["offers"][number]) => [x.name, positive(x.price) ? `${price(x.price)} ` : "", x.leadDays === null ? "" : this.text("pf.leadDays", [String(x.leadDays)])].map((s) => s.trim()).filter(Boolean).join(" · ");
		let orders: { id: string; number: string; status: string; unpriced: boolean }[] = [];
		const saved = await openRecord(this.view, {
			title: this.text("pf.orderTitle"), saveText: this.text("pf.do.order"), wide: true,
			data: { place: true, items: offers.map((o) => ({ requestId: o.id, name: `${quantity(o.quantity)} ${o.unit} ${o.name}`, supplierId: o.offers.some((x) => x.supplierId === o.supplierId) || !o.offers.length ? o.supplierId ?? "" : o.offers[0].supplierId, supplierIdOptions: [...(o.supplierId || o.offers.length ? [] : [{ key: "", text: "–" }]), ...o.offers.map((x) => ({ key: x.supplierId, text: say(x) })), ...all.filter((x) => !known(o).has(x.key))] })) },
			fields: [{ name: "place", label: "pf.place", type: "check", hint: "pf.placeHint" }],
			extra: [linesEditor(this.view, { path: "items", title: "pf.title", heading: "{r>name}", removable: true, fields: [{ name: "supplierId", label: "pur.supplier", type: "select", required: true, wide: true }] })],
			save: async (v) => {
				const items = v.items as Values[];
				if (!items.length) throw new ApiError(422, "VALIDATION", this.text("pur.noLines"));
				for (const [i, x] of items.entries()) if (!x.supplierId) throw this.supply.invalid(`items/${i}/supplierId`);
				orders = (await request<{ orders: typeof orders }>("POST", `${R}/parts-flow/order`, { operationId, place: !!v.place, items: items.map((x) => ({ requestId: x.requestId, supplierId: x.supplierId })) })).orders;
			}
		});
		if (!saved) return;
		const numbers = orders.map((o) => o.number).join(", "), stuck = orders.find((o) => o.unpriced) ? "pf.placed.price" : orders.some((o) => o.status === "approval") ? "pf.placed.approval" : orders.every((o) => o.status === "ordered") ? "pf.placed.ordered" : "pf.placed.draft";
		MessageToast.show(this.text(stuck, [numbers]), { duration: 6000, width: "24rem" });
		await this.changed();
	}
	async onInquire() { const id = await this.supply.inquiry(undefined, { purpose: "repair", sourceId: this.source.id }); if (id) this.go("supplierInquiry", id); }

	// ── Wareneingang ──
	onReceive() { void this.receive(this.receivable()); }
	private async receive(purchases: Purchase[]) {
		let id = purchases[0].id;
		if (purchases.length > 1 && !(await openRecord(this.view, {
			title: this.text("pf.receive"), saveText: this.text("pf.goOn"), data: { id }, fields: [{ name: "id", label: "pf.whichDelivery", type: "select", required: true, options: purchases.map((x) => ({ key: x.id, text: [x.number, x.supplierName, x.expectedOn && orderFormatter.day(x.expectedOn)].filter(Boolean).join(" · ") })) }],
			save: (v) => { id = v.id as string; return Promise.resolve(); }
		}))) return;
		if (await this.supply.receipt(id)) await this.changed();
	}

	// ── Einbauen und übergeben ──
	onFinish() {
		if (this.source.kind === "repair") void this.act(() => request("POST", `${R}/repairs/${this.source.id}/parts/issue-ready`, { operationId: newId() }), "pf.issued");
		else void this.handOver([...new Set(this.lines.filter((l) => l.origin.type === "order" && positive(l.reserved)).map((l) => l.origin.id))]);
	}
	private async act(run: () => Promise<unknown>, done: string) { if (await this.view.run(run)) MessageToast.show(this.text(done)); await this.changed(); }
	private async handOver(orderIds: string[]) {
		const ids = orderIds.map((id) => ({ id, operationId: newId() })), data = { shipping: "pickup", hint: this.text("pf.handOverHint") };
		if (!(await openRecord(this.view, {
			title: this.text("pf.do.handOver"), saveText: this.text("pf.do.handOver"), data, fields: [{ name: "hint", label: "pur.note", type: "strip" }, { name: "shipping", label: "pf.how", type: "select", options: this.supply.options("pf.shipping.", ["pickup", "own"]) }],
			save: async (v) => { for (const x of ids) await request("POST", `${R}/parts-flow/hand-over`, { operationId: x.operationId, salesDocumentId: x.id, shipping: v.shipping }); }
		}))) return;
		MessageToast.show(this.text("pf.handed"));
		await this.changed();
	}

	// ── Hinzufügen ──
	onAdd() { if (this.repair) this.repair.add(); else void this.addToTicket(); }
	private async addToTicket() {
		const operationId = newId(), blank = (): Values => ({ name: "", nameId: "", quantity: "1" }), { id } = this.source;
		if (await openRecord(this.view, {
			title: this.text("pf.addTitle"), saveText: this.text("pf.addSave"), wide: true, data: { hint: this.text("pf.addHint"), items: [blank()] }, fields: [{ name: "hint", label: "pur.note", type: "strip" }],
			extra: [linesEditor(this.view, {
				path: "items", title: "pur.direct.items", heading: "{= ${r>name} || ${i18n>pur.newLine} }", removable: true, add: { text: this.text("pur.addLine"), line: blank },
				fields: [{ name: "name", label: "pur.product", type: "product", required: true, wide: true }, { name: "quantity", label: "pur.quantity", type: "number", required: true }]
			})],
			save: (v) => {
				const items = v.items as Record<string, string>[];
				if (!items.length) throw new ApiError(422, "VALIDATION", this.text("pur.noLines"));
				for (const [i, x] of items.entries()) { if (!x.nameId) throw this.supply.invalid(`items/${i}/name`); if (["", "0"].includes(toDecimal(x.quantity))) throw this.supply.invalid(`items/${i}/quantity`); }
				return request("POST", `${R}/tickets/${id}/parts`, { operationId, items: items.map((x) => ({ productId: x.nameId, quantity: toDecimal(x.quantity) })) });
			}
		})) { MessageToast.show(this.text("saved")); await this.changed(); }
	}
}
