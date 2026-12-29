import type { Link$PressEvent } from "sap/m/Link";
import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import FinanceBase, { F, total } from "./FinanceBase";

interface Overview {
	day: string; receivable: { open: string; overdue: string }; payable: { open: string; overdue: string }; bank: { total: string | null; known: number; accounts: number; oldest: string | null };
	buckets: { side: "receivable" | "payable"; bucket: string; total: string; count: number }[]; weeks: { week: string; incoming: string; outgoing: string; balance: string }[]; revenue: { month: string; net: string }[];
	counts: { drafts: number; billables: number; billableNet: string; transactions: number; inbound: number; supplierInvoices: number; released: boolean }; smallBusiness: { currentTurnover: string; previousTurnover: string; limits: { previousYear: string; currentYear: string } } | null;
}
const BUCKETS = ["current", "d30", "d60", "d90", "older"];

/**
 * @namespace nexora.web.controller
 */
export default class FinOverview extends FinanceBase {
	onInit() {
		this.setJson("d", { loading: true, todo: [], due: [], aging: [], weekLabels: [], weekSeries: [], monthLabels: [], monthSeries: [], counts: {} });
		this.onRoute("finOverview", () => void this.load());
	}
	onRefresh() { void this.load(); }
	private async load() {
		this.json("d").setProperty("/loading", true);
		await this.run(async () => {
			const o = await request<Overview>("GET", `${F}/overview`), { money } = this.ff, t = (k: string, ...a: string[]) => this.text(k, a);
			const task = (key: string, count: number, to: string, amount: string | null = null, state = "None") => ({ title: t(`fin.todo.${key}`), step: t(`fin.todo.${key}.step`), count, to, amount, state });
			const late = (side: string) => o.buckets.filter((b) => b.side === side && b.bucket !== "current").reduce((n, b) => n + b.count, 0);
			// Balken zeigen ganze Euro; genaue Beträge stehen in Listen und Kennzahlen
			const euro = (v: string) => Math.max(0, Math.round(Number(v)));
			const bucket = (side: string, key: string) => o.buckets.filter((b) => b.side === side && b.bucket === key).map((b) => b.total);
			this.patch(this.json("d"), {
				...o, loading: false,
				smallText: o.smallBusiness ? t("fin.smallBusiness", money(o.smallBusiness.previousTurnover), money(o.smallBusiness.limits.previousYear), money(o.smallBusiness.currentTurnover), money(o.smallBusiness.limits.currentYear)) : "",
				bankText: o.bank.total === null ? t("fin.kpi.bankNone") : `${money(o.bank.total)}, ${t("fin.kpi.bankHint", this.ff.day(o.bank.oldest))}`,
				todo: [
					task("overdue", late("receivable"), "finDunning", o.receivable.overdue, "Error"), task("billables", o.counts.billables, "finBillables", o.counts.billableNet), task("drafts", o.counts.drafts, "finInvoices?status=draft"), task("transactions", o.counts.transactions, "finBank"),
					...(this.may("purchase.read") ? [task("inbound", o.counts.inbound, "finInbound"), task("supplier", o.counts.supplierInvoices, "supplierInvoices?status=received,review")] : []), task("payable", late("payable"), "finOpenItems?side=payable&due=overdue", o.payable.overdue, "Error")
				].filter((x) => x.count > 0),
				weekLabels: o.weeks.map((w) => this.ff.day(w.week).slice(0, 6)), monthLabels: o.revenue.map((m) => this.ff.month(m.month)),
				weekSeries: [{ css: "nxFill1", label: t("fin.incoming"), values: o.weeks.map((w) => euro(w.incoming)) }, { css: "nxFill2", label: t("fin.outgoing"), values: o.weeks.map((w) => euro(w.outgoing)) }],
				monthSeries: [{ css: "nxFill1", label: t("fin.revenueNet"), values: o.revenue.map((m) => euro(m.net)) }],
				aging: BUCKETS.map((b) => ({ label: t(`fin.bucket.${b}`), end: money(total(bucket("receivable", b))), segments: [{ css: "nxFill1", label: t("fin.receivables"), value: euro(total(bucket("receivable", b))) }] }))
			});
		});
		this.json("d").setProperty("/loading", false);
	}
	private go(to: string) { const [route, query] = to.split("?"); this.router().navTo(route, query ? { "?query": Object.fromEntries(new URLSearchParams(query)) } : {}); }
	onTodo(event: { getSource(): Control }) { this.go(this.row<{ to: string }>(event, "d").to); }
	onReceivables() { this.go("finOpenItems"); }
	onPayables() { this.go("finOpenItems?side=payable"); }
	onBank() { this.go("finBank"); }
	onFinanceNavLink(event: Link$PressEvent) { this.go(String(event.getSource().data("to"))); }
	onCreate() { this.router().navTo("finInvoices", { "?query": { newFor: "1" } }); }
}
