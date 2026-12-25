import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import AccountingBase, { L } from "./AccountingBase";
import { match } from "./FinanceBase";

interface Check { key: string; count: number; amount?: string; severity: "error" | "warning" | "info"; route: string; query?: Record<string, string> }
interface Period { id: string; version: number; month: string; status: string; closedBy: string; closedAt: string | null; closeNote: string; checks: Check[] }
const STATE = { error: ["Error", "error"], warning: ["Warning", "alert"], info: ["Information", "information"], ok: ["Success", "sys-enter-2"] } as const;

/**
 * Prüfliste und Abschluss eines Buchungsmonats
 * @namespace nexora.web.controller
 */
export default class FinClosing extends AccountingBase {
	private key = "";
	onInit() { this.setJson("d", { checks: [], errorCount: 0, warningCount: 0, passed: 0, loading: true }); this.onRoute("finClosing", (a) => { this.key = a.id; this.reload(); }); }
	private period() { return this.json("d").getData() as Period & { errorCount: number }; }
	protected reload() { void this.load(); }
	private async load() {
		this.json("d").setProperty("/loading", true);
		await this.run(async () => {
			const p = await request<Period>("GET", `${L}/periods/${this.key}`), found = (s: string) => p.checks.filter((c) => c.count && c.severity === s).length;
			const checks = p.checks.map((c) => { const s = c.count ? c.severity : "ok"; return { ...c, state: STATE[s][0], icon: `sap-icon://${STATE[s][1]}`, stateText: this.text(`acc.state.${s}`), title: this.text(`acc.check.${c.key}`), hint: this.text(`acc.check.${c.key}.hint`), finding: c.count ? (c.amount === undefined ? this.text("acc.found", [String(c.count)]) : this.ff.money(c.amount)) : "–" }; });
			this.patch(this.json("d"), { ...p, checks, errorCount: found("error"), warningCount: found("warning"), passed: p.checks.filter((c) => !c.count).length, closedText: p.status === "closed" ? [this.text("acc.closedBy", [p.closedBy, this.ff.dateTime(p.closedAt)]), p.closeNote].filter(Boolean).join(" ") : "" });
		});
		this.json("d").setProperty("/loading", false);
	}
	onRefresh() { this.reload(); }
	onPeriods() { this.router().navTo("finLedger", { "?query": { tab: "periods" } }); }
	onGoto(event: { getSource(): Control }) { const c = this.row<Check>(event, "d"); this.router().navTo(c.route, c.query ? { "?query": c.query } : {}); }
	async onClose() {
		const p = this.period(), save = (status: string, note: string) => request("PUT", `${L}/periods/${p.id}`, { status, note }, match(p));
		if (p.status === "closed") { if (await this.confirm(this.text("fin.reopenConfirm", [this.ff.month(p.month)]), this.text("fin.reopen"))) this.done(this.run(() => save("open", ""))); return; }
		const must = p.errorCount > 0;
		this.done(this.ask({
			title: this.text("fin.closePeriod"), saveText: this.text("fin.closePeriod"), data: { hint: must ? this.text("acc.closeWithErrors", [String(p.errorCount)]) : this.text("fin.closeConfirm", [this.ff.month(p.month)]), note: "" },
			fields: [{ name: "hint", label: "fin.important", type: "strip" }, { name: "note", label: must ? "fin.reason" : "acc.note", type: "area", required: must, maxLength: 1000 }], save: (v) => save("closed", v.note as string)
		}));
	}
}
