import type Dialog from "sap/m/Dialog";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import MessageToast from "sap/m/MessageToast";
import type ColumnListItem from "sap/m/ColumnListItem";
import Column from "sap/m/Column";
import type Table from "sap/m/Table";
import Text from "sap/m/Text";
import CustomData from "sap/ui/core/CustomData";
import type ListBinding from "sap/ui/model/ListBinding";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import type FileUploader from "sap/ui/unified/FileUploader";
import type { FileUploader$ChangeEvent } from "sap/ui/unified/FileUploader";
import { customFields } from "../service/customFilter";
import { ApiError, request } from "../service/Api";
import { preview } from "../service/documents";
import { printPrices } from "../service/labels";
import { Picker } from "../service/pick";
import { bulkEdit } from "../service/ProductBulk";
import { editProduct, PRODUCT_TYPES } from "./ProductForm";
import SalesList from "./SalesList";
import { ensureConfirmed } from "nexora/ui/service/stepUp";
import { URLHelper } from "sap/m/library";

interface ImportRow { line: number; status: string; number: string; name: string; messages: { column: string; message: string }[] }
interface Report { created: number; updated: number; unchanged: number; errors: number; total: number; unknownColumns: string[]; rows: ImportRow[] }
const MAX_BYTES = 2 * 1024 * 1024;
const empty = () => ({ report: null as Report | null, rows: [] as (ImportRow & { detail: string })[], onlyProblems: false, count: 0, summary: "", unknown: "" });

/**
 * @namespace nexora.web.controller
 */
export default class Products extends SalesList {
	private file: File | undefined;
	private picker: Picker;

	onInit() {
		this.setJson("import", empty());
		this.setJson("sel", { count: 0 });
		const buying = this.may("purchase.read"), costs = buying || this.may("sales.internal");
		if (costs) this.addColumn("purchase", "sal.purchasePrice", "PurchasePrice", (v) => this.sf.price(v as string), "8.5rem");
		if (costs) this.addColumn("margin", "sal.marginRate", "MarginPercent", (v) => (v === null ? "–" : this.sf.percent(v as string)), "6rem");
		if (buying) this.addColumn("supplier", "sal.mainSupplier", "MainSupplier", (v) => (v as string | null) ?? "–");
		const missing = [...(buying ? ["NoSupplier"] : []), ...(costs ? ["NoPurchasePrice"] : []), "NoSalesPrice"];
		this.startList({
			list: "products", route: "products",
			fields: [
				{ key: "q", label: "search", kind: "search" }, { key: "kind", label: "sal.productKind", kind: "multi", path: "Type", options: this.codes("sal.kind.", PRODUCT_TYPES) },
				{ key: "group", label: "sal.group", kind: "multi", path: "GroupID", options: () => this.pickList("ProductGroups") },
				...(buying ? [{ key: "supplier", label: "sal.mainSupplier", kind: "multi" as const, path: "MainSupplierID", options: async () => (await this.rows("BusinessPartners?$select=ID,Name&$filter=IsSupplier eq true&$orderby=Name&$top=500")).map((b) => ({ key: b.ID, text: b.Name as string })) }] : []),
				{ key: "missing", label: "sal.missing", kind: "select", options: this.all(missing.map((key) => ({ key, text: this.text(`sal.missing.${key}`) }))), initial: "all", filter: ([v]) => (missing.includes(v) ? new Filter(v, FilterOperator.EQ, true) : undefined) },
				{ key: "usage", label: "sal.usageFlags", kind: "select", initial: "all", options: this.all(["shop", "service"].map((key) => ({ key, text: this.text(`sal.usage.in.${key}`) }))), filter: ([v]) => (v === "shop" || v === "service" ? new Filter(v === "shop" ? "ForShop" : "ForService", FilterOperator.EQ, true) : undefined) },
				{ key: "state", label: "status", kind: "select", initial: "active", options: [{ key: "active", text: this.text("sal.active") }, { key: "inactive", text: this.text("sal.inactive") }, { key: "all", text: this.text("status.all") }], filter: ([v]) => (v === "all" ? undefined : new Filter("Active", FilterOperator.EQ, v === "active")) },
				...customFields(this, "item")
			],
			sorts: [{ key: "Name", label: "sort.Name" }, { key: "Number", label: "sort.Number" }, { key: "SalesPrice", label: "sal.salesPrice", desc: true }, { key: "UpdatedAt", label: "sort.UpdatedAt", desc: true }],
			groups: [{ key: "group", label: "sal.group", path: "GroupName", text: (r) => (r.getProperty("GroupName") as string | null) ?? this.text("sal.noGroup") }, { key: "kind", label: "sal.productKind", path: "Type", text: (r) => this.sf.kind.call(this, r.getProperty("Type") as string) }]
		});
		this.picker = new Picker(this, this.list, "toolbar", (count) => this.json("sel").setProperty("/count", count));
	}
	/** Spalten mit Einkaufswerten entstehen nur mit dem passenden Recht; gebunden fragte die Liste sie sonst an. */
	private addColumn(key: string, label: string, path: string, formatter: (value: unknown) => string, width?: string) {
		const table = this.byId("table") as Table, column = new Column({ importance: "Medium", ...(width ? { width, hAlign: "End" as const } : {}), visible: key !== "purchase", header: new Text({ text: this.text(label) }) });
		column.addCustomData(new CustomData({ key: "key", value: key }));
		table.addColumn(column);
		((table.getBindingInfo("items") as unknown as { template: ColumnListItem }).template).addCell(new Text({ text: { path, targetType: "any", formatter } }));
	}
	onPriceLabels() { void printPrices(this, this.picker.rows().map((r) => r.ID)); }
	onScanList() {
		const rows = this.picker.rows(), ids = rows.map((r) => r.ID).join(","), title = this.text("promo.scanList");
		if (rows.length > 200) MessageToast.show(this.text("promo.scanList.limit")); // mehr passt nicht in die Adresse; dafür gibt es die Liste je Artikelgruppe
		else if (ids) preview(this, { title, fileName: title, mimeType: "application/pdf" }, `/api/v1/cash/scan-list?${new URLSearchParams({ ids, format: "pdf" }).toString()}`);
	}
	/** Vergibt den gewählten Artikeln ohne PLU die nächsten freien Nummern */
	async onPlu() {
		const productIds = this.picker.rows().map((r) => r.ID);
		if (!productIds.length || !(await this.confirm(this.text("sal.plu.confirm"), this.text("sal.plu.assign")))) return;
		await this.run(async () => {
			const { value } = await request<{ value: object[] }>("POST", "/api/v1/cash/plu", { productIds });
			MessageToast.show(this.text("sal.plu.done", [String(value.length)]));
			this.picker.clear();
			this.list.refresh();
		});
	}
	onBulk() {
		const items = this.picker.rows().map((r) => ({ id: r.ID, version: Number(/\d+/.exec(r["@odata.etag"])?.[0]) }));
		if (items.length) void bulkEdit(this, items).then((ok) => { if (!ok) return; this.picker.clear(); this.toast(); this.list.refresh(); });
	}
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("product", { id: this.rowId(event) }); }
	onCreate() { if (this.may("product.write")) void editProduct(this).then((id) => { if (id) this.router().navTo("product", { id }); }); }
	onExport() { void this.run(async () => { if (await ensureConfirmed()) URLHelper.redirect("/api/v1/exports/products"); }); }

	// ── CSV ──
	async onImport() {
		this.file = undefined;
		this.json("import").setData(empty());
		await this.openDialog("ProductImport");
		(this.byId("importFile") as FileUploader).clear();
	}
	private send(file: File, dryRun: boolean) {
		return request<Report>("POST", `/api/v1/imports/products?${new URLSearchParams({ dryRun: String(dryRun), fileName: file.name.slice(0, 200) }).toString()}`, file, { "Content-Type": "text/csv" });
	}
	/** Nach der Dateiwahl läuft sofort der Probelauf; geändert wird dabei nichts. */
	async onImportFile(event: FileUploader$ChangeEvent) {
		const file = (event.getParameter("files") as unknown as FileList | undefined)?.[0];
		this.file = file;
		this.json("import").setData(empty());
		if (!file) return;
		if (file.size > MAX_BYTES) { this.showError(new ApiError(413, "", this.text("import.tooLarge"))); return; }
		if (!(await this.run(async () => this.showReport(await this.send(file, true)), this.byId("productImport") as Dialog))) this.file = undefined;
	}
	private showReport(report: Report) {
		this.json("import").setData({
			...empty(), report, rows: report.rows.map((r) => ({ ...r, detail: r.messages.map((m) => (m.column ? `${m.column}: ${m.message}` : m.message)).join("\n") })), count: report.errors ? 0 : report.created + report.updated,
			summary: this.text("sal.import.summary", [report.total, report.created, report.updated, report.unchanged, report.errors].map(String)), unknown: report.unknownColumns.length ? this.text("import.unknownColumns", [report.unknownColumns.join(", ")]) : ""
		});
	}
	onImportOptions() { ((this.byId("importRows") as Table).getBinding("items") as ListBinding).filter(this.json("import").getProperty("/onlyProblems") ? [new Filter("status", FilterOperator.EQ, "error")] : []); }
	async onImportRun() {
		const { file } = this, dialog = this.byId("productImport") as Dialog;
		if (!file) return;
		let report: Report | undefined;
		if (!(await this.run(async () => { report = await this.send(file, false); }, dialog))) return;
		dialog.close();
		MessageToast.show(this.text("sal.import.done", [String(report!.created), String(report!.updated)]));
		this.list.refresh();
	}
}
