import type { Button$PressEvent } from "sap/m/Button";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import InstanceManager from "sap/m/InstanceManager";
import type VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import type Event from "sap/ui/base/Event";
import type { BarRow } from "../control/BarList";
import { request } from "../service/Api";
import { countTile, loadTiles, manageTiles, openTile, tileKpi, type Tile, type TileKpi } from "../service/homeTiles";
import { expiringKey } from "../service/listFields";
import { type Period, PeriodPicker } from "../service/period";
import { arrange } from "../service/personalize";
import salesFormatter from "../model/salesFormatter";
import searchFormatter, { target, type Hit } from "../model/searchFormatter";
import BaseController from "./BaseController";
import { SALES_CARDS, salesCards } from "./HomeSales";

type Query = Record<string, string>;
interface Kpi { label: string; value: string; hint: string; state: string; route: string; query: Query }
interface Cockpit {
	workspace: "customer" | "technician" | "desk" | "office"; layout: { order?: string[]; hidden?: string[] } | null; generatedAt: string; periods: { flow: Period; sla: Period; expiring: Period }; flowStep?: "day" | "week" | "month"; flowBefore?: { created: number; resolved: number };
	counts?: Record<string, number>; devices?: number; waiting?: object[]; latest?: object[]; due?: object[]; expiring?: object[]; activity?: object[];
	flow?: { day: string; created: number; resolved: number }[]; backlog?: { age: number; priority: number; count: number }[];
	sla?: { target: string; met: number; missed: number }[]; workload?: { id: string | null; name: string | null; overdue: number; waiting: number; open: number }[];
}

/** Zeilen in den langen Listen; „Alle anzeigen“ führt zum Rest */
const SHORT = 6;
/** So alt darf der Stand werden, bevor die offene Seite nachlädt */
const REFRESH = 120_000;

/** Bereiche und ihre Reihenfolge je Arbeitsplatz; persönliche Anpassungen liegen beim Benutzer. */
const LAYOUT: Record<Cockpit["workspace"], string[]> = {
	desk: ["tiles", "due", "waiting", "flow", "backlog", "sla", "workload", "activity", "expiring", ...SALES_CARDS, "partners", "favorites", "recent"],
	technician: ["tiles", "waiting", "due", "backlog", "flow", "sla", "workload", "expiring", "activity", "favorites", "recent", "partners", ...SALES_CARDS],
	office: ["tiles", ...SALES_CARDS, "partners", "favorites", "recent", "due", "flow", "backlog", "sla", "workload", "expiring", "activity"],
	customer: ["waiting", "latest", "expiring", "activity"]
};

/**
 * @namespace nexora.web.controller
 */
export default class Home extends BaseController {
	sf = salesFormatter;
	find = searchFormatter;
	private layoutOf: { order: string[]; hidden: string[] } = { order: [], hidden: [] };
	private available: string[] = [];
	private timer: ReturnType<typeof setInterval> | undefined;
	private loadedAt = 0;
	private shown = "";
	private counting = 0;
	private periods: Record<"flow" | "sla" | "expiring", PeriodPicker>;

	onInit() {
		this.setJson("home", { loading: true, kpis: [], partners: [], favorites: [], recent: [] });
		const period = (key: string, preset: string, ahead = false) => new PeriodPicker(this, `${key}Period`, { name: `home-${key}`, about: this.text(`hm.section.${key}`), preset, ahead, changed: () => void this.load() });
		this.periods = { flow: period("flow", "14"), sla: period("sla", "30"), expiring: period("expiring", "60", true) };
		this.router().getRoute("home")!.attachPatternMatched(() => void this.load());
		this.timer = setInterval(this.onVisible, REFRESH / 4);
		document.addEventListener("visibilitychange", this.onVisible);
	}
	onExit() { clearInterval(this.timer); document.removeEventListener("visibilitychange", this.onVisible); }
	onRefresh() { void this.load(); }
	private readonly onVisible = () => { this.refreshIfStale(); };
	/** Nur wenn die Seite zu sehen ist und nichts darüber offen steht; sonst spränge der Inhalt unter der Hand weg. */
	private refreshIfStale() {
		if (document.hidden || this.router().getHashChanger().getHash() !== "" || InstanceManager.hasOpenDialog() || InstanceManager.hasOpenPopover() || Date.now() - this.loadedAt < REFRESH) return;
		void this.load(true);
	}

	/** `quiet`: von selbst, ohne Ladeanzeige und ohne Fehlermeldung; unveränderte Zahlen werden nicht neu gezeichnet */
	private async load(quiet = false) {
		const model = this.json("home");
		this.loadedAt = Date.now();
		if (!quiet) model.setProperty("/loading", true);
		try {
			const [home, data, sales, tiles] = await Promise.all([
				request<{ counts: Record<string, number>; favorites: object[]; recent: object[] }>("GET", "/api/v1/home"),
				request<Cockpit>("GET", "/api/v1/cockpit"), this.may("sales.read") ? request<Parameters<typeof salesCards>[1]>("GET", "/api/v1/sales/overview") : null,
				this.session().partner ? [] : loadTiles().then((r) => r.value)
			]);
			const shown = JSON.stringify([home, { ...data, generatedAt: "" }, sales, tiles]);
			if (quiet && shown === this.shown) { model.setProperty("/stand", this.stand(data)); void this.count(); return; }
			this.shown = shown;
			const cards = salesCards(this, sales);
			model.setData({
				...data, due: data.due?.slice(0, SHORT), activity: data.activity?.slice(0, SHORT), favorites: home.favorites, recent: home.recent, failed: false, kpis: this.kpis(data), partners: this.partnerKpis(home.counts), tiles: this.tileKpis(tiles),
				withoutBilling: home.counts.withoutBillingAddress, stand: this.stand(data), subtitle: this.text(`hm.workspace.${data.workspace}`),
				...this.charts(data), ...cards
			});
			for (const key of ["flow", "sla", "expiring"] as const) this.periods[key].show(data.periods[key]);
			const present: Record<string, unknown> = { ...data, ...cards, favorites: true, recent: true, partners: true, tiles: tiles.length > 0 };
			this.available = LAYOUT[data.workspace].filter((key) => present[key]);
			this.showLayout(data.layout);
			void this.count();
		} catch (e) {
			if (quiet) return;
			model.setProperty("/failed", true);
			this.showError(e);
		} finally { model.setProperty("/loading", false); }
	}

	// ── Eigene Kennzahlen ──
	/** Bis zur neuen Zahl bleibt die bisherige stehen, damit nichts springt */
	private tileKpis(tiles: Tile[]): TileKpi[] {
		const before = (this.json("home").getProperty("/tiles") ?? []) as TileKpi[];
		return tiles.map((tile) => tileKpi(this, tile, before.find((b) => b.id === tile.id)?.value));
	}
	/** Jede Zahl für sich: Eine langsame oder fehlerhafte Ansicht hält weder die Seite noch die übrigen auf */
	private async count() {
		const model = this.json("home"), turn = ++this.counting;
		await Promise.all(((model.getProperty("/tiles") ?? []) as TileKpi[]).map(async (kpi, i) => {
			const counted = await countTile(this, kpi);
			if (turn === this.counting) model.setProperty(`/tiles/${i}`, counted);
		}));
	}
	onTiles() { void manageTiles(this, () => void this.load()); }
	onTile(event: Event) {
		const { tile, open } = (event.getSource() as Control).getBindingContext("home")!.getObject() as TileKpi;
		if (open) openTile(this, tile); else this.onTiles();
	}

	private stand(data: Cockpit) { return this.text("hm.stand", [this.formatter.dateTime(data.generatedAt)]); }

	// ── Kennzahlen ──
	private kpis({ counts, devices, workspace }: Cockpit): Kpi[] {
		const me = this.session().id;
		const tile = (key: string, view: string, query: Query = {}, state = "None"): Kpi[] => {
			const value = counts?.[key];
			// Der Auslieferungswert "open" steht nicht in der URL; "std" verhindert, dass die eigene Standardansicht greift
			return value === undefined ? [] : [{ label: this.text(`hm.kpi.${key}`), value: String(value), hint: this.text(`hm.hint.${key}`), state: value ? state : "None", route: "tickets", query: { ...(view === "open" ? {} : { view }), ...query, v: "std" } }];
		};
		const mine = { assignee: me };
		const tiles = workspace === "customer"
			? [...(this.may("ticket.create") ? tile("waitingCustomer", "waiting", {}, "Warning") : []), ...tile("resolved", "resolved", {}, "Success"), ...(this.may("ticket.approve") ? tile("approval", "approval", {}, "Warning") : []), ...tile("open", "open")]
			: workspace === "technician"
				? [...tile("mineOverdue", "overdue", mine, "Error"), ...tile("mineDueToday", "dueToday", mine, "Warning"), ...tile("mineUnanswered", "unanswered", mine, "Warning"), ...tile("mine", "mine"), ...tile("unassigned", "unassigned"), ...tile("overdue", "overdue", {}, "Error")]
				: [...tile("overdue", "overdue", {}, "Error"), ...tile("dueToday", "dueToday", {}, "Warning"), ...tile("unassigned", "unassigned", {}, "Warning"), ...tile("unanswered", "unanswered", {}, "Warning"), ...tile("open", "open"), ...tile("mine", "mine")];
		return devices === undefined || workspace !== "customer" ? tiles : [...tiles, { label: this.text("assets"), value: String(devices), hint: this.text("hm.hint.devices"), state: "None", route: "assets", query: { v: "std" } }];
	}
	private partnerKpis(counts: Record<string, number>): Kpi[] {
		return ["customers", "prospects", "suppliers"].map((view) => ({ label: this.text(view), value: String(counts[view]), hint: "", state: "None", route: "partners", query: { view, v: "std" } }));
	}
	private may(permission: string) { return this.session().permissions.includes(permission); }

	// ── Diagramme ──
	private charts({ flow, flowStep, flowBefore, backlog, sla, workload }: Cockpit) {
		const segments = (rows: [string, string, number][]) => rows.map(([css, key, value]) => ({ css, label: this.text(key), value }));
		return {
			...(flow ? {
				days: flow.map((f) => { const [y, m, d] = f.day.split("-"); return flowStep === "month" ? `${m}/${y}` : `${d}.${m}.`; }), dayHeader: this.text(`hm.${flowStep ?? "day"}`),
				series: [{ css: "nxFill1", label: this.text("hm.created"), values: flow.map((f) => f.created) }, { css: "nxFill2", label: this.text("hm.resolved"), values: flow.map((f) => f.resolved) }],
				flowSummary: this.text("hm.flowSummary", [String(flow.reduce((n, f) => n + f.created, 0)), String(flow.reduce((n, f) => n + f.resolved, 0))]),
				flowBeforeText: flowBefore ? this.text("hm.flowBefore", [String(flowBefore.created), String(flowBefore.resolved)]) : ""
			} : {}),
			...(backlog ? {
				backlogRows: backlog.length ? [0, 1, 2, 3, 4].map((age): BarRow => ({
					label: this.text(`hm.age.${age}`), segments: [1, 2, 3, 4].map((p) => ({ css: `nxFillP${p}`, label: this.text(`priority.${p}`), value: backlog.find((b) => b.age === age && b.priority === p)?.count ?? 0 }))
				})) : []
			} : {}),
			...(sla ? {
				slaRows: ["response", "resolution"].flatMap((target): BarRow[] => {
					const row = sla.find((s) => s.target === target);
					return row ? [{ label: this.text(`slaTarget.${target}`), end: `${Math.round((100 * row.met) / (row.met + row.missed))} %`, segments: segments([["nxFillGood", "hm.met", row.met], ["nxFillBad", "hm.missed", row.missed]]) }] : [];
				})
			} : {}),
			...(workload ? {
				workloadRows: workload.map((w): BarRow => ({
					key: w.id ?? "", label: w.name ?? this.text("unassigned"), segments: segments([["nxFillBad", "hm.overdue", w.overdue], ["nxFillWait", "hm.waiting", w.waiting], ["nxFill1", "hm.other", Math.max(0, w.open - w.overdue - w.waiting)]])
				}))
			} : {})
		};
	}

	// ── Anordnung ──
	private showLayout(layout: Cockpit["layout"]) {
		const known = (layout?.order ?? []).filter((k) => this.available.includes(k));
		// Eigene Kennzahlen stehen vorn, bis jemand sie selbst einordnet
		const fresh = this.available.filter((k) => !known.includes(k));
		this.layoutOf = { order: [...fresh.filter((k) => k === "tiles"), ...known, ...fresh.filter((k) => k !== "tiles")], hidden: (layout?.hidden ?? []).filter((k) => this.available.includes(k)) };
		const box = this.byId("cards") as VBox;
		const all = Object.values(LAYOUT).flat();
		for (const key of new Set(all)) (this.byId(`card-${key}`) as Control).setVisible(this.available.includes(key) && !this.layoutOf.hidden.includes(key));
		this.layoutOf.order.forEach((key, i) => {
			const card = this.byId(`card-${key}`) as Control;
			if (box.indexOfItem(card) === i) return;
			box.removeItem(card);
			box.insertItem(card, i);
		});
	}
	onArrange(event: Button$PressEvent) {
		const items = this.layoutOf.order.map((name) => ({ name, label: this.text(`hm.section.${name}`), visible: !this.layoutOf.hidden.includes(name) }));
		arrange(this, event.getSource(), this.text("hm.arrange"), items, (result) => void this.saveLayout({ order: result.map((r) => r.name), hidden: result.filter((r) => !r.visible).map((r) => r.name) }), () => void this.saveLayout(null));
	}
	private async saveLayout(layout: Cockpit["layout"]) {
		if (await this.run(() => request("PUT", "/api/v1/me/preferences/home", { value: layout }))) this.showLayout(layout);
	}

	// ── Sprünge ──
	onKpi(event: Event) {
		const { route, query } = (event.getSource() as Control).getBindingContext("home")!.getObject() as Kpi;
		this.router().navTo(route, { "?query": query });
	}
	onWorkload(event: Event<{ key: string }>) { this.router().navTo("tickets", { "?query": { assignee: event.getParameter("key") || "none", v: "std" } }); }
	onAll(event: Button$PressEvent) {
		const [route, view, sort] = (event.getSource().data("to") as string).split(" ");
		const { preset, from, to } = this.periods.expiring.value, ending = preset === "own" ? { ends: `${from}..${to}` } : { expiring: expiringKey(preset) };
		this.router().navTo(route, { "?query": { ...(view === "expiring" ? ending : view && view !== "open" ? { view } : {}), ...(sort ? { sort } : {}), v: "std" } });
	}
	private id(event: ListItemBase$PressEvent) { return event.getSource().getBindingContext("home")!.getProperty("id") as string; }
	onReport() { this.router().navTo("tickets", { "?query": { newFor: "me" } }); }
	onOpenQuote(event: ListItemBase$PressEvent) { this.router().navTo("quote", { id: this.id(event) }); }
	/** Wiedervorlage öffnen, sonst den Bezug, an dem sie hängt */
	onOpenFollowUp(event: ListItemBase$PressEvent) {
		const a = event.getSource().getBindingContext("home")!.getObject() as Record<"opportunityId" | "leadId" | "partnerId", string | null>;
		if (a.opportunityId) this.router().navTo("opportunity", { id: a.opportunityId }); else if (a.leadId) this.router().navTo("lead", { id: a.leadId }); else if (a.partnerId) this.router().navTo("partner", { id: a.partnerId });
	}
	onStage() { this.router().navTo("pipeline"); }
	onShortcut(event: ListItemBase$PressEvent) { const { route, id } = target(event.getSource().getBindingContext("home")!.getObject() as Hit); this.router().navTo(route, { id }); }
	onOpenTicket(event: ListItemBase$PressEvent) { this.router().navTo("ticket", { id: this.id(event) }); }
	onOpenAsset(event: ListItemBase$PressEvent) { this.router().navTo("asset", { id: this.id(event) }); }

	// ── Texte ──
	reason(reason: string | null) { return reason ? this.text(`hm.reason.${reason}`) : ""; }
	reasonState(reason: string | null) { return reason === "overdue" ? "Error" : reason === "new" || reason === "confirm" ? "Information" : "Warning"; }
	facts(...parts: (string | null)[]) { return parts.filter(Boolean).join(" · "); }
	waitingFacts(number: string | null, partner: string | null) { return this.facts(number, partner); }
	activityText(kind: string | null, actor: string | null, at: string | null, number: string | null) { return kind ? this.facts(this.text(`hm.activity.${kind}`), actor, number, this.formatter.dateTime(at)) : ""; }
	activityIcon(kind: string | null) { return `sap-icon://${({ created: "add-document", resolved: "accept", note: "notes" } as Record<string, string>)[kind ?? ""] ?? "discussion"}`; }
	expiryText(kind: string | null, day: string | null, partner: string | null) { return kind ? this.facts(this.text(`hm.expiry.${kind}`), this.formatter.day(day), partner) : ""; }
	expiryLeft(days: number | null) { return days === null ? "" : days < 0 ? this.text("hm.expired") : days === 0 ? this.text("hm.today") : this.text("hm.inDays", [String(days)]); }
	expiryState(days: number | null) { return days === null ? "None" : days < 0 ? "Error" : days <= 14 ? "Warning" : "None"; }
}
