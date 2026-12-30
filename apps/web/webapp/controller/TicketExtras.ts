import CheckBox from "sap/m/CheckBox";
import type Dialog from "sap/m/Dialog";
import type { Input$SuggestEvent, Input$SuggestionItemSelectedEvent } from "sap/m/Input";
import type Input from "sap/m/Input";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import Fragment from "sap/ui/core/Fragment";
import type Event from "sap/ui/base/Event";
import JSONModel from "sap/ui/model/json/JSONModel";
import formatter from "../model/formatter";
import knowledgeFormatter from "../model/knowledgeFormatter";
import { ApiError, request } from "../service/Api";
import { foldCard } from "../service/foldCard";
import type BaseController from "./BaseController";

interface Data {
	order: { id: string; version: number; status: string; internalApproval: string } | null;
	tasks: { id: string; version: number }[];
	agents: { id: string; name: string }[];
	articles: object[];
}
const K = "/api/v1/knowledge";

/** Abschnitt "Bestellung, Aufgaben und Artikel" am Ticket; wird erst geladen, wenn es etwas zu zeigen gibt. */
export default class TicketExtras {
	private view: BaseController;
	private reloadTicket: () => Promise<unknown>;
	private model = new JSONModel({});
	private content: Promise<Control> | undefined;
	private ticketId = "";
	private timer: ReturnType<typeof setTimeout>;
	kb = knowledgeFormatter;
	formatter = formatter;

	constructor(view: BaseController, reloadTicket: () => Promise<unknown>) {
		this.view = view;
		this.reloadTicket = reloadTicket;
	}
	getOwnerComponent() { return this.view.getOwnerComponent(); }

	async load(ticketId: string) {
		this.ticketId = ticketId;
		const can = (p: string) => this.view.session().permissions.includes(p);
		const section = this.view.byId("extras") as VBox;
		try {
			const data = await request<Data>("GET", `/api/v1/tickets/${ticketId}/catalog`);
			if (ticketId !== this.ticketId) return;
			const rights = {
				link: can("ticket.write") && can("knowledge.read"), create: can("knowledge.write") && can("ticket.internal"),
				approve: can("ticket.approve"), work: can("ticket.write"), internal: can("ticket.internal")
			};
			const know = data.articles.length > 0 || rights.link || rights.create, order = !!data.order || data.tasks.length > 0;
			section.setVisible(order);
			(this.view.byId("articles") as VBox).setVisible(know);
			if (!know && !order) return;
			this.model.setData({ ...data, agents: [{ id: "", name: "–" }, ...data.agents], can: rights, found: [], fitting: [] });
			if (can("knowledge.read")) void this.suggest(ticketId, data.articles as { id: string }[]);
			const content = await (this.content ??= this.create());
			if (!content.getParent()?.isA("sap.m.Panel")) { section.addItem(content); foldCard(this.view, "extras", section, true); }
		} catch (e) { this.view.showError(e); }
	}
	private async create() {
		const view = this.view.getView()!;
		const content = await Fragment.load({ id: view.getId(), name: "nexora.web.fragment.TicketCatalog", controller: this }) as Control;
		content.setModel(this.model, "x");
		view.addDependent(content);
		// Wissen steht bei den Empfehlungen, Bestellung und Aufgaben beim Ticket
		const articles = this.view.byId("articles") as VBox, knowledge = this.view.byId("extrasArticles") as VBox;
		knowledge.setModel(this.model, "x");
		(content as VBox).removeItem(knowledge);
		articles.addItem(knowledge);
		foldCard(this.view, "articles", articles, true);
		return content;
	}

	/** Veröffentlichte Artikel, die zum Betreff passen und noch nicht verknüpft sind */
	private async suggest(ticketId: string, linked: { id: string }[]) {
		try {
			const title = this.view.json("t").getProperty("/Title") as string, { value } = await request<{ value: { id: string }[] }>("GET", `${K}/search?q=${encodeURIComponent(title.slice(0, 200))}`);
			if (ticketId === this.ticketId) this.model.setProperty("/fitting", value.filter((a) => !linked.some((x) => x.id === a.id)).slice(0, 5).map((a) => ({ ...a, published: true })));
		} catch (e) { this.view.showError(e); }
	}
	onLink(event: Event) {
		const { id } = (event.getSource() as Control).getBindingContext("x")!.getObject() as { id: string };
		void this.act(() => request("POST", `/api/v1/tickets/${this.ticketId}/articles`, { articleId: id }));
	}
	private async act(action: () => Promise<unknown>) {
		const done = await this.view.run(async () => {
			try { await action(); }
			catch (e) {
				if (e instanceof ApiError && e.status === 412) await this.load(this.ticketId);
				throw e;
			}
		});
		if (done) { MessageToast.show(this.view.text("saved")); await this.load(this.ticketId); }
		return done;
	}
	private task(event: Event) { return (event.getSource() as Control).getBindingContext("x")!.getObject() as { id: string; version: number; assigneeId: string | null }; }
	private patchTask(event: Event, body: object) {
		const task = this.task(event);
		return this.act(() => request("PATCH", `/api/v1/catalog/fulfillment/${task.id}`, body, { "If-Match": `W/"${task.version}"` }));
	}
	async onToggleTask(event: Event) {
		const box = event.getSource() as CheckBox;
		const done = box.getSelected();
		if (!await this.patchTask(event, { done })) box.setSelected(!done);
	}
	onAssignTask(event: Event) {
		const key = (event.getSource() as unknown as { getSelectedKey(): string }).getSelectedKey();
		void this.patchTask(event, { assigneeId: key || null });
	}

	onDecide(event: Event) {
		const approve = (event.getSource() as Control).data("approve") === "true";
		const order = (this.model.getData() as Data).order!;
		const send = async (note: string) => {
			if (await this.act(() => request("POST", `/api/v1/catalog/orders/${order.id}/approval`, { approve, ...(note ? { note } : {}) }, { "If-Match": `W/"${order.version}"` })))
				await this.reloadTicket();
		};
		if (approve) void send("");
		else void this.openDialog("cat.rejectTitle", "cat.rejectReason", (note) => void send(note));
	}
	/** Kleiner Dialog mit Pflichtbegründung. */
	private async openDialog(title: string, label: string, go: (note: string) => void) {
		const [{ default: DialogControl }, { default: Button }, { default: TextArea }, { default: Label }] = await Promise.all([
			import("sap/m/Dialog"), import("sap/m/Button"), import("sap/m/TextArea"), import("sap/m/Label")
		]);
		const area = new TextArea({ width: "100%", rows: 4, maxLength: 2000 });
		const ok = new Button({
			text: this.view.text(title), type: "Emphasized", enabled: false,
			press: () => { const note = area.getValue().trim(); dialog.close(); go(note); }
		});
		area.attachLiveChange(() => ok.setEnabled(!!area.getValue().trim()));
		const dialog: Dialog = new DialogControl({
			title: this.view.text(title), contentWidth: "28rem", content: [new Label({ text: this.view.text(label), labelFor: area, required: true }), area],
			beginButton: ok, endButton: new Button({ text: this.view.text("cancel"), press: () => void dialog.close() }), afterClose: () => dialog.destroy()
		});
		dialog.addStyleClass("sapUiContentPadding");
		dialog.open();
	}

	onFindArticle(event: Input$SuggestEvent) {
		const q = (event.getParameter("suggestValue") ?? "").trim();
		clearTimeout(this.timer);
		this.timer = setTimeout(async () => {
			try { this.model.setProperty("/found", (await request<{ value: object[] }>("GET", `${K}/search?q=${encodeURIComponent(q)}`)).value.slice(0, 20)); }
			catch (e) { this.view.showError(e); }
		}, 250);
	}
	onPickArticle(event: Input$SuggestionItemSelectedEvent) {
		const input = event.getSource() as Input;
		const item = event.getParameter("selectedItem") as unknown as { getKey(): string } | null;
		if (!item) return;
		input.setValue("");
		void this.act(() => request("POST", `/api/v1/tickets/${this.ticketId}/articles`, { articleId: item.getKey() }));
	}
	onUnlink(event: Event) {
		const { id } = (event.getSource() as Control).getBindingContext("x")!.getObject() as { id: string };
		void this.act(() => request("DELETE", `/api/v1/tickets/${this.ticketId}/articles/${id}`));
	}
	onOpenArticle(event: Event) {
		const a = (event.getSource() as Control).getBindingContext("x")!.getObject() as { id: string; published: boolean };
		// Entwürfe öffnet nur, wer schreiben darf
		if (a.published || this.view.session().permissions.includes("knowledge.write")) this.view.router().navTo(a.published ? "article" : "articleEdit", { id: a.id });
	}
	onCreateArticle() {
		const include = new CheckBox({ text: this.view.text("kb.includeNotes") });
		void Promise.all([import("sap/m/Text"), import("sap/m/VBox")]).then(([{ default: Text }, { default: Box }]) => {
			const title = this.view.text("kb.fromTicket");
			// Die Typen kennen nur Text, MessageBox nimmt auch ein Control
			const content = new Box({ items: [new Text({ text: this.view.text("kb.fromTicketHint") }), include] }) as unknown as string;
			MessageBox.confirm(content, {
				title, actions: [title, MessageBox.Action.CANCEL], emphasizedAction: title,
				onClose: (action: string | null) => {
					if (action !== title) return;
					void this.view.run(async () => {
						const { id } = await request<{ id: string }>("POST", `${K}/from-ticket`, { ticketId: this.ticketId, includeInternalNotes: include.getSelected() });
						this.view.router().navTo("articleEdit", { id });
					});
				}
			});
		});
	}
}
