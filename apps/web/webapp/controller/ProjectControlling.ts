import type { Button$PressEvent } from "sap/m/Button";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { request } from "../service/Api";
import { decimal, input } from "./ContractBase";
import { etag, NONE, O, R } from "./ProjectBase";
import ProjectFinance from "./ProjectFinance";
import { openRecord, type Field } from "./RecordDialog";

export type Entry = Record<string, string> & { "@odata.etag": string };

/**
 * Risiken, offene Punkte und Änderungsanträge der Projektseite.
 * @namespace nexora.web.controller
 */
export default abstract class ProjectControlling extends ProjectFinance {
	protected ask(title: string, data: Record<string, unknown>, fields: Field[], save: (v: Record<string, unknown>) => Promise<unknown>, saveText = "save") { return this.after(openRecord(this, { title, data, fields, save, saveText: this.text(saveText) }).then((ok) => this.done(ok))); }
	private entry(event: ListItemBase$PressEvent) { return event.getSource().getBindingContext("m")!.getObject() as Entry; }
	private async record(set: string, title: string, row: Entry | undefined, data: Record<string, unknown>, fields: (people: { key: string; text: string }[]) => Field[], body: (v: Record<string, unknown>) => object, ...required: string[]) {
		let people = [NONE];
		if (!(await this.run(async () => { people = [NONE, ...await this.people()]; }))) return;
		const url = `${O}/${set}${row ? `(${row.ID})` : ""}`, match = row && etag(row["@odata.etag"]);
		await this.after(openRecord(this, {
			title: this.text(title), data, fields: fields(people), save: (v) => { this.require(v, ...required); return request(row ? "PATCH" : "POST", url, { ...(row ? {} : { ProjectID: this.projectId }), ...body(v) }, match); },
			...(row ? { remove: { text: this.text("delete"), action: () => request("DELETE", url, undefined, match) } } : {})
		}).then((ok) => this.done(ok)));
	}
	onAddRisk() { void this.editRisk(); }
	onRisk(event: ListItemBase$PressEvent) { void this.editRisk(this.entry(event)); }
	private editRisk(r?: Entry) {
		const scale = ["1", "2", "3", "4", "5"].map((key) => ({ key, text: `${key} ${this.text(`prj.scale.${key}`)}` }));
		return this.record("ProjectRisks", r ? "prj.risk.edit" : "prj.risk.add", r, { Kind: r?.Kind ?? "risk", Title: r?.Title ?? "", Description: r?.Description ?? "", Probability: String(r?.Probability ?? 3), Impact: String(r?.Impact ?? 3), Measure: r?.Measure ?? "", OwnerID: r?.OwnerID ?? "", DueOn: r?.DueOn ?? "", Status: r?.Status ?? "open" }, (people) => [
			{ name: "Title", label: "prj.title", required: true, group: "ma.g.what" }, { name: "Kind", label: "prj.risk.kind", type: "select", options: this.options("prj.riskKind.", ["risk", "chance"]) }, { name: "Description", label: "prj.description", type: "area" }, { name: "Probability", group: "ma.g.assessment", label: "prj.risk.probability", type: "select", options: scale }, { name: "Impact", label: "prj.risk.impact", type: "select", options: scale },
			{ name: "Measure", label: "prj.risk.measure", type: "area", group: "ma.g.follow" }, { name: "OwnerID", label: "prj.owner", type: "select", options: people }, { name: "DueOn", label: "prj.dueDay", type: "date" }, { name: "Status", label: "status", type: "select", options: this.options("prj.riskStatus.", ["open", "mitigated", "occurred", "closed"]) }
		], (v) => ({ ...v, Probability: this.number(v.Probability), Impact: this.number(v.Impact), OwnerID: v.OwnerID || null, DueOn: v.DueOn || null, partners: undefined, options: undefined }), "Title");
	}
	onAddIssue() { void this.editIssue(); }
	onIssue(event: ListItemBase$PressEvent) { void this.editIssue(this.entry(event)); }
	private editIssue(x?: Entry) {
		return this.record("ProjectIssues", x ? "prj.issue.edit" : "prj.issue.add", x, { Title: x?.Title ?? "", Description: x?.Description ?? "", OwnerID: x?.OwnerID ?? "", DueOn: x?.DueOn ?? "", Status: x?.Status ?? "open", Result: x?.Result ?? "" }, (people) => [
			{ name: "Title", label: "prj.title", required: true }, { name: "Description", label: "prj.description", type: "area" }, { name: "OwnerID", label: "prj.owner", type: "select", options: people }, { name: "DueOn", label: "prj.dueDay", type: "date" }, { name: "Status", label: "status", type: "select", options: this.options("prj.issueStatus.", ["open", "done"]) },
			{ name: "Result", label: "prj.issue.result", type: "area", required: true, visible: "${r>/Status} === 'done'" }
		], (v) => ({ ...v, OwnerID: v.OwnerID || null, DueOn: v.DueOn || null, partners: undefined, options: undefined }), "Title");
	}
	onAddChange() { void this.editChange(); }
	onEditChange(event: Button$PressEvent) { void this.editChange(this.buttonRow<Entry>(event, "m")); }
	private editChange(x?: Entry) {
		const internal = this.may("project.internal");
		return this.record("ProjectChanges", x ? "prj.change.edit" : "prj.change.add", x, { Title: x?.Title ?? "", Reason: x?.Reason ?? "", DaysEffect: String(x?.DaysEffect ?? 0), CostEffect: input(x?.CostEffect ?? "0"), RevenueEffect: input(x?.RevenueEffect ?? "0") }, () => [
			{ name: "Title", label: "prj.title", required: true }, { name: "Reason", label: "prj.change.reason", type: "area", required: true }, { name: "DaysEffect", label: "prj.change.daysEffect", type: "number" }, ...(internal ? [{ name: "CostEffect", label: "prj.change.cost", type: "number" as const }, { name: "RevenueEffect", label: "prj.budget.revenue", type: "number" as const }] : [])
		], (v) => ({ Title: v.Title, Reason: v.Reason, DaysEffect: this.number(v.DaysEffect), ...(internal ? { CostEffect: decimal(v.CostEffect) || "0", RevenueEffect: decimal(v.RevenueEffect) || "0" } : {}) }), "Title", "Reason");
	}
	onDecide(event: Button$PressEvent) {
		const c = this.buttonRow<Entry>(event, "m");
		void this.ask(`${this.text("prj.change.decide")}: ${c.Title}`, { decision: "approved", note: "" }, [{ name: "decision", label: "prj.change.decision", type: "select", options: this.options("prj.changeStatus.", ["approved", "rejected"]) }, { name: "note", label: "prj.change.note", type: "area", hint: "prj.change.noteHint" }], (v) => request("POST", `${R}/project-changes/${c.ID}/decision`, { decision: v.decision, note: v.note }, etag(c["@odata.etag"])));
	}
}
