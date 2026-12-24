import Column from "sap/m/Column";
import ColumnListItem from "sap/m/ColumnListItem";
import ObjectIdentifier from "sap/m/ObjectIdentifier";
import OverflowToolbar from "sap/m/OverflowToolbar";
import Table from "sap/m/Table";
import Text from "sap/m/Text";
import Title from "sap/m/Title";
import ToolbarSpacer from "sap/m/ToolbarSpacer";
import HBox from "sap/m/HBox";
import type Control from "sap/ui/core/Control";
import type BaseController from "../controller/BaseController";
import type { Option } from "../controller/RecordDialog";
import type { GraphStep } from "../control/WorkflowGraph";
import formatter from "../model/formatter";
import { plain } from "./itsmTools";

// Abbild der Ablaufdefinition in der Oberfläche. Regeln und Rechte prüft ausschließlich der Server.
export type Expr = { all: Expr[] } | { any: Expr[] } | { field: string; op: string; value?: string | string[] };
export interface Step { id: string; kind: string; name?: string; config: Record<string, unknown>; when?: Expr | null; then?: Step[]; else?: Step[] }
export interface Trigger { kind: string; event?: string; every?: string; time?: string; day?: number; repeat?: string }
export interface Definition { object: string; trigger: Trigger; condition: Expr | null; steps: Step[] }
export interface CatalogField { key: string; label: string; type: string; internal: boolean; ref: string | null; options: Option[] }
export interface CatalogObject { key: string; label: string; route: string; events: { key: string; label: string }[]; actions: { kind: string; allowed: boolean }[]; fields: CatalogField[] }
export interface Catalog { objects: CatalogObject[]; operators: Record<string, string[]>; templates: { key: string; name: string; description: string; object: string }[]; lists: Record<string, Option[]> }
export interface Issue { step: string; field: string; code: string; level: "error" | "warning"; message: string; detail?: string }

const NO_VALUE = ["empty", "filled", "yes", "no", "past", "future"];
export const needsValue = (op: string) => !NO_VALUE.includes(op);
export const isMany = (op: string) => ["in", "not_in", "has", "has_not"].includes(op);

export interface GridColumn { label: string; width?: string; low?: boolean; end?: boolean }
export interface GridRow { cells: (string | Control)[]; sub?: string; press?: () => void; data?: unknown }
/** Tabelle für einfache Listen aus JSON-Daten. Die erste Zelle ist die Bezeichnung mit Unterzeile. */
export class Grid {
	readonly table: Table;
	private readonly title: Title;
	private readonly heading: string;
	private rows: GridRow[] = [];
	constructor(owner: BaseController, id: string, options: { title: string; columns: GridColumn[]; buttons?: Control[]; noData?: string; onSelect?: (rows: unknown[]) => void }) {
		this.heading = owner.text(options.title);
		this.title = new Title(owner.createId(`${id}Title`), { text: this.heading, level: "H2" });
		this.table = new Table(owner.createId(id), {
			...(options.onSelect ? { mode: "MultiSelect", selectionChange: () => options.onSelect!(this.selected()) } : {}),
			autoPopinMode: true, growing: true, growingThreshold: 50, noDataText: owner.text(options.noData ?? "wf.none"), ariaLabelledBy: [this.title],
			headerToolbar: new OverflowToolbar({ content: [this.title, new ToolbarSpacer(), ...(options.buttons ?? [])] }),
			// Kopf der letzten Spalte in einer Box, sonst benennt UI5 Schaltflächen in den Zellen nach dem Kopf
			columns: options.columns.map((c, i) => new Column({ importance: i === 0 || c.end ? "High" : c.low ? "Low" : "Medium", width: c.width ?? "", hAlign: c.end ? "End" : "Begin", header: c.end ? new HBox({ items: [new Text({ text: owner.text(c.label) })] }) : new Text({ text: owner.text(c.label) }) }))
		});
	}
	selected() { return this.table.getSelectedItems().map((i) => this.rows[this.table.indexOfItem(i)]!.data); }
	show(rows: GridRow[]) {
		this.rows = rows;
		this.table.destroyItems();
		for (const row of rows) this.table.addItem(new ColumnListItem({
			vAlign: "Middle", type: row.press ? "Navigation" : "Inactive", ...(row.press ? { press: row.press } : {}),
			cells: row.cells.map((cell, i) => (typeof cell !== "string" ? cell : i === 0 ? new ObjectIdentifier().setTitle(cell).setText(row.sub ?? "") : plain(cell || "–")))
		}));
		this.title.setText(`${this.heading} (${rows.length})`);
	}
}

// ── Baum der Schritte ──
export interface Place { step: Step; depth: number; list: Step[]; index: number; parent: Step | null; branch: "then" | "else" | null }
export function* places(steps: Step[], depth = 0, parent: Step | null = null, branch: Place["branch"] = null): Generator<Place> {
	for (const [index, step] of steps.entries()) {
		yield { step, depth, list: steps, index, parent, branch };
		yield* places(step.then ?? [], depth + 1, step, "then");
		yield* places(step.else ?? [], depth + 1, step, "else");
	}
}
export const branches = (kind: string) => kind === "branch" || kind === "approval";
export function newId(d: Definition): string {
	const used = new Set([...places(d.steps)].map((p) => p.step.id));
	let n = used.size + 1;
	while (used.has(`s${n}`)) n++;
	return `s${n}`;
}

// ── Klartext ──
export class Describe {
	private readonly owner: BaseController;
	private readonly catalog: Catalog;
	private readonly object: CatalogObject | undefined;
	constructor(owner: BaseController, catalog: Catalog, object: string) { this.owner = owner; this.catalog = catalog; this.object = catalog.objects.find((o) => o.key === object); }
	private t(key: string, args?: string[]) { return this.owner.text(key, args); }
	field(key: string) { return this.object?.fields.find((f) => f.key === key); }
	name(list: string, key: unknown) { return this.catalog.lists[list]?.find((x) => x.key === key)?.text ?? (key ? this.t("wf.unknown") : ""); }
	expr(e: Expr | null | undefined, inner = false): string {
		if (!e) return this.t("wf.always");
		if ("all" in e || "any" in e) {
			const parts = ("all" in e ? e.all : e.any).map((x) => this.expr(x, true)), text = parts.join(` ${this.t("all" in e ? "wf.and" : "wf.or")} `);
			return inner && parts.length > 1 ? `(${text})` : text;
		}
		const f = this.field(e.field), values = (Array.isArray(e.value) ? e.value : [e.value ?? ""]).map((v) => this.value(f, v));
		return [f?.label ?? e.field, this.t(`wf.op.${e.op}`), needsValue(e.op) ? values.join(", ") : "", needsValue(e.op) && f && ["date", "datetime"].includes(f.type) ? this.t(f.type === "date" ? "wf.days" : "wf.hours") : ""].filter(Boolean).join(" ");
	}
	private value(f: CatalogField | undefined, v: string) {
		if (!f) return v;
		if (f.type === "ref" && f.ref) return this.catalog.lists[f.ref]?.find((x) => x.key === v)?.text ?? v;
		return f.options.find((o) => o.key === v)?.text ?? v;
	}
	trigger(d: Definition): string {
		const t = d.trigger;
		if (t.kind === "event") return this.object?.events.find((e) => e.key === t.event)?.label ?? this.t("wf.unknown");
		if (t.kind === "manual") return this.t("wf.trigger.manual");
		const when = t.every === "week" ? this.t("wf.weekly", [this.t(`wf.weekday.${t.day}`), t.time!]) : t.every === "month" ? this.t("wf.monthly", [String(t.day), t.time!]) : this.t("wf.daily", [t.time!]);
		return `${when}, ${this.t(`wf.repeat.${t.repeat}`)}`;
	}
	recipients(list: unknown): string {
		return ((list ?? []) as { type: string; id?: string }[]).map((r) => (r.type === "user" || r.type === "role" ? (r.type === "role" ? this.role(r.id) : this.name("user", r.id)) : this.t(`wf.to.${r.type}`))).join(", ");
	}
	role(id: unknown) { const key = this.name("role", id); return this.owner.formatter.roleName?.call(this.owner, key) ?? key; }
	duration(minutes: number) { return formatter.duration(minutes); }
	step(s: Step): string {
		const c = s.config, text = (key: string) => String(c[key] ?? "");
		switch (s.kind) {
			case "branch": return this.expr(s.when);
			case "wait": {
				if (c.mode !== "field") return this.duration(Number(c.minutes));
				const o = Number(c.offset ?? 0), field = this.field(text("field"))?.label ?? text("field");
				return o === 0 ? field : this.t(o < 0 ? "wf.before" : "wf.after", [this.duration(Math.abs(o)), field]);
			}
			case "approval": return [this.name("policy", c.policyId) || this.t("wf.choosePolicy"), text("title")].filter(Boolean).join(": ");
			case "task": return [text("title"), c.assign === "user" ? this.name("user", c.userId) : c.assign === "assignee" ? this.t("wf.to.assignee") : "", c.dueMinutes ? this.t("wf.dueIn", [this.duration(Number(c.dueMinutes))]) : ""].filter(Boolean).join(" · ");
			case "ticket": return text("title");
			case "update": return [c.status && `${this.t("status")}: ${this.t(`ticketStatus.${text("status")}`)}`, c.queueId && `${this.t("itm.queue")}: ${this.name("queue", c.queueId)}`, c.userId && `${this.t("assignee")}: ${this.name("user", c.userId)}`,
				c.impact && `${this.t("impact")}: ${this.t(`impact.${text("impact")}`)}`, c.urgency && `${this.t("urgency")}: ${this.t(`urgency.${text("urgency")}`)}`, c.tagId && `${this.t("itm.tags")}: ${this.name("tag", c.tagId)}`].filter(Boolean).join(" · ");
			case "note": return `${this.t(`wf.audience.${text("audience")}`)}: ${text("text")}`;
			case "notify": return `${this.recipients(c.recipients)}: ${text("text")}`;
			case "email": return `${c.audience === "customer" ? this.t("wf.audience.customer") : this.recipients(c.recipients)}: ${text("subject")}`;
			case "webhook": return `${this.name("endpoint", c.endpointId)}: ${((c.fields ?? []) as string[]).map((f) => this.field(f)?.label ?? f).join(", ")}`;
			default: return "";
		}
	}
	title(s: Step) { return s.name || this.t(`wf.kind.${s.kind}`); }
	/** Aufbau für die grafische Übersicht; `mark` färbt nach Prüfung oder Ergebnis */
	graph(d: Definition, mark: (id: string) => string = () => ""): GraphStep[] {
		const build = (steps: Step[]): GraphStep[] => steps.map((s) => ({
			id: s.id, name: this.title(s), detail: this.step(s), css: mark(s.id), end: s.kind === "end",
			...(branches(s.kind) ? { then: build(s.then ?? []), else: build(s.else ?? []), yes: this.t(s.kind === "approval" ? "wf.approved" : "wf.yes"), no: this.t(s.kind === "approval" ? "wf.rejected" : "wf.no") } : {})
		}));
		return [{ id: "trigger", name: this.t("wf.trigger"), detail: this.trigger(d), css: mark("trigger") }, ...(d.condition ? [{ id: "condition", name: this.t("wf.condition"), detail: this.expr(d.condition), css: mark("condition") }] : []), ...build(d.steps)];
	}
}
/** Datei im Browser speichern */
export function download(name: string, content: string, type = "application/json") {
	const link = document.createElement("a");
	link.href = URL.createObjectURL(new Blob([content], { type }));
	link.download = name;
	link.click();
	setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
