import type Dialog from "sap/m/Dialog";
import MessageToast from "sap/m/MessageToast";
import type { FileUploader$ChangeEvent } from "sap/ui/unified/FileUploader";
import type Table from "sap/m/Table";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import type ListBinding from "sap/ui/model/ListBinding";
import type FileUploader from "sap/ui/unified/FileUploader";
import Fragment from "sap/ui/core/Fragment";
import JSONModel from "sap/ui/model/json/JSONModel";
import { request } from "../service/Api";
import type BaseController from "./BaseController";

const MAX_BYTES = 2 * 1024 * 1024;
interface Row { line: number; status: "ok" | "error" | "duplicate"; name: string; messages: { column: string; message: string }[]; match?: { number: string | null; name: string; line: number | null } }
interface Report { created: number; duplicates: number; errors: number; total: number; unknownColumns: string[]; rows: Row[] }
const empty = () => ({ report: null as Report | null, rows: [] as (Row & { detail: string })[], includeDuplicates: false, onlyProblems: false, count: 0, summary: "", unknown: "" });

/** Geräteimport aus CSV: erst Probelauf mit Dublettenprüfung, dann Übernahme. */
export default class AssetImport {
	private readonly owner: BaseController;
	private readonly done: () => void;
	private readonly model = new JSONModel(empty());
	private dialog: Promise<Dialog> | undefined;
	private file: File | undefined;

	constructor(owner: BaseController, done: () => void) { this.owner = owner; this.done = done; }

	async open() {
		this.file = undefined;
		this.model.setData(empty());
		this.dialog ??= Fragment.load({ id: this.owner.getView()!.getId(), name: "nexora.web.fragment.AssetImport", controller: this }).then((d) => {
			(d as Dialog).setModel(this.model, "itemImport");
			this.owner.getView()!.addDependent(d as Dialog);
			return d as Dialog;
		});
		(this.owner.byId("itemImportFile") as FileUploader | undefined)?.clear();
		(await this.dialog).open();
	}
	async onClose() { (await this.dialog)?.close(); }
	private send(dryRun: boolean, includeDuplicates: boolean) {
		const query = new URLSearchParams({ dryRun: String(dryRun), includeDuplicates: String(includeDuplicates), fileName: this.file!.name.slice(0, 200) });
		return request<Report>("POST", `/api/v1/imports/items?${query.toString()}`, this.file, { "Content-Type": "text/csv" });
	}
	async onFile(event: FileUploader$ChangeEvent) {
		this.file = (event.getParameter("files") as unknown as File[] | undefined)?.[0];
		this.model.setData(empty());
		if (!this.file) return;
		if (this.file.size > MAX_BYTES) { this.owner.showError(new Error(this.owner.text("import.tooLarge"))); return; }
		await this.owner.run(async () => this.show(await this.send(true, false)));
	}
	private show(report: Report) {
		const t = (key: string, args?: string[]) => this.owner.text(key, args), failed = report.rows.filter((r) => r.status === "error").length, problems = report.rows.filter((r) => r.status !== "ok").length;
		this.model.setData({
			...empty(), report,
			rows: report.rows.map((row) => ({ ...row, detail: [...(!row.match ? [] : [row.match.line ? t("import.sameAsLine", [String(row.match.line)]) : t("import.sameAsPartner", [row.match.number ?? "", row.match.name])]), ...row.messages.map((m) => (m.column ? `${m.column}: ${m.message}` : m.message))].join("\n") })),
			summary: t("import.summary", [report.total, report.total - problems, report.duplicates, failed].map(String)), unknown: report.unknownColumns.length ? t("import.unknownColumns", [report.unknownColumns.join(", ")]) : ""
		});
		this.onOptions();
	}
	onOptions() {
		const { report, includeDuplicates, onlyProblems } = this.model.getData() as ReturnType<typeof empty>;
		if (!report) return;
		// Ein Fehler verwirft den ganzen Lauf, deshalb sperrt 0 den Knopf
		const selected = report.rows.filter((r) => r.status !== "duplicate" || includeDuplicates);
		this.model.setProperty("/count", selected.some((r) => r.messages.length) ? 0 : selected.length);
		((this.owner.byId("itemImportRows") as Table).getBinding("items") as ListBinding).filter(onlyProblems ? [new Filter("status", FilterOperator.NE, "ok")] : []);
	}
	async onRun() {
		const { includeDuplicates } = this.model.getData() as { includeDuplicates: boolean };
		await this.owner.run(async () => {
			const report = await this.send(false, includeDuplicates);
			await this.onClose();
			MessageToast.show(this.owner.text("itm.import.done", [String(report.created)]));
			this.done();
		});
	}
}
