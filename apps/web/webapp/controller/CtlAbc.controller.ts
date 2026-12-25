import type { MenuItem$PressEvent } from "sap/m/MenuItem";
import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import CtlBase, { C, type Period } from "./CtlBase";
import { decimal, input } from "./FinanceBase";

interface Class { class: string; count: number; amount: string; share: string | null }
interface Abc { range: { from: string; to: string }; by: string; metric: string; positive: string; total: string; largest: string | null; top5: string | null; classes: Class[]; unassigned: string; rows: { id: string; name: string; amount: string; class: string }[] }
const BY = ["partner", "product"], METRICS: Record<string, string[]> = { partner: ["revenue", "gross_profit", "contribution"], product: ["revenue", "gross_profit"] };
type Query = Period & { by: string; metric: string; a: string; b: string };

/**
 * ABC-Analyse für Kunden und Artikel mit einstellbaren Grenzen und Konzentrationsrisiko.
 * @namespace nexora.web.controller
 */
export default class CtlAbc extends CtlBase {
	onInit() {
		this.setJson("q", { ...this.period({}, "last_12"), noCompare: true, by: "partner", metric: "revenue", a: "80", b: "95" });
		this.setJson("d", { loading: true, kpis: [], rows: [], classes: [], byOptions: this.options("ctl.abc.by.", BY), metrics: [] });
		this.json("d").setSizeLimit(5000);
		this.onRoute("ctlAbc", (_args, query) => {
			const by = BY.includes(query.by) ? query.by : "partner", limit = (v: string | undefined, start: string) => (/^\d{1,3}(\.\d{1,2})?$/.test(v ?? "") ? v! : start);
			this.json("q").setData({ ...this.period(query, "last_12"), noCompare: true, by, metric: METRICS[by].includes(query.metric) ? query.metric : "revenue", a: limit(query.a, "80"), b: limit(query.b, "95") });
			this.json("d").setProperty("/metrics", this.options("ctl.row.", METRICS[by]));
			void this.load();
		});
	}
	private query() { return this.json("q").getData() as Query; }
	protected applyPeriod(query: Record<string, string>) {
		const { by, metric, a, b } = this.query(), limits = [a, b].map((v) => decimal(v));
		if (!limits[0] || !limits[1]) { this.json("d").setProperty("/limitError", true); return; }
		this.json("d").setProperty("/limitError", false);
		this.router().navTo("ctlAbc", { "?query": { ...query, by, metric: METRICS[by].includes(metric) ? metric : "revenue", a: limits[0], b: limits[1] } }, true);
	}
	private limits() { const { by, metric, a, b } = this.query(); return { by, metric, a: decimal(a) ?? a, b: decimal(b) ?? b }; }
	private async load() {
		this.json("d").setProperty("/loading", true);
		await this.run(async () => {
			const r = await request<Abc>("GET", `${C}/abc?${this.search(this.limits(), false)}`), { money } = this.ff, first = r.rows[0], share = (v: string | null) => this.cf.percent(v);
			this.patch(this.json("d"), {
				...r, metricText: this.text(`ctl.row.${r.metric}`), rangeText: this.ff.period(r.range.from, r.range.to), classes: r.classes.map((c) => ({ ...c, name: this.text(`ctl.abc.class.${c.class}`) })), without: r.unassigned === "0.00" ? "" : this.text("ctl.abc.unassigned", [money(r.unassigned)]),
				kpis: [
					{ label: this.text(`ctl.abc.largest.${r.by}`), value: share(r.largest), hint: first?.name ?? "", state: r.by === "partner" && Number(r.largest) >= 50 ? "Warning" : "None" }, { label: this.text("ctl.abc.top5"), value: share(r.top5), hint: this.text("ctl.abc.ofPositive"), state: "None" },
					{ label: this.text("ctl.abc.a"), value: String(r.classes.find((c) => c.class === "A")?.count ?? 0), hint: this.text("ctl.abc.ofAll", [String(r.rows.length)]), state: "None" }, { label: this.text(`ctl.row.${r.metric}`), value: money(r.total), hint: this.ff.period(r.range.from, r.range.to), state: "None" }
				]
			});
			this.patch(this.json("q"), { a: input(this.query().a), b: input(this.query().b) });
		});
		this.json("d").setProperty("/loading", false);
	}
	onRow(event: { getSource(): Control }) {
		const { id } = this.row<{ id: string }>(event, "d"), { by, metric } = this.query();
		if (by === "partner") this.toDetail("partner", id); else this.router().navTo("ctlLines", { "?query": { ...this.periodQuery(this.current()), metric, productId: id } });
	}
	onExport(event: MenuItem$PressEvent) { void this.download(`${C}/abc/export?${this.search({ ...this.limits(), format: String(event.getSource().data("format")) }, false)}`); }
}
