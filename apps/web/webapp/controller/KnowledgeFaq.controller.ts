import type { Panel$ExpandEvent } from "sap/m/Panel";
import type { SearchField$LiveChangeEvent } from "sap/m/SearchField";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import BaseController from "./BaseController";

const K = "/api/v1/knowledge";
interface Question { id: string; title: string; summary: string; category: string | null; html: string; open: boolean; busy: boolean }
interface Group { name: string; items: Question[] }

/**
 * Häufige Fragen: Die Antwort klappt an Ort und Stelle auf und wird erst dann geladen.
 * @namespace nexora.web.controller
 */
export default class KnowledgeFaq extends BaseController {
	onInit() {
		this.setJson("m", { loading: true, all: [], groups: [] });
		this.router().getRoute("faq")!.attachPatternMatched(() => void this.load());
	}
	private async load() {
		const model = this.json("m");
		model.setProperty("/loading", true);
		await this.run(async () => {
			const { value } = await request<{ value: Omit<Question, "html" | "open" | "busy">[] }>("GET", `${K}/faq`);
			model.setProperty("/all", value.map((q) => ({ ...q, html: "", open: false, busy: false })));
			this.show(((this.byId("faqSearch") as unknown as { getValue(): string }).getValue()));
		});
		model.setProperty("/loading", false);
	}
	/** Jedes Wort muss in Frage, Kurzfassung oder Kategorie vorkommen. */
	private show(text: string) {
		const words = text.toLowerCase().split(/\s+/).filter(Boolean), groups: Group[] = [];
		for (const q of this.json("m").getProperty("/all") as Question[]) {
			const name = q.category ?? this.text("kb.faqOther"), all = `${q.title} ${q.summary} ${name}`.toLowerCase();
			if (!words.every((w) => all.includes(w))) continue;
			const group = groups.find((g) => g.name === name);
			if (group) group.items.push(q); else groups.push({ name, items: [q] });
		}
		this.json("m").setProperty("/groups", groups);
	}
	private row(event: Event) { return (event.getSource() as Control).getBindingContext("m")!; }
	onSearch(event: SearchField$LiveChangeEvent) { this.show(event.getParameter("newValue") ?? ""); }
	onExpand(event: Panel$ExpandEvent) {
		const context = this.row(event), question = context.getObject() as Question, model = this.json("m");
		if (!event.getParameter("expand") || question.html || question.busy) return;
		// Über das Objekt statt über den Pfad: Eine Suche kann die Liste inzwischen neu ordnen
		const set = (change: Partial<Question>) => { Object.assign(question, change); model.refresh(true); };
		set({ busy: true });
		void this.run(async () => { set({ html: (await request<{ html: string }>("GET", `${K}/articles/${question.id}`)).html }); }).then((ok) => { set(ok ? { busy: false } : { busy: false, open: false }); });
	}
	onOpen(event: Event) { this.router().navTo("article", { id: (this.row(event).getObject() as Question).id }); }
	onBack() { this.router().navTo("knowledge"); }
}
