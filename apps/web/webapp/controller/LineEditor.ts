import type Button from "sap/m/Button";
import type { Button$PressEvent } from "sap/m/Button";
import type InputBase from "sap/m/InputBase";
import type { InputBase$ChangeEvent } from "sap/m/InputBase";
import Menu from "sap/m/Menu";
import MenuItem from "sap/m/MenuItem";
import type ColumnListItem from "sap/m/ColumnListItem";
import MessageToast from "sap/m/MessageToast";
import type Table from "sap/m/Table";
import type Control from "sap/ui/core/Control";
import type { DropInfo$DropEvent } from "sap/ui/core/dnd/DropInfo";
import JSONModel from "sap/ui/model/json/JSONModel";
import { parseDecimal } from "../model/salesFormatter";
import { ApiError } from "../service/Api";
import { articleByNumber, type Article } from "../service/articles";
import ArticleSearch from "./ArticleSearch";
import type OrderBase from "./OrderBase";

/** Zeile im Editor: Zahlen in Schreibweise der Oberfläche, Fehler je Feld */
export interface EditorRow {
	id?: string; name: string; qty: string; price: string; discount: string; net: string; errors: Record<string, string>;
	/** Anzeige der Zeile: laufende Nummer, Zusatz neben der Bezeichnung, Kurzfassung für das Telefon, Fehler ohne eigenes Feld */
	no?: string; info?: string; summary?: string; problem?: string;
	/** Artikelnummer, wie sie im Feld steht */
	number?: string;
	/** Leere Zeile am Ende zum Erfassen; gehört nicht zu den Positionen */
	entry?: boolean;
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
	readonly model = new JSONModel({ rows: [], shown: [], totals: {}, editable: false, dirty: false, restored: false, detail: false });
	readonly host: Host;
	protected id = "";
	protected version = 0;
	private readonly drafts = new Map<string, Draft<Row>>();
	private timer: ReturnType<typeof setTimeout>;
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
	/** Positionen zu einem Artikel; leer nach einem Fehler oder wenn die Rückfrage dazu abgebrochen wurde */
	protected abstract rowsFor(article: Article, quantity: string): Promise<Row[]>;
	private entry: EditorRow = blankEntry();
	private search: ArticleSearch | undefined;
	/** Schließt eine offene Positionsseite */
	leave: () => void = () => undefined;

	rows() { return this.model.getProperty("/rows") as Row[]; }
	isDirty() { return this.model.getProperty("/dirty") as boolean; }
	isEditable() { return this.model.getProperty("/editable") as boolean; }
	protected refresh() { this.describe(this.rows()); this.spread(); this.model.refresh(); }
	/** Tabelle: alle Positionen und beim Bearbeiten die leere Zeile. Auf dem Telefon ist dafür kein Platz, dort führt die Artikelsuche. */
	private spread() { this.model.setProperty("/shown", [...this.rows(), ...(this.isEditable() && window.innerWidth >= 600 ? [this.entry] : [])]); }

	/** Zeigt den gespeicherten Stand oder einen ungesicherten Entwurf derselben Version. */
	show(doc: { id: string; version: number; items: Stored[]; totals: object }, editable: boolean) {
		const draft = this.drafts.get(doc.id), keep = editable && draft?.version === doc.version;
		// Trifft derselbe Stand verspätet noch einmal ein, bleibt eine offene Positionsseite samt Eingaben stehen
		if (!keep || doc.id !== this.id) this.leave();
		this.clearSelection();
		if (doc.id !== this.id) this.entry = blankEntry();
		this.id = doc.id;
		this.version = doc.version;
		clearTimeout(this.timer);
		this.turn++;
		if (draft && !keep) { this.drafts.delete(doc.id); if (editable) MessageToast.show(this.host.text("sal.draftOutdated"), { duration: 6000 }); }
		const rows = keep ? draft.rows : doc.items.map((x) => this.edit(x));
		this.describe(rows);
		this.model.setData({ ...(this.model.getData() as object), rows, totals: doc.totals, editable, dirty: keep, restored: keep });
		this.spread();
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
			row.errors[field === "productId" ? "number" : field] = d.message;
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
	/** Gibt es zu diesem Beleg ungesicherte Zeilen? */
	protected pending(id: string) { return this.drafts.has(id); }
	/** Verwirft die ungesicherten Zeilen, z. B. weil sie ausgestellt sind */
	protected forget() { this.drafts.delete(this.id); this.model.setProperty("/dirty", false); }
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
		if (from < 0 || over < 0) return;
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

	private cleared = false;
	/** Verschiebbare Zeilen behalten beim Klick die Markierung im Eingabefeld, und UI5 öffnet eine Zeile mit markiertem Text nicht. */
	private clearSelection() {
		if (this.cleared) return;
		this.cleared = true;
		(this.host.byId("lines") as Table).attachBrowserEvent("mousedown", (event: Event) => {
			if (!(event.target instanceof HTMLInputElement)) window.getSelection()?.removeAllRanges();
		});
	}
	// ── Artikel ──
	/** Nummer eingetragen: Artikel holen. Was keine bekannte Nummer ist, geht als Suchbegriff ins Fenster. */
	onNumber = async (event: InputBase$ChangeEvent) => {
		const row = this.row(event), number = (event.getParameter("value") ?? "").trim();
		row.errors = {};
		if (!number) { row.number = row.entry ? "" : this.edited(row); this.refresh(); return; }
		let found: Article | "many" | null = null;
		if (!(await this.host.run(async () => { found = await articleByNumber(number, this.productFilter); }))) return;
		const hit = found as Article | "many" | null;
		if (hit && hit !== "many") { await this.take(row, [hit]); return; }
		if (!hit && /^\d{5,6}$/.test(number)) { row.errors = { number: this.host.text("art.unknown", [number]) }; this.refresh(); return; }
		await this.find(row, number);
	};
	/** Artikelsuche aus einer Zeile oder über den Knopf */
	onSearch = (event?: { getSource(): unknown }) => {
		const row = event && (event.getSource() as Control).getBindingContext("l")?.getObject() as Row | undefined;
		void this.find(row ?? this.entry, "");
	};
	private async find(row: EditorRow, term: string) {
		const articles = await (this.search ??= new ArticleSearch(this.host, this.productFilter)).open(term, !!row.entry);
		if (articles.length) await this.take(row, articles);
		else { row.number = row.entry ? "" : this.edited(row); this.refresh(); }
	}
	/** Nummer des Artikels, der noch an der Position steht */
	private edited(row: EditorRow) { return (row as { productNumber?: string | null }).productNumber ?? ""; }
	private async take(row: EditorRow, articles: Article[]) {
		const rows = this.rows(), quantity = parseDecimal(row.qty) || "1", fresh: Row[] = [];
		for (const x of articles) fresh.push(...(await this.rowsFor(x, /[1-9]/.test(quantity) ? quantity : "1")));
		let at = rows.length;
		if (row.entry) { this.entry = blankEntry(); this.setRows([...rows, ...fresh]); }
		else if (fresh.length) {
			// Anderer Artikel in derselben Zeile: Die Position bleibt, Menge ebenso
			at = rows.indexOf(row as Row);
			const [first, ...rest] = fresh;
			this.setRows([...rows.slice(0, at), { ...first, id: row.id, qty: row.qty }, ...rest, ...rows.slice(at + 1)]);
		} else { row.number = this.edited(row); this.refresh(); return; }
		if (fresh.length) this.focus(at, 1);
	}
	/** Eingabetaste in der Menge: weiter zur nächsten Artikelnummer */
	onNext = () => { this.focus(this.rows().length, 0); };
	/** Bezeichnung einer freien Position: Sie steht neben der Nummer in der Hülle der Zeile */
	protected focusName(at: number) {
		setTimeout(() => { ((this.host.byId("lines") as Table).getItems()[at]?.getDomRef()?.querySelector(".nxFreeName input") as HTMLInputElement | null)?.focus(); }, 60);
	}
	/** Setzt den Fokus nach dem Zeichnen: 0 Artikelnummer, 1 Menge */
	private focus(at: number, field: number) {
		// Wer in der Zwischenzeit schon in eine andere Zeile gegangen ist, behält seinen Platz; sonst landet die Eingabe im falschen Feld
		const before = document.activeElement?.id, table = this.host.byId("lines") as Table;
		setTimeout(() => {
			const items = table.getItems(), item = items.at(at) as ColumnListItem | undefined, active = document.activeElement;
			const other = active instanceof HTMLInputElement && active.id !== before && items.some((x, i) => i !== at && i < items.length - 1 && x.getDomRef()?.contains(active));
			if (other) return;
			const input = item?.getCells().filter((x) => x.isA("sap.m.InputBase"))[field] as InputBase | undefined;
			if (!input?.getDomRef()) return;
			input.focus();
			(input.getFocusDomRef() as HTMLInputElement).select();
		}, 60);
	}
}
const blankEntry = (): EditorRow => ({ entry: true, number: "", name: "", qty: "", price: "", discount: "", net: "", errors: {} });
/** Nicht negativ, lesbar und mit höchstens so vielen Nachkommastellen; leer gilt als null */
export function readableNumber(raw: string, digits: number): boolean {
	const value = parseDecimal(raw);
	return value !== null && !value.startsWith("-") && (value.split(".")[1]?.length ?? 0) <= digits;
}
