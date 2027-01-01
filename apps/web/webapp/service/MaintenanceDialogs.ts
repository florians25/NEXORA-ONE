import type JSONModel from "sap/ui/model/json/JSONModel";
import type BaseController from "../controller/BaseController";
import { openRecord, type Field, type Option, type Values } from "../controller/RecordDialog";
import { toDecimal, toInput } from "../model/supplyFormatter";
import { ApiError, request } from "./Api";
import DeviceSearch, { searchDevices, takeCustomer } from "./DeviceSearch";
import { block } from "./formBlocks";
import linesEditor, { type LineField } from "./LinesEditor";
import { etag, NONE } from "./SupplyDialogs";

const O = "/odata/v4", R = "/api/v1";
export interface Plan { ID: string; Title: string; NextDue: string; Trigger: string; Version?: number; "@odata.etag": string; [name: string]: unknown }
export interface Protocol { ciId: string | null; ciName: string | null; number: string; title: string; status: string; meterUnit: string; openItems: number; downtimeMinutes: number | null; protocol: { repairId: string | null } | null }
const NUMBERS = ["IntervalCount", "LeadDays", "PlannedMinutes", "EscalationDays"];

/** Wartungspläne, Protokoll und Zählerstände; auch vom Auftrag und vom Gerät aus. */
export default class MaintenanceDialogs {
	private readonly owner: BaseController;
	constructor(owner: BaseController) { this.owner = owner; }
	private text(key: string, args?: string[]) { return this.owner.text(key, args); }
	private options(prefix: string, keys: string[]): Option[] { return keys.map((key) => ({ key, text: this.text(prefix + key) })); }
	private invalid(target: string, key = "pur.required") { return new ApiError(422, "VALIDATION", this.text("pur.checkInput"), [{ code: "REQUIRED", target, message: this.text(key) }]); }

	/** Ganze Minuten oder leer */
	private minutes(v: unknown, target: string): number | null {
		const text = String(v ?? "").trim();
		if (!text) return null;
		if (!/^\d{1,6}$/.test(text)) throw this.invalid(target, "rep.minutesInvalid");
		return Number(text);
	}
	private async lists(partnerId: string): Promise<Record<string, Option[]>> {
		if (!partnerId) return { CiID: [NONE], SiteID: [NONE], ContractID: [NONE] };
		const own = encodeURIComponent(`PartnerID eq ${partnerId}`), rows = async (path: string, text: (r: Record<string, string>) => string) => [NONE, ...(await request<{ value: Record<string, string>[] }>("GET", `${O}/${path}`)).value.map((r) => ({ key: r.ID, text: text(r) }))];
		const [CiID, SiteID, ContractID] = await Promise.all([rows(`ConfigurationItems?$select=ID,Name,SerialNumber&$filter=${own}&$orderby=Name&$top=500`, (r) => [r.Name, r.SerialNumber].filter(Boolean).join(" · ")), rows(`BusinessPartners(${partnerId})/Sites?$select=ID,Name`, (r) => r.Name),
			this.owner.session().permissions.includes("contract.read") ? rows(`Contracts?$select=ID,Number,Title&$filter=${own}`, (r) => `${r.Number} · ${r.Title}`) : [NONE]]);
		return { CiID, SiteID, ContractID };
	}
	/** Plan mit Rhythmus oder Zählerstand und Teilebedarf anlegen oder ändern */
	async plan(plan?: Plan): Promise<boolean> {
		let options: Record<string, Option[]> = {}, parts: Values[] = [], qualificationIds: string[] = [];
		if (!(await this.owner.run(async () => {
			const [own, templates, skills, detail] = await Promise.all([this.lists((plan?.PartnerID as string | undefined) ?? ""), request<{ value: { ID: string; Name: string }[] }>("GET", `${O}/ChecklistTemplates?$select=ID,Name&$filter=Active%20eq%20true`), request<{ value: { ID: string; Name: string }[] }>("GET", `${O}/Qualifications?$select=ID,Name&$orderby=Name&$top=500`), plan ? request<{ qualifications: { id: string }[]; parts: { productId: string; name: string; quantity: string }[] }>("GET", `${R}/maintenance-plans/${plan.ID}/details`) : undefined]);
			options = { ...own, ChecklistTemplateID: [NONE, ...templates.value.map((t) => ({ key: t.ID, text: t.Name }))], qualificationIds: skills.value.map((s) => ({ key: s.ID, text: s.Name })) };
			qualificationIds = (detail?.qualifications ?? []).map((q) => q.id);
			parts = (detail?.parts ?? []).map((x) => ({ product: x.name, productId: x.productId, quantity: toInput(x.quantity) }));
		}))) return false;
		const meter = "${r>/Trigger} === 'meter'", calendar = "${r>/Trigger} === 'calendar'", limit = "${r>/Trigger} === 'limit'", measured = "${r>/Trigger} !== 'calendar'";
		const loadPartner = async (model: JSONModel) => { for (const [k, list] of Object.entries(await this.lists(model.getProperty("/PartnerID") as string))) { model.setProperty(`/${k}`, ""); model.setProperty(`/options/${k}`, list); } };
		const find = async (model: JSONModel) => {
			const [d] = await searchDevices(this.owner, { partnerId: model.getProperty("/PartnerID") as string, partnerName: model.getProperty("/partnerName") as string, fixed: !!plan });
			if (!d) return;
			if (takeCustomer(model, "PartnerID", d)) await loadPartner(model);
			model.setProperty("/CiID", d.ID);
		};
		const fields: Field[] = [
			...block("mb.what", [
				{ name: "PartnerID", label: "customer", type: "partner", required: true, visible: "!!${r>/isNew}" }, { name: "Title", label: "order.title", required: true }, { name: "Description", label: "order.description", type: "area" },
				{ name: "CiID", label: "rep.device", type: "select", ...(DeviceSearch.possible(this.owner) ? { button: { text: "dvs.open", icon: "sap-icon://search", press: find } } : {}) }, { name: "SiteID", label: "site", type: "select" }, { name: "ContractID", label: "rep.contract", type: "select" }
			]),
			...block("mb.rhythm", [
				{ name: "Trigger", label: "rep.triggerLabel", type: "select", options: this.options("rep.trigger.", ["calendar", "meter", "limit"]) },
				{ name: "IntervalCount", label: "fs.intervalCount", type: "number", required: true, visible: calendar }, { name: "IntervalUnit", label: "fs.intervalUnit", type: "select", options: this.options("fs.unit.", ["week", "month", "year"]), visible: calendar }, { name: "FirstDue", label: "fs.firstDue", type: "date", required: true, visible: calendar }, { name: "LeadDays", label: "fs.leadDays", type: "number", required: true, visible: calendar },
				{ name: "MeterUnit", label: "rep.meterUnit", required: true, maxLength: 20, hint: "rep.meterUnitHint", visible: measured }, { name: "MeterInterval", label: "rep.meterInterval", type: "number", required: true, visible: meter },
				{ name: "side", label: "rep.limitSide", type: "select", options: this.options("rep.limit.", ["below", "above"]), visible: limit }, { name: "LimitValue", label: "rep.limitValue", type: "number", required: true, visible: limit },
				{ name: "Automatic", label: "rep.automatic", type: "check", hint: "rep.automaticHint" }, { name: "Active", label: "fs.active", type: "check" }
			]),
			...block("mb.execution", [
				{ name: "OrderType", label: "order.type", type: "select", options: this.options("order.type.", ["maintenance", "onsite", "remote", "installation", "project"]) }, { name: "PlannedMinutes", label: "order.plannedMinutes", type: "number", required: true }, { name: "ChecklistTemplateID", label: "order.template", type: "select" }, { name: "qualificationIds", label: "rep.planSkills", type: "multi" },
				{ name: "Priority", label: "priority", type: "select", options: this.options("priority.", ["1", "2", "3", "4"]) }, { name: "EscalationDays", label: "rep.escalationDays", type: "number", required: true }, { name: "DowntimeMinutes", label: "rep.downtimeExpected", type: "number", hint: "rep.downtimeHint" }
			])
		];
		const line: LineField[] = [{ name: "product", label: "pur.product", type: "product", required: true, wide: true }, { name: "quantity", label: "pur.quantity", type: "number", required: true }];
		const data: Values = plan ? Object.fromEntries(Object.entries(plan).map(([k, v]) => [k, v ?? ""])) : { PartnerID: "", OrderType: "maintenance", Title: "", Description: "", CiID: "", SiteID: "", ContractID: "", ChecklistTemplateID: "", Trigger: "calendar", IntervalCount: 6, IntervalUnit: "month", FirstDue: "", LeadDays: 14, MeterUnit: "", MeterInterval: "", PlannedMinutes: 60, DowntimeMinutes: "", Priority: 3, EscalationDays: 3, Automatic: true, Active: true };
		let id = plan?.ID ?? "", match = plan?.["@odata.etag"];
		return openRecord(this.owner, {
			title: this.text(plan ? "rep.planEdit" : "rep.planCreate"), wide: true, fields, data: { ...data, ...Object.fromEntries([...NUMBERS, "Priority"].map((k) => [k, String(data[k])])), MeterInterval: toInput(data.MeterInterval as string), LimitValue: toInput((data.LimitValue ?? "") as string), side: data.LimitBelow === false ? "above" : "below", isNew: !plan, options, parts, qualificationIds },
			changed: async (name, model) => { if (name === "PartnerID") await loadPartner(model); },
			extra: [linesEditor(this.owner, { path: "parts", title: "rep.planParts", heading: "{r>product}", fields: line, removable: true, add: { text: this.text("rep.addPart"), line: () => ({ product: "", productId: "", quantity: "1" }) } })],
			save: async (v) => {
				const measuredPlan = v.Trigger !== "calendar", wanted = (v.parts as Record<string, string>[]).map((x) => ({ productId: x.productId, quantity: toDecimal(x.quantity) }));
				wanted.forEach((x, i) => { if (!x.productId) throw this.invalid(`parts/${i}/product`); });
				const body = {
					...(plan ? {} : { PartnerID: v.PartnerID || null }), OrderType: v.OrderType, Title: v.Title, Description: v.Description, ...Object.fromEntries(["CiID", "SiteID", "ContractID", "ChecklistTemplateID"].map((k) => [k, v[k] || null])), Trigger: v.Trigger, ...Object.fromEntries([...NUMBERS, "Priority"].map((k) => [k, Number.parseInt(v[k] as string, 10) || 0])), DowntimeMinutes: this.minutes(v.DowntimeMinutes, "DowntimeMinutes"),
					IntervalUnit: v.IntervalUnit, FirstDue: v.FirstDue || (measuredPlan ? new Date().toLocaleDateString("sv", { timeZone: "Europe/Berlin" }) : null), MeterUnit: measuredPlan ? v.MeterUnit : "", MeterInterval: v.Trigger === "meter" && v.MeterInterval ? toDecimal(v.MeterInterval) : null, LimitValue: v.Trigger === "limit" && v.LimitValue ? toDecimal(v.LimitValue) : null, LimitBelow: v.side !== "above", Automatic: v.Automatic, Active: v.Active
				};
				// Schlägt nur der Teilebedarf fehl, ändert der nächste Versuch den schon angelegten Plan
				const saved = id ? await request<Plan>("PATCH", `${O}/MaintenancePlans(${id})`, id === plan?.ID ? body : { ...body, PartnerID: undefined }, { "If-Match": match! }) : await request<Plan>("POST", `${O}/MaintenancePlans`, body);
				id ||= saved.ID;
				match = saved?.["@odata.etag"] ?? "*";
				await request("PUT", `${R}/maintenance-plans/${id}/parts`, { items: wanted });
				await request("PUT", `${R}/maintenance-plans/${id}/qualifications`, { qualificationIds: v.qualificationIds });
			}
		});
	}
	/** Verschieben oder auslassen verlangt immer eine Begründung */
	postpone(path: string, title: string, due: string, version: number) {
		return openRecord(this.owner, {
			title: `${this.text("rep.postpone")}: ${title}`, saveText: this.text("rep.postpone"), data: { dueOn: due, reason: "" }, fields: [{ name: "dueOn", label: "rep.newDue", type: "date", required: true }, { name: "reason", label: "pur.reason", type: "area", required: true }],
			save: (v) => { for (const k of ["dueOn", "reason"]) if (!(v[k] as string)?.trim()) throw this.invalid(k); return request("POST", `${R}/${path}/postpone`, { dueOn: v.dueOn, reason: v.reason }, etag(version)); }
		});
	}
	skip(path: string, title: string, version: number) {
		return openRecord(this.owner, {
			title: `${this.text("rep.skip")}: ${title}`, saveText: this.text("rep.skip"), data: { hint: this.text("rep.skipHint"), reason: "" }, fields: [{ name: "hint", label: "rep.note", type: "strip" }, { name: "reason", label: "pur.reason", type: "area", required: true }],
			save: (v) => { if (!(v.reason as string).trim()) throw this.invalid("reason"); return request("POST", `${R}/${path}/skip`, { reason: v.reason }, etag(version)); }
		});
	}
	/** Öffnet das festgeschriebene Protokoll oder schreibt ein neues; liefert die Kennung einer daraus entstandenen Reparatur */
	async protocol(orderId: string): Promise<{ saved: boolean; repairId?: string | null }> {
		let o: Protocol | undefined, repairId: string | null = null;
		if (!(await this.owner.run(async () => { o = await request<Protocol>("GET", `${R}/maintenance-orders/${orderId}/protocol`); }))) return { saved: false };
		if (o!.protocol) { window.open(`${R}/maintenance-orders/${orderId}/protocol.pdf`, "_blank", "noopener"); return { saved: false }; }
		if (!["in_progress", "completed"].includes(o!.status) || o!.openItems) { this.owner.showError(new Error(this.text(o!.openItems ? "rep.checklistOpen" : "rep.startFirst", [String(o!.openItems)]))); return { saved: false }; }
		const empty = { title: "", unit: "", value: "", min: "", max: "" };
		const fields: LineField[] = [{ name: "title", label: "rep.checkTitle", wide: true, maxLength: 200 }, { name: "value", label: "rep.measured", type: "number" }, { name: "unit", label: "col.unit", maxLength: 20 }, { name: "min", label: "rep.min", type: "number" }, { name: "max", label: "rep.max", type: "number" }];
		const saved = await openRecord(this.owner, {
			title: `${this.text("rep.protocol")}: ${o!.number}`, saveText: this.text("rep.protocolSave"), wide: true, data: { hint: this.text("rep.protocolHint"), result: "ok", summary: "", meter: "", downtime: "", followUp: true, measurements: [] },
			fields: [{ name: "hint", label: "rep.note", type: "strip" }, { name: "result", label: "rep.resultLabel", type: "select", options: this.options("rep.result.", ["ok", "defects", "failed"]) }, { name: "summary", label: "rep.summary", type: "area", required: true, maxLength: 5000 },
				...(o!.ciId && o!.meterUnit ? [{ name: "meter", label: "rep.meterReading", type: "number" } satisfies Field] : []), { name: "downtime", label: "rep.downtimeActual", type: "number", hint: "rep.downtimeHint" }, { name: "followUp", label: "rep.followUp", type: "check", visible: "${r>/result} !== 'ok'" }],
			extra: [linesEditor(this.owner, { path: "measurements", title: "rep.measurements", heading: "{r>title}", fields, removable: true, add: { text: this.text("rep.addMeasurement"), line: () => ({ ...empty }) } })],
			save: async (v) => {
				if (!(v.summary as string).trim()) throw this.invalid("summary");
				const measurements = (v.measurements as (typeof empty)[]).map((m, i) => { if (!m.title.trim()) throw this.invalid(`measurements/${i}/title`); return { title: m.title, unit: m.unit, value: toDecimal(m.value), min: m.min ? toDecimal(m.min) : null, max: m.max ? toDecimal(m.max) : null }; });
				repairId = (await request<{ repairId: string | null }>("POST", `${R}/maintenance-orders/${orderId}/protocol`, { result: v.result, summary: v.summary, measurements, ...(v.meter ? { meter: toDecimal(v.meter) } : {}), ...(this.minutes(v.downtime, "downtime") === null ? {} : { downtimeMinutes: this.minutes(v.downtime, "downtime") }), followUp: v.result !== "ok" && v.followUp })).repairId;
			}
		});
		return { saved, repairId };
	}
	meter(ciId: string, name: string, unit = "") {
		return openRecord(this.owner, {
			title: `${this.text("rep.meterAdd")}: ${name}`, data: { unit, value: "", gauge: false, reset: false, note: "" },
			fields: [{ name: "unit", label: "rep.meterUnit", required: true, maxLength: 20, hint: "rep.meterUnitHint" }, { name: "value", label: "rep.meterReading", type: "number", required: true }, { name: "gauge", label: "rep.gauge", type: "check", hint: "rep.gaugeHint" }, { name: "reset", label: "rep.meterReset", type: "check", hint: "rep.meterResetHint", visible: "!${r>/gauge}" }, { name: "note", label: "pur.remark" }],
			save: (v) => { if (!(v.unit as string).trim()) throw this.invalid("unit"); return request("POST", `${R}/configuration-items/${ciId}/meter-readings`, { unit: v.unit, value: toDecimal(v.value), ...(v.gauge ? { gauge: true } : { reset: v.reset }), note: v.note }); }
		});
	}
}
