import type Control from "sap/ui/core/Control";
import type Event from "sap/ui/base/Event";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type Dialog from "sap/m/Dialog";
import TextArea from "sap/m/TextArea";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type { FileUploader$ChangeEvent } from "sap/ui/unified/FileUploader";
import type FileUploader from "sap/ui/unified/FileUploader";
import fileFormatter from "nexora/ui/model/fileFormatter";
import knowledgeFormatter from "../model/knowledgeFormatter";
import { ApiError, request } from "../service/Api";
import BaseController from "./BaseController";

const K = "/api/v1/knowledge";
interface ArticleFile { id: string; fileName: string; mimeType: string; url: string }
const EMPTY = {
	id: "", number: "", title: "", summary: "", body: "", html: "", note: "", categoryId: "", visibility: "internal", partnerIds: [] as string[], tagText: "", reviewDue: "", faq: false,
	status: "draft", latestNo: 0, publishedNo: 0, reviewNote: "", version: 0, actions: [] as string[], files: [] as ArticleFile[], versions: [] as object[], diff: [] as object[], feedback: [] as object[], tickets: [] as object[], from: "", to: "", tab: "content"
};
type Data = typeof EMPTY & { options: object[]; customers: object[]; loading: boolean };

/**
 * @namespace nexora.web.controller
 */
export default class KnowledgeEditor extends BaseController {
	kb = knowledgeFormatter;
	file = fileFormatter;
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
		const { html } = await request<{ html: string }>("POST", `${K}/preview`, { body: this.data().body, ...(this.data().id ? { articleId: this.data().id } : {}) });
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
			partnerIds: d.visibility === "selected" ? d.partnerIds : [], tags: d.tagText.split(",").map((t) => t.trim()).filter(Boolean), reviewDue: d.reviewDue || null, faq: d.faq
		};
	}
	/** Bei veraltetem Stand neu laden, statt zu überschreiben. */
	/** Die Wartesperre bleibt, bis der neue Stand geladen ist: Sonst träfe ein schneller Klick noch die alte Version. */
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
		} else await this.act(async () => { await request("PUT", `${K}/editorial/${this.id}`, this.body(), this.match()); await this.load(); });
	}
	onAction(event: Event) {
		const action = (event.getSource() as Control).data("action") as string;
		const send = async (note?: string) => {
			await this.act(async () => { await request("POST", `${K}/editorial/${this.id}/status`, { action, ...(note ? { note } : {}) }, this.match()); await this.load(); });
		};
		if (action !== "reject") { void send(); return; }
		const area = new TextArea({ width: "100%", rows: 4, maxLength: 500, placeholder: this.text("kb.rejectHint") });
		const title = this.text("kb.action.reject");
		MessageBox.confirm(area as unknown as string, {
			title, actions: [title, MessageBox.Action.CANCEL], emphasizedAction: title,
			onClose: (a: string | null) => { if (a === title) void send(area.getValue()); }
		});
	}

	// ── Bilder und Dateien: Der ungespeicherte Text bleibt stehen, nur Stand und Dateiliste kommen neu ──
	private async files(version: number) {
		const a = await request<{ files: ArticleFile[]; status: string; actions: string[] }>("GET", `${K}/editorial/${this.id}`);
		this.patch(this.json("m"), { version, files: a.files, status: a.status, actions: a.actions });
	}
	onUpload(event: FileUploader$ChangeEvent) {
		const file = (event.getParameter("files") as File[] | undefined)?.[0];
		(event.getSource() as FileUploader).clear();
		if (!file) return;
		void this.act(async () => {
			const r = await request<{ version: number; file: ArticleFile }>("POST", `${K}/editorial/${this.id}/files?fileName=${encodeURIComponent(file.name)}`, file, { "Content-Type": "application/octet-stream", ...this.match() });
			await this.files(r.version);
			if (r.file.mimeType.startsWith("image/")) this.insert(r.file);
		});
	}
	private fileOf(event: Event) { return (event.getSource() as Control).getBindingContext("m")!.getObject() as ArticleFile; }
	/** Setzt die Datei an die Schreibmarke: Bilder erscheinen im Text, alles andere als Verweis */
	private insert(file: ArticleFile) {
		const area = (this.byId("content") as TextArea).getFocusDomRef() as HTMLTextAreaElement | null, text = this.data().body, at = area?.selectionStart ?? text.length;
		const name = file.fileName.replace(/\.[^.]+$/, ""), mark = `${file.mimeType.startsWith("image/") ? "!" : ""}[${name}](${file.fileName})`;
		this.json("m").setProperty("/body", `${text.slice(0, at)}${mark}${text.slice(at)}`);
		this.onType();
	}
	onInsertFile(event: Event) { this.insert(this.fileOf(event)); }
	onRemoveFile(event: Event) {
		const file = this.fileOf(event), title = this.text("delete");
		MessageBox.confirm(this.text("kb.fileRemove", [file.fileName]), {
			title, actions: [title, MessageBox.Action.CANCEL], emphasizedAction: title,
			onClose: (a: string | null) => {
				if (a !== title) return;
				void this.act(async () => { await this.files((await request<{ version: number }>("DELETE", `${K}/editorial/${this.id}/files/${file.id}`, undefined, this.match())).version); await this.preview(); });
			}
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
		await this.act(async () => { await request("POST", `${K}/editorial/${this.id}/restore`, { no }, this.match()); await this.load(); });
	}
}
