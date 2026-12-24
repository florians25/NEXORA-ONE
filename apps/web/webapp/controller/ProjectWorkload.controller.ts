import type { Button$PressEvent } from "sap/m/Button";
import List from "sap/m/List";
import ResponsivePopover from "sap/m/ResponsivePopover";
import StandardListItem from "sap/m/StandardListItem";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type Event from "sap/ui/base/Event";
import type { LoadRow } from "../control/LoadTable";
import { request } from "../service/Api";
import { addDays, berlinDay } from "../service/dates";
import ProjectBase, { O, R, type List as Rows } from "./ProjectBase";

interface Cell { week: string; capacity: number; appointments: number; planned: number; percent: number | null; overload: boolean; absent: boolean; projects: { id: string; number: string; title: string; minutes: number }[] }
interface Load { from: string; weeks: string[]; value: { id: string; name: string; cells: Cell[] }[] }
const monday = (day: string) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

/**
 * @namespace nexora.web.controller
 */
export default class ProjectWorkload extends ProjectBase {
	private current: Load | undefined;

	onInit() {
		this.setJson("w", { from: monday(berlinDay()), weeks: "8", project: "", projects: [], rows: [], heads: [], over: 0, average: "–", free: 0, ready: false });
		request<Rows>("GET", `${O}/Projects?$select=ID,Number,Title&$filter=Template eq false and (Status eq 'active' or Status eq 'draft')&$top=500`).then(({ value }) => this.json("w").setProperty("/projects", value), (e) => this.showError(e));
		this.router().getRoute("projectWorkload")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const q = (event.getParameter("arguments") as Record<string, Record<string, string>>)["?query"] ?? {};
			this.patchModel("w", { from: monday(/^\d{4}-\d\d-\d\d$/.test(q.from ?? "") ? q.from : berlinDay()), weeks: ["4", "12", "26"].includes(q.weeks) ? q.weeks : "8", project: /^[0-9a-f-]{36}$/i.test(q.project ?? "") ? q.project : "" });
			void this.load();
		});
	}
	private w() { return this.json("w").getData() as { from: string; weeks: string; project: string }; }
	private async load() {
		const { from, weeks, project } = this.w();
		await this.run(async () => {
			const load = this.current = await request<Load>("GET", `${R}/projects/workload?from=${from}&weeks=${weeks}${project ? `&projectId=${project}` : ""}`);
			const cells = load.value.flatMap((p) => p.cells), capacity = cells.reduce((n, c) => n + c.capacity, 0), used = cells.reduce((n, c) => n + c.planned + c.appointments, 0);
			const rows: LoadRow[] = load.value.map((p) => ({
				id: p.id, name: p.name,
				cells: p.cells.map((c) => {
					const text = c.overload ? this.text("prj.load.overCell", [c.percent === null ? "–" : `${c.percent} %`]) : c.capacity || c.percent ? `${c.percent ?? 0} %` : this.text("prj.load.closed");
					const detail = `${this.pf.hours(c.planned + c.appointments)} / ${this.pf.hours(c.capacity)}`;
					return { text, detail, css: c.overload ? "prjLoadOver" : (c.percent ?? 0) >= 80 ? "prjLoadHigh" : (c.percent ?? 0) > 0 ? "prjLoadOk" : "prjLoadFree", label: `${p.name}, ${this.text("prj.load.week", [this.pf.day(c.week)])}: ${text}, ${detail}${c.absent ? `, ${this.text("prj.load.absent")}` : ""}` };
				})
			}));
			this.patchModel("w", { rows, heads: load.weeks.map((d) => `${this.pf.day(d).slice(0, 6)} – ${this.pf.day(addDays(d, 6)).slice(0, 6)}`), over: cells.filter((c) => c.overload).length, average: capacity ? `${Math.round((100 * used) / capacity)} %` : "–", free: cells.reduce((n, c) => n + Math.max(0, c.capacity - c.planned - c.appointments), 0), ready: true });
		});
	}
	onFilter() {
		const { from, weeks, project } = this.w();
		this.router().navTo("projectWorkload", { "?query": { ...(from === monday(berlinDay()) ? {} : { from }), ...(weeks === "8" ? {} : { weeks }), ...(project ? { project } : {}) } }, true);
	}
	onShift(event: Button$PressEvent) { this.json("w").setProperty("/from", addDays(this.w().from, 7 * Number(event.getSource().data("by")))); this.onFilter(); }
	onToday() { this.json("w").setProperty("/from", monday(berlinDay())); this.onFilter(); }
	/** Woraus die Woche besteht; jeder Eintrag führt zum Projekt oder zur Einsatzplanung */
	onCell(event: Event<{ id: string; index: number }>) {
		const person = this.current!.value.find((p) => p.id === event.getParameter("id"))!, cell = person.cells[event.getParameter("index")!];
		const source = document.getElementById(`${this.byId("load")!.getId()}-${person.id}-${event.getParameter("index")}`)!;
		const entries: [title: string, hours: number | null, open: () => void][] = [
			...cell.projects.map((j) => [`${j.number} ${j.title}`, j.minutes, () => { this.router().navTo("project", { id: j.id }); }] as [string, number, () => void]),
			...(this.may("order.internal") ? [[this.text("prj.load.appointments"), cell.appointments, () => { this.router().navTo("dispatch"); }] as [string, number, () => void]] : []),
			[`${this.text("prj.load.tasksOf")} ${person.name}`, null, () => { this.router().navTo("projectTasks", { "?query": { user: person.id, view: "list" } }); }]
		];
		const popover: ResponsivePopover = new ResponsivePopover({
			title: `${person.name} · ${this.text("prj.load.week", [this.pf.day(cell.week)])}`, placement: "Auto", contentWidth: "22rem", afterClose: () => popover.destroy(),
			content: [new List({ items: entries.map(([title, minutes, open]) => new StandardListItem({ title, wrapping: true, info: minutes === null ? "" : this.pf.hours(minutes), type: "Navigation", press: () => { popover.close(); open(); } })) })]
		});
		this.getView()!.addDependent(popover);
		popover.openBy(source as never);
	}
	onNavBack() { this.router().navTo("projects"); }
}
