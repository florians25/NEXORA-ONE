import type { Button$PressEvent } from "sap/m/Button";
import Menu from "sap/m/Menu";
import MenuItem from "sap/m/MenuItem";
import type Control from "sap/ui/core/Control";
import type { Dependency, PlanItem, TaskCard } from "../model/projectTypes";
import projectFormatter from "../model/projectFormatter";
import { request } from "../service/Api";
import { berlinDay } from "../service/dates";
import type { ProjectRef } from "../service/bookingTargets";
import ContractBase, { etag, fromMinutes, NONE, O, R, read, toMinutes, type List } from "./ContractBase";
import { openRecord, type Option, type Values } from "./RecordDialog";

export { etag, NONE, O, R, read, type List };
export const integer = (value: unknown) => Number.parseInt(String(value), 10) || 0;
/** Stunden aus einem Eingabefeld als ganze Minuten */
export const minutes = (value: unknown) => integer(toMinutes(value));

interface Source { id: string; kind: string; number: string; title: string; partnerId: string; partner: string; timeItems: { id: string; name: string }[] }

/**
 * Gemeinsame Dialoge für Projekte, Aufgaben und Fortschritt.
 * @namespace nexora.web.controller
 */
export default abstract class ProjectBase extends ContractBase {
	pf = projectFormatter;

	protected openMenu(source: Control, entries: [text: string, action: () => void][]) {
		const menu = new Menu({ items: entries.map(([text, press]) => new MenuItem({ text, press })), closed: () => setTimeout(() => menu.destroy()) });
		this.getView()!.addDependent(menu);
		menu.openBy(source);
	}
	cardMenu(source: Control, columns: string[], pick: (to: string) => void) { this.openMenu(source, columns.map((to) => [this.text(`prj.item.${to}`), () => pick(to)])); }
	protected people(): Promise<Option[]> { return this.pickList("Agents", "DisplayName"); }
	protected centers(): Promise<Option[]> { return this.may("order.internal") ? this.pickList("CostCenters") : Promise.resolve([]); }

	/** Projekt anlegen: leer, aus einem Beleg oder nach dem Plan eines anderen Projekts. Liefert die Kennung. */
	protected async createProject(preset: { partnerId?: string; documentId?: string; copyFrom?: string; title?: string; template?: boolean } = {}): Promise<string | undefined> {
		let id: string | undefined, sources: Source[] = [], people: Option[] = [], centers: Option[] = [], plans: Option[] = [], partnerName = "";
		if (!(await this.run(async () => {
			const [docs, agents, cost, all, partner] = await Promise.all([
				this.may("sales.read") ? request<List<Source>>("GET", `${R}/projects/sources`) : { value: [] }, this.people(), this.centers(),
				request<List<{ ID: string; Number: string; Title: string; Template: boolean }>>("GET", `${O}/Projects?$select=ID,Number,Title,Template&$orderby=Template desc,Number desc&$top=200`),
				preset.partnerId ? read<{ Name: string }>(`${O}/BusinessPartners(${preset.partnerId})?$select=Name`) : { Name: "" }
			]);
			[sources, people, centers, partnerName] = [docs.value, agents, cost, partner.Name];
			plans = all.value.map((j) => ({ key: j.ID, text: `${j.Template ? `${this.text("prj.template")}: ` : `${j.Number} `}${j.Title}` }));
		}))) return undefined;
		const source = sources.find((s) => s.id === preset.documentId);
		const times = (s?: Source) => (s?.timeItems ?? []).map((i) => ({ key: i.id, text: i.name }));
		const free = "${r>/documentId} === '' && !${r>/template}";
		const saved = await openRecord(this, {
			title: this.text(preset.template ? "prj.template.create" : "prj.create"), saveText: this.text("create"),
			data: {
				documentId: source?.id ?? "", title: preset.title ?? source?.title ?? "", description: "", PartnerID: preset.partnerId ?? "", partnerName, billingType: "fixed", leadId: this.session().id, startDate: berlinDay(), dueDate: "", costCenterId: "", timeItemId: times(source)[0]?.key ?? "",
				copyFrom: preset.copyFrom ?? "", template: preset.template ?? false, acceptanceRequired: false, hasTimes: times(source).length > 0, options: { timeItemId: times(source) }
			},
			fields: [
				...(sources.length && !preset.template ? [{ name: "documentId", label: "prj.source", group: "ma.g.what", type: "select" as const, options: [{ key: "", text: this.text("prj.source.none") }, ...sources.map((s) => ({ key: s.id, text: `${this.text(`flow.${s.kind}`)} ${s.number} ${s.title} · ${s.partner}` }))] }] : []),
				{ name: "title", label: "prj.title", required: true, ...(sources.length && !preset.template ? {} : { group: "ma.g.what" }) }, { name: "copyFrom", label: "prj.copyFrom", type: "select", options: [NONE, ...plans] }, { name: "description", label: "prj.description", type: "area", maxLength: 10000 },
				{ name: "billingType", label: "prj.billing", type: "select", options: this.options("prj.billing.", ["fixed", "time_material", "internal"]), group: "ma.g.customer" },
				{ name: "PartnerID", label: "customer", type: "partner", required: true, visible: `${free} && \${r>/billingType} !== 'internal'` },
				{ name: "costCenterId", label: "prj.costCenter", type: "select", options: [NONE, ...centers], visible: "${r>/billingType} === 'internal'" },
				{ name: "timeItemId", label: "prj.timeItem", type: "select", options: times(source), visible: "${r>/hasTimes} && ${r>/billingType} === 'time_material'" },
				{ name: "acceptanceRequired", label: "prj.acceptance", type: "check", hint: "prj.acceptanceRequired", visible: "${r>/billingType} !== 'internal'" },
				{ name: "startDate", label: "prj.start", type: "date", required: true, group: "ma.g.when" }, { name: "dueDate", label: "prj.due", type: "date", visible: "!${r>/template}" }, { name: "leadId", label: "prj.lead", type: "select", options: [NONE, ...people] }
			],
			changed: (name, model) => {
				if (name !== "documentId") return;
				const chosen = sources.find((s) => s.id === model.getProperty("/documentId"));
				if (chosen) model.setProperty("/title", chosen.title);
				model.setProperty("/options/timeItemId", times(chosen));
				model.setProperty("/timeItemId", times(chosen)[0]?.key ?? "");
				model.setProperty("/hasTimes", times(chosen).length > 0);
			},
			save: async (v) => {
				const internal = v.billingType === "internal", linked = !!v.documentId;
				this.require(v, "title", "startDate", ...(internal || linked || v.template ? [] : ["PartnerID"]));
				id = (await request<{ id: string }>("POST", `${R}/projects`, {
					title: v.title, description: v.description, billingType: v.billingType, leadId: v.leadId || null, startDate: v.startDate, dueDate: v.dueDate || null, copyFrom: v.copyFrom || null, template: v.template, acceptanceRequired: internal ? false : v.acceptanceRequired,
					...(linked ? { documentId: v.documentId } : internal || v.template ? {} : { partnerId: v.PartnerID }), ...(internal ? { costCenterId: v.costCenterId || null } : {}), ...(linked && v.billingType === "time_material" ? { timeItemId: v.timeItemId || null } : {})
				})).id;
			}
		});
		if (saved) this.toast();
		return id;
	}

	/** Vorgang anlegen oder ändern */
	protected async editPlanItem(projectId: string, items: PlanItem[], kind: PlanItem["kind"], item?: PlanItem, parentId = ""): Promise<boolean> {
		let people: Option[] = [];
		if (!(await this.run(async () => { people = await this.people(); }))) return false;
		const allowed = { phase: [], package: ["phase"], task: ["phase", "package"], milestone: ["phase", "package"] }[kind] as string[];
		const parents = items.filter((i) => allowed.includes(i.kind) && i.id !== item?.id).map((i) => ({ key: i.id, text: i.name }));
		const task = kind === "task", leaf = task || kind === "milestone";
		return this.done(await openRecord(this, {
			title: `${this.text(item ? "prj.item.edit" : "prj.item.add")}: ${this.text(`prj.kind.${kind}`)}`, saveText: this.text(item ? "save" : "create"),
			data: {
				name: item?.name ?? "", parentId: item?.parentId ?? parentId, description: item?.description ?? "", assigneeId: item?.assigneeId ?? "", effort: fromMinutes(String(item?.effortMinutes ?? 0)), durationDays: String(item?.durationDays ?? 1), notBefore: item?.notBefore ?? "",
				priority: String(item?.priority ?? 3), acceptanceRequired: item?.acceptanceRequired ?? false, portalVisible: item?.portalVisible ?? false
			},
			fields: [
				{ name: "name", label: "prj.item.name", required: true, group: "ma.g.what" }, ...(allowed.length ? [{ name: "parentId", label: "prj.item.parent", type: "select" as const, options: [NONE, ...parents] }] : []), { name: "description", label: "prj.description", type: "area", maxLength: 10000 },
				...(leaf ? [{ name: "assigneeId", group: "ma.g.when", label: "prj.assignee", type: "select" as const, options: [NONE, ...people] }] : []),
				...(task ? [{ name: "effort", label: "prj.effort", type: "number" as const, hint: "ma.effort" }, { name: "durationDays", label: "prj.duration", type: "number" as const, required: true }] : []),
				...(leaf ? [{ name: "notBefore", label: "prj.notBefore", type: "date" as const }] : []), ...(task ? [{ name: "priority", label: "priority", type: "select" as const, options: this.options("priority.", ["1", "2", "3", "4"]) }] : []),
				...(kind === "milestone" ? [{ name: "acceptanceRequired", label: "prj.acceptance", type: "check" as const, hint: "prj.item.acceptanceHint" }] : []),
				...(kind === "milestone" || kind === "phase" ? [{ name: "portalVisible", label: "prj.portal", type: "check" as const, hint: "prj.item.portalHint" }] : [])
			],
			save: (v) => {
				this.require(v, "name", ...(task ? ["durationDays"] : []));
				const body = {
					name: v.name, description: v.description, ...(allowed.length ? { parentId: v.parentId || null } : {}), ...(leaf ? { assigneeId: v.assigneeId || null, notBefore: v.notBefore || null } : {}), ...(task ? { effortMinutes: minutes(v.effort), durationDays: integer(v.durationDays), priority: integer(v.priority) } : {}),
					...(kind === "milestone" ? { acceptanceRequired: v.acceptanceRequired } : {}), ...(kind === "milestone" || kind === "phase" ? { portalVisible: v.portalVisible } : {})
				};
				return item ? request("PATCH", `${R}/project-items/${item.id}`, body, etag(item.etag)) : request("POST", `${R}/projects/${projectId}/items`, { kind, ...body });
			}
		}));
	}
	/** Stand melden: Status, Fortschritt und bei Blockade der Grund */
	protected async reportItem(item: { id: string; etag: string; name: string; kind?: string; status: string; progress: number; statusNote: string }, status = item.status): Promise<boolean> {
		const milestone = item.kind === "milestone";
		return this.done(await openRecord(this, {
			title: `${this.text("prj.report")}: ${item.name}`, data: { status, progress: String(item.progress), note: item.statusNote },
			fields: [
				{ name: "status", label: "status", type: "select", options: this.options("prj.item.", milestone ? ["open", "done", "cancelled"] : ["open", "in_progress", "blocked", "done", "cancelled"]) },
				...(milestone ? [] : [{ name: "progress", label: "prj.progressPercent", type: "number" as const, visible: "${r>/status} !== 'done' && ${r>/status} !== 'cancelled'" }]),
				{ name: "note", label: "prj.item.note", type: "area", hint: "prj.item.noteHint" }
			],
			save: (v: Values) => request("POST", `${R}/project-items/${item.id}/status`, { status: v.status, note: v.note, ...(milestone || v.status === "done" || v.status === "cancelled" ? {} : { progress: Math.min(99, Math.max(0, integer(v.progress))) }) }, etag(item.etag))
		}));
	}
	/** Karte in eine andere Spalte: Blockade verlangt einen Grund, alles andere geht direkt */
	async moveCard(card: TaskCard, to: string): Promise<boolean> {
		if (card.status === to) return false;
		if (to === "blocked") return this.reportItem(card, to);
		return this.done(await this.run(() => request("POST", `${R}/project-items/${card.id}/status`, { status: to }, etag(card.etag))));
	}
	mayReport(card: { assigneeId: string | null }) { return this.may("project.write") || card.assigneeId === this.session().id; }
	trackTask(card: { projectId: string; id: string }) { void this.track({ projectId: card.projectId, projectItemId: card.id }); }

	protected async addProjectTime(project: ProjectRef, itemId?: string) { return this.addTime({ projectId: project.id, ...(itemId ? { projectItemId: itemId } : {}), customer: project.customer, label: project.number }); }
	protected async addDependencyDialog(projectId: string, items: PlanItem[], dependencies: Dependency[], item: PlanItem): Promise<boolean> {
		const taken = new Set(dependencies.filter((d) => d.toId === item.id).map((d) => d.fromId));
		const options = items.filter((i) => (i.kind === "task" || i.kind === "milestone") && i.id !== item.id && !taken.has(i.id)).map((i) => ({ key: i.id, text: i.name }));
		return this.done(await openRecord(this, {
			title: `${this.text("prj.dep.add")}: ${item.name}`, saveText: this.text("create"), data: { fromId: options[0]?.key ?? "", type: "FS", lagDays: "0" },
			fields: [
				{ name: "fromId", label: "prj.dep.from", type: "select", required: true, options }, { name: "type", label: "prj.dep.type", type: "select", options: this.options("prj.dep.", ["FS", "SS", "FF", "SF"]) }, { name: "lagDays", label: "prj.dep.lag", type: "number", hint: "prj.dep.lagHint" }
			],
			save: (v) => { this.require(v, "fromId"); return request("POST", `${R}/projects/${projectId}/dependencies`, { fromId: v.fromId, toId: item.id, type: v.type, lagDays: integer(v.lagDays) }); }
		}));
	}
	protected buttonRow<T>(event: Button$PressEvent, model: string) { return event.getSource().getBindingContext(model)!.getObject() as T; }
}
