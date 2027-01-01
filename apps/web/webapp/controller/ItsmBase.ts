import { uptimePercent } from "nexora/ui/model/uptime";
import InstanceManager from "sap/m/InstanceManager";
import MessageToast from "sap/m/MessageToast";
import type { UptimeDay } from "../control/UptimeBar";
import itsmFormatter from "../model/itsmFormatter";
import { request } from "../service/Api";
import { berlinDay } from "../service/dates";
import { choices, enumOptions, etag, orNull, readAll } from "../service/itsmTools";
import { milliseconds, reason, type MonitorRow } from "../service/monitorTools";
import BaseController from "./BaseController";
import { type Field, openRecord, toInstant, toLocal, type Values } from "./RecordDialog";

const O = "/odata/v4", I = "/api/v1/itsm";
export type Kind = "problem" | "change" | "major";
export const SETS: Record<Kind, { set: string; api: string; list: string }> = {
	problem: { set: "Problems", api: "problems", list: "problems" }, change: { set: "Changes", api: "changes", list: "changes" }, major: { set: "MajorIncidents", api: "majors", list: "majors" }
};
type Row = Values & { ID?: string; "@odata.etag"?: string };

/**
 * Gemeinsames für ITSM-Seiten: Rechte, Anlegen und Bearbeiten von Problem, Change und Major Incident.
 * @namespace nexora.web.controller
 */
export default class ItsmBase extends BaseController {
	itm = itsmFormatter;

	may(permission: string) { return this.session().permissions.includes(permission); }
	protected toast(key = "saved") { MessageToast.show(this.text(key)); }
	private levels(prefix: string, count: number) { return enumOptions(this, prefix, Array.from({ length: count }, (_, i) => i + 1)); }

	/** Verknüpft und öffnet den neuen Vorgang */
	private async created(kind: Kind, id: string, link: { ticketIds?: string[]; itemIds?: string[]; problemIds?: string[] }) {
		if (Object.values(link).some((l) => l.length)) await this.run(() => request("POST", `${I}/${SETS[kind].api}/${id}/links`, link));
		this.toast();
		this.router().navTo(kind, { id });
	}

	async editProblem(row?: Row) {
		let fields: Field[] = [];
		if (!(await this.run(async () => {
			const [categories, agents] = await Promise.all([choices("TicketCategories", true, row?.CategoryID), choices("Agents", true, row?.AssigneeID)]);
			fields = [
				{ name: "Title", group: "mc.g.problem", label: "ticketTitle", required: true }, { name: "Description", label: "description", type: "area", maxLength: 10_000 },
				{ name: "Priority", group: "mc.g.who", label: "priority", type: "select", options: this.levels("priority.", 4) }, { name: "CategoryID", label: "category", type: "select", options: categories }, { name: "AssigneeID", label: "assignee", type: "select", options: agents },
				...(row ? [
					{ name: "Cause", group: "mc.g.solution", label: "itm.rootCause", type: "area" as const, maxLength: 10_000 }, { name: "Workaround", label: "itm.workaround", type: "area" as const, maxLength: 10_000 }, { name: "Solution", label: "itm.solution", type: "area" as const, maxLength: 10_000 }
				] : [])
			];
		}))) return false;
		let id = row?.ID;
		const saved = await openRecord(this, {
			title: this.text(row ? "itm.problem.edit" : "itm.problem.create"), page: true, fields,
			data: { Title: "", Description: "", Cause: "", Workaround: "", Solution: "", ...row, Priority: String(row?.Priority ?? 3), CategoryID: row?.CategoryID ?? "", AssigneeID: row ? row.AssigneeID ?? "" : this.session().id },
			save: async (d) => {
				const body = { Title: d.Title, Description: d.Description, Priority: Number(d.Priority), CategoryID: orNull(d.CategoryID), AssigneeID: orNull(d.AssigneeID), ...(row ? { Cause: d.Cause, Workaround: d.Workaround, Solution: d.Solution } : {}) };
				id = await this.send("Problems", row, body);
			}
		});
		if (saved && !row) await this.created("problem", id!, {});
		return saved;
	}

	async createChange(link: { ticketIds?: string[]; itemIds?: string[]; problemIds?: string[] } = {}, start: Values = {}) { return this.editChange(undefined, link, start); }
	async editChange(row?: Row, link: { ticketIds?: string[]; itemIds?: string[]; problemIds?: string[] } = {}, start: Values = {}) {
		const draft = !row || row.Status === "draft";
		let agents: Awaited<ReturnType<typeof choices>> = [], templates: Awaited<ReturnType<typeof choices>> = [];
		if (!(await this.run(async () => { [agents, templates] = await Promise.all([choices("Agents", true, row?.AssigneeID), row ? [] : choices("ChangeTemplates")]); }))) return false;
		const free = "${r>/Type} !== 'standard'";
		const plan = (name: string, label: string): Field => ({ name, label, type: "area", maxLength: 20_000, visible: free });
		const fields: Field[] = [
			...(row ? [] : [
				{ name: "Type", group: "mc.g.change", label: "itm.change.type", type: "select" as const, options: enumOptions(this, "itm.type.", ["normal", "standard", "emergency"]), hint: "itm.change.typeHint" },
				{ name: "TemplateID", label: "itm.change.template", type: "select" as const, options: templates, required: true, visible: "${r>/Type} === 'standard'" }
			]),
			...(draft ? [
				{ name: "Title", ...(row ? { group: "mc.g.change" } : {}), label: "ticketTitle", required: !!row, visible: row ? "true" : free }, { name: "Description", label: "itm.change.reason", type: "area" as const, maxLength: 10_000, visible: row ? "true" : free },
				{ name: "PlannedStart", group: "mc.g.time", label: "itm.plannedStart", type: "datetime" as const }, { name: "PlannedEnd", label: "itm.plannedEnd", type: "datetime" as const, visible: row ? "true" : free }
			] : []),
			{ name: "AssigneeID", group: "mc.g.whoRisk", label: "assignee", type: "select", options: agents },
			...(draft ? [
				{ name: "Impact", label: "itm.impactOwn", type: "select" as const, options: this.levels("itm.level.", 3), visible: free },
				{ name: "Tested", label: "itm.testedLabel", type: "check" as const, hint: "itm.tested", visible: free }, { name: "Reversible", label: "itm.reversibleLabel", type: "check" as const, hint: "itm.reversible", visible: free }, { name: "Routine", label: "itm.routineLabel", type: "check" as const, hint: "itm.routine", visible: free },
				plan("ImplementPlan", "itm.implementPlan"), plan("TestPlan", "itm.testPlan"), plan("BackoutPlan", "itm.backoutPlan")
			] : [])
		];
		const local = (v: unknown) => (v ? toLocal(v as string) : "");
		let id = row?.ID;
		const saved = await openRecord(this, {
			title: this.text(row ? "itm.change.edit" : "itm.change.create"), page: true, fields,
			data: {
				Type: "normal", TemplateID: "", Title: "", Description: "", Tested: false, Reversible: false, Routine: false, ImplementPlan: "", TestPlan: "", BackoutPlan: "", ...start, ...row,
				Impact: String(row?.Impact ?? 3), AssigneeID: row ? row.AssigneeID ?? "" : this.session().id, PlannedStart: local(row?.PlannedStart ?? start.PlannedStart), PlannedEnd: local(row?.PlannedEnd ?? start.PlannedEnd)
			},
			save: async (d) => {
				const standard = d.Type === "standard";
				const times = { PlannedStart: toInstant(d.PlannedStart) ?? null, ...(standard && !row ? {} : { PlannedEnd: toInstant(d.PlannedEnd) ?? null }) };
				const body = {
					AssigneeID: orNull(d.AssigneeID),
					...(row ? {} : { Type: d.Type, TemplateID: standard ? orNull(d.TemplateID) : null }),
					...(draft ? times : {}), ...(draft && (row || !standard) ? { Title: d.Title, Description: d.Description } : {}),
					...(draft && !standard ? { Impact: Number(d.Impact), Tested: d.Tested, Reversible: d.Reversible, Routine: d.Routine, ImplementPlan: d.ImplementPlan, TestPlan: d.TestPlan, BackoutPlan: d.BackoutPlan } : {})
				};
				id = await this.send("Changes", row, body);
			}
		});
		if (saved && !row) await this.created("change", id!, link);
		return saved;
	}

	async declareMajor(link: { ticketIds?: string[]; itemIds?: string[] } = {}, title = "") {
		let agents: Awaited<ReturnType<typeof choices>> = [];
		if (!(await this.run(async () => { agents = await choices("Agents", false); }))) return;
		let id = "";
		if (await openRecord(this, {
			title: this.text("itm.major.create"), saveText: this.text("itm.major.create"), page: true,
			fields: [
				{ name: "title", group: "mc.g.major", label: "ticketTitle", required: true }, { name: "description", label: "itm.major.what", type: "area", maxLength: 10_000 },
				{ name: "managerId", group: "mc.g.who", label: "itm.major.manager", type: "select", options: agents }, { name: "startedAt", label: "itm.startedAt", type: "datetime" }
			],
			data: { title, description: "", managerId: this.session().id, startedAt: toLocal(Date.now()) },
			save: async (d) => { ({ id } = await request<{ id: string }>("POST", `${I}/majors`, { title: d.title, description: d.description, managerId: d.managerId, startedAt: toInstant(d.startedAt), ...link })); }
		})) { this.toast(); this.router().navTo("major", { id }); }
	}
	async editMajor(row: Row) {
		let agents: Awaited<ReturnType<typeof choices>> = [];
		if (!(await this.run(async () => { agents = await choices("Agents", false, row.ManagerID); }))) return false;
		return openRecord(this, {
			title: this.text("itm.major.edit"),
			page: true, fields: [
				{ name: "Title", group: "mc.g.major", label: "ticketTitle", required: true }, { name: "Description", label: "itm.major.what", type: "area", maxLength: 10_000 }, { name: "ManagerID", group: "mc.g.who", label: "itm.major.manager", type: "select", options: agents }, { name: "StartedAt", label: "itm.startedAt", type: "datetime" },
				{ name: "Summary", group: "mc.g.review", label: "itm.major.summary", type: "area", maxLength: 20_000, hint: "itm.major.summaryHint" }, { name: "Lessons", label: "itm.major.lessons", type: "area", maxLength: 20_000 }
			],
			data: { ...row, StartedAt: toLocal(row.StartedAt as string) },
			save: (d) => this.send("MajorIncidents", row, { Title: d.Title, Description: d.Description, ManagerID: d.ManagerID, StartedAt: toInstant(d.StartedAt) === undefined ? null : new Date(d.StartedAt as string).toISOString(), Summary: d.Summary, Lessons: d.Lessons })
		});
	}

	/** POST ohne Datensatz, sonst PATCH mit Versionsprüfung */
	protected async send(set: string, row: Row | undefined, body: object): Promise<string> {
		return (row
			? await request<{ ID: string }>("PATCH", `${O}/${set}(${row.ID})`, body, { "If-Match": row["@odata.etag"]! })
			: await request<{ ID: string }>("POST", `${O}/${set}`, body)).ID;
	}

	/** Störung oder Wartung der Statusseite anlegen, auch aus Major Incident und Change heraus. */
	async createStatusEvent(preset: { kind?: string; title?: string; severity?: string; body?: string; majorId?: string; changeId?: string; startsAt?: string; endsAt?: string; partnerIds?: string[] } = {}) {
		let components: Awaited<ReturnType<typeof choices>> = [], partners: Awaited<ReturnType<typeof choices>> = [];
		if (!(await this.run(async () => { [components, partners] = await Promise.all([choices("StatusComponents", false), this.partnerChoices(preset.partnerIds)]); }))) return false;
		const incident = "${r>/kind} === 'incident'";
		return openRecord(this, {
			title: this.text("itm.sp.create"),
			page: true, fields: [
				...(preset.kind ? [] : [{ name: "kind", group: "mc.g.message", label: "itm.sp.kind", type: "select" as const, options: enumOptions(this, "itm.kind.", ["incident", "maintenance"]) }]),
				{ name: "title", ...(preset.kind ? { group: "mc.g.message" } : {}), label: "itm.sp.title", required: true },
				{ name: "severity", label: "itm.sp.severity", type: "select", options: enumOptions(this, "itm.sev.", ["degraded", "partial", "major"]), visible: incident },
				{ name: "startsAt", group: "mc.g.timeServices", label: "itm.begin", type: "datetime" }, { name: "endsAt", label: "itm.end", type: "datetime", visible: "${r>/kind} === 'maintenance'" },
				{ name: "componentIds", label: "itm.sp.components", type: "multi", options: components },
				{ name: "body", label: "itm.sp.text", type: "area", required: true, maxLength: 5000, hint: "itm.sp.textHint" }, ...this.audience(partners)
			],
			data: {
				kind: preset.kind ?? "incident", title: preset.title ?? "", severity: preset.severity ?? "degraded", startsAt: toLocal(preset.startsAt ?? Date.now()), endsAt: preset.endsAt ? toLocal(preset.endsAt) : "", componentIds: [], body: preset.body ?? "",
				published: true, general: !preset.partnerIds?.length, partnerIds: preset.partnerIds ?? []
			},
			save: (d) => request("POST", `${I}/status-events`, {
				kind: d.kind, title: d.title, ...(d.kind === "incident" ? { severity: d.severity } : {}), ...(toInstant(d.startsAt) ? { startsAt: toInstant(d.startsAt) } : {}), endsAt: d.kind === "maintenance" ? toInstant(d.endsAt) ?? null : null,
				componentIds: d.componentIds, body: d.body, published: d.published, general: d.general, public: this.isPublic(d), partnerIds: d.general ? [] : d.partnerIds, ...(preset.majorId ? { majorId: preset.majorId } : {}), ...(preset.changeId ? { changeId: preset.changeId } : {})
			})
		});
	}
	protected audience(partners: { key: string; text: string }[]): Field[] {
		return [
			{ name: "published", group: "mc.g.visibility", label: "itm.sp.visibility", type: "check", hint: "itm.sp.published" }, { name: "general", label: "itm.sp.audience", type: "check", hint: "itm.sp.general", visible: "${r>/published}" },
			{ name: "public", label: "itm.pub.title", type: "check", hint: "itm.pub.event", visible: "${r>/published} && ${r>/general}" },
			{ name: "partnerIds", label: "itm.sp.partners", type: "multi", options: partners, visible: "${r>/published} && !${r>/general}" }
		];
	}
	protected isPublic(d: Values) { return !!d.published && !!d.general && !!d.public; }
	/** Kunden zur Auswahl; bereits gewählte bleiben auch jenseits der ersten Treffer erhalten */
	protected async partnerChoices(keep: string[] = []) {
		const value = await readAll<{ ID: string; Name: string; Status: string }>(`${O}/BusinessPartners?$select=ID,Name,Status&$filter=IsCustomer eq true&$orderby=Name`);
		return value.filter((p) => p.Status !== "archived" || keep.includes(p.ID)).map((p) => ({ key: p.ID, text: p.Name }));
	}
	protected etag = etag;

	/** Lädt eine sichtbare Seite jede Minute neu, außer es ist gerade etwas geöffnet */
	protected everyMinute(load: () => Promise<void>) {
		return setInterval(() => { if (!document.hidden && this.getView()?.getDomRef()?.checkVisibility() && !InstanceManager.hasOpenDialog()) void load(); }, 60_000);
	}
	/** Verfügbarkeitsleiste in Worten */
	protected uptimeLabel(percent: number | null, days: UptimeDay[]) {
		return this.text(percent === null ? "itm.mon.barNone" : "itm.mon.bar", [uptimePercent(percent, document.documentElement.lang || "de"), String(days.filter((d) => d.percent !== null && d.percent < 100).length)]);
	}
	/** Anzeigetexte einer Prüfung für Liste und Detailseite */
	protected monitorTexts(m: MonitorRow) {
		const percent = (value: number | null) => uptimePercent(value, document.documentElement.lang || "de"), left = m.certExpiresAt ? Math.floor((Date.parse(m.certExpiresAt) - Date.now()) / 86_400_000) : null;
		return {
			// „Ausstehend“ gehört hier zu Genehmigungen
			state: m.state === "pending" ? "first" : m.state, what: m.kind === "system" ? `${this.text("itm.mon.kind.system")}: ${this.text(`itm.mon.part.${m.target}`)}` : m.kind === "dns" ? `${m.target} (${String(m.recordType)})` : m.target || this.text("itm.mon.kind.heartbeat"), day: percent(m.uptimeDay), month: percent(m.uptimeMonth), quarter: percent(m.uptimeQuarter), response: milliseconds(m.responseMs),
			cert: m.certExpiresAt ? this.formatter.day(berlinDay(0, m.certExpiresAt)) : "–", certState: left === null ? "None" : left < 0 ? "Error" : left <= (m.certDays as number) ? "Warning" : "None",
			why: reason(this, m.failure, m.detail), checked: m.checkedAt ? this.formatter.dateTime(m.checkedAt) : "–"
		};
	}
}
