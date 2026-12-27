import type { Button$PressEvent } from "sap/m/Button";
import type Dialog from "sap/m/Dialog";
import MessageToast from "sap/m/MessageToast";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import type { GanttRow } from "../control/Gantt";
import type { Dependency, Overview, Plan, PlanItem, PlanRow, ProjectHead, TaskCard } from "../model/projectTypes";
import { request } from "../service/Api";
import { addDays } from "../service/dates";
import { etag, R } from "./ProjectBase";
import ProjectPlanFiles from "./ProjectPlanFiles";
import type ProjectBoard from "./ProjectBoard";

const FINAL = ["done", "cancelled"];
const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
export type ProjectData = Overview & { head: ProjectHead; mayWrite: boolean; state: string };

/**
 * Strukturplan der Projektseite: Balkenplan, Tabelle, Board und der Dialog eines Vorgangs.
 * @namespace nexora.web.controller
 */
export default abstract class ProjectPlanning extends ProjectPlanFiles {
	protected board: ProjectBoard | undefined;
	private itemId = "";
	private zoomed = "";

	protected abstract acceptance(item?: PlanItem): Promise<void>;
	protected data() { return this.json("p").getData() as ProjectData; }
	protected plan() { return this.json("l").getData() as Plan & { rows: PlanRow[]; dependencies: Dependency[]; view: string }; }
	/** Führt eine Änderung aus und zeigt danach immer den tatsächlichen Stand. */
	protected async change(action: () => Promise<unknown>) {
		if (await this.run(action)) this.toast();
		await this.load();
	}
	protected async after(saved: Promise<boolean>) { if (await saved) await this.load(); }

	protected showPlan(plan: Plan, status: string, compared: Awaited<ReturnType<ProjectPlanFiles["loadComparison"]>>) {
		const running = status === "active" || status === "on_hold", byParent = (parent: string | null) => plan.items.filter((i) => i.parentId === parent), rows: PlanRow[] = [], name = new Map(plan.items.map((i) => [i.id, i.name]));
		const walk = (parent: string | null, depth: number, prefix: string) => byParent(parent).forEach((i, n) => {
			const number = `${prefix}${n + 1}`, late = running && !!i.end && !FINAL.includes(i.status) && i.end < plan.today;
			rows.push({ ...i, difference: this.difference(compared.changes.get(i.id)), daysLate: compared.changes.get(i.id)?.days ?? 0, depth, number, late, children: byParent(i.id).length, before: plan.dependencies.filter((d) => d.toId === i.id).map((d) => `${name.get(d.fromId)} (${this.text(`prj.depShort.${d.type}`)}${d.lagDays ? ` ${d.lagDays > 0 ? "+" : ""}${d.lagDays}` : ""})`).join(", ") });
			walk(i.id, depth + 1, `${number}.`);
		});
		walk(null, 0, "");
		const write = this.data().mayWrite;
		const gantt: GanttRow[] = rows.filter((r) => r.status !== "cancelled").map((r) => ({
			id: r.id, name: r.name, depth: r.depth, kind: r.kind, start: r.start, end: r.end, progress: r.progress, critical: r.critical && r.status !== "done", late: r.late, done: r.status === "done", movable: write && (r.kind === "task" || r.kind === "milestone") && r.status !== "done", person: r.assignee ?? "",
			dates: r.kind === "milestone" ? this.pf.day(r.end) : `${this.pf.day(r.start)} – ${this.pf.day(r.end)}`,
			baseStart: compared.changes.get(r.id)?.baseStart, baseEnd: compared.changes.get(r.id)?.baseEnd,
			state: [r.difference, this.pf.itemStatus.call(this, r.status), `${r.progress} %`, r.critical && r.status !== "done" ? this.text("prj.critical") : "", r.late ? this.text("prj.overdue") : "", r.before ? `${this.text("prj.dep.before")}: ${r.before}` : ""].filter(Boolean).join(", ")
		}));
		const last = rows.reduce((d, r) => (r.end && r.end > d ? r.end : d), plan.due ?? plan.start), first = [...rows.map((r) => r.start), ...[...compared.changes.values()].map((x) => x.baseStart)].reduce<string>((d, start) => (start && start < d ? start : d), plan.start);
		// Liegt heute weit außerhalb, würde der Plan sonst zu einem Strich schrumpfen
		const from = addDays(first, -3), to = addDays(plan.today > last && days(last, plan.today) < 60 ? plan.today : last, 28), span = days(from, to);
		if (this.zoomed !== this.projectId) { this.zoomed = this.projectId; this.json("l").setProperty("/zoom", span <= 45 ? "day" : span <= 240 ? "week" : "month"); }
		const cards = plan.items.filter((i) => i.kind === "task" && i.status !== "cancelled").map((i): TaskCard => ({ ...i, late: running && !!i.end && i.status !== "done" && i.end < plan.today, projectId: this.projectId, parent: i.parentId ? name.get(i.parentId) ?? null : null, mine: i.assigneeId === this.session().id }));
		this.json("l").setSizeLimit(2000);
		this.patchModel("l", {
			...plan, baselines: compared.baselines, compare: compared.compare, compareText: compared.compareText, due: plan.due ?? "", rows, gantt, milestones: rows.filter((r) => r.kind === "milestone" && r.status !== "cancelled"), edges: plan.dependencies.map((d) => ({ from: d.fromId, to: d.toId, type: d.type })), from, to,
			texts: { task: this.text("prj.item.name"), dates: this.text("prj.dates"), state: this.text("prj.state"), today: this.text("day.today"), due: this.text("prj.due"), months: Array.from({ length: 12 }, (_, i) => new Intl.DateTimeFormat(document.documentElement.lang || "de", { month: "long", timeZone: "UTC" }).format(Date.UTC(2026, i, 1))) }
		});
		this.board?.load(cards);
		if (this.itemId) this.refreshItem();
	}
	onPlanView() { this.router().navTo("project", { id: this.projectId, "?query": this.plan().view === "gantt" ? {} : { view: this.plan().view } }, true); }

	// ── Balkenplan ──
	private item(id: string) { return this.plan().items.find((i) => i.id === id); }
	onGanttOpen(event: Event<{ id: string }>) { this.showItem(event.getParameter("id")!); }
	/** Schnelle Tastenfolgen laufen nacheinander, jede auf dem Stand, den die vorige hinterlassen hat */
	private moving: Promise<void> = Promise.resolve();
	private inTurn(step: () => Promise<void>) { this.moving = this.moving.then(step, step); }
	onGanttMove(event: Event<{ id: string; days: number }>) { const { id, days } = event.getParameters() as { id: string; days: number }; this.inTurn(() => this.ganttMove(id, days)); }
	onGanttResize(event: Event<{ id: string; days: number }>) { const { id, days } = event.getParameters() as { id: string; days: number }; this.inTurn(() => this.ganttResize(id, days)); }
	/** Verschieben setzt „frühestens ab“; Vorgänger und Arbeitstage gelten weiterhin */
	private async ganttMove(id: string, by: number) {
		const item = this.item(id);
		if (!item?.start) return;
		let wanted = addDays(item.start, by);
		// Über arbeitsfreie Tage hinweg, sonst bliebe ein Schritt nach links am Wochenende hängen
		for (let i = 0; i < 14 && this.plan().freeDays.includes(wanted); i++) wanted = addDays(wanted, Math.sign(by));
		if (!(await this.run(() => request("PATCH", `${R}/project-items/${item.id}`, { notBefore: wanted }, etag(item.etag))))) { await this.load(); return; }
		await this.load();
		const start = this.item(item.id)?.start;
		MessageToast.show(start === wanted ? this.text("prj.gantt.moved", [item.name, this.pf.day(start)]) : this.text("prj.gantt.held", [item.name, this.pf.day(start)]), { duration: 5000 });
	}
	private async ganttResize(id: string, by: number) {
		const item = this.item(id);
		if (!item?.start || !item.end) return;
		let duration = item.durationDays;
		if (Math.abs(by) === 1) duration += by;
		else { duration = 0; for (let d = item.start; d <= addDays(item.end, by); d = addDays(d, 1)) if (!this.plan().freeDays.includes(d)) duration++; }
		if (duration < 1) return;
		if (await this.run(() => request("PATCH", `${R}/project-items/${item.id}`, { durationDays: duration }, etag(item.etag)))) MessageToast.show(this.text("prj.gantt.resized", [item.name, String(duration)]));
		await this.load();
	}

	// ── Vorgang ──
	onAddItem(event: Button$PressEvent) {
		this.openMenu(event.getSource(), (["phase", "package", "task", "milestone"] as const).map((kind) => [this.text(`prj.kind.${kind}`), () => void this.after(this.editPlanItem(this.projectId, this.plan().items, kind))]));
	}
	onPlanRow(event: ListItemBase$PressEvent) { this.showItem((event.getSource().getBindingContext("l")!.getObject() as PlanRow).id); }
	protected showItem(id: string) {
		if (!this.item(id)) return;
		this.itemId = id;
		this.refreshItem();
		void this.openDialog("ProjectItem");
	}
	/** Nach jeder Änderung steht im geöffneten Dialog wieder der tatsächliche Stand. */
	private refreshItem() {
		const i = this.item(this.itemId), p = this.data();
		if (!i) { (this.byId("projectItem") as Dialog | undefined)?.close(); return; }
		const leaf = i.kind === "task" || i.kind === "milestone", open = p.status !== "completed" && p.status !== "cancelled" && !p.template, name = (id: string) => this.item(id)?.name ?? "";
		this.json("i").setData({
			...i, leaf, mayWrite: p.mayWrite, mayReport: leaf && open && this.mayReport(i), mayTrack: i.kind === "task" && p.status === "active" && i.status !== "done" && i.status !== "cancelled" && this.may("time.track"), mayAccept: p.mayWrite && i.kind === "milestone" && i.status === "done" && !!p.partnerId,
			links: this.plan().dependencies.filter((d) => d.toId === i.id || d.fromId === i.id).map((d) => ({
				...d, mayWrite: p.mayWrite, name: name(d.toId === i.id ? d.fromId : d.toId), direction: this.text(d.toId === i.id ? "prj.dep.before" : "prj.dep.after"), typeText: `${this.pf.dependency.call(this, d.type)}${d.lagDays ? `, ${this.text("prj.days", [String(d.lagDays)])}` : ""}`
			}))
		});
	}
	private current() { return this.json("i").getData() as PlanItem; }
	onItemClosed() {
		this.itemId = "";
		if (!this.json("ui").getProperty("/item")) return;
		this.json("ui").setProperty("/item", "");
		// Wer inzwischen weitergegangen ist, wird nicht zurückgeholt
		if (this.here()) this.onPlanView();
	}
	/** Die Adresszeile zählt: Der HashChanger erfährt einen Wechsel erst mit dem nächsten Ereignis. */
	protected here() { return window.location.hash.startsWith(`#/projects/${this.projectId}`); }
	onCloseItem() { (this.byId("projectItem") as Dialog).close(); }
	onReportItem() { void this.after(this.reportItem(this.current())); }
	onEditItem() { const i = this.current(); void this.after(this.editPlanItem(this.projectId, this.plan().items, i.kind, i)); }
	onTrackItem() { this.trackTask({ projectId: this.projectId, id: this.current().id }); }
	onAcceptItem() { void this.acceptance(this.current()); }
	onAddDependency() { void this.after(this.addDependencyDialog(this.projectId, this.plan().items, this.plan().dependencies, this.current())); }
	onRemoveDependency(event: Button$PressEvent) { const d = this.buttonRow<Dependency>(event, "i"); void this.change(() => request("DELETE", `${R}/project-dependencies/${d.id}`, undefined, etag(d.etag))); }
	onItemMenu(event: Button$PressEvent) {
		const i = this.current(), rows = this.plan().rows.filter((r) => r.parentId === i.parentId), at = rows.findIndex((r) => r.id === i.id), text = (key: string) => this.text(key);
		const add = (kind: PlanItem["kind"]): [string, () => void] => [`${text("prj.item.addIn")}: ${text(`prj.kind.${kind}`)}`, () => void this.after(this.editPlanItem(this.projectId, this.plan().items, kind, undefined, i.id))];
		this.openMenu(event.getSource() as Control, [
			...(i.kind === "phase" ? [add("package")] : []), ...(i.kind === "phase" || i.kind === "package" ? [add("task"), add("milestone")] : []),
			...(at > 0 ? [[text("prj.item.up"), () => void this.reorder(rows, at, at - 1)] as [string, () => void]] : []), ...(at < rows.length - 1 ? [[text("prj.item.down"), () => void this.reorder(rows, at, at + 1)] as [string, () => void]] : []), [text("delete"), () => void this.removeItem(i)]
		]);
	}
	private async reorder(rows: PlanRow[], from: number, to: number) {
		const next = [...rows];
		next.splice(to, 0, ...next.splice(from, 1));
		// Nur verschobene Plätze schreiben; jede Zeile behält ihre Versionsprüfung
		await this.change(async () => { for (const [n, r] of next.entries()) if (r.position !== n + 1) await request("PATCH", `${R}/project-items/${r.id}`, { position: n + 1 }, etag(r.etag)); });
	}
	private async removeItem(i: PlanItem) {
		if (!(await this.confirm(this.text("prj.item.removeText", [i.name]), this.text("delete")))) return;
		await this.change(() => request("DELETE", `${R}/project-items/${i.id}`, undefined, etag(i.etag)));
	}
}
