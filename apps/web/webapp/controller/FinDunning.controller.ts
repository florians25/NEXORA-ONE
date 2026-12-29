import type { CheckBox$SelectEvent } from "sap/m/CheckBox";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Event from "sap/ui/base/Event";
import { request } from "../service/Api";
import FinanceBase, { F, match, total, type List, type OpenItem, type Versioned } from "./FinanceBase";

interface Run extends Versioned { status: string; notices: (Versioned & { selected: boolean })[] }

/**
 * @namespace nexora.web.controller
 */
export default class FinDunning extends FinanceBase {
	private id = "";

	onInit() {
		this.setJson("d", { runs: [], overdue: [], overdueTotal: "0.00", run: null, open: false, selected: 0, loading: true });
		this.onRoute("finDunning", (_a, q) => { this.id = q.id ?? ""; void this.load(); });
	}
	private async load() {
		await this.run(async () => {
			const [list, run, items] = await Promise.all([request<List<object>>("GET", `${F}/dunning-runs`), this.id ? request<Run>("GET", `${F}/dunning-runs/${this.id}`) : null, request<List<OpenItem>>("GET", `${F}/open-items?side=receivable`)]), overdue = items.value.filter((o) => o.daysOverdue > 0);
			this.patch(this.json("d"), { overdue, overdueTotal: total(overdue.map((o) => o.open)), runs: list.value, run, open: run?.status === "proposed" && this.may("finance.write"), selected: run?.notices.filter((n) => n.selected).length ?? 0 });
		});
		this.json("d").setProperty("/loading", false);
	}
	private current() { return this.json("d").getProperty("/run") as Run; }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("finDunning", { "?query": { id: this.row<Versioned>(event, "d").id } }); }
	onCloseRun() { this.router().navTo("finDunning", {}); }
	onPropose() { void this.run(async () => { const { id } = await request<{ id: string }>("POST", `${F}/dunning-runs`); this.router().navTo("finDunning", { "?query": { id } }); }); }
	async onSelect(event: CheckBox$SelectEvent) {
		const n = this.row<Versioned>(event, "d");
		await this.run(() => request("PATCH", `${F}/dunning-notices/${n.id}`, { selected: event.getParameter("selected") }, match(n)));
		await this.load();
	}
	onLetter(event: Event) { this.view(`${F}/dunning-notices/${this.row<Versioned>(event as never, "d").id}/pdf`); }
	private async release(send: boolean) {
		const run = this.current();
		if (!(await this.confirm(this.text(send ? "fin.dunningConfirmMail" : "fin.dunningConfirm", [String(this.json("d").getProperty("/selected"))]), this.text(send ? "fin.dunningReleaseMail" : "fin.dunningRelease")))) return;
		if (await this.run(() => request("POST", `${F}/dunning-runs/${run.id}/release`, { send }, match(run)))) this.toast();
		await this.load();
	}
	onRelease() { void this.release(false); }
	onReleaseMail() { void this.release(true); }
	async onDiscard() {
		const run = this.current();
		if (await this.confirm(this.text("fin.dunningDiscard"), this.text("fin.discard"))) { await this.run(() => request("POST", `${F}/dunning-runs/${run.id}/discard`, undefined, match(run))); await this.load(); }
	}
}
