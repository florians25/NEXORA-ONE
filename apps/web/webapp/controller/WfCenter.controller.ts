import Button from "sap/m/Button";
import HBox from "sap/m/HBox";
import Input from "sap/m/Input";
import MessageBox from "sap/m/MessageBox";
import MessageStrip from "sap/m/MessageStrip";
import ObjectStatus from "sap/m/ObjectStatus";
import type VBox from "sap/m/VBox";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import Kpi from "../control/Kpi";
import { ApiError, request } from "../service/Api";
import { etag, plain } from "../service/itsmTools";
import { type Period, PeriodPicker, periodText } from "../service/period";
import { type Catalog, Describe, Grid, type Trigger } from "../service/workflowTools";
import { openRecord } from "./RecordDialog";
import WfBase, { R } from "./WfBase";
import { editPolicy, type Policy } from "./WfPolicyDialog";
import type { RunRow } from "./WfRun.controller";

interface Row { id: string; version: number; name: string; description: string; active: boolean; archived: boolean; currentVersion: number | null; object: string; trigger: Trigger; changed: boolean | null; publisherActive: boolean; publishedByName: string | null; runs: number; failed: number; open: number; lastRunAt: string | null; nextRunAt: string | null }
interface Endpoint { id: string; version: number; name: string; url: string; active: boolean; lastStatus: string | null; lastAt: string | null; lastDetail: string | null }
const TABS = ["workflows", "runs", "chains", "endpoints"], QUERY = ["q", "state", "status", "workflow"];
/** Zustände, in denen die Mehrfachaktion eine Ausführung erreicht */
const ACTIONS = { retry: ["failed"], cancel: ["waiting", "failed"] };
const stateOf = (w: Row) => (w.archived ? "archived" : w.active ? "live" : w.currentVersion ? "off" : "draft");

/**
 * Abläufe, Ausführungen, Genehmigungsketten und Webhook-Ziele.
 * @namespace nexora.web.controller
 */
export default class WfCenter extends WfBase {
	private grids: Record<string, Grid> = {};
	private cat: Catalog;
	private rows: Row[] = [];
	private mark: (rows: RunRow[]) => void;
	private timer: ReturnType<typeof setTimeout>;
	private period: PeriodPicker;

	onInit() {
		const write = this.may("workflow.write"), admin = this.may("tenant.write");
		this.period = new PeriodPicker(this, "period", { name: "workflows", about: this.text("per.runs"), label: true, preset: "30", changed: () => void this.load() });
		this.setJson("m", { tab: "workflows", admin, q: "", state: "", status: "", workflow: "", names: [] });
		const grid = (tab: string, options: ConstructorParameters<typeof Grid>[2]) => { this.grids[tab] = new Grid(this, `${tab}Table`, options); (this.byId(`${tab}-box`) as VBox).addItem(this.grids[tab].table); };
		grid("workflows", { title: "wf.workflows", noData: "wf.noWorkflows", columns: [{ label: "name" }, { label: "wf.starts" }, { label: "status", width: "10rem" }, { label: "wf.runs", width: "8rem", low: true }, { label: "wf.kpi.last", width: "10.5rem", low: true }] });
		const retry = this.button("retryRuns", "wf.retry", () => void this.bulk("retry")), cancel = this.button("cancelRuns", "wf.cancelRun", () => void this.bulk("cancel"));
		this.mark = (rows) => { retry.setEnabled(rows.some((r) => ACTIONS.retry.includes(r.status))); cancel.setEnabled(rows.some((r) => ACTIONS.cancel.includes(r.status))); };
		grid("runs", { title: "wf.runs", noData: "wf.noRuns", ...(write ? { buttons: [retry, cancel], onSelect: (rows: unknown[]) => this.mark(rows as RunRow[]) } : {}), columns: [{ label: "wf.workflow" }, { label: "wf.record" }, { label: "status", width: "9rem" }, { label: "details", low: true }, { label: "wf.startedAt", width: "10.5rem", low: true }] });
		grid("chains", { title: "wf.chains", noData: "wf.noChains", buttons: write ? [this.button("addPolicy", "wf.addPolicy", () => void this.policy())] : [], columns: [{ label: "name" }, { label: "wf.appliesTo", width: "13rem" }, { label: "wf.stages" }, { label: "status", width: "7rem" }] });
		if (admin) grid("endpoints", { title: "wf.endpoints", noData: "wf.noEndpoints", buttons: [this.button("addEndpoint", "wf.addEndpoint", () => void this.endpoint())], columns: [{ label: "name" }, { label: "status", width: "7rem" }, { label: "wf.lastDelivery" }, { label: "actions", width: "9rem", end: true }] });
		this.router().getRoute("wfCenter")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const { tab, "?query": query } = event.getParameter("arguments") as { tab?: string; "?query"?: Record<string, string> };
			this.patch(this.json("m"), { ...Object.fromEntries(QUERY.map((k) => [k, query?.[k] ?? ""])), tab: TABS.includes(tab ?? "") && (tab !== "endpoints" || admin) ? tab : "workflows" });
			void this.load();
		});
	}
	private m<T = string>(key: string) { return this.json("m").getProperty(`/${key}`) as T; }
	private navigate(tab: string, query: Record<string, string>) { this.router().navTo("wfCenter", { tab, "?query": Object.fromEntries(Object.entries(query).filter(([, v]) => v)) }, true); }
	onTab() { this.navigate(this.m("tab"), {}); }
	onFilter() { this.navigate(this.m("tab"), this.m("tab") === "runs" ? { q: this.m("q"), status: this.m("status"), workflow: this.m("workflow") } : { q: this.m("q"), state: this.m("state") }); }
	onSearch() { clearTimeout(this.timer); this.timer = setTimeout(() => this.onFilter(), 300); }

	private async load() {
		const tab = this.m("tab");
		await this.run(async () => {
			this.cat ??= await this.catalog();
			const { value, period } = await request<{ value: Row[]; period: Period }>("GET", `${R}/workflows`);
			this.rows = value;
			this.period.show(period);
			this.json("m").setProperty("/names", [{ key: "", text: this.text("wf.all") }, ...this.rows.map((w) => ({ key: w.id, text: w.name }))]);
			this.kpis();
			if (tab === "workflows") this.showWorkflows();
			if (tab === "runs") await this.showRuns();
			if (tab === "chains") await this.showChains();
			if (tab === "endpoints") await this.showEndpoints();
		});
	}
	private kpis() {
		const box = this.byId("kpis") as VBox, sum = (key: "runs" | "failed" | "open") => this.rows.reduce((n, w) => n + w[key], 0), failed = sum("failed"), stuck = this.rows.filter((w) => w.active && !w.publisherActive).length;
		box.destroyItems();
		const add = (label: string, value: number, press: () => void, state = "None", hint = "") => box.addItem(new Kpi({ label: this.text(label), value: String(value), hint, state, press } as object));
		add("wf.kpi.active", this.rows.filter((w) => w.active).length, () => this.navigate("workflows", { state: "live" }), stuck ? "Warning" : "None", stuck ? this.text("wf.kpi.withoutPublisher", [String(stuck)]) : "");
		add("wf.kpi.runs", sum("runs"), () => this.navigate("runs", {}), "None", periodText(this, this.period.value)); add("wf.kpi.open", sum("open"), () => this.navigate("runs", { status: "waiting" })); add("wf.kpi.failed", failed, () => this.navigate("runs", { status: "failed" }), failed ? "Error" : "None");
	}
	private showWorkflows() {
		const q = this.m("q").toLowerCase(), state = this.m("state");
		this.grids.workflows.show(this.rows.filter((w) => (state ? stateOf(w) === state : !w.archived) && `${w.name} ${w.description}`.toLowerCase().includes(q)).map((w) => {
			const text = new Describe(this, this.cat, w.object), s = stateOf(w), warn = w.active && !w.publisherActive;
			return {
				cells: [w.name, `${this.cat.objects.find((o) => o.key === w.object)?.label ?? w.object}: ${text.trigger({ object: w.object, trigger: w.trigger, condition: null, steps: [] })}`,
					new ObjectStatus({ text: [this.text(warn ? "wf.stopped" : `wf.status.${s}`), w.changed && this.text("wf.changedShort")].filter(Boolean).join(", "), state: warn ? "Error" : s === "live" ? "Success" : "None" }), w.failed ? this.text("wf.runsFailed", [String(w.runs), String(w.failed)]) : String(w.runs), w.lastRunAt ? this.formatter.dateTime(w.lastRunAt) : "–"],
				sub: w.description, press: () => this.router().navTo("wfEditor", { id: w.id })
			};
		}));
	}
	private async showRuns() {
		const query = new URLSearchParams(Object.entries({ status: this.m("status"), workflow: this.m("workflow"), search: this.m("q") }).filter(([, v]) => v)).toString();
		const { value } = await request<{ value: RunRow[] }>("GET", `${R}/workflow-runs?${query}`);
		const reason = (r: RunRow) => (["LOOP", "DEPTH", "RATE"].includes(r.error) ? this.text(`wf.info.${r.error}`) : r.error || (r.dueAt ? this.text("wf.until", [this.formatter.dateTime(r.dueAt)]) : r.waitKind ? this.text(`wf.waitKind.${r.waitKind}`) : ""));
		this.grids.runs.show(value.map((r) => ({ cells: [r.workflowName, `${r.number} ${r.title}`, this.status("wf.run.", r.status), reason(r), this.formatter.dateTime(r.createdAt)], sub: `${this.text("wf.version")} ${r.workflowVersion}`, press: () => this.router().navTo("wfRun", { id: r.id }), data: r })));
		this.mark([]);
	}
	/** Einzeln nacheinander; was inzwischen weitergelaufen ist, bleibt unberührt und wird gezählt */
	private async bulk(action: keyof typeof ACTIONS) {
		const rows = (this.grids.runs.selected() as RunRow[]).filter((r) => ACTIONS[action].includes(r.status));
		if (action === "cancel" && !await this.confirm(this.text("wf.cancelRunsConfirm", [String(rows.length)]))) return;
		let done = 0;
		for (const r of rows) try { await request("POST", `${R}/workflow-runs/${r.id}/${action}`, undefined, etag(r.version)); done++; } catch (e) { if (!(e instanceof ApiError)) throw e; }
		if (done === rows.length) this.toast("wf.bulkDone", [String(done)]); else MessageBox.warning(this.text("wf.bulkPartly", [String(done), String(rows.length)]));
		await this.load();
	}

	async onCreate() {
		this.cat ??= await this.catalog();
		let id = "";
		const none = { key: "", text: this.text("wf.emptyWorkflow") };
		if (await openRecord(this, {
			title: this.text("wf.create"), data: { name: "", template: "" },
			fields: [{ name: "template", label: "wf.template", type: "select", options: [none, ...this.cat.templates.map((t) => ({ key: t.key, text: t.name }))] }, { name: "name", label: "name", required: true, maxLength: 100 }],
			changed: (name, model) => { if (name === "template") model.setProperty("/name", this.cat.templates.find((t) => t.key === model.getProperty("/template"))?.name ?? ""); },
			save: async (d) => { id = (await request<{ id: string }>("POST", `${R}/workflows`, { name: d.name, ...(d.template ? { template: d.template } : {}) })).id; }
		})) this.router().navTo("wfEditor", { id });
	}

	// ── Genehmigungsketten ──
	private async showChains() {
		const { value } = await request<{ value: Policy[] }>("GET", `${R}/approval-policies`);
		this.grids.chains.show(value.map((p) => ({
			cells: [p.name, p.binding === "workflow" ? this.text("wf.binding.workflow") : `${this.text(`wf.doc.${p.object}`)}${p.measure === "discount" ? `, ${this.text("wf.measure.discount")}` : ""}`,
				p.stages.map((s, i) => `${i + 1}. ${s.name}${s.approver === "manager" && s.name === this.text("wf.to.manager") ? "" : ` (${s.approver === "manager" ? this.text("wf.to.manager") : s.approver === "role" ? this.formatter.roleName.call(this, s.who!) : s.who})`}${s.minValue ? ` ${this.text("wf.from", [this.wf.value(s.minValue, p.measure)])}` : ""}`).join("\n"), new ObjectStatus({ text: this.text(p.active ? "userActive" : "userInactive"), state: p.active ? "Success" : "None" })],
			sub: p.pending ? this.text("wf.pendingRequests", [String(p.pending)]) : "", ...(this.may("workflow.write") ? { press: () => void this.policy(p) } : {})
		})));
	}
	private async policy(p?: Policy) { if (await editPolicy(this, this.cat, p)) { this.toast(); await this.load(); } }

	// ── Webhook-Ziele ──
	private async showEndpoints() {
		const { value } = await request<{ value: Endpoint[] }>("GET", `${R}/workflow-endpoints`);
		this.grids.endpoints.show(value.map((e) => ({
			cells: [e.name, new ObjectStatus({ text: this.text(e.active ? "userActive" : "userInactive"), state: e.active ? "Success" : "None" }), e.lastStatus ? [this.text(`wf.delivery.${e.lastStatus}`), this.formatter.dateTime(e.lastAt), e.lastDetail].filter(Boolean).join(" · ") : this.text("wf.neverSent"),
				new HBox({ items: [this.iconButton("edit", "edit", () => void this.endpoint(e)), this.iconButton("paper-plane", "wf.sendTest", () => void this.test(e)), this.iconButton("key", "wf.newSecret", () => void this.rotate(e))] })], sub: e.url
		})));
	}
	private async endpoint(e?: Endpoint) {
		let secret = "";
		if (await openRecord(this, {
			title: this.text(e ? "wf.editEndpoint" : "wf.addEndpoint"), data: { name: e?.name ?? "", url: e?.url ?? "https://", active: e?.active ?? true }, fields: [{ name: "name", label: "name", required: true, maxLength: 100 }, { name: "url", label: "wf.url", required: true, maxLength: 500 }, ...(e ? [{ name: "active", label: "status", type: "check" as const, hint: "userActive" }] : [])],
			save: async (d) => { const body = { name: d.name, url: d.url, active: d.active }; if (e) await request("PUT", `${R}/workflow-endpoints/${e.id}`, body, etag(e.version)); else secret = (await request<{ secret: string }>("POST", `${R}/workflow-endpoints`, body)).secret; }
		})) { await this.load(); if (secret) this.showSecret(secret); else this.toast(); }
	}
	private showSecret(secret: string) {
		const field = new Input({ editable: false, width: "100%", ariaLabelledBy: [] }).setValue(secret);
		this.show(this.text("wf.secret"), [new MessageStrip({ type: "Warning", showIcon: true, text: this.text("wf.secretOnce") }), field, new Button({ text: this.text("itm.source.copy"), icon: "sap-icon://copy", press: () => { navigator.clipboard.writeText(secret).then(() => this.toast("itm.source.copied"), () => MessageBox.information(this.text("itm.source.copyFailed"))); } }), plain(this.text("wf.signatureHint"), "nxMuted")]);
	}
	private async rotate(e: Endpoint) {
		if (!(await this.confirm(this.text("wf.newSecretConfirm", [e.name])))) return;
		let secret = "";
		if (await this.run(async () => { secret = (await request<{ secret: string }>("POST", `${R}/workflow-endpoints/${e.id}/secret`, undefined, etag(e.version))).secret; })) { await this.load(); this.showSecret(secret); }
	}
	private async test(e: Endpoint) {
		let r = { ok: false, detail: "" };
		if (await this.run(async () => { r = await request("POST", `${R}/workflow-endpoints/${e.id}/test`); })) { if (r.ok) this.toast("wf.testDelivered"); else MessageBox.warning(this.text("wf.testFailed", [r.detail])); await this.load(); }
	}
}
