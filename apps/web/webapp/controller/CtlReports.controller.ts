import type { MenuItem$PressEvent } from "sap/m/MenuItem";
import Column from "sap/m/Column";
import ColumnListItem from "sap/m/ColumnListItem";
import Link from "sap/m/Link";
import ObjectStatus from "sap/m/ObjectStatus";
import type Table from "sap/m/Table";
import Text from "sap/m/Text";
import type Control from "sap/ui/core/Control";
import type { Change } from "../model/ctlFormatter";
import { ensureConfirmed } from "nexora/ui/service/stepUp";
import { request } from "../service/Api";
import CtlBase, { C, presetRange, type Figures, type Options } from "./CtlBase";
import { CtlReportStore, type Definition, type Report } from "./CtlReportStore";

interface Result {
	range: { from: string; to: string }; compared: { from: string; to: string } | null; definition: Definition; count: number; truncated: boolean; rows: { keys: (string | null)[]; labels: string[]; figures: Figures; changes: Record<string, Change | null> | null }[];
	total: { figures: Figures; changes: Record<string, Change | null> | null };
}
interface Catalog { dimensions: string[]; metrics: { key: string; labour: boolean }[]; rates: boolean }
const FILTER_OF: Record<string, string> = { partner: "partnerId", contract: "contractId", project: "projectId", user: "userId", cost_center: "costCenterId", product: "productId" };
const FILTERS: [string, keyof Options][] = [["partnerId", "partners"], ["contractId", "contracts"], ["projectId", "projects"], ["costCenterId", "costCenters"], ["userId", "people"]];
const START = { preset: "last_12", from: "", to: "", basis: "service", compare: "none", group1: "partner", group2: "", metrics: ["revenue", "gross_profit", "labour", "contribution", "contribution_percent"], sort: "group" };

/**
 * Berichtsgenerator auf festem Feldkatalog, gespeicherte Berichte und Zeitpläne.
 * @namespace nexora.web.controller
 */
export default class CtlReports extends CtlBase {
	private store = new CtlReportStore(this);
	private prepared: Promise<boolean> | undefined;

	onInit() {
		this.setJson("q", { ...START, filters: {} });
		this.setJson("d", { loading: false, dimensions: [], second: [], metrics: [], reports: [], files: [], lists: {}, sorts: [], report: null });
		this.json("d").setSizeLimit(500);
		this.onRoute("ctlReports", () => { this.prepared ??= this.prepare(); void this.prepared.then(() => this.refresh()); });
	}
	protected applyPeriod() { /* Zeiträume wirken erst mit „Berechnen“ */ }
	onDates() { this.json("q").setProperty("/preset", "own"); }
	onPreset() { const q = this.json("q"), preset = q.getProperty("/preset") as string; if (preset !== "own") this.patch(q, presetRange(preset, this.today())); }
	private prepare() {
		return this.run(async () => {
			const [catalog, options] = await Promise.all([request<Catalog>("GET", `${C}/catalog`), this.loadOptions()]), dimensions = catalog.dimensions.map((key) => ({ key, text: this.text(`ctl.d.${key}`) }));
			this.patch(this.json("d"), {
				dimensions, second: [{ key: "", text: this.text("ctl.none") }, ...dimensions], metrics: catalog.metrics.map((m) => ({ key: m.key, text: this.text(`ctl.m.${m.key}`) })), sorts: [{ key: "group", text: this.text("ctl.byName") }, ...catalog.metrics.map((m) => ({ key: m.key, text: this.text(`ctl.m.${m.key}`) }))],
				lists: Object.fromEntries(FILTERS.map(([f, list]) => [f, [{ key: "", text: this.text("view.all") }, ...(f === "userId" ? [] : [{ key: "none", text: this.text("ctl.unassigned") }]), ...options[list].map((o) => ({ key: o.id, text: o.name }))]])), hasPeople: options.people.length > 0
			});
			this.onPreset();
		});
	}
	async refresh() { await this.run(async () => { const d = await request<{ value: Report[]; files: object[] }>("GET", `${C}/reports`); this.patch(this.json("d"), { reports: d.value, files: d.files }); }); }
	definition(): Definition {
		const q = this.json("q").getData() as typeof START & { filters: Record<string, string> }, own = q.preset === "own";
		return {
			basis: q.basis, ...(own ? { from: q.from, to: q.to } : { preset: q.preset }), group: [q.group1, q.group2].filter((g, i, all) => g && all.indexOf(g) === i), metrics: q.metrics, filters: Object.fromEntries(Object.entries(q.filters).filter(([, v]) => v)),
			compare: q.compare, sort: q.sort !== "group" && !q.metrics.includes(q.sort) ? "group" : q.sort, limit: 500
		};
	}
	onRun() { void this.calculate(); }
	private async calculate() {
		this.json("d").setProperty("/loading", true);
		await this.run(async () => { this.show(await request<Result>("POST", `${C}/reports/run`, this.definition())); });
		this.json("d").setProperty("/loading", false);
	}
	/** Spalten hängen vom Bericht ab und entstehen deshalb hier; die Daten sind fertig berechnet. */
	private show(r: Result) {
		const table = this.byId("result") as Table, { group, metrics } = r.definition, single = group.length === 1 && ["partner", "contract", "project"].includes(group[0]) ? group[0] : "";
		table.destroyColumns();
		table.destroyItems();
		group.forEach((g) => table.addColumn(new Column({ importance: "High", header: new Text({ text: this.text(`ctl.d.${g}`) }) })));
		metrics.forEach((m, i) => {
			table.addColumn(new Column({ importance: i ? "Medium" : "High", hAlign: "End", header: new Text({ text: this.text(`ctl.m.${m}`) }) }));
			if (r.compared) table.addColumn(new Column({ importance: "Low", hAlign: "End", header: new Text({ text: this.text("ctl.changeOf", [this.text(`ctl.m.${m}`)]) }) }));
		});
		const cells = (f: Figures, changes: Record<string, Change | null> | null, keys: (string | null)[] | null): Control[] => metrics.flatMap((m) => {
			const text = this.cf.metric(m, f[m]);
			return [keys && m !== "contribution_percent" ? new Link({ text, textAlign: "End", press: () => this.drill(r, m, keys) }) : new Text({ text, textAlign: "End" }), ...(r.compared ? [new ObjectStatus({ text: this.cf.change(m, changes?.[m] ?? null), state: this.cf.state(changes?.[m] ?? null) })] : [])];
		});
		for (const row of r.rows) table.addItem(new ColumnListItem({ cells: [...row.labels.map((label, i) => (single && row.keys[i] ? new Link({ text: label, wrapping: true, press: () => this.router().navTo("ctlDetail", { type: single, id: row.keys[i]!, "?query": this.queryOf(r) }) }) : new Text({ text: label || this.text("ctl.unassigned") }))), ...cells(row.figures, row.changes, row.keys)] }));
		if (r.rows.length) table.addItem(new ColumnListItem({ cells: [...group.map((_, i) => new Text({ text: i ? "" : this.text("ctl.sum") }).addStyleClass("ctlSum")), ...cells(r.total.figures, r.total.changes, null)] }));
		this.patch(this.json("d"), { hasResult: true, resultText: [this.ff.period(r.range.from, r.range.to), r.compared && this.text("ctl.comparedWith", [this.ff.period(r.compared.from, r.compared.to)]), this.text(`ctl.basis.${r.definition.basis}`), r.truncated && this.text("ctl.truncated", [String(r.rows.length), String(r.count)])].filter(Boolean).join(" · ") });
	}
	private queryOf(r: Result) { return { preset: "own", ...r.range, ...(r.definition.basis === "booking" ? { basis: "booking" } : {}) }; }
	private drill(r: Result, metric: string, keys: (string | null)[]) {
		const query: Record<string, string> = { ...this.queryOf(r), ...r.definition.filters, metric };
		r.definition.group.forEach((g, i) => {
			if (g !== "month") query[FILTER_OF[g]] = keys[i] ?? "none";
			else { const first = `${keys[i]!}-01`, month = presetRange("month", first); query.from = month.from > r.range.from ? month.from : r.range.from; query.to = month.to < r.range.to ? month.to : r.range.to; }
		});
		this.router().navTo("ctlLines", { "?query": query });
	}
	onExport(event: MenuItem$PressEvent) {
		const name = (this.json("d").getProperty("/report/name") as string | undefined) ?? this.text("ctl.report");
		const url = `${C}/reports/export?${new URLSearchParams({ format: String(event.getSource().data("format")), name, definition: JSON.stringify(this.definition()) })}`;
		let ok = false;
		void this.run(async () => { ok = await ensureConfirmed(); }).then(() => ok ? this.openFile(url) : undefined);
	}
	onSave() { void this.store.save(this.definition()); }
	onNew() { this.json("d").setProperty("/report", null); this.json("q").setData({ ...START, filters: {} }); this.onPreset(); }
	onLoad(event: { getSource(): Control }) {
		const report = this.row<Report>(event, "d");
		if (report.kind === "monthly") { const last = presetRange("last_month", this.today()).from.slice(0, 7); void this.openFile(`${C}/monthly.pdf?month=${last}`); return; }
		const d = report.definition, { from, to } = d.preset ? presetRange(d.preset, this.today()) : { from: d.from!, to: d.to! };
		this.json("d").setProperty("/report", report);
		this.json("q").setData({ preset: d.preset ?? "own", from, to, basis: d.basis, compare: d.compare, group1: d.group[0], group2: d.group[1] ?? "", metrics: d.metrics, filters: { ...d.filters }, sort: d.sort });
		void this.calculate();
	}
	onAddMonthly() { void this.store.addMonthly(); }
	onSchedule(event: { getSource(): Control }) { void this.store.schedule(this.row<Report>(event, "d")); }
	onDeleteReport(event: { getSource(): Control }) { void this.store.remove(this.row<Report>(event, "d")); }
	onFile(event: { getSource(): Control }) { void this.openFile(`${C}/report-files/${this.row<{ id: string }>(event, "d").id}`); }
	askDelete(text: string) { return this.confirm(text, this.text("delete")); }
	scheduleText(s: Report["schedule"]) { return this.store.describe(s); }
}
