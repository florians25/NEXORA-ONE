import type { Link$PressEvent } from "sap/m/Link";
import type Event from "sap/ui/base/Event";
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
		this.setJson("d", { loading: true, kpis: [], due: [], aging: [], weekLabels: [], weekSeries: [], monthLabels: [], monthSeries: [], counts: {} });
		this.onRoute("finOverview", () => void this.load());
	}
	onRefresh() { void this.load(); }
	private async load() {
		this.json("d").setProperty("/loading", true);
		await this.run(async () => {
			const o = await request<Overview>("GET", `${F}/overview`), { money } = this.ff, t = (k: string, ...a: string[]) => this.text(k, a);
			const kpi = (label: string, value: string, hint: string, to: string, state = "None") => ({ label: t(label), value, hint, to, state });
			const late = (v: string) => (v === "0.00" || v === "0" ? "None" : "Error");
			// Balken zeigen ganze Euro; genaue Beträge stehen in Listen und Kennzahlen
			const euro = (v: string) => Math.max(0, Math.round(Number(v)));
			const bucket = (side: string, key: string) => o.buckets.filter((b) => b.side === side && b.bucket === key).map((b) => b.total);
			this.patch(this.json("d"), {
				...o, loading: false,
				smallText: o.smallBusiness ? t("fin.smallBusiness", money(o.smallBusiness.previousTurnover), money(o.smallBusiness.limits.previousYear), money(o.smallBusiness.currentTurnover), money(o.smallBusiness.limits.currentYear)) : "",
				kpis: [
					kpi("fin.receivables", money(o.receivable.open), t("fin.kpi.open"), "finOpenItems"), kpi("fin.kpi.overdue", money(o.receivable.overdue), t("fin.kpi.overdueHint"), "finOpenItems?due=overdue", late(o.receivable.overdue)),
					kpi("fin.payables", money(o.payable.open), t("fin.kpi.payableHint", money(o.payable.overdue)), "finOpenItems?side=payable", late(o.payable.overdue)),
					kpi("fin.kpi.bank", money(o.bank.total), o.bank.total === null ? t("fin.kpi.bankNone") : t("fin.kpi.bankHint", this.ff.day(o.bank.oldest)), "finBank"),
					kpi("fin.billables", money(o.counts.billableNet), t("fin.kpi.billableHint", String(o.counts.billables)), "finBillables", o.counts.billables ? "Warning" : "None"),
					kpi("fin.kpi.drafts", String(o.counts.drafts), t("fin.kpi.draftsHint"), "finInvoices?status=draft"), kpi("fin.kpi.transactions", String(o.counts.transactions), t("fin.kpi.transactionsHint"), "finBank", o.counts.transactions ? "Warning" : "None"),
					...(this.may("purchase.read") ? [kpi("fin.kpi.inbound", String(o.counts.inbound), t("fin.kpi.inboundHint"), "finInbound", o.counts.inbound ? "Warning" : "None")] : [])
				],
				weekLabels: o.weeks.map((w) => this.ff.day(w.week).slice(0, 6)), monthLabels: o.revenue.map((m) => this.ff.month(m.month)),
				weekSeries: [{ css: "nxFill1", label: t("fin.incoming"), values: o.weeks.map((w) => euro(w.incoming)) }, { css: "nxFill2", label: t("fin.outgoing"), values: o.weeks.map((w) => euro(w.outgoing)) }],
				monthSeries: [{ css: "nxFill1", label: t("fin.revenueNet"), values: o.revenue.map((m) => euro(m.net)) }],
				aging: BUCKETS.map((b) => ({ label: t(`fin.bucket.${b}`), end: money(total(bucket("receivable", b))), segments: [{ css: "nxFill1", label: t("fin.receivables"), value: euro(total(bucket("receivable", b))) }] }))
			});
		});
		this.json("d").setProperty("/loading", false);
	}
	private go(to: string) { const [route, query] = to.split("?"); this.router().navTo(route, query ? { "?query": Object.fromEntries(new URLSearchParams(query)) } : {}); }
	onKpi(event: Event<object, Control>) { this.go(event.getSource().getBindingContext("d")!.getProperty("to") as string); }
	onFinanceNavLink(event: Link$PressEvent) { this.go(String(event.getSource().data("to"))); }
	onCreate() { this.router().navTo("finInvoices", { "?query": { newFor: "1" } }); }
}
