import type { Button$PressEvent } from "sap/m/Button";
import Menu from "sap/m/Menu";
import MenuItem from "sap/m/MenuItem";
import type { Row, Stage } from "./SalesBase";
import SalesObject from "./SalesObject";

/**
 * @namespace nexora.web.controller
 */
export default class Opportunity extends SalesObject {
	private all: Stage[] = [];
	onInit() { this.start(["opportunity"], [["sales.read", "SalesActivities"], ["audit.read", "OrderHistory"]]); }
	protected activityOf() { return { OpportunityID: this.id }; }
	protected async fetch(id: string) {
		const [row, stages, activities, history] = await Promise.all([
			this.read(`Opportunities(${id})?$expand=Partner($select=ID,Name),Contact($select=FirstName,LastName,Email,Phone),Stage,Owner($select=DisplayName),Documents`), this.stages(), this.activities("OpportunityID", id), this.history(id)
		]);
		this.all = stages;
		const stage = row.Stage as Stage, write = this.may("sales.write"), path = stages.filter((s) => (s.Kind === "open" && s.Active) || s.ID === stage.ID || (stage.Kind === "open" && s.Kind === "won"));
		return {
			...row, activities, history, open: stage.Kind === "open", editable: write, internal: this.may("sales.internal"), contact: [(row.Contact as Row | null)?.FirstName, (row.Contact as Row | null)?.LastName].filter(Boolean).join(" ") || "–",
			path: path.map((s) => ({ name: s.Name, state: s.ID === stage.ID ? "current" : s.Position < stage.Position ? "done" : "next" })),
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
	onCreateQuote() { this.createDocument(false); }
	onCreateEstimate() { this.createDocument(true); }
	private createDocument(Estimate: boolean) { void this.editDocument("quote", undefined, { OpportunityID: this.id, Estimate }).then((id) => { if (id) this.router().navTo("quote", { id }); }); }
	onOpenPartner() { this.router().navTo("partner", { id: this.data().PartnerID as string }); }
}
