import type { Button$PressEvent } from "sap/m/Button";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import MessageToast from "sap/m/MessageToast";
import { ApiError, request } from "../service/Api";
import OrderBase, { O, R, type List } from "./OrderBase";
import { openRecord, type Field, type Option, type Values } from "./RecordDialog";

type Row = Values & { ID: string; "@odata.etag": string };
interface Kind { set: string; title: string; expand?: string; permission: string; fields: Field[]; fresh: Values; removable?: boolean; toForm?: (row: Values) => Values; toBody?: (form: Values) => Values }

const DAYS = ["1", "2", "3", "4", "5", "6", "7"];
const int = (v: unknown) => Number.parseInt(String(v), 10) || 0;
const clock = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
const capped = (v: Values) => v.CapMode === "report" || v.CapMode === "cut";
const PLAN_NUMBERS = ["PlannedMinutes", "IntervalCount", "LeadDays"];

/** Stammdaten für Aufträge, Planung und Zeiten.
 * @namespace nexora.web.controller
 */
export default class FieldService extends OrderBase {
	private lists: Record<string, Option[]> = {};

	onInit() {
		this.setJson("f", { loading: true });
		this.router().getRoute("fieldservice")!.attachPatternMatched(() => void this.load());
	}
	private async load() {
		await this.run(async () => {
			const sets = ["MaintenancePlans?$expand=Partner($select=Name),ChecklistTemplate($select=Name)", "ChecklistTemplates", "Qualifications", "UserQualifications?$expand=User,Qualification", "WorkSchedules?$expand=User", "Absences?$expand=User", "ActivityTypes?$expand=Product($select=Name)", "TimeSettings"];
			const [plans, templates, qualifications, skills, schedules, absences, activities, settings] = (await Promise.all(sets.map((s) => request<List<Row>>("GET", `${O}/${s}`)))).map((r) => r.value);
			const people = await this.pickList("Agents", "DisplayName");
			const services = (await request<List<Row>>("GET", `${O}/Products?$filter=Active eq true and ForService eq true and (Kind eq 'service' or Kind eq 'flat')&$select=ID,Name&$orderby=Name&$top=500`)).value.map((x) => ({ key: x.ID, text: x.Name as string }));
			const pick = (rows: Row[]) => rows.filter((r) => r.Active).map((r) => ({ key: r.ID, text: r.Name as string }));
			this.lists = { people, services: [{ key: "", text: "–" }, ...services], qualifications: pick(qualifications), templates: [{ key: "", text: "–" }, ...pick(templates)] };
			this.json("f").setData({
				plans, qualifications, skills, activities, settings: settings[0], schedule: this.may("schedule.write"), catalog: this.may("tenant.write"),
				templates: templates.map((t) => ({ ...t, count: (t.Items as string).split("\n").filter((l) => l.trim()).length })),
				absences: absences.map((a) => ({ ...a, firstText: `${this.of.day(a.FirstDay as string)}${a.Part === "full" ? "" : a.Part === "hours" ? `, ${a.FromTime as string}–${a.ToTime as string}` : `, ${this.text(`fs.part.${a.Part as string}`)}`}` })),
				schedules: schedules.map((s) => ({ ...s, hours: [this.hoursText(JSON.parse(s.Hours as string) as Record<string, string[][]>), ...this.overtimeText(s)].join(" · ") }))
			});
		});
		this.json("f").setProperty("/loading", false);
	}
	private hoursText(hours: Record<string, string[][]>) {
		return DAYS.filter((d) => hours[d]?.length).map((d) => `${this.text(`weekday.${d}`).slice(0, 2)} ${hours[d].map((w) => w.join("–")).join(", ")}`).join(" · ");
	}

	/** Eigene Regel zu Überstunden in Worten; „Wie Vorgabe“ und „Keine“ bleiben ungenannt */
	private overtimeText(s: Row): string[] {
		return [capped(s) && this.text(s.CapMode === "cut" ? "fs.overtimeCap" : "fs.overtimeReport", [clock(Number(s.CapMinutes))]), s.ExpiryMode === "on" && this.text(s.ExpiryMonths === 1 ? "fs.overtimeExpiryOne" : "fs.overtimeExpiry", [String(s.ExpiryMonths)])].filter((x): x is string => !!x);
	}
	private minutes(value: unknown, target: string): number {
		const m = /^(\d{1,3})(?::([0-5]\d))?$/.exec(String(value).trim()), message = this.text("fs.capWrong");
		if (!m) throw new ApiError(422, "VALIDATION", message, [{ code: "INVALID_VALUE", message, target }]);
		return Number(m[1]) * 60 + Number(m[2] ?? 0);
	}

	private kind(name: string, row?: Row): Kind {
		const lead = this.may("worktime.manage"), standard = !!row && !row.UserID, choice = (prefix: string, keys: string[]) => this.options(prefix, standard ? keys.filter((k) => k !== "default") : keys);
		const overtime: Field[] = [
			{ name: "CapMode", group: "ma.g.overtime", label: "fs.cap", type: "select", options: choice("fs.cap.", ["default", "off", "report", "cut"]) },
			{ name: "CapMinutes", label: "fs.capHours", required: true, maxLength: 6, hint: "fs.capHint", visible: "${r>/CapMode} === 'cut' || ${r>/CapMode} === 'report'" },
			{ name: "ExpiryMode", label: "fs.expiry", type: "select", options: choice("fs.expiry.", ["default", "off", "on"]) },
			{ name: "ExpiryMonths", label: "fs.expiryMonths", type: "number", required: true, visible: "${r>/ExpiryMode} === 'on'" },
			{ name: "overtimeInfo", label: "fin.important", type: "strip", hint: "info", visible: "${r>/CapMode} === 'cut' || ${r>/CapMode} === 'report' || ${r>/ExpiryMode} === 'on'" }
		];
		const active: Field = { name: "Active", label: "fs.active", type: "check" };
		const user: Field = { name: "UserID", label: "time.person", type: "select", required: true, options: this.lists.people, visible: "!!${r>/isNew}" };
		const kinds: Record<string, () => Kind> = {
			plans: () => ({
				set: "MaintenancePlans", title: "fs.plan", permission: "schedule.write",
				fresh: { PartnerID: "", Title: "", Description: "", ChecklistTemplateID: "", IntervalUnit: "month", IntervalCount: "3", FirstDue: "", LeadDays: "14", PlannedMinutes: "60", Active: true },
				fields: [
					{ name: "Title", label: "order.title", required: true, group: "ma.g.what" }, { name: "PartnerID", label: "customer", type: "partner", required: true, visible: "!!${r>/isNew}" }, { name: "Description", label: "order.description", type: "area" },
					{ name: "ChecklistTemplateID", label: "order.template", type: "select", options: this.lists.templates }, { name: "IntervalCount", group: "ma.g.rhythm", label: "fs.intervalCount", type: "number", required: true },
					{ name: "IntervalUnit", label: "fs.intervalUnit", type: "select", options: this.options("fs.unit.", ["week", "month", "year"]) }, { name: "FirstDue", label: "fs.firstDue", type: "date", required: true },
					{ name: "LeadDays", label: "fs.leadDays", type: "number", required: true, group: "ma.g.more" }, { name: "PlannedMinutes", label: "order.plannedMinutes", type: "number", required: true }, active
				],
				toForm: (r) => ({ ...r, ChecklistTemplateID: r.ChecklistTemplateID ?? "" }),
				toBody: (v) => ({ ...v, ...Object.fromEntries(PLAN_NUMBERS.map((k) => [k, int(v[k])])), ChecklistTemplateID: v.ChecklistTemplateID || null, FirstDue: v.FirstDue || null })
			}),
			templates: () => ({ set: "ChecklistTemplates", title: "fs.template", permission: "schedule.write", fresh: { Name: "", Items: "", Active: true }, fields: [{ name: "Name", label: "name", required: true, maxLength: 100 }, { name: "Items", label: "fs.items", type: "area", required: true, maxLength: 20000, hint: "fs.itemsHint" }, active] }),
			qualifications: () => ({ set: "Qualifications", title: "fs.qualification", permission: "schedule.write", fresh: { Name: "", Active: true }, fields: [{ name: "Name", label: "name", required: true, maxLength: 100 }, active] }),
			skills: () => ({
				set: "UserQualifications", title: "fs.skill", permission: "schedule.write", removable: true, fresh: { UserID: "", QualificationID: "", ValidUntil: "" },
				fields: [user, { name: "QualificationID", label: "fs.qualification", type: "select", required: true, options: this.lists.qualifications, visible: "!!${r>/isNew}" }, { name: "ValidUntil", label: "fs.validUntil", type: "date" }],
				toForm: (r) => ({ ...r, ValidUntil: r.ValidUntil ?? "" }), toBody: (v) => ({ ...v, ValidUntil: v.ValidUntil || null })
			}),
			// Obergrenze und Verfall kürzen Stundenkonten: Die Felder gibt es nur für die Leitung
			schedules: () => ({
				set: "WorkSchedules", title: "fs.schedule", permission: "schedule.write", removable: true,
				fresh: { ...(lead ? { CapMode: "default", CapMinutes: "", ExpiryMode: "default", ExpiryMonths: "3", overtimeInfo: this.text("fs.overtimeInfo") } : {}), UserID: "", ...Object.fromEntries(DAYS.map((d) => [`d${d}`, Number(d) < 6 ? "08:00-12:00, 13:00-17:00" : ""])), Hours: "" },
				fields: [user, { name: "Hours", label: "fs.hours", type: "strip", visible: "false" }, ...DAYS.map((d): Field => ({ name: `d${d}`, label: `weekday.${d}`, hint: "fs.hoursHint", ...(d === "1" ? { group: "ma.g.week" } : {}) })), ...(lead ? overtime : [])],
				toForm: (r) => { const hours = JSON.parse(r.Hours as string) as Record<string, string[][]>; return { ...r, CapMinutes: r.CapMinutes === null ? "" : clock(Number(r.CapMinutes)), ExpiryMonths: r.ExpiryMonths ?? "3", overtimeInfo: this.text("fs.overtimeInfo"), ...Object.fromEntries(DAYS.map((d) => [`d${d}`, (hours[d] ?? []).map((w) => w.join("-")).join(", ")])) }; },
				toBody: (v) => ({
					UserID: v.UserID, ...(lead ? { CapMode: v.CapMode, CapMinutes: capped(v) ? this.minutes(v.CapMinutes, "CapMinutes") : null, ExpiryMode: v.ExpiryMode, ExpiryMonths: v.ExpiryMode === "on" ? int(v.ExpiryMonths) : null } : {}),
					Hours: JSON.stringify(Object.fromEntries(DAYS.filter((d) => (v[`d${d}`] as string).trim()).map((d) => [d, (v[`d${d}`] as string).split(",").map((w) => w.trim().split(/\s*[-–]\s*/).map((x) => x.padStart(5, "0")))])))
				})
			}),
			absences: () => ({
				set: "Absences", title: "fs.absence", permission: "schedule.write", removable: true, fresh: { UserID: "", Kind: "vacation", Part: "full", FirstDay: "", LastDay: "", FromTime: "", ToTime: "" },
				fields: [user, { name: "Kind", label: "fs.kind", type: "select", options: this.options("fs.absence.", ["vacation", "training", "unavailable"]) }, { name: "Part", label: "fs.part", type: "select", options: this.options("fs.part.", ["full", "am", "pm", "hours"]) }, { name: "FirstDay", label: "fs.firstDay", type: "date", required: true }, { name: "LastDay", label: "fs.lastDay", type: "date", visible: "${r>/Part} === 'full'" },
					{ name: "FromTime", label: "fs.fromTime", type: "time", required: true, visible: "${r>/Part} === 'hours'" }, { name: "ToTime", label: "fs.toTime", type: "time", required: true, visible: "${r>/Part} === 'hours'" }],
				toForm: (r) => ({ ...r, FromTime: r.FromTime ?? "", ToTime: r.ToTime ?? "" }),
				toBody: (v) => ({ ...v, FirstDay: v.FirstDay || null, LastDay: (v.Part === "full" && v.LastDay) || v.FirstDay || null, FromTime: (v.Part === "hours" && v.FromTime) || null, ToTime: (v.Part === "hours" && v.ToTime) || null })
			}),
			activities: () => ({ set: "ActivityTypes", title: "time.activity", permission: "tenant.write", fresh: { Name: "", ProductID: "", Billable: true, Active: true },
				fields: [{ name: "Name", label: "name", required: true, maxLength: 100 }, { name: "ProductID", label: "fs.product", type: "select", options: this.lists.services, hint: "fs.productHint" }, { name: "Billable", label: "time.billable", type: "check" }, active],
				toForm: (r) => ({ ...r, ProductID: r.ProductID ?? "" }), toBody: (v) => ({ ...v, ProductID: v.ProductID || null }) }),
			settings: () => ({
				set: "TimeSettings", title: "fs.rounding", permission: "tenant.write", fresh: {},
				fields: [
					{ name: "RoundingMinutes", label: "fs.roundingMinutes", type: "number", required: true }, { name: "RoundingMode", label: "fs.roundingMode", type: "select", options: this.options("fs.mode.", ["up", "nearest"]) },
					{ name: "MinimumMinutes", label: "fs.minimumMinutes", type: "number", required: true }, { name: "ForgottenAfterMinutes", label: "fs.forgottenAfter", type: "number", required: true },
					{ name: "AutoRelease", label: "fs.autoRelease", type: "check" }, { name: "AutoReleaseMinutes", label: "fs.autoReleaseMinutes", type: "number", required: true, visible: "${r>/AutoRelease}" }, { name: "AutoDraft", label: "fs.autoDraft", type: "check" }, { name: "hint", label: "rep.note", type: "strip" }
				],
				toForm: (r) => ({ ...r, hint: this.text("fs.autoHint") }),
				toBody: (v) => ({ RoundingMinutes: int(v.RoundingMinutes), RoundingMode: v.RoundingMode, MinimumMinutes: int(v.MinimumMinutes), ForgottenAfterMinutes: int(v.ForgottenAfterMinutes), AutoRelease: v.AutoRelease, AutoReleaseMinutes: int(v.AutoReleaseMinutes), AutoDraft: v.AutoDraft })
			})
		};
		return kinds[name]();
	}
	onAdd(event: Button$PressEvent) { void this.edit(event.getSource().data("kind") as string); }
	onOpen(event: ListItemBase$PressEvent) { void this.edit(event.getSource().data("kind") as string, event.getSource().getBindingContext("f")!.getObject() as Row); }
	autoText(on: boolean | undefined, minutes: number | undefined) { return on ? this.text("fs.autoAfter", [String(minutes ?? 0)]) : this.text("bool.false"); }
	onEditSettings() { void this.edit("settings", this.json("f").getProperty("/settings") as Row); }

	private async edit(name: string, row?: Row) {
		const kind = this.kind(name, row);
		if (!this.may(kind.permission)) return;
		const match = { "If-Match": row?.["@odata.etag"] ?? "" };
		const saved = await openRecord(this, {
			title: this.text(kind.title), data: { ...(row ? kind.toForm?.(row) ?? row : kind.fresh), isNew: !row }, fields: kind.fields,
			save: async (v) => {
				// Nur änderbare Felder senden; die Zuordnung zu Person und Kunde steht nach dem Anlegen fest
				const names = Object.keys(kind.fresh).length ? Object.keys(kind.fresh) : kind.fields.map((f) => f.name);
				const form = Object.fromEntries(names.map((k) => [k, v[k]]));
				const body = kind.toBody?.(form) ?? form;
				if (!row) { await request("POST", `${O}/${kind.set}`, Object.fromEntries(Object.entries(body).filter(([, x]) => x !== ""))); return; }
				for (const k of ["PartnerID", "UserID", "QualificationID"]) delete body[k];
				await request("PATCH", `${O}/${kind.set}(${row.ID})`, body, match);
			},
			// Die Vorgabe für alle Personen bleibt bestehen
			...(row && kind.removable && (name !== "schedules" || row.UserID) ? { remove: { text: this.text("delete"), action: () => request("DELETE", `${O}/${kind.set}(${row.ID})`, undefined, match) } } : {})
		});
		if (saved) { this.toast(); await this.load(); }
	}
	onRunPlans() {
		void this.run(async () => {
			const { created } = await request<{ created: unknown[] }>("POST", `${R}/maintenance-plans/run`);
			await this.load();
			MessageToast.show(this.text("plan.created", [String(created.length)]));
		});
	}
}
