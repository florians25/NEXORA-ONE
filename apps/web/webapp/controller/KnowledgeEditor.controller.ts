import type Control from "sap/ui/core/Control";
import type Event from "sap/ui/base/Event";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type Dialog from "sap/m/Dialog";
import TextArea from "sap/m/TextArea";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import knowledgeFormatter from "../model/knowledgeFormatter";
import { ApiError, request } from "../service/Api";
import BaseController from "./BaseController";

const K = "/api/v1/knowledge";
const EMPTY = {
	id: "", number: "", title: "", summary: "", body: "", html: "", note: "", categoryId: "", visibility: "internal", partnerIds: [] as string[], tagText: "", reviewDue: "",
	status: "draft", latestNo: 0, publishedNo: 0, reviewNote: "", version: 0, actions: [] as string[], versions: [] as object[], diff: [] as object[], feedback: [] as object[], tickets: [] as object[], from: "", to: "", tab: "content"
};
type Data = typeof EMPTY & { options: object[]; customers: object[]; loading: boolean };

/**
 * @namespace nexora.web.controller
 */
export default class KnowledgeEditor extends BaseController {
	kb = knowledgeFormatter;
	private id = "";
	private timer: ReturnType<typeof setTimeout>;

	onInit() {
		this.setJson("m", { ...EMPTY, options: [], customers: [], loading: true });
		this.router().getRoute("articleEdit")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const id = (event.getParameter("arguments") as { id: string }).id;
			if (id !== this.id) this.patch(this.json("m"), { ...EMPTY });
			this.id = id;
			void this.load();
		});
	}
	private data() { return this.json("m").getData() as Data; }
	private async load() {
		const model = this.json("m");
		const id = this.id;
		model.setProperty("/loading", true);
		await this.run(async () => {
			const [categories, customers] = await Promise.all([
				request<{ value: { id: string; name: string; active: boolean }[] }>("GET", `${K}/categories`),
				this.session().permissions.includes("partner.read")
					? request<{ value: object[] }>("GET", "/odata/v4/BusinessPartners?$select=ID,Name&$filter=IsCustomer eq true&$orderby=Name&$top=200") : { value: [] }
			]);
			model.setProperty("/options", [{ id: "", name: "–" }, ...categories.value]);
			model.setProperty("/customers", customers.value);
			if (id === "new") return;
			const a = await request<Record<string, unknown> & { partners: { id: string }[]; tags: string[]; versions: { no: number }[]; body: string }>("GET", `${K}/editorial/${id}`);
			if (id !== this.id) return;
			this.patch(model, {
				...a, categoryId: a.categoryId ?? "", reviewDue: a.reviewDue ?? "", partnerIds: a.partners.map((p) => p.id), tagText: a.tags.join(", "), note: "", diff: [],
				from: String(a.versions[1]?.no ?? a.versions[0]!.no), to: String(a.versions[0]!.no)
			});
			await this.preview();
		});
		model.setProperty("/loading", false);
	}
	private async preview() {
		const { html } = await request<{ html: string }>("POST", `${K}/preview`, { body: this.data().body });
		this.json("m").setProperty("/html", html);
	}
	onType() {
		clearTimeout(this.timer);
		this.timer = setTimeout(() => void this.preview().catch((e) => this.showError(e)), 300);
	}
	onBack() { this.router().navTo("knowledge"); }
	onList() { this.router().navTo("editorial"); }
	onView() { this.router().navTo("article", { id: this.id }); }
	onTicket(event: Event) { this.router().navTo("ticket", { id: ((event.getSource() as Control).getBindingContext("m")!.getObject() as { id: string }).id }); }

	private body() {
		const d = this.data();
		return {
			title: d.title, summary: d.summary, body: d.body, note: d.note, categoryId: d.categoryId || null, visibility: d.visibility,
			partnerIds: d.visibility === "selected" ? d.partnerIds : [], tags: d.tagText.split(",").map((t) => t.trim()).filter(Boolean), reviewDue: d.reviewDue || null
		};
	}
	/** Bei veraltetem Stand neu laden, statt zu überschreiben. */
	private async act(action: () => Promise<unknown>) {
		const done = await this.run(async () => {
			try { await action(); }
			catch (e) {
				if (e instanceof ApiError && (e.status === 412 || e.code === "STATE_INVALID")) await this.load();
				throw e;
			}
		}, this.byId("page") as unknown as Dialog);
		if (done) MessageToast.show(this.text("saved"));
		return done;
	}
	private match() { return { "If-Match": `W/"${this.data().version}"` }; }

	async onSave() {
		if (this.id === "new") {
			let id = "";
			if (await this.act(async () => { id = (await request<{ id: string }>("POST", `${K}/editorial`, this.body())).id; })) this.router().navTo("articleEdit", { id }, true);
		} else if (await this.act(() => request("PUT", `${K}/editorial/${this.id}`, this.body(), this.match()))) await this.load();
	}
	onAction(event: Event) {
		const action = (event.getSource() as Control).data("action") as string;
		const send = async (note?: string) => {
			if (await this.act(() => request("POST", `${K}/editorial/${this.id}/status`, { action, ...(note ? { note } : {}) }, this.match()))) await this.load();
		};
		if (action !== "reject") { void send(); return; }
		const area = new TextArea({ width: "100%", rows: 4, maxLength: 500, placeholder: this.text("kb.rejectHint") });
		const title = this.text("kb.action.reject");
		MessageBox.confirm(area as unknown as string, {
			title, actions: [title, MessageBox.Action.CANCEL], emphasizedAction: title,
			onClose: (a: string | null) => { if (a === title) void send(area.getValue()); }
		});
	}
	async onCompare() {
		const { from, to } = this.data();
		await this.run(async () => {
			const { value } = await request<{ value: { kind: string; text: string }[] }>("GET", `${K}/editorial/${this.id}/diff?from=${from}&to=${to}`);
			const sign: Record<string, string> = { added: "+ ", removed: "− ", same: "  " };
			this.json("m").setProperty("/diff", value.map((l) => ({ kind: l.kind, line: sign[l.kind] + l.text })));
		});
	}
	async onRestore(event: Event) {
		const { no } = (event.getSource() as Control).getBindingContext("m")!.getObject() as { no: number };
		if (await this.act(() => request("POST", `${K}/editorial/${this.id}/restore`, { no }, this.match()))) await this.load();
	}
}
