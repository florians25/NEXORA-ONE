import type { Button$PressEvent } from "sap/m/Button";
import type Dialog from "sap/m/Dialog";
import type { RadioButtonGroup$SelectEvent } from "sap/m/RadioButtonGroup";
import { ValueState } from "sap/ui/core/library";
import { request } from "nexora/ui/service/Api";
import PortalController from "./PortalController";
import type { ProjectSummary } from "./Projects.controller";

const R = "/api/v1/portal";
interface Acceptance { result: string; name: string; note: string; at: string }
interface Milestone { id: string; etag: string; name: string; description: string; date: string | null; reached: boolean; acceptanceRequired: boolean; acceptable: boolean; acceptance: Acceptance | null }
interface Phase { id: string; name: string; progress: number; start: string | null; end: string | null; status: string }
interface Detail extends ProjectSummary { etag: string; mayAccept: boolean; finalAcceptance: boolean; acceptance: Acceptance | null; phases: Phase[]; milestones: Milestone[]; reports: { id: string; number: number; health: string; createdAt: string }[] }

/**
 * Projektstand für den Kunden mit Abnahme von Meilensteinen und Projekt.
 * @namespace nexora.portal.controller
 */
export default class Project extends PortalController {
	/** Stand, den der Kunde gesehen hat; der Server lehnt die Abnahme ab, wenn er sich geändert hat */
	private seen = "";

	onInit() {
		this.setJson("accept", {});
		this.page("project", async () => {
			const p = await request<Detail>("GET", `${R}/projects/${this.id}`);
			return {
				...p, progressText: this.text("por.prj.percent", [String(p.progress)]), acceptanceText: this.accepted(p.acceptance), phases: p.phases.map((x) => ({ ...x, progressText: this.text("por.prj.percent", [String(x.progress)]), dates: x.start ? `${this.fmt.day(x.start)} – ${this.fmt.day(x.end)}` : "" })),
				milestones: p.milestones.map((x) => {
					const decided = x.acceptance && x.acceptance.result !== "rejected", key = !x.reached ? "planned" : !x.acceptanceRequired ? "reached" : decided ? "accepted" : x.acceptance ? "rejected" : "waiting";
					return { ...x, dateText: x.date ? this.text(x.reached ? "por.prj.reachedOn" : "por.prj.plannedFor", [this.fmt.day(x.date)]) : "", stateText: this.text(`por.prj.milestone.${key}`), state: { planned: ValueState.None, reached: ValueState.Success, accepted: ValueState.Success, rejected: ValueState.Error, waiting: ValueState.Warning }[key], acceptanceText: this.accepted(x.acceptance) };
				}),
				reports: p.reports.map((r) => ({ ...r, name: `${p.number}-S${r.number}` }))
			};
		}, (p) => `${p.number}: ${p.title}`);
	}
	private accepted(a: Acceptance | null) { return a ? [this.text(`por.prj.result.${a.result}`, [a.name, this.fmt.dateTime(a.at)]), a.note].filter(Boolean).join("\n") : ""; }

	onAcceptMilestone(event: Button$PressEvent) { const m = event.getSource().getBindingContext("m")!.getObject() as Milestone; this.ask(m.name, m.etag, m.id); }
	onAcceptProject() { const p = this.json("m").getData() as Detail; this.ask(p.title, p.etag, null); }
	private ask(subject: string, etag: string, itemId: string | null) {
		this.seen = etag;
		this.json("accept").setData({ subject, itemId, name: this.session().displayName, note: "", result: "accepted" });
		void this.openDialog("ProjectAccept");
	}
	onDecision(event: RadioButtonGroup$SelectEvent) { this.json("accept").setProperty("/result", ["accepted", "accepted_with_defects", "rejected"][event.getParameter("selectedIndex")!]); }
	async onSendAcceptance() {
		const { itemId, name, note, result } = this.json("accept").getData() as Record<string, string>, dialog = this.byId("acceptDialog") as Dialog;
		if (!name.trim()) { this.markMissing(dialog, ["name"]); return; }
		if (result !== "accepted" && !note.trim()) { this.markMissing(dialog, ["note"]); return; }
		if (!(await this.run(() => request("POST", `${R}/projects/${this.id}/acceptances`, { ...(itemId ? { itemId } : {}), result, name, note }, { "If-Match": this.seen }), dialog))) return;
		dialog.close();
		this.announce(this.text(result === "rejected" ? "por.prj.doneRejected" : "por.prj.doneAccepted"));
		await this.reload();
	}
	onReport(event: Button$PressEvent) { window.open(`${R}/project-reports/${event.getSource().getBindingContext("m")!.getProperty("id") as string}/pdf`, "_blank", "noopener"); }
}
