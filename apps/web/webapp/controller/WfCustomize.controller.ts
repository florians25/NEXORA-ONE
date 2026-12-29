import ManagedObject from "sap/ui/base/ManagedObject";
import HBox from "sap/m/HBox";
import MessageBox from "sap/m/MessageBox";
import MessageStrip from "sap/m/MessageStrip";
import Button from "sap/m/Button";
import ObjectStatus from "sap/m/ObjectStatus";
import type VBox from "sap/m/VBox";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type { FileUploader$ChangeEvent } from "sap/ui/unified/FileUploader";
import type FileUploader from "sap/ui/unified/FileUploader";
import { request } from "../service/Api";
import { enumOptions, etag, orNull, plain } from "../service/itsmTools";
import { download, Grid } from "../service/workflowTools";
import { openRecord } from "./RecordDialog";
import WfBase, { R } from "./WfBase";

interface CustomField { id: string; version: number; object: string; key: string; type: string; labelDe: string; labelEn: string; help: string; required: boolean; options: string[]; format: string | null; minValue: string | null; maxValue: string | null; maxLength: number | null; position: number; customerVisible: boolean; active: boolean; used: number }
interface Range { object: string; prefix: string; nextValue: string; free: string; locked: boolean; preview: string; version: string }
interface Imported { value: { object: string; key: string; label: string; action: string }[]; issues: { field: string; code: string }[] }
const TABS = ["fields", "numbers", "texts"], OBJECTS = ["ticket", "partner", "asset", "order", "item", "contract", "project"], TYPES = ["text", "area", "number", "boolean", "date", "select"];

/** Feldname der Schnittstelle zum Spaltennamen, unter dem die Bezeichnung steht */
const snake = (name: string) => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/**
 * Eigene Felder, Nummernkreise und Verweise auf die vorhandenen Textvorlagen.
 * @namespace nexora.web.controller
 */
export default class WfCustomize extends WfBase {
	private list: Grid;
	private numbers: Grid;
	private rows: CustomField[] = [];

	onInit() {
		this.setJson("m", { tab: "fields", object: "" });
		this.list = new Grid(this, "fieldsTable", { title: "wf.customFields", noData: "wf.noCustomFields", buttons: [this.button("addField", "wf.addField", () => void this.field())], columns: [{ label: "wf.fieldLabel" }, { label: "wf.object", width: "9rem" }, { label: "wf.type", width: "11rem" }, { label: "wf.visibleFor", width: "10rem" }, { label: "wf.used", width: "7rem", low: true }, { label: "actions", width: "7rem", end: true }] });
		(this.byId("fields-box") as VBox).addItem(this.list.table);
		this.numbers = new Grid(this, "numbersTable", { title: "wf.numbers", columns: [{ label: "wf.numberRange" }, { label: "wf.nextNumber", width: "12rem" }, { label: "wf.free", width: "9rem", low: true }, { label: "status", width: "12rem" }, { label: "actions", width: "5rem", end: true }] });
		(this.byId("numbers-box") as VBox).addItem(this.numbers.table);
		this.router().getRoute("wfCustomize")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const { tab } = event.getParameter("arguments") as { tab?: string };
			this.json("m").setProperty("/tab", TABS.includes(tab ?? "") ? tab : "fields");
			void this.load();
		});
	}
	onTab() { this.router().navTo("wfCustomize", { tab: this.json("m").getProperty("/tab") as string }, true); }
	private async load() {
		const tab = this.json("m").getProperty("/tab") as string;
		await this.run(async () => {
			if (tab === "fields") { this.rows = (await request<{ value: CustomField[] }>("GET", `${R}/custom-fields`)).value; this.onObject(); }
			if (tab === "numbers") this.showNumbers((await request<{ value: Range[] }>("GET", `${R}/number-ranges`)).value);
		});
	}

	// ── Eigene Felder ──
	onObject() {
		const object = this.json("m").getProperty("/object") as string;
		this.list.show(this.rows.filter((f) => !object || f.object === object).map((f) => ({
			cells: [f.labelDe, this.text(`wf.obj.${f.object}`), [this.text(`wf.fieldType.${f.type}`), f.required && this.text("wf.requiredShort")].filter(Boolean).join(", "), new ObjectStatus({ text: this.text(!f.active ? "userInactive" : f.customerVisible ? "wf.staffAndCustomer" : "wf.staffOnly"), state: f.active && f.customerVisible ? "Information" : "None" }), String(f.used),
				new HBox({ items: [this.iconButton("edit", "edit", () => void this.field(f)), this.iconButton("history", "wf.fieldHistory", () => void this.history(f))] })], sub: f.key
		})));
	}
	private async field(f?: CustomField) {
		const type = "${r>/type}";
		if (await openRecord(this, {
			title: f ? ManagedObject.escapeSettingsValue(f.labelDe) as string : this.text("wf.addField"), wide: true,
			data: { object: f?.object ?? ((this.json("m").getProperty("/object") as string) || "ticket"), type: f?.type ?? "text", key: f?.key ?? "", labelDe: f?.labelDe ?? "", labelEn: f?.labelEn ?? "", help: f?.help ?? "", optionText: (f?.options ?? []).join("\n"), format: f?.format ?? "", minValue: f?.minValue?.replace(".", ",") ?? "", maxValue: f?.maxValue?.replace(".", ",") ?? "", maxLength: f?.maxLength ?? "", position: String(f?.position ?? 10), required: f?.required ?? false, customerVisible: f?.customerVisible ?? false, active: f?.active ?? true },
			extra: [new MessageStrip({ type: "Information", showIcon: true, text: this.text(f ? "wf.fieldFixed" : "wf.fieldNew") })],
			fields: [
				...(f ? [] : [{ name: "object", group: "mc.g.where", label: "wf.object", type: "select" as const, options: enumOptions(this, "wf.obj.", OBJECTS) }, { name: "type", label: "wf.type", type: "select" as const, options: enumOptions(this, "wf.fieldType.", TYPES) }]),
				{ name: "labelDe", group: "mc.g.labels", label: "wf.labelDe", required: true, maxLength: 100 }, { name: "labelEn", label: "wf.labelEn", maxLength: 100 }, ...(f ? [] : [{ name: "key", label: "wf.key", required: true, maxLength: 40, hint: "wf.keyHint" }]), { name: "help", label: "wf.help", maxLength: 300 },
				{ name: "optionText", label: "wf.options", type: "area", hint: "wf.optionsHint", visible: `${type} === 'select'`, maxLength: 10000 }, { name: "format", label: "wf.format", type: "select", options: [{ key: "", text: this.text("wf.format.any") }, ...enumOptions(this, "wf.format.", ["email", "url", "phone", "digits"])], visible: `${type} === 'text'` },
				{ name: "minValue", label: "wf.min", type: "number", visible: `${type} === 'number'` }, { name: "maxValue", label: "wf.max", type: "number", visible: `${type} === 'number'` }, { name: "maxLength", label: "wf.maxLength", type: "number", visible: `${type} === 'text' || ${type} === 'area'` }, { name: "position", group: "mc.g.rules", label: "wf.position", type: "number" },
				{ name: "required", label: "wf.mandatory", type: "check", hint: "wf.mandatoryHint" }, { name: "customerVisible", label: "wf.visibleFor", type: "check", hint: "wf.customerVisible" }, { name: "active", label: "status", type: "check", hint: "userActive" }
			],
			save: (d) => {
				const decimal = (v: unknown) => orNull(String(v ?? "").trim().replace(",", ".")), kind = d.type as string;
				const body = {
					object: d.object, key: d.key, type: kind, labelDe: d.labelDe, labelEn: d.labelEn, help: d.help, required: d.required, options: kind === "select" ? String(d.optionText).split("\n").map((o) => o.trim()).filter(Boolean) : [], format: kind === "text" ? orNull(d.format) : null,
					minValue: kind === "number" ? decimal(d.minValue) : null, maxValue: kind === "number" ? decimal(d.maxValue) : null, maxLength: ["text", "area"].includes(kind) && d.maxLength ? Number(d.maxLength) : null, position: Number(d.position) || 0, customerVisible: d.customerVisible, active: d.active
				};
				return f ? request("PUT", `${R}/custom-fields/${f.id}`, body, etag(f.version)) : request("POST", `${R}/custom-fields`, body);
			}
		})) { this.toast(); await this.load(); }
	}
	private async history(f: CustomField) {
		await this.run(async () => {
			const { value } = await request<{ value: { number: number; definition: Record<string, unknown>; authorName: string; createdAt: string }[] }>("GET", `${R}/custom-fields/${f.id}/versions`), grid = new Grid(this, "fieldHistory", { title: "wf.versions", columns: [{ label: "wf.version", width: "11rem" }, { label: "wf.changes" }, { label: "wf.publishedAt", width: "11rem" }] });
			const show = (v: unknown) => (Array.isArray(v) ? v.join(", ") : typeof v === "boolean" ? this.text(v ? "wf.yes" : "wf.no") : v === null || v === "" ? "–" : String(v as string));
			grid.show(value.map((v, i) => {
				const before = value[i + 1]?.definition;
				return { cells: [`${this.text("wf.version")} ${v.number}`, before ? Object.keys(v.definition).filter((k) => JSON.stringify(v.definition[k]) !== JSON.stringify(before[k])).map((k) => `${this.text(`col.${k}`)}: ${show(before[k])} → ${show(v.definition[k])}`).join("\n") : this.text("wf.created"), this.formatter.dateTime(v.createdAt)], sub: v.authorName };
			}));
			this.show(f.labelDe, [grid.table]);
		});
	}
	onExport() { void this.run(async () => download("eigene-felder.json", JSON.stringify(await request<object>("GET", `${R}/custom-fields/export`), null, 2))); }
	onWrongType() { MessageBox.error(this.text("wf.importWrong")); }
	async onImport(event: FileUploader$ChangeEvent) {
		const file = (event.getParameter("files") as File[] | undefined)?.[0];
		(event.getSource() as FileUploader).clear();
		if (!file) return;
		let data: object;
		try { data = JSON.parse(await file.text()) as object; } catch { this.onWrongType(); return; }
		await this.run(async () => {
			const r = await request<Imported>("POST", `${R}/custom-fields/import`, { ...data, dryRun: true }), changes = r.value.filter((x) => ["create", "update"].includes(x.action)).length, grid = new Grid(this, "importResult", { title: "wf.preview", columns: [{ label: "wf.fieldLabel" }, { label: "wf.object", width: "9rem" }, { label: "wf.outcome", width: "12rem" }] });
			grid.show(r.value.map((x, i) => {
				const issues = r.issues.filter((e) => e.field.startsWith(`fields/${i}/`));
				return { cells: [x.label, this.text(`wf.obj.${x.object}`), new ObjectStatus({ text: issues.length ? issues.map((e) => `${this.text(`col.${snake(e.field.split("/")[2])}`)}: ${this.text(`wf.importIssue.${e.code}`)}`).join(", ") : this.text(`wf.import.${x.action}`), state: x.action === "error" ? "Error" : x.action === "unchanged" ? "None" : "Success" })], sub: x.key };
			}));
			const dialog = this.show(this.text("wf.import"), [plain(this.text(r.issues.length ? "wf.importBlocked" : "wf.importReady", [String(changes)])), grid.table], [new Button({ text: this.text("wf.importNow"), type: "Emphasized", enabled: !r.issues.length && changes > 0, press: () => void this.run(async () => { await request("POST", `${R}/custom-fields/import`, { ...data, dryRun: false }); dialog.close(); this.toast(); await this.load(); }, dialog) })]);
		});
	}

	// ── Nummernkreise ──
	private showNumbers(rows: Range[]) {
		this.numbers.show(rows.map((n) => ({ cells: [this.text(`wf.range.${n.object}`), n.preview, n.free, new ObjectStatus({ text: this.text(n.locked ? "wf.locked" : "wf.editable"), icon: n.locked ? "sap-icon://locked" : "" }), n.locked ? "" : this.iconButton("edit", "edit", () => void this.number(n))] })));
	}
	private async number(n: Range) {
		if (await openRecord(this, {
			title: this.text(`wf.range.${n.object}`), data: { prefix: n.prefix, nextValue: n.nextValue }, extra: [new MessageStrip({ type: "Warning", showIcon: true, text: this.text("wf.numberWarning") })],
			fields: [{ name: "prefix", label: "wf.prefix", maxLength: 10 }, { name: "nextValue", label: "wf.nextNumber", required: true, maxLength: 15 }],
			save: (d) => request("PUT", `${R}/number-ranges/${n.object}`, { prefix: String(d.prefix).trim(), nextValue: String(d.nextValue).trim() }, { "If-Match": `W/"${n.version}"` })
		})) { this.toast(); await this.load(); }
	}
	onMailTexts() { this.router().navTo("communication", { tab: "templates" }); }
	onCompany() { this.router().navTo("tenant"); }
}
