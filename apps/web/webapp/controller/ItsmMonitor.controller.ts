import { uptimePercent } from "nexora/ui/model/uptime";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type VBox from "sap/m/VBox";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type { UptimeDay } from "../control/UptimeBar";
import { ApiError, request } from "../service/Api";
import { foldCard } from "../service/foldCard";
import { etag } from "../service/itsmTools";
import { editMonitor, milliseconds, MONITORS, reason, showAddress, span, type MonitorRow } from "../service/monitorTools";
import ItsmBase from "./ItsmBase";

interface Outage { startedAt: string; endedAt: string | null; failure: string; detail: string; ticketProblem: string; ticketId: string | null }
interface Detail extends MonitorRow { response: { at: string; ms: number | null; failed: boolean }[]; days: UptimeDay[]; outages: Outage[]; openTicket: boolean; publish: boolean; showResponse: boolean; queueName: string | null; method: string; expectStatus: string; mustContain: string; mustNotContain: string; timeoutSeconds: number; slowMs: number | null; certDays: number }

/**
 * Eine überwachte Anwendung: Zustand, Verfügbarkeit, Antwortzeiten und Ausfälle.
 * @namespace nexora.web.controller
 */
export default class ItsmMonitor extends ItsmBase {
	private monitorId = "";
	private timer: ReturnType<typeof setInterval> | undefined;

	onInit() {
		this.setJson("w", { state: "loading" });
		foldCard(this, "monitor-detailCard", this.byId("detailCard") as VBox, true);
		this.router().getRoute("monitor")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const { id } = event.getParameter("arguments") as { id: string };
			if (id !== this.monitorId) this.json("w").setData({ state: "loading" });
			this.monitorId = id;
			void this.load();
		});
		this.timer = this.everyMinute(() => this.load(true));
	}
	onExit() { clearInterval(this.timer); }
	private record() { return this.json("w").getProperty("/record") as Detail; }
	private async load(quiet = false) {
		const id = this.monitorId;
		if (!/^[0-9a-f-]{36}$/i.test(id)) { this.json("w").setData({ state: "missing" }); return; }
		try {
			const data = await request<Detail>("GET", `${MONITORS}/${id}`);
			if (id === this.monitorId) this.show(data);
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) this.json("w").setData({ state: "missing" });
			else if (!quiet) this.showError(e);
		}
	}
	private show(m: Detail) {
		const lang = document.documentElement.lang || "de", percent = (p: number | null) => uptimePercent(p, lang), lines = (list: (string | false)[]) => list.filter(Boolean).join("\n") || "–";
		const time = new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit" });
		this.json("w").setData({
			state: "ready", hasTrend: m.response.some((r) => r.ms !== null),
			uptimeText: this.text("itm.mon.periods", [percent(m.uptimeDay), percent(m.uptimeMonth), percent(m.uptimeQuarter)]),
			uptimeLabel: this.uptimeLabel(m.uptimeQuarter, m.days),
			labels: m.response.map((r) => time.format(new Date(r.at))),
			series: [{ css: "nxFill1", line: "ctlLine1", label: this.text("itm.mon.response"), values: m.response.map((r) => r.ms), texts: m.response.map((r) => (r.ms === null ? this.text(r.failed ? "itm.mon.failed" : "itm.mon.unmeasured") : milliseconds(r.ms) + (r.failed ? ` (${this.text("itm.mon.partly")})` : ""))) }],
			record: {
				...m, ...this.monitorTexts(m), every: m.kind === "heartbeat" ? this.text("itm.mon.beatEvery", [span(m.intervalSeconds), span(m.graceSeconds)]) : span(m.intervalSeconds),
				conditions: m.kind === "heartbeat" ? "–" : lines([
					...(m.kind === "http" ? [`${m.method}, ${this.text("itm.mon.expect")} ${m.expectStatus}`, !!m.mustContain && `${this.text("itm.mon.must")}: ${m.mustContain}`, !!m.mustNotContain && `${this.text("itm.mon.mustNot")}: ${m.mustNotContain}`, !!m.jsonPath && `${m.jsonPath as string}${m.jsonValue ? ` = ${m.jsonValue as string}` : ""}`] : m.kind === "dns" && m.mustContain ? [`${this.text("itm.mon.recordValue")}: ${m.mustContain}`] : []),
					`${this.text("itm.mon.timeoutShort")}: ${span(m.timeoutSeconds)}`, m.slowMs !== null && `${this.text("itm.mon.slow")}: ${milliseconds(m.slowMs)}`
				]),
				reaction: lines([this.text("itm.mon.tellTeam"), m.openTicket && this.text("itm.mon.openTicket") + (m.queueName ? ` (${m.queueName})` : ""), m.publish && this.text("itm.mon.publish"), m.showResponse && this.text("itm.mon.showResponse")]),
				outages: m.outages.map((o) => ({
					...o, ended: o.endedAt ? this.formatter.dateTime(o.endedAt) : this.text("itm.mon.ongoing"), length: this.length((Date.parse(o.endedAt ?? new Date().toISOString()) - Date.parse(o.startedAt)) / 60_000), why: reason(this, o.failure, o.detail),
					problem: o.ticketProblem && !o.ticketId ? this.text("itm.mon.noTicket") : ""
				}))
			}
		});
	}
	/** Dauer eines Ausfalls: höchstens zwei Einheiten */
	private length(minutes: number) {
		const all = Math.max(1, Math.round(minutes)), parts = [[Math.floor(all / 1440), "day"], [Math.floor(all / 60) % 24, "hour"], [all % 60, "minute"]] as const;
		return parts.filter(([n]) => n > 0).slice(0, 2).map(([n, unit]) => new Intl.NumberFormat(document.documentElement.lang || "de", { style: "unit", unit, unitDisplay: "short" }).format(n)).join(" ");
	}
	async onCheck() {
		if (await this.run(() => request("POST", `${MONITORS}/${this.monitorId}/check`))) this.toast("itm.mon.checkedNow");
		await this.load();
	}
	async onEdit() {
		if (!this.may("tenant.write") || this.json("w").getProperty("/state") !== "ready") return;
		if (await editMonitor(this, () => this.partnerChoices([this.record().partnerId!]), this.record())) this.toast();
		await this.load();
	}
	private confirm(key: string, action: string, go: () => Promise<void>) {
		MessageBox.confirm(this.text(key, [this.record().name]), { actions: [this.text(action), MessageBox.Action.CANCEL], emphasizedAction: this.text(action), onClose: (chosen: string | null) => { if (chosen === this.text(action)) void go(); } });
	}
	onRenew() {
		this.confirm("itm.mon.renewConfirm", "itm.mon.renew", async () => {
			let url = "";
			if (await this.run(async () => { ({ url = "" } = await request<MonitorRow>("POST", `${MONITORS}/${this.monitorId}/token`, undefined, etag(this.record().version))); })) await showAddress(this, url);
			await this.load();
		});
	}
	onRemove() {
		this.confirm("itm.mon.removeConfirm", "delete", async () => {
			if (await this.run(() => request("DELETE", `${MONITORS}/${this.monitorId}`, undefined, etag(this.record().version)))) { MessageToast.show(this.text("itm.mon.removed"), { closeOnBrowserNavigation: false }); this.onNavBack(); } else await this.load();
		});
	}
	onNavBack() { this.router().navTo("status", { "?query": { tab: "monitors" } } as never); }
	onOpenPartner() { this.router().navTo("partner", { id: this.record().partnerId! }); }
	onOpenStatus() { this.router().navTo("status", {}); }
	onOpenTicket(event: Event) { this.router().navTo("ticket", { id: ((event.getSource() as unknown as Control).getBindingContext("w")!.getObject() as Outage).ticketId! }); }
}
