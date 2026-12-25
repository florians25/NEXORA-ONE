import type { Select$ChangeEvent } from "sap/m/Select";
import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import CtlBase, { C, type Options } from "./CtlBase";

interface Line { id: string; measure: string; docType: string; docId: string | null; number: string | null; label: string; day: string; amount: string; fullAmount: string; open: boolean; count: number }
interface Page { count: number; total: string; minutes: number; value: Line[] }
export const FILTERS: Record<string, keyof Options> = { partnerId: "partners", contractId: "contracts", projectId: "projects", costCenterId: "costCenters", productId: "products", productGroupId: "productGroups", userId: "people" };
const METRICS = ["revenue", "advance", "material", "external", "gross_profit", "labour", "contribution", "overhead", "labour_internal", "hours", "hours_internal"];

/**
 * Originalbelege hinter einer Kennzahl. Die Summe über alle Seiten stimmt mit der Kennzahl überein.
 * @namespace nexora.web.controller
 */
export default class CtlLines extends CtlBase {
	private filters: Record<string, string> = {};
	private metric = "revenue";

	onInit() {
		this.setJson("q", this.period({}));
		this.setJson("d", { loading: true, rows: [], filterRows: [], metrics: METRICS.map((key) => ({ key, text: this.text(`ctl.m.${key}`) })) });
		this.onRoute("ctlLines", (_args, query) => {
			this.json("q").setData({ ...this.period(query), noCompare: true });
			this.metric = METRICS.includes(query.metric) ? query.metric : "revenue";
			this.filters = Object.fromEntries(Object.keys(FILTERS).filter((k) => query[k]).map((k) => [k, query[k]]));
			void this.load(true);
		});
	}
	protected applyPeriod(query: Record<string, string>) { this.router().navTo("ctlLines", { "?query": { ...query, metric: this.metric, ...this.filters } }, true); }
	onMetric(event: Select$ChangeEvent) { this.metric = event.getParameter("selectedItem")!.getKey(); this.onPeriod(); }
	onRemoveFilters() { this.filters = {}; this.onPeriod(); }
	onMore() { void this.load(false); }
	private async load(fresh: boolean) {
		const model = this.json("d"), before = fresh ? [] : (model.getProperty("/rows") as Line[]), wanted = this.search({ metric: this.metric, ...this.filters }, false);
		model.setProperty("/loading", true);
		await this.run(async () => {
			const [page, options] = await Promise.all([request<Page>("GET", `${C}/lines?${wanted}&offset=${before.length}`), Object.keys(this.filters).length ? this.loadOptions() : null]);
			const rows = [...before, ...page.value], hours = this.metric.startsWith("hours"), { from, to, basis } = this.current();
			const active = Object.entries(this.filters).map(([k, id]) => `${this.text(`ctl.f.${k}`)}: ${id === "none" ? this.text("ctl.unassigned") : options?.[FILTERS[k]]?.find((o) => o.id === id)?.name ?? "…"}`);
			this.patch(model, {
				rows, metric: this.metric, more: rows.length < page.count, totalText: hours ? this.cf.hours(page.minutes) : this.ff.money(page.total), shown: this.text("ctl.shown", [String(rows.length), String(page.count)]), hours, withHours: hours || this.metric.startsWith("labour"),
				filterText: active.join(" · "), rangeText: `${this.ff.period(from, to)} · ${this.text(`ctl.basis.${basis}`)}`, partial: rows.some((r) => r.amount.replace("-", "") !== r.fullAmount.replace("-", ""))
			});
		});
		model.setProperty("/loading", false);
	}
	onOpen(event: { getSource(): Control }) { const l = this.row<Line>(event, "d"); this.openDocument(l.docType, l.docId); }
}
