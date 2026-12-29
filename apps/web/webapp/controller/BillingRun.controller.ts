import type { Button$PressEvent } from "sap/m/Button";
import type { Link$PressEvent } from "sap/m/Link";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import { ApiError, request } from "../service/Api";
import type VBox from "sap/m/VBox";
import { foldCard } from "../service/foldCard";
import { loadDocumentFlow } from "../service/documentFlow";
import { addRelated } from "../service/related";
import { pathSteps } from "../service/shownTab";
import ContractBase, { etag, R } from "./ContractBase";

interface Line { id: string; contractId: string; partnerId: string; contractNumber: string; partnerName: string; name: string; description: string; settlement: string; kind: string; status: string; message: string; withdrawnAt: string | null; billableStatus: string | null }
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
		this.setJson("flow", { rows: [], related: [] });
		addRelated(this, 0, [{ id: "toBillables", text: this.text("mc.run.billables"), model: "run", path: "/mayBill", press: () => { this.router().navTo("finBillables", {}); } }]);
		for (const id of ["runCard"]) foldCard(this, `billing-run-${id}`, this.byId(id) as VBox, true);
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
			const skipped = run.lines.filter((l) => l.status === "skipped").length;
			this.patchModel("run", {
				...run, state: "ready", settledCount: String(run.lines.filter((l) => l.status === "done").length), skippedText: skipped ? this.text("con.run.skipped", [String(skipped)]) : "",
				steps: this.steps(run.status), mayBill: run.status === "done" && this.may("invoice.write") && run.lines.some((l) => l.billableStatus === "open"),
				lines: run.lines.map((l) => ({ ...l, note: this.cf.runMessage.call(this, l.message), mayWithdraw: l.status === "done" && !l.withdrawnAt && !["drafted", "invoiced"].includes(l.billableStatus ?? "") && this.may("billing.run") }))
			});
			this.onFilter();
			void this.run(() => loadDocumentFlow(this, "billing_run", id));
			// Der Hintergrunddienst arbeitet; Stand nachladen, solange die Seite offen ist
			if (["approved", "running"].includes(run.status)) this.poll = setTimeout(() => { if (this.getView()!.getDomRef()) void this.load(); }, 2000);
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) this.patchModel("run", { state: "missing" });
			else this.showError(e);
		}
	}
	private steps(status: string) {
		const way = ["preview", "approved", "running", "done"], at = way.indexOf(status);
		return at >= 0 ? pathSteps(this, "con.run.", way, at, [], status === "done" ? "done" : "current") : pathSteps(this, "con.run.", status === "failed" ? ["preview", "approved", "failed"] : ["preview", status], status === "failed" ? 2 : 1, [], "ended");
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
	onOpenPartner(event: Link$PressEvent) { this.router().navTo("partner", { id: (event.getSource().getBindingContext("run")!.getObject() as Line).partnerId }); }
	onOpenContract(event: Link$PressEvent) { this.router().navTo("contract", { id: (event.getSource().getBindingContext("run")!.getObject() as Line).contractId }); }
	onWithdraw(event: Button$PressEvent) {
		const l = event.getSource().getBindingContext("run")!.getObject() as Line;
		void this.withReason("con.line.withdraw", (reason) => request("POST", `${R}/billing-run-lines/${l.id}/withdraw`, { reason }), "con.line.withdraw").then((ok) => { if (ok) void this.load(); });
	}
}
