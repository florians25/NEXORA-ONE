import MessageToast from "sap/m/MessageToast";
import { toInput } from "../model/supplyFormatter";
import { request } from "../service/Api";
import { age, CLAIMS, createClaim, options, type Side } from "../service/claims";
import { path } from "../service/docPage";
import { choices } from "../service/itsmTools";
import linesEditor, { lineOptions, type LineField } from "../service/LinesEditor";
import quantityTable, { quantityRows } from "../service/QuantityTable";
import { etag } from "../service/SupplyDialogs";
import { newId } from "../service/Timer";
import { openRecord, type Field, type Option, type RecordOptions, type Values } from "./RecordDialog";
import SupplyBase from "./SupplyBase";

interface Place { locationId: string; code: string; name: string; state: string; quantity: string; batch: string | null }
interface Item { id: string; productId: string; productNumber: string; name: string; quantity: string; unit: string; serials: { id: string; number: string }[]; state: string | null; documentId: string | null; documentNumber: string | null; day: string | null; days: number | null; places?: Place[] }
interface Doc {
	id: string; number: string; version: number; side: Side; status: string; reason: string; description: string; wish: string; outcome: string | null; outcomeNote: string; partnerId: string; partnerName: string; responsibleId: string | null; dueOn: string | null; orderId: string | null; sourceId: string | null; supplierClaimId: string | null;
	partnerReference: string; carrier: string; trackingNumber: string; creditNumber: string; next: string | null; passOn: boolean; items: Item[]; repairs: { id: string; number: string }[]; replacement?: { documentId: string; missing: { salesItemId: string; productId: string; quantity: string }[] };
	events: { kind: string; text: string; by: string; at: string }[];
}
const ICONS: Record<string, string> = { created: "create", received: "inbox", decided: "accept", passed_on: "forward", sent: "outbox", delivered: "shipping-status", given_back: "undo", credited: "money-bills", refused: "decline", returned: "undo", done: "complete", cancelled: "cancel" };
/** Recht je Schritt; `repair` und die Wartestände führen nur weiter oder haben keinen Knopf */
const NEEDS: Record<string, string[]> = { arrival: ["stock.write"], decision: ["stock.write"], deliver: ["stock.write"], order_goods: ["stock.write"], give_back: ["stock.write"], pass_on: ["purchase.write"], repair: ["repair.read"], send: ["purchase.write", "stock.write"], receive: ["stock.write"], credit: ["purchase.write"], finish: ["purchase.write"] };

/**
 * Reklamation: immer genau ein nächster Schritt. Gebucht wird über Lieferung und Bestellung.
 * @namespace nexora.web.controller
 */
export default class Claim extends SupplyBase {
	onInit() {
		this.workPage("claim", ["infoCard"]);
		this.page("claim", "claims", (d: Doc) => {
			const customer = d.side === "customer", open = !["done", "cancelled"].includes(d.status), write = this.may(customer ? "stock.write" : "purchase.write"), mine = d.next && (NEEDS[d.next] ?? []).every((x) => this.may(x));
			return {
				work: true, steps: this.steps(d), nextText: mine && NEEDS[d.next!] ? this.text(`clm.next.${d.next}`) : "", hint: d.next ? this.text(`clm.hint.${d.next}`) : "",
				outcomeText: d.outcome ? this.sf.claimOutcome.call(this, d.outcome) : "", shipment: [d.carrier, d.trackingNumber].filter(Boolean).join(" "),
				mayEdit: write, mayCancel: write && d.status === "open", mayReject: write && d.status === "open" && customer, mayOrder: write && !!d.replacement?.missing.length && d.next !== "order_goods", mayPass: d.passOn && d.next !== "pass_on" && this.may("purchase.write"),
				mayCredit: write && !customer && open && d.next !== "credit", mayRefuse: write && !customer && open, hasSerials: d.items.some((i) => i.serials.length), hasState: d.items.some((i) => i.state),
				items: d.items.map((i) => ({ ...i, age: age(this, i.day, i.days), documentType: customer ? "delivery" : "purchase_order" })),
				log: d.events.map((e) => ({ at: e.at, by: e.by, icon: `sap-icon://${ICONS[e.kind]}`, title: e.kind === "decided" ? `${this.text("clm.event.decided")}: ${this.sf.claimOutcome.call(this, e.text.split("|")[0])}` : this.text(`clm.event.${e.kind}`), text: e.kind === "decided" ? e.text.split("|").slice(1).join("|") : e.text })).reverse()
			};
		}, "claim");
	}
	private steps(d: Doc) {
		if (d.status === "cancelled") return null;
		const done = d.status === "done", happened = (kind: string) => d.events.some((e) => e.kind === kind), names = (d.side === "customer" ? ["created", "received", "decided", "done"] : ["created", "sent", "done"]).map((x) => this.text(`clm.step.${x}`));
		const at = done ? names.length : d.status === "open" ? 1 : d.status === "received" || d.status === "sent" ? 2 : 3;
		return path(names, at, done && !happened(d.side === "customer" ? "received" : "sent") ? [1] : []);
	}
	onNavBack() { this.router().navTo("claims", { "?query": this.doc<Doc>().side === "supplier" ? { side: "supplier" } : {} }); }
	onPartner() { this.go("partner", this.doc<Doc>().partnerId); }
	onPdf() { this.open(`${CLAIMS}/${this.key}/pdf`); }
	onSource() { this.go("claim", this.doc<Doc>().sourceId); }
	onSupplierClaim() { this.go("claim", this.doc<Doc>().supplierClaimId); }

	/** Der eine nächste Schritt */
	onNext() {
		const d = this.doc<Doc>();
		const steps: Record<string, () => unknown> = {
			arrival: () => this.arrival(), decision: () => this.decide(), pass_on: () => this.onPassOn(), deliver: () => this.deliver(), order_goods: () => this.onOrderGoods(), give_back: () => this.giveBack(), repair: () => this.go("repair", d.repairs[0]?.id),
			send: () => this.sendBack(), receive: () => this.after(this.supply.receipt(d.orderId!)), credit: () => this.onCredit(), finish: () => this.finish()
		};
		void steps[d.next!]();
	}
	/** Dialog zu einem Schritt; jeder Schritt läuft je Vorgangskennung höchstens einmal */
	private step(name: string, title: string, options: Omit<RecordOptions, "title" | "save" | "saveText">, body: (v: Values) => object) {
		const d = this.doc<Doc>(), operationId = newId();
		return this.after(openRecord(this, { title: `${title}: ${d.number}`, saveText: title, ...options, save: (v) => request("POST", `${CLAIMS}/${d.id}/${name}`, { operationId, ...body(v) }, etag(d.version)) }));
	}
	private async arrival() {
		const d = this.doc<Doc>(), columns = ["clm.announced"];
		let places: Option[] = [];
		if (!(await this.run(async () => { places = await this.supply.locations(); }))) return;
		await this.step("arrival", this.text("clm.next.arrival"), {
			wide: true, page: false,
			data: { hint: this.text("clm.arrival.hint"), state: ["not_wanted", "surplus"].includes(d.reason) ? "available" : "defective", locationId: "auto", items: quantityRows(this, columns, d.items.map((i) => ({ id: i.id, name: i.name, info: i.productNumber, unit: i.unit, maximum: i.quantity, quantity: toInput(i.quantity), values: [`${toInput(i.quantity)} ${i.unit}`], serials: i.serials.map((s) => s.number), picked: i.serials.map((s) => s.number) }))) },
			fields: [{ name: "hint", label: "pur.note", type: "strip", hint: "info" }, { name: "state", label: "clm.condition", type: "select", required: true, options: this.options("pur.state.", ["available", "blocked", "defective"]) }, { name: "locationId", label: "pur.place", type: "select", options: [{ key: "auto", text: this.text("clm.placeAuto") }, ...places] }],
			extra: [quantityTable(this, { title: "positions", columns, quantity: "clm.arrived" })]
		}, (v) => {
			const { items } = this.supply.quantities<{ id: string; picked: string[] }>(v.items);
			return { state: v.state, locationId: v.locationId === "auto" ? null : v.locationId || null, items: d.items.map((i) => { const x = items.find((o) => o.id === i.id); return { id: i.id, quantity: x?.quantity ?? "0", ...(x?.picked.length ? { serials: x.picked } : {}) }; }) };
		});
	}
	private decide() {
		const d = this.doc<Doc>(), all = ["replacement", "credit", ...(this.may("repair.write") ? ["repair"] : []), "rejected"];
		return this.step("decision", this.text("clm.next.decision"), {
			data: { outcome: all.includes(d.wish) ? d.wish : "replacement", note: "", ...Object.fromEntries(all.map((x) => [`hint_${x}`, this.text(`clm.decide.${x}`)])) },
			fields: [{ name: "outcome", label: "clm.outcome", type: "select", required: true, options: options(this, "clm.outcome.", all) }, ...all.map((x): Field => ({ name: `hint_${x}`, label: "clm.then", type: "strip", hint: "info", visible: `\${r>/outcome} === '${x}'` })), { name: "note", label: "clm.note", type: "area", hint: "clm.noteHint" }]
		}, (v) => {
			if (v.outcome === "rejected" && !(v.note as string).trim()) throw this.supply.invalid("note", "clm.whyRejected");
			return { outcome: v.outcome, note: v.note };
		});
	}
	onReject() { void this.step("decision", this.text("clm.reject"), { data: { note: "" }, fields: [{ name: "note", label: "pur.reason", type: "area", required: true }] }, (v) => { if (!(v.note as string).trim()) throw this.supply.invalid("note"); return { outcome: "rejected", note: v.note }; }); }
	private deliver() { return this.step("replacement", this.text("clm.next.deliver"), { data: { hint: this.text("clm.deliver.hint"), shipping: "own" }, fields: [{ name: "hint", label: "pur.note", type: "strip", hint: "info" }, { name: "shipping", label: "pur.shippingLabel", type: "select", options: this.options("pur.shipping.", ["own", "carrier", "pickup"]) }] }, (v) => ({ shipping: v.shipping })); }
	private shipping(): Field[] { return [{ name: "carrier", label: "pur.carrier", maxLength: 100 }, { name: "trackingNumber", label: "pur.trackingNumber", maxLength: 100 }]; }
	private giveBack() { return this.step("give-back", this.text("clm.next.give_back"), { data: { carrier: "", trackingNumber: "" }, fields: this.shipping() }, (v) => ({ carrier: v.carrier, trackingNumber: v.trackingNumber })); }
	/** Fehlenden Ersatz als Bedarf an den Einkauf geben; der Auftrag wartet dann darauf */
	async onOrderGoods() {
		const { missing } = this.doc<Doc>().replacement!;
		if (await this.change(() => this.post("purchase/requests", { items: missing.map((x) => ({ ...x, source: "sales_order" })) }))) MessageToast.show(this.text("clm.requested"));
	}
	async onPassOn() {
		const d = this.doc<Doc>(), id = await createClaim(this, "supplier", { claimId: d.id }, { sourceId: d.id, reason: d.reason, description: d.description });
		this.go("claim", id);
	}

	private sendBack() {
		const d = this.doc<Doc>(), place = (p: Place) => `${p.locationId}|${p.state}`;
		const choice = d.items.filter((i) => !i.serials.length && (i.places?.length ?? 0) > 1);
		const fields: LineField[] = [{ name: "place", label: "clm.takeFrom", type: "select", required: true }];
		return this.step("send", this.text("clm.next.send"), {
			wide: choice.length > 0, page: false,
			data: { hint: this.text("clm.send.hint"), partnerReference: d.partnerReference, carrier: d.carrier, trackingNumber: d.trackingNumber, options: lineOptions("items", fields), items: choice.map((i) => ({ id: i.id, name: `${toInput(i.quantity)} × ${i.name}`, place: place(i.places![0]), placeOptions: i.places!.map((p) => ({ key: place(p), text: `${p.code} · ${this.sf.state.call(this, p.state)} · ${toInput(p.quantity)} ${i.unit}` })) })) },
			fields: [{ name: "hint", label: "pur.note", type: "strip", hint: "info" }, { name: "partnerReference", label: "clm.reference", maxLength: 100, hint: "clm.referenceHint" }, ...this.shipping()],
			...(choice.length ? { extra: [linesEditor(this, { path: "items", title: "clm.stockFrom", heading: "{r>name}", fields })] } : {})
		}, (v) => ({ partnerReference: v.partnerReference, carrier: v.carrier, trackingNumber: v.trackingNumber, items: (v.items as { id: string; place: string }[]).map((i) => { const [locationId, state] = i.place.split("|"); return { id: i.id, locationId, state }; }) }));
	}
	onCredit() {
		const back = this.doc<Doc>().status === "sent";
		return this.step("close", this.text("clm.next.credit"), { data: { hint: this.text(back ? "clm.credit.hint" : "clm.credit.hintOpen"), creditNumber: "", note: "" }, fields: [{ name: "hint", label: "pur.note", type: "strip", hint: "info" }, { name: "creditNumber", label: "clm.creditNumber", required: true, maxLength: 100 }, { name: "note", label: "pur.remark", type: "area" }] }, (v) => ({ outcome: "credit", creditNumber: v.creditNumber, note: v.note }));
	}
	onRefuse() {
		const sent = this.doc<Doc>().status === "sent" && this.may("stock.write");
		void this.step("close", this.text("clm.refused"), { data: { note: "", goodsBack: sent }, fields: [{ name: "note", label: "pur.reason", type: "area", required: true }, ...(sent ? [{ name: "goodsBack", label: "clm.goods", type: "check" as const, hint: "clm.goodsBack" }] : [])] }, (v) => { if (!(v.note as string).trim()) throw this.supply.invalid("note"); return { outcome: "rejected", note: v.note, goodsBack: v.goodsBack === true }; });
	}
	private finish() { return this.step("close", this.text("clm.next.finish"), { data: { note: "" }, fields: [{ name: "note", label: "pur.remark", type: "area" }] }, (v) => ({ outcome: "none", note: v.note })); }
	onCancel() { void this.step("cancel", this.text("clm.cancel"), { data: { reason: "" }, fields: [{ name: "reason", label: "pur.reason", type: "area", required: true }] }, (v) => { if (!(v.reason as string).trim()) throw this.supply.invalid("reason"); return { reason: v.reason }; }); }
	async onEdit() {
		const d = this.doc<Doc>(), closed = ["done", "cancelled"].includes(d.status), wish = ["open", "received"].includes(d.status);
		let people: Option[] = [];
		if (!closed && this.may("ticket.internal") && !(await this.run(async () => { people = await choices("Agents", true, d.responsibleId); }))) return;
		await this.after(openRecord(this, {
			title: `${this.text("edit")}: ${d.number}`, data: { description: d.description, wish: d.wish, dueOn: d.dueOn ?? "", responsibleId: d.responsibleId ?? "", partnerReference: d.partnerReference, carrier: d.carrier, trackingNumber: d.trackingNumber },
			page: false,
			fields: [
				...(closed ? [] : [{ name: "dueOn", label: "clm.dueOn", type: "date" as const }, ...(people.length ? [{ name: "responsibleId", label: "clm.responsible", type: "select" as const, options: people }] : []), ...(wish ? [{ name: "wish", label: "clm.wish", type: "select" as const, options: options(this, "clm.wish.", ["replacement", "credit", "repair", "none"]) }] : []), { name: "description", label: "clm.description", type: "area" as const }]),
				{ name: "partnerReference", label: "clm.reference", maxLength: 100 }, ...this.shipping()
			],
			save: (v) => request("PATCH", `${CLAIMS}/${d.id}`, { partnerReference: v.partnerReference, carrier: v.carrier, trackingNumber: v.trackingNumber, ...(closed ? {} : { description: v.description, dueOn: v.dueOn || null, ...(people.length ? { responsibleId: v.responsibleId || null } : {}), ...(wish ? { wish: v.wish } : {}) }) }, etag(d.version))
		}));
	}
}
