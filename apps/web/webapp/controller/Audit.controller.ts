import type Table from "sap/m/Table";
import type { SearchField$SearchEvent } from "sap/m/SearchField";
import type ODataListBinding from "sap/ui/model/odata/v4/ODataListBinding";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import BaseController from "./BaseController";

/**
 * @namespace nexora.web.controller
 */
export default class Audit extends BaseController {
	private first = true;
	onInit() {
		this.router().getRoute("audit")!.attachPatternMatched(() => {
			if (!this.first) this.binding().refresh();
			this.first = false;
		});
	}
	private binding() { return (this.byId("table") as Table).getBinding("items") as ODataListBinding; }
	onSearch(event: SearchField$SearchEvent) { this.binding().changeParameters({ $search: event.getParameter("query")?.trim() ? event.getParameter("query")!.trim() : undefined }); }
	onDataReceived(event: ODataListBinding$DataReceivedEvent) { if (event.getParameter("error")) this.showError(event.getParameter("error")); }
}
