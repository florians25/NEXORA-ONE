import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { request } from "../service/Api";
import { ensureConfirmed } from "nexora/ui/service/stepUp";
import FinanceBase, { F, match, type List, type Versioned } from "./FinanceBase";

interface Run extends Versioned { number: string; kind: string; scheme: string | null; status: string; total: string }

/**
 * @namespace nexora.web.controller
 */
export default class FinPaymentRuns extends FinanceBase {
	private id = "";

	onInit() {
		this.setJson("r", { runs: [], run: null, loading: true });
		this.onRoute("finPaymentRuns", (_a, q) => { this.id = q.id ?? ""; void this.load(); });
	}
	private async load() {
		await this.run(async () => {
			const kindText = (r: Run) => [this.text(`fin.runKind.${r.kind}`), r.scheme].filter(Boolean).join(" ");
			const [list, run] = await Promise.all([request<List<Run>>("GET", `${F}/payment-runs`), this.id ? request<Run>("GET", `${F}/payment-runs/${this.id}`) : null]);
			this.patch(this.json("r"), { runs: list.value.map((r) => ({ ...r, kindText: kindText(r) })), run: run && { ...run, kindText: kindText(run) } });
		});
		this.json("r").setProperty("/loading", false);
	}
	private current() { return this.json("r").getProperty("/run") as Run; }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("finPaymentRuns", { "?query": { id: this.row<Run>(event, "r").id } }); }
	onCloseRun() { this.router().navTo("finPaymentRuns", {}); }
	async onExport() {
		const run = this.current();
		if (!(await this.confirm(this.text("fin.exportConfirm", [this.ff.money(run.total)]), this.text("fin.exportRun")))) return;
		if (await this.run(() => request("POST", `${F}/payment-runs/${run.id}/export`, undefined, match(run)))) this.onDownload();
		await this.load();
	}
	onDownload() {
		let ok = false;
		void this.run(async () => { ok = await ensureConfirmed(); }).then(() => ok ? this.openFile(`${F}/payment-runs/${this.current().id}/file`) : undefined);
	}
	onCancel() { const run = this.current(); void this.reason(this.text("fin.cancelRun"), (reason) => request("POST", `${F}/payment-runs/${run.id}/cancel`, { reason }, match(run))).then((ok) => { if (ok) void this.load(); }); }
}
