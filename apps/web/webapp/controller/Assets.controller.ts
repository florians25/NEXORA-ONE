import { printLabels } from "../service/labels";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { URLHelper } from "sap/m/library";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import { berlinDay } from "../service/dates";
import { ensureConfirmed } from "nexora/ui/service/stepUp";
import ListSupport from "../service/ListSupport";
import AssetBase, { emptyAsset } from "./AssetBase";
import AssetImport from "./AssetImport";

const TYPES = ["workstation", "server", "vm", "network", "printer", "mobile", "cloud_service", "domain", "certificate", "software", "service", "other"];

/**
 * @namespace nexora.web.controller
 */
export default class Assets extends AssetBase {
	private list: ListSupport;
	private importer = new AssetImport(this, () => this.list.refresh());

	onInit() {
		this.setJson("ci", emptyAsset());
		this.setJson("ui", { selected: false });
		const options = (prefix: string, keys: string[]) => [{ key: "all", text: this.text("status.all") }, ...keys.map((key) => ({ key, text: this.text(prefix + key) }))];
		const internal = !this.session().external;
		this.list = new ListSupport(this, {
			list: "assets", route: "assets", bar: "bar", table: "table", toolbar: "toolbar",
			fields: [
				{ key: "q", label: "search", kind: "search" },
				...(internal ? [{ key: "partner", label: "partner", kind: "partner" as const, path: "PartnerID" }] : []),
				{ key: "type", label: "assetType", kind: "select", initial: "all", path: "Type", options: options("ciType.", TYPES) },
				{ key: "status", label: "status", kind: "select", initial: "all", path: "Status", options: options("status.", ["planned", "active", "in_repair", "retired"]) },
				{ key: "expiring", label: "expiringSoon", kind: "check", filter: ([v]) => (v === "1" ? this.expiring() : undefined) }
			],
			sorts: [
				{ key: "Name", label: "sort.Name" }, { key: "Number", label: "sort.Number" }, { key: "UpdatedAt", label: "sort.UpdatedAt", desc: true },
				{ key: "ExpiresOn", label: "expiresOn", filter: new Filter("ExpiresOn", FilterOperator.NE, null) }, { key: "WarrantyUntil", label: "warrantyUntil", filter: new Filter("WarrantyUntil", FilterOperator.NE, null) }
			],
			groups: [
				{ key: "type", label: "assetType", path: "Type", text: (r) => this.formatter.ciType.call(this, r.getProperty("Type") as string) },
				{ key: "status", label: "status", path: "Status", text: (r) => this.formatter.status.call(this, r.getProperty("Status") as string) },
				...(internal ? [{ key: "partner", label: "partner", path: "Partner/Name", text: (r: { getProperty(path: string): unknown }) => r.getProperty("Partner/Name") as string }] : [])
			]
		});
	}
	/** Ablauf (auch bereits abgelaufen) oder Garantieende innerhalb von 60 Tagen */
	private expiring() {
		return new Filter({ and: false, filters: [
			new Filter("ExpiresOn", FilterOperator.LE, berlinDay(60)),
			new Filter({ and: true, filters: [new Filter("WarrantyUntil", FilterOperator.GE, berlinDay(0)), new Filter("WarrantyUntil", FilterOperator.LE, berlinDay(60))] })
		] });
	}
	onDataReceived(event: ODataListBinding$DataReceivedEvent) {
		const error = event.getParameter("error");
		if (error) this.showError(error);
		this.updateCount();
	}
	updateCount() { this.list.updateCount(); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("asset", { id: event.getSource().getBindingContext()!.getProperty("ID") as string }); }
	onSelect() { this.json("ui").setProperty("/selected", this.list.table().getSelectedContexts(true).length > 0); }
	onLabels() { void printLabels(this, "assets", this.list.table().getSelectedContexts(true).map((c) => c.getProperty("ID") as string)); }
	onImport() { void this.importer.open(); }
	onExport() { void this.run(async () => { if (await ensureConfirmed()) URLHelper.redirect("/api/v1/exports/items"); }); }
	onCreate() { void this.openAssetForm(emptyAsset()); }
	protected assetSaved(id: string) {
		this.list.refresh();
		this.router().navTo("asset", { id });
	}
}
