import type { Button$PressEvent } from "sap/m/Button";
import type Dialog from "sap/m/Dialog";
import { request } from "nexora/ui/service/Api";
import PortalController from "./PortalController";

const R = "/api/v1/portal";
/** Schritte aus Kundensicht; alles zwischen Freigabe und Fertigmeldung ist „in Reparatur“. */
const STEPS = ["received", "diagnosis", "waiting_approval", "in_repair", "ready"];
const AT: Record<string, number> = { registered: 0, parts: 3, external: 3, quality: 3, handed_over: STEPS.length, closed: STEPS.length };
interface Estimate { id: string; sha256: string; revision: number; gross: string; status: string; validUntil: string; decidable: boolean; decidedBy: string | null; decidedAt: string | null }
interface Detail { number: string; device: string; status: string; hasIntake: boolean; hasReport: boolean; estimate: Estimate | null; files: object[]; steps: object[]; erasures: { id: string; subject: string }[] }

/**
 * Stand einer Reparatur, Voranschlag und Freigaben.
 * @namespace nexora.portal.controller
 */
export default class Repair extends PortalController {
	onInit() {
		this.setJson("decide", {});
		this.page("repair", async () => {
			const o = await request<Detail>("GET", `${R}/repairs/${this.id}`), e = o.estimate;
			return {
				...o, events: o.steps, steps: STEPS.map((s) => this.text(`por.repairStep.${s}`)), step: AT[o.status] ?? STEPS.indexOf(o.status), showSteps: o.status !== "cancelled", hasPapers: o.hasIntake || o.hasReport || o.files.length > 0,
				estimateText: !e ? "" : e.decidedBy ? this.text(`por.estimate.${e.status}By`, [e.decidedBy, this.fmt.dateTime(e.decidedAt)]) : this.text(e.status === "sent" && !e.decidable && this.may("repair.accept") ? "por.estimate.expired" : `por.estimate.${e.status}`, [this.fmt.day(e.validUntil)]),
				estimateState: !e ? "None" : e.status === "accepted" ? "Success" : e.status === "sent" ? "Warning" : "None"
			};
		}, (o) => `${o.number}: ${o.device}`);
	}
	private open(url: string) { window.open(url, "_blank", "noopener"); }
	onEstimate() { this.open(`${R}/repair-estimates/${(this.json("m").getProperty("/estimate") as Estimate).id}/pdf`); }
	onIntake() { this.open(`${R}/repairs/${this.id}/intake.pdf`); }
	onReport() { this.open(`${R}/repairs/${this.id}/report.pdf`); }
	onFile(event: Button$PressEvent) { this.open(`${R}/repair-files/${event.getSource().getBindingContext("m")!.getProperty("id") as string}/content`); }

	// ── Entscheidungen ──
	private ask(decision: string, more: object) {
		this.json("decide").setData({ decision, name: this.session().displayName, note: "", action: this.text(`por.do.repair.${decision}`), ...more });
		void this.openDialog("RepairDecision");
	}
	private askEstimate(decision: string) {
		const e = this.json("m").getProperty("/estimate") as Estimate;
		this.ask(decision, { path: `repairs/${this.id}/estimate-decision`, body: { estimateId: e.id, sha256: e.sha256 }, title: this.text("por.estimate.title", [String(e.revision)]), hint: this.text(decision === "accept" ? "por.estimate.acceptHint" : "por.estimate.rejectHint", [this.fmt.money(e.gross)]) });
	}
	onAccept() { this.askEstimate("accept"); }
	onReject() { this.askEstimate("reject"); }
	private askErasure(event: Button$PressEvent, decision: string) {
		const x = event.getSource().getBindingContext("m")!.getObject() as { id: string; subject: string };
		this.ask(decision, { path: `repair-erasures/${x.id}/decision`, body: {}, title: x.subject, hint: this.text(decision === "accept" ? "por.erasure.acceptHint" : "por.erasure.rejectHint") });
	}
	onAcceptErasure(event: Button$PressEvent) { this.askErasure(event, "accept"); }
	onRejectErasure(event: Button$PressEvent) { this.askErasure(event, "reject"); }
	async onDecide() {
		const { path, body, decision, name, note } = this.json("decide").getData() as { path: string; body: object; decision: string; name: string; note: string }, dialog = this.byId("decisionDialog") as Dialog;
		if (!name.trim()) { this.markMissing(dialog, ["name"]); return; }
		if (!(await this.run(() => request("POST", `${R}/${path}`, { ...body, decision, name, note }), dialog))) return;
		dialog.close();
		this.announce(this.text("por.done.repair"));
		await this.reload();
	}
}
