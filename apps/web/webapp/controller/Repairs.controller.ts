import { printAfterIntake, printLabels } from "../service/labels";
import MessageToast from "sap/m/MessageToast";
import type { SearchField$SearchEvent } from "sap/m/SearchField";
import type { SegmentedButton$SelectionChangeEvent } from "sap/m/SegmentedButton";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import type Context from "sap/ui/model/odata/v4/Context";
import repairFormatter from "../model/repairFormatter";
import { toDecimal, toInput } from "../model/supplyFormatter";
import { request } from "../service/Api";
import { scanCodes } from "../service/camera";
import linesEditor, { type LineField } from "../service/LinesEditor";
import QuickIntake from "../service/QuickIntake";
import RepairDialogs from "../service/RepairDialogs";
import { manageTemplates } from "../service/RepairTemplates";
import { etag } from "../service/SupplyDialogs";
import { O, R, type List } from "./OrderBase";
import { openRecord } from "./RecordDialog";
import SupplyList from "./SupplyList";

const STATUSES = ["registered", "received", "diagnosis", "waiting_approval", "parts", "in_repair", "external", "quality", "ready", "handed_over", "closed", "cancelled"];
const DONE = ["handed_over", "closed", "cancelled"];
interface Card { id: string; since: string | null }
interface Board { value: { status: string; items: Card[] }[]; overdue: number }
interface Fault { ID: string; Code: string; Name: string; Active: boolean; "@odata.etag": string }

/**
 * Reparaturen: Werkstatttafel und Liste.
 * @namespace nexora.web.controller
 */
export default class Repairs extends SupplyList {
	rf = repairFormatter;
	private readonly forms = new RepairDialogs(this);

	onInit() {
		this.setJson("b", { columns: [], loading: false, mine: false });
		this.detail = "repair";
		this.startBoard();
		this.router().getRoute("repairs")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const { newForTicket, newForDevice } = ((event.getParameter("arguments") as { "?query"?: Record<string, string> })["?query"] ?? {});
			if (newForTicket || newForDevice) { this.router().navTo("repairs", {}, true); void this.create({ taskId: newForTicket, ciId: newForDevice }); }
		});
	}
	private startBoard() {
		this.startList({
			fields: [
				this.search, { key: "status", label: "status", kind: "multi", path: "Status", options: this.options("rep.status.", STATUSES) }, { key: "partner", label: "customer", kind: "partner", path: "PartnerID" },
				{ key: "assignee", label: "rep.assignee", kind: "multi", path: "AssigneeID", options: () => this.pickList("Agents", "DisplayName") }, { key: "billing", label: "rep.billingLabel", kind: "multi", path: "Billing", options: this.options("rep.billing.", ["effort", "flat", "warranty", "contract", "goodwill"]) },
				{ key: "open", label: "rep.onlyOpen", kind: "check", filter: ([v]) => (v === "1" ? new Filter({ and: true, filters: DONE.map((s) => new Filter("Status", FilterOperator.NE, s)) }) : undefined) }, { key: "overdue", label: "rep.overdue", kind: "check", filter: ([v]) => (v === "1" ? new Filter("Overdue", FilterOperator.EQ, true) : undefined) }
			],
			sorts: [{ key: "CreatedAt", label: "pur.newestFirst", desc: true }, { key: "PromisedOn", label: "rep.promisedOn", filter: new Filter("PromisedOn", FilterOperator.NE, null) }, { key: "Priority", label: "priority" }, { key: "PartnerName", label: "customer" }],
			groups: [{ key: "status", label: "status", path: "Status", text: (r: Context) => this.rf.status.call(this, r.getProperty("Status") as string) }, { key: "assignee", label: "rep.assignee", path: "AssigneeName", text: (r: Context) => (r.getProperty("AssigneeName") as string | null) ?? "–" }]
		});
	}
	private startList(config: Pick<Parameters<SupplyList["start"]>[0], "fields" | "sorts" | "groups">) {
		this.start({ list: "repairs", route: "repairs", ...config, extra: { mode: "board" }, tableActive: (s) => s.mode !== "board", onState: (s) => { if (s.mode === "board") void this.loadBoard(); } }, "repair");
		this.onShown("repairs", () => { if (this.list.state.mode !== "board") this.list.refresh(); return Promise.resolve(); });
	}
	onMode(event: SegmentedButton$SelectionChangeEvent) { this.list.set({ mode: event.getParameter("item")!.getKey() }); }
	onMine() { void this.loadBoard(); }
	onRefresh() { void this.loadBoard(); }
	private async loadBoard() {
		const model = this.json("b");
		model.setProperty("/loading", true);
		try {
			const { value, overdue } = await request<Board>("GET", `${R}/repairs/board${model.getProperty("/mine") ? "?mine=true" : ""}`);
			model.setProperty("/columns", value.map((c) => ({ ...c, items: c.items.map((x) => ({ ...x, waiting: c.status === "ready" && x.since ? this.rf.readySince.call(this, x.since) : "" })), name: `${this.rf.status.call(this, c.status)} (${c.items.length})` })));
			model.setProperty("/open", value.reduce((n, c) => n + c.items.length, 0));
			model.setProperty("/overdue", overdue);
			model.setProperty("/waiting", value.find((c) => c.status === "waiting_approval")!.items.length);
			model.setProperty("/ready", value.find((c) => c.status === "ready")!.items.length);
		} catch (e) { this.showError(e); }
		model.setProperty("/loading", false);
	}
	onOpenCard(event: Event) { this.router().navTo("repair", { id: ((event.getSource() as Control).getBindingContext("b")!.getObject() as Card).id }); }
	onKpi(event: Event) { this.list.set({ mode: "table", open: "1", ...Object.fromEntries([((event.getSource() as Control).data("filter") as string).split("=")]) }); }
	async onQuickIntake() {
		const done = await new QuickIntake(this).open();
		if (!done) return;
		this.router().navTo("repair", { id: done.id });
		if (done.isNew) await printAfterIntake(this, done.id);
		else MessageToast.show(this.text("fd.alreadyHere"));
	}
	async onBatch() {
		const ids = await this.forms.createMany();
		if (!ids.length) return;
		MessageToast.show(this.text("rep.batch.done", [String(ids.length)]));
		if (this.list.state.mode === "board") void this.loadBoard(); else this.list.refresh();
		await printLabels(this, "repairs", ids);
	}
	onTemplates() { void manageTemplates(this); }
	onCreate() { void this.create(); }
	private async create(preset?: { taskId?: string; ciId?: string }) { const id = await this.forms.create(preset); if (!id) return; this.router().navTo("repair", { id }); await printAfterIntake(this, id); }
	/** Handscanner tippen den Code und schließen mit der Eingabetaste ab. */
	async onScan(event: SearchField$SearchEvent) {
		const field = event.getSource(), code = (event.getParameter("query") ?? "").trim();
		if (event.getParameter("clearButtonPressed") || !code) return;
		if (await this.find(code)) field.setValue("");
	}
	onCamera() { void scanCodes(this, { onCode: async (code) => { await this.find(code); } }); }
	private find(code: string) {
		return this.run(async () => {
			const { value } = await request<{ value: { id: string }[] }>("GET", `${R}/repairs/find?code=${encodeURIComponent(code)}`);
			if (value.length === 1) this.router().navTo("repair", { id: value[0].id });
			else if (value.length) this.list.set({ mode: "table", q: code });
			else MessageToast.show(this.text("pur.notFound", [code]));
		});
	}

	// ── Einstellungen ──
	async onSettings() {
		interface Settings { diagnosisFee: string; laborRate: string | null; laborCostRate?: string | null; estimateValidDays: number; pickupReminderDays: number | null; reworkMonths: number; version: number }
		let s: Settings | undefined;
		if (!(await this.run(async () => { s = await request<Settings>("GET", `${R}/repair-settings`); }))) return;
		if (await openRecord(this, {
			title: this.text("rep.settings"), data: { diagnosisFee: toInput(s!.diagnosisFee, 2), laborRate: toInput(s!.laborRate, 2), laborCostRate: toInput(s!.laborCostRate, 2), estimateValidDays: String(s!.estimateValidDays), pickupReminderDays: String(s!.pickupReminderDays ?? ""), reworkMonths: String(s!.reworkMonths) },
			fields: [{ name: "diagnosisFee", label: "rep.diagnosisFee", type: "number", required: true }, { name: "laborRate", label: "rep.laborRate", type: "number", hint: "rep.laborRateHint" }, { name: "laborCostRate", label: "rep.laborCostRate", type: "number" }, { name: "estimateValidDays", label: "rep.validDays", type: "number", required: true },
				{ name: "pickupReminderDays", label: "rep.pickupReminderDays", type: "number", maxLength: 2, hint: "rep.pickupReminderHint" }, { name: "reworkMonths", label: "rep.reworkMonths", type: "number", required: true, maxLength: 2 }],
			save: (v) => request("PATCH", `${R}/repair-settings`, { diagnosisFee: toDecimal(v.diagnosisFee), laborRate: toDecimal(v.laborRate) || null, laborCostRate: toDecimal(v.laborCostRate) || null, estimateValidDays: Number(v.estimateValidDays), pickupReminderDays: v.pickupReminderDays ? Number(v.pickupReminderDays) : null, reworkMonths: Number(v.reworkMonths) }, etag(s!.version))
		})) this.toast();
	}
	async onFaultCodes() {
		let rows: Fault[] = [];
		if (!(await this.run(async () => { rows = (await request<List<Fault>>("GET", `${O}/RepairFaultCodes`)).value; }))) return;
		const fields: LineField[] = [{ name: "Code", label: "rep.code", required: true, maxLength: 20 }, { name: "Name", label: "name", required: true }, { name: "Active", label: "fs.active", type: "check" }];
		if (await openRecord(this, {
			title: this.text("rep.faultCodes"), wide: true, fields: [], data: { items: rows.map((r) => ({ ...r })) }, extra: [linesEditor(this, { path: "items", title: "rep.faultCodes", heading: "{r>Code}", fields, add: { text: this.text("rep.addFaultCode"), line: () => ({ ID: "", Code: "", Name: "", Active: true }) } })],
			save: async (v) => {
				for (const x of v.items as Fault[]) {
					const old = rows.find((r) => r.ID === x.ID), body = { Code: x.Code, Name: x.Name, Active: x.Active };
					if (!old) x.ID = (await request<{ ID: string }>("POST", `${O}/RepairFaultCodes`, body)).ID;
					else if (old.Code !== x.Code || old.Name !== x.Name || old.Active !== x.Active) await request("PATCH", `${O}/RepairFaultCodes(${x.ID})`, body, { "If-Match": old["@odata.etag"] });
				}
			}
		})) this.toast();
	}
}
