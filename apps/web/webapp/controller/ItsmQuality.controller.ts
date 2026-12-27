import { URLHelper } from "sap/m/library";
import type { DatePicker$ChangeEvent } from "sap/m/DatePicker";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type VBox from "sap/m/VBox";
import type Event from "sap/ui/base/Event";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type { BarRow } from "../control/BarList";
import Kpi from "../control/Kpi";
import { request } from "../service/Api";
import { addDays, berlinDay } from "../service/dates";
import { choices } from "../service/itsmTools";
import ItsmBase from "./ItsmBase";

interface Metrics { created: number; resolved: number; responseTotal: number; responseMet: number; resolutionTotal: number; resolutionMet: number; firstTime: number; reopened: number; backlog: number; ratings: number; averageScore: string | null }
interface Row extends Metrics { key: string; label: string; from: string; to: string }
interface Report { total: Metrics; rows: Row[]; scores: { score: number; count: number }[] }
type Query = { preset: string; from: string; to: string; group: string; partnerId: string; categoryId: string };

/**
 * Qualitätsbericht; jede Kennzahl führt in die passende Ticketliste.
 * @namespace nexora.web.controller
 */
export default class ItsmQuality extends ItsmBase {
	private ready: Promise<unknown> | undefined;

	onInit() {
		this.setJson("q", { ...this.period("90"), preset: "90", group: "month", partnerId: "", categoryId: "", rows: [], scoreRows: [], teams: [], partners: [], categories: [] });
		this.router().getRoute("quality")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const query = ((event.getParameter("arguments") as { "?query"?: Partial<Query> })["?query"]) ?? {};
			const preset = query.preset ?? "90";
			const own = preset === "own" && [query.from, query.to].every((d) => /^\d{4}-\d\d-\d\d$/.test(d ?? ""));
			this.patch(this.json("q"), { preset, ...(own ? { from: query.from, to: query.to } : this.period(preset)), group: query.group ?? "month", partnerId: query.partnerId ?? "", categoryId: query.categoryId ?? "" });
			this.ready ??= this.run(async () => {
				const [partners, categories] = await Promise.all([this.partnerChoices(), choices("TicketCategories")]);
				categories[0].text = this.text("view.all");
				this.patch(this.json("q"), { partners, categories });
			});
			void this.ready.then(() => this.load());
		});
	}
	private period(preset: string) {
		const to = berlinDay();
		const year = Number(to.slice(0, 4));
		return { to, from: preset === "30" ? addDays(to, -29) : preset === "year" ? `${year}-01-01` : preset === "12m" ? addDays(`${year - 1}${to.slice(4).replace("02-29", "02-28")}`, 1) : addDays(to, -89) };
	}
	private query() { return this.json("q").getData() as Query; }
	private params() {
		const { from, to, group, partnerId, categoryId } = this.query();
		return new URLSearchParams({ from, to, group, ...(partnerId ? { partnerId } : {}), ...(categoryId ? { categoryId } : {}) }).toString();
	}
	onPreset() { this.onFilter(); }
	onDates(event: DatePicker$ChangeEvent) { if (!event.getParameter("valid") || !this.query().from || !this.query().to) return; this.json("q").setProperty("/preset", "own"); this.onFilter(); }
	onFilter() {
		const { preset, from, to, group, partnerId, categoryId } = this.query();
		this.router().navTo("quality", { "?query": { ...(preset === "90" ? {} : { preset }), ...(preset === "own" ? { from, to } : {}), ...(group === "month" ? {} : { group }), ...(partnerId ? { partnerId } : {}), ...(categoryId ? { categoryId } : {}) } }, true);
	}

	private async load() {
		const model = this.json("q"), wanted = this.params();
		model.setProperty("/busy", true);
		try {
			const own = this.query();
			const [{ total, rows, scores }, teams] = await Promise.all([request<Report>("GET", `/api/v1/itsm/quality?${wanted}`), request<{ value: object[] }>("GET", `/api/v1/itsm/ola?from=${own.from}&to=${own.to}`)]);
			if (wanted !== this.params()) return;
			const { group, from, to } = this.query();
			this.patch(model, {
				teams: teams.value, rows: rows.map((r) => ({ ...r, label: r.label || this.text("itm.noCategory") })), tableTitle: this.text(`itm.by.${group}`), rowHeader: this.text(group === "month" ? "itm.month" : group === "partner" ? "customer" : "category"),
				scoreRows: scores.map((s): BarRow => ({ key: String(s.score), label: this.text(`itm.score.${s.score}`), segments: [{ value: s.count, css: "nxFill1", label: this.text("itm.count") }] }))
			});
			this.showKpis(total, from, to);
		} catch (e) { this.showError(e); }
		model.setProperty("/busy", false);
	}
	private showKpis(t: Metrics, from: string, to: string) {
		const box = this.byId("kpis") as VBox, p = this.itm.percent;
		box.destroyItems();
		const add = (key: string, value: string, hint: string, state: string, list?: Record<string, string>) => box.addItem(new Kpi({ label: this.text(`itm.q.${key}`), value, hint, state, ...(list ? { press: () => this.tickets(list) } : {}) } as object));
		const of = (part: number, all: number) => this.text("itm.partOf", [String(part), String(all)]);
		const resolved = { resolved: `${from}..${to}` };
		add("resolved", String(t.resolved), this.text("itm.createdCount", [String(t.created)]), "None", { ...resolved, quality: "unique" });
		add("response", p(t.responseMet, t.responseTotal), of(t.responseMet, t.responseTotal), this.goal(t.responseMet, t.responseTotal), { ...resolved, quality: "responseMissed" });
		add("resolution", p(t.resolutionMet, t.resolutionTotal), of(t.resolutionMet, t.resolutionTotal), this.goal(t.resolutionMet, t.resolutionTotal), { ...resolved, quality: "resolutionMissed" });
		add("first", p(t.firstTime, t.resolved), of(t.firstTime, t.resolved), "None", { ...resolved, quality: "firstTime" });
		add("reopened", p(t.reopened, t.resolved), of(t.reopened, t.resolved), t.reopened ? "Warning" : "None", { ...resolved, quality: "reopened" });
		// Der Rückstand gilt zum Ende des Zeitraums; nur für heute entspricht er der Liste der offenen Tickets
		add("backlog", String(t.backlog), this.text("itm.atEnd", [this.formatter.day(to)]), "None", to >= berlinDay() ? { quality: "unique", view: "open" } : undefined);
		add("score", this.score(t.averageScore, null), this.text("itm.ratingCount", [String(t.ratings)]), "None");
	}
	/** 90 % sind gut, unter 75 % ist auffällig; ohne Tickets neutral */
	goal(met: number | null, all: number | null) { return !all ? "None" : (met ?? 0) / all >= 0.9 ? "Success" : (met ?? 0) / all >= 0.75 ? "Warning" : "Error"; }
	/** „3 von 4 (75 %)“ */
	partOf(met: number | null, all: number | null) { return all ? `${this.text("itm.partOf", [String(met), String(all)])} (${this.itm.percent(met, all)})` : "–"; }
	score(value: string | null, count: number | null) {
		if (value === null || value === undefined) return "–";
		const text = new Intl.NumberFormat(document.documentElement.lang || "de", { minimumFractionDigits: 1, maximumFractionDigits: 2 }).format(Number(value));
		return count === null ? `${text} / 5` : `${text} (${count})`;
	}
	private tickets(more: Record<string, string>) {
		const { partnerId, categoryId } = this.query();
		this.router().navTo("tickets", { "?query": { view: "all", ...(partnerId ? { partner: partnerId } : {}), ...(categoryId ? { category: categoryId } : {}), ...more } });
	}
	onOpenRow(event: ListItemBase$PressEvent) {
		const row = event.getSource().getBindingContext("q")!.getObject() as Row, { group } = this.query();
		this.tickets({ resolved: `${row.from}..${row.to}`, quality: "unique", ...(group === "partner" ? { partner: row.key } : group === "category" ? { category: row.key || "none" } : {}) });
	}
	onScore(event: Event<{ key: string }>) {
		const { partnerId, from, to } = this.query();
		this.router().navTo("ratings", { "?query": { score: event.getParameter("key"), period: `${from}..${to}`, ...(partnerId ? { partner: partnerId } : {}) } });
	}
	onRatings() { this.router().navTo("ratings", {}); }
	onExport() { URLHelper.redirect(`/api/v1/itsm/quality.csv?${this.params()}`); }
}
