import Button from "sap/m/Button";
import MessageToast from "sap/m/MessageToast";
import type JSONModel from "sap/ui/model/json/JSONModel";
import type BaseController from "../controller/BaseController";
import { openRecord, type Field, type Option, type Values } from "../controller/RecordDialog";
import { toDecimal, toInput } from "../model/supplyFormatter";
import type { Repair } from "../model/repairTypes";
import { request } from "./Api";
import DeviceSearch, { searchDevices, takeCustomer, type Device } from "./DeviceSearch";
import { block } from "./formBlocks";
import linesEditor, { type LineField } from "./LinesEditor";
import { etag, NONE } from "./SupplyDialogs";

const O = "/odata/v4", R = "/api/v1";
type Rows = { value: Record<string, string | null>[] };
const orNull = (v: unknown) => (v === "" || v === undefined ? null : v);
const amount = (v: unknown) => (v ? toDecimal(v) : null);

/** Ticket zur Annahme: nach Einstellung der Werkstatt, immer oder nie */
export const TICKET = ["auto", "yes", "no"] as const;
export const openTicket = (v: unknown) => (v === "auto" ? "auto" : v === "yes");

export interface IntakePreset { partnerId?: string; ciId?: string; taskId?: string }

/** Annahme und Bearbeitung einer Reparatur; auch vom Ticket und vom Gerät aus. */
export default class RepairDialogs {
	private readonly owner: BaseController;
	constructor(owner: BaseController) { this.owner = owner; }

	private text(key: string) { return this.owner.text(key); }
	private may(permission: string) { return this.owner.session().permissions.includes(permission); }
	private options(prefix: string, keys: string[]): Option[] { return keys.map((key) => ({ key, text: this.text(prefix + key) })); }
	private async pick(path: string, name: (row: Record<string, string | null>) => string): Promise<Option[]> { return [NONE, ...(await request<Rows>("GET", `${O}/${path}`)).value.map((r) => ({ key: r.ID!, text: name(r) }))]; }
	/** Geräte, Ansprechpartner, Standorte und Verträge des Kunden */
	private async partner(id: string): Promise<Record<string, Option[]>> {
		if (!id) return { ciId: [NONE], contactId: [NONE], siteId: [NONE], contractId: [NONE] };
		const own = encodeURIComponent(`PartnerID eq ${id}`);
		const [ciId, contactId, siteId, contractId] = await Promise.all([
			this.may("ci.read") ? this.pick(`ConfigurationItems?$select=ID,Name,SerialNumber&$filter=${encodeURIComponent(`PartnerID eq ${id} and (Present eq true or Managed eq false)`)}&$orderby=Name&$top=500`, (r) => [r.Name, r.SerialNumber].filter(Boolean).join(" · ")) : [NONE],
			this.pick(`BusinessPartners(${id})/Contacts?$select=ID,FirstName,LastName`, (r) => [r.FirstName, r.LastName].filter(Boolean).join(" ")), this.pick(`BusinessPartners(${id})/Sites?$select=ID,Name,City`, (r) => [r.Name, r.City].filter(Boolean).join(", ")),
			this.may("contract.read") ? this.pick(`Contracts?$select=ID,Number,Title&$filter=${own}`, (r) => `${r.Number} · ${r.Title}`) : [NONE]
		]);
		return { ciId, contactId, siteId, contractId };
	}
	people() { return this.pick("Agents?$select=ID,DisplayName&$filter=Active%20eq%20true", (r) => r.DisplayName!); }
	faults() { return this.pick("RepairFaultCodes?$filter=Active%20eq%20true", (r) => `${r.Code} · ${r.Name}`); }

	private intakeFields(isNew: boolean, find?: (model: JSONModel) => Promise<void>): Field[] {
		const billing = (kind: string) => "${r>/billing} === '" + kind + "'";
		return [
			{ name: "hint", label: "rep.note", type: "strip" },
			...block("mb.customerDevice", [
				{ name: "partnerId", label: "customer", type: "partner", required: true, visible: "!!${r>/free}" }, { name: "ciId", label: "rep.device", type: "select", visible: "!!${r>/deviceFree}", ...(find && DeviceSearch.possible(this.owner) ? { button: { text: "dvs.open", icon: "sap-icon://search", press: find } } : {}) },
				{ name: "deviceName", label: "rep.deviceName", required: true }, { name: "manufacturer", label: "manufacturer", maxLength: 100 }, { name: "model", label: "assetModel", maxLength: 100 }, { name: "serialNumber", label: "serialNumber", maxLength: 100 },
				{ name: "serialMissingReason", label: "rep.serialMissing", maxLength: 300, visible: "!${r>/serialNumber}" }, { name: "contactId", label: "contact", type: "select" }, { name: "siteId", label: "site", type: "select" }, { name: "ownerName", label: "rep.ownerName", hint: "rep.ownerHint" }
			]),
			...block("mb.faultState", [
				{ name: "symptom", label: "rep.symptom", type: "area", required: true, maxLength: 5000 }, { name: "condition", label: "rep.condition", type: "area", maxLength: 5000 }, { name: "accessories", label: "rep.accessories", maxLength: 2000 }, { name: "budgetLimit", label: "rep.budgetLimit", type: "number", hint: "rep.budgetHint" },
				{ name: "backupDuty", label: "rep.backupDuty", type: "select", options: [NONE, ...this.options("rep.backup.", ["customer", "provider", "not_needed"])] },
				{ name: "accessDuty", label: "rep.accessDuty", type: "select", options: [NONE, ...this.options("rep.access.", ["not_needed", "customer_present", "on_request", "vault"])] }, { name: "vaultReference", label: "rep.vaultReference", maxLength: 300, hint: "rep.vaultHint", visible: "${r>/accessDuty} === 'vault'" }
			]),
			...block("rep.refs", (["customerOrderNo", "customerUser", "customerCostCenter"] as const).map((k): Field => ({ name: k, label: `rep.${k}`, maxLength: 100 }))),
			...block("mb.schedule", [
				{ name: "promisedOn", label: "rep.promisedOn", type: "date" }, { name: "desiredOn", label: "rep.desiredOn", type: "date" }, { name: "assigneeId", label: "rep.assignee", type: "select" }, { name: "priority", label: "priority", type: "select", options: this.options("priority.", ["1", "2", "3", "4"]) },
				{ name: "storagePlace", label: "rep.storagePlace", maxLength: 100 }, ...(isNew ? [...(this.may("ticket.create") ? [{ name: "openTicket", label: "order.ticket", type: "select", hint: "fd.ticketHint", visible: "!!${r>/ticketFree}", options: TICKET.map((key) => ({ key, text: this.text(`rep.openTicket.${key}`) })) } satisfies Field] : []), { name: "receive", label: "rep.receiveNow", type: "check", hint: "rep.receiveHint" } satisfies Field] : [])
			]),
			...block("mb.billing", [
				{ name: "billing", label: "rep.billingLabel", type: "select", options: this.options("rep.billing.", ["effort", "flat", "warranty", "contract", "goodwill"]) }, { name: "contractId", label: "rep.contract", type: "select", visible: billing("contract") }, { name: "flatPrice", label: "rep.flatPrice", type: "number", required: true, visible: billing("flat") },
				{ name: "billingReason", label: "rep.billingReason", required: true, visible: billing("goodwill") },
				...(isNew ? [] : [{ name: "estimateBilling", label: "rep.estBilling", type: "select", visible: billing("effort"), hint: "rep.estBillingHint", options: [{ key: "", text: this.text("rep.estBilling.default") }, ...this.options("rep.estBilling.", ["agreed", "agreed_plus", "effort"])] } satisfies Field]),
				...(isNew ? [] : [{ name: "diagnosisFee", label: "rep.diagnosisFee", type: "number" } satisfies Field, { name: "feeCredited", label: "rep.feeCredited", type: "check", hint: "rep.feeCreditedHint" } satisfies Field]),
				{ name: "internalNote", label: "rep.internalNote", type: "area", maxLength: 5000 }
			])
		];
	}
	private body(v: Values): Values {
		const texts = ["deviceName", "manufacturer", "model", "serialNumber", "serialMissingReason", "ownerName", "symptom", "accessories", "condition", "vaultReference", "internalNote", "storagePlace", "customerOrderNo", "customerUser", "customerCostCenter", "billing", "billingReason"];
		const refs = ["siteId", "contactId", "contractId", "assigneeId", "desiredOn", "promisedOn", "backupDuty", "accessDuty"];
		return { ...Object.fromEntries(texts.map((k) => [k, v[k] ?? ""])), ...Object.fromEntries(refs.map((k) => [k, orNull(v[k])])), priority: Number(v.priority), flatPrice: v.billing === "flat" ? amount(v.flatPrice) : null, budgetLimit: amount(v.budgetLimit) };
	}
	/** Legt eine Reparatur an und liefert ihre Kennung */
	async create(preset: IntakePreset = {}): Promise<string | undefined> {
		let id = "", options: Record<string, Option[]> = {}, data: Values = {};
		const takeDevice = async (ciId: string) => {
			const ci = await request<Record<string, string | null>>("GET", `${O}/ConfigurationItems(${ciId})?$select=Name,Manufacturer,Model,SerialNumber,SiteID,ContactID,PartnerID`);
			return { deviceName: ci.Name, manufacturer: ci.Manufacturer, model: ci.Model, serialNumber: ci.SerialNumber, siteId: ci.SiteID ?? "", contactId: ci.ContactID ?? "", partnerId: ci.PartnerID! };
		};
		const fill = (model: JSONModel, values: Values) => { for (const [k, v] of Object.entries(values)) if (k !== "partnerId") model.setProperty(`/${k}`, v ?? ""); };
		const loadPartner = async (model: JSONModel) => { for (const [k, list] of Object.entries(await this.partner(model.getProperty("/partnerId") as string))) { model.setProperty(`/${k}`, ""); model.setProperty(`/options/${k}`, list); } };
		const find = async (model: JSONModel) => {
			const [d] = await searchDevices(this.owner, { partnerId: model.getProperty("/partnerId") as string, partnerName: model.getProperty("/partnerName") as string, fixed: !model.getProperty("/free") });
			if (!d) return;
			if (takeCustomer(model, "partnerId", d)) await loadPartner(model);
			model.setProperty("/ciId", d.ID);
			fill(model, await takeDevice(d.ID));
		};
		const loaded = await this.owner.run(async () => {
			let found: Values = {}, partnerId = preset.partnerId ?? "";
			if (preset.ciId) { found = await takeDevice(preset.ciId); partnerId = found.partnerId as string; }
			if (preset.taskId) { const t = await request<{ PartnerID: string; Description?: string; Title: string }>("GET", `${O}/Tickets(${preset.taskId})?$select=PartnerID,Title`); partnerId = t.PartnerID; found = { symptom: t.Title }; }
			const [lists, assigneeId] = await Promise.all([this.partner(partnerId), this.people()]);
			options = { ...lists, assigneeId };
			data = {
				partnerId, partnerName: "", ciId: preset.ciId ?? "", contactId: "", siteId: "", contractId: "", deviceName: "", manufacturer: "", model: "", serialNumber: "", serialMissingReason: "", ownerName: "", symptom: "", condition: "", accessories: "", backupDuty: "", accessDuty: "", vaultReference: "", priority: "3",
				assigneeId: "", storagePlace: "", customerOrderNo: "", customerUser: "", customerCostCenter: "", desiredOn: "", promisedOn: "", billing: "effort", flatPrice: "", billingReason: "", budgetLimit: "", internalNote: "", receive: true, hint: `${this.text("rep.whatIs")} ${this.text("rep.noSecrets")}`, ...found, free: !partnerId, deviceFree: !preset.ciId, ticketFree: !preset.taskId, openTicket: "auto"
			};
		});
		if (!loaded) return undefined;
		const saved = await openRecord(this.owner, {
			title: this.text("rep.create"), saveText: this.text("create"), wide: true, fields: this.intakeFields(true, find), data: { ...data, options },
			changed: async (name, model: JSONModel) => {
				if (name === "partnerId") await loadPartner(model);
				else if (name === "ciId" && model.getProperty("/ciId")) fill(model, await takeDevice(model.getProperty("/ciId") as string));
			},
			save: async (v) => { id = (await request<{ id: string }>("POST", `${R}/repairs`, { partnerId: v.partnerId, ciId: orNull(v.ciId), ...(preset.taskId ? { taskId: preset.taskId } : { openTicket: openTicket(v.openTicket) }), ...this.body(v), receive: v.receive })).id; }
		});
		return saved ? id : undefined;
	}
	/** Nimmt mehrere Geräte eines Kunden auf einmal an und liefert die Kennungen */
	async createMany(): Promise<string[]> {
		const blank = { ciId: "", deviceName: "", manufacturer: "", model: "", serialNumber: "", serialMissingReason: "", symptom: "", accessories: "", condition: "" };
		let last: Values = blank, ids: string[] = [];
		const fields: LineField[] = [
			{ name: "deviceName", label: "rep.deviceName", required: true }, { name: "manufacturer", label: "manufacturer", maxLength: 100 }, { name: "model", label: "assetModel", maxLength: 100 }, { name: "serialNumber", label: "serialNumber", maxLength: 100 },
			{ name: "serialMissingReason", label: "rep.serialMissing", maxLength: 300, visible: "!${r>serialNumber}" }, { name: "symptom", label: "rep.symptom", required: true, wide: true, maxLength: 5000 }, { name: "accessories", label: "rep.accessories", maxLength: 2000 }, { name: "condition", label: "rep.condition", maxLength: 5000 }
		];
		const addDevices = async (model: JSONModel) => {
			const partnerId = model.getProperty("/partnerId") as string, found = await searchDevices(this.owner, { partnerId, partnerName: model.getProperty("/partnerName") as string, multiple: true }), [first] = found;
			if (!first) return;
			const rows = (model.getProperty("/items") as Values[]).filter((x) => x.deviceName || x.symptom), known = new Set(rows.map((x) => x.ciId)), own = found.filter((d) => d.PartnerID === first.PartnerID);
			// Alle Geräte einer Annahme gehören einem Kunden
			if (takeCustomer(model, "partnerId", first)) for (const x of rows) x.ciId = "";
			if (own.length < found.length) MessageToast.show(this.owner.text("dvs.oneCustomer", [first.Partner.Name]), { duration: 6000 });
			const line = (d: Device): Values => ({ ...blank, ciId: d.ID, deviceName: d.Name, manufacturer: d.Manufacturer, model: d.Model, serialNumber: d.SerialNumber });
			model.setProperty("/items", [...rows, ...own.filter((d) => !known.has(d.ID)).map(line)]);
		};
		await openRecord(this.owner, {
			title: this.text("rep.batch"), saveText: this.text("rep.batch.save"), wide: true,
			data: { partnerId: "", partnerName: "", deviceType: "workstation", managed: false, backupDuty: "", accessDuty: "", storagePlace: "", promisedOn: "", openTicket: "auto", receive: true, items: [{ ...blank }], hint: this.text("rep.batch.hint") },
			fields: [
				{ name: "hint", label: "rep.note", type: "strip", hint: "info" },
				...block("mb.customerSchedule", [{ name: "partnerId", label: "customer", type: "partner", required: true }, { name: "promisedOn", label: "rep.promisedOn", type: "date" }, { name: "storagePlace", label: "rep.storagePlace", maxLength: 100 }]),
				...block("mb.forAll", [{ name: "deviceType", label: "assetType", type: "select", options: this.options("ciType.", ["workstation", "mobile", "printer", "network", "server", "other"]) }, { name: "backupDuty", label: "rep.backupDuty", type: "select", options: [NONE, ...this.options("rep.backup.", ["customer", "provider", "not_needed"])] }, { name: "accessDuty", label: "rep.accessDuty", type: "select", options: [NONE, ...this.options("rep.access.", ["not_needed", "customer_present", "on_request"])] }]),
				...block("mb.then", [...(this.may("ticket.create") ? [{ name: "openTicket", label: "order.ticket", type: "select", hint: "rep.batch.ticket", options: TICKET.map((key) => ({ key, text: this.text(`rep.openTicket.${key}`) })) } satisfies Field] : []), { name: "receive", label: "rep.receiveNow", type: "check", hint: "rep.receiveHint" }])
			],
			// Gleiche Geräte stehen oft nebeneinander: die nächste Zeile übernimmt alles bis auf Seriennummer und Fehler
			extra: [...(DeviceSearch.possible(this.owner) ? [new Button({ text: this.text("dvs.openMany"), icon: "sap-icon://search", ariaHasPopup: "Dialog", press: (event) => void addDevices((event.getSource() as Button).getModel("r") as JSONModel) }).addStyleClass("sapUiSmallMarginBeginEnd")] : []), linesEditor(this.owner, { path: "items", title: "rep.batch.devices", heading: "{r>deviceName}", fields, removable: true, changed: (_name, line) => { last = line; }, add: { text: this.text("rep.batch.add"), line: () => ({ ...last, ciId: "", serialNumber: "", symptom: "" }) } })],
			// Gehört die Annahme einem anderen Kunden, stimmen die Akten der Geräte nicht mehr. Gleiche Zeilen ändern statt ersetzen: Sonst baut die nächste Eingabe die Zeilen neu auf und verschluckt, was gerade getippt wird
			changed: (name, model) => { if (name === "partnerId") for (const x of model.getProperty("/items") as Values[]) x.ciId = ""; },
			save: async (v) => {
				const { value } = await request<{ value: { id: string }[] }>("POST", `${R}/repairs/batch`, {
					partnerId: v.partnerId, deviceType: v.deviceType, storagePlace: v.storagePlace, openTicket: openTicket(v.openTicket), receive: v.receive, ...Object.fromEntries(["backupDuty", "accessDuty", "promisedOn"].map((k) => [k, orNull(v[k])])),
					items: (v.items as Values[]).map((x) => ({ ...Object.fromEntries(Object.keys(blank).map((k) => [k, x[k] ?? ""])), ciId: orNull(x.ciId) }))
				});
				ids = value.map((x) => x.id);
			}
		});
		return ids;
	}
	async edit(o: Repair): Promise<boolean> {
		let options: Record<string, Option[]> = {};
		if (!(await this.owner.run(async () => { const [lists, assigneeId] = await Promise.all([this.partner(o.partnerId), this.people()]); options = { ...lists, assigneeId }; }))) return false;
		const blank = Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v ?? ""]));
		return openRecord(this.owner, {
			title: `${this.text("edit")}: ${o.number}`, wide: true, fields: this.intakeFields(false),
			data: { ...blank, options, hint: this.text("rep.noSecrets"), free: false, deviceFree: o.status === "registered", priority: String(o.priority), flatPrice: toInput(o.flatPrice, 2), budgetLimit: toInput(o.budgetLimit, 2), diagnosisFee: toInput(o.diagnosisFee, 2) },
			save: (v) => request("PATCH", `${R}/repairs/${o.id}`, { ...this.body(v), ...(o.status === "registered" ? { ciId: orNull(v.ciId) } : {}), diagnosisFee: toDecimal(v.diagnosisFee) || "0", feeCredited: v.feeCredited }, etag(o.version))
		});
	}
}
