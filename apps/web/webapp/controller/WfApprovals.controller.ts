import ManagedObject from "sap/ui/base/ManagedObject";
import ObjectStatus from "sap/m/ObjectStatus";
import type VBox from "sap/m/VBox";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import Kpi from "../control/Kpi";
import { request } from "../service/Api";
import { etag } from "../service/itsmTools";
import { Grid, type GridRow } from "../service/workflowTools";
import { type Approval, approvalDialog } from "./WfApprovalDialog";
import { openRecord } from "./RecordDialog";
import WfBase, { R } from "./WfBase";

interface Doc { kind: string; id: string; number: string; title: string; partner: string; requesterName: string; createdAt: string; value: string | null }
interface Delegate { id: string; userId: string; userName: string; delegateId: string; delegateName: string; fromDay: string; toDay: string }
interface Person { id: string; name: string; managerId: string | null; managerName: string | null; version: number }
const VIEWS = ["mine", "requested", "all", "delegates"];

/**
 * Zentrale Seite „Zu genehmigen“: Ketten entscheiden, vorhandene Genehmigungen am Fachbeleg öffnen, Vertretung pflegen.
 * @namespace nexora.web.controller
 */
export default class WfApprovals extends WfBase {
	private grids: Record<string, Grid> = {};

	onInit() {
		this.setJson("m", { view: "mine", all: this.may("workflow.read") });
		const grid = (key: string, tab: string, options: ConstructorParameters<typeof Grid>[2]) => { this.grids[key] = new Grid(this, `${key}Table`, options); (this.byId(`${tab}-box`) as VBox).addItem(this.grids[key].table); };
		const columns = [{ label: "wf.request" }, { label: "wf.stage" }, { label: "wf.value", width: "9rem" }, { label: "wf.requestedBy", width: "11rem", low: true }, { label: "wf.dueBy", width: "11rem" }];
		grid("mine", "mine", { title: "wf.toDecide", noData: "wf.nothingToDecide", columns });
		grid("documents", "mine", { title: "wf.onDocument", noData: "wf.nothingOnDocument", columns: [{ label: "wf.record" }, { label: "wf.kindOf", width: "12rem" }, { label: "wf.value", width: "9rem" }, { label: "wf.requestedBy", width: "11rem", low: true }, { label: "wf.since", width: "11rem", low: true }] });
		for (const key of ["requested", "all"]) grid(key, key, { title: key === "all" ? "wf.allRequests" : "wf.requested", noData: "wf.noRequests", columns: [...columns.slice(0, 4), { label: "status", width: "9rem" }] });
		grid("delegates", "delegates", { title: "wf.delegates", noData: "wf.noDelegates", buttons: [this.button("addDelegate", "wf.addDelegate", () => void this.addDelegate())], columns: [{ label: "wf.absent" }, { label: "wf.deputy" }, { label: "wf.period", width: "14rem" }, { label: "actions", width: "6rem", end: true }] });
		grid("managers", "delegates", { title: "wf.managers", columns: [{ label: "wf.person" }, { label: "wf.to.manager" }] });
		this.router().getRoute("wfApprovals")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const view = (event.getParameter("arguments") as { "?query"?: { view?: string } })["?query"]?.view ?? "mine";
			this.json("m").setProperty("/view", VIEWS.includes(view) && (view !== "all" || this.may("workflow.read")) ? view : "mine");
			void this.load();
		});
	}
	onTab() { this.router().navTo("wfApprovals", { "?query": { view: this.json("m").getProperty("/view") as string } }, true); }

	private async load() {
		const view = this.json("m").getProperty("/view") as string;
		await this.run(async () => {
			const mine = await request<{ chain: Approval[]; documents: Doc[] }>("GET", `${R}/approvals`);
			const box = this.byId("kpis") as VBox, late = mine.chain.filter((a) => a.dueAt && Date.parse(a.dueAt) < Date.now()).length;
			box.destroyItems();
			for (const [label, value, state] of [["wf.toDecide", mine.chain.length, "None"], ["wf.overdue", late, late ? "Error" : "None"], ["wf.onDocument", mine.documents.length, "None"]] as const) box.addItem(new Kpi({ label: this.text(label), value: String(value), state } as object));
			if (view === "mine") {
				this.grids.mine.show(mine.chain.map((a) => this.row(a, new ObjectStatus({ text: a.dueAt ? this.formatter.dateTime(a.dueAt) : "–", state: a.dueAt && Date.parse(a.dueAt) < Date.now() ? "Error" : "None" }))));
				this.grids.documents.show(mine.documents.map((d) => ({ cells: [`${d.number} ${d.title}`, this.text(`wf.doc.${d.kind}`), d.value ? this.wf.value(d.value, "amount") : "–", d.requesterName, this.formatter.dateTime(d.createdAt)], sub: d.partner, press: () => this.open(d.kind, d.id) })));
			} else if (view === "delegates") await this.loadPeople();
			else this.grids[view].show((await request<{ chain: Approval[] }>("GET", `${R}/approvals?view=${view}`)).chain.map((a) => this.row(a, this.status("wf.approval.", a.status))));
		});
	}
	private row(a: Approval, last: ObjectStatus): GridRow {
		return { cells: [a.title, a.stageName ? this.text("wf.stageOf", [a.stageName, String(a.stagePosition), String(a.stages)]) : "–", a.value ? this.wf.value(a.value, a.measure) : "–", a.requesterName, last], sub: `${a.number} · ${a.policyName}`, press: () => void this.decide(a) };
	}
	private async decide(a: Approval) { if (await approvalDialog(this, a.id)) await this.load(); }

	// ── Vertretung und Vorgesetzte ──
	private async loadPeople() {
		const { value, people } = await request<{ value: Delegate[]; people: Person[] }>("GET", `${R}/approval-delegates`), me = this.session().id, admin = this.may("workflow.write"), users = this.may("user.manage");
		this.grids.delegates.show(value.map((d) => ({ cells: [d.userName, d.delegateName, `${this.formatter.day(d.fromDay)} – ${this.formatter.day(d.toDay)}`, d.userId === me || admin ? this.iconButton("delete", "wf.endDelegate", () => void this.run(() => request("DELETE", `${R}/approval-delegates/${d.id}`)).then(() => this.load())) : ""] })));
		this.grids.managers.show(people.map((p) => ({ cells: [p.name, p.managerName ?? "–"], ...(users ? { press: () => void this.manager(p, people) } : {}) })));
	}
	private async addDelegate() {
		let people: { key: string; text: string }[] = [];
		if (!(await this.run(async () => { people = (await request<{ people: Person[] }>("GET", `${R}/approval-delegates`)).people.map((p) => ({ key: p.id, text: p.name })); }))) return;
		const me = this.session().id, admin = this.may("workflow.write"), today = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
		if (await openRecord(this, {
			title: this.text("wf.addDelegate"), data: { userId: me, delegateId: "", fromDay: today, toDay: today },
			fields: [...(admin ? [{ name: "userId", label: "wf.absent", type: "select" as const, options: people }] : []), { name: "delegateId", label: "wf.deputy", type: "select", required: true, options: people.filter((p) => admin || p.key !== me) }, { name: "fromDay", label: "wf.fromDay", type: "date", required: true }, { name: "toDay", label: "wf.toDay", type: "date", required: true }],
			save: (d) => request("POST", `${R}/approval-delegates`, { userId: d.userId, delegateId: d.delegateId, fromDay: d.fromDay, toDay: d.toDay })
		})) { this.toast(); await this.load(); }
	}
	private async manager(p: Person, people: Person[]) {
		if (await openRecord(this, { title: ManagedObject.escapeSettingsValue(p.name) as string, fields: [{ name: "managerId", label: "wf.to.manager", type: "select", options: [{ key: "", text: "–" }, ...people.filter((x) => x.id !== p.id).map((x) => ({ key: x.id, text: x.name }))] }], data: { managerId: p.managerId ?? "" }, save: (d) => request("PUT", `${R}/staff-managers/${p.id}`, { managerId: d.managerId || null }, etag(p.version)) })) { this.toast(); await this.load(); }
	}
}
