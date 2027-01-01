import { planVisit, type RepairVisit } from "../service/repairVisit";
import { span } from "nexora/ui/model/format";
import { shownTab } from "../service/shownTab";
import { printLabels } from "../service/labels";
import type { Button$PressEvent } from "sap/m/Button";
import Menu from "sap/m/Menu";
import MenuItem from "sap/m/MenuItem";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type Control from "sap/ui/core/Control";
import type VBox from "sap/m/VBox";
import type DynamicPage from "sap/f/DynamicPage";
import type { Estimate, Repair as Doc, Transition } from "../model/repairTypes";
import salesFormatter from "../model/salesFormatter";
import { quantity, toDecimal } from "../model/supplyFormatter";
import { request } from "../service/Api";
import { addDocumentSection, loadDocumentSection } from "../service/documents";
import { estimateView, informOverrun, overrunTexts } from "../service/estimateOverrun";
import { foldCard } from "../service/foldCard";
import { billing, createInvoice } from "../service/repairInvoice";
import { calmActions } from "../service/tidyPages";
import { addRelated } from "../service/related";
import { reachText } from "../service/undeliverable";
import { signatureText } from "../service/Signing";
import { describe, loadTemplates, type RepairTemplate } from "../service/RepairTemplates";
import RepairDialogs from "../service/RepairDialogs";
import { etag, NONE } from "../service/SupplyDialogs";
import { R } from "./OrderBase";
import { openRecord, type Field, type Option } from "./RecordDialog";
import PartsFlow from "./PartsFlow";
import RepairLines from "./RepairLines";
import RepairService from "./RepairService";

/** Diese Schritte verlangen eine Begründung. */
const NEEDS_NOTE = ["cancelled"], SETTLED = ["ready", "handed_over", "closed", "cancelled"];

/** Schritte in der Kopfzeile; Freigabe und Teile braucht nicht jede Reparatur. */
const STEPS = ["received", "diagnosis", "waiting_approval", "parts", "in_repair", "quality", "ready", "handed_over"];
/** Fehlt nur noch der Text zur Arbeit, fragt der Schritt selbst danach. */
/** Was der Schritt gleich selbst erfragt, statt darauf zu warten: Diagnose und ausgeführte Arbeiten */
const asksWork = (t?: Transition) => !!t?.issues.length && ["parts", "in_repair", "quality"].includes(t.to) && t.issues.every((i) => i === "diagnosis" || i === "workSummary");

/**
 * Reparatur: Annahme, Diagnose, Freigabe, Teile, Arbeit, Übergabe.
 * @namespace nexora.web.controller
 */
export default class Repair extends RepairService {
	private readonly forms = new RepairDialogs(this);
	private flow: PartsFlow | undefined;
	private lines: RepairLines;

	onInit() {
		const sections = this.addSections();
		addRelated(this, 0);
		this.lines = new RepairLines(this);
		if (this.may("stock.read")) this.flow = new PartsFlow(this, this.byId("partsHost") as VBox, () => this.reload(), {
			parts: () => this.repair().parts, add: () => void this.addPart(), issue: (x) => void this.issuePart(x), use: (x) => void this.usePart(x), unused: (x) => void this.unusePart(x), edit: (x) => { this.editPart(x); }, cover: (x) => { this.coverPart(x); }, label: (x) => { this.labelPart(x); }
		});
		for (const id of ["deviceCard", "refsCard", "moneyCard", "datesCard", "intakeCard"]) foldCard(this, `repair-${id}`, this.byId(id) as VBox, true);
		this.page("repair", "repairs", async (o: Doc) => {
			await sections;
			const next = o.transitions.find((t) => t.to === this.following(o));
			const settled = SETTLED.includes(o.status), write = this.may("repair.write");
			return {
				...overrunTexts(this, o.overrun), ...estimateView(this, o.estimateState, write && !settled), ...billing(this, o, settled), tab: shownTab(this, "d", o.id), steps: this.steps(o),
				estimates: o.estimates.map((e) => ({ ...e, signatureText: signatureText(this, e.signature) })), settled, write, refsEditable: write && !["closed", "cancelled"].includes(o.status), makeText: [o.manufacturer, o.model].filter(Boolean).join(" "), editable: write && !settled, partsEditable: write && !settled && o.status !== "registered", next: write && next ? next.to : "", nextOpen: !!next && (!next.issues.length || next.to === "waiting_approval" || asksWork(next)), nextText: next ? this.doing(o, next.to) : "", moreSteps: write && o.transitions.length > 1,
				unplanned: this.unplanned(o), ...this.glance(o), mayVisit: write && !settled && this.may("order.write"),
				missing: next?.issues.length && !asksWork(next) ? this.text("rep.missingFor", [this.rf.status.call(this, next.to), next.issues.map((i) => this.text(`rep.issue.${i}`)).join(" · ")]) : "",
				pickup: o.status === "ready" ? [this.rf.readySince.call(this, o.finishedAt), o.pickupReminders ? this.text("rep.remindedTimes", [String(o.pickupReminders), this.formatter.dateTime(o.pickupRemindedAt!)]) : ""].filter(Boolean).join(", ") : "",
				rework: o.reworkOf ? this.text("rep.reworkOf", [o.reworkOf.number]) : o.reworkCandidate && write ? this.text("rep.reworkHint", [this.formatter.day(o.reworkCandidate.finishedOn), o.reworkCandidate.number]) : "",
				mayExchange: write && !!o.ciId && !o.exchange && ["diagnosis", "parts", "in_repair", "external"].includes(o.status), overdue: !settled && !!o.promisedOn && o.promisedOn < new Date().toLocaleDateString("sv", { timeZone: "Europe/Berlin" })
			};
		}, "repair");
		const load = this.reload;
		this.reload = async () => { await load(); if (this.json("d").getProperty("/state") === "ready") await this.lines.load(this.repair(), this.mayEstimate()); if (this.json("d").getProperty("/state") === "ready") { calmActions((this.byId("page") as DynamicPage).getTitle().getActions() as Control[]); void loadDocumentSection(this, "repair", this.key, () => this.repair().partnerId); void this.showReach(); void this.flow?.load({ kind: "repair", id: this.key, editable: !!this.json("d").getProperty("/partsEditable") }); } };
	}
	/** Positionen auf der ersten Seite: der wartende Voranschlag, sonst das, was der Kunde bezahlt */
	private glance(o: Doc) {
		const waiting = o.estimates.find((e) => e.status === "sent"), rows = waiting?.items ?? o.costLines;
		return { glance: rows, glanceNet: waiting?.net ?? o.net, glanceTitle: waiting ? this.text("rep.glance.waiting", [String(waiting.revision)]) : `${this.text("positions")} (${rows.length})` };
	}
	private standing(productId: string | undefined, name: string, lines: { productId: string; name: string; standing: string; standingState: string }[] | undefined) { return lines?.find((l) => (productId ? l.productId === productId : l.name === name)); }
	partStanding(...at: Parameters<Repair["standing"]>) { return this.standing(...at)?.standing ?? ""; }
	partState(...at: Parameters<Repair["standing"]>) { return this.standing(...at)?.standingState ?? "None"; }
	private show(tab: string) { this.json("d").setProperty("/tab", tab); }
	visitSpan(from: string | null, to: string | null) { return from && to ? span(from, to) : this.text("rep.visitOpen"); }
	onPlanVisit() { void this.run(() => planVisit(this, this.key)); }
	onOpenVisit(event: { getSource(): unknown }) { this.go("order", this.row<RepairVisit>(event.getSource() as Control).id); }
	onShowEstimates() { this.show("estimates"); }
	onShowParts() { this.show("parts"); }
	onShowHistory() { this.show("files"); }
	private async showReach() {
		const id = this.key, text = ["closed", "cancelled"].includes(this.repair().status) ? "" : await reachText(this, "repairId", id);
		if (id === this.key) this.json("d").setProperty("/reach", text);
	}
	/** Teile der offenen oder angenommenen Fassung, die an der Reparatur noch nicht oder zu knapp geplant sind */
	private unplanned(o: Doc) {
		const e = o.estimates.find((x) => ["sent", "accepted"].includes(x.status)), names = (e?.items ?? []).filter((x) => x.stocked && !(o.parts.filter((p) => p.productId === x.productId).reduce((n, p) => n + Number(p.quantity) + Number(p.unused), 0) >= Number(x.quantity))).map((x) => x.name);
		return names.length && this.may("stock.write") && this.may("repair.write") && !SETTLED.includes(o.status) ? this.text("rep.lines.toPlan", [String(e!.revision), names.join(", ")]) : "";
	}
	/** Nach der Zusage: was zurückgelegt ist und was als Bestellvorschlag im Einkauf steht, mit dem Weg zum Bestellen */
	protected override showPlanned() {
		const parts = this.repair().parts, list = (key: "reserved" | "requested") => parts.filter((x) => Number(x[key]) > 0).map((x) => `${quantity(x[key])} ${x.unit} ${x.name}`).join(", ");
		const here = list("reserved"), order = list("requested"), now = this.text("pf.accepted.now"), buy = !!order && !!this.flow && this.may("purchase.write");
		if (!here && !order) return;
		MessageBox.information([here && this.text("pf.accepted.here", [here]), order && this.text("pf.accepted.order", [order])].filter(Boolean).join("\n\n"), {
			title: this.text("pf.accepted.title"), actions: buy ? [now, MessageBox.Action.CLOSE] : [MessageBox.Action.CLOSE], emphasizedAction: buy ? now : MessageBox.Action.CLOSE,
			onClose: (action: string | null) => { if (action === now) this.flow!.orderAll(); }
		});
	}
	private steps(o: Doc) {
		const at = STEPS.indexOf(o.status === "external" ? "in_repair" : o.status), all = o.status === "closed";
		const skipped = (step: string) => (step === "waiting_approval" && !o.estimates.some((e) => e.status === "accepted")) || (step === "parts" && !o.parts.length);
		// Ein Voranschlag ist freiwillig: Ohne ihn gibt es auch keinen Schritt „Freigabe“
		return STEPS.map((step, i) => ({ name: this.text(`mb.step.${step}`), step, state: i === at && !all ? "current" : !all && i > at ? "open" : skipped(step) ? "skipped" : "done" })).filter((x) => x.step !== "waiting_approval" || x.state === "current" || o.estimates.length);
	}
	/** Üblicher nächster Schritt; alle anderen stehen im Menü */
	private following(o: Doc) {
		const short = o.parts.some((x) => Number(x.missing) > 0);
		if (["diagnosis", "waiting_approval"].includes(o.status)) return o.approval.authorised && !o.approval.overBudget ? (short ? "parts" : "in_repair") : o.status === "diagnosis" ? "waiting_approval" : "in_repair";
		return ({ registered: "received", received: "diagnosis", parts: "in_repair", in_repair: "quality", external: "in_repair", quality: "ready", ready: "handed_over", handed_over: "closed" } as Record<string, string | undefined>)[o.status];
	}
	private async addSections() {
		await addDocumentSection(this);
		// Kosten und Ergebnis nur mit Recht laden und binden
		if (this.may("sales.internal")) (this.byId("costs") as VBox).addItem(await this.loadFragment({ name: "nexora.web.fragment.RepairCosts", addToDependents: false }) as Control);
	}
	/** Entwurf aus allen offenen Positionen dieser Reparatur; geprüft und ausgestellt wird er auf der Rechnungsseite */
	async onCreateInvoice() {
		const id = await createInvoice(this, this.repair());
		if (id) this.router().navTo("finInvoice", { id });
		else await this.reload();
	}
	onOpenInvoice(event: { getSource(): unknown }) { const id = this.row<{ invoiceId: string }>(event.getSource() as Control).invoiceId; if (id) this.router().navTo("finInvoice", { id }); }
	onNavBack() { this.router().navTo("repairs"); }
	onEdit() { void this.after(this.forms.edit(this.repair())); }
	async onTemplate() {
		const o = this.repair();
		let list: RepairTemplate[] = [];
		if (!(await this.run(async () => { list = (await loadTemplates()).filter((t) => t.active); }))) return;
		if (!list.length) { MessageToast.show(this.text("rep.tpl.none")); return; }
		const about = (id: unknown) => describe(this, list.find((t) => t.id === id)!);
		await this.after(openRecord(this, {
			title: this.text("rep.tpl.apply"), saveText: this.text("rep.tpl.applyNow"), data: { templateId: list[0].id, hint: about(list[0].id), keep: this.text("rep.tpl.keeps") },
			fields: [{ name: "templateId", label: "rep.tpl.one", type: "select", options: list.map((t) => ({ key: t.id, text: t.name })) }, { name: "hint", label: "rep.tpl.brings", type: "strip", hint: "info" }, { name: "keep", label: "rep.note", type: "strip", hint: "info" }],
			changed: (_name, model) => { model.setProperty("/hint", about(model.getProperty("/templateId"))); },
			save: (v) => this.post(`repairs/${o.id}/template`, { templateId: v.templateId }, o.version)
		}));
	}
	onRework() { const o = this.repair(); void this.after(this.run(() => this.post(`repairs/${o.id}/rework`, { orderId: o.reworkOf ? null : o.reworkCandidate!.id }, o.version))); }
	/** Mehrzeit nur mit Einverständnis des Kunden: Der Dialog sagt, was danach gilt */
	onChargeExtraTime() {
		const o = this.repair();
		MessageBox.confirm(this.text("rep.est.chargeHint"), { title: this.text("rep.est.charge"), actions: [this.text("rep.est.charge"), MessageBox.Action.CANCEL], emphasizedAction: this.text("rep.est.charge"), onClose: (a: string | null) => { if (a === this.text("rep.est.charge")) void this.change(() => request("PATCH", `${R}/repairs/${o.id}`, { estimateBilling: "agreed_plus" }, etag(o.version))); } });
	}
	onOverrunInformed() { const o = this.repair(); void this.after(informOverrun(this, (body) => this.post(`repairs/${o.id}/estimate-overrun/informed`, body, o.version))); }
	onOpenRework() { const o = this.repair(); this.router().navTo("repair", { id: (o.reworkOf ?? o.reworkCandidate)!.id }); }
	onRemindPickup() { const o = this.repair(); void this.after(this.run(() => this.post(`repairs/${o.id}/pickup-reminder`, {}, o.version))); }
	/** Bestellnummer, Anwender und Kostenstelle kommen oft erst nach der Arbeit; sie gehen auch dann noch */
	onEditRefs() {
		const o = this.repair(), names = ["customerOrderNo", "customerUser", "customerCostCenter"] as const;
		void this.after(openRecord(this, {
			title: this.text("rep.refs"), data: { hint: this.text("rep.refsHint"), ...Object.fromEntries(names.map((k) => [k, o[k]])) },
			fields: [{ name: "hint", label: "rep.note", type: "strip", hint: "info" }, ...names.map((k): Field => ({ name: k, label: `rep.${k}`, maxLength: 100 }))],
			save: (v) => request("PATCH", `${R}/repairs/${o.id}`, Object.fromEntries(names.map((k) => [k, v[k] ?? ""])), etag(o.version))
		}));
	}
	onRecordDevice() {
		const o = this.repair();
		void this.after(openRecord(this, {
			title: this.text("fd.record"), saveText: this.text("create"), page: false, data: { type: "workstation", managed: false },
			fields: [{ name: "type", label: "assetType", type: "select", options: this.options("ciType.", ["workstation", "mobile", "printer", "network", "server", "other"]) }, { name: "managed", label: "fd.care", type: "check", hint: "fd.managedHint" }],
			save: (v) => this.post(`repairs/${o.id}/device`, { type: v.type, managed: v.managed }, o.version)
		}));
	}
	/** Nach der Rückgabe wartet oft noch das Ticket des Kunden */
	private offerTicket() {
		const o = this.repair();
		if (o.status !== "handed_over" || !o.taskId || !this.may("ticket.write") || ["resolved", "closed", "rejected", "cancelled"].includes(o.taskStatus ?? "")) return;
		const open = this.text("fd.openTicket");
		MessageBox.information(this.text("fd.ticketOpen", [o.taskNumber ?? ""]), { title: this.text("order.ticket"), actions: [open, MessageBox.Action.CLOSE], emphasizedAction: open, onClose: (a: string | null) => { if (a === open) this.onOpenTicket(); } });
	}
	/** Ordnet die Reparatur nachträglich einem offenen Ticket desselben Kunden zu */
	async onLinkTicket() {
		const o = this.repair();
		let tickets: { ID: string; Number: string; Title: string }[] = [];
		if (!(await this.run(async () => { tickets = (await request<{ value: typeof tickets }>("GET", `/odata/v4/Tickets?${new URLSearchParams({ $select: "ID,Number,Title", $filter: `PartnerID eq ${o.partnerId} and ${["resolved", "closed", "rejected", "cancelled"].map((s) => `Status ne '${s}'`).join(" and ")}`, $orderby: "CreatedAt desc", $top: "100" }).toString().replace(/\+/g, "%20")}`)).value; }))) return;
		if (!tickets.length) { MessageToast.show(this.text("wl.none")); return; }
		await this.after(openRecord(this, {
			title: this.text("wl.link"), saveText: this.text("wl.linkDo"), page: false, data: { taskId: tickets[0].ID, hint: this.text("wl.linkHint") },
			fields: [{ name: "taskId", label: "order.ticket", type: "select", required: true, options: tickets.map((t) => ({ key: t.ID, text: `${t.Number} · ${t.Title}` })) }, { name: "hint", label: "rep.note", type: "strip", hint: "info" }],
			save: (v) => request("PATCH", `${R}/repairs/${o.id}`, { taskId: v.taskId }, etag(o.version))
		}));
	}
	onLabel() { void printLabels(this, "repairs", [this.key]); }
	onIntakePdf() { this.open(`${R}/repairs/${this.key}/intake.pdf`); }
	onReportPdf() { this.open(`${R}/repairs/${this.key}/report.pdf`); }
	onOpenRepair(event: Button$PressEvent) { this.router().navTo("repair", { id: event.getSource().data("id") as string }); }
	onOpenTicket() { const id = this.repair().taskId; if (id) this.router().navTo("ticket", { id }); }
	onOpenPartner() { this.go("partner", this.repair().partnerId); }
	onOpenDevice() { this.go("asset", this.repair().ciId); }

	// ── Status ──
	onNext() { void this.step(this.json("d").getProperty("/next") as string); }
	onMore(event: Button$PressEvent) {
		const button = event.getSource(), next = this.json("d").getProperty("/next") as string;
		const menu = new Menu({ items: this.repair().transitions.filter((t: Transition) => t.to !== next && !(this.repair().status === "quality" && t.to === "in_repair")).map((t) => new MenuItem({ text: this.doing(this.repair(), t.to), press: () => void this.step(t.to) })), closed: () => setTimeout(() => menu.destroy()) });
		button.addDependent(menu);
		menu.openBy(button);
	}
	onPutBack() { void this.step("in_repair"); }
	/** In der Endprüfung gibt es nur zwei Wege: durchbuchen oder zurückstellen */
	private doing(o: Doc, to: string) { return this.text(o.status === "quality" ? (to === "ready" ? "rep.do.passed" : "rep.do.putBack") : `rep.do.${to}`); }
	// ── Voranschlag ──
	/** Bis zur Endprüfung lässt sich eine neue Fassung ausstellen */
	mayEstimate() { return !!this.json("d").getProperty("/partsEditable") && !["received", "quality"].includes(this.repair().status); }
	share = salesFormatter.percent;
	repairNumber() { return this.repair().number; }
	/** Der Schritt „Voranschlag senden“ führt zuerst zu den Positionen; stehen sie schon da, wird ausgestellt */
	private estimate() {
		const d = this.json("d");
		if (d.getProperty("/tab") === "estimates") { this.onEstimateIssue(); return; }
		d.setProperty("/tab", "estimates");
	}
	onEstimateIssue() {
		const o = this.repair(), items = this.lines.issue();
		if (!items) { this.lines.onChange(); MessageToast.show(this.text(this.lines.rows().length ? "sal.checkLines" : "rep.lines.empty"), { duration: 5000 }); return; }
		let version = o.version, noted = false, accepted = false;
		// Bis zum Betrag aus der Annahme hat der Kunde schon zugestimmt; der Server nimmt dann selbst an
		const covered = !!o.budgetLimit && Number(this.json("l").getProperty("/totals/net")) <= Number(o.budgetLimit);
		const sent = openRecord(this, {
			title: this.text("rep.estimateSend"), saveText: this.text("rep.estimateSend"), page: false, data: { hint: covered ? this.text("rep.estimateCovered", [this.of.money(o.budgetLimit)]) : this.text("rep.estimateHint"), diagnosis: "", validUntil: "", note: "" },
			fields: [{ name: "hint", label: "rep.note", type: "strip", hint: "info" }, ...(o.diagnosis.trim() ? [] : [{ name: "diagnosis", label: "rep.diagnosis", type: "area", required: true, maxLength: 10000 } satisfies Field]), { name: "validUntil", label: "rep.validUntil", type: "date" }, { name: "note", label: "rep.estimateNote", type: "area" }],
			save: async (v) => {
				// Ohne Diagnose gibt es keinen Voranschlag; fehlt sie, wird sie hier mit erfasst
				if (!o.diagnosis.trim() && !(v.diagnosis as string).trim()) throw this.supply.invalid("diagnosis");
				if (!o.diagnosis.trim() && !noted) { ({ version } = await request<{ version: number }>("PATCH", `${R}/repairs/${o.id}`, { diagnosis: v.diagnosis }, etag(version))); noted = true; }
				({ accepted } = await this.post(`repairs/${o.id}/estimates`, { ...(v.validUntil ? { validUntil: v.validUntil } : {}), note: v.note, items }, version) as { accepted: boolean });
				this.lines.issued();
			}
		});
		void this.after(sent).then(async () => {
			if (!(await sent) || !accepted) return;
			MessageToast.show(this.text("rep.estimateAccepted"), { duration: 5000 });
			this.showPlanned();
		});
	}
	onEstimateShow(event: { getSource(): unknown }) { void this.lines.choose(this.row<Estimate>(event.getSource() as Control)); }
	onEstimateStart() { void this.lines.start(); }
	onEstimateResume() { void this.lines.resume(); }
	onEstimateFree() { this.lines.addFree(); }
	onEstimateSuggest() { void this.lines.suggest(); }
	onEstimateTakeParts() { void this.lines.takeParts(); }
	/** Teile des Voranschlags vor der Zusage einplanen: reservieren oder als Bedarf melden */
	onPlanParts() { void this.change(() => this.post(`repairs/${this.key}/estimate-parts`)); }
	onLineNumber(event: Parameters<RepairLines["onNumber"]>[0]) { void this.lines.onNumber(event); }
	onLineSearch(event: Parameters<NonNullable<RepairLines["onSearch"]>>[0]) { this.lines.onSearch(event); }
	onLineNext() { this.lines.onNext(); }
	onLineDrop(event: Parameters<RepairLines["onDrop"]>[0]) { this.lines.onDrop(event); }
	onLineChange() { this.lines.onChange(); }
	onLineDetail(event: { getSource(): unknown }) { this.lines.onDetail(event); }
	onLineMenu(event: Parameters<RepairLines["onMenu"]>[0]) { this.lines.onMenu(event); }
	onLineSave() { void this.lines.onSave(); }
	onLineDiscard() { void this.lines.onDiscard(); }

	private async step(to: string) {
		const o = this.repair(), back = to === "in_repair" && ["ready", "quality"].includes(o.status);
		if (to === "handed_over") { await this.handover(); this.offerTicket(); return; }
		if (to === "waiting_approval" && !o.estimates.some((e) => e.status === "sent")) { this.estimate(); return; }
		let version = o.version;
		const move = (body: object = {}) => this.post(`repairs/${o.id}/status`, { status: to, ...body }, version);
		// Erst die Arbeit festhalten, dann den Status setzen; beim zweiten Versuch gilt der neue Stand
		const document = async (work: unknown) => { if ((work as string | undefined)?.trim()) version = await this.saveWork(work as string, version); }, open = o.transitions.find((t) => t.to === to);
		const work: Field[] = o.workSummary.trim() ? [] : [{ name: "workSummary", label: "rep.workSummary", type: "area", required: to === "quality", maxLength: 10000, hint: "rep.workHint" }];
		if (asksWork(open) || (work.length && to === "ready" && o.status === "quality")) {
			const diagnosis: Field[] = open?.issues.includes("diagnosis") ? [{ name: "diagnosis", label: "rep.diagnosis", type: "area", required: true, maxLength: 10000 }] : [], done = to === "quality" || to === "ready" ? work : [];
			await this.after(openRecord(this, { title: this.text(`rep.do.${to}`), saveText: this.text(`rep.do.${to}`), data: { diagnosis: "", workSummary: "" }, fields: [...diagnosis, ...done], save: async (v) => {
				if (diagnosis.length && (v.diagnosis as string).trim()) ({ version } = await request<{ version: number }>("PATCH", `${R}/repairs/${o.id}`, { diagnosis: v.diagnosis }, etag(version)));
				await document(v.workSummary);
				return move();
			} }));
			return;
		}
		if (to === "ready" && o.status !== "quality") {
			await this.after(openRecord(this, {
				title: this.text("rep.do.ready"), data: { hint: this.text("rep.outcomeHint"), outcome: "no_fault", note: "", workSummary: "" }, fields: [{ name: "hint", label: "rep.note", type: "strip" }, { name: "outcome", label: "rep.outcomeLabel", type: "select", options: this.options("rep.outcome.", ["no_fault", "not_repairable", "declined"]) }, { name: "note", label: "pur.reason", type: "area", required: true }, ...work],
				save: async (v) => { await document(v.workSummary); return move({ outcome: v.outcome, note: v.note }); }
			}));
		} else if (back || NEEDS_NOTE.includes(to)) await this.after(this.supply.reason(this.doing(o, to), (note) => move({ note }), back && o.status === "ready" ? { warning: this.text("rep.reopenHint") } : {}));
		else await this.change(() => move());
	}

	// ── Befund ──
	async onFindings() {
		const o = this.repair();
		let faults: Option[] = [NONE];
		if (!(await this.run(async () => { faults = await this.forms.faults(); }))) return;
		await this.after(openRecord(this, {
			title: this.text("rep.findings"), data: { faultCodeId: o.faultCodeId ?? "", diagnosis: o.diagnosis },
			fields: [{ name: "faultCodeId", label: "rep.faultCode", type: "select", options: faults }, { name: "diagnosis", label: "rep.diagnosis", type: "area", maxLength: 10000 }],
			save: (v) => request("PATCH", `${R}/repairs/${o.id}`, { faultCodeId: v.faultCodeId || null, diagnosis: v.diagnosis }, etag(o.version))
		}));
	}
	private async saveWork(workSummary: string, version: number) { return (await request<{ version: number }>("PATCH", `${R}/repairs/${this.repair().id}`, { workSummary: workSummary.trim() }, etag(version))).version; }
	onWorkDone() {
		const o = this.repair();
		void this.after(openRecord(this, {
			title: this.text("rep.workSummary"), data: { workSummary: o.workSummary }, fields: [{ name: "workSummary", label: "rep.workSummary", type: "area", maxLength: 10000, hint: "rep.workHint" }],
			save: (v) => this.saveWork(v.workSummary as string, o.version)
		}));
	}

	// ── Arbeit und Kosten ──
	async onAddLabor() {
		const o = this.repair();
		let entries: Option[] = [];
		if (!(await this.run(async () => {
			const { value } = await request<{ value: { id: string; day: string; userName: string; minutes: number; reference: string | null }[] }>("GET", `${R}/repairs/${o.id}/time-entries`);
			entries = value.map((t) => ({ key: t.id, text: [this.of.day(t.day), t.userName, this.of.minutes(t.minutes), t.reference].filter(Boolean).join(" · ") }));
		}))) return;
		const own = "!${r>/timeEntryId}", state = o.estimateState, left = state?.plannedMinutes == null ? null : state.plannedMinutes - state.bookedMinutes;
		let time: { planned: number; booked: number; excess: number } | undefined;
		await this.after(openRecord(this, {
			title: this.text("rep.addLabor"), data: { left: left === null ? "" : left > 0 ? this.text("rep.est.left", [this.of.minutes(left), this.of.minutes(state!.plannedMinutes!)]) : this.text("rep.est.none", [this.of.minutes(state!.plannedMinutes!)]), timeEntryId: "", minutes: "15", kind: o.status === "diagnosis" ? "diagnosis" : o.status === "quality" ? "quality" : "repair", workOn: "", description: "" },
			fields: [...(left === null ? [] : [{ name: "left", label: "rep.note", type: "strip" } satisfies Field]), ...(entries.length ? [{ name: "timeEntryId", label: "rep.timeEntry", type: "select", options: [{ key: "", text: this.text("rep.newTime") }, ...entries] } satisfies Field] : []), { name: "minutes", label: "rep.minutes", type: "number", required: true, visible: own }, { name: "kind", label: "rep.kind", type: "select", options: this.options("rep.labor.", ["diagnosis", "repair", "quality"]) }, { name: "workOn", label: "rep.workOn", type: "date", visible: own }, { name: "description", label: "description", type: "area" }],
			save: async (v) => { ({ time } = await this.post(`repairs/${o.id}/labor`, { kind: v.kind, description: v.description, ...(v.timeEntryId ? { timeEntryId: v.timeEntryId } : { minutes: Number.parseInt(v.minutes as string, 10) || 0, ...(v.workOn ? { workOn: v.workOn } : {}) }) }) as { time?: typeof time }); }
		}));
		if (time?.excess) MessageBox.warning(this.text("rep.est.overNow", [this.of.minutes(time.booked), this.of.minutes(time.planned), this.of.minutes(time.excess)]));
	}
	async onAddCharge() {
		let suppliers: Option[] = [];
		if (!(await this.run(async () => { suppliers = await this.supply.suppliers(); }))) return;
		await this.after(openRecord(this, {
			title: this.text("rep.addCharge"), data: { kind: "shipping", name: this.text("rep.charge.shipping"), amount: "", costAmount: "", supplierId: "" }, changed: (name, model) => { if (name === "kind") model.setProperty("/name", this.text(`rep.charge.${model.getProperty("/kind") as string}`)); },
			fields: [{ name: "kind", label: "rep.kind", type: "select", options: this.options("rep.charge.", ["shipping", "external", "other"]) }, { name: "name", label: "name", required: true }, { name: "amount", label: "rep.chargeAmount", type: "number", required: true }, { name: "costAmount", label: "rep.costAmount", type: "number" }, { name: "supplierId", label: "pur.supplier", type: "select", options: [NONE, ...suppliers], visible: "${r>/kind} === 'external'" }],
			save: (v) => this.post(`repairs/${this.key}/charges`, { kind: v.kind, name: v.name, amount: toDecimal(v.amount), costAmount: v.costAmount ? toDecimal(v.costAmount) : null, supplierId: v.supplierId || null })
		}));
	}
	onRemoveEntry(event: Button$PressEvent) {
		const source = event.getSource(), x = this.row<{ id: string; version: number }>(source);
		void this.change(() => request("DELETE", `${R}/${source.data("path") as string}/${x.id}`, undefined, etag(x.version)));
	}
}
