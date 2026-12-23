import type { Button$PressEvent } from "sap/m/Button";
import type { Link$PressEvent } from "sap/m/Link";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import { ApiError, request } from "../service/Api";
import ContractBase, { etag, R } from "./ContractBase";

interface Line { id: string; contractId: string; contractNumber: string; partnerName: string; name: string; description: string; settlement: string; kind: string; status: string; message: string; withdrawnAt: string | null; billableStatus: string | null }
interface Run {
	id: string; etag: string; number: string; status: string; lineCount: number; message: string; createdByName: string; createdAt: string; approvedByName: string | null; approvedAt: string | null; startedAt: string | null; finishedAt: string | null; lines: Line[];
	q: string; view: string;
}

/**
 * @namespace nexora.web.controller
 */
export default class BillingRun extends ContractBase {
	private runId = "";
	private poll: ReturnType<typeof setTimeout>;

	onInit() {
		this.setJson("run", { state: "loading", q: "", view: "all" });
		this.json("run").setSizeLimit(5000);
		this.router().getRoute("billingRun")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			this.runId = (event.getParameter("arguments") as { id: string }).id;
			this.json("run").setData({ state: "loading", q: "", view: "all" });
			void this.load();
		});
	}
	onExit() { clearTimeout(this.poll); }
	private data() { return this.json("run").getData() as Run; }
	private async load() {
		clearTimeout(this.poll);
		const id = this.runId;
		if (!/^[0-9a-f-]{36}$/i.test(id)) { this.patchModel("run", { state: "missing" }); return; }
		try {
			const run = await request<Run>("GET", `${R}/billing-runs/${id}`);
			if (id !== this.runId) return;
			const step = (key: string, at: string | null, name: string | null = null) => (at ? [`${this.text(key)}: ${this.formatter.dateTime(at)}${name ? `, ${name}` : ""}`] : []);
			const skipped = run.lines.filter((l) => l.status === "skipped").length;
			this.patchModel("run", {
				...run, state: "ready", settledCount: String(run.lines.filter((l) => l.status === "done").length), skippedText: skipped ? this.text("con.run.skipped", [String(skipped)]) : "",
				protocol: [...step("con.run.created", run.createdAt, run.createdByName), ...step("con.run.approvedAt", run.approvedAt, run.approvedByName), ...step("con.run.started", run.startedAt), ...step("con.run.finished", run.finishedAt)].join(" · "),
				lines: run.lines.map((l) => ({ ...l, note: this.cf.runMessage.call(this, l.message), mayWithdraw: l.status === "done" && !l.withdrawnAt && !["drafted", "invoiced"].includes(l.billableStatus ?? "") && this.may("billing.run") }))
			});
			this.onFilter();
			// Der Hintergrunddienst arbeitet; Stand nachladen, solange die Seite offen ist
			if (["approved", "running"].includes(run.status)) this.poll = setTimeout(() => { if (this.getView()!.getDomRef()) void this.load(); }, 2000);
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) this.patchModel("run", { state: "missing" });
			else this.showError(e);
		}
	}
	onFilter() {
		const { lines, q, view } = this.data(), term = q.trim().toLowerCase();
		this.json("run").setProperty("/shown", lines.filter((l) => (view === "all" || l.settlement === view || l.kind === view) && (!term || `${l.partnerName} ${l.contractNumber} ${l.name} ${l.description}`.toLowerCase().includes(term))));
	}
	private async act(action: string) {
		const run = this.data();
		if (await this.run(() => request("POST", `${R}/billing-runs/${run.id}/${action}`, {}, etag(run.etag)))) this.toast();
		await this.load();
	}
	async onApprove() { if (await this.confirm(this.text("con.run.approveText", [String(this.data().lineCount)]), this.text("con.run.approve"))) await this.act("approve"); }
	onRetry() { void this.act("retry"); }
	async onCancel() { if (await this.confirm(this.text("con.run.cancelText"), this.text("con.run.cancel"))) await this.act("cancel"); }
	onRefresh() { void this.load(); }
	onNavBack() { this.router().navTo("billingRuns"); }
	onOpenContract(event: Link$PressEvent) { this.router().navTo("contract", { id: (event.getSource().getBindingContext("run")!.getObject() as Line).contractId }); }
	onWithdraw(event: Button$PressEvent) {
		const l = event.getSource().getBindingContext("run")!.getObject() as Line;
		void this.withReason("con.line.withdraw", (reason) => request("POST", `${R}/billing-run-lines/${l.id}/withdraw`, { reason }), "con.line.withdraw").then((ok) => { if (ok) void this.load(); });
	}
}
