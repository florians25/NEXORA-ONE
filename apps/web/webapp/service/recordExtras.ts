import Button from "sap/m/Button";
import HBox from "sap/m/HBox";
import Label from "sap/m/Label";
import Link from "sap/m/Link";
import Menu from "sap/m/Menu";
import MenuButton from "sap/m/MenuButton";
import MenuItem from "sap/m/MenuItem";
import MessageBox from "sap/m/MessageBox";
import MessageStrip from "sap/m/MessageStrip";
import MessageToast from "sap/m/MessageToast";
import Title from "sap/m/Title";
import TextArea from "sap/m/TextArea";
import VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import ObjectStatus from "sap/m/ObjectStatus";
import type ObjectPageLayout from "sap/uxap/ObjectPageLayout";
import ObjectPageSection from "sap/uxap/ObjectPageSection";
import ObjectPageSubSection from "sap/uxap/ObjectPageSubSection";
import type BaseController from "../controller/BaseController";
import { type Approval, approvalDialog, type ApprovalDetail, stageList } from "../controller/WfApprovalDialog";
import { type Field, openRecord } from "../controller/RecordDialog";
import type { RunRow } from "../controller/WfRun.controller";
import formatter from "../model/formatter";
import wf from "../model/workflowFormatter";
import { request } from "./Api";
import { plain } from "./itsmTools";

const R = "/api/v1";
interface CustomValue { key: string; label: string; type: string; value: string; required: boolean; help: string; options: string[]; customerVisible: boolean }
interface CustomValues { version: string; editable: boolean; fields: CustomValue[] }
interface Startable { id: string; name: string; description: string; applies: boolean }
interface Doc { required: boolean; granted: boolean; canRequest: boolean; request: (Approval & ApprovalDetail) | null }

/** Leserecht, das der Server für die Abläufe eines Datensatzes verlangt; Artikel haben keine Abläufe */
const READ: Record<string, string> = { project: "project.read", ticket: "ticket.internal", order: "order.internal", contract: "contract.read", quote: "sales.read", purchase_order: "purchase.read", supplier_invoice: "purchase.read", asset: "ci.internal", partner: "partner.internal" };

/** Eigene Felder, Genehmigungsstand und Abläufe an einem Datensatz. Fehlt alles davon, bleibt der Bereich unsichtbar. */
export class RecordExtras {
	private readonly owner: BaseController;
	private readonly object: string;
	private readonly changed: () => unknown;
	private readonly host: VBox = new VBox({ renderType: "Bare" }).addStyleClass("nxStack");
	private readonly section: ObjectPageSection | undefined;
	private id = "";

	/** `place` ist die Kennung eines Bereichs der Ansicht oder "page" für eine Objektseite */
	constructor(owner: BaseController, object: string, place: string, changed: () => unknown = () => undefined) {
		this.owner = owner; this.object = object; this.changed = changed;
		if (place !== "page") { (owner.byId(place) as VBox).addItem(this.host); return; }
		this.section = new ObjectPageSection(owner.createId("wfExtras"), { title: owner.text("wf.extras"), visible: false, subSections: [new ObjectPageSubSection({ blocks: [this.host] })] });
		(owner.byId("page") as ObjectPageLayout).addSection(this.section);
	}
	private t(key: string, args?: string[]) { return this.owner.text(key, args); }
	private may(p: string | undefined) { return !!p && this.owner.session().permissions.includes(p); }

	async load(id: string) {
		this.id = id;
		const staff = !this.owner.session().external;
		try {
			const [custom, flows, doc] = await Promise.all([
				["quote", "purchase_order", "supplier_invoice"].includes(this.object) ? null : request<CustomValues>("GET", `${R}/custom-values/${this.object}/${id}`),
				staff && this.may(READ[this.object]) ? request<{ startable: Startable[]; runs: RunRow[] }>("GET", `${R}/workflows/for/${this.object}/${id}`) : null,
				staff && ["quote", "purchase_order", "supplier_invoice"].includes(this.object) ? request<Doc>("GET", `${R}/approvals/document/${this.object}/${id}`) : null
			]);
			if (id !== this.id) return;
			this.host.destroyItems();
			if (custom?.fields.length) this.host.addItem(this.customCard(custom));
			if (doc && (doc.required || doc.request)) this.host.addItem(this.approvalCard(doc));
			if (flows && (flows.startable.length || flows.runs.length)) this.host.addItem(this.flowCard(flows));
			this.show(this.host.getItems().length > 0);
		} catch (e) { this.owner.showError(e); }
	}
	hide() { this.id = ""; this.show(false); }
	private show(visible: boolean) { this.host.setVisible(visible); this.section?.setVisible(visible); }
	private card(title: string, buttons: Control[], items: Control[]) {
		return new VBox({ renderType: "Bare", items: [new HBox({ renderType: "Bare", items: [new Title({ text: this.t(title), level: "H2" }), new HBox({ items: buttons })] }).addStyleClass("nxCardHead"), ...items] }).addStyleClass("nxCard nxStack");
	}

	// ── Eigene Felder ──
	private display(f: CustomValue) { return !f.value ? "–" : f.type === "boolean" ? this.t(f.value === "true" ? "wf.yes" : "wf.no") : f.type === "date" ? formatter.day(f.value) : f.type === "number" ? f.value.replace(".", ",") : f.value; }
	private customCard(c: CustomValues) {
		const internal = !this.owner.session().external;
		return this.card("wf.customFields", c.editable ? [new Button(this.owner.createId("editCustom"), { icon: "sap-icon://edit", type: "Transparent", tooltip: this.t("wf.editCustom"), press: () => void this.edit(c) })] : [], [
			new VBox({ renderType: "Bare", items: c.fields.map((f) => new VBox({ renderType: "Bare", items: [new Label({ showColon: false }).setText(f.label + (internal && f.customerVisible ? ` (${this.t("wf.customerSees")})` : "")), plain(this.display(f))] })) }).addStyleClass("wfFacts")
		]);
	}
	private async edit(c: CustomValues) {
		// Namen aus der Definition stehen in Pfaden, Beschriftungen kommen vom Mandanten: beides über feste Schlüssel führen
		const type: Record<string, Field["type"]> = { text: "text", area: "area", number: "number", boolean: "select", date: "date", select: "select" };
		const fields = c.fields.map((f): Field => ({
			name: f.key, label: `wf.custom:${f.key}`, type: type[f.type], required: f.required, maxLength: 2000,
			...(f.type === "select" ? { options: [{ key: "", text: "–" }, ...f.options.map((o) => ({ key: o, text: o }))] } : f.type === "boolean" ? { options: [{ key: "", text: "–" }, { key: "true", text: this.t("wf.yes") }, { key: "false", text: this.t("wf.no") }] } : {})
		}));
		const labels = new Map(c.fields.map((f) => [`wf.custom:${f.key}`, `${f.label}${f.customerVisible ? ` (${this.t("wf.customerSees")})` : ""}`])), help = c.fields.filter((f) => f.help).map((f) => `${f.label}: ${f.help}`);
		const owner = Object.create(this.owner) as BaseController;
		owner.text = (key: string, args?: string[]) => labels.get(key)?.replace(/([{}\\])/g, "\\$1") ?? this.owner.text(key, args);
		if (await openRecord(owner, {
			title: this.t("wf.customFields"), fields, data: Object.fromEntries(c.fields.map((f) => [f.key, f.type === "number" ? f.value.replace(".", ",") : f.value])), extra: help.length ? [plain(help.join("\n"), "nxMuted")] : [],
			save: (d) => request("PUT", `${R}/custom-values/${this.object}/${this.id}`, { values: Object.fromEntries(c.fields.map((f) => [f.key, d[f.key] ?? ""])) }, { "If-Match": `W/"${c.version}"` })
		})) { MessageToast.show(this.t("saved")); await this.load(this.id); }
	}

	// ── Genehmigung eines Belegs ──
	private approvalCard(d: Doc) {
		const state = d.granted ? "approved" : d.request?.status === "pending" ? "pending" : d.required ? "needed" : d.request?.status ?? "needed";
		return this.card("wf.approval", [
			...(d.canRequest ? [new Button(this.owner.createId("requestApproval"), { text: this.t("wf.requestApproval"), press: () => void this.act(() => request("POST", `${R}/approvals/document/${this.object}/${this.id}`)) })] : []),
			...(d.request ? [new Button(this.owner.createId("openApproval"), { text: this.t("wf.showRequest"), type: "Transparent", press: () => void approvalDialog(this.owner, d.request!.id).then((ok) => { if (ok) return this.changed(); }) })] : [])
		], [new ObjectStatus({ text: this.t(`wf.docState.${state}`), state: state === "needed" ? "Warning" : wf.state(state) }), ...(d.request ? [stageList(this.owner, d.request.stages)] : [plain(this.t("wf.docNeeded"), "nxMuted")])]);
	}
	private async act(action: () => Promise<unknown>) { await this.owner.run(action); await this.changed(); }

	// ── Abläufe ──
	private flowCard({ startable, runs }: { startable: Startable[]; runs: RunRow[] }) {
		const start = startable.length ? [new MenuButton(this.owner.createId("startWorkflow"), { text: this.t("wf.start"), type: "Transparent", menu: new Menu({ items: startable.map((w) => { const item = new MenuItem({ enabled: w.applies, press: () => this.start(w) }); item.setProperty("text", w.applies ? w.name : this.t("wf.notApplicable", [w.name])); return item; }) }) })] : [];
		return this.card("wf.title", start, runs.length ? runs.slice(0, 5).map((r) => new HBox({
			renderType: "Bare", wrap: "Wrap", items: [new Link({ press: () => this.owner.router().navTo("wfRun", { id: r.id }) }).setText(r.workflowName), new ObjectStatus({ text: this.t(`wf.run.${r.status}`), state: wf.state(r.status) }), plain(formatter.dateTime(r.createdAt), "nxMuted")]
		}).addStyleClass("nxRow")) : [plain(this.t("wf.noRunsHere"), "nxMuted")]);
	}
	private start(w: Startable) {
		const operationId = crypto.randomUUID();
		MessageBox.confirm(this.t("wf.startConfirm", [w.name]), { onClose: (a: string | null) => { if (a === (MessageBox.Action.OK as string)) void this.owner.run(() => request("POST", `${R}/workflows/${w.id}/start`, { object: this.object, recordId: this.id, operationId })).then((ok) => { if (ok) { MessageToast.show(this.t("wf.started")); setTimeout(() => void this.changed(), 2000); } }); } });
	}
}

/** Genau der gesendete Text, nur lesbar */
function sentText(label: string, value: string) { const area = new TextArea({ width: "100%", rows: 14, editable: false }).setValue(value); return [new Label({ text: label, labelFor: area }), area]; }

/** KI-Hilfe am Ticket: Vorschau, Senden, Entwurf, Übernahme durch die Person. Ist sie aus, bleibt der Bereich leer. */
export class TicketAssistant {
	private readonly owner: BaseController;
	private readonly host: VBox;
	private readonly take: { draft: (text: string, visibility: string) => void; patch: (body: object) => Promise<unknown> };
	private enabled: Promise<boolean> | undefined;
	private id = "";
	constructor(owner: BaseController, place: string, take: TicketAssistant["take"]) { this.owner = owner; this.take = take; this.host = new VBox({ renderType: "Bare", visible: false }).addStyleClass("nxCard nxStack"); (owner.byId(place) as VBox).addItem(this.host); }
	private t(key: string, args?: string[]) { return this.owner.text(key, args); }
	private may(p: string) { return this.owner.session().permissions.includes(p); }

	async load(id: string, editable: boolean) {
		this.id = id;
		if (this.owner.session().external || !this.may("ai.use")) return;
		this.enabled = request<{ enabled: boolean }>("GET", `${R}/ai/status`).then((s) => s.enabled, () => false);
		const on = await this.enabled;
		this.host.destroyItems();
		this.host.setVisible(on);
		if (!on) return;
		const kinds = ["summary", ...(editable ? ["classify"] : []), "reply", ...(this.may("knowledge.read") ? ["knowledge"] : [])];
		this.host.addItem(new Title({ text: this.t("wf.ai"), level: "H2" }));
		this.host.addItem(new HBox({ wrap: "Wrap", items: kinds.map((k) => new Button({ text: this.t(`wf.ai.kind.${k}`), type: "Transparent", press: () => void this.preview(k) })) }).addStyleClass("nxRow"));
		this.host.addItem(plain(this.t("wf.ai.cardHint"), "nxMuted"));
	}
	private async preview(kind: string) {
		interface Preview { language: string; host: string; model: string; system: string; user: string; redactions: number; internal: number; digest: string; used: number; limit: number }
		let p = {} as Preview, result: Result | null = null;
		const id = this.id;
		if (!(await this.owner.run(async () => { p = await request<Preview>("POST", `${R}/ai/tickets/${id}/preview`, { kind }); }))) return;
		const ok = await openRecord(this.owner, {
			title: this.t("wf.ai.previewTitle", [this.t(`wf.ai.kind.${kind}`)]), saveText: this.t("wf.ai.send"), wide: false, data: { sent: `${p.system}\n\n${p.user}` },
			fields: [], extra: [
				new MessageStrip({ type: p.internal ? "Warning" : "Information", showIcon: true, text: [this.t("wf.ai.leaves", [p.host, p.model]), p.internal ? this.t("wf.ai.withInternal", [String(p.internal)]) : ""].filter(Boolean).join(" ") }),
				plain([this.t("wf.ai.redacted", [String(p.redactions)]), this.t("wf.ai.quotaLeft", [String(Math.max(0, p.limit - p.used))])].join(" "), "nxMuted"), ...sentText(this.t("wf.ai.sent"), `${p.system}\n\n${p.user}`)
			],
			save: async () => { result = await request<Result>("POST", `${R}/ai/tickets/${id}/run`, { kind, language: p.language, digest: p.digest }); }
		});
		if (ok && result && id === this.id) await this.result(result);
	}
	private async result(r: Result) {
		const classify = r.kind === "classify", sources = r.sources ?? [], text = r.text ?? "";
		const extra = [
			new MessageStrip({ type: "Warning", showIcon: true, text: this.t("wf.ai.draftOnly") }),
			...(classify ? [plain([r.categoryName && `${this.t("category")}: ${r.categoryName}`, `${this.t("impact")}: ${this.t(`impact.${r.impact}`)}`, `${this.t("urgency")}: ${this.t(`urgency.${r.urgency}`)}`, "", r.reason].filter((x) => x !== undefined).join("\n"))] : []),
			...(sources.length ? [new Label({ text: this.t("wf.ai.sources") }), ...sources.map((s) => new Link({ target: "_blank", href: `#/knowledge/${s.id}` }).setText(s.title))] : r.kind === "knowledge" ? [plain(this.t("wf.ai.noSources"), "nxMuted")] : [])
		];
		const used = await openRecord(this.owner, {
			title: this.t("wf.ai.draftTitle", [this.t(`wf.ai.kind.${r.kind}`)]), saveText: this.t(classify ? "wf.ai.applySuggestion" : r.kind === "summary" ? "wf.ai.takeNote" : "wf.ai.takeReply"), data: { text }, extra,
			fields: classify ? [] : [{ name: "text", label: "wf.ai.draft", type: "area", maxLength: 10000 }],
			save: async (d) => { if (classify) await this.take.patch({ ...(r.categoryId ? { CategoryID: r.categoryId } : {}), Impact: r.impact, Urgency: r.urgency }); else this.take.draft(String(d.text), r.kind === "summary" && this.may("ticket.internal") ? "internal" : "public"); }
		});
		await request("POST", `${R}/ai/requests/${r.id}/used`, { used }).catch(() => undefined);
	}
}
interface Result { id: string; kind: string; text?: string; sources?: { id: string; title: string }[]; categoryId?: string | null; categoryName?: string; impact?: number; urgency?: number; reason?: string }
