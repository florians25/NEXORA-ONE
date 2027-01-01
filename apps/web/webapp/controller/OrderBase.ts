import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type UIComponent from "sap/ui/core/UIComponent";
import type JSONModel from "sap/ui/model/json/JSONModel";
import orderFormatter from "../model/orderFormatter";
import type { Order, TimeEntry, TimeSegment } from "../model/orderTypes";
import { ApiError, request } from "../service/Api";
import { bookingTargets, targetOf, type BookingTarget } from "../service/bookingTargets";
import { stopWork } from "../service/stopWork";
import DeviceSearch, { searchDevices, takeCustomer } from "../service/DeviceSearch";
import Timer, { newId, type TimerTarget } from "../service/Timer";
import BaseController from "./BaseController";
import { openRecord, toInstant, toLocal, type Option, type Values } from "./RecordDialog";

export const O = "/odata/v4";
export const R = "/api/v1";
export type List<T = Record<string, unknown>> = { value: T[] };
const NONE: Option = { key: "", text: "–" };
const TYPES = ["onsite", "remote", "installation", "maintenance", "project"];

export interface PlanInput { orderId: string; orderTitle: string; appointmentId?: string; etag?: string; startsAt: Date; endsAt: Date; technicianIds: string[]; note?: string; overrideReason?: string }
interface Conflict { name: string; code: string; detail: string }

/**
 * Gemeinsame Dialoge für Aufträge, Termine und Zeiten.
 * @namespace nexora.web.controller
 */
export default abstract class OrderBase extends BaseController {
	of = orderFormatter;

	protected may(permission: string) { return this.session().permissions.includes(permission); }
	protected timer() { return Timer.of(this.getOwnerComponent() as UIComponent); }
	/** Ersetzt einzelne Werte. JSONModel.setData(…, true) würde Listen indexweise verschmelzen und alte Zeilen stehen lassen. */
	protected patchModel(name: string, values: object) { const model = this.json(name); model.setData({ ...model.getData(), ...values }); }
	protected options(prefix: string, keys: string[]): Option[] { return keys.map((key) => ({ key, text: this.text(prefix + key) })); }
	protected toast() { MessageToast.show(this.text("saved")); }
	protected async pickList(set: string, name = "Name", filter = "Active eq true"): Promise<Option[]> {
		const { value } = await request<List>("GET", `${O}/${set}?$select=ID,${name}&$filter=${encodeURIComponent(filter)}`);
		return value.map((x) => ({ key: x.ID as string, text: x[name] as string }));
	}
	/** Startet oder wechselt den Timer und meldet Fehler. */
	protected track(target: TimerTarget): Promise<boolean> {
		return this.run(async () => { await this.timer().start(target); MessageToast.show(this.text("timer.started")); });
	}

	onStopWork() { void stopWork(this); }

	// ── Auftrag ──
	/** Liefert die ID des gesicherten Auftrags */
	async editOrder(order?: Order, preset: { PartnerID?: string; TicketID?: string } = {}): Promise<string | undefined> {
		let id = order?.ID;
		let data: Values = {};
		let lists = { SiteID: [NONE], ContactID: [NONE], LeadID: [NONE], ciIds: [] as Option[], qualifications: [] as Option[], template: [NONE] };
		const partnerLists = async (partner: string) => {
			if (!partner) return { SiteID: [NONE], ContactID: [NONE], ciIds: [] };
			const [sites, contacts, devices] = await Promise.all([
				request<List>("GET", `${O}/BusinessPartners(${partner})/Sites?$select=ID,Name,City`), request<List>("GET", `${O}/BusinessPartners(${partner})/Contacts?$select=ID,FirstName,LastName`),
				!order && DeviceSearch.possible(this) ? this.pickList("ConfigurationItems", "Name", `PartnerID eq ${partner} and Present eq true`) : []
			]);
			return {
				SiteID: [NONE, ...sites.value.map((s) => ({ key: s.ID as string, text: [s.Name, s.City].filter(Boolean).join(", ") }))],
				ContactID: [NONE, ...contacts.value.map((c) => ({ key: c.ID as string, text: [c.FirstName, c.LastName].filter(Boolean).join(" ") }))], ciIds: devices
			};
		};
		const loadPartner = async (model: JSONModel) => {
			const own = await partnerLists(model.getProperty("/PartnerID") as string);
			for (const k of ["SiteID", "ContactID"] as const) { model.setProperty(`/${k}`, ""); model.setProperty(`/options/${k}`, own[k]); }
			model.setProperty("/ciIds", []);
			model.setProperty("/options/ciIds", own.ciIds);
		};
		const find = async (model: JSONModel) => {
			const found = await searchDevices(this, { partnerId: model.getProperty("/PartnerID") as string, partnerName: model.getProperty("/partnerName") as string, multiple: true }), [first] = found;
			if (!first) return;
			const own = found.filter((d) => d.PartnerID === first.PartnerID);
			if (own.length < found.length) MessageToast.show(this.text("dvs.oneCustomer", [first.Partner.Name]), { duration: 6000 });
			if (takeCustomer(model, "PartnerID", first)) await loadPartner(model);
			const known = model.getProperty("/options/ciIds") as Option[];
			model.setProperty("/options/ciIds", [...known, ...own.filter((d) => !known.some((x) => x.key === d.ID)).map((d) => ({ key: d.ID, text: d.Name }))]);
			model.setProperty("/ciIds", [...new Set([...(model.getProperty("/ciIds") as string[]), ...own.map((d) => d.ID)])]);
			if (!model.getProperty("/SiteID") && first.SiteID) model.setProperty("/SiteID", first.SiteID);
		};
		const loaded = await this.run(async () => {
			let partnerId = order?.PartnerID ?? preset.PartnerID ?? "", partnerName = order?.Partner?.Name ?? "", title = order?.Title ?? "", site = order?.SiteID ?? "", contact = order?.ContactID ?? "";
			if (preset.TicketID) {
				const ticket = await request<{ PartnerID: string; Title: string; SiteID: string | null; ContactID?: string | null; Partner: { Name: string } }>("GET", `${O}/Tickets(${preset.TicketID})?$expand=Partner($select=Name)`);
				[partnerId, partnerName, title, site, contact] = [ticket.PartnerID, ticket.Partner.Name, ticket.Title, ticket.SiteID ?? "", ticket.ContactID ?? ""];
			} else if (preset.PartnerID) partnerName = (await request<{ Name: string }>("GET", `${O}/BusinessPartners(${partnerId})?$select=Name`)).Name;
			const [own, agents, skills, templates] = await Promise.all([partnerLists(partnerId), this.pickList("Agents", "DisplayName"), this.pickList("Qualifications"), order ? [] : this.pickList("ChecklistTemplates")]);
			lists = { ...own, LeadID: [NONE, ...agents], qualifications: skills, template: [NONE, ...templates] };
			data = {
				hint: this.text("order.whatIs"), PartnerID: partnerId, partnerName, Title: title, Type: order?.Type ?? "onsite", Description: order?.Description ?? "", SiteID: site, ContactID: contact, Priority: String(order?.Priority ?? 3), LeadID: order?.LeadID ?? "",
				PlannedMinutes: String(order?.PlannedMinutes ?? 60), DueOn: order?.DueOn ?? "", InternalNote: order?.InternalNote ?? "", CustomerOrderNo: order?.CustomerOrderNo ?? "", CustomerUser: order?.CustomerUser ?? "", CustomerCostCenter: order?.CustomerCostCenter ?? "", qualifications: order?.Qualifications?.map((q) => q.QualificationID) ?? [], template: "", ciIds: [], isNew: !order, free: !order && !preset.TicketID
			};
		});
		if (!loaded) return undefined;
		const saved = await openRecord(this, {
			title: this.text(order ? "order.edit" : "order.create"), data, saveText: this.text(order ? "save" : "create"),
			fields: [
				{ name: "hint", label: "rep.note", type: "strip", hint: "info", visible: "!!${r>/isNew}" },
				{ name: "Title", label: "order.title", required: true, group: "ma.g.what" },
				{ name: "PartnerID", label: "customer", type: "partner", required: true, visible: "!!${r>/free}" },
				...(!order && !preset.TicketID && DeviceSearch.possible(this) ? [{ name: "ciIds", label: "rep.batch.devices", type: "multi" as const, options: lists.ciIds, button: { text: "dvs.openMany", icon: "sap-icon://search", press: find } }] : []),
				{ name: "Type", label: "order.type", type: "select", options: this.options("order.type.", TYPES) },
				{ name: "Description", label: "order.description", type: "area", maxLength: 10000, hint: "order.descriptionHint" },
				{ name: "template", label: "order.template", type: "select", options: lists.template, visible: "!!${r>/isNew}" },
				{ name: "DueOn", label: "order.dueOn", type: "date", group: "ma.g.when" },
				{ name: "Priority", label: "priority", type: "select", options: this.options("priority.", ["1", "2", "3", "4"]) },
				{ name: "PlannedMinutes", label: "order.plannedMinutes", type: "number", required: true },
				{ name: "SiteID", label: "site", type: "select", options: lists.SiteID, group: "order.place" },
				{ name: "ContactID", label: "contact", type: "select", options: lists.ContactID },
				{ name: "CustomerOrderNo", label: "rep.customerOrderNo", maxLength: 100, group: "rep.refs" }, { name: "CustomerUser", label: "rep.customerUser", maxLength: 100 }, { name: "CustomerCostCenter", label: "rep.customerCostCenter", maxLength: 100 },
				{ name: "LeadID", label: "order.lead", type: "select", options: lists.LeadID, group: "ma.g.who" },
				{ name: "qualifications", label: "order.qualifications", type: "multi", options: lists.qualifications },
				{ name: "InternalNote", label: "order.internalNote", type: "area", maxLength: 5000, hint: "order.internalNoteHint" }
			],
			changed: async (name: string, model: JSONModel) => {
				if (name === "PartnerID") await loadPartner(model);
			},
			save: async (v) => {
				const wanted = v.qualifications as string[];
				const body = {
					Title: v.Title, Type: v.Type, Description: v.Description, SiteID: v.SiteID || null, ContactID: v.ContactID || null, Priority: Number(v.Priority), LeadID: v.LeadID || null,
					PlannedMinutes: Number.parseInt(v.PlannedMinutes as string, 10) || 0, DueOn: v.DueOn || null, InternalNote: v.InternalNote, CustomerOrderNo: v.CustomerOrderNo, CustomerUser: v.CustomerUser, CustomerCostCenter: v.CustomerCostCenter
				};
				if (order) {
					await request("PATCH", `${O}/ServiceOrders(${order.ID})`, body, { "If-Match": order["@odata.etag"]! });
					const had = order.Qualifications ?? [];
					for (const q of had.filter((x) => !wanted.includes(x.QualificationID))) await request("DELETE", `${O}/ServiceOrderQualifications(${q.ID})`, undefined, { "If-Match": q["@odata.etag"]! });
					for (const q of wanted.filter((x) => !had.some((h) => h.QualificationID === x))) await request("POST", `${O}/ServiceOrderQualifications`, { OrderID: order.ID, QualificationID: q });
				} else {
					id = (await request<{ ID: string }>("POST", `${O}/ServiceOrders`, {
						...body, ...(v.PartnerID ? { PartnerID: v.PartnerID } : {}), ...(preset.TicketID ? { TicketID: preset.TicketID } : {}), Qualifications: wanted.map((QualificationID) => ({ QualificationID })), ...((v.ciIds as string[]).length ? { Assets: (v.ciIds as string[]).map((CiID) => ({ CiID })) } : {})
					})).ID;
					if (v.template) await request("POST", `${R}/service-orders/${id}/checklist`, { templateId: v.template });
				}
			}
		});
		if (saved) this.toast();
		return saved ? id : undefined;
	}

	// ── Termin ──
	private conflictText = (c: Conflict) => `${c.name}: ${this.text(`appt.conflict.${c.code}`)} (${/^\d{4}-\d\d-\d\d/.test(c.detail) ? c.detail.split(" – ").map((d) => [orderFormatter.day(d.slice(0, 10)), d.slice(11)].filter(Boolean).join(", ")).join(" – ") : c.detail})`;
	protected planBody(p: PlanInput) {
		return { startsAt: p.startsAt.toISOString(), endsAt: p.endsAt.toISOString(), technicianIds: p.technicianIds, ...(p.note === undefined ? {} : { note: p.note }), ...(p.overrideReason ? { overrideReason: p.overrideReason } : {}) };
	}
	protected async conflicts(p: PlanInput): Promise<string[]> {
		if (!p.technicianIds.length || !(p.endsAt > p.startsAt)) return [];
		const { value } = await request<{ value: Conflict[] }>("POST", `${R}/appointments/check`, { ...this.planBody(p), orderId: p.orderId, ...(p.appointmentId ? { appointmentId: p.appointmentId } : {}) });
		return value.map(this.conflictText);
	}
	protected writePlan(p: PlanInput) {
		return p.appointmentId
			? request("PUT", `${R}/appointments/${p.appointmentId}`, this.planBody(p), { "If-Match": p.etag! })
			: request("POST", `${R}/service-orders/${p.orderId}/appointments`, this.planBody(p));
	}
	/** Planen und Verschieben ohne Maus; gleichwertig zum Ziehen auf der Tafel. */
	protected async planDialog(p: PlanInput): Promise<boolean> {
		let people: Option[] = [], hints: string[] = [];
		const ready = await this.run(async () => {
			// Dieselbe Personenliste wie auf der Tafel: nur wer eingeteilt werden kann
			people = (await request<{ technicians: { id: string; name: string }[] }>("GET", `${R}/dispatch?from=${toLocal(p.startsAt).slice(0, 10)}&days=1`)).technicians.map((t) => ({ key: t.id, text: t.name }));
			hints = await this.conflicts(p);
		});
		if (!ready) return false;
		let checks = 0;
		let length = p.endsAt.getTime() - p.startsAt.getTime();
		const read = (v: Values): PlanInput => ({ ...p, startsAt: new Date(v.startsAt as string), endsAt: new Date(v.endsAt as string), technicianIds: v.technicianIds as string[], note: v.note as string, overrideReason: v.overrideReason as string });
		const saved = await openRecord(this, {
			title: `${this.text(p.appointmentId ? "appt.move" : "appt.plan")}: ${p.orderTitle}`,
			data: { startsAt: toLocal(p.startsAt), endsAt: toLocal(p.endsAt), technicianIds: p.technicianIds, note: p.note ?? "", overrideReason: p.overrideReason ?? "", conflicts: hints.join("\n") },
			fields: [
				{ name: "startsAt", label: "appt.start", type: "datetime", required: true },
				{ name: "endsAt", label: "appt.end", type: "datetime", required: true },
				{ name: "technicianIds", label: "appt.technicians", type: "multi", required: true, options: people },
				{ name: "note", label: "appt.note", type: "area" },
				{ name: "conflicts", label: "appt.conflicts", type: "strip", visible: "!!${r>/conflicts}" },
				{ name: "overrideReason", label: "appt.overrideReason", type: "area", required: true, visible: "!!${r>/conflicts}", hint: "appt.overrideHint" }
			],
			changed: async (name, model) => {
				if (!["startsAt", "endsAt", "technicianIds"].includes(name)) return;
				const start = new Date(model.getProperty("/startsAt") as string);
				if (name === "startsAt" && !Number.isNaN(start.getTime())) model.setProperty("/endsAt", toLocal(start.getTime() + length));
				const now = read(model.getData() as Values);
				if (now.endsAt > now.startsAt) length = now.endsAt.getTime() - now.startsAt.getTime();
				const turn = ++checks;
				const found = await this.conflicts(now);
				if (turn === checks) model.setProperty("/conflicts", found.join("\n")); // nur die Antwort zur letzten Eingabe zählt
			},
			save: async (v, model) => {
				const now = read(v);
				const missing = [!toInstant(v.startsAt) && "startsAt", (!toInstant(v.endsAt) || now.endsAt <= now.startsAt) && "endsAt", !now.technicianIds.length && "technicianIds"].filter(Boolean) as string[];
				if (missing.length) throw new ApiError(422, "VALIDATION", this.text("order.checkInput"), missing.map((target) => ({ code: "REQUIRED", target, message: this.text("order.required") })));
				try { await this.writePlan(now); }
				catch (e) {
					if (!(e instanceof ApiError && e.code === "APPOINTMENT_CONFLICT")) throw e;
					// Auch erst jetzt entstandene Konflikte zeigen und die Begründung am Feld verlangen
					model.setProperty("/conflicts", (await this.conflicts(now)).join("\n") || e.message);
					throw new ApiError(409, e.code, e.message, [{ code: "REQUIRED", target: "overrideReason", message: e.message }]);
				}
			}
		});
		if (saved) this.toast();
		return saved;
	}
	protected async cancelAppointment(id: string, etag: string): Promise<boolean> {
		return openRecord(this, {
			title: this.text("appt.cancel"), saveText: this.text("appt.cancel"), data: { reason: "" }, fields: [{ name: "reason", label: "appt.cancelReason", type: "area", required: true, hint: "appt.cancelHint" }],
			save: (v) => request("POST", `${R}/appointments/${id}/cancel`, v, { "If-Match": etag })
		});
	}

	// ── Zeiten ──
	/** Zeit nachtragen */
	protected async addTime(preset: { orderId?: string; taskId?: string; projectId?: string; projectItemId?: string; customer?: boolean; label: string }): Promise<boolean> {
		let activities: Option[] = [], activityTypeId = "", targets: BookingTarget[] = [];
		const customer = preset.customer ?? !!(preset.orderId || preset.taskId), fixed = !!(preset.orderId || preset.taskId || preset.projectId);
		if (!(await this.run(async () => {
			if (!fixed) targets = await bookingTargets((key) => this.text(key));
			activities = (await this.timer().activities()).map((a) => ({ key: a.ID, text: a.Name }));
			activityTypeId = await this.timer().defaultActivity(customer);
		}))) return false;
		const id = newId();
		const now = Math.floor(Date.now() / 900_000) * 900_000;
		const saved = await openRecord(this, {
			title: `${this.text("time.add")}: ${preset.label}`, data: { kind: "work", startedAt: toLocal(now - 3_600_000), endedAt: toLocal(now), activityTypeId, description: "", internalNote: "", billable: customer, customer, target: "" },
			fields: [
				...(fixed ? [] : [{ name: "target", label: "time.target", type: "select" as const, options: [{ key: "", text: this.text("time.internal") }, ...targets] }]),
				{ name: "kind", label: "time.kind", type: "select", options: this.options("time.kind.", ["work", "travel", "break"]) },
				{ name: "startedAt", label: "time.start", type: "datetime", required: true }, { name: "endedAt", label: "time.end", type: "datetime", required: true },
				{ name: "activityTypeId", label: "time.activity", type: "select", options: activities }, { name: "description", label: "time.description", type: "area" },
				{ name: "internalNote", label: "time.internalNote", type: "area" }, { name: "billable", label: "time.billable", type: "check", visible: "!!${r>/customer}" }
			],
			changed: (name, model) => {
				if (name !== "target") return;
				const known = !!targets.find((t) => t.key === model.getProperty("/target"))?.customer;
				model.setProperty("/customer", known);
				model.setProperty("/billable", known);
			},
			save: (v) => request("POST", `${R}/time-entries`, {
				id, ...(preset.orderId ? { orderId: preset.orderId } : preset.taskId ? { taskId: preset.taskId } : preset.projectId ? { projectId: preset.projectId, ...(preset.projectItemId ? { projectItemId: preset.projectItemId } : {}) } : targetOf(v.target as string)),
				activityTypeId: v.activityTypeId, description: v.description, internalNote: v.internalNote, ...(v.customer ? { billable: v.billable } : {}),
				segments: [{ kind: v.kind, startedAt: toInstant(v.startedAt) ?? "", endedAt: toInstant(v.endedAt) ?? "" }]
			})
		});
		if (saved) this.toast();
		return saved;
	}
	protected async editTime(entry: TimeEntry): Promise<boolean> {
		let activities: Option[] = [], targets: BookingTarget[] = [];
		const movable = !entry.orderId && !entry.taskId && this.may("time.track"), target = entry.projectId ? `project:${entry.projectId}${entry.projectItemId ? `:${entry.projectItemId}` : ""}` : entry.costCenterId ? `center:${entry.costCenterId}` : "";
		if (!(await this.run(async () => {
			activities = (await this.timer().activities()).map((a) => ({ key: a.ID, text: a.Name }));
			if (movable) targets = await bookingTargets((key) => this.text(key));
		}))) return false;
		// Ein inzwischen beendetes Projekt bleibt als bisheriges Ziel sichtbar
		if (target && !targets.some((t) => t.key === target)) targets.push({ key: target, text: this.of.target.call(this as never, null, null, null, null, entry.projectNumber, entry.projectTitle, entry.projectItemName, entry.costCenterName), customer: !!entry.partner });
		const customer = !!(entry.orderId || entry.taskId || entry.partner);
		const saved = await openRecord(this, {
			title: this.text("time.edit"), data: { ...entry, customer, target },
			fields: [
				...(movable ? [{ name: "target", label: "time.target", type: "select" as const, options: [{ key: "", text: this.text("time.internal") }, ...targets] }] : []),
				{ name: "activityTypeId", label: "time.activity", type: "select", options: activities }, { name: "description", label: "time.description", type: "area" },
				{ name: "internalNote", label: "time.internalNote", type: "area" }, { name: "billable", label: "time.billable", type: "check", visible: "!!${r>/customer}" }
			],
			changed: (name, model) => { if (name === "target") model.setProperty("/customer", !!targets.find((t) => t.key === model.getProperty("/target"))?.customer); },
			save: (v) => request("PATCH", `${R}/time-entries/${entry.id}`, {
				activityTypeId: v.activityTypeId, description: v.description, internalNote: v.internalNote, ...(v.customer ? { billable: v.billable } : {}),
				...(v.target === target ? {} : { projectId: null, projectItemId: null, costCenterId: null, ...targetOf(v.target as string) })
			}, { "If-Match": `W/"${entry.version}"` })
		});
		if (saved) this.toast();
		return saved;
	}
	/** Das Original bleibt erhalten; gespeichert wird ein begründeter Folgeabschnitt. */
	protected async correctTime(entry: TimeEntry, segment: TimeSegment): Promise<boolean> {
		const post = (body: object) => request("POST", `${R}/time-entries/${entry.id}/corrections`, { segmentId: segment.id, ...body }, { "If-Match": `W/"${entry.version}"` });
		const saved = await openRecord(this, {
			title: this.text("time.correct"), data: { kind: segment.kind, startedAt: toLocal(segment.startedAt), endedAt: toLocal(segment.endedAt!), void: false, reason: "" },
			fields: [
				{ name: "void", label: "time.void", type: "check", hint: "time.voidHint" },
				{ name: "kind", label: "time.kind", type: "select", options: this.options("time.kind.", ["work", "travel", "break"]), visible: "!${r>/void}" },
				{ name: "startedAt", label: "time.start", type: "datetime", required: true, visible: "!${r>/void}" }, { name: "endedAt", label: "time.end", type: "datetime", required: true, visible: "!${r>/void}" },
				{ name: "reason", label: "time.reason", type: "area", required: true, hint: "time.reasonHint" }
			],
			// Unveränderte Angaben behalten die Sekunden des Originals
			save: (v) => post(v.void ? { void: true, reason: v.reason } : {
				kind: v.kind, reason: v.reason, ...(v.startedAt === toLocal(segment.startedAt) ? {} : { startedAt: toInstant(v.startedAt) ?? "" }), ...(v.endedAt === toLocal(segment.endedAt!) ? {} : { endedAt: toInstant(v.endedAt) ?? "" })
			})
		});
		if (saved) this.toast();
		return saved;
	}

	confirm(text: string, action: string): Promise<boolean> {
		return new Promise((resolve) => MessageBox.confirm(text, { actions: [action, MessageBox.Action.CANCEL], emphasizedAction: action, onClose: (a: string | null) => resolve(a === action) }));
	}
	protected open(url: string) { window.open(url, "_blank", "noopener"); }
}
