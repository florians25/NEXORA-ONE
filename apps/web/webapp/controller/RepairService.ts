import { printLabels } from "../service/labels";
import type { Button$PressEvent } from "sap/m/Button";
import type { MenuItem$PressEvent } from "sap/m/MenuItem";
import Button from "sap/m/Button";
import Label from "sap/m/Label";
import MessageToast from "sap/m/MessageToast";
import VBox from "sap/m/VBox";
import type FileUploader from "sap/ui/unified/FileUploader";
import type { FileUploader$ChangeEvent } from "sap/ui/unified/FileUploader";
import type JSONModel from "sap/ui/model/json/JSONModel";
import SignaturePad from "../control/SignaturePad";
import type { Check, Erasure, Estimate, Loan, Rma } from "../model/repairTypes";
import { toDecimal, toInput } from "../model/supplyFormatter";
import { request, upload } from "../service/Api";
import linesEditor, { chosenProduct, type LineField } from "../service/LinesEditor";
import { block } from "../service/formBlocks";
import { signByLink, signHere, withdrawLink, type Signable } from "../service/Signing";
import { etag, NONE } from "../service/SupplyDialogs";
import { R } from "./OrderBase";
import { openRecord, toInstant, toLocal, type Field, type Option, type Values } from "./RecordDialog";
import RepairParts from "./RepairParts";

/** Zeile des Vorschlags; ohne Artikel nennt label, wofür er fehlt */
interface Draft { productId: string | null; name: string; label: string; quantity: string; unit: string; unitPrice: string }

/** Mögliche nächste Schritte beim Hersteller; der Server prüft sie erneut. */
const RMA_NEXT: Record<string, string[]> = { requested: ["approved", "shipped", "rejected", "cancelled"], approved: ["shipped", "cancelled"], shipped: ["at_supplier", "returning", "received"], at_supplier: ["returning", "received"], returning: ["received"], received: ["closed"] };

/**
 * Prüfungen, Voranschlag, Hersteller, Löschfreigaben, Übergabe und Dateien einer Reparatur.
 * @namespace nexora.web.controller
 */
export default abstract class RepairService extends RepairParts {
	// ── Prüfungen ──
	async onAddChecks() {
		let templates: Option[] = [];
		if (!(await this.run(async () => { templates = await this.pickList("ChecklistTemplates"); }))) return;
		const phase = this.repair().status === "quality" ? "quality" : "diagnosis", empty = { title: "", unit: "", minValue: "", maxValue: "" };
		const fields: LineField[] = [{ name: "title", label: "rep.checkTitle", wide: true, maxLength: 300 }, { name: "unit", label: "col.unit", maxLength: 20 }, { name: "minValue", label: "rep.min", type: "number" }, { name: "maxValue", label: "rep.max", type: "number" }];
		await this.after(openRecord(this, {
			title: this.text("rep.addChecks"), wide: true, data: { phase, templateId: "", items: [empty] }, fields: [{ name: "phase", label: "rep.phaseLabel", type: "select", options: this.options("rep.phase.", ["diagnosis", "quality"]) }, { name: "templateId", label: "order.template", type: "select", options: [NONE, ...templates] }],
			extra: [linesEditor(this, { path: "items", title: "rep.checks", heading: "{r>title}", fields, removable: true, add: { text: this.text("rep.addCheck"), line: () => ({ ...empty }) } })],
			save: (v) => {
				const items = (v.items as (typeof empty)[]).filter((x) => x.title.trim()).map((x) => ({ title: x.title, unit: x.unit, minValue: x.minValue ? toDecimal(x.minValue) : null, maxValue: x.maxValue ? toDecimal(x.maxValue) : null }));
				return this.post(`repairs/${this.key}/checks`, { phase: v.phase, ...(v.templateId ? { templateId: v.templateId } : {}), ...(items.length ? { items } : {}) });
			}
		}));
	}
	private setCheck(x: Check, body: object) { return request("PATCH", `${R}/repair-checks/${x.id}`, body, etag(x.version)); }
	onPassCheck(event: Button$PressEvent) { const x = this.row<Check>(event.getSource()); if (x.minValue !== null || x.maxValue !== null) this.editCheck(x); else void this.change(() => this.setCheck(x, { result: "passed" })); }
	onEditCheck(event: Button$PressEvent) { this.editCheck(this.row<Check>(event.getSource())); }
	private editCheck(x: Check) {
		void this.after(openRecord(this, {
			title: x.title, data: { result: x.result === "open" ? "passed" : x.result, measured: toInput(x.measured), note: x.note, limits: this.rf.limits(x.minValue, x.maxValue, x.unit) },
			fields: [...(x.minValue !== null || x.maxValue !== null ? [{ name: "limits", label: "rep.limits", type: "strip" } satisfies Field] : []), { name: "measured", label: "rep.measured", type: "number" }, { name: "result", label: "rep.resultLabel", type: "select", options: this.options("rep.check.", ["passed", "failed", "not_applicable", "open"]) }, { name: "note", label: "pur.remark", type: "area" }],
			save: (v) => this.setCheck(x, { result: v.result, measured: v.measured ? toDecimal(v.measured) : null, note: v.note }), remove: { text: this.text("delete"), action: () => request("DELETE", `${R}/repair-checks/${x.id}`, undefined, etag(x.version)) }
		}));
	}

	// ── Voranschlag ──
	async onEstimate() {
		const o = this.repair();
		let items: Draft[] = [];
		if (!(await this.run(async () => { items = (await request<{ items: Draft[] }>("GET", `${R}/repairs/${o.id}/estimate-draft`)).items; }))) return;
		// Bezeichnung, Einheit und Steuer kommen aus dem Artikel; änderbar sind Zusatz, Menge und Preis
		const fields: LineField[] = [{ name: "name", label: "pur.product", type: "product", allProducts: true, required: true, wide: true, hint: "pur.productHint" }, { name: "missing", label: "rep.note", type: "info", wide: true, visible: "!${r>nameId} && !!${r>missing}" },
			{ name: "description", label: "rep.lineText", wide: true, maxLength: 500 }, { name: "quantity", label: "pur.quantity", type: "number", required: true }, { name: "unit", label: "col.unit", type: "info" }, { name: "unitPrice", label: "pur.unitPrice", type: "number", required: true }];
		await this.after(openRecord(this, {
			title: `${this.text("rep.estimateCreate")}: ${o.number}`, saveText: this.text("rep.estimateSend"), wide: true,
			data: { hint: this.text("rep.estimateHint"), validUntil: "", note: "", items: items.map((x) => ({ name: x.name, nameId: x.productId ?? "", missing: this.text("rep.lineMissing", [x.label]), description: "", quantity: toInput(x.quantity), unit: x.unit, unitPrice: toInput(x.unitPrice, 2) })) },
			fields: [{ name: "hint", label: "rep.note", type: "strip" }, { name: "validUntil", label: "rep.validUntil", type: "date" }, { name: "note", label: "rep.estimateNote", type: "area" }],
			extra: [linesEditor(this, { path: "items", title: "positions", heading: "{= ${r>name} || ${i18n>pur.newLine} }", fields, removable: true, changed: this.takeArticle, add: { text: this.text("rep.addLine"), line: () => ({ name: "", nameId: "", missing: "", description: "", quantity: "1", unit: "", unitPrice: "" }) } })],
			save: (v) => this.post(`repairs/${o.id}/estimates`, { ...(v.validUntil ? { validUntil: v.validUntil } : {}), note: v.note, items: (v.items as Record<string, string>[]).map((x) => ({ productId: x.nameId || null, description: x.description, quantity: toDecimal(x.quantity), unitPrice: toDecimal(x.unitPrice) })) }, o.version)
		}));
	}
	/** Der gewählte Artikel bringt Einheit und den Preis dieses Kunden mit; der Preis bleibt änderbar. */
	private readonly takeArticle = async (name: string, _line: Values, model: JSONModel, path: string) => {
		if (name !== "name") return;
		const id = chosenProduct(model, `${path}/nameId`, `${path}/name`)?.ID, quantity = toDecimal(model.getProperty(`${path}/quantity`));
		if (!id) { model.setProperty(`${path}/unit`, ""); return; }
		const x = await request<{ unit: string; unitPrice: string }>("GET", `${R}/repairs/${this.key}/estimate-products/${id}${/^\d{1,11}(\.\d{1,3})?$/.test(quantity) ? `?quantity=${quantity}` : ""}`);
		if (model.getProperty(`${path}/nameId`) !== id) return;
		model.setProperty(`${path}/unit`, x.unit); model.setProperty(`${path}/unitPrice`, toInput(x.unitPrice, 2));
	};
	onEstimatePdf(event: Button$PressEvent) { this.open(`${R}/repair-estimates/${this.row<Estimate>(event.getSource()).id}/pdf`); }
	onSignedPdf(event: Button$PressEvent) { this.open(`${R}/repair-estimates/${this.row<Estimate>(event.getSource()).id}/signed.pdf`); }
	private signable(e: Estimate): Signable {
		const o = this.repair(), path = `${R}/repair-estimates/${e.id}`;
		return { path, sha256: e.sha256, pdf: `${path}/pdf`, heading: () => this.text("sig.heading", [`${o.number}-KV${e.revision}`, this.of.money(e.gross)]), name: o.signer.name, email: o.signer.email };
	}
	onSignHere(event: MenuItem$PressEvent) { void this.after(signHere(this, this.signable(this.row<Estimate>(event.getSource() as never)))); }
	onSignLink(event: MenuItem$PressEvent) { void this.after(signByLink(this, this.signable(this.row<Estimate>(event.getSource() as never)))); }
	onSignWithdraw(event: MenuItem$PressEvent) { const { id } = this.row<Estimate>(event.getSource() as never); void this.change(() => withdrawLink(`${R}/repair-estimates/${id}`)); }
	/** Entscheidung, die nicht im Portal fiel */
	onEstimateDecision(event: Button$PressEvent) {
		const e = this.row<Estimate>(event.getSource());
		void this.after(openRecord(this, {
			title: `${this.text("rep.decisionRecord")} (${this.of.money(e.gross)})`, data: { decision: "accept", name: "", channel: "phone", note: "" },
			fields: [{ name: "decision", label: "rep.decision", type: "select", options: this.options("rep.decide.", ["accept", "reject"]) }, { name: "name", label: "rep.decidedBy", required: true }, { name: "channel", label: "rep.channelLabel", type: "select", options: this.options("rep.channel.", ["onsite", "phone", "written"]) }, { name: "note", label: "pur.remark", type: "area" }],
			save: (v) => { if (!(v.name as string).trim()) throw this.supply.invalid("name"); return this.post(`repair-estimates/${e.id}/decision`, { decision: v.decision, name: v.name, channel: v.channel, note: v.note, sha256: e.sha256 }); }
		}));
	}

	// ── Hersteller ──
	onRmaPdf(event: Button$PressEvent) { this.open(`${R}/repair-rmas/${this.row<Rma>(event.getSource()).id}/pdf`); }
	onRmaLabel(event: Button$PressEvent) { void printLabels(this, "repair-rmas", [this.row<Rma>(event.getSource()).id]); }
	onLoanPdf(event: Button$PressEvent) { this.open(`${R}/repair-loans/${this.row<Loan>(event.getSource()).id}/pdf`); }
	/** Angaben für den Begleitschein; nichts davon ist Pflicht */
	private slipFields(): Field[] {
		return [
			...block("mb.slip", [
				{ name: "claim", label: "rep.claim", type: "select", options: [NONE, ...this.options("rep.claim.", ["warranty", "guarantee", "contract", "paid"])] }, { name: "wish", label: "rep.wish", type: "select", options: [NONE, ...this.options("rep.wish.", ["repair", "replace", "credit", "quote"])] },
				{ name: "faultPattern", label: "rep.pattern", type: "select", options: [NONE, ...this.options("rep.pattern.", ["permanent", "sporadic"])] }, { name: "dataState", label: "rep.dataState", type: "select", options: [NONE, ...this.options("rep.dataState.", ["none", "removed", "erased", "kept"])] },
				{ name: "accessories", label: "rep.enclosed", maxLength: 1000 }, { name: "packages", label: "rep.packages", type: "number" }, { name: "condition", label: "rep.condition", type: "area", maxLength: 1000 }, { name: "tests", label: "rep.tests", type: "area", maxLength: 2000 }
			]),
			...block("mb.proof", [
				{ name: "articleNumber", label: "rep.articleNumber", maxLength: 100 }, { name: "purchaseReference", label: "rep.purchaseReference", maxLength: 100 }, { name: "purchasedOn", label: "rep.purchasedOn", type: "date" }, { name: "warrantyUntil", label: "rep.warrantyUntil", type: "date" }
			])
		];
	}
	private slipOf(v: Record<string, unknown>) {
		const packages = Number(v.packages || 1);
		if (!Number.isInteger(packages) || packages < 1 || packages > 99) throw this.supply.invalid("packages");
		return { ...Object.fromEntries(["articleNumber", "purchaseReference", "accessories", "condition", "tests"].map((k) => [k, v[k] ?? ""])), ...Object.fromEntries(["claim", "wish", "faultPattern", "dataState", "purchasedOn", "warrantyUntil"].map((k) => [k, v[k] || null])), packages };
	}
	async onAddRma() {
		const o = this.repair();
		let suppliers: Option[] = [], draft: Record<string, string | null> = {};
		if (!(await this.run(async () => { [suppliers, draft] = await Promise.all([this.supply.suppliers(), request<typeof draft>("GET", `${R}/repairs/${o.id}/rma-draft`)]); }))) return;
		await this.after(openRecord(this, {
			title: this.text("rep.addRma"), wide: true, data: { supplierId: suppliers[0]?.key ?? "", rmaNumber: "", reason: "", advance: false, returnDueOn: "", wish: "", faultPattern: "", dataState: "", purchaseReference: "", purchasedOn: "", accessories: "", packages: "1", ...Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, v ?? ""])) },
			fields: [...block("mb.rma", [{ name: "supplierId", label: "pur.supplier", type: "select", options: suppliers, required: true }, { name: "rmaNumber", label: "rep.rmaNumber", maxLength: 100 }, { name: "itemName", label: "rep.item", required: true }, { name: "serialNumber", label: "serialNumber", maxLength: 100 }, { name: "reason", label: "rep.fault", type: "area", required: true }, { name: "advance", label: "rep.advance", type: "check", hint: "rep.advanceHint" }, { name: "returnDueOn", label: "rep.returnDueOn", type: "date", visible: "!!${r>/advance}" }]), ...this.slipFields()],
			save: (v) => this.post(`repairs/${o.id}/rmas`, { supplierId: v.supplierId, rmaNumber: v.rmaNumber, itemName: v.itemName, serialNumber: v.serialNumber, reason: v.reason, advance: v.advance, returnDueOn: v.returnDueOn || null, ...this.slipOf(v) })
		}));
	}
	async onEditRma(event: Button$PressEvent) {
		const x = this.row<Rma>(event.getSource());
		let credits: Option[] = [NONE];
		if (this.may("purchase.read") && !(await this.run(async () => {
			const filter = encodeURIComponent(`SupplierID eq ${x.supplierId} and Kind eq 'credit_note'`);
			credits = [NONE, ...(await request<{ value: { ID: string; Number: string; SupplierNumber: string }[] }>("GET", `/odata/v4/SupplierInvoices?$select=ID,Number,SupplierNumber&$filter=${filter}`)).value.map((c) => ({ key: c.ID, text: `${c.Number} · ${c.SupplierNumber}` }))];
		}))) return;
		const closing = "${r>/status} === 'closed'";
		let arrived = false;
		await this.after(openRecord(this, {
			title: `${this.text("rep.rmaTitle")}: ${x.itemName}`, wide: true, data: { ...Object.fromEntries(Object.entries(x).map(([k, v]) => [k, v ?? ""])), costAmount: toInput(x.costAmount, 2), packages: String(x.packages) },
			fields: [...block("mb.rma", [{ name: "status", label: "status", type: "select", options: this.options("rep.rma.", [x.status, ...(RMA_NEXT[x.status] ?? [])]) }, { name: "rmaNumber", label: "rep.rmaNumber", maxLength: 100 }]),
				...block("mb.shipping", [{ name: "carrier", label: "pur.carrier", maxLength: 100 }, { name: "trackingNumber", label: "pur.trackingNumber", maxLength: 100 }, { name: "shippedOn", label: "rep.shippedOn", type: "date" },
				{ name: "expectedOn", label: "rep.expectedOn", type: "date" }, { name: "receivedOn", label: "rep.receivedOn", type: "date" }]),
				...block("mb.reaction", [{ name: "reaction", label: "rep.reactionLabel", type: "select", options: [NONE, ...this.options("rep.reaction.", ["repaired", "replaced", "credited", "rejected", "quoted"])] }, { name: "replacementSerial", label: "rep.replacementSerial", maxLength: 100 },
				{ name: "creditInvoiceId", label: "rep.creditInvoice", type: "select", options: credits, visible: "${r>/reaction} === 'credited'" }, { name: "costBearer", label: "rep.bearerLabel", type: "select", options: [NONE, ...this.options("rep.bearer.", ["supplier", "own", "customer"])], visible: `${closing} || !!\${r>/costBearer}` },
				{ name: "costAmount", label: "rep.costAmount", type: "number", visible: "${r>/costBearer} === 'own'" }, { name: "costNote", label: "pur.remark", type: "area" }]), ...(["requested", "approved"].includes(x.status) ? this.slipFields() : [])],
			save: (v) => {
				arrived = v.status === "received" && x.status !== "received";
				const texts = Object.fromEntries(["rmaNumber", "carrier", "trackingNumber", "replacementSerial", "costNote"].map((k) => [k, v[k]])), refs = Object.fromEntries(["shippedOn", "expectedOn", "receivedOn", "reaction", "creditInvoiceId", "costBearer"].map((k) => [k, v[k] || null]));
				return request("PATCH", `${R}/repair-rmas/${x.id}`, { ...(v.status !== x.status ? { status: v.status } : {}), ...texts, ...refs, ...(["requested", "approved"].includes(x.status) ? this.slipOf(v) : {}), ...(this.may("sales.internal") || v.costAmount ? { costAmount: v.costAmount ? toDecimal(v.costAmount) : null } : {}) }, etag(x.version));
			}
		}));
		if (arrived) await printLabels(this, "repair-rmas", [x.id]);
	}

	// ── Löschung und Entsorgung ──
	onAddErasure() {
		const media = [NONE, ...this.repair().oldParts.filter((x) => !x.settledAt).map((x) => ({ key: x.id, text: x.name }))];
		void this.after(openRecord(this, {
			title: this.text("rep.addErasure"), saveText: this.text("rep.requestApproval"), data: { hint: this.text("rep.erasureHint"), action: "erase", subject: "", method: "", oldPartId: "" },
			fields: [{ name: "hint", label: "rep.note", type: "strip" }, { name: "action", label: "rep.actionLabel", type: "select", options: this.options("rep.erase.", ["erase", "dispose", "erase_dispose"]) }, { name: "subject", label: "rep.subject", required: true, maxLength: 300 }, { name: "method", label: "rep.method", maxLength: 500 }, { name: "oldPartId", label: "rep.oldPart", type: "select", options: media }],
			save: (v) => this.post(`repairs/${this.key}/erasures`, { action: v.action, subject: v.subject, method: v.method, ...(v.oldPartId ? { oldPartId: v.oldPartId } : {}) })
		}));
	}
	onDecideErasure(event: Button$PressEvent) {
		const x = this.row<Erasure>(event.getSource());
		void this.after(openRecord(this, {
			title: `${this.text("rep.decisionRecord")}: ${x.subject}`, data: { decision: "accept", name: "", channel: "written", note: "" },
			fields: [{ name: "decision", label: "rep.decision", type: "select", options: this.options("rep.decide.", ["accept", "reject"]) }, { name: "name", label: "rep.decidedBy", required: true }, { name: "channel", label: "rep.channelLabel", type: "select", options: this.options("rep.channel.", ["written", "onsite"]) }, { name: "note", label: "pur.remark", type: "area" }],
			save: (v) => this.post(`repair-erasures/${x.id}/decision`, { decision: v.decision, name: v.name, channel: v.channel, note: v.note }, x.version)
		}));
	}
	onExecuteErasure(event: Button$PressEvent) {
		const x = this.row<Erasure>(event.getSource());
		void this.after(openRecord(this, {
			title: `${this.text("rep.execute")}: ${x.subject}`, saveText: this.text("rep.execute"), data: { method: x.method, note: "" }, fields: [{ name: "method", label: "rep.method", required: true, maxLength: 500 }, { name: "note", label: "pur.remark", type: "area" }],
			save: (v) => { if (!(v.method as string).trim()) throw this.supply.invalid("method"); return this.post(`repair-erasures/${x.id}/execute`, { method: v.method, note: v.note }, x.version); }
		}));
	}
	onWithdrawErasure(event: Button$PressEvent) { const x = this.row<Erasure>(event.getSource()); void this.change(() => this.post(`repair-erasures/${x.id}/withdraw`, undefined, x.version)); }

	// ── Übergabe ──
	protected handover(): Promise<unknown> {
		const o = this.repair(), pad = new SignaturePad();
		pad.setProperty("label", this.text("pur.signaturePad"));
		return this.after(openRecord(this, {
			title: `${this.text("rep.handover")}: ${o.number}`, saveText: this.text("rep.handover"), page: true, data: { way: "pickup", name: "", handedOverAt: toLocal(new Date()), accessories: o.accessories, trackingNumber: "", note: "" },
			fields: [...block("mb.receiver", [{ name: "way", label: "rep.wayLabel", type: "select", options: this.options("rep.way.", ["pickup", "delivery", "shipping", "disposed"]) }, { name: "name", label: "pur.receivedBy", required: true }, { name: "handedOverAt", label: "pur.handedOverAt", type: "datetime", required: true }, { name: "trackingNumber", label: "pur.trackingNumber", maxLength: 100, visible: "${r>/way} === 'shipping'" }]), ...block("mb.given", [{ name: "accessories", label: "rep.accessories" }, { name: "note", label: "pur.remark", type: "area", hint: "rep.unsignedHint" }])],
			extra: [new VBox({ renderType: "Bare", items: [new Label({ text: this.text("pur.signature") }), pad, new Button({ text: this.text("pur.signatureClear"), type: "Transparent", press: () => pad.clear() })] }).addStyleClass("nxStack mbSign")],
			save: (v) => {
				const signature = pad.image(), at = toInstant(v.handedOverAt);
				if (!(v.name as string).trim()) throw this.supply.invalid("name");
				if (!at) throw this.supply.invalid("handedOverAt");
				return this.post(`repairs/${o.id}/handover`, { way: v.way, name: v.name, handedOverAt: at, accessories: v.accessories, trackingNumber: v.trackingNumber, note: v.note, ...(signature ? { signature } : {}) }, o.version);
			}
		}));
	}

	// ── Dateien ──
	onUpload(event: FileUploader$ChangeEvent) {
		const file = (event.getParameter("files") as File[] | undefined)?.[0], phase = ["registered", "received"].includes(this.repair().status) ? "intake" : "work";
		(event.getSource() as FileUploader).clear();
		if (file) void this.change(() => upload(`${R}/repairs/${this.key}/files?phase=${phase}&fileName=${encodeURIComponent(file.name)}`, file, (percent) => { if (percent < 100) MessageToast.show(`${toInput(String(percent))} %`, { duration: 500 }); }));
	}
	onOpenFile(event: Button$PressEvent) { this.open(`${R}/repair-files/${this.row<{ id: string }>(event.getSource() as never).id}/content`); }
	onShareFile(event: Button$PressEvent) { const f = this.row<{ id: string; customerVisible: boolean }>(event.getSource()); void this.change(() => request("PATCH", `${R}/repair-files/${f.id}`, { customerVisible: !f.customerVisible })); }
}
