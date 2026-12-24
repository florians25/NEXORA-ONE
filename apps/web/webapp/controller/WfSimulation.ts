import ManagedObject from "sap/ui/base/ManagedObject";
import Button from "sap/m/Button";
import MessageStrip from "sap/m/MessageStrip";
import Select from "sap/m/Select";
import Label from "sap/m/Label";
import HBox from "sap/m/HBox";
import VBox from "sap/m/VBox";
import Item from "sap/ui/core/Item";
import WorkflowGraph from "../control/WorkflowGraph";
import { request } from "../service/Api";
import { pick } from "../service/itsmTools";
import { type Catalog, type Definition, Describe, Grid, places } from "../service/workflowTools";
import type WfBase from "./WfBase";

export interface LogStep { stepId: string; kind: string; name?: string; result: string; detail: Record<string, unknown> }
interface Simulation { record: { id: string; number: string; title: string }; outcome: string; steps: LogStep[]; skipped: string[] }

/** Klartext zu einem Protokolleintrag, gemeinsam für Testlauf und Ausführung */
export function logText(owner: WfBase, x: Describe, s: LogStep): string {
	const d = s.detail ?? {}, t = (key: string, args?: string[]) => owner.text(key, args), list = (v: unknown) => (v as string[] | undefined ?? []).join(", ");
	if (d.error) return String(d.error);
	if (d.values) return Object.entries(d.values as Record<string, string>).map(([k, v]) => `${x.field(k)?.label ?? k}: ${v || "–"}`).join(", ");
	return [
		d.info && t(`wf.info.${String(d.info)}`), d.title && String(d.title), d.policy && String(d.policy), d.assignee && String(d.assignee), d.number && String(d.number), d.subject && String(d.subject), d.text && String(d.text), d.recipients && `${t("wf.recipients")}: ${list(d.recipients) || "–"}`,
		d.skipped ? t("wf.skippedPeople", [String(d.skipped as number)]) : "", d.mode && d.mode !== "live" ? t("wf.mailNotLive") : "", d.until && t("wf.until", [owner.formatter.dateTime(String(d.until))]), d.due && t("wf.until", [owner.formatter.dateTime(String(d.due))]), d.endpoint && String(d.endpoint),
		d.body ? JSON.stringify(d.body) : "", d.changed && list(d.changed)
	].filter(Boolean).join(" · ");
}

/** Testlauf: Datensatz wählen, Ergebnis je Schritt ansehen, Genehmigungen durchspielen. Es wird nichts geändert oder gesendet. */
export async function simulateDialog(owner: WfBase, catalog: Catalog, workflowId: string, definition: Definition) {
	const [recordId] = await pick(owner, {
		title: owner.text("wf.chooseRecord"),
		search: async (q) => (await request<{ value: { id: string; number: string; title: string }[] }>("GET", `/api/v1/workflows/records?${new URLSearchParams({ object: definition.object, search: q }).toString()}`)).value.map((r) => ({ id: r.id, title: r.title, description: r.number }))
	});
	if (!recordId) return;
	const text = new Describe(owner, catalog, definition.object), all = [...places(definition.steps)], box = new VBox({ renderType: "Bare" }).addStyleClass("nxStack"), answers: Record<string, boolean> = {};
	const grid = new Grid(owner, "simulation", { title: "wf.result", columns: [{ label: "wf.step", width: "14rem" }, { label: "wf.outcome", width: "9rem" }, { label: "details" }] });
	const run = async () => {
		const r = await request<Simulation>("POST", `/api/v1/workflows/${workflowId}/simulate`, { recordId, definition, approvals: answers });
		const type = r.outcome === "failed" ? "Error" : r.outcome === "not_started" ? "Warning" : "Success", mark = new Map(r.steps.map((s) => [s.stepId, s.result === "failed" ? "wfBad" : "wfDone"]));
		for (const item of box.removeAllItems()) if (item !== grid.table) item.destroy();
		box.addItem(new MessageStrip({ type, showIcon: true, text: owner.text(`wf.sim.${r.outcome}`) }));
		for (const p of all.filter((x) => x.step.kind === "approval" && mark.has(x.step.id))) {
			const select = new Select({ selectedKey: String(answers[p.step.id] ?? true), items: [new Item({ key: "true", text: owner.text("wf.approved") }), new Item({ key: "false", text: owner.text("wf.rejected") })], change: () => { answers[p.step.id] = select.getSelectedKey() === "true"; void owner.run(run); } });
			box.addItem(new HBox({ alignItems: "Center", wrap: "Wrap", items: [new Label({ text: ManagedObject.escapeSettingsValue(owner.text("wf.assume", [text.title(p.step)])) as string, labelFor: select }), select] }).addStyleClass("nxRow"));
		}
		grid.show(r.steps.map((s) => ({ cells: [s.stepId === "condition" ? owner.text("wf.condition") : text.title(all.find((p) => p.step.id === s.stepId)?.step ?? { id: "", kind: s.kind, config: {} }), owner.status("wf.result.", s.result), logText(owner, text, s)] })));
		box.addItem(grid.table);
		box.addItem(new WorkflowGraph({ steps: text.graph(definition, (id) => mark.get(id) ?? (id === "trigger" ? "wfDone" : "nxMapOff")), label: owner.text("wf.overviewLabel"), endLabel: owner.text("wf.end") } as object));
	};
	if (!(await owner.run(run))) { grid.table.destroy(); box.destroy(); return; }
	owner.show(owner.text("wf.testRun"), [new MessageStrip({ type: "Information", showIcon: true, text: owner.text("wf.simHint") }), box], [new Button({ text: owner.text("wf.otherRecord"), press: () => { (box.getParent()!.getParent() as unknown as { close(): void }).close(); setTimeout(() => void simulateDialog(owner, catalog, workflowId, definition), 400); } })], "62rem");
}
