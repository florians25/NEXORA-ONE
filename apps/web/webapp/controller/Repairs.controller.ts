import { printAfterIntake, printLabels } from "../service/labels";
import MessageToast from "sap/m/MessageToast";
import type { SearchField$SearchEvent } from "sap/m/SearchField";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type Context from "sap/ui/model/odata/v4/Context";
import repairFormatter from "../model/repairFormatter";
import { toDecimal, toInput } from "../model/supplyFormatter";
import { request } from "../service/Api";
import { repairActions } from "../service/listBulk";
import { LISTS } from "../service/listFields";
import { scanCodes } from "../service/camera";
import linesEditor, { chosenProduct, type LineField } from "../service/LinesEditor";
import QuickIntake from "../service/QuickIntake";
import RepairDialogs from "../service/RepairDialogs";
import { manageTemplates } from "../service/RepairTemplates";
import { etag } from "../service/SupplyDialogs";
import { O, R, type List } from "./OrderBase";
import { openRecord, type Option } from "./RecordDialog";
import SupplyList from "./SupplyList";

interface Overview { value: { status: string; count: number }[]; open: number; overdue: number; partsMissing: number }
interface Fault { ID: string; Code: string; Name: string; Active: boolean; "@odata.etag": string }
const ALL_OPEN = { status: "", overdue: "", parts: "", open: "1" };

/**
 * Reparaturen: Statusleiste und Liste.
 * @namespace nexora.web.controller
 */
export default class Repairs extends SupplyList {
	rf = repairFormatter;
	private readonly forms = new RepairDialogs(this);

	onInit() {
		this.setJson("b", { strip: [] });
		this.detail = "repair";
		this.startRepairs();
		this.router().getRoute("repairs")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const { newForTicket, newForDevice } = ((event.getParameter("arguments") as { "?query"?: Record<string, string> })["?query"] ?? {});
			if (newForTicket || newForDevice) { this.router().navTo("repairs", {}, true); void this.create({ taskId: newForTicket, ciId: newForDevice }); }
		});
	}
	private startRepairs() {
		this.startList({
			fields: LISTS.repairs.fields(this, {}), sorts: LISTS.repairs.sorts(this),
			groups: [{ key: "status", label: "status", path: "Status", text: (r: Context) => this.rf.status.call(this, r.getProperty("Status") as string) }, { key: "assignee", label: "rep.assignee", path: "AssigneeName", text: (r: Context) => (r.getProperty("AssigneeName") as string | null) ?? "–" }]
		});
	}
	private startList(config: Pick<Parameters<SupplyList["start"]>[0], "fields" | "sorts" | "groups">) {
		this.start({ list: "repairs", route: "repairs", ...config, onState: () => void this.loadStrip() }, "repair");
		repairActions(this, this.list);
		this.onShown("repairs", () => { this.list.showBar(true); this.list.refresh(); return Promise.resolve(); });
	}
	/** Statusleiste über der Liste: ein Klick filtert, ein zweiter hebt den Filter auf */
	private async loadStrip() {
		const s = this.list.state;
		try {
			const o = await request<Overview>("GET", `${R}/repairs/overview`);
			const tile = (label: string, count: number, set: Record<string, string>, on: boolean, state = "None") => ({ label, value: String(count), set: { ...ALL_OPEN, ...set }, selected: String(on), state: count ? state : "None" });
			this.json("b").setProperty("/strip", [
				tile(this.text("rep.allOpen"), o.open, {}, !s.status && !s.overdue && !s.parts && s.open === "1"),
				...o.value.map((c) => tile(this.rf.status.call(this, c.status), c.count, { status: c.status }, s.status === c.status, this.rf.statusState(c.status))),
				tile(this.text("rep.partsMissing"), o.partsMissing, { parts: "1" }, s.parts === "1", "Warning"),
				tile(this.text("rep.overdue"), o.overdue, { overdue: "1" }, s.overdue === "1", "Error")
			]);
		} catch (e) { this.showError(e); }
	}
	onStrip(event: Event) {
		const { set, selected } = (event.getSource() as Control).getBindingContext("b")!.getObject() as { set: Record<string, string>; selected: string };
		this.list.set(selected === "true" ? ALL_OPEN : set);
	}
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
		this.list.refresh(); void this.loadStrip();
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
			else if (value.length) this.list.set({ q: code, open: "" });
			else MessageToast.show(this.text("pur.notFound", [code]));
		});
	}

	// ── Einstellungen ──
	async onSettings() {
		interface Settings { diagnosisFee: string; laborRate: string | null; laborCostRate?: string | null; estimateValidDays: number; pickupReminderDays: number | null; reworkMonths: number; estimateBilling: string; spareLocationId: string | null; intakeTicket: string; laborProductId: string | null; laborProductName: string; diagnosisProductId: string | null; diagnosisProductName: string; version: number }
		let s: Settings | undefined, places: Option[] = [];
		if (!(await this.run(async () => { [s, places] = await Promise.all([request<Settings>("GET", `${R}/repair-settings`), this.supply.locations()]); }))) return;
		if (await openRecord(this, {
			title: this.text("rep.settings"), data: { diagnosisFee: toInput(s!.diagnosisFee, 2), laborRate: toInput(s!.laborRate, 2), laborCostRate: toInput(s!.laborCostRate, 2), estimateValidDays: String(s!.estimateValidDays), pickupReminderDays: String(s!.pickupReminderDays ?? ""), reworkMonths: String(s!.reworkMonths), estimateBilling: s!.estimateBilling, spareLocationId: s!.spareLocationId ?? "", intakeTicket: s!.intakeTicket,
				laborProductId: s!.laborProductId ?? "", laborProductName: s!.laborProductName, diagnosisProductId: s!.diagnosisProductId ?? "", diagnosisProductName: s!.diagnosisProductName },
			fields: [{ name: "diagnosisFee", label: "rep.diagnosisFee", type: "number", required: true }, { name: "laborRate", label: "rep.laborRate", type: "number", hint: "rep.laborRateHint" }, { name: "laborCostRate", label: "rep.laborCostRate", type: "number" }, { name: "estimateValidDays", label: "rep.validDays", type: "number", required: true },
				{ name: "laborProductId", label: "rep.laborProduct", type: "product", nameIn: "laborProductName", hint: "rep.laborProductHint" }, { name: "diagnosisProductId", label: "rep.diagnosisProduct", type: "product", nameIn: "diagnosisProductName", hint: "pur.productHint" },
				{ name: "pickupReminderDays", label: "rep.pickupReminderDays", type: "number", maxLength: 2, hint: "rep.pickupReminderHint" }, { name: "reworkMonths", label: "rep.reworkMonths", type: "number", required: true, maxLength: 2 },
				{ name: "estimateBilling", label: "rep.estBilling", type: "select", hint: "rep.estBillingHint", options: ["agreed", "agreed_plus", "effort"].map((k) => ({ key: k, text: this.text(`rep.estBilling.${k}`) })) },
				{ name: "spareLocationId", label: "rep.spareLocation", type: "select", hint: "rep.spareLocationHint", options: [{ key: "", text: this.text("rep.spareLocationAuto") }, ...places] },
				{ name: "intakeTicket", label: "rep.intakeTicket", type: "select", hint: "rep.intakeTicketHint", options: ["company", "always", "never"].map((key) => ({ key, text: this.text(`rep.intakeTicket.${key}`) })) }],
			changed: (name, model) => { if (name.endsWith("ProductId")) chosenProduct(model, `/${name}`, `/${name.replace(/Id$/, "Name")}`); },
			save: (v) => request("PATCH", `${R}/repair-settings`, { diagnosisFee: toDecimal(v.diagnosisFee), laborRate: toDecimal(v.laborRate) || null, laborCostRate: toDecimal(v.laborCostRate) || null, estimateValidDays: Number(v.estimateValidDays), pickupReminderDays: v.pickupReminderDays ? Number(v.pickupReminderDays) : null, reworkMonths: Number(v.reworkMonths), estimateBilling: v.estimateBilling, spareLocationId: v.spareLocationId || null, intakeTicket: v.intakeTicket, laborProductId: v.laborProductId || null, diagnosisProductId: v.diagnosisProductId || null }, etag(s!.version))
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
