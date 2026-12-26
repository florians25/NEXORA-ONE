import type Dialog from "sap/m/Dialog";
import type Input from "sap/m/Input";
import Fragment from "sap/ui/core/Fragment";
import JSONModel from "sap/ui/model/json/JSONModel";
import type { EditorRow } from "./LineEditor";
import type OrderBase from "./OrderBase";

/** Was der Dialog vom Positionseditor braucht */
interface Lines<Row> { host: OrderBase; rows(): Row[]; setRows(rows: Row[]): void; touched(): void; isEditable(): boolean }

/**
 * Details einer Position, mit Blättern zur vorigen und nächsten. Arbeitet auf einer Kopie im Modell "p":
 * Erst „Übernehmen“ oder Blättern ändert die Zeile, gespeichert wird mit dem Beleg.
 */
export default abstract class LineDialog<Editor extends Lines<Row>, Row extends EditorRow, Fields extends object> {
	protected readonly lines: Editor;
	protected readonly model = new JSONModel({});
	protected row: Row;
	protected isNew = false;
	private dialog: Dialog | undefined;
	private timer: ReturnType<typeof setTimeout>;
	private turn = 0;
	private before = "";

	constructor(lines: Editor) { this.lines = lines; }

	// ── je Belegart ──
	protected abstract readonly fragment: string;
	/** Eingabefelder der Zeile; nur ihre Änderung zählt */
	protected abstract fields(row: Row): Fields;
	/** Alles Übrige für die Anzeige, samt `title` */
	protected abstract extras(row: Row): object;
	/** Fehler je Feld und das Steuerelement dazu */
	protected abstract check(fields: Fields): Record<string, string>;
	protected abstract readonly controls: Record<string, string>;
	protected abstract assign(row: Row, fields: Fields): void;
	protected abstract evaluate(fields: Fields, current: () => boolean): Promise<void>;
	protected abstract fresh(row: Row): Row;

	/** Vor dem Öffnen nötige Listen */
	protected prepare(): Promise<void> { return Promise.resolve(); }
	open = (row: Row, isNew: boolean) => {
		const { host } = this.lines, view = host.getView()!;
		void host.run(async () => {
			await this.prepare();
			this.show(row, isNew);
			if (!this.dialog) {
				this.dialog = (await Fragment.load({ id: view.createId("line"), name: `nexora.web.fragment.${this.fragment}`, controller: this as never })) as Dialog;
				this.dialog.setModel(this.model, "p");
				view.addDependent(this.dialog);
			}
			this.dialog.open();
		});
	};
	protected show(row: Row, isNew: boolean) {
		const rows = this.lines.rows(), fields = this.fields(row);
		this.row = row;
		this.isNew = isNew;
		this.before = JSON.stringify(fields);
		this.model.setData({ ...fields, isNew, at: rows.indexOf(row), last: rows.length - 1, editable: this.lines.isEditable(), net: row.net, errors: { ...row.errors }, ...this.extras(row) });
		this.calculate();
	}
	/** Eingaben im Dialog, in der Reihenfolge der Felder */
	protected input(): Fields {
		const data = this.model.getData() as Record<string, unknown>;
		return Object.fromEntries(Object.keys(JSON.parse(this.before) as object).map((key) => [key, data[key]])) as Fields;
	}
	private field(id: string) { return Fragment.byId(this.lines.host.getView()!.createId("line"), id) as Input; }
	/** Prüft Pflichtfelder und Zahlen; Meldungen stehen am Feld. */
	private valid(fields: Fields): boolean {
		const errors = this.check(fields);
		this.model.setProperty("/errors", errors);
		const [first] = Object.keys(errors);
		if (first) this.field(this.controls[first]).focus();
		return !first;
	}
	/** Übernimmt die Eingaben in die Zeile; false, solange etwas nicht stimmt. */
	private apply(): boolean {
		(document.activeElement as HTMLElement | null)?.blur(); // letzte Eingabe übernehmen
		const fields = this.input();
		if (!(this.model.getProperty("/editable") as boolean) || (!this.isNew && JSON.stringify(fields) === this.before)) return true;
		if (!this.valid(fields)) return false;
		this.assign(this.row, fields);
		this.row.errors = {};
		if (this.isNew) this.lines.setRows([...this.lines.rows(), this.row]); else this.lines.touched();
		return true;
	}
	/** Beträge der Position rechnet der Server. */
	protected calculate() {
		clearTimeout(this.timer);
		const turn = ++this.turn;
		if (!(this.model.getProperty("/editable") as boolean)) return;
		this.timer = setTimeout(async () => {
			try { await this.evaluate(this.input(), () => turn === this.turn); } catch { /* ungültige Eingabe: Die Prüfung beim Übernehmen nennt das Feld */ }
		}, 250);
	}
	onChange = () => { this.model.setProperty("/errors", {}); this.calculate(); };
	private step(by: number) {
		if (!this.apply()) return;
		const rows = this.lines.rows(), next = rows[rows.indexOf(this.row) + by] as Row | undefined;
		if (next) this.show(next, false);
	}
	onPrevious = () => this.step(-1);
	onNext = () => this.step(1);
	onApply = () => { if (this.apply()) this.dialog!.close(); };
	onApplyMore = () => {
		if (!this.apply()) return;
		this.show(this.fresh(this.row), true);
		this.field("name").focus();
	};
	onCancel = () => { this.dialog!.close(); };
	onEscape = (pending: { resolve(): void }) => { pending.resolve(); };
	onClosed = () => { clearTimeout(this.timer); this.turn++; };
}
