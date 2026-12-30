import type { Button$PressEvent } from "sap/m/Button";
import type BaseController from "../controller/BaseController";
import { openRecord, type Field, type Option } from "../controller/RecordDialog";
import orderFormatter from "../model/orderFormatter";
import supplyFormatter, { toDecimal, toInput } from "../model/supplyFormatter";
import type { MaterialMovement } from "../model/supplyTypes";
import { request } from "./Api";
import SupplyDialogs, { etag } from "./SupplyDialogs";
import { newId } from "./Timer";

interface State { closed: boolean; movements: MaterialMovement[]; reservations: Held[]; requests: MaterialRequest[]; ownLocationId: string | null }
/** Gemeldeter Bedarf: bleibt am Auftrag stehen, auch wenn er bestellt oder verworfen ist */
export interface MaterialRequest { id: string; productNumber: string | null; name: string; quantity: string; unit: string; note: string; status: "open" | "ordered" | "cancelled"; orderId: string | null; orderNumber: string | null; orderStatus: string | null; expectedOn: string | null; supplier: string | null; inquiryNumber: string | null; createdBy: string; createdAt: string }
interface Held { id: string; version: number; productId: string; productName: string; quantity: string; locationId: string; serial: string | null }

/** Material am Serviceauftrag: Entnahme, Rückgabe, Reservierung. Fragment "OrderMaterial", Modell "mat". */
export default class OrderMaterial {
	sf = supplyFormatter;
	private readonly owner: BaseController;
	private readonly dialogs: SupplyDialogs;
	private orderId = "";
	private title = "";
	/** nach jedem Laden, etwa für den Verlauf des Auftrags */
	loaded?: (requests: MaterialRequest[]) => void;
	constructor(owner: BaseController) { this.owner = owner; this.dialogs = new SupplyDialogs(owner); }

	prepare() { this.owner.setJson("mat", { movements: [], reservations: [], requests: [], mayBook: false }); }
	/** Fehler beim Laden betreffen nur diesen Abschnitt; der Auftrag bleibt bedienbar. */
	async show(orderId: string, title: string): Promise<void> {
		this.orderId = orderId; this.title = title;
		const s = await request<State>("GET", `/api/v1/service-orders/${orderId}/material`);
		if (orderId !== this.orderId) return;
		const mayBook = this.dialogs.may("stock.write") && !s.closed;
		const open = s.requests.filter((r) => r.status === "open").length;
		this.owner.json("mat").setData({
			...s, mayBook, mayRequest: this.dialogs.may("stock.write"), mayOrder: this.dialogs.may("purchase.write"), mayOpenOrder: this.dialogs.may("purchase.read"),
			openRequests: open, openText: this.owner.text(open === 1 ? "pur.material.openOne" : "pur.material.openMany", [String(open)]),
			requests: s.requests.map((r) => ({ ...r, detail: [r.productNumber, r.note].filter(Boolean).join(" · "), ...this.standing(r) })),
			movements: s.movements.map((m) => ({ ...m, returnable: m.kind.startsWith("issue_") && m.kind !== "issue_return" && toInput(m.returned) !== toInput(m.quantity), mayAsset: this.dialogs.may("ci.write") && !!m.serialId && !m.ciId && ["issue_service", "issue_warranty"].includes(m.kind) && toInput(m.returned) !== toInput(m.quantity) }))
		});
		this.loaded?.(s.requests);
	}
	/** Wo das gemeldete Material gerade steht */
	private standing(r: MaterialRequest): { stateText: string; state: string } {
		const text = (key: string, args?: string[]) => this.owner.text(key, args);
		if (r.status === "cancelled") return { stateText: text("pur.request.cancelled"), state: "None" };
		if (r.status === "open") return { stateText: r.inquiryNumber ? text("pur.material.asked", [r.inquiryNumber]) : text("pur.material.notOrdered"), state: "Warning" };
		if (r.orderStatus !== "ordered" && r.orderStatus !== "completed") return { stateText: text("pur.material.draft"), state: "Warning" };
		if (r.orderStatus === "completed") return { stateText: text("pur.material.arrived"), state: "Success" };
		return { stateText: r.expectedOn ? text("pur.material.expected", [orderFormatter.day(r.expectedOn)]) : text("pur.request.ordered"), state: "Information" };
	}
	/** Bestellt alles, was für den Auftrag noch offen ist */
	onOrderRequests = () => {
		const open = (this.owner.json("mat").getProperty("/requests") as MaterialRequest[]).filter((r) => r.status === "open").map((r) => ({ id: r.id, supplier: r.supplier }));
		void this.after(this.dialogs.collect(open).then((made) => !!made));
	};
	onDropRequest = (event: Button$PressEvent) => {
		const r = event.getSource().getBindingContext("mat")!.getObject() as MaterialRequest;
		void this.after(this.owner.run(() => request("POST", "/api/v1/purchase/requests/cancel", { ids: [r.id] })));
	};
	private async after(saved: Promise<boolean>) { if (await saved) await this.owner.run(() => this.show(this.orderId, this.title)); }
	private post(path: string, body: object) { return request("POST", `/api/v1/service-orders/${this.orderId}/material${path}`, body); }

	onWithdraw = () => { void this.after(this.withdraw()); };
	onTake = (event: Button$PressEvent) => { void this.after(this.withdraw(event.getSource().getBindingContext("mat")!.getObject() as Held)); };
	onReserve = () => { void this.after(this.reserve()); };
	onRequest = () => { void this.after(this.dialogs.demand([], this.owner.text("pur.request.create"), this.orderId)); };
	onRelease = (event: Button$PressEvent) => {
		const r = event.getSource().getBindingContext("mat")!.getObject() as Held;
		void this.after(this.owner.run(() => request("POST", `/api/v1/stock/reservations/${r.id}/release`, undefined, etag(r.version))));
	};
	onAsset = (event: Button$PressEvent) => {
		const m = event.getSource().getBindingContext("mat")!.getObject() as MaterialMovement;
		void this.after(this.dialogs.asset({ id: m.serialId!, name: m.productName }));
	};
	onReturn = (event: Button$PressEvent) => { void this.after(this.giveBack(event.getSource().getBindingContext("mat")!.getObject() as MaterialMovement)); };

	/** Artikel, die am gewählten Lagerort liegen; ohne Ort alle verfügbaren */
	private async products(): Promise<(Option & { tracking: string })[]> {
		const { value } = await request<{ value: { ID: string; Number: string; Name: string; Tracking: string; Unit: string; Available: number }[] }>("GET", `/odata/v4/StockProducts?$select=ID,Number,Name,Tracking,Unit,Available&$top=1000&$filter=${encodeURIComponent("Active eq true and (Available gt 0 or Reserved gt 0)")}`);
		return value.map((p) => ({ key: p.ID, text: `${p.Name} · ${p.Number} (${toInput(p.Available)} ${p.Unit})`, tracking: p.Tracking }));
	}
	private async withdraw(held?: Held): Promise<boolean> {
		const operationId = newId();
		let places: Option[] = [], products: (Option & { tracking: string })[] = [], serials: Option[] = [];
		const state = this.owner.json("mat").getData() as State, location = held?.locationId ?? state.ownLocationId ?? "";
		const tracking = (id: string) => products.find((p) => p.key === id)?.tracking ?? "none";
		if (!(await this.owner.run(async () => {
			[places, products] = await Promise.all([this.dialogs.locations(), this.products()]);
			if (held && tracking(held.productId) === "serial") serials = await this.dialogs.serialsAt(held.productId, location, ["available", "reserved"]);
		}))) return false;
		const seen = this.dialogs.may("sales.read"), start = held?.productId ?? "", place = location || (places[0]?.key ?? "");
		const fields: Field[] = [
			{ name: "locationId", label: "pur.from", type: "select", options: places, required: true }, { name: "productId", label: "pur.product", type: "select", options: products, required: true }, { name: "picked", label: "pur.serials", type: "multi", options: serials, required: true, visible: "${r>/tracking} === 'serial'" },
			{ name: "quantity", label: "pur.quantity", type: "number", required: true, visible: "${r>/tracking} !== 'serial'" }, { name: "batch", label: "pur.batch", required: true, visible: "${r>/tracking} === 'batch'" }, { name: "kind", label: "pur.material.use", type: "select", options: this.dialogs.options("pur.kind.", ["issue_service", "issue_warranty", "issue_consumable", "loss"]) },
			{ name: "billable", label: "pur.material.billable", type: "check", hint: "pur.material.billableHint", visible: "${r>/kind} === 'issue_service'" }, ...(seen ? [{ name: "unitPrice", label: "pur.material.price", type: "number", hint: "pur.material.priceHint", visible: "${r>/kind} === 'issue_service' && !!${r>/billable}" } satisfies Field] : []), { name: "reason", label: "pur.remark", type: "area" }
		];
		return openRecord(this.owner, {
			title: `${this.owner.text("pur.material.withdraw")}: ${this.title}`, saveText: this.owner.text("pur.book"), fields,
			data: { locationId: place, productId: start, tracking: tracking(start), picked: held?.serial ? [held.serial] : [], quantity: held ? toInput(held.quantity) : "1", batch: "", kind: "issue_service", billable: true, unitPrice: "", reason: "" },
			changed: async (name, model) => {
				if (name !== "productId" && name !== "locationId") return;
				const id = model.getProperty("/productId") as string;
				model.setProperty("/tracking", tracking(id)); model.setProperty("/picked", []);
				if (id && tracking(id) === "serial") model.setProperty("/options/picked", await this.dialogs.serialsAt(id, model.getProperty("/locationId") as string, ["available", "reserved"]));
			},
			save: (v) => {
				const kind = v.tracking as string, picked = v.picked as string[];
				if (!v.productId) throw this.dialogs.invalid("productId");
				if (kind === "serial" && !picked.length) throw this.dialogs.invalid("picked");
				return this.post("", {
					operationId, kind: v.kind, productId: v.productId, locationId: v.locationId, quantity: kind === "serial" ? String(picked.length) : toDecimal(v.quantity), reason: v.reason, ...(kind === "serial" ? { serials: picked } : {}), ...(kind === "batch" ? { batch: { number: v.batch } } : {}),
					...(v.kind === "issue_service" ? { billable: v.billable, ...(v.billable && v.unitPrice ? { unitPrice: toDecimal(v.unitPrice) } : {}) } : {})
				});
			}
		});
	}
	private async reserve(): Promise<boolean> {
		const operationId = newId();
		let products: Option[] = [], places: Option[] = [];
		if (!(await this.owner.run(async () => { [products, places] = await Promise.all([this.products(), this.dialogs.locations()]); }))) return false;
		return openRecord(this.owner, {
			title: `${this.owner.text("pur.material.reserve")}: ${this.title}`, saveText: this.owner.text("pur.material.reserve"), data: { productId: "", quantity: "1", locationId: "" },
			fields: [{ name: "productId", label: "pur.product", type: "select", options: products, required: true }, { name: "quantity", label: "pur.quantity", type: "number", required: true }, { name: "locationId", label: "pur.from", type: "select", options: [{ key: "", text: this.owner.text("pur.anyPlace") }, ...places] }],
			save: (v) => { if (!v.productId) throw this.dialogs.invalid("productId"); return this.post("/reserve", { operationId, productId: v.productId, quantity: toDecimal(v.quantity), locationId: v.locationId || null }); }
		});
	}
	private async giveBack(m: MaterialMovement): Promise<boolean> {
		const operationId = newId();
		let places: Option[] = [];
		if (!(await this.owner.run(async () => { places = await this.dialogs.locations(); }))) return false;
		return openRecord(this.owner, {
			title: `${this.owner.text("pur.material.return")}: ${m.productName}${m.serial ? ` · SN ${m.serial}` : ""}`, saveText: this.owner.text("pur.book"), data: { quantity: "1", locationId: m.locationId, state: "available", reason: "" },
			fields: [...(m.serial ? [] : [{ name: "quantity", label: "pur.returnQuantity", type: "number", required: true } satisfies Field]), { name: "locationId", label: "pur.to", type: "select", options: places, required: true }, { name: "state", label: "pur.toState", type: "select", options: this.dialogs.options("pur.state.", ["available", "blocked", "defective"]) }, { name: "reason", label: "pur.reason", type: "area" }],
			save: (v) => this.post("/return", { operationId, movementId: m.id, quantity: toDecimal(v.quantity), locationId: v.locationId, state: v.state, reason: v.reason })
		});
	}
}
