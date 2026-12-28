import Button from "sap/m/Button";
import MessageBox from "sap/m/MessageBox";
import HBox from "sap/m/HBox";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import Menu from "sap/m/Menu";
import MenuButton from "sap/m/MenuButton";
import MenuItem from "sap/m/MenuItem";
import ObjectIdentifier from "sap/m/ObjectIdentifier";
import ObjectStatus from "sap/m/ObjectStatus";
import type VBox from "sap/m/VBox";
import type Event from "sap/ui/base/Event";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import Kpi from "../control/Kpi";
import { ApiError, request } from "../service/Api";
import { etag, plain } from "../service/itsmTools";
import { type Period, periodText } from "../service/period";
import { ConditionEditor } from "../service/conditionEditor";
import { branches, type Catalog, type Definition, Describe, Grid, type Issue, newId, type Place, places, type Step } from "../service/workflowTools";
import { openRecord } from "./RecordDialog";
import WfBase, { R } from "./WfBase";
import { simulateDialog } from "./WfSimulation";
import { editStep, editTrigger } from "./WfStepDialog";

interface Version { number: number; note: string; publishedByName: string; createdAt: string; definition: Definition }
interface Data {
	id: string; version: number; name: string; description: string; active: boolean; archived: boolean; currentVersion: number | null; changed: boolean | null; nextRunAt: string | null; runs: number; failed: number; open: number; lastRunAt: string | null; publisherActive: boolean;
	period: Period; definition: Definition; issues: Issue[]; versions: Version[];
}

/**
 * Ablauf bearbeiten: Auslöser, Bedingung, Schritte als Liste und Grafik. Jede Änderung speichert den Arbeitsstand; live geht nur, was veröffentlicht wird.
 * @namespace nexora.web.controller
 */
export default class WfEditor extends WfBase {
	private key = "";
	private data: Data;
	private cat: Catalog;
	private steps: Grid;
	private versions: Grid;

	onInit() {
		this.setJson("w", { state: "loading", issues: [] });
		const add = new MenuButton(this.createId("addStep"), { text: this.text("wf.addStep"), icon: "sap-icon://add", type: "Transparent", visible: "{= !!${w>/editable} }", menu: this.kindMenu((kind) => this.insert(kind, this.data.definition.steps, this.data.definition.steps.length)) });
		this.steps = new Grid(this, "steps", { title: "wf.steps", noData: "wf.noSteps", buttons: [add], columns: [{ label: "wf.step", width: "15rem" }, { label: "wf.what" }, { label: "wf.check", width: "9rem", low: true }, { label: "actions", width: "8rem", end: true }] });
		(this.byId("stepsBox") as VBox).addItem(this.steps.table);
		this.versions = new Grid(this, "versions", { title: "wf.versions", noData: "wf.neverPublished", columns: [{ label: "wf.version" }, { label: "wf.note" }, { label: "wf.publishedBy", width: "12rem" }, { label: "wf.publishedAt", width: "11rem" }] });
		(this.byId("versionsBox") as VBox).addItem(this.versions.table);
		this.router().getRoute("wfEditor")!.attachPatternMatched((event: Route$PatternMatchedEvent) => { this.key = (event.getParameter("arguments") as { id: string }).id; void this.load(); });
	}
	onNavBack() { this.router().navTo("wfCenter", { tab: "workflows" }); }
	private async load() {
		const id = this.key;
		if (!/^[0-9a-f-]{36}$/i.test(id)) { this.json("w").setProperty("/state", "missing"); return; }
		try {
			const [data, cat] = await Promise.all([request<Data>("GET", `${R}/workflows/${id}`), this.catalog()]);
			if (id !== this.key) return;
			this.data = data; this.cat = cat;
			this.draw();
		} catch (e) { if (e instanceof ApiError && e.status === 404) this.json("w").setProperty("/state", "missing"); else this.showError(e); }
	}
	private object() { return this.cat.objects.find((o) => o.key === this.data.definition.object) ?? this.cat.objects[0]; }
	private editable() { return this.may("workflow.write") && !this.data.archived; }

	private draw() {
		const d = this.data, def = d.definition, text = new Describe(this, this.cat, def.object), all = [...places(def.steps)], editable = this.editable();
		const errors = d.issues.filter((i) => i.level === "error"), status = d.archived ? "archived" : d.active ? "live" : d.currentVersion ? "off" : "draft";
		const where = (id: string) => { const n = all.findIndex((p) => p.step.id === id); return n >= 0 ? `${n + 1}. ${text.title(all[n].step)}` : id === "condition" ? this.text("wf.condition") : this.text("wf.trigger"); };
		const mark = (id: string) => (errors.some((i) => i.step === id) ? "wfBad" : d.issues.some((i) => i.step === id) ? "nxMapWarn" : "");
		this.json("w").setData({
			state: "ready", ...d, definition: null, versions: null, editable, errors: errors.length, statusText: this.text(`wf.status.${status}`), statusState: status === "live" ? "Success" : "None", objectText: this.object().label, triggerText: text.trigger(def), conditionText: text.expr(def.condition),
			issues: d.issues.map((i) => ({ ...i, where: [where(i.step), i.detail && (text.field(i.detail)?.label ?? i.detail)].filter(Boolean).join(" · ") })), graph: text.graph(def, mark)
		});
		this.steps.show(all.map((p, n) => {
			const issues = d.issues.filter((i) => i.step === p.step.id), worst = issues.find((i) => i.level === "error") ?? issues[0];
			const branch = p.parent ? this.text(p.parent.kind === "approval" ? (p.branch === "then" ? "wf.approved" : "wf.rejected") : p.branch === "then" ? "wf.yes" : "wf.no") : "";
			const name = new ObjectIdentifier().setTitle(`${n + 1}. ${text.title(p.step)}`).setText(p.parent ? this.text("wf.inBranch", [branch, String(all.findIndex((x) => x.step === p.parent) + 1)]) : p.step.name ? this.text(`wf.kind.${p.step.kind}`) : "");
			for (let i = 0; i < Math.min(p.depth, 4); i++) name.addStyleClass(`wfDepth${i + 1}`);
			return { cells: [name, text.step(p.step), worst ? new ObjectStatus({ text: this.text(worst.level === "error" ? "wf.mustFix" : "wf.shouldCheck"), state: worst.level === "error" ? "Error" : "Warning" }) : new ObjectStatus({ text: this.text("wf.fine"), state: "Success" }), this.rowActions(p, n + 1, editable)] };
		}));
		this.versions.show(d.versions.map((v) => ({ cells: [`${this.text("wf.version")} ${v.number}`, v.note, v.publishedByName, this.formatter.dateTime(v.createdAt)], sub: v.number === d.currentVersion ? this.text(d.active ? "wf.versionLive" : "wf.versionCurrent") : "", press: () => void this.showVersion(v) })));
		const kpis = this.byId("kpis") as VBox, runs = (status?: string) => () => this.router().navTo("wfCenter", { tab: "runs", "?query": { workflow: d.id, ...(status ? { status } : {}) } });
		kpis.destroyItems();
		const add = (label: string, value: string, hint = "", state = "None", press?: () => void) => kpis.addItem(new Kpi({ label: this.text(label), value, hint, state, ...(press ? { press } : {}) } as object));
		add("wf.kpi.runs", String(d.runs), periodText(this, d.period), "None", runs()); add("wf.kpi.open", String(d.open), "", "None", runs("waiting")); add("wf.kpi.failed", String(d.failed), "", d.failed ? "Error" : "None", runs("failed"));
		if (d.nextRunAt && d.active) add("wf.kpi.next", this.formatter.dateTime(d.nextRunAt)); else add("wf.kpi.last", d.lastRunAt ? this.formatter.dateTime(d.lastRunAt) : "–");
	}
	private rowActions(p: Place, n: number, editable: boolean) {
		const open = new Button({ icon: editable ? "sap-icon://edit" : "sap-icon://display", type: "Transparent", tooltip: this.text(editable ? "wf.editStep" : "wf.showStep", [String(n)]), press: () => void this.edit(p.step) });
		if (!editable) return open;
		const move = (to: number) => () => void this.change(() => { p.list.splice(p.index, 1); p.list.splice(to, 0, p.step); });
		const item = (text: string, icon: string, press: () => void, enabled = true) => new MenuItem({ text: this.text(text), icon: `sap-icon://${icon}`, enabled, press });
		const adding = (text: string, list: () => Step[], at: () => number) => new MenuItem({ text: this.text(text), icon: "sap-icon://add", items: this.kinds((kind) => this.insert(kind, list(), at())) });
		return new HBox({ items: [open, new MenuButton({ icon: "sap-icon://overflow", type: "Transparent", tooltip: this.text("wf.stepMenu", [String(n)]), menu: new Menu({ items: [
			adding("wf.addAfter", () => p.list, () => p.index + 1),
			...(branches(p.step.kind) ? [adding(p.step.kind === "approval" ? "wf.addApproved" : "wf.addYes", () => (p.step.then ??= []), () => p.step.then!.length), adding(p.step.kind === "approval" ? "wf.addRejected" : "wf.addNo", () => (p.step.else ??= []), () => p.step.else!.length)] : []),
			item("wf.moveUp", "navigation-up-arrow", move(p.index - 1), p.index > 0), item("wf.moveDown", "navigation-down-arrow", move(p.index + 1), p.index < p.list.length - 1), item("wf.removeStep", "delete", () => void this.remove(p))
		] }) })] });
	}
	private kinds(press: (kind: string) => void) { return ["branch", "wait", "approval", "task", "ticket", "update", "note", "notify", "email", "webhook", "end"].map((kind) => new MenuItem({ text: this.text(`wf.kind.${kind}`), press: () => press(kind) })); }
	private kindMenu(press: (kind: string) => void) { return new Menu({ items: this.kinds(press) }); }

	/** Ändert den Arbeitsstand und speichert ihn. Misslingt das, gilt wieder der gespeicherte Stand. */
	private async change(action: () => unknown, name = this.data.name, description = this.data.description) {
		const before = JSON.stringify(this.data.definition), focus = document.activeElement?.id;
		action();
		const ok = await this.run(async () => {
			const saved = await request<{ version: number; issues: Issue[] }>("PUT", `${R}/workflows/${this.key}`, { name, description, definition: this.data.definition }, etag(this.data.version));
			Object.assign(this.data, saved, { name, description, changed: this.data.currentVersion ? JSON.stringify(this.data.definition) !== JSON.stringify(this.data.versions.find((v) => v.number === this.data.currentVersion)?.definition) : null });
		});
		if (!ok) this.data.definition = JSON.parse(before) as Definition;
		this.draw();
		if (focus) setTimeout(() => { if (document.activeElement === document.body) (document.getElementById(focus) ?? this.steps.table.getDomRef() as HTMLElement | null)?.focus(); }, 0);
	}
	private insert(kind: string, list: Step[], at: number) {
		if (!this.object().actions.find((a) => a.kind === kind)?.allowed) { MessageBox.information(this.text("wf.kindUnavailable")); return; }
		const step: Step = { id: newId(this.data.definition), kind, config: {}, ...(branches(kind) ? { then: [], else: [] } : {}) };
		if (kind === "end") { void this.change(() => list.splice(at, 0, step)); return; }
		void editStep(this, this.cat, this.object(), step, false).then((ok) => { if (ok) return this.change(() => list.splice(at, 0, step)); });
	}
	private async edit(step: Step) {
		const copy = JSON.parse(JSON.stringify(step)) as Step;
		if (await editStep(this, this.cat, this.object(), copy, !this.editable()) && this.editable()) await this.change(() => Object.assign(step, { name: copy.name, config: copy.config, ...(copy.kind === "branch" ? { when: copy.when } : {}) }));
	}
	private async remove(p: Place) {
		const inner = [...places([p.step])].length - 1;
		if (!inner || await this.confirm(this.text("wf.removeStepConfirm", [String(inner)]))) await this.change(() => p.list.splice(p.index, 1));
	}
	async onTrigger() { const copy = JSON.parse(JSON.stringify(this.data.definition)) as Definition; if (await editTrigger(this, this.cat, copy)) await this.change(() => Object.assign(this.data.definition, { object: copy.object, trigger: copy.trigger })); }
	async onCondition() {
		const editor = new ConditionEditor(this, this.cat, this.object(), this.data.definition.condition);
		if (await openRecord(this, { title: this.text("wf.condition"), saveText: this.text("wf.apply"), wide: true, fields: [], data: {}, extra: [editor.content], save: () => Promise.resolve() })) await this.change(() => { this.data.definition.condition = editor.value(); });
	}
	private goto(id: string) {
		if (id === "trigger") { if (this.editable()) void this.onTrigger(); return; }
		if (id === "condition") { if (this.editable()) void this.onCondition(); return; }
		const found = [...places(this.data.definition.steps)].find((p) => p.step.id === id);
		if (found) void this.edit(found.step);
	}
	onGraphStep(event: Event<{ id: string }>) { this.goto(event.getParameter("id")!); }
	onIssue(event: ListItemBase$PressEvent) { this.goto(event.getSource().getBindingContext("w")!.getProperty("step") as string); }

	async onRename() {
		let next = { name: "", description: "" };
		if (await openRecord(this, { title: this.text("edit"), fields: [{ name: "name", label: "name", required: true, maxLength: 100 }, { name: "description", label: "description", type: "area", maxLength: 1000 }], data: { name: this.data.name, description: this.data.description }, save: (d) => { next = d as unknown as typeof next; return Promise.resolve(); } }))
			await this.change(() => undefined, next.name, next.description);
	}
	async onPublish() {
		if (await openRecord(this, { title: this.text("wf.publish"), saveText: this.text("wf.publish"), extra: [plain(this.text("wf.publishHint"), "nxMuted")], fields: [{ name: "note", label: "wf.note", maxLength: 500, hint: "wf.noteHint" }], data: { note: "" }, save: (d) => request("POST", `${R}/workflows/${this.key}/publish`, { note: d.note }, etag(this.data.version)) })) { this.toast("wf.published"); await this.load(); }
	}
	private async state(body: object) { await this.run(() => request("POST", `${R}/workflows/${this.key}/state`, body, etag(this.data.version))); await this.load(); }
	onToggle() { void this.state({ active: !this.data.active }); }
	async onArchive() { if (this.data.archived || await this.confirm(this.text("wf.archiveConfirm"))) await this.state({ archived: !this.data.archived }); }
	onSimulate() { void simulateDialog(this, this.cat, this.key, this.data.definition); }
	private async showVersion(v: Version) {
		const text = new Describe(this, this.cat, v.definition.object), line = (label: string, value: string) => plain(`${this.text(label)}: ${value}`);
		const dialog = this.show(`${this.text("wf.version")} ${v.number}`, [
			line("wf.trigger", text.trigger(v.definition)), line("wf.condition", text.expr(v.definition.condition)), ...[...places(v.definition.steps)].map((p, i) => plain(`${i + 1}. ${text.title(p.step)}${text.step(p.step) ? `: ${text.step(p.step)}` : ""}`)), ...(v.note ? [line("wf.note", v.note)] : [])
		], this.editable() ? [new Button({ text: this.text("wf.takeOver"), press: () => { dialog.close(); void this.change(() => { this.data.definition = JSON.parse(JSON.stringify(v.definition)) as Definition; }); } })] : []);
		return Promise.resolve();
	}
}
