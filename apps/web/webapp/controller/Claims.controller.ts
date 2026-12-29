import type { IconTabHeader$SelectEvent } from "sap/m/IconTabHeader";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import { request } from "../service/Api";
import { createClaim, options, REASONS, type Side } from "../service/claims";
import SupplyList from "./SupplyList";

const { EQ } = FilterOperator;

/**
 * Reklamationen von Kunden und bei Lieferanten.
 * @namespace nexora.web.controller
 */
export default class Claims extends SupplyList {
	onInit() {
		this.start({
			list: "claims", route: "claims", extra: { side: "customer" },
			fields: [
				this.search,
				{ key: "status", label: "status", kind: "select", initial: "open", options: [{ key: "open", text: this.text("clm.filter.open") }, { key: "overdue", text: this.text("clm.filter.overdue") }, ...this.options("clm.status.", ["done", "cancelled"]), { key: "all", text: this.text("status.all") }],
					filter: ([v], state) => [new Filter("Side", EQ, state.side), ...(v === "open" ? [new Filter("Open", EQ, true)] : v === "overdue" ? [new Filter("Overdue", EQ, true)] : v === "all" ? [] : [new Filter("Status", EQ, v)])] },
				{ key: "reason", label: "clm.reason", kind: "multi", path: "Reason", options: options(this, "clm.reason.", REASONS) }, { key: "partner", label: "customer", kind: "partner", path: "PartnerID" }
			],
			sorts: [{ key: "CreatedAt", label: "pur.newestFirst", desc: true }, { key: "DueOn", label: "clm.dueOn" }, { key: "PartnerName", label: "customer" }],
			groups: [{ key: "status", label: "status", path: "Status", text: (r) => this.sf.claimStatus.call(this, r.getProperty("Status") as string) }, { key: "partner", label: "customer", path: "PartnerName", text: (r) => r.getProperty("PartnerName") as string }],
			onState: ({ side }) => this.json("filter").setProperty("/mayCreate", this.may(side === "customer" ? "stock.write" : "purchase.write"))
		}, "claim");
		this.onShown("claims", () => { this.list.refresh(); return this.count(); });
	}
	/** Offene je Reiter, damit eine Reklamation auf der anderen Seite nicht übersehen wird */
	private async count() {
		const of = async (side: Side) => (await request<{ "@odata.count": number }>("GET", `/odata/v4/Claims?$count=true&$top=0&$filter=Side eq '${side}' and Open eq true`))["@odata.count"];
		await this.run(async () => { const [customer, supplier] = await Promise.all([of("customer"), of("supplier")]); this.json("filter").setProperty("/open", { customer, supplier }); });
	}
	onSide(event: IconTabHeader$SelectEvent) { this.list.set({ side: event.getParameter("key")! }); }
	async onCreate() { const id = await createClaim(this, this.list.state.side as Side); if (id) this.router().navTo("claim", { id }); }
}
