import type { Button$PressEvent } from "sap/m/Button";
import MessageToast from "sap/m/MessageToast";
import repairFormatter from "../model/repairFormatter";
import type { Loan, Movement, OldPart, Part, Repair } from "../model/repairTypes";
import { toDecimal, toInput } from "../model/supplyFormatter";
import { request } from "../service/Api";
import linesEditor, { type LineField } from "../service/LinesEditor";
import { block } from "../service/formBlocks";
import { printLabels } from "../service/labels";
import { etag, splitSerials } from "../service/SupplyDialogs";
import { newId } from "../service/Timer";
import { R } from "./OrderBase";
import { openRecord, type Option } from "./RecordDialog";
import SupplyBase from "./SupplyBase";

interface Source { locationId: string; location: string; serial: string | null; batch: string | null; quantity: string; reserved: boolean }
interface Compatible { productId: string; name: string; number: string; available: string; quantity: string; unit: string; alternatives: { productId: string; name: string; number: string; available: string }[] }

/**
 * Teile, Altteile, Leihgerät und Gerätetausch einer Reparatur. Jede Bestandsänderung läuft über die Buchungen des Lagers.
 * @namespace nexora.web.controller
 */
export default abstract class RepairParts extends SupplyBase {
	rf = repairFormatter;
	protected repair() { return this.doc<Repair>(); }
	private readonly dispositions = () => this.options("rep.disposition.", ["customer", "supplier", "dispose", "keep"]);
	private readonly states = () => this.options("pur.state.", ["available", "blocked", "defective"]);

	protected async addPart() {
		const o = this.repair();
		let matching: Compatible[] = [];
		if (o.manufacturer && o.model && !(await this.run(async () => { matching = (await request<{ value: Compatible[] }>("GET", `${R}/spare-parts/compatible?${new URLSearchParams({ manufacturer: o.manufacturer, model: o.model }).toString()}`)).value; }))) return;
		const label = (x: { name: string; number: string; available: string }) => `${x.name} (${x.number}) · ${this.text("rep.availableOf", [this.sf.quantity(x.available)])}`;
		const choices: Option[] = [{ key: "", text: this.text("rep.otherProduct") }, ...matching.flatMap((m) => [{ key: m.productId, text: label(m) }, ...m.alternatives.map((a) => ({ key: a.productId, text: `${this.text("rep.alternative")}: ${label(a)}` }))])];
		const line: LineField[] = [{ name: "product", label: "pur.product", type: "product", required: true, wide: true }];
		await this.after(openRecord(this, {
			title: this.text("rep.addPart"), data: { spare: choices[1]?.key ?? "", quantity: toInput(matching[0]?.quantity ?? "1"), lines: [{ product: "", productId: "" }] },
			fields: [{ name: "spare", label: "rep.matching", type: "select", options: choices }, { name: "quantity", label: "pur.quantity", type: "number", required: true }],
			extra: [linesEditor(this, { path: "lines", title: "rep.otherProduct", heading: "{r>product}", fields: line })],
			save: (v) => {
				const productId = (v.spare as string) || (v.lines as { productId: string }[])[0].productId;
				if (!productId) throw this.supply.invalid("lines/0/product");
				return this.post(`repairs/${o.id}/parts`, { productId, quantity: toDecimal(v.quantity) });
			}
		}));
	}
	protected editPart(x: Part) {
		void this.after(openRecord(this, {
			title: x.name, data: { quantity: toInput(x.quantity), unitPrice: toInput(x.unitPrice, 2) }, fields: [{ name: "quantity", label: "pur.quantity", type: "number", required: true }, { name: "unitPrice", label: "pur.unitPrice", type: "number" }],
			save: (v) => request("PATCH", `${R}/repair-parts/${x.id}`, { quantity: toDecimal(v.quantity), ...(v.unitPrice ? { unitPrice: toDecimal(v.unitPrice) } : {}) }, etag(x.version)),
			...(/^0(\.0+)?$/.test(x.issued) && /^0(\.0+)?$/.test(x.unused) ? { remove: { text: this.text("rep.removePart"), action: () => request("DELETE", `${R}/repair-parts/${x.id}`, undefined, etag(x.version)) } } : {})
		}));
	}
	protected labelPart(x: Part) { void printLabels(this, "repair-parts", [x.id]); }
	protected coverPart(x: Part) { void this.change(() => this.post(`repair-parts/${x.id}/cover`)); }
	/** Ein Klick genügt; nur ein Einzelstück oder eine Charge wird zur Kontrolle gezeigt */
	protected async usePart(x: Part) {
		if (x.tracking !== "none") { await this.issuePart(x); return; }
		const operationId = newId();
		let done: { quantity: string } | undefined;
		if (await this.run(async () => { done = await request("POST", `${R}/repair-parts/${x.id}/use`, { operationId }); })) { MessageToast.show(this.text("pf.used", [`${this.sf.quantity(done!.quantity)} ${x.unit} ${x.name}`])); await this.reload(); }
	}
	protected async unusePart(x: Part) {
		const operationId = newId(), open = Number(x.quantity) - Number(x.issued), some = open > 0 ? String(open) : x.issued, serials = x.tracking === "serial" && Number(x.issued) > 1;
		await this.after(openRecord(this, {
			title: `${this.text("pf.do.unused")}: ${x.name}`, saveText: this.text("pf.unusedSave"), data: { hint: this.text("pf.unusedHint"), quantity: toInput(some), reason: "", serials: "" },
			fields: [{ name: "hint", label: "rep.note", type: "strip" }, { name: "reason", label: "pf.reason", type: "area", required: true, hint: "pf.reasonHint" }, ...(Number(x.quantity) > 1 ? [{ name: "quantity", label: "pur.quantity", type: "number" as const, required: true }] : []), ...(serials ? [{ name: "serials", label: "pf.returnedSerials", hint: "rep.scanHint" }] : [])],
			save: (v) => {
				const reason = (v.reason as string).trim(), list = serials ? splitSerials(v.serials) : [];
				if (!reason) throw this.supply.invalid("reason");
				return this.post(`repair-parts/${x.id}/unused`, { operationId, reason, quantity: toDecimal(v.quantity), ...(list.length ? { serials: list } : {}) });
			}
		}));
	}
	protected async issuePart(x: Part) {
		const operationId = newId();
		let sources: Source[] = [], open = "1";
		if (!(await this.run(async () => { const r = await request<{ open: string; value: Source[] }>("GET", `${R}/repair-parts/${x.id}/sources`); sources = r.value; open = r.open; }))) return;
		if (!sources.length) { this.showError(new Error(this.text("rep.noSource"))); return; }
		const options = sources.map((s, i) => ({ key: String(i), text: [s.location, s.serial, s.batch, `${this.sf.quantity(s.quantity)} ${x.unit}`, s.reserved ? this.text("rep.reservedHere") : ""].filter(Boolean).join(" · ") }));
		await this.after(openRecord(this, {
			title: `${this.text("pf.do.use")}: ${x.name}`, saveText: this.text("pf.do.use"),
			data: { source: "0", quantity: x.tracking === "serial" ? "1" : toInput(open), serials: sources[0].serial ?? "", serial: x.tracking === "serial" },
			fields: [{ name: "source", label: "pur.from", type: "select", options, required: true }, { name: "quantity", label: "pur.quantity", type: "number", required: true, visible: "!${r>/serial}" }, { name: "serials", label: "pur.serials", required: true, hint: "rep.scanHint", visible: "!!${r>/serial}" }],
			changed: (name, model) => { if (name === "source") model.setProperty("/serials", sources[Number(model.getProperty("/source"))].serial ?? ""); },
			save: (v) => {
				const s = sources[Number(v.source)], serials = splitSerials(v.serials);
				return this.post(`repair-parts/${x.id}/issue`, { operationId, locationId: s.locationId, quantity: x.tracking === "serial" ? String(serials.length || 1) : toDecimal(v.quantity), ...(x.tracking === "serial" ? { serials } : {}), ...(x.tracking === "batch" && s.batch ? { batch: { number: s.batch } } : {}) });
			}
		}));
	}
	async onReturnPart(event: Button$PressEvent) {
		const m = this.row<Movement>(event.getSource()), operationId = newId();
		let places: Option[] = [];
		if (!(await this.run(async () => { places = await this.supply.locations(); }))) return;
		await this.after(openRecord(this, {
			title: `${this.text("rep.returnPart")}: ${m.productName}`, saveText: this.text("rep.returnPart"), data: { quantity: m.serial ? "1" : toInput(m.quantity), locationId: m.locationId, state: "available", reason: "", serial: !!m.serial },
			fields: [{ name: "quantity", label: "pur.quantity", type: "number", required: true, visible: "!${r>/serial}" }, { name: "locationId", label: "pur.to", type: "select", options: places, required: true }, { name: "state", label: "pur.toState", type: "select", options: this.states() }, { name: "reason", label: "pur.reason" }],
			save: (v) => this.post(`repairs/${this.key}/parts/return`, { operationId, movementId: m.id, quantity: toDecimal(v.quantity), locationId: v.locationId, state: v.state, reason: v.reason })
		}));
	}

	// ── Altteile ──
	onAddOldPart() {
		const parts = [{ key: "", text: "–" }, ...this.repair().parts.map((x) => ({ key: x.id, text: x.name }))];
		void this.after(openRecord(this, {
			title: this.text("rep.addOldPart"), data: { partId: "", name: "", serialNumber: "", condition: "", hasData: false, disposition: "dispose", returnDueOn: "", depositAmount: "" },
			fields: [...block("rep.oldPart", [{ name: "name", label: "name", required: true }, { name: "partId", label: "rep.replacedBy", type: "select", options: parts }, { name: "serialNumber", label: "serialNumber", maxLength: 100 }, { name: "condition", label: "rep.condition" }, { name: "hasData", label: "rep.hasData", type: "check", hint: "rep.hasDataHint" }]),
				...block("mb.whereTo", [{ name: "disposition", label: "rep.dispositionLabel", type: "select", options: this.dispositions() }, { name: "returnDueOn", label: "rep.returnDueOn", type: "date", visible: "${r>/disposition} === 'supplier'" }, { name: "depositAmount", label: "rep.deposit", type: "number", visible: "${r>/disposition} === 'supplier'" }])],
			save: (v) => this.post(`repairs/${this.key}/old-parts`, { ...(v.partId ? { partId: v.partId } : {}), name: v.name, serialNumber: v.serialNumber, condition: v.condition, hasData: v.hasData, disposition: v.disposition, returnDueOn: v.returnDueOn || null, depositAmount: v.depositAmount ? toDecimal(v.depositAmount) : null })
		}));
	}
	onSettleOldPart(event: Button$PressEvent) {
		const x = this.row<OldPart>(event.getSource());
		void this.after(openRecord(this, {
			title: `${this.text("rep.settle")}: ${x.name}`, saveText: this.text("rep.settle"), data: { disposition: x.disposition, note: "" }, fields: [{ name: "disposition", label: "rep.dispositionLabel", type: "select", options: this.dispositions() }, { name: "note", label: "pur.remark", type: "area" }],
			save: (v) => this.post(`repair-old-parts/${x.id}/settle`, { disposition: v.disposition, note: v.note }, x.version)
		}));
	}

	// ── Leihgerät und Tausch ──
	onAddLoan() {
		const operationId = newId();
		void this.after(openRecord(this, {
			title: this.text("rep.addLoan"), data: { serial: "", dueOn: "", conditionOut: "", accessories: "" }, fields: [{ name: "serial", label: "serialNumber", required: true, maxLength: 100, hint: "rep.scanHint" }, { name: "dueOn", label: "rep.loanDue", type: "date", required: true }, { name: "conditionOut", label: "rep.condition" }, { name: "accessories", label: "rep.accessories" }],
			save: (v) => { for (const k of ["serial", "dueOn"]) if (!v[k]) throw this.supply.invalid(k); return this.post(`repairs/${this.key}/loans`, { operationId, serial: v.serial, dueOn: v.dueOn, conditionOut: v.conditionOut, accessories: v.accessories }); }
		}));
	}
	async onReturnLoan(event: Button$PressEvent) {
		const x = this.row<Loan>(event.getSource()), operationId = newId();
		let places: Option[] = [];
		if (!(await this.run(async () => { places = await this.supply.locations(); }))) return;
		await this.after(openRecord(this, {
			title: `${this.text("rep.returnLoan")}: ${x.productName} ${x.serial}`, saveText: this.text("rep.returnLoan"), data: { locationId: places[0]?.key ?? "", state: "available", conditionIn: "" },
			fields: [{ name: "locationId", label: "pur.to", type: "select", options: places, required: true }, { name: "state", label: "pur.toState", type: "select", options: this.states() }, { name: "conditionIn", label: "rep.condition" }],
			save: (v) => this.post(`repair-loans/${x.id}/return`, { operationId, locationId: v.locationId, state: v.state, conditionIn: v.conditionIn })
		}));
	}
	onExchange() {
		const o = this.repair();
		void this.after(openRecord(this, {
			title: this.text("rep.exchangeDo"), saveText: this.text("rep.exchangeDo"),
			data: { hint: this.text("rep.exchangeHint", [o.serialNumber]), newSerial: o.rmas.find((r) => r.replacementSerial)?.replacementSerial ?? "", manufacturer: o.manufacturer, model: o.model, reason: "", consentBy: "", dataMigrated: false, moveContracts: true, warrantyUntil: "" },
			fields: [{ name: "hint", label: "rep.note", type: "strip" }, ...block("mb.newDevice", [{ name: "newSerial", label: "rep.newSerial", required: true, maxLength: 100, hint: "rep.scanHint" }, { name: "manufacturer", label: "manufacturer", maxLength: 100 }, { name: "model", label: "assetModel", maxLength: 100 }, { name: "warrantyUntil", label: "warrantyUntil", type: "date" }]),
				...block("mb.consent", [{ name: "reason", label: "pur.reason", required: true }, { name: "consentBy", label: "rep.consentBy", required: true },
				{ name: "dataMigrated", label: "rep.dataMigrated", type: "check" }, { name: "moveContracts", label: "rep.moveContracts", type: "check" }])],
			save: (v) => {
				for (const k of ["newSerial", "reason", "consentBy"]) if (!(v[k] as string).trim()) throw this.supply.invalid(k);
				return this.post(`repairs/${o.id}/exchange`, { newSerial: v.newSerial, manufacturer: v.manufacturer, model: v.model, reason: v.reason, consentBy: v.consentBy, dataMigrated: v.dataMigrated, moveContracts: v.moveContracts, warrantyUntil: v.warrantyUntil || null });
			}
		}));
	}
}
