import type { Button$PressEvent } from "sap/m/Button";
import type { CheckBox$SelectEvent } from "sap/m/CheckBox";
import type { InputBase$ChangeEvent } from "sap/m/InputBase";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Control from "sap/ui/core/Control";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import Button from "sap/m/Button";
import Label from "sap/m/Label";
import SignaturePad from "../control/SignaturePad";
import type { Appointment, Order as OrderData, OrderItem, Position, Report, TimeEntry } from "../model/orderTypes";
import { ApiError, request } from "../service/Api";
import MaintenanceDialogs from "../service/MaintenanceDialogs";
import { OrderNotes, orderSteps } from "../service/orderFunctions";
import OrderMaterial from "../service/OrderMaterial";
import { quantity } from "../model/supplyFormatter";
import OrderBase, { O, R, type List } from "./OrderBase";

interface HistoryRow { At: string; ActorName: string; Note?: string }
import CoverageCard from "./CoverageCard";
import { addFlowSection, loadDocumentFlow } from "../service/documentFlow";
import { openRecord, toInstant, toLocal } from "./RecordDialog";
import { RecordExtras } from "../service/recordExtras";
import { addDocumentSection, loadDocumentSection } from "../service/documents";
import { wantsPlan } from "../service/repairVisit";
import { reachText } from "../service/undeliverable";
import { loadPhotos } from "../service/OrderPhotos";
import { mailReport, type ReportMails } from "../service/ReportMail";
import { InvoiceFrom } from "../service/invoiceFrom";
import { pathOf, WorkPage } from "../service/workPage";
import { mailState } from "../service/SupplyMail";

const STEPS = ["new", "scheduled", "in_progress", "completed", "closed"];
const SETTLED = ["completed", "closed", "cancelled"];
const decimal = (v: unknown) => String(v ?? "").trim().replace(",", ".");

/**
 * @namespace nexora.web.controller
 */
export default class Order extends OrderBase {
	private custom: RecordExtras | undefined;
	material = new OrderMaterial(this);
	notes = new OrderNotes(this, () => this.load(), (text, action) => this.confirm(text, action));
	private orderId = "";
	private work: WorkPage;
	private readonly invoice = new InvoiceFrom(this);
	private coverage = new CoverageCard(this, "coverageHost");

	onInit() {
		this.setJson("o", { state: "loading" });
		this.setJson("times", { value: [], totals: {} });
		this.setJson("add", { item: "", required: false, template: "", templates: [], asset: "", assets: [] });
		this.setJson("ph", { loading: true, value: [] });
		this.material.prepare();
		// Gemeldeter Bedarf gehört in den Verlauf des Auftrags
		this.material.loaded = (requests) => {
			const { history } = this.json("o").getData() as { history: HistoryRow[] };
			const told = requests.map((r) => ({ At: r.createdAt, ActorName: r.createdBy, Note: this.text("pur.material.history", [`${quantity(r.quantity)} ${r.unit}`, r.name]) }));
			this.json("o").setProperty("/history", [...(history ?? []).filter((x) => !x.Note), ...told].sort((a, b) => b.At.localeCompare(a.At)));
		};
		const sections = this.addPermittedSections();
		if (this.may("time.track")) this.timer().onChange(() => { if (this.getView()!.getDomRef() && this.json("o").getProperty("/state") === "ready") void this.load(); });
		this.router().getRoute("order")!.attachPatternMatched(async (event: Route$PatternMatchedEvent) => {
			const { id } = event.getParameter("arguments") as { id: string };
			if (id !== this.orderId) this.json("o").setData({ state: "loading" });
			this.orderId = id;
			await sections;
			void this.load();
			this.showDocuments(id);
			void this.run(() => loadDocumentFlow(this, "service_order", id));
		});
	}
	private showDocuments(id: string) { void loadDocumentSection(this, "service_order", id, () => (this.json("o").getProperty("/PartnerID") as string | undefined) ?? null); }
	private async addPermittedSections() {
		this.work = new WorkPage(this, "order", ["placeCard", "effortCard", "assetCard"], [this.invoice.step(), ...orderSteps(this)]);
		await this.work.fill([
			["order.internal", "OrderChecklist", "checklistHost"], ["order.internal", "OrderNotes", "notesHost"], ["order.internal", "OrderTimes", "timesHost"], ["stock.read", "OrderMaterial", "timesHost"], ["order.internal", "OrderPositions", "billingHost"], ["contract.read", "OrderCoverage", "billingHost"],
			["order.read", "OrderReports", "reportsHost"], ["document.read", "OrderPhotos", "filesHost"]
		]);
		await addDocumentSection(this);
		await addFlowSection(this);
		await this.work.fill([["audit.read", "OrderHistory", "filesHost"]]);
	}

	/** Lädt über JSON statt Bindung: welche Verknüpfungen erlaubt sind, hängt von den Rechten ab. */
	private async load() {
		const id = this.orderId;
		if (!/^[0-9a-f-]{36}$/i.test(id)) { this.json("o").setData({ state: "missing" }); return; }
		const internal = this.may("order.internal");
		const expand = ["Partner($select=Name,Phone)", "Site", "Contact($select=FirstName,LastName,Phone,Mobile)", "Appointments($expand=Technicians)", "Reports($expand=Confirmation)", ...(this.may("ticket.read") ? ["Ticket($select=Number,Title)"] : []),
			...(internal ? ["Items", "Positions", "Notes", "Qualifications($expand=Qualification($select=Name))", ...(this.may("ticket.internal") ? ["Lead($select=DisplayName)"] : []), ...(this.may("ci.read") ? ["Assets($expand=Ci($select=Number,Name))"] : [])] : [])].join(",");
		try {
			const [order, transitions, times, history, mails] = await Promise.all([
				request<OrderData>("GET", `${O}/ServiceOrders(${id})?$expand=${expand}`), request<{ value: string[] }>("GET", `${R}/service-orders/${id}/transitions`),
				internal ? request<{ value: TimeEntry[]; totals: { workSeconds: number; travelSeconds: number } }>("GET", `${R}/time-entries?orderId=${id}`) : undefined,
				this.may("audit.read") ? request<List>("GET", `${O}/AuditEvents?$filter=EntityID eq ${id}&$top=50`) : undefined,
				internal ? request<ReportMails>("GET", `${R}/service-orders/${id}/report-mails`) : undefined
			]);
			if (id !== this.orderId) return;
			const settled = SETTLED.includes(order.Status);
			const editable = !settled && this.may("order.write");
			const items = order.Items ?? [];
			const planned = (order.Appointments ?? []).filter((a) => a.Status === "planned");
			const latest = order.Reports?.[0]?.ID;
			const at = STEPS.indexOf(order.Status === "on_hold" ? "in_progress" : order.Status);
			this.json("times").setData(times ?? { value: [], totals: {} });
			this.json("o").setData({
				...order, state: "ready", path: pathOf(STEPS.map((s) => this.text(`order.status.${s}`)), at, order.Status === "closed" ? "done" : "current"), internal, settled, editable, mayTake: editable && internal && order.LeadID !== this.session().id, history: history?.value ?? [],
				can: Object.fromEntries(transitions.value.map((s) => [s, true])), reopen: order.Status === "completed",
				mayTrack: !settled && this.may("time.track"), mayAddTime: this.may("time.track") && !["closed", "cancelled"].includes(order.Status), mayPlan: !settled && this.may("schedule.write"), mayReport: this.may("order.write") && ["completed", "closed"].includes(order.Status),
				itemsDone: items.filter((i) => i.State !== "open").length, itemsTotal: items.length, next: planned.find((a) => new Date(a.EndsAt) > new Date()) ?? null,
				workedSeconds: (times?.totals.workSeconds ?? 0) + (times?.totals.travelSeconds ?? 0),
				Appointments: (order.Appointments ?? []).map((a) => ({
					...a, people: a.Technicians?.map((t) => t.Name).join(", "), mayPlan: a.Status === "planned" && editable && this.may("schedule.write"),
					mayAnswer: a.Status === "planned" && a.CustomerState !== "confirmed" && this.may("order.write")
				})),
				Reports: (order.Reports ?? []).map((r) => ({ ...r, outdated: r.ID !== latest, mayConfirm: r.ID === latest && !r.Confirmation && this.may("order.write"), maySend: r.ID === latest && internal && this.may("order.write"),
					mails: (mails?.value ?? []).filter((m) => m.reportId === r.ID).map((m) => ({ ...mailState(this, m), to: this.text("report.mailedTo", [m.recipient, this.formatter.dateTime(m.createdAt), m.createdBy]) })) })), mailTo: mails?.recipient ?? ""
			});
			this.work.show(id);
			if (!settled && this.may("schedule.write") && wantsPlan(id)) this.onPlan();
			void this.invoice.load(id);
			if (internal && !settled) void reachText(this, "orderId", id).then((text) => { if (id === this.orderId) this.json("o").setProperty("/reach", text); });
			if (editable) void this.loadPickers(order);
			void this.run(() => loadPhotos(this, id, { mark: this.may("order.write"), open: !["closed", "cancelled"].includes(order.Status) }, () => { void this.load(); this.showDocuments(id); }));
			void this.coverage.load("orderId", id);
			void (this.custom ??= new RecordExtras(this, "order", "extras", () => this.load())).load(id);
			if (this.may("stock.read")) void this.material.show(id, order.Title).catch((e: unknown) => this.showError(e));
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) this.json("o").setData({ state: "missing" });
			else this.showError(e);
		}
	}
	private async loadPickers(order: OrderData) {
		try {
			const [templates, assets] = await Promise.all([this.pickList("ChecklistTemplates"), this.may("ci.read") ? this.pickList("ConfigurationItems", "Name", `PartnerID eq ${order.PartnerID} and Present eq true`) : []]);
			this.patchModel("add", { templates, assets: assets.filter((a) => !order.Assets?.some((x) => x.CiID === a.key)) });
		} catch (e) { this.showError(e); }
	}
	private order() { return this.json("o").getData() as OrderData; }
	private row<T>(source: Control, model = "o") { return source.getBindingContext(model)!.getObject() as T; }
	/** Führt eine Änderung aus und zeigt danach immer den tatsächlichen Stand. */
	private async change(action: () => Promise<unknown>) {
		if (await this.run(action)) this.toast();
		await this.load();
	}
	private async after(saved: Promise<boolean>) { if (await saved) await this.load(); }

	onShowMaterial() { this.json("tab").setProperty("/key", "times"); }

	onNavBack() { this.router().navTo("orders"); }
	onOpenPartner() { this.router().navTo("partner", { id: this.order().PartnerID }); }
	onEdit() { if (this.json("o").getProperty("/editable")) void this.editOrder(this.order()).then((id) => { if (id) void this.load(); }); }
	onSheet() { this.open(`${R}/service-orders/${this.orderId}/sheet.pdf`); }
	onTakeOver() { const o = this.order(); void this.change(() => request("PATCH", `${O}/ServiceOrders(${o.ID})`, { LeadID: this.session().id }, { "If-Match": o["@odata.etag"]! })); }
	onTrack(event: Button$PressEvent) { void this.track({ orderId: this.orderId, kind: event.getSource().data("kind") as "work" | "travel" }); }

	// ── Status ──
	onStatus(event: Button$PressEvent) {
		const status = event.getSource().data("to") as string;
		const order = this.order();
		const post = (body: object) => request("POST", `${R}/service-orders/${order.ID}/status`, { status, ...body }, { "If-Match": order["@odata.etag"]! });
		const title = this.text(order.Status === "completed" && status === "in_progress" ? "order.do.reopen" : `order.do.${status}`);
		if (status === "completed") {
			void this.after(openRecord(this, {
				title, saveText: title, data: { workSummary: order.WorkSummary }, fields: [{ name: "workSummary", label: "order.workSummary", type: "area", required: true, maxLength: 10000, hint: "order.workSummaryHint" }],
				save: (v) => post({ workSummary: v.workSummary })
			}));
		} else if (["on_hold", "cancelled"].includes(status) || order.Status === "completed" && status === "in_progress") {
			void this.after(openRecord(this, { title, saveText: title, data: { note: "" }, fields: [{ name: "note", label: "order.statusNote", type: "area", required: true, hint: "order.internalNoteHint" }], save: (v) => post({ note: v.note }) }));
		} else if (status === "closed") void this.confirm(this.text("order.closeConfirm"), title).then((ok) => { if (ok) void this.change(() => post({})); });
		else void this.change(() => post({}));
	}

	// ── Aufgaben und Geräte ──
	onAddItem() {
		const add = this.json("add");
		const title = (add.getProperty("/item") as string).trim();
		if (!title) return;
		void this.change(async () => {
			await request("POST", `${O}/ServiceOrderItems`, { OrderID: this.orderId, Title: title, Required: add.getProperty("/required") as boolean });
			this.patchModel("add", { item: "", required: false });
		});
	}
	onApplyTemplate() {
		const templateId = this.json("add").getProperty("/template") as string;
		if (templateId) void this.change(() => request("POST", `${R}/service-orders/${this.orderId}/checklist`, { templateId }));
	}
	private patchItem(item: OrderItem, body: object) { void this.change(() => request("PATCH", `${O}/ServiceOrderItems(${item.ID})`, body, { "If-Match": item["@odata.etag"]! })); }
	onItemDone(event: CheckBox$SelectEvent) { this.patchItem(this.row<OrderItem>(event.getSource()), { State: event.getParameter("selected") ? "done" : "open" }); }
	onItemResult(event: InputBase$ChangeEvent) { this.patchItem(this.row<OrderItem>(event.getSource()), { Result: event.getParameter("value") }); }
	onItemSkip(event: Button$PressEvent) {
		const item = this.row<OrderItem>(event.getSource());
		const patch = (body: object) => request("PATCH", `${O}/ServiceOrderItems(${item.ID})`, body, { "If-Match": item["@odata.etag"]! });
		void this.after(openRecord(this, {
			title: item.Title, data: { Result: item.Result }, saveText: this.text("order.item.skip"), fields: [{ name: "Result", label: "order.item.result", type: "area", required: item.Required, hint: "order.item.skipHint" }],
			save: (v) => patch({ State: "not_applicable", Result: v.Result }),
			remove: { text: this.text("delete"), action: () => request("DELETE", `${O}/ServiceOrderItems(${item.ID})`, undefined, { "If-Match": item["@odata.etag"]! }) }
		}));
	}
	onAddAsset() {
		const add = this.json("add");
		const CiID = add.getProperty("/asset") as string;
		if (CiID) void this.change(async () => { await request("POST", `${O}/ServiceOrderAssets`, { OrderID: this.orderId, CiID }); add.setProperty("/asset", ""); });
	}
	onOpenAsset(event: ListItemBase$PressEvent) { this.router().navTo("asset", { id: this.row<{ CiID: string }>(event.getSource()).CiID }); }
	onRemoveAsset(event: Button$PressEvent) {
		const asset = this.row<{ ID: string; "@odata.etag": string }>(event.getSource());
		void this.change(() => request("DELETE", `${O}/ServiceOrderAssets(${asset.ID})`, undefined, { "If-Match": asset["@odata.etag"] }));
	}

	onOpenRepair() { const id = this.order().RepairID; if (id) this.router().navTo("repair", { id }); }
	// ── Termine ──
	onPlan() {
		const order = this.order();
		const start = new Date();
		start.setDate(start.getDate() + 1);
		start.setHours(9, 0, 0, 0);
		void this.after(this.planDialog({ orderId: order.ID, orderTitle: order.Title, startsAt: start, endsAt: new Date(start.getTime() + (order.PlannedMinutes ?? 60) * 60_000), technicianIds: order.LeadID ? [order.LeadID] : [] }));
	}
	private plan(a: Appointment, startsAt: string, endsAt: string) {
		return this.after(this.planDialog({
			orderId: this.orderId, orderTitle: this.order().Title, appointmentId: a.ID, etag: a["@odata.etag"], startsAt: new Date(startsAt), endsAt: new Date(endsAt),
			technicianIds: a.Technicians!.map((t) => t.UserID!), note: a.Note, overrideReason: a.OverrideReason
		}));
	}
	onMove(event: Button$PressEvent) { const a = this.row<Appointment>(event.getSource()); void this.plan(a, a.StartsAt, a.EndsAt); }
	onAcceptProposal(event: Button$PressEvent) { const a = this.row<Appointment>(event.getSource()); void this.plan(a, a.ProposedStartsAt!, a.ProposedEndsAt!); }
	onCancelAppointment(event: Button$PressEvent) { const a = this.row<Appointment>(event.getSource()); void this.after(this.cancelAppointment(a.ID, a["@odata.etag"]!)); }
	onCalendar(event: Button$PressEvent) { window.location.assign(`${R}/appointments/${this.row<Appointment>(event.getSource()).ID}/calendar`); }
	onConfirmAppointment(event: Button$PressEvent) {
		const a = this.row<Appointment>(event.getSource());
		void this.after(openRecord(this, { title: this.text("appt.recordAnswer"), data: { name: "", note: "" }, fields: [{ name: "name", label: "appt.answeredBy", required: true }, { name: "note", label: "order.note", type: "area" }], save: (v) => request("POST", `${R}/appointments/${a.ID}/response`, { answer: "confirm", ...v }, { "If-Match": a["@odata.etag"]! }) }));
	}
	onPropose(event: Button$PressEvent) {
		const a = this.row<Appointment>(event.getSource());
		void this.after(openRecord(this, {
			title: this.text("appt.propose"), saveText: this.text("appt.propose"), data: { startsAt: toLocal(a.StartsAt), endsAt: toLocal(a.EndsAt), note: "", name: "" },
			fields: [
				{ name: "name", label: "appt.answeredBy", required: true }, { name: "startsAt", label: "appt.start", type: "datetime", required: true },
				{ name: "endsAt", label: "appt.end", type: "datetime", required: true }, { name: "note", label: "order.note", type: "area" }
			],
			changed: (name, model) => { if (name === "startsAt") model.setProperty("/endsAt", toLocal(new Date(model.getProperty("/startsAt") as string).getTime() + new Date(a.EndsAt).getTime() - new Date(a.StartsAt).getTime())); },
			save: (v) => request("POST", `${R}/appointments/${a.ID}/response`, { answer: "propose", startsAt: toInstant(v.startsAt), endsAt: toInstant(v.endsAt), note: v.note, name: v.name }, { "If-Match": a["@odata.etag"]! })
		}));
	}

	// ── Zeiten ──
	onAddTime() { void this.after(this.addTime({ orderId: this.orderId, label: this.order().Number })); }
	onOpenTime(event: ListItemBase$PressEvent) { const e = this.row<TimeEntry>(event.getSource(), "times"); this.router().navTo("times", { "?query": { from: e.day, ...(e.userId === this.session().id ? {} : { user: e.userId }) } }); }

	// ── Positionen ──
	onAddPosition() { this.editPosition(); }
	onOpenPosition(event: ListItemBase$PressEvent) { if (this.json("o").getProperty("/editable")) this.editPosition(this.row<Position>(event.getSource())); }
	private editPosition(p?: Position) {
		const match = { "If-Match": p?.["@odata.etag"] ?? "" };
		const show = (v: string | null | undefined) => String(v ?? "").replace(".", ",");
		void this.after(openRecord(this, {
			title: this.text(p ? "pos.edit" : "pos.add"),
			data: p ? { ...p, Quantity: show(p.Quantity), Cost: show(p.Cost) } : { Kind: "mileage", Description: "", Quantity: "", Unit: "km", Cost: "", Billable: true, IncurredOn: toLocal(new Date()).slice(0, 10) },
			fields: [
				{ name: "Description", label: "pos.description", required: true, maxLength: 500 }, { name: "Kind", label: "pos.kind", type: "select", options: this.options("pos.kind.", ["mileage", "expense", "external", "material"]) },
				{ name: "Quantity", label: "pos.quantity", type: "number", required: true }, { name: "Unit", label: "pos.unit", required: true, maxLength: 20 }, { name: "Cost", label: "pos.cost", type: "number", hint: "pos.costHint" },
				{ name: "IncurredOn", label: "pos.day", type: "date", required: true }, { name: "Billable", label: "pos.billable", type: "check", hint: "pos.billableHint" }
			],
			changed: (name, model) => { if (name === "Kind") model.setProperty("/Unit", { mileage: "km", expense: "Beleg", external: "Std.", material: "Stück" }[model.getProperty("/Kind") as string]); },
			save: (v) => {
				// Beträge bleiben Zeichenketten; der Server prüft und rechnet mit numeric
				const body = { Kind: v.Kind, Description: v.Description, Quantity: decimal(v.Quantity), Unit: v.Unit, Cost: decimal(v.Cost) || null, IncurredOn: v.IncurredOn || null, Billable: v.Billable };
				return p ? request("PATCH", `${O}/ServiceOrderPositions(${p.ID})`, body, match) : request("POST", `${O}/ServiceOrderPositions`, { OrderID: this.orderId, ...body });
			},
			...(p ? { remove: { text: this.text("delete"), action: () => request("DELETE", `${O}/ServiceOrderPositions(${p.ID})`, undefined, match) } } : {})
		}));
	}

	async onProtocol() {
		const { saved, repairId } = await new MaintenanceDialogs(this).protocol(this.orderId);
		if (repairId) this.router().navTo("repair", { id: repairId });
		else if (saved) this.toast();
	}

	// ── Leistungsnachweis ──
	onPreview() { this.open(`${R}/service-orders/${this.orderId}/report-preview`); }
	onCreateReport() { this.work.open("reports"); void this.change(() => request("POST", `${R}/service-orders/${this.orderId}/reports`, undefined, { "If-Match": this.order()["@odata.etag"]! })); }
	onOpenReport(event: Button$PressEvent) { this.open(`${R}/service-reports/${this.row<Report>(event.getSource()).ID}/pdf`); }
	onMailReport(event: Button$PressEvent) { void this.after(mailReport(this, this.row<Report>(event.getSource()), this.json("o").getProperty("/mailTo") as string)); }
	onConfirmReport(event: Button$PressEvent) {
		const report = this.row<Report>(event.getSource());
		const pad = new SignaturePad();
		pad.setProperty("label", this.text("report.signaturePad"));
		void this.after(openRecord(this, {
			title: `${this.text("report.confirm")}: ${report.Number}`, saveText: this.text("report.confirm"), data: { name: "", note: "", hint: this.text("report.confirmHint") },
			fields: [{ name: "hint", label: "report.meaning", type: "strip" }, { name: "name", label: "report.name", required: true }, { name: "note", label: "order.note", type: "area" }],
			extra: [new Label({ text: this.text("report.signature") }), pad, new Button({ text: this.text("report.clear"), type: "Transparent", press: () => pad.clear() })],
			save: (v) => { const signature = pad.image(); return request("POST", `${R}/service-reports/${report.ID}/confirmation`, { name: v.name, note: v.note, sha256: report.Sha256, ...(signature ? { signature } : {}) }); }
		}));
	}
}
