import type { Versioned } from "./FinanceBase";
import { pathSteps } from "../service/shownTab";
import PrivacyCase from "./PrivacyCase";
import { toInstant, toLocal } from "./RecordDialog";

interface Incident extends Versioned {
	status: string; title: string; description: string; role: string; occurredAt: string | null; knownAt: string; deadlineAt: string; categories: string[]; affectedGroups: string; affectedCount: number | null; dataCategories: string; consequences: string; measures: string;
	risk: string; decision: string; decisionReason: string; reportedAt: string | null; notifySubjects: string; subjectsReason: string; subjectsNotifiedAt: string | null; assigneeId: string | null;
}

/**
 * Datenschutzvorfall: 72-Stunden-Uhr, Bewertung, Meldeentscheidung, Meldung, Abschluss.
 * @namespace nexora.web.controller
 */
export default class PrivacyIncident extends PrivacyCase<Incident> {
	protected path = "incidents" as const;

	onInit() { this.start("privacyIncident", ["incidentCard", "assessmentCard"]); }
	protected extend(x: Incident) {
		const open = x.status === "open", decided = x.decision !== "open" && x.notifySubjects !== "open";
		const reported = !!x.reportedAt, silent = x.decision === "no_report";
		return Promise.resolve({
			steps: pathSteps(this, "mc.incident.", ["known", "assessed", "decided", "reported", "closed"], !open ? 4 : reported ? 3 : x.decision !== "open" ? 2 : x.risk !== "unknown" ? 1 : 0, silent ? ["reported"] : [], open ? "current" : "done"),
			mayDecide: open && x.risk !== "unknown", needsRisk: open && x.risk === "unknown", mayReport: open && x.decision === "report" && !x.reportedAt, mayNotify: open && x.notifySubjects === "yes" && !x.subjectsNotifiedAt,
			mayClose: open && decided && (x.decision === "no_report" || !!x.reportedAt) && (x.notifySubjects === "no" || !!x.subjectsNotifiedAt),
			// Die Uhr hält mit der Meldung oder der Entscheidung gegen eine Meldung an
			stopped: x.reportedAt ?? (x.decision === "no_report" ? ((x as unknown as { decidedAt: string }).decidedAt) : "")
		});
	}
	onEdit() {
		const x = this.current();
		void (async () => {
			let people: { key: string; text: string }[] = [];
			if (!(await this.run(async () => { people = await this.people(); }))) return;
			const area = (name: string, maxLength = 1000) => ({ name, label: `doc.f.${name}`, type: "area" as const, maxLength });
			this.step({
				title: this.text("doc.editIncident"),
				data: { title: x.title, description: x.description, role: x.role, knownAt: toLocal(x.knownAt), occurredAt: x.occurredAt ? toLocal(x.occurredAt) : "", categories: x.categories, affectedGroups: x.affectedGroups, affectedCount: x.affectedCount === null ? "" : String(x.affectedCount), dataCategories: x.dataCategories, consequences: x.consequences, measures: x.measures, risk: x.risk, assigneeId: x.assigneeId ?? "" },
				numbers: ["affectedCount"],
				fields: [
					{ name: "title", group: "mc.g.incident", label: "doc.title", required: true }, { name: "description", label: "description", type: "area", maxLength: 10000 }, { name: "role", label: "doc.roleLabel", type: "select", required: true, options: this.options("doc.role.", ["controller", "processor"]) },
					{ name: "knownAt", label: "doc.knownAt", type: "datetime", required: true }, { name: "occurredAt", label: "doc.occurredAt", type: "datetime" }, { name: "categories", group: "mc.g.affected", label: "doc.breachLabel", type: "multi", options: this.options("doc.breach.", ["confidentiality", "integrity", "availability"]) },
					area("affectedGroups"), { name: "affectedCount", label: "doc.f.affectedCount", type: "number" }, area("dataCategories"), area("consequences", 5000), area("measures", 5000), { name: "risk", group: "mc.g.classification", label: "doc.riskLabel", type: "select", required: true, options: this.options("doc.risk.", ["unknown", "none", "risk", "high"]) }, { name: "assigneeId", label: "assignee", type: "select", options: people }
				],
				save: (v) => this.change({
					title: v.title, description: v.description ?? "", role: v.role, occurredAt: toInstant(v.occurredAt) ?? null, categories: v.categories ?? [], affectedGroups: v.affectedGroups ?? "", affectedCount: v.affectedCount ? Number(v.affectedCount) : null, dataCategories: v.dataCategories ?? "", consequences: v.consequences ?? "", measures: v.measures ?? "",
					// Nur eine echte Änderung stellt die Uhr neu
					risk: v.risk, assigneeId: (v.assigneeId as string) || null, ...(v.knownAt !== toLocal(x.knownAt) ? { knownAt: toInstant(v.knownAt) } : {})
				})
			});
		})();
	}
	onDecide() {
		const x = this.current();
		this.step({
			title: this.text("doc.decide"), data: { hint: this.text("doc.decideHint"), decision: x.decision === "open" ? "report" : x.decision, reason: x.decisionReason, notifySubjects: x.notifySubjects === "open" ? (x.risk === "high" ? "yes" : "no") : x.notifySubjects, subjectsReason: x.subjectsReason },
			fields: [
				{ name: "hint", label: "fin.important", type: "strip" }, { name: "decision", label: "doc.decisionLabel", type: "select", required: true, options: this.options("doc.decision.", ["report", "no_report"]) }, { name: "reason", label: "fin.reason", type: "area", required: true, maxLength: 5000 },
				{ name: "notifySubjects", label: "doc.notifyLabel", type: "select", required: true, options: this.options("doc.notify.", ["yes", "no"]) }, { name: "subjectsReason", label: "doc.subjectsReason", type: "area", visible: "${r>/notifySubjects} === 'no'", maxLength: 5000 }
			],
			save: (v) => this.post("decision", { decision: v.decision, reason: v.reason, notifySubjects: v.notifySubjects, subjectsReason: v.subjectsReason ?? "" })
		});
	}
	private reported(target: "authority" | "subjects") {
		const x = this.current(), late = target === "authority" && new Date(x.deadlineAt).getTime() < Date.now();
		this.step({
			title: this.text(`doc.reported.${target}`), data: { hint: this.text("doc.reportHint"), at: toLocal(Date.now()), reference: "", lateReason: "" },
			fields: [
				{ name: "hint", label: "fin.important", type: "strip" }, { name: "at", label: "doc.at", type: "datetime", required: true }, ...(target === "authority" ? [{ name: "reference", label: "doc.reference" }] : []),
				...(late ? [{ name: "lateReason", label: "doc.lateReason", type: "area" as const, maxLength: 2000 }] : [])
			],
			save: (v) => this.post("reported", { target, at: toInstant(v.at), ...(v.reference ? { reference: v.reference } : {}), ...(v.lateReason ? { lateReason: v.lateReason } : {}) })
		});
	}
	onReported() { this.reported("authority"); }
	onNotified() { this.reported("subjects"); }
	onClose() { void this.confirm(this.text("doc.closeIncident"), this.text("doc.closeCase")).then((ok) => { if (ok) void this.run(() => this.post("close")).then(() => this.load()); }); }
}
