import type { Button$PressEvent } from "sap/m/Button";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import { signatureText, signByLink, signHere, withdrawLink, type Signable, type Signature } from "../service/Signing";
import { showDecimal } from "../model/salesFormatter";
import { request } from "../service/Api";
import { berlinDay } from "../service/dates";
import { informOverrun, overrunTexts, type Overrun } from "../service/estimateOverrun";
import { isUndeliverable, sendAnyway } from "../service/undeliverable";
import { loadDocumentFlow } from "../service/documentFlow";
import { R } from "./OrderBase";
import { openRecord, type Values } from "./RecordDialog";
import type { Row } from "./SalesBase";
import SalesLines, { type Line } from "./SalesLines";
import SalesObject from "./SalesObject";
import { openPick, type PickRow } from "./SalesPick";
import { InvoiceFrom } from "../service/invoiceFrom";
import { pathOf, type PathStep } from "../service/workPage";
import { RecordExtras } from "../service/recordExtras";

interface Ref { id: string; name: string }
export interface Item extends Line { id: string; ordered: string; scheduled: string; delivered: string; billedQuantity: string; billedPercent: string; billedAmount: string; openBilling: string; openOrder: string; openSchedule: string; netAmount: string }
export interface Doc {
	id: string; version: number; kind: "quote" | "order"; estimate: boolean; number: string; revision: number; status: string; title: string; documentDate: string; validUntil: string | null; followUpOn: string | null; discountPercent: string; netTotal: string; expired: boolean;
	partner: Ref & { number: string; email: string; status: string }; contact: (Ref & { email: string }) | null; opportunity: (Ref & { number: string; title: string }) | null; items: Item[]; totals: { net: string; gross: string; margin?: string };
	signature?: Signature; overrun?: Overrun | null; files: { id: string; sha256: string }[]; orders: { id: string }[]; quote: Ref | null; transfers: { withdrawnAt: string | null }[]; revisions: { id: string; status: string }[];
}
const has = (value: string | null | undefined) => /[1-9]/.test(value ?? "") && !value!.startsWith("-");

/**
 * Angebot und Kundenauftrag: eine Seite für beide Belegarten.
 * @namespace nexora.web.controller
 */
export default class SalesDocument extends SalesObject {
	private approval: RecordExtras | undefined;
	private readonly invoice = new InvoiceFrom(this);
	lines: SalesLines;

	onInit() {
		this.lines = new SalesLines(this);
		const step = (id: string, text: string, press: () => void) => ({ id, text: this.text(text), model: "o", path: `/may/${id}`, press });
		this.startWork(["quote", "salesOrder"], ["customerCard", "moneyCard", "detailCard"], [["sales.read", "SalesProgress", "progressHost"], ["sales.read", "SalesActivities", "activityHost"], ["sales.read", "SalesFiles", "filesHost"]], [
			step("deliver", "ma.deliver", () => this.router().navTo("fulfilment", { id: this.id })), step("serviceOrder", "sal.createServiceOrder", () => void this.onServiceOrder()), this.invoice.step(),
			step("createProject", "prj.create", () => this.router().navTo("projects", { "?query": { newFor: `doc:${this.id}` } })), step("createContract", "con.create", () => this.router().navTo("contracts", { "?query": { newFor: `doc:${this.id}` } }))
		]);
	}
	doc() { return this.data<Doc>(); }
	internal() { return this.may("sales.internal"); }
	isQuote() { return this.doc().kind === "quote"; }
	/** Pflicht- und Zahlenfelder eines Dialogs prüfen */
	require(values: Values, needed: string[], numbers: string[]) { this.needed(values, ...needed); this.decimals(values, numbers.filter((n) => n in values)); }
	protected activityOf() { return { DocumentID: this.id }; }

	protected async fetch(id: string) {
		const [doc, activities, history] = await Promise.all([request<Doc>("GET", `${R}/sales/documents/${id}`), this.activities("DocumentID", id), this.history(id)]);
		const quote = doc.kind === "quote", write = this.may("sales.write"), { status } = doc;
		const items = doc.items.filter((i) => i.kind === "item"), counted = items.filter((i) => !i.optional || i.selected);
		const sum = (list: string[]) => list.filter(has).length;
		const may = {
			edit: write && status === (quote ? "draft" : "open"), send: quote && write && status === "draft" && items.length > 0, decide: quote && write && status === "sent" && !doc.expired, sign: quote && write && status === "sent" && !doc.expired && doc.files.length > 0, remind: quote && write && status === "sent" && !doc.expired,
			revise: quote && write && ["sent", "rejected", "expired"].includes(status) && !doc.revisions.some((r) => r.status === "draft"), remove: quote && write && status === "draft", convert: quote && write && !["draft", "superseded"].includes(status), follow: quote && write && status === "sent",
			order: quote && write && status === "accepted" && counted.some((i) => has(i.openOrder)), copy: write, inform: write,
			confirm: !quote && write && status === "open" && items.length > 0, serviceOrder: !quote && this.may("order.write") && status === "open" && items.some((i) => has(i.openSchedule)),
			deliver: !quote && this.may("stock.read") && status === "open" && items.some((i) => i.stocked), createProject: this.may("project.write") && ["open", "sent", "accepted"].includes(status), createContract: this.may("contract.write") && this.may("partner.read") && ["open", "accepted"].includes(status),
			transfer: !quote && status === "open" && (write || this.may("billing.run")) && items.some((i) => has(i.openBilling)), withdraw: status === "open" && (write || this.may("billing.run")),
			complete: !quote && write && status === "open" && items.length > 0, cancel: !quote && write && status === "open" && !doc.transfers.some((t) => !t.withdrawnAt), reopen: !quote && write && status === "completed"
		};
		const billed = sum(items.filter((i) => !i.stocked).map((i) => i.openBilling));
		return {
			...doc, ...overrunTexts(this, doc.overrun), activities, history, may, path: this.path(doc, items, billed), internal: this.internal(), isQuote: quote, items: undefined, all: doc.items,
			progress: items.map((i) => ({ ...i, billedText: has(i.billedPercent) ? `${showDecimal(i.billedPercent)} %` : this.sf.amount(i.billedQuantity, i.unit), billedShare: has(i.billedPercent) ? this.sf.share(i.billedPercent, "100") : this.sf.share(i.billedQuantity, i.quantity) })),
			openBilling: billed, openText: this.text("sal.openLines", [String(billed), String(items.filter((i) => !i.stocked).length)]), next: this.hint(doc), signatureText: signatureText(this, doc.signature)
		} as object;
	}
	/** Weg des Belegs: das Angebot bis zum Auftrag, der Auftrag über Ausführung und Abrechnung bis zum Abschluss */
	private path(d: Doc, items: Item[], openBilling: number): PathStep[] {
		const names = (keys: string[]) => keys.map((k) => this.text(k));
		if (d.kind === "quote") {
			const ended = ["rejected", "expired", "superseded"].includes(d.status) || d.expired, steps = names(["sal.status.draft", "sal.status.sent", ended ? `sal.status.${d.expired ? "expired" : d.status}` : "sal.status.accepted", "ma.step.ordered"]);
			if (ended) return pathOf(steps, 2, "ended");
			return d.orders.length ? pathOf(steps, 3, "done") : pathOf(steps, ["draft", "sent", "accepted"].indexOf(d.status));
		}
		const steps = names(["ma.step.order", "ma.step.fulfil", "ma.step.bill", "sal.status.completed"]);
		if (d.status === "completed") return pathOf(steps, 3, "done");
		if (!items.length) return pathOf(steps, 0);
		// Lagerware rechnet die Lieferung ab; sie ist mit der Ausführung erledigt
		const waiting = items.some((i) => (i.stocked ? this.sf.share(i.delivered, i.quantity) < 100 : has(i.openSchedule) && has(i.openBilling)));
		return waiting ? pathOf(steps, 1) : pathOf(steps, 2, openBilling ? "current" : "done");
	}
	/** Der nächste sinnvolle Schritt als Satz */
	private hint(d: Doc): string {
		if (d.kind === "order") return "";
		if (d.expired || d.status === "expired") return this.text(d.estimate ? "sal.hint.expired_estimate" : "sal.hint.expired");
		if (d.estimate && d.status === "sent") return this.text("sal.hint.sent_estimate");
		return ["draft", "sent", "accepted", "superseded"].includes(d.status) ? this.text(`sal.hint.${d.status}${d.status === "accepted" && d.orders.length ? "_ordered" : ""}`) : "";
	}
	protected shown() {
		const d = this.data<Doc & { all: Item[]; may: { edit: boolean } }>();
		this.lines.show({ ...d, items: d.all }, d.may.edit);
		if (d.kind === "quote") void (this.approval ??= new RecordExtras(this, "quote", "extras", () => this.load())).load(d.id); else this.approval?.hide();
		if (d.kind === "order") void this.invoice.load(d.id); else this.json("bill").setProperty("/open", 0);
		void this.run(() => loadDocumentFlow(this, d.kind, d.id, Object.fromEntries(d.all.map((i) => [i.id, i.name]))));
	}

	// ── Positionen: Handler löst UI5 schon beim Aufbau der View auf, der Editor entsteht erst danach ──
	onLineSuggest(event: Parameters<SalesLines["onSuggest"]>[0]) { void this.lines.onSuggest(event); }
	onLineProduct(event: Parameters<SalesLines["onProduct"]>[0]) { void this.lines.onProduct(event); }
	onLineAddFree() { void this.lines.onAddFree(); }
	onLineAddText() { void this.lines.onAddText(); }
	onLineReprice() { void this.lines.onReprice(); }
	onLineDrop(event: Parameters<SalesLines["onDrop"]>[0]) { void this.lines.onDrop(event); }
	onLineChange() { void this.lines.onChange(); }
	onLinePrice(event: Parameters<SalesLines["onPrice"]>[0]) { void this.lines.onPrice(event); }
	onLineDetail(event: ListItemBase$PressEvent) { void this.lines.onDetail(event); }
	onLineMenu(event: Parameters<SalesLines["onMenu"]>[0]) { void this.lines.onMenu(event); }
	onLineSave() { void this.lines.onSave(); }
	onLineDiscard() { void this.lines.onDiscard(); }

	// ── Befehle ──
	private command<T = { id?: string; mailed?: boolean }>(action: string, body: object = {}) {
		const d = this.doc();
		return request<T>("POST", `${R}/sales/documents/${d.id}/${action}`, body, { "If-Match": `W/"${d.version}"` });
	}
	private settled() { return this.lines.settled(); }
	private mailResult(asked: boolean, mailed: boolean | undefined) {
		if (asked && !mailed) MessageBox.information(this.text("sal.mailBlocked"));
		else MessageToast.show(this.text(asked ? "sal.mailQueued" : "saved"));
	}
	private receiver() { const d = this.doc(); return d.contact?.email || d.partner.email; }
	private async mailDialog(title: string, action: string, hint: string) {
		if (!(await this.settled())) return;
		const to = this.receiver();
		let result: { mailed?: boolean } = {}, asked = false;
		const saved = await openRecord(this, {
			title: this.text(title), saveText: this.text(title), data: { mail: !!to, info: this.text(hint), to: to || this.text("sal.noAddress") },
			fields: [{ name: "info", label: "sal.effect", type: "strip" }, { name: "mail", label: "sal.byMail", type: "check", hint: "sal.byMailHint" }, { name: "to", label: "sal.recipient", type: "strip", visible: "!!${r>/mail}" }],
			save: async (v) => { asked = v.mail as boolean; result = await sendAnyway(this, (confirm) => this.command(action, { mail: asked, ...confirm })); }
		});
		if (!saved) return;
		this.mailResult(asked, result.mailed);
		await this.load();
	}
	onSend() { void this.mailDialog("sal.send", "send", this.doc().estimate ? "sal.sendHint_estimate" : "sal.sendHint"); }
	onConfirmation() { void this.mailDialog("sal.confirmation", "confirmation", "sal.confirmationHint"); }
	onRemind() {
		void this.confirm(this.text("sal.remindConfirm", [this.receiver() || this.text("sal.noAddress")]), this.text("sal.remind")).then(async (ok) => {
			if (!ok) return;
			try { this.mailResult(true, (await sendAnyway(this, (confirm) => this.command("remind", confirm))).mailed); }
			catch (e) { if (!isUndeliverable(e)) this.showError(e); } // abgelehnte Rückfrage
			await this.load();
		});
	}
	async onFollowUp() {
		const d = this.doc();
		await this.after(openRecord(this, {
			title: this.text("sal.followUp"), data: { FollowUpOn: d.followUpOn ?? "" }, fields: [{ name: "FollowUpOn", label: "sal.followUpOn", type: "date", hint: "sal.followUpHint" }],
			save: (v) => this.write("SalesDocuments", { FollowUpOn: v.FollowUpOn || null }, { ID: d.id, "@odata.etag": `W/"${d.version}"` } as Row)
		}));
	}
	async onOverrunInformed() {
		if (await this.settled()) await this.after(informOverrun(this, (body) => this.command("estimate-overrun/informed", body)));
	}
	private async create(action: string, question: string, label: string, body?: object) {
		if (!(await this.settled()) || !(await this.confirm(this.text(question), this.text(label)))) return;
		let id: string | undefined;
		if (await this.run(async () => { ({ id } = await this.command(action, body)); })) this.router().navTo("quote", { id });
	}
	onRevise() { void this.create("revisions", "sal.reviseConfirm", "sal.revise"); }
	onCopy() { void this.create("copy", this.doc().estimate ? "sal.copyConfirm_estimate" : "sal.copyConfirm", "sal.copy"); }
	/** Gleiche Positionen in der anderen Form: aus dem Voranschlag ein Angebot zum Festpreis oder umgekehrt */
	onConvert() {
		const { estimate } = this.doc();
		void this.create("copy", estimate ? "sal.toQuoteConfirm" : "sal.toEstimateConfirm", estimate ? "sal.toQuote" : "sal.toEstimate", { estimate: !estimate });
	}
	onDelete() {
		void this.confirm(this.text("sal.deleteConfirm"), this.text("delete")).then(async (ok) => {
			const d = this.doc();
			if (ok && await this.run(() => request("DELETE", `${R}/sales/documents/${d.id}`, undefined, { "If-Match": `W/"${d.version}"` }))) this.router().navTo("quotes", {}, true);
		});
	}
	async onEditHeader() {
		if (!(this.json("o").getProperty("/may/edit") as boolean)) return;
		if (!(await this.settled())) return;
		const d = this.doc();
		let row: Row | undefined;
		if (await this.run(async () => { row = await this.read(`SalesDocuments(${d.id})?$expand=Opportunity($select=ID,Number,Title)`); })) await this.after(this.editDocument(d.kind, row));
	}
	private openRows(field: "openOrder" | "openSchedule" | "openBilling"): PickRow[] {
		return this.data<{ all: Item[] }>().all.filter((i) => i.kind === "item" && (!i.optional || i.selected) && has(i[field])).map((i) => ({ id: i.id, name: i.name, open: i[field], unit: i.unit, note: this.sf.money(i.netAmount) }));
	}
	onDecision() {
		const optional = this.data<{ all: Item[] }>().all.filter((i) => i.optional).map((i) => ({ id: i.id, name: i.name, open: i.quantity, unit: i.unit, note: `${this.sf.amount(i.quantity, i.unit)} · ${this.sf.money(i.netAmount)}` }));
		const fields = [
			{ name: "decision", label: "sal.decision", type: "select" as const, options: this.options("sal.decision.", ["accept", "reject"]) }, { name: "name", label: "sal.decidedBy", required: true },
			{ name: "channel", label: "sal.channel", type: "select" as const, options: this.options("sal.channel.", ["phone", "email", "letter", "on_site"]) }, { name: "note", label: "sal.note", type: "area" as const }
		];
		const base = { title: this.text("sal.recordDecision"), saveText: this.text("sal.recordDecision"), fields, data: { decision: "accept", name: this.doc().contact?.name ?? "", channel: "email", note: "" } };
		const send = (v: Values, selectedItemIds: string[]) => this.command("decision", { decision: v.decision, name: v.name, channel: v.channel, note: v.note, ...(v.decision === "accept" ? { selectedItemIds } : {}) });
		void this.after(optional.length
			? openPick(this, { ...base, rows: optional, quantities: false, preselect: false, optional: true, save: (picked, v) => { this.needed(v, "name"); return send(v, picked.map((x) => x.id)); } })
			: openRecord(this, { ...base, save: (v) => { this.needed(v, "name"); return send(v, []); } }));
	}
	private signable(): Signable {
		const d = this.doc(), path = `${R}/sales/documents/${d.id}`;
		return {
			path, sha256: d.files[0].sha256, pdf: `${R}/sales/files/${d.files[0].id}/pdf`, heading: (gross) => this.text("sig.heading", [this.sf.number(d.number, d.revision), this.sf.money(gross ?? d.totals.gross)]), name: d.contact?.name ?? "", email: this.receiver(),
			options: this.data<{ all: Item[] }>().all.filter((i) => i.optional).map((i) => ({ id: i.id, text: `${i.name} · ${this.sf.money(i.netAmount)}`, selected: !!i.selected }))
		};
	}
	onSignHere() { void this.after(signHere(this, this.signable())); }
	onSignLink() { void this.after(signByLink(this, this.signable())); }
	async onSignWithdraw() { if (await this.run(() => withdrawLink(`${R}/sales/documents/${this.id}`))) this.toast(); await this.load(); }
	onSignedPdf() { this.open(`${R}/sales/documents/${this.id}/signed.pdf`); }
	async onCreateOrder() {
		let id: string | undefined;
		if (await openPick(this, {
			title: this.text("sal.createOrder"), saveText: this.text("sal.createOrder"), rows: this.openRows("openOrder"), data: { customerReference: "", deliveryDate: "" },
			fields: [{ name: "customerReference", label: "sal.reference" }, { name: "deliveryDate", label: "sal.deliveryDate", type: "date" }],
			save: async (items, v) => { ({ id } = await this.command("order", { items, customerReference: v.customerReference, deliveryDate: v.deliveryDate || null })); }
		})) this.router().navTo("salesOrder", { id });
	}

	// ── Auftrag ──
	async onServiceOrder() {
		if (!(await this.settled())) return;
		let id: string | undefined;
		if (await openPick(this, {
			title: this.text("sal.createServiceOrder"), saveText: this.text("sal.createServiceOrder"), rows: this.openRows("openSchedule"), data: { title: this.doc().title, type: "onsite", dueOn: "" },
			fields: [{ name: "title", label: "order.title", required: true }, { name: "type", label: "order.type", type: "select", options: this.options("order.type.", ["onsite", "remote", "installation", "maintenance", "project"]) }, { name: "dueOn", label: "order.dueOn", type: "date" }],
			save: async (items, v) => { this.needed(v, "title"); ({ id } = await this.command("service-orders", { items, title: v.title, type: v.type, dueOn: v.dueOn || null })); }
		})) this.router().navTo("order", { id });
	}
	private period(v: Values) { this.needed(v, "serviceFrom", "serviceTo"); return { serviceFrom: v.serviceFrom, serviceTo: v.serviceTo }; }
	private periodFields = [{ name: "serviceFrom", label: "sal.serviceFrom", type: "date" as const, required: true }, { name: "serviceTo", label: "sal.serviceTo", type: "date" as const, required: true }];
	private today() { return { serviceFrom: berlinDay(), serviceTo: berlinDay() }; }
	async onTransfer() {
		if (!(await this.settled())) return;
		// Bereits nach Prozent übergebene Positionen lassen sich nur so fortsetzen
		const rows = this.openRows("openBilling").filter((r) => !has(this.data<{ all: Item[] }>().all.find((i) => i.id === r.id)!.billedPercent));
		await this.after(openPick(this, { title: this.text("sal.transferQuantity"), saveText: this.text("sal.transfer"), rows, preselect: rows.length < 2, data: this.today(), fields: this.periodFields, save: (items, v) => this.command("transfers", { items, ...this.period(v) }) }));
	}
	onTransferPercent(event: Button$PressEvent) {
		const item = this.rowOf<Item>(event);
		void this.after(openRecord(this, {
			title: `${this.text("sal.transferPercent")}: ${item.name}`, saveText: this.text("sal.transfer"), data: { percent: "", done: this.text("sal.alreadyBilled", [showDecimal(item.billedPercent) || "0", this.sf.money(item.netAmount)]), ...this.today() },
			fields: [{ name: "done", label: "sal.state", type: "strip" }, { name: "percent", label: "sal.percentNow", type: "number", required: true, hint: "sal.percentHint" }, ...this.periodFields],
			save: (v) => { this.needed(v, "percent"); return this.command("transfers", { items: [{ id: item.id, percent: this.decimals(v, ["percent"]).percent }], ...this.period(v) }); }
		}));
	}
	async onTransferRest() {
		if (!(await this.settled())) return;
		await this.after(openRecord(this, {
			title: this.text("sal.transferRest"), saveText: this.text("sal.transferRest"), data: { info: this.text("sal.transferRestHint"), ...this.today() }, fields: [{ name: "info", label: "sal.effect", type: "strip" }, ...this.periodFields],
			save: (v) => this.command("transfers", { rest: true, ...this.period(v) })
		}));
	}
	onWithdraw(event: Button$PressEvent) {
		const t = this.rowOf<{ id: string }>(event);
		void this.confirm(this.text("sal.withdrawConfirm"), this.text("sal.withdraw")).then(async (ok) => {
			if (!ok) return;
			if (await this.run(() => request("POST", `${R}/sales/transfers/${t.id}/withdraw`, undefined, { "If-Match": `W/"${this.doc().version}"` }))) this.toast();
			await this.load();
		});
	}
	async onStatus(event: Button$PressEvent) {
		const status = event.getSource().data("to") as string;
		if (!(await this.settled())) return;
		const title = this.text(`sal.do.${status}`), left = this.openRows("openBilling").length;
		await this.after(openRecord(this, {
			title, saveText: title, data: { reason: "", info: status === "completed" && left ? this.text("sal.stillOpen", [String(left)]) : "" },
			fields: [{ name: "info", label: "sal.state", type: "strip", visible: "!!${r>/info}" }, { name: "reason", label: "sal.reason", type: "area", required: status !== "completed" || left > 0, hint: "sal.reasonHint" }],
			save: (v) => this.command("status", { status, reason: v.reason })
		}));
	}

	decisionText(d: { decision: string; name: string; at: string; channel: string; note: string } | null) {
		return d ? [this.text(`sal.decided.${d.decision}`, [d.name, this.formatter.dateTime(d.at)]), this.sf.channel.call(this, d.channel), d.note].filter(Boolean).join(" · ") : "";
	}

	// ── Sprünge ──
	onPreview() { this.open(`${R}/sales/documents/${this.id}/preview`); }
	onOpenFile(event: ListItemBase$PressEvent) { this.open(`${R}/sales/files/${this.rowOf<{ id: string }>(event).id}/pdf`); }
	onOpenRevision(event: ListItemBase$PressEvent) { this.router().navTo("quote", { id: this.rowOf<{ id: string }>(event).id }); }
	onOpenPartner() { this.router().navTo("partner", { id: this.doc().partner.id }); }
	onOpenOpportunity() { this.router().navTo("opportunity", { id: this.doc().opportunity!.id }); }
	onOpenQuote() { this.router().navTo("quote", { id: this.doc().quote!.id }); }
	onNavBack() { this.router().navTo(this.isQuote() ? "quotes" : "salesOrders"); }
}
