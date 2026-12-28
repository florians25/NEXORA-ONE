import type { FileUploader$ChangeEvent } from "sap/ui/unified/FileUploader";
import type FileUploader from "sap/ui/unified/FileUploader";
import MessageToast from "sap/m/MessageToast";
import type Control from "sap/ui/core/Control";
import { ApiError, request } from "../service/Api";
import FinanceBase, { type List } from "./FinanceBase";

const U = "/api/v1/imports", MAX_BYTES = 2 * 1024 * 1024;
const KINDS = [["open_items", "open-items", "finance.write"], ["contracts", "contracts", "contract.write"], ["balances", "contract-balances", "billing.run"], ["quotes", "quotes", "sales.write"], ["sales_orders", "sales-orders", "sales.write"], ["tickets", "tickets", "ticket.write"], ["stock", "stock", "stock.write"]] as const;
interface Row { line: number; status: string; number: string; name: string; messages: { column: string; message: string }[]; hints: string[] }
interface Report { total: number; created: number; errors: number; unknownColumns: string[]; totals: Record<string, string | number>; rows: Row[] }
interface Run { id: string; kind: string; fileName: string; created: number; createdBy: string; createdAt: string; withdrawnAt: string | null; withdrawnReason: string }
interface Origin { line: number; label: string; name: string; created: string; open: string | null; partnerId: string | null; productId: string | null; contractId: string | null; ciId: string | null; salesDocumentId: string | null; salesKind: string | null; ticketId: string | null }
const empty = () => ({ report: null as Report | null, rows: [] as object[], summary: "", unknown: "", totals: "" });

/**
 * Übernahme aus einem Altsystem: Art wählen, Datei prüfen, übernehmen; Verlauf mit Rücknahme.
 * @namespace nexora.web.controller
 */
export default class Takeover extends FinanceBase {
	private file: File | undefined;

	onInit() {
		const kinds = KINDS.filter(([, , right]) => this.may(right)).map(([key]) => ({ key, text: this.text(`tko.kind.${key}`) }));
		this.setJson("t", { ...empty(), kinds, kind: kinds[0]?.key ?? "", about: "", activate: false, history: [], busy: false });
		this.onRoute("takeover", (_a, q) => {
			this.json("t").setProperty("/kind", kinds.some((k) => k.key === q.kind) ? q.kind : kinds[0]?.key ?? "");
			this.reset();
			void this.loadHistory();
		});
	}
	private kind() { return this.json("t").getProperty("/kind") as string; }
	private url() { return `${U}/${KINDS.find(([key]) => key === this.kind())![1]}`; }
	private reset() {
		this.file = undefined;
		(this.byId("file") as FileUploader).clear();
		this.patch(this.json("t"), { ...empty(), activate: false, about: this.kind() ? this.text(`tko.about.${this.kind()}`) : "" });
	}
	onKind() { this.router().navTo("takeover", { "?query": { kind: this.kind() } }, true); }
	onPartners() { this.router().navTo("partners"); }
	onProducts() { this.router().navTo("products"); }
	onTemplate() { void this.openFile(`${this.url()}/template`); }

	private async loadHistory() {
		await this.run(async () => {
			const { value } = await request<List<Run>>("GET", U);
			this.json("t").setProperty("/history", value.map((r) => {
				const kind = KINDS.find(([key]) => key === r.kind);
				return { ...r, kindText: this.text(`tko.kind.${r.kind}`), canOpen: r.kind !== "products", canWithdraw: !!kind && this.may(kind[2]) && !r.withdrawnAt };
			}));
		});
	}

	// ── Prüfen und übernehmen ──
	private send(file: File, dryRun: boolean) {
		const query = new URLSearchParams({ dryRun: String(dryRun), fileName: file.name.slice(0, 200), ...(this.kind() === "contracts" ? { activate: String(!!this.json("t").getProperty("/activate")) } : {}) });
		return request<Report>("POST", `${this.url()}?${query.toString()}`, file, { "Content-Type": /\.json$/i.test(file.name) ? "application/json" : "text/csv" });
	}
	/** Nach der Dateiwahl läuft sofort der Probelauf; geändert wird dabei nichts. */
	onFile(event: FileUploader$ChangeEvent) {
		const file = (event.getParameter("files") as unknown as FileList | undefined)?.[0];
		this.file = file;
		void this.check();
	}
	onRecheck() { void this.check(); }
	private async check() {
		const { file } = this, model = this.json("t");
		this.patch(model, empty());
		if (!file) return;
		if (file.size > MAX_BYTES) { this.showError(new ApiError(413, "", this.text("import.tooLarge"))); return; }
		model.setProperty("/busy", true);
		await this.run(async () => {
			const report = await this.send(file, true);
			if (this.file === file) this.show(report);
		});
		model.setProperty("/busy", false);
	}
	private show(report: Report) {
		const money = ["receivable", "payable", "monthly", "value", "net", "credit"], totals = Object.entries(report.totals).map(([key, v]) => this.text(`tko.total.${key}`, [money.includes(key) ? this.ff.money(String(v)) : String(v).replace(".", ",")]));
		this.patch(this.json("t"), {
			// Nur Zeilen mit Hinweis: Was in Ordnung ist, steht in der Zusammenfassung
			report, rows: report.rows.filter((r) => r.messages.length || r.hints.length).map((r) => ({ ...r, detail: [...r.messages.map((m) => (m.column ? `${m.column}: ${m.message}` : m.message)), ...r.hints].join("\n") })),
			summary: report.errors ? this.text("tko.bad", [String(report.errors), String(report.total)]) : this.text("tko.ok", [String(report.total)]),
			unknown: report.unknownColumns.length ? this.text("import.unknownColumns", [report.unknownColumns.join(", ")]) : "",
			totals: report.errors ? "" : `${this.text("tko.compare")} ${totals.join(" · ")}`
		});
	}
	async onRun() {
		const { file } = this;
		if (!file) return;
		let report: Report | undefined;
		this.json("t").setProperty("/busy", true);
		const ok = await this.run(async () => { report = await this.send(file, false); });
		this.json("t").setProperty("/busy", false);
		if (!ok) return;
		MessageToast.show(this.text("tko.done", [String(report!.created)]));
		this.reset();
		await this.loadHistory();
	}

	// ── Verlauf ──
	async onDetails(event: { getSource(): Control }) {
		const run = this.row<Run & { kindText: string }>(event, "t");
		await this.run(async () => {
			const { rows } = await request<{ rows: Origin[] }>("GET", `${U}/${run.id}`);
			this.setJson("x", { title: `${run.kindText} · ${run.fileName}`, rows: rows.map((r) => ({ ...r, label: r.label || r.name, name: r.label ? r.name : "", target: r.created || (r.open === null ? r.name : this.text("tko.kind.open_items")) })) });
			await this.openDialog("TakeoverRows");
		});
	}
	onTarget(event: { getSource(): Control }) {
		const r = this.row<Origin>(event, "x");
		if (r.salesDocumentId) this.router().navTo(r.salesKind === "order" ? "salesOrder" : "quote", { id: r.salesDocumentId });
		else if (r.ticketId) this.router().navTo("ticket", { id: r.ticketId });
		else if (r.contractId) this.router().navTo("contract", { id: r.contractId });
		else if (r.ciId) this.router().navTo("asset", { id: r.ciId });
		else if (r.productId) this.router().navTo("stockProduct", { id: r.productId });
		else if (r.open !== null) this.router().navTo("finPartner", { id: r.partnerId! });
		else this.router().navTo("partner", { id: r.partnerId! });
	}
	onWithdraw(event: { getSource(): Control }) {
		const run = this.row<Run>(event, "t");
		void this.ask({
			title: this.text("tko.withdraw"), saveText: this.text("tko.withdraw"), data: { hint: this.text("tko.withdrawHint"), reason: "" },
			fields: [{ name: "hint", label: "fin.important", type: "strip" }, { name: "reason", label: "fin.reason", type: "area", required: true, maxLength: 500 }], save: (v) => request("POST", `${U}/${run.id}/withdraw`, { reason: v.reason as string })
		}).then((ok) => { if (ok) { this.toast(); void this.loadHistory(); } });
	}
}
