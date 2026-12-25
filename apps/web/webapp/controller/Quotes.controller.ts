import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import { berlinDay } from "../service/dates";
import SalesList from "./SalesList";

const eq = (path: string, value: unknown) => new Filter(path, FilterOperator.EQ, value);

/**
 * @namespace nexora.web.controller
 */
export default class Quotes extends SalesList {
	onInit() {
		this.setJson("kpi", { tiles: [] });
		this.startList({
			list: "quotes", route: "quotes",
			fields: [
				{ key: "q", label: "search", kind: "search" }, { key: "partner", label: "customer", kind: "partner", path: "PartnerID" },
				{ key: "status", label: "status", kind: "select", initial: "active", options: this.codes("sal.view.", ["active", "due", "expiring"]).concat(this.codes("sal.status.", ["draft", "sent", "accepted", "rejected", "expired", "superseded"]), { key: "all", text: this.text("status.all") }), filter: ([v]) => this.byStatus(v) },
				{ key: "form", label: "sal.form", kind: "select", initial: "all", options: [{ key: "all", text: this.text("status.all") }, ...this.codes("sal.form.", ["quote", "estimate"])], filter: ([v]) => (v === "all" ? undefined : [eq("Estimate", v === "estimate")]) },
				this.ownerField(), { key: "period", label: "sal.documentDate", kind: "period", filter: ([v]) => this.days(v) }
			],
			sorts: [{ key: "DocumentDate", label: "sal.sort.newest", desc: true }, { key: "ValidUntil", label: "sal.validUntil" }, { key: "FollowUpOn", label: "sal.followUpOn", filter: new Filter("FollowUpOn", FilterOperator.NE, null) }, { key: "NetTotal", label: "sal.net", desc: true }, { key: "Number", label: "sort.Number" }],
			groups: [{ key: "status", label: "status", path: "Status", text: (r) => this.sf.status.call(this, r.getProperty("Status") as string) }, { key: "partner", label: "customer", path: "Partner/Name", text: (r) => r.getProperty("Partner/Name") as string }]
		});
	}
	private days(value: string) {
		const [from, to] = value.split("..");
		return value ? [new Filter("DocumentDate", FilterOperator.GE, from), new Filter("DocumentDate", FilterOperator.LE, to)] : undefined;
	}
	private byStatus(value: string): Filter[] {
		const kind = eq("Kind", "quote");
		if (value === "all") return [kind];
		if (value === "active") return [kind, new Filter({ and: false, filters: ["draft", "sent", "accepted"].map((s) => eq("Status", s)) })];
		if (value === "due") return [kind, eq("Status", "sent"), new Filter("FollowUpOn", FilterOperator.LE, berlinDay())];
		if (value === "expiring") return [kind, eq("Status", "sent"), new Filter("ValidUntil", FilterOperator.LE, berlinDay(7))];
		return [kind, eq("Status", value)];
	}
	protected entered() {
		this.overview<{ quotes: Record<string, string | number | null> }>().then(({ quotes }) => {
			const tile = (key: string, view: string, value: string, state = "None") => ({ label: this.text(`sal.kpi.${key}`), value, hint: "", state: value !== "0" ? state : "None", view });
			this.json("kpi").setProperty("/tiles", [
				tile("drafts", "draft", String(quotes.drafts)), tile("waiting", "sent", String(quotes.waiting)), ...(quotes.value === null ? [] : [tile("waitingValue", "sent", this.sf.whole(quotes.value as string))]),
				tile("followUp", "due", String(quotes.followUp), "Warning"), tile("expiring", "expiring", String(quotes.expiring), "Warning")
			]);
		}, (e) => this.showError(e));
	}
	onKpi(event: Event) { this.list.set({ status: (event.getSource() as Control).getBindingContext("kpi")!.getProperty("view") as string }); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("quote", { id: this.rowId(event) }); }
	onCreateEstimate() { if (this.may("sales.write")) this.create({ Estimate: true }); }
	protected create(preset: { PartnerID?: string; Estimate?: boolean }) { void this.editDocument("quote", undefined, preset).then((id) => { if (id) this.router().navTo("quote", { id }); }); }
}
