import type VBox from "sap/m/VBox";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import { ApiError, request } from "../service/Api";
import { etag } from "../service/itsmTools";
import { type Definition, Describe, Grid, places } from "../service/workflowTools";
import WfBase, { R } from "./WfBase";
import { type LogStep, logText } from "./WfSimulation";

export interface RunRow { id: string; version: number; workflowId: string; workflowName: string; workflowVersion: number; object: string; recordId: string; number: string; title: string; cause: string; startedByName: string; parentId: string | null; status: string; stepId: string | null; waitKind: string | null; dueAt: string | null; error: string; createdAt: string }
interface Detail extends RunRow { definition: Definition; steps: (LogStep & { createdAt: string })[]; deliveries: { endpoint: string; status: string; attempts: number; httpStatus: number | null; detail: string; createdAt: string }[]; children: RunRow[] }

/**
 * Eine Ausführung mit vollständigem Protokoll.
 * @namespace nexora.web.controller
 */
export default class WfRun extends WfBase {
	private key = "";
	private log: Grid;
	private deliveries: Grid;
	private children: Grid;
	private run_: Detail;

	onInit() {
		this.setJson("w", { state: "loading" });
		this.log = new Grid(this, "log", { title: "wf.log", columns: [{ label: "wf.step", width: "14rem" }, { label: "wf.outcome", width: "9rem" }, { label: "details" }, { label: "wf.at", width: "11rem" }] });
		this.deliveries = new Grid(this, "deliveries", { title: "wf.deliveries", columns: [{ label: "wf.endpoint" }, { label: "status", width: "9rem" }, { label: "wf.attempts", width: "7rem" }, { label: "details" }, { label: "wf.at", width: "11rem" }] });
		this.children = new Grid(this, "children", { title: "wf.children", columns: [{ label: "wf.workflow" }, { label: "wf.record" }, { label: "status", width: "9rem" }] });
		(this.byId("logBox") as VBox).addItem(this.log.table); (this.byId("deliveryBox") as VBox).addItem(this.deliveries.table); (this.byId("childBox") as VBox).addItem(this.children.table);
		this.router().getRoute("wfRun")!.attachPatternMatched((event: Route$PatternMatchedEvent) => { this.key = (event.getParameter("arguments") as { id: string }).id; void this.load(); });
	}
	onNavBack() { this.router().navTo("wfCenter", { tab: "runs" }); }
	onReload() { void this.load(); }
	private async load() {
		const id = this.key;
		if (!/^[0-9a-f-]{36}$/i.test(id)) { this.json("w").setProperty("/state", "missing"); return; }
		try {
			const [r, cat] = await Promise.all([request<Detail>("GET", `${R}/workflow-runs/${id}`), this.catalog()]);
			if (id !== this.key) return;
			this.run_ = r;
			const text = new Describe(this, cat, r.object), all = [...places(r.definition.steps)], results = new Map(r.steps.map((s) => [s.stepId, s.result]));
			const css = (key: string) => { const x = results.get(key); return key === "trigger" || key === "condition" ? "wfDone" : !x ? "nxMapOff" : x === "failed" ? "wfBad" : x === "waiting" ? "nxMapWarn" : "wfDone"; };
			const event = cat.objects.find((o) => o.key === r.object)?.events.find((e) => e.key === r.cause)?.label;
			this.json("w").setData({
				...r, state: "ready", statusText: this.text(`wf.run.${r.status}`), statusState: this.wf.state(r.status), versionText: `${r.workflowName}, ${this.text("wf.version")} ${r.workflowVersion}`, causeText: [event ?? this.text(`wf.trigger.${r.cause}`), r.startedByName].filter(Boolean).join(", "),
				errorText: r.error ? this.reason(r.error) : "", graph: text.graph(r.definition, css), hasDeliveries: r.deliveries.length > 0, hasChildren: r.children.length > 0
			});
			this.log.show(r.steps.map((s) => ({ cells: [s.stepId === "trigger" ? this.text("wf.trigger") : text.title(all.find((p) => p.step.id === s.stepId)?.step ?? { id: "", kind: s.kind, config: {} }), this.status("wf.result.", s.result), logText(this, text, s), this.formatter.dateTime(s.createdAt)] })));
			this.deliveries.show(r.deliveries.map((d) => ({ cells: [d.endpoint, this.status("wf.delivery.", d.status), String(d.attempts), [d.httpStatus && `HTTP ${d.httpStatus}`, d.detail].filter(Boolean).join(" · "), this.formatter.dateTime(d.createdAt)] })));
			this.children.show(r.children.map((c) => ({ cells: [c.workflowName, `${c.number} ${c.title}`, this.status("wf.run.", c.status)], press: () => this.router().navTo("wfRun", { id: c.id }) })));
		} catch (e) { if (e instanceof ApiError && e.status === 404) this.json("w").setProperty("/state", "missing"); else this.showError(e); }
	}
	reason(error: string) { return ["LOOP", "DEPTH", "RATE"].includes(error) ? this.text(`wf.info.${error}`) : error; }
	onRecord() { this.open(this.run_.object, this.run_.recordId); }
	onWorkflow() { this.router().navTo("wfEditor", { id: this.run_.workflowId }); }
	onParent() { this.router().navTo("wfRun", { id: this.run_.parentId! }); }
	private async act(action: string) { await this.run(() => request("POST", `${R}/workflow-runs/${this.key}/${action}`, undefined, etag(this.run_.version))); setTimeout(() => void this.load(), 1500); }
	onRetry() { void this.act("retry"); }
	async onCancel() { if (await this.confirm(this.text("wf.cancelRunConfirm"))) await this.act("cancel"); }
}
