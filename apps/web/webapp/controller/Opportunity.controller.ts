import type { Button$PressEvent } from "sap/m/Button";
import Menu from "sap/m/Menu";
import MenuItem from "sap/m/MenuItem";
import { loadDocumentFlow } from "../service/documentFlow";
import type { Row, Stage } from "./SalesBase";
import SalesObject from "./SalesObject";

/**
 * @namespace nexora.web.controller
 */
export default class Opportunity extends SalesObject {
	private all: Stage[] = [];
	onInit() {
		const step = (id: string, text: string, estimate: boolean) => ({ id, text: this.text(text), model: "o", path: "/mayQuote", press: () => this.createDocument(estimate) });
		this.startWork(["opportunity"], ["customerCard", "detailCard"], [["sales.read", "SalesActivities", "activityHost"]], [step("createQuote", "sal.quote.create", false), step("createEstimate", "sal.estimate.create", true)]);
	}
	protected shown() { void this.run(() => loadDocumentFlow(this, "opportunity", this.id)); }
	protected activityOf() { return { OpportunityID: this.id }; }
	protected async fetch(id: string) {
		const [row, stages, activities, history] = await Promise.all([
			this.read(`Opportunities(${id})?$expand=Partner($select=ID,Name),Contact($select=FirstName,LastName,Email,Phone),Stage,Owner($select=DisplayName),Documents`), this.stages(), this.activities("OpportunityID", id), this.history(id)
		]);
		this.all = stages;
		const stage = row.Stage as Stage, write = this.may("sales.write"), path = stages.filter((s) => (s.Kind === "open" && s.Active) || s.ID === stage.ID || (stage.Kind === "open" && s.Kind === "won"));
		return {
			...row, activities, history, open: stage.Kind === "open", editable: write, mayQuote: write && stage.Kind === "open", internal: this.may("sales.internal"), contact: [(row.Contact as Row | null)?.FirstName, (row.Contact as Row | null)?.LastName].filter(Boolean).join(" ") || "–",
			// Bei einer verlorenen Chance ist nicht bekannt, welche Phasen sie durchlaufen hat
			path: stage.Kind === "lost" ? [] : path.map((s) => ({ name: s.Name, state: s.ID === stage.ID ? (s.Kind === "won" ? "done" : "current") : s.Position < stage.Position ? "done" : "open" })),
			step: this.text("sal.stepOf", [stage.Name, String(path.findIndex((s) => s.ID === stage.ID) + 1), String(path.length)])
		};
	}
	onNavBack() { this.router().navTo("pipeline"); }
	onEdit() { if (this.json("o").getProperty("/editable")) void this.after(this.editOpportunity(this.data())); }
	onMove(event: Button$PressEvent) {
		const source = event.getSource(), row = this.data();
		const menu = new Menu({ items: this.all.filter((s) => s.Active && s.ID !== row.StageID).map((s) => new MenuItem({ text: s.Name, press: () => void this.after(this.moveOpportunity(row, s)) })), closed: () => setTimeout(() => menu.destroy()) });
		source.addDependent(menu);
		menu.openBy(source);
	}
	private createDocument(Estimate: boolean) { void this.editDocument("quote", undefined, { OpportunityID: this.id, Estimate }).then((id) => { if (id) this.router().navTo("quote", { id }); }); }
	onOpenPartner() { this.router().navTo("partner", { id: this.data().PartnerID as string }); }
}
