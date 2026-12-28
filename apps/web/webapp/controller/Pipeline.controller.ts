import type { Button$PressEvent } from "sap/m/Button";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { SegmentedButton$SelectionChangeEvent } from "sap/m/SegmentedButton";
import Menu from "sap/m/Menu";
import MenuItem from "sap/m/MenuItem";
import type Control from "sap/ui/core/Control";
import type Event from "sap/ui/base/Event";
import type { DropInfo$DropEvent } from "sap/ui/core/dnd/DropInfo";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import { sumMoney } from "../model/salesFormatter";
import { berlinDay, berlinStart } from "../service/dates";
import type { State } from "../service/ListSupport";
import type { Row, Stage } from "./SalesBase";
import { type Period, PeriodPicker, periodText } from "../service/period";
import SalesList from "./SalesList";

/** Geschlossene Chancen bleiben so viele Tage auf dem Board sichtbar */
const CLOSED_DAYS = 30, LIMIT = 500;
interface Column { stage: Stage; name: string; kind: string; sum: string; count: number; rows: Row[] }

/**
 * @namespace nexora.web.controller
 */
export default class Pipeline extends SalesList {
	private stageList: Stage[] = [];
	private turn = 0;
	private period: PeriodPicker;

	onInit() {
		this.setJson("kpi", { tiles: [] });
		this.period = new PeriodPicker(this, "period", { name: "pipeline", about: this.text("per.winRate"), label: true, preset: "90", changed: () => this.loadKpis() });
		this.setJson("b", { columns: [], loading: false, truncated: false });
		this.startList({
			list: "pipeline", route: "pipeline", extra: { mode: "board" }, tableActive: (s) => s.mode !== "board",
			onState: (s) => { if (s.mode === "board") void this.loadBoard(s); },
			fields: [
				{ key: "q", label: "search", kind: "search" }, { key: "partner", label: "customer", kind: "partner", path: "PartnerID" }, this.ownerField(),
				{ key: "state", label: "sal.state", kind: "select", initial: "open", options: this.codes("sal.view.", ["open", "overdueChance", "closed"]).concat({ key: "all", text: this.text("status.all") }), filter: ([v]) => (v === "open" ? new Filter("ClosedAt", FilterOperator.EQ, null)
					: v === "closed" ? new Filter("ClosedAt", FilterOperator.NE, null) : v === "overdueChance" ? [new Filter("ClosedAt", FilterOperator.EQ, null), new Filter("ExpectedOn", FilterOperator.LT, berlinDay())] : undefined) }
			],
			sorts: [{ key: "ExpectedOn", label: "sal.expectedOn" }, { key: "CreatedAt", label: "sort.CreatedAt", desc: true }, ...(this.may("sales.internal") ? [{ key: "ExpectedValue", label: "sal.expectedValue", desc: true }] : [])],
			groups: [{ key: "stage", label: "sal.stage", path: "Stage/Position", text: (r) => r.getProperty("Stage/Name") as string }, { key: "owner", label: "sal.owner", path: "Owner/DisplayName", text: (r) => (r.getProperty("Owner/DisplayName") as string | null) ?? "–" }]
		});
	}
	protected entered() { this.loadKpis(); }
	private loadKpis() {
		this.overview<{ period: Period; pipeline: { open: number; value: string | null; weighted: string | null; overdue: number; won: number; lost: number } }>().then(({ period, pipeline: p }) => {
			this.period.show(period);
			const done = p.won + p.lost;
			this.json("kpi").setProperty("/tiles", [
				{ label: this.text("sal.kpi.openChances"), value: String(p.open), hint: "", state: "None", view: "open" },
				...(p.value === null ? [] : [{ label: this.text("sal.kpi.pipelineValue"), value: this.sf.whole(p.value), hint: "", state: "None", view: "open" }, { label: this.text("sal.kpi.weighted"), value: this.sf.whole(p.weighted), hint: this.text("sal.kpi.weightedHint"), state: "None", view: "open" }]),
				{ label: this.text("sal.kpi.overdueChances"), value: String(p.overdue), hint: "", state: p.overdue ? "Warning" : "None", view: "overdueChance" },
				{ label: this.text("sal.kpi.winRate"), value: done ? `${Math.round((100 * p.won) / done)} %` : "–", hint: this.text("sal.kpi.winRateHint", [String(p.won), String(done), periodText(this, period)]), state: "None", view: "closed" }
			]);
		}, (e) => this.showError(e));
	}
	/** Kennzahlen führen immer in die Liste, dort sind alle Filter sichtbar. */
	onKpi(event: Event) { this.list.set({ mode: "table", state: (event.getSource() as Control).getBindingContext("kpi")!.getProperty("view") as string }); }
	onMode(event: SegmentedButton$SelectionChangeEvent) { this.list.set({ mode: event.getParameter("item")!.getKey() }); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("opportunity", { id: this.rowId(event) }); }
	onOpenCard(event: Event) { this.router().navTo("opportunity", { id: this.rowOf<Row>(event as never, "b").ID }); }
	protected create(preset: { PartnerID?: string; StageID?: string }) { void this.editOpportunity(undefined, preset).then((id) => { if (id) this.router().navTo("opportunity", { id }); }); }

	isOpen(closed: string | null) { return !closed; }

	// ── Board ──
	private async loadBoard(state: State) {
		const turn = ++this.turn, model = this.json("b");
		model.setProperty("/loading", true);
		try {
			const since = berlinStart(berlinDay(-CLOSED_DAYS));
			const shown: Record<string, string> = { open: "ClosedAt eq null", overdueChance: `ClosedAt eq null and ExpectedOn lt ${berlinDay()}`, closed: `ClosedAt ge ${since}` };
			const filter = [shown[state.state] ?? `(ClosedAt eq null or ClosedAt ge ${since})`, ...(state.partner ? [`PartnerID eq ${state.partner}`] : []), ...(state.owner ? [`(${state.owner.split(",").map((o) => `OwnerID eq ${o}`).join(" or ")})`] : [])].join(" and ");
			const query = new URLSearchParams({ $filter: filter, $expand: "Partner($select=Name),Owner($select=DisplayName)", $orderby: "ExpectedOn,CreatedAt desc", $top: String(LIMIT), ...(state.q.trim() ? { $search: state.q.trim() } : {}) });
			const [stages, rows] = await Promise.all([this.stages(), this.rows(`Opportunities?${query.toString().replace(/\+/g, "%20")}`)]);
			if (turn !== this.turn) return;
			this.stageList = stages;
			const internal = this.may("sales.internal");
			model.setData({
				loading: false, truncated: rows.length >= LIMIT, internal, writable: this.may("sales.write"),
				columns: stages.filter((s) => s.Active || rows.some((r) => r.StageID === s.ID)).map((stage): Column => {
					const own = rows.filter((r) => r.StageID === stage.ID);
					return { stage, kind: stage.Kind, name: `${stage.Name} (${own.length})`, sum: internal ? this.sf.whole(sumMoney(own.map((r) => r.ExpectedValue as string))) : "", count: own.length, rows: own };
				})
			});
		} catch (e) { if (turn === this.turn) { model.setProperty("/loading", false); this.showError(e); } }
	}
	private async move(row: Row, stage: Stage) {
		if (row.StageID === stage.ID) return;
		await this.moveOpportunity(row, stage);
		await this.loadBoard(this.list.state); // auch nach einem Konflikt den tatsächlichen Stand zeigen
		this.loadKpis();
	}
	onDrop(event: DropInfo$DropEvent) {
		const card = event.getParameter("dragSession")!.getDragControl()!.getBindingContext("b")!.getObject() as Row;
		void this.move(card, (event.getSource().getParent() as Control).getBindingContext("b")!.getProperty("stage") as Stage);
	}
	onMove(event: Button$PressEvent) {
		const source = event.getSource(), row = this.rowOf<Row>(event, "b");
		const menu = new Menu({ items: this.stageList.filter((s) => s.Active && s.ID !== row.StageID).map((s) => new MenuItem({ text: s.Name, press: () => void this.move(row, s) })), closed: () => setTimeout(() => menu.destroy()) });
		source.addDependent(menu);
		menu.openBy(source);
	}
}
