import type { Button$PressEvent } from "sap/m/Button";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type ObjectPageLayout from "sap/uxap/ObjectPageLayout";
import type ObjectPageSection from "sap/uxap/ObjectPageSection";
import { ApiError } from "../service/Api";
import { addFlowSection } from "../service/documentFlow";
import type { NextStep } from "../service/related";
import { WorkPage } from "../service/workPage";
import SalesBase, { isId, type Row } from "./SalesBase";

/**
 * Objektseiten des Vertriebs: Laden in das Modell `o`, Zustände, Aktivitäten, Historie, Belegfluss.
 * @namespace nexora.web.controller
 */
export default abstract class SalesObject extends SalesBase {
	protected id = "";
	private work: WorkPage | undefined;
	/** Liefert die Daten der Seite; `null`, wenn das Objekt nicht existiert. */
	protected abstract fetch(id: string): Promise<object>;
	/** Bezug neuer Aktivitäten dieser Seite */
	protected activityOf(): Record<string, string> { return {}; }
	protected shown(): void { /* für abgeleitete Seiten */ }

	/** Seite mit Abschnitten */
	protected start(routes: string[], sections: [permission: string, fragment: string][]) {
		this.setJson("o", { state: "loading" });
		this.setJson("flow", { rows: [], nodes: [], edges: [], empty: true });
		this.listen(routes, this.addSections(sections));
	}
	/** Seite mit Reitern: `cards` sind die Gruppen rechts, `parts` die Fragmente nach Recht mit ihrem Platz. Mit `steps` gehört die Seite zum Belegfluss. */
	protected startWork(routes: string[], cards: string[], parts: [permission: string, fragment: string, host: string][], steps?: NextStep[]) {
		this.setJson("o", { state: "loading" });
		this.work = new WorkPage(this, routes[0], cards, steps);
		this.listen(routes, this.addParts(this.work, parts, !!steps));
	}
	private listen(routes: string[], ready: Promise<void>) {
		for (const route of routes) this.router().getRoute(route)!.attachPatternMatched(async (event: Route$PatternMatchedEvent) => {
			const { id } = event.getParameter("arguments") as { id: string };
			if (id !== this.id) this.json("o").setData({ state: "loading" });
			this.id = id;
			await ready;
			await this.load();
		});
	}
	private async addSections(sections: [string, string][]) {
		const page = this.byId("page") as ObjectPageLayout;
		for (const [permission, name] of sections)
			if (permission.split("|").some((x) => this.may(x))) page.addSection(await this.loadFragment({ name: `nexora.web.fragment.${name}`, addToDependents: false }) as ObjectPageSection);
	}
	private async addParts(work: WorkPage, parts: [string, string, string][], flow: boolean) {
		await work.fill(parts);
		if (flow) await addFlowSection(this);
		await work.fill([["audit.read", "OrderHistory", "filesHost"]]);
	}
	async load(): Promise<void> {
		const id = this.id;
		if (!isId(id)) { this.json("o").setData({ state: "missing" }); return; }
		try {
			const data = await this.fetch(id);
			if (id !== this.id) return;
			this.json("o").setData({ ...data, state: "ready" });
			this.work?.show(id);
			this.shown();
		} catch (e) {
			if (id !== this.id) return;
			if (e instanceof ApiError && e.status === 404) this.json("o").setData({ state: "missing" });
			else { if (this.json("o").getProperty("/state") !== "ready") this.json("o").setData({ state: "failed" }); this.showError(e); }
		}
	}
	onReload() { void this.load(); }
	protected history(id: string) { return this.may("audit.read") ? this.rows(`AuditEvents?$filter=EntityID eq ${id}&$top=50`) : Promise.resolve([]); }
	protected activities(field: string, id: string) { return this.rows(`Activities?$filter=${field} eq ${id}&$expand=Owner($select=DisplayName)&$orderby=CreatedAt desc&$top=200`); }
	protected async after(saved: Promise<unknown>) { if (await saved) await this.load(); }
	protected data<T = Row>() { return this.json("o").getData() as T; }

	onAddActivity(event: Button$PressEvent) { void this.after(this.editActivity({ ...this.activityOf(), Kind: event.getSource().data("kind") as string })); }
	onEditActivity(event: Button$PressEvent) { void this.after(this.editActivity({}, this.rowOf<Row>(event))); }
	onCompleteActivity(event: Button$PressEvent) { void this.after(this.completeActivity(this.rowOf<Row>(event))); }
}
