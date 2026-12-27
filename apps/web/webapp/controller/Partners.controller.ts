import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type Dialog from "sap/m/Dialog";
import type Table from "sap/m/Table";
import type ListBinding from "sap/ui/model/ListBinding";
import MessageToast from "sap/m/MessageToast";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import { URLHelper } from "sap/m/library";
import type { FileUploader$ChangeEvent } from "sap/ui/unified/FileUploader";
import type FileUploader from "sap/ui/unified/FileUploader";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import { request } from "../service/Api";
import { customFields } from "../service/customFilter";
import ListSupport from "../service/ListSupport";
import BaseController from "./BaseController";
import { ensureConfirmed } from "nexora/ui/service/stepUp";

const VIEWS: Record<string, string> = { customers: "IsCustomer", suppliers: "IsSupplier", prospects: "IsProspect" };
const emptyForm = () => ({
	Kind: "company", Name: "", FirstName: "", LastName: "", IsCustomer: true, IsSupplier: false, IsProspect: false, Email: "", Phone: "", VatID: "",
	Street: "", PostalCode: "", City: "", Country: "DE", FederalState: "", duplicates: [] as { id: string; name: string; number: string }[]
});

const MAX_IMPORT_BYTES = 2 * 1024 * 1024;
interface ImportRow {
	line: number; status: "ok" | "error" | "duplicate"; name: string;
	messages: { column: string; message: string }[];
	match?: { number: string | null; name: string; line: number | null };
}
interface ImportReport { created: number; duplicates: number; errors: number; total: number; unknownColumns: string[]; rows: ImportRow[] }
const emptyImport = () => ({ report: null as ImportReport | null, rows: [] as (ImportRow & { detail: string })[], includeDuplicates: false, onlyProblems: false, count: 0, summary: "", unknown: "" });

/**
 * @namespace nexora.web.controller
 */
export default class Partners extends BaseController {
	private list: ListSupport;

	onInit() {
		this.setJson("create", emptyForm());
		this.setJson("import", emptyImport());
		const options = (prefix: string, keys: string[]) => keys.map((key) => ({ key, text: this.text(prefix + key) }));
		this.list = new ListSupport(this, {
			list: "partners", route: "partners", bar: "bar", table: "table", toolbar: "toolbar",
			fields: [
				{ key: "q", label: "search", kind: "search" },
				{ key: "view", label: "role", kind: "select", initial: "all", options: options("view.", ["all", "customers", "prospects", "suppliers"]), filter: ([v]) => (VIEWS[v] ? new Filter(VIEWS[v], FilterOperator.EQ, true) : undefined) },
				{ key: "status", label: "status", kind: "select", initial: "open", options: options("status.", ["open", "active", "blocked", "archived", "all"]), filter: ([v]) => (v === "all" ? undefined : new Filter("Status", v === "open" ? FilterOperator.NE : FilterOperator.EQ, v === "open" ? "archived" : v)) },
				{ key: "kind", label: "ls.kind", kind: "select", initial: "all", path: "Kind", options: [{ key: "all", text: this.text("view.all") }, { key: "company", text: this.text("ls.kindCompany") }, { key: "person", text: this.text("ls.kindPerson") }] },
				...(this.session().permissions.includes("partner.internal") ? [{ key: "walkIn", label: "fd.walkIn", kind: "check" as const, filter: ([v]: string[]) => (v === "1" ? new Filter("WalkIn", FilterOperator.EQ, true) : undefined) }] : []),
				...customFields(this, "partner")
			],
			sorts: [{ key: "Name", label: "sort.Name" }, { key: "Number", label: "sort.Number" }, { key: "UpdatedAt", label: "sort.UpdatedAt", desc: true }, { key: "CreatedAt", label: "sort.CreatedAt", desc: true }],
			groups: [{ key: "status", label: "status", path: "Status", text: (r) => this.formatter.status.call(this, r.getProperty("Status") as string) }]
		});
	}
	onDataReceived(event: ODataListBinding$DataReceivedEvent) {
		const error = event.getParameter("error");
		if (error) this.showError(error);
		this.updateCount();
	}
	updateCount() { this.list.updateCount(); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("partner", { id: event.getSource().getBindingContext()!.getProperty("ID") as string }); }

	onDuplicates() { this.router().navTo("partnerDuplicates"); }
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
			this.list.refresh();
			this.router().navTo("partner", { id });
		}
	}

	private importFile: File | undefined;

	onExport() { void this.run(async () => { if (await ensureConfirmed()) URLHelper.redirect("/api/v1/exports/partners"); }); }

	async onImport() {
		this.importFile = undefined;
		this.json("import").setData(emptyImport());
		await this.openDialog("PartnerImport");
		(this.byId("importFile") as FileUploader).clear();
	}

	/** Nach der Dateiwahl läuft sofort der Probelauf; geändert wird dabei nichts. */
	async onImportFile(event: FileUploader$ChangeEvent) {
		const file = (event.getParameter("files") as unknown as FileList | undefined)?.[0];
		this.importFile = file;
		this.json("import").setData(emptyImport());
		if (!file) return;
		if (file.size > MAX_IMPORT_BYTES) return this.showError({ status: 413, message: this.text("import.tooLarge") });
		const dialog = this.byId("partnerImport") as Dialog;
		if (!await this.run(async () => this.showReport(await this.send(file, true, false)), dialog)) this.importFile = undefined;
	}

	private send(file: File, dryRun: boolean, includeDuplicates: boolean) {
		const query = new URLSearchParams({ dryRun: String(dryRun), includeDuplicates: String(includeDuplicates), fileName: file.name.slice(0, 200) });
		return request<ImportReport>("POST", `/api/v1/imports/partners?${query.toString()}`, file, { "Content-Type": "text/csv" });
	}

	private showReport(report: ImportReport) {
		const rows = report.rows.map((row) => {
			const match = row.match;
			const hint = !match ? [] : [match.line ? this.text("import.sameAsLine", [String(match.line)]) : this.text("import.sameAsPartner", [match.number ?? "", match.name])];
			return { ...row, detail: [...hint, ...row.messages.map((m) => (m.column ? `${m.column}: ${m.message}` : m.message))].join("\n") };
		});
		const problems = report.rows.filter((r) => r.status !== "ok").length;
		this.json("import").setData({
			...emptyImport(), report, rows,
			summary: this.text("import.summary", [report.total, report.total - problems, report.duplicates, report.rows.filter((r) => r.status === "error").length].map(String)),
			unknown: report.unknownColumns.length ? this.text("import.unknownColumns", [report.unknownColumns.join(", ")]) : ""
		});
		this.onImportOptions();
	}

	/** Anzahl für den Knopf; 0 sperrt ihn, weil ein Fehler den ganzen Lauf verwirft. */
	onImportOptions() {
		const model = this.json("import");
		const { report, includeDuplicates, onlyProblems } = model.getData() as ReturnType<typeof emptyImport>;
		if (!report) return;
		const selected = report.rows.filter((r) => r.status !== "duplicate" || includeDuplicates);
		model.setProperty("/count", selected.some((r) => r.messages.length) ? 0 : selected.length);
		const binding = (this.byId("importRows") as Table).getBinding("items") as ListBinding;
		binding.filter(onlyProblems ? [new Filter("status", FilterOperator.NE, "ok")] : []);
	}

	async onImportRun() {
		const file = this.importFile;
		if (!file) return;
		const { includeDuplicates } = this.json("import").getData() as ReturnType<typeof emptyImport>;
		const dialog = this.byId("partnerImport") as Dialog;
		let created = 0;
		if (await this.run(async () => { created = (await this.send(file, false, includeDuplicates)).created; }, dialog)) {
			dialog.close();
			MessageToast.show(this.text("import.done", [String(created)]));
			this.list.refresh();
		}
	}
}
