import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Dialog from "sap/m/Dialog";
import type { SearchField$SearchEvent } from "sap/m/SearchField";
import type Table from "sap/m/Table";
import MessageToast from "sap/m/MessageToast";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import Sorter from "sap/ui/model/Sorter";
import type ODataListBinding from "sap/ui/model/odata/v4/ODataListBinding";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import { request } from "../service/Api";
import BaseController from "./BaseController";

const VIEWS: Record<string, string> = { customers: "IsCustomer", suppliers: "IsSupplier", prospects: "IsProspect" };
const emptyForm = () => ({
	Kind: "company", Name: "", FirstName: "", LastName: "", IsCustomer: true, IsSupplier: false, IsProspect: false, Email: "", Phone: "", VatID: "",
	Street: "", PostalCode: "", City: "", Country: "DE", FederalState: "", duplicates: [] as { id: string; name: string; number: string }[]
});

/**
 * @namespace nexora.web.controller
 */
export default class Partners extends BaseController {
	onInit() {
		this.setJson("filter", { q: "", view: "all", status: "open", sort: "Name", count: 0 });
		this.setJson("create", emptyForm());
		this.router().getRoute("partners")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const query = ((event.getParameter("arguments") as Record<string, Record<string, string>>)["?query"]) ?? {};
			this.json("filter").setData({ q: query.q ?? "", view: query.view ?? "all", status: query.status ?? "open", sort: query.sort ?? "Name" }, true);
			this.applyFilter();
		});
	}

	/** Der Filterzustand steht in der URL: Ansichten sind so als Lesezeichen speicherbar. */
	onFilterChange() {
		const { q, view, status, sort } = this.json("filter").getData() as Record<string, string>;
		const defaults: Record<string, string> = { q: "", view: "all", status: "open", sort: "Name" };
		const query = Object.fromEntries(Object.entries({ q, view, status, sort }).filter(([k, v]) => v !== defaults[k]));
		this.router().navTo("partners", { "?query": query }, true);
	}
	onSearch(event: SearchField$SearchEvent) { this.json("filter").setProperty("/q", event.getParameter("query") ?? ""); this.onFilterChange(); }
	onResetFilter() { this.router().navTo("partners", {}, true); }

	private applyFilter() {
		const { q, view, status, sort } = this.json("filter").getData() as Record<string, string>;
		const filters: Filter[] = [];
		if (VIEWS[view]) filters.push(new Filter(VIEWS[view], FilterOperator.EQ, true));
		if (status === "open") filters.push(new Filter("Status", FilterOperator.NE, "archived"));
		else if (status !== "all") filters.push(new Filter("Status", FilterOperator.EQ, status));
		const binding = (this.byId("table") as Table).getBinding("items") as ODataListBinding;
		binding.changeParameters({ $search: q.trim() ? q.trim() : undefined });
		binding.filter(filters);
		binding.sort(new Sorter(sort, sort !== "Name" && sort !== "Number"));
		if (binding.isSuspended()) binding.resume();
	}
	onDataReceived(event: ODataListBinding$DataReceivedEvent) {
		const error = event.getParameter("error");
		if (error) this.showError(error);
		this.updateCount();
	}
	updateCount() {
		this.json("filter").setProperty("/count", ((this.byId("table") as Table).getBinding("items") as ODataListBinding).getCount() ?? 0);
	}
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("partner", { id: event.getSource().getBindingContext()!.getProperty("ID") as string }); }

	onCreate() {
		this.json("create").setData(emptyForm());
		void this.openDialog("PartnerCreate");
	}
	async onCheckDuplicates() {
		const f = this.json("create").getData() as ReturnType<typeof emptyForm>;
		const name = f.Kind === "person" ? `${f.FirstName} ${f.LastName}`.trim() : f.Name.trim();
		if (!name && !f.Email && !f.VatID) return;
		try {
			const query = new URLSearchParams({ name, email: f.Email, vatId: f.VatID }).toString();
			this.json("create").setProperty("/duplicates", (await request<{ value: object[] }>("GET", `/api/v1/partners/duplicates?${query}`)).value);
		} catch (e) { this.showError(e); }
	}
	async onSaveNew() {
		const { duplicates: _d, Street, PostalCode, City, Country, FederalState, ...partner } = this.json("create").getData() as ReturnType<typeof emptyForm>;
		const hasAddress = Street || PostalCode || City;
		const body = {
			...partner,
			...(hasAddress ? {
				Sites: [{ Name: this.text("mainSite"), Street, PostalCode, City, Country, FederalState: FederalState || null, IsPrimary: true, IsBilling: true, IsDelivery: true }]
			} : {})
		};
		const dialog = this.byId("partnerCreate") as Dialog;
		let id = "";
		if (await this.run(async () => { id = (await request<{ ID: string }>("POST", "/odata/v4/BusinessPartners", body)).ID; }, dialog)) {
			dialog.close();
			MessageToast.show(this.text("saved"));
			((this.byId("table") as Table).getBinding("items") as ODataListBinding).refresh();
			this.router().navTo("partner", { id });
		}
	}
}
