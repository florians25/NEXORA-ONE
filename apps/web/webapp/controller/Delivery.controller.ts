import Button from "sap/m/Button";
import Label from "sap/m/Label";
import MessageToast from "sap/m/MessageToast";
import type Control from "sap/ui/core/Control";
import SignaturePad from "../control/SignaturePad";
import { toDecimal, toInput } from "../model/supplyFormatter";
import type { Delivery as Doc, DeliveryItem } from "../model/supplyTypes";
import { ApiError, request } from "../service/Api";
import { berlinDay } from "../service/dates";
import { createClaim } from "../service/claims";
import linesEditor, { lineOptions, type LineField } from "../service/LinesEditor";
import { block } from "../service/formBlocks";
import quantityTable, { quantityRows } from "../service/QuantityTable";
import { etag, splitSerials } from "../service/SupplyDialogs";
import { newId } from "../service/Timer";
import { path } from "../service/docPage";
import { R } from "./OrderBase";
import { openRecord, toInstant, toLocal, type Option } from "./RecordDialog";
import SupplyBase from "./SupplyBase";

interface Bill { id: string; name: string; quantity: string; net: string; status: string; invoiceId?: string | null; invoiceNumber?: string | null }
const BILL: Record<string, string> = { open: "Warning", drafted: "Information", invoiced: "Success", blocked: "Error" };
const openAssets = (d: Doc) => d.kind === "delivery" && d.status === "posted" && d.items.some((i) => i.serials.some((s) => s.here && !s.ciId));
const canReturn = (d: Doc) => d.kind === "delivery" && d.status === "posted" && d.items.some((i) => toInput(i.returned) !== toInput(i.quantity));

/**
 * Lieferung: Entwurf, Kommissionierung, Buchung, Übergabe, Rücknahme.
 * @namespace nexora.web.controller
 */
export default class Delivery extends SupplyBase {
	onInit() {
		this.workPage("delivery", ["recipientCard", "orderCard", "billCard", "infoCard"], [
			{ id: "createInvoice", text: this.text("rep.createInvoice"), model: "d", path: "/mayBill", press: () => void this.onCreateInvoice() },
			{ id: "assets", text: this.text("pur.asset.fromDelivery"), model: "d", path: "/mayAssets", press: () => void this.onAssets() },
			{ id: "claim", text: this.text("clm.create"), model: "d", path: "/mayClaim", press: () => void this.onClaim() },
			{ id: "back", text: this.text("pur.dl.return"), model: "d", path: "/mayTakeBack", press: () => void this.onReturn() }
		]);
		this.page("delivery", "deliveries", (d: Doc & { billables: Bill[] }) => ({
			steps: d.status === "cancelled" || d.kind !== "delivery" ? null : this.steps(d), mayBill: this.may("invoice.write") && d.billables.some((b) => b.status === "open"),
			mayAssets: this.may("ci.write") && openAssets(d), mayTakeBack: this.may("stock.write") && canReturn(d), mayClaim: this.may("stock.write") && canReturn(d),
			bill: d.billables.map((b) => ({ ...b, quantityText: `${toInput(b.quantity)} ×`, text: this.text(`rep.bill.${b.status}`), state: BILL[b.status], invoiceText: b.invoiceId ? b.invoiceNumber ?? this.text("rep.invoiceDraft") : "" })),
			hasSerials: d.items.some((i) => i.serials.length), hasOrdered: d.items.some((i) => i.ordered), hasReturns: d.items.some((i) => toInput(i.returned) !== "0"), draft: ["draft", "picked"].includes(d.status), missingAssets: openAssets(d)
		}), "delivery");
	}
	private steps(d: Doc & { billables: Bill[] }) {
		const names = ["enter", "pick", "post", "handover", ...(d.billables.length ? ["bill"] : [])].map((x) => this.text(`mb.dl.step.${x}`));
		return path(names, d.status === "draft" ? 1 : d.status === "picked" ? 2 : !d.receiver ? 3 : d.billables.every((b) => b.status === "invoiced") ? 5 : 4);
	}
	onInvoice(event: { getSource(): Control }) { this.router().navTo("finInvoice", { id: this.row<Bill>(event.getSource()).invoiceId! }); }
	/** Rechnungsentwurf aus allem, was diese Lieferung noch abzurechnen gibt */
	private async onCreateInvoice() {
		const d = this.doc<Doc & { billables: Bill[] }>(), [order] = d.orders;
		let id = "";
		if (await this.run(async () => {
			({ id } = await request<{ id: string }>("POST", `${R}/invoices`, { partnerId: d.partnerId, billableItemIds: d.billables.filter((b) => b.status === "open").map((b) => b.id), title: `${this.text("pur.deliveryNote")} ${d.number}`, ...(d.orders.length === 1 ? { reference: { type: "order", id: order.id, label: order.number } } : {}) }));
		})) { MessageToast.show(this.text("rep.invoiceCreated")); this.router().navTo("finInvoice", { id }); }
	}
	onNavBack() { this.router().navTo("deliveries"); }
	onPartner() { this.go("partner", this.doc<Doc>().partnerId); }
	onSalesOrder() { this.go("order", this.doc<Doc>().salesDocumentId); }
	onOriginal() { this.go("delivery", this.doc<Doc>().returnsId); }
	onOrigin() { this.go("delivery", this.doc<Doc>().splitFromId); }
	onReceipt() { this.go("goods_receipt", this.doc<Doc>().receiptId); }
	onPickList() { this.open(`${R}/deliveries/${this.key}/pick-list`); }
	onPdf() { this.open(`${R}/deliveries/${this.key}/pdf`); }
	private serialText(i: DeliveryItem) { return i.serials.map((s) => s.number).join("\n"); }

	onPick() {
		const d = this.doc<Doc>(), serial = d.items.filter((i) => i.tracking === "serial");
		const fields: LineField[] = [{ name: "amount", label: "pur.quantity", type: "info" }, { name: "place", label: "pur.place", type: "info" }, { name: "serials", label: "pur.dl.scanned", type: "area", scan: true, required: true, wide: true, hint: "pur.serialsHint", maxLength: 20000, visible: "${r>tracking} === 'serial'" }];
		void this.after(openRecord(this, {
			title: `${this.text("pur.dl.pick")}: ${d.number}`, saveText: this.text("pur.dl.picked"), wide: true, data: { hint: this.text("pur.dl.pickHint"), items: d.items.map((i) => ({ ...i, amount: this.sf.amount(i.quantity, i.unit), place: [i.location, i.batch].filter(Boolean).join(" · "), serials: this.serialText(i) })) },
			fields: [{ name: "hint", label: "pur.note", type: "strip" }], extra: [linesEditor(this, { path: "items", title: "positions", heading: "{r>position}. {r>name}", fields })],
			save: (v) => request("POST", `${R}/deliveries/${d.id}/pick`, serial.length ? { items: (v.items as { id: string; tracking: string; serials: string }[]).filter((i) => i.tracking === "serial").map((i) => ({ id: i.id, serials: splitSerials(i.serials) })) } : {}, etag(d.version))
		}));
	}
	onPost() {
		const d = this.doc<Doc>();
		void this.after(openRecord(this, {
			title: `${this.text("pur.dl.post")}: ${d.number}`, saveText: this.text("pur.dl.post"), data: { hint: this.text("pur.dl.postHint"), deliveredOn: berlinDay() }, fields: [{ name: "hint", label: "pur.note", type: "strip" }, { name: "deliveredOn", label: "pur.deliveredOn", type: "date", required: true }],
			save: (v) => request("POST", `${R}/deliveries/${d.id}/post`, { deliveredOn: v.deliveredOn }, etag(d.version))
		})).then(() => { if (this.doc<{ missingAssets: boolean }>().missingAssets && this.may("ci.write")) return this.onAssets(); });
	}
	/** Gelieferte Exemplare in die Geräteliste des Kunden übernehmen: anlegen, mit vorhandenem Gerät verbinden oder auslassen */
	async onAssets() {
		const { id, number } = this.doc<Doc>();
		interface Open { serials: { id: string; number: string; name: string; matchId: string | null }[]; devices: { id: string; number: string; name: string }[] }
		let open: Open = { serials: [], devices: [] };
		if (!(await this.run(async () => { open = await request<Open>("GET", `${R}/deliveries/${id}/assets`); })) || !open.serials.length) return;
		const fields: LineField[] = [
			{ name: "action", label: "pur.asset.action", type: "select", options: this.options("pur.asset.action.", ["create", ...(open.devices.length ? ["link"] : []), "skip"]) },
			{ name: "name", label: "name", visible: "${r>action} === 'create'", maxLength: 200 }, { name: "type", label: "assetType", type: "select", options: this.options("ciType.", ["workstation", "server", "network", "printer", "mobile", "other"]), visible: "${r>action} === 'create'" },
			{ name: "ciId", label: "pur.asset", type: "select", options: open.devices.map((x) => ({ key: x.id, text: `${x.name} · ${x.number}` })), visible: "${r>action} === 'link'" }
		];
		await this.after(openRecord(this, {
			title: `${this.text("pur.asset.fromDelivery")}: ${number}`, saveText: this.text("pur.asset.apply"), wide: true,
			data: {
				hint: this.text("pur.asset.fromDeliveryHint"), options: lineOptions("items", fields),
				items: open.serials.map((s) => ({ serialId: s.id, product: s.name, serial: s.number, action: s.matchId ? "link" : "create", name: s.name, type: "other", ciId: s.matchId ?? open.devices[0]?.id ?? "" }))
			},
			fields: [{ name: "hint", label: "pur.note", type: "strip" }], extra: [linesEditor(this, { path: "items", title: "pur.serials", heading: "{r>product} · {r>serial}", fields })],
			save: (v) => {
				const items = (v.items as Record<string, string>[]).filter((x) => x.action !== "skip");
				return items.length ? request("POST", `${R}/deliveries/${id}/assets`, { items: items.map((x) => (x.action === "link" ? { serialId: x.serialId, ciId: x.ciId } : { serialId: x.serialId, name: x.name, type: x.type })) }) : Promise.resolve();
			}
		}));
	}
	async onCancel() { const d = this.doc<Doc>(); if (await this.confirm(this.text("pur.dl.cancelConfirm"), this.text("pur.dl.cancel"))) await this.change(() => this.post(`deliveries/${d.id}/cancel`, undefined, d.version)); }
	async onEdit() {
		const d = this.doc<Doc>();
		let places: Option[] = [], lists: { contacts: Option[]; sites: Option[] } = { contacts: [], sites: [] };
		if (!(await this.run(async () => { [places, lists] = await Promise.all([this.supply.locations(), this.supply.partnerLists(d.partnerId)]); }))) return;
		const fields: LineField[] = [
			{ name: "quantity", label: "pur.quantity", type: "number", required: true }, { name: "locationId", label: "pur.from", type: "select", options: places, required: true }, { name: "batch", label: "pur.batch", visible: "${r>tracking} === 'batch'" },
			{ name: "serials", label: "pur.serials", type: "area", scan: true, wide: true, hint: "pur.serialsHint", maxLength: 20000, visible: "${r>tracking} === 'serial'" }
		];
		await this.after(openRecord(this, {
			title: `${this.text("pur.dl.edit")}: ${d.number}`, wide: true,
			data: {
				plannedOn: d.plannedOn ?? "", siteId: d.siteId ?? "", contactId: d.contactId ?? "", shipping: d.shipping, carrier: d.carrier, trackingNumber: d.trackingNumber, packages: d.packages === null ? "" : String(d.packages), note: d.note, internalNote: d.internalNote, options: lineOptions("items", fields),
				items: d.items.map((i) => ({ ...i, quantity: toInput(i.quantity), batch: i.batch ?? "", serials: this.serialText(i) }))
			},
			fields: [
				...block("mb.recipient", [{ name: "plannedOn", label: "pur.plannedOn", type: "date" }, { name: "siteId", label: "site", type: "select", options: lists.sites }, { name: "contactId", label: "contact", type: "select", options: lists.contacts }]),
				...block("mb.shipping", [{ name: "shipping", label: "pur.shippingLabel", type: "select", options: this.options("pur.shipping.", ["own", "carrier", "pickup"]) }, { name: "carrier", label: "pur.carrier", maxLength: 100, visible: "${r>/shipping} === 'carrier'" },
				{ name: "trackingNumber", label: "pur.trackingNumber", maxLength: 100, visible: "${r>/shipping} === 'carrier'" }, { name: "packages", label: "pur.packages", type: "number" }]), ...block("mb.notes", [{ name: "note", label: "pur.noteDelivery", type: "area" }, { name: "internalNote", label: "pur.internalNote", type: "area" }])
			],
			extra: [linesEditor(this, { path: "items", title: "positions", heading: "{r>name}", fields, removable: true })],
			save: (v) => {
				const items = v.items as Record<string, string>[];
				if (!items.length) throw new ApiError(422, "VALIDATION", this.text("pur.noLines"));
				const carrier = v.shipping === "carrier";
				return request("PUT", `${R}/deliveries/${d.id}`, {
					plannedOn: v.plannedOn || null, siteId: v.siteId || null, contactId: v.contactId || null, shipping: v.shipping, carrier: carrier ? v.carrier : "", trackingNumber: carrier ? v.trackingNumber : "", packages: Number.parseInt(v.packages as string, 10) || null, note: v.note, internalNote: v.internalNote,
					items: items.map((i) => ({ salesItemId: i.salesItemId, quantity: toDecimal(i.quantity), locationId: i.locationId, ...(i.tracking === "serial" && i.serials.trim() ? { serials: splitSerials(i.serials) } : {}), ...(i.tracking === "batch" ? { batch: i.batch || null } : {}) }))
				}, etag(d.version));
			}
		}));
	}
	/** Liefersplit: ein Teil geht mit einer eigenen Lieferung, zum Beispiel an einem anderen Tag */
	async onSplit() {
		const d = this.doc<Doc>(), columns = ["pur.split.has"];
		let id = "";
		const saved = await openRecord(this, {
			title: `${this.text("pur.split")}: ${d.number}`, saveText: this.text("pur.split"), wide: true,
			data: { hint: this.text(d.items.some((i) => i.serials.length) ? "pur.split.serialHint" : "pur.split.hint"), plannedOn: "", items: quantityRows(this, columns, d.items.map((i) => ({ itemId: i.id, name: i.name, info: [i.location, i.batch].filter(Boolean).join(" · "), unit: i.unit, maximum: i.quantity, quantity: "0", values: [`${toInput(i.quantity)} ${i.unit}`], serials: i.serials.map((s) => s.number), picked: [] }))) },
			fields: [{ name: "hint", label: "pur.note", type: "strip", hint: "info" }, { name: "plannedOn", label: "pur.plannedOn", type: "date" }], extra: [quantityTable(this, { title: "positions", columns, quantity: "pur.split.move" })],
			save: async (v) => {
				const { rows, items } = this.supply.quantities<{ itemId: string; picked: string[] }>(v.items);
				await this.supply.mapped(rows, async () => { id = (await request<{ id: string }>("POST", `${R}/deliveries/${d.id}/split`, { plannedOn: v.plannedOn || null, items: items.map((i) => ({ itemId: i.itemId, quantity: i.quantity, ...(i.picked.length ? { serials: i.picked } : {}) })) }, etag(d.version))).id; });
			}
		});
		if (saved) this.router().navTo("delivery", { id });
	}
	onShipping() {
		const d = this.doc<Doc>();
		void this.after(openRecord(this, {
			title: this.text("pur.dl.shipping"), data: { carrier: d.carrier, trackingNumber: d.trackingNumber, packages: d.packages === null ? "" : String(d.packages) },
			fields: [{ name: "carrier", label: "pur.carrier", maxLength: 100 }, { name: "trackingNumber", label: "pur.trackingNumber", maxLength: 100 }, { name: "packages", label: "pur.packages", type: "number" }],
			save: (v) => request("PATCH", `${R}/deliveries/${d.id}/shipping`, { carrier: v.carrier, trackingNumber: v.trackingNumber, packages: Number.parseInt(v.packages as string, 10) || null }, etag(d.version))
		}));
	}
	onHandover() {
		const pad = new SignaturePad();
		pad.setProperty("label", this.text("pur.signaturePad"));
		void this.after(openRecord(this, {
			title: `${this.text("pur.dl.handover")}: ${this.doc<Doc>().number}`, saveText: this.text("pur.dl.handover"), data: { name: "", handedOverAt: toLocal(new Date()), note: "" },
			fields: [{ name: "name", label: "pur.receivedBy", required: true }, { name: "handedOverAt", label: "pur.handedOverAt", type: "datetime", required: true }, { name: "note", label: "pur.remark", type: "area" }],
			extra: [new Label({ text: this.text("pur.signature") }), pad, new Button({ text: this.text("pur.signatureClear"), type: "Transparent", press: () => pad.clear() })],
			save: (v) => {
				const signature = pad.image(), at = toInstant(v.handedOverAt);
				if (!(v.name as string).trim()) throw this.supply.invalid("name");
				if (!at) throw this.supply.invalid("handedOverAt");
				return this.post(`deliveries/${this.key}/handover`, { name: v.name, handedOverAt: at, note: v.note, ...(signature ? { signature } : {}) });
			}
		}));
	}
	private async onClaim() { this.go("claim", await createClaim(this, "customer", { deliveryId: this.key })); }
	/** Rücknahme vom Kunden als Gegenbeleg */
	async onReturn() {
		const d = this.doc<Doc>(), operationId = newId(), items = d.items.filter((i) => toInput(i.returned) !== toInput(i.quantity));
		let places: Option[] = [], id = "";
		if (!(await this.run(async () => { places = await this.supply.locations(); }))) return;
		const fields: LineField[] = [
			{ name: "deliveredText", label: "pur.delivered", type: "info" }, { name: "quantity", label: "pur.returnQuantity", type: "number", required: true, visible: "${r>tracking} !== 'serial'" }, { name: "locationId", label: "pur.to", type: "select", options: places, required: true }, { name: "state", label: "pur.toState", type: "select", options: this.options("pur.state.", ["available", "blocked", "defective"]) },
			{ name: "serials", label: "pur.returnedSerials", type: "area", scan: true, wide: true, hint: "pur.serialsHint", maxLength: 20000, visible: "${r>tracking} === 'serial'" }
		];
		const saved = await openRecord(this, {
			title: `${this.text("pur.dl.return")}: ${d.number}`, saveText: this.text("pur.book"), wide: true,
			data: { reason: "", settlement: "credit", options: lineOptions("items", fields), items: items.map((i) => ({ ...i, deliveredText: this.sf.amount(i.quantity, i.unit) + (i.serials.length ? ` · ${this.sf.serials(i.serials.filter((s) => s.here))}` : ""), quantity: "0", locationId: i.locationId, state: "available", serials: "" })) },
			fields: [{ name: "reason", label: "pur.reason", type: "area", required: true }, { name: "settlement", label: "pur.settlement", type: "select", options: [{ key: "credit", text: this.text("pur.settle.credit") }, { key: "replacement", text: this.text("pur.settle.replacement") }, { key: "none", text: this.text("pur.settle.none") }] }],
			extra: [linesEditor(this, { path: "items", title: "positions", heading: "{r>position}. {r>name}", fields })],
			save: async (v) => {
				if (!(v.reason as string).trim()) throw this.supply.invalid("reason");
				const used = (v.items as Record<string, string>[]).map((x, index) => ({ x, index, serials: x.tracking === "serial" ? splitSerials(x.serials) : null })).filter(({ x, serials }) => (serials ? serials.length : !["", "0"].includes(toDecimal(x.quantity))));
				if (!used.length) throw new ApiError(422, "VALIDATION", this.text("pur.noQuantity"));
				await this.supply.mapped(used.map((u) => u.index), async () => {
					id = (await this.post(`deliveries/${d.id}/returns`, { operationId, reason: v.reason, replacement: v.settlement === "replacement", credit: v.settlement !== "none", items: used.map(({ x, serials }) => ({ itemId: x.id, quantity: serials ? String(serials.length) : toDecimal(x.quantity), locationId: x.locationId, state: x.state, ...(serials ? { serials } : {}) })) }) as { id: string }).id;
				});
			}
		});
		if (saved) this.router().navTo("delivery", { id });
	}
}
