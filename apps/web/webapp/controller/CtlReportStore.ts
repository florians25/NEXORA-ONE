import { request } from "../service/Api";
import { C } from "./CtlBase";
import type CtlReports from "./CtlReports.controller";
import { openRecord } from "./RecordDialog";

export interface Definition { basis: string; preset?: string | null; from?: string | null; to?: string | null; group: string[]; metrics: string[]; filters: Record<string, string>; compare: string; sort: string; limit: number }
export interface Report {
	id: string; etag: string; name: string; description: string; kind: "table" | "monthly"; definition: Definition; shared: boolean; mine: boolean; owner: string;
	schedule: { frequency: "weekly" | "monthly"; day: number; format: string; active: boolean; recipients: string[] } | null;
}

/** Speichern, Teilen und Zeitplan von Berichten */
export class CtlReportStore {
	private owner: CtlReports;
	constructor(owner: CtlReports) { this.owner = owner; }
	private text(key: string, args?: string[]) { return this.owner.text(key, args); }

	async save(definition: Definition) {
		const model = this.owner.json("d"), current = model.getProperty("/report") as Report | null, own = current?.mine ? current : null;
		let id = own?.id;
		const saved = await openRecord(this.owner, {
			title: this.text("ctl.saveReport"), data: { name: current?.name ?? "", description: current?.description ?? "", shared: own?.shared ?? false, copy: false },
			fields: [{ name: "name", label: "name", required: true, maxLength: 100 }, { name: "description", label: "ctl.description", type: "area", maxLength: 500 }, { name: "shared", label: "ctl.shareReport", type: "check", hint: "ctl.shareHint" }, ...(own ? [{ name: "copy", label: "ctl.asCopy", type: "check" as const, hint: "ctl.asCopyHint" }] : [])],
			save: async (v) => {
				const body = { name: v.name, description: v.description, kind: "table", definition, shared: v.shared };
				if (own && !v.copy) await request("PUT", `${C}/reports/${own.id}`, body, { "If-Match": own.etag });
				else id = (await request<{ id: string }>("POST", `${C}/reports`, body)).id;
			}
		});
		if (!saved) return;
		await this.owner.refresh();
		model.setProperty("/report", (model.getProperty("/reports") as Report[]).find((r) => r.id === id) ?? null);
	}
	async addMonthly() {
		if (await openRecord(this.owner, {
			title: this.text("ctl.monthlyReport"), data: { name: this.text("ctl.monthly"), shared: false }, fields: [{ name: "name", label: "name", required: true, maxLength: 100 }, { name: "shared", label: "ctl.shareReport", type: "check", hint: "ctl.shareHint" }],
			save: (v) => request("POST", `${C}/reports`, { name: v.name, kind: "monthly", shared: v.shared })
		})) await this.owner.refresh();
	}
	async remove(report: Report) { if (await this.owner.askDelete(this.text("ctl.deleteReportAsk", [report.name])) && await this.owner.run(() => request("DELETE", `${C}/reports/${report.id}`, undefined, { "If-Match": report.etag }))) await this.owner.refresh(); }
	async schedule(report: Report) {
		let people: { key: string; text: string }[] = [];
		if (!(await this.owner.run(async () => { people = (await request<{ value: { id: string; name: string }[] }>("GET", `${C}/recipients`)).value.map((u) => ({ key: u.id, text: u.name })); }))) return;
		const s = report.schedule, options = (prefix: string, keys: string[]) => keys.map((key) => ({ key, text: this.text(prefix + key) })), weekly = "${r>/frequency} === 'weekly'";
		if (await openRecord(this.owner, {
			title: this.text("ctl.scheduleOf", [report.name]), data: { frequency: s?.frequency ?? "monthly", weekday: s?.frequency === "weekly" ? String(s.day) : "1", day: s?.frequency === "monthly" ? String(s.day) : "1", format: s?.format ?? "xlsx", active: s?.active ?? true, recipients: s?.recipients ?? [this.owner.session().id] },
			fields: [
				{ name: "frequency", group: "mc.g.rhythm", label: "ctl.frequency", type: "select", options: options("ctl.freq.", ["weekly", "monthly"]) }, { name: "weekday", label: "ctl.weekday", type: "select", options: options("ctl.wd.", ["1", "2", "3", "4", "5", "6", "7"]), visible: weekly },
				{ name: "day", label: "ctl.dayOfMonth", type: "number", hint: "ctl.dayHint", visible: "${r>/frequency} === 'monthly'" }, ...(report.kind === "monthly" ? [] : [{ name: "format", label: "ctl.format", type: "select" as const, options: options("ctl.format.", ["xlsx", "csv", "pdf"]) }]),
				{ name: "recipients", group: "mc.g.recipients", label: "ctl.recipients", type: "multi", options: people, required: true }, { name: "active", label: "status", type: "check", hint: "ctl.scheduleActive" }
			],
			save: (v) => request("PUT", `${C}/reports/${report.id}/schedule`, { frequency: v.frequency, day: Number(v.frequency === "weekly" ? v.weekday : v.day), format: report.kind === "monthly" ? "pdf" : v.format, active: v.active, recipients: v.recipients }, { "If-Match": report.etag })
		})) await this.owner.refresh();
	}
	describe(s: Report["schedule"]) {
		if (!s) return this.text("ctl.noSchedule");
		const when = s.frequency === "weekly" ? this.text("ctl.everyWeek", [this.text(`ctl.wd.${s.day}`)]) : this.text("ctl.everyMonth", [String(s.day)]);
		return `${when} · ${this.text(`ctl.format.${s.format}`)} · ${this.text("ctl.recipientCount", [String(s.recipients.length)])}${s.active ? "" : ` · ${this.text("ctl.paused")}`}`;
	}
}
