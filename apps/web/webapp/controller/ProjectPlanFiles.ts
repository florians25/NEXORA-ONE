import type { Button$PressEvent } from "sap/m/Button";
import type Dialog from "sap/m/Dialog";
import MessageToast from "sap/m/MessageToast";
import type FileUploader from "sap/ui/unified/FileUploader";
import type { FileUploader$ChangeEvent } from "sap/ui/unified/FileUploader";
import type { Baseline, ComparedItem, Comparison } from "../model/projectTypes";
import { ApiError, request } from "../service/Api";
import { berlinDay } from "../service/dates";
import ProjectBase, { R } from "./ProjectBase";
import { openRecord } from "./RecordDialog";

interface ImportRow { line: number; no: string; kind: string; name: string; status: string; messages: { column: string; message: string }[] }
interface ImportReport { total: number; created: number; errors: number; unknownColumns: string[]; importedAt: string | null; rows: ImportRow[] }
const MAX_BYTES = 2 * 1024 * 1024, EMPTY = { report: null, rows: [], count: 0, summary: "", hint: "" };

/**
 * Planstände festhalten und vergleichen, Plan als Tabelle ausgeben und einlesen.
 * @namespace nexora.web.controller
 */
export default abstract class ProjectPlanFiles extends ProjectBase {
	protected projectId = "";
	private file: File | undefined;
	/** Gewählter Planstand; gilt nur für das geöffnete Projekt */
	private compared = { project: "", baseline: "" };

	protected abstract load(): Promise<void>;

	/** Lädt die Planstände und, wenn einer gewählt ist, die Abweichungen dazu. */
	protected async loadComparison(id: string): Promise<{ baselines: { key: string; text: string }[]; compare: string; changes: Map<string, ComparedItem>; compareText: string }> {
		if (this.compared.project !== id) this.compared = { project: id, baseline: "" };
		const { baseline } = this.compared, base = `${R}/projects/${id}/baselines`;
		const [list, seen] = await Promise.all([request<{ value: Baseline[] }>("GET", base), baseline ? request<Comparison>("GET", `${base}/${baseline}/comparison`) : undefined]);
		const removed = seen?.items.filter((i) => i.change === "removed").map((i) => i.name) ?? [];
		return {
			compare: baseline, changes: new Map(seen?.items.map((i) => [i.id, i])),
			baselines: [{ key: "", text: this.text("prj.base.none") }, ...list.value.map((b) => ({ key: b.id, text: `${b.name}, ${this.pf.day(berlinDay(0, b.createdAt))}` }))],
			compareText: seen ? [this.shift(seen.days), this.text("prj.base.counts", [seen.moved, seen.added, seen.removed].map(String)), removed.length ? this.text("prj.base.removed", [removed.join(", ")]) : ""].filter(Boolean).join(" ") : ""
		};
	}
	private shift(days: number | null) { return days === null ? "" : days === 0 ? this.text("prj.base.endSame") : this.text(days > 0 ? "prj.base.endLater" : "prj.base.endEarlier", [String(Math.abs(days))]); }
	/** Abweichung eines Vorgangs in Worten */
	protected difference(x: ComparedItem | undefined): string {
		if (!x) return "";
		if (x.change !== "moved") return this.text(`prj.base.${x.change}`);
		return x.days ? this.text(x.days > 0 ? "prj.base.later" : "prj.base.earlier", [String(Math.abs(x.days))]) : this.text("prj.base.changed");
	}
	onCompare() { this.compared.baseline = this.json("l").getProperty("/compare") as string; void this.load(); }

	onPlanMore(event: Button$PressEvent) {
		const p = this.json("p").getData() as { mayWrite: boolean; template: boolean }, any = (this.json("l").getProperty("/rows") as unknown[]).length > 0;
		this.openMenu(event.getSource(), [
			...(p.mayWrite && !p.template && any ? [[this.text("prj.base.save"), () => void this.saveBaseline()] as [string, () => void]] : []),
			...(any ? [[this.text("prj.file.export"), () => { window.open(`${R}/projects/${this.projectId}/plan.csv`, "_blank", "noopener"); }] as [string, () => void]] : []),
			...(p.mayWrite ? [[this.text("prj.file.import"), () => void this.openImport()] as [string, () => void]] : [])
		]);
	}
	private async saveBaseline() {
		if (await openRecord(this, {
			title: this.text("prj.base.save"), data: { name: this.text("prj.base.default", [this.pf.day(berlinDay())]) },
			fields: [{ name: "name", label: "name", required: true, maxLength: 100, hint: "prj.base.hint" }],
			save: (v) => request("POST", `${R}/projects/${this.projectId}/baselines`, { name: v.name })
		})) { MessageToast.show(this.text("prj.base.saved")); await this.load(); }
	}

	// ── Einlesen: nach der Dateiwahl läuft sofort der Probelauf, geändert wird dabei nichts ──
	private async openImport() {
		this.file = undefined;
		this.setJson("import", { ...EMPTY });
		await this.openDialog("ProjectImport");
		(this.byId("planFile") as FileUploader).clear();
	}
	private send(file: File, dryRun: boolean) {
		return request<ImportReport>("POST", `${R}/projects/${this.projectId}/plan-import?${new URLSearchParams({ dryRun: String(dryRun), fileName: file.name.slice(0, 200) }).toString()}`, file, { "Content-Type": "text/csv" });
	}
	async onPlanFile(event: FileUploader$ChangeEvent) {
		const file = (event.getParameter("files") as unknown as FileList | undefined)?.[0];
		this.file = file;
		this.json("import").setData({ ...EMPTY });
		if (!file) return;
		if (file.size > MAX_BYTES) { this.showError(new ApiError(413, "", this.text("import.tooLarge"))); return; }
		if (!(await this.run(async () => this.showReport(await this.send(file, true)), this.byId("projectImport") as Dialog))) this.file = undefined;
	}
	private showReport(r: ImportReport) {
		this.json("import").setData({
			report: r, count: r.errors ? 0 : r.created, summary: r.errors ? this.text("prj.file.errors", [String(r.errors), String(r.total)]) : this.text("prj.file.ready", [String(r.total)]),
			hint: [r.unknownColumns.length ? this.text("import.unknownColumns", [r.unknownColumns.join(", ")]) : "", r.importedAt ? this.text("prj.file.again", [this.formatter.dateTime(r.importedAt)]) : ""].filter(Boolean).join("\n"),
			// Bei Fehlern stehen nur die betroffenen Zeilen da
			rows: r.rows.filter((x) => !r.errors || x.status === "error").map((x) => ({ ...x, kindText: this.text(`prj.kind.${x.kind}`), detail: x.messages.map((m) => (m.column ? `${m.column}: ${m.message}` : m.message)).join("\n") }))
		});
	}
	async onPlanImportRun() {
		const { file } = this, dialog = this.byId("projectImport") as Dialog;
		if (!file || !(await this.run(() => this.send(file, false), dialog))) return;
		dialog.close();
		MessageToast.show(this.text("prj.file.done"));
		await this.load();
	}
}
