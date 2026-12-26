import type Button from "sap/m/Button";
import type { Button$PressEvent } from "sap/m/Button";
import type { Input$SuggestEvent } from "sap/m/Input";
import Menu from "sap/m/Menu";
import MenuItem from "sap/m/MenuItem";
import MessageToast from "sap/m/MessageToast";
import type Control from "sap/ui/core/Control";
import type { DropInfo$DropEvent } from "sap/ui/core/dnd/DropInfo";
import JSONModel from "sap/ui/model/json/JSONModel";
import { parseDecimal } from "../model/salesFormatter";
import { ApiError, request } from "../service/Api";
import type OrderBase from "./OrderBase";
import { O, type List } from "./OrderBase";

/** Zeile im Editor: Zahlen in Schreibweise der Oberfläche, Fehler je Feld */
export interface EditorRow {
	id?: string; name: string; qty: string; price: string; discount: string; net: string; errors: Record<string, string>;
	/** Anzeige der Zeile: laufende Nummer, Zusatz neben der Bezeichnung, Kurzfassung für das Telefon, Fehler ohne eigenes Feld */
	no?: string; info?: string; summary?: string; problem?: string;
}
/** Zahlenfeld: Name an der Schnittstelle, Eingabe, erlaubte Nachkommastellen */
export type NumberField = [name: string, raw: string, digits: number];
export interface MenuEntry { key: string; icon: string; press: () => void }
interface Draft<Row> { version: number; rows: Row[] }

/**
 * Positionen eines Belegs in einzeiliger Tabelle, gemeinsam für Verkauf und Einkauf. Alle Beträge rechnet der Server;
 * ungesicherte Zeilen bleiben beim Wechsel zu anderen Seiten erhalten. Das Modell "l" gehört der View.
 */
export default abstract class LineEditor<Host extends OrderBase, Stored, Row extends EditorRow> {
	readonly model = new JSONModel({ rows: [], products: [], totals: {}, editable: false, dirty: false, restored: false, term: "" });
	readonly host: Host;
	protected id = "";
	protected version = 0;
	private readonly drafts = new Map<string, Draft<Row>>();
	private timer: ReturnType<typeof setTimeout>;
	private suggestTimer: ReturnType<typeof setTimeout>;
	private turn = 0;

	constructor(host: Host) {
		this.host = host;
		host.getView()!.setModel(this.model, "l");
		window.addEventListener("beforeunload", (event) => { if (this.drafts.size) event.preventDefault(); });
	}

	// ── je Belegart ──
	protected abstract edit(stored: Stored): Row;
	/** Setzt Nummer, Zusatz, Kurzfassung und Fehlertext der Zeilen. */
	protected abstract describe(rows: Row[]): void;
	abstract body(row: Row): object;
	protected abstract numbers(row: Row): NumberField[];
	/** Rechnet auf dem Server, überträgt die Beträge in die Zeilen und liefert die Summen; `null`, wenn die Antwort überholt ist. */
	protected abstract evaluate(rows: Row[], current: () => boolean): Promise<object | null>;
	protected abstract store(items: object[], headers: Record<string, string>): Promise<unknown>;
	protected abstract reload(): Promise<unknown>;
	protected abstract menu(row: Row): MenuEntry[];
	protected abstract productFilter: string;

	rows() { return this.model.getProperty("/rows") as Row[]; }
	isDirty() { return this.model.getProperty("/dirty") as boolean; }
	isEditable() { return this.model.getProperty("/editable") as boolean; }
	protected refresh() { this.describe(this.rows()); this.model.refresh(); }

	/** Zeigt den gespeicherten Stand oder einen ungesicherten Entwurf derselben Version. */
	show(doc: { id: string; version: number; items: Stored[]; totals: object }, editable: boolean) {
		this.id = doc.id;
		this.version = doc.version;
		clearTimeout(this.timer);
		this.turn++;
		const draft = this.drafts.get(doc.id);
		const keep = editable && draft?.version === doc.version;
		if (draft && !keep) { this.drafts.delete(doc.id); if (editable) MessageToast.show(this.host.text("sal.draftOutdated"), { duration: 6000 }); }
		const rows = keep ? draft.rows : doc.items.map((x) => this.edit(x));
		this.describe(rows);
		this.model.setData({ ...(this.model.getData() as object), rows, totals: doc.totals, editable, dirty: keep, restored: keep, products: [], term: "" });
		if (keep || (editable && this.evaluateOnShow)) this.calculate();
	}
	/** Braucht die Anzeige schon beim Öffnen Hinweise vom Server? */
	protected evaluateOnShow = false;

	// ── Berechnen und sichern ──
	/** Prüft, was der Server gar nicht erst lesen könnte. */
	private readable(): boolean {
		let ok = true;
		for (const x of this.rows()) {
			x.errors = {};
			for (const [field, raw, digits] of this.numbers(x)) if (!readableNumber(raw, digits)) { x.errors[field] = this.host.text("sal.invalidNumber"); ok = false; }
		}
		this.refresh();
		return ok;
	}
	/** Ordnet Meldungen wie items/2/quantity der Zeile zu. */
	private mark(error: unknown): boolean {
		if (!(error instanceof ApiError) || !error.details.length) return false;
		let found = 0;
		for (const d of error.details) {
			const [, index, field] = /^items\/(\d+)\/(\w+)$/.exec(d.target) ?? [];
			const row = index ? this.rows()[Number(index)] : undefined;
			if (!row) continue;
			row.errors[field === "productId" ? "name" : field] = d.message;
			found++;
		}
		this.refresh();
		return found === error.details.length;
	}
	touched() {
		this.model.setProperty("/dirty", true);
		this.drafts.set(this.id, { version: this.version, rows: this.rows() });
		this.calculate();
	}
	private calculate() {
		clearTimeout(this.timer);
		const turn = ++this.turn, current = () => turn === this.turn;
		if (!this.readable()) return;
		this.timer = setTimeout(async () => {
			try {
				const totals = await this.evaluate(this.rows(), current);
				if (!totals) return;
				this.model.setProperty("/totals", totals);
				this.refresh();
			} catch (e) { if (current() && !this.mark(e)) this.host.showError(e); }
		}, 250);
	}
	onChange = () => this.touched();
	onSave = async () => {
		(document.activeElement as HTMLElement | null)?.blur();
		await this.save();
	};
	async save(): Promise<boolean> {
		if (!this.isDirty()) return true;
		if (!this.readable()) { MessageToast.show(this.host.text("sal.checkLines")); return false; }
		let ok = false;
		await this.host.run(async () => {
			try {
				await this.store(this.rows().map((x) => this.body(x)), { "If-Match": `W/"${this.version}"` });
				ok = true;
			} catch (e) {
				if (!this.mark(e)) throw e;
				MessageToast.show(this.host.text("sal.checkLines"), { duration: 5000 });
			}
		});
		if (!ok) return false;
		this.drafts.delete(this.id);
		MessageToast.show(this.host.text("saved"));
		await this.reload();
		return true;
	}
	/** Folgeschritte beziehen sich auf gesicherte Positionen. */
	async settled(): Promise<boolean> {
		if (!this.isDirty()) return true;
		return (await this.host.confirm(this.host.text("sal.saveFirst"), this.host.text("save"))) && this.save();
	}
	onDiscard = async () => {
		this.drafts.delete(this.id);
		await this.reload();
	};

	// ── Zeilen ──
	protected row(event: { getSource(): unknown }) { return (event.getSource() as Control).getBindingContext("l")!.getObject() as Row; }
	setRows(rows: Row[]) { this.model.setProperty("/rows", rows); this.touched(); }
	private move(from: number, to: number) {
		const rows = [...this.rows()];
		if (to < 0 || to >= rows.length || from === to) return;
		rows.splice(to, 0, ...rows.splice(from, 1));
		this.setRows(rows);
	}
	onDrop = (event: DropInfo$DropEvent) => {
		const index = (c: unknown) => this.rows().indexOf((c as Control).getBindingContext("l")!.getObject() as Row);
		const from = index(event.getParameter("dragSession")!.getDragControl()), over = index(event.getParameter("droppedControl"));
		const target = over + (event.getParameter("dropPosition") === "After" ? 1 : 0);
		this.move(from, target > from ? target - 1 : target);
	};
	/** Alles, was sich ziehen lässt, geht auch über dieses Menü. */
	onMenu = (event: Button$PressEvent) => {
		const source: Button = event.getSource(), row = this.row(event), rows = this.rows(), at = rows.indexOf(row);
		const item = (key: string, icon: string, press: () => void, enabled = true) => new MenuItem({ text: this.host.text(key), icon: `sap-icon://${icon}`, enabled, press });
		const menu = new Menu({
			items: [
				item("sal.moveUp", "navigation-up-arrow", () => this.move(at, at - 1), at > 0), item("sal.moveDown", "navigation-down-arrow", () => this.move(at, at + 1), at < rows.length - 1),
				...this.menu(row).map((x) => item(x.key, x.icon, x.press)),
				item("sal.duplicate", "copy", () => { const { id: _id, ...copy } = row; this.setRows([...rows.slice(0, at + 1), { ...copy, errors: {} } as unknown as Row, ...rows.slice(at + 1)]); }),
				item("delete", "delete", () => this.setRows(rows.filter((x) => x !== row)))
			],
			closed: () => setTimeout(() => menu.destroy())
		});
		source.addDependent(menu);
		menu.openBy(source);
	};

	// ── Artikel ──
	onSuggest = (event: Input$SuggestEvent) => {
		const term = (event.getParameter("suggestValue") ?? "").trim();
		clearTimeout(this.suggestTimer);
		this.suggestTimer = setTimeout(async () => {
			const query = new URLSearchParams({ $select: "ID,Number,Name,Kind", $top: "20", $filter: this.productFilter, ...(term ? { $search: term } : {}) });
			try { this.model.setProperty("/products", (await request<List>("GET", `${O}/Products?${query.toString()}`)).value); } catch (e) { this.host.showError(e); }
		}, 250);
	};
}
/** Nicht negativ, lesbar und mit höchstens so vielen Nachkommastellen; leer gilt als null */
export function readableNumber(raw: string, digits: number): boolean {
	const value = parseDecimal(raw);
	return value !== null && !value.startsWith("-") && (value.split(".")[1]?.length ?? 0) <= digits;
}
