import type { Button$PressEvent } from "sap/m/Button";
import type HBox from "sap/m/HBox";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type { TaskCard } from "../model/projectTypes";
import { request } from "../service/Api";
import { addDays } from "../service/dates";
import ProjectBase, { R } from "./ProjectBase";
import ProjectBoard from "./ProjectBoard";

/**
 * @namespace nexora.web.controller
 */
export default class ProjectTasks extends ProjectBase {
	private board: ProjectBoard;

	onInit() {
		const own = this.session().id;
		this.setJson("t", { view: "board", user: own, people: [{ key: own, text: this.session().displayName }], value: [], open: 0, late: 0, week: 0, rest: 0 });
		this.board = new ProjectBoard(this, this.byId("board") as HBox, { open: (c) => this.showTask(c), changed: () => this.load(), showProject: true, timer: this.may("time.track") });
		this.people().then((list) => this.json("t").setProperty("/people", list), (e) => this.showError(e));
		if (this.may("time.track")) this.timer().onChange(() => { if (this.getView()!.getDomRef()) void this.load(); });
		this.router().getRoute("projectTasks")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const q = (event.getParameter("arguments") as Record<string, Record<string, string>>)["?query"] ?? {};
			this.patchModel("t", { view: q.view === "list" ? "list" : "board", user: /^[0-9a-f-]{36}$/i.test(q.user ?? "") ? q.user : own });
			void this.load();
		});
	}
	private t() { return this.json("t").getData() as { view: string; user: string }; }
	private async load() {
		const { user } = this.t();
		await this.run(async () => {
			const { today, value } = await request<{ today: string; value: TaskCard[] }>("GET", `${R}/projects/my-tasks?userId=${user}`);
			if (user !== this.t().user) return;
			const cards = value.map((c) => { const card = { ...c, assigneeId: user, late: c.status !== "done" && !!c.end && c.end < today, mine: user === this.session().id }; return { ...card, mayReport: this.mayReport(card) }; });
			const open = cards.filter((c) => c.status !== "done");
			this.json("t").setSizeLimit(500);
			this.patchModel("t", {
				value: cards, open: open.length, late: open.filter((c) => c.late).length, week: open.filter((c) => c.end && c.end >= today && c.end <= addDays(today, 7)).length,
				rest: open.reduce((n, c) => n + Math.ceil((c.effortMinutes * (100 - c.progress)) / 100), 0)
			});
			this.board.load(cards);
		});
	}
	onFilter() {
		const { view, user } = this.t();
		this.router().navTo("projectTasks", { "?query": { ...(view === "list" ? { view } : {}), ...(user === this.session().id ? {} : { user }) } }, true);
	}
	private showTask(card: TaskCard) { this.router().navTo("project", { id: card.projectId, "?query": { item: card.id } }); }
	onOpenRow(event: ListItemBase$PressEvent) { this.showTask(event.getSource().getBindingContext("t")!.getObject() as TaskCard); }
	onTrack(event: Button$PressEvent) { this.trackTask(this.buttonRow<TaskCard>(event, "t")); }
	onReport(event: Button$PressEvent) { void this.reportItem(this.buttonRow<TaskCard>(event, "t")).then((ok) => { if (ok) void this.load(); }); }
	onNavBack() { this.router().navTo("projects"); }
	onWorkload() { this.router().navTo("projectWorkload"); }
}
