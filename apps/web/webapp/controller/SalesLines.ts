import type Button from "sap/m/Button";
import type { Button$PressEvent } from "sap/m/Button";
import type Input from "sap/m/Input";
import type { Input$SuggestEvent, Input$SuggestionItemSelectedEvent } from "sap/m/Input";
import Menu from "sap/m/Menu";
import MenuItem from "sap/m/MenuItem";
import MessageToast from "sap/m/MessageToast";
import type Control from "sap/ui/core/Control";
import type { DropInfo$DropEvent } from "sap/ui/core/dnd/DropInfo";
import JSONModel from "sap/ui/model/json/JSONModel";
import { parseDecimal, showDecimal } from "../model/salesFormatter";
import { ApiError, request } from "../service/Api";
import { O, R, type List } from "./OrderBase";
import { openRecord, type Option } from "./RecordDialog";
import { UNITS } from "./SalesBase";
import type SalesDocument from "./SalesDocument.controller";

export interface Line {
	id?: string; kind: "item" | "text"; productId: string | null; productNumber: string | null; stocked: boolean; name: string; description: string; quantity: string; unit: string; unitCode: string; unitPrice: string; discountPercent: string; taxClass: string;
	unitCost?: string | null; optional: boolean; selected?: boolean; priceSource?: string; bundleName: string; netAmount?: string;
}
/** Zeile im Editor: Zahlen in Schreibweise der Oberfläche, Fehler je Feld */
interface EditLine extends Line { qty: string; price: string; discount: string; net: string; errors: Record<string, string> }
interface Draft { version: number; rows: EditLine[] }
const TAXES = ["standard", "reduced", "exempt"];

/**
 * Positionseditor eines Belegs. Alle Beträge rechnet der Server; ungesicherte Zeilen bleiben beim Wechsel zu anderen Seiten erhalten.
 * Die View erreicht ihn über `onLine…` am Controller.
 */
export default class SalesLines {
	readonly model = new JSONModel({ rows: [], products: [], totals: {}, editable: false, dirty: false, restored: false, term: "" });
	private readonly host: SalesDocument;
	private readonly drafts = new Map<string, Draft>();
	private timer: ReturnType<typeof setTimeout>;
	private suggestTimer: ReturnType<typeof setTimeout>;
	private turn = 0;
	private id = "";
	private version = 0;

	constructor(host: SalesDocument) {
		this.host = host;
		host.getView()!.setModel(this.model, "l");
		window.addEventListener("beforeunload", (event) => { if (this.drafts.size) event.preventDefault(); });
	}
	private rows() { return this.model.getProperty("/rows") as EditLine[]; }
	private edit = (x: Line): EditLine => ({
		...x, unitCost: x.unitCost ?? null, qty: x.kind === "text" ? "" : showDecimal(x.quantity), price: x.kind === "text" ? "" : showDecimal(x.unitPrice, 2), discount: /[1-9]/.test(x.discountPercent) ? showDecimal(x.discountPercent) : "", net: x.netAmount ?? "0", errors: {}
	});
	/** Zeigt den gespeicherten Stand oder einen ungesicherten Entwurf derselben Version. */
	show(doc: { id: string; version: number; items: Line[]; totals: object }, editable: boolean) {
		this.id = doc.id;
		this.version = doc.version;
		clearTimeout(this.timer);
		this.turn++;
		const draft = this.drafts.get(doc.id);
		const keep = editable && draft?.version === doc.version;
		if (draft && !keep) { this.drafts.delete(doc.id); if (editable) MessageToast.show(this.host.text("sal.draftOutdated"), { duration: 6000 }); }
		const rows = keep ? draft.rows : doc.items.map(this.edit);
		this.model.setData({ ...(this.model.getData() as object), rows, totals: doc.totals, editable, dirty: keep, restored: keep, products: [], term: "" });
		if (keep) this.calculate();
	}
	isDirty() { return this.model.getProperty("/dirty") as boolean; }

	// ── Berechnen und sichern ──
	private body(x: EditLine) {
		return {
			...(x.id ? { id: x.id } : {}), kind: x.kind, name: x.name, description: x.description,
			...(x.kind === "text" ? {} : {
				productId: x.productId, quantity: parseDecimal(x.qty) || "0", unit: x.unit, unitCode: x.unitCode, unitPrice: parseDecimal(x.price) || "0", discountPercent: parseDecimal(x.discount) || "0", taxClass: x.taxClass, optional: x.optional, bundleName: x.bundleName,
				...(this.host.internal() ? { unitCost: x.unitCost ?? null, priceSource: x.priceSource ?? "" } : {})
			})
		};
	}
	/** Prüft, was der Server gar nicht erst lesen könnte. */
	private readable(): boolean {
		let ok = true;
		for (const x of this.rows()) {
			x.errors = {};
			if (x.kind === "text") continue;
			for (const [field, raw] of [["quantity", x.qty], ["unitPrice", x.price], ["discountPercent", x.discount]]) {
				const value = parseDecimal(raw);
				if (value === null || value.startsWith("-") || (value.split(".")[1]?.length ?? 0) > 6) { x.errors[field] = this.host.text("sal.invalidNumber"); ok = false; }
			}
		}
		this.model.refresh();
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
		this.model.refresh();
		return found === error.details.length;
	}
	private touched() {
		this.model.setProperty("/dirty", true);
		this.drafts.set(this.id, { version: this.version, rows: this.rows() });
		this.calculate();
	}
	private calculate() {
		clearTimeout(this.timer);
		const turn = ++this.turn;
		if (!this.readable()) return;
		this.timer = setTimeout(async () => {
			const { discountPercent, documentDate } = this.host.doc();
			try {
				const { nets, totals } = await request<{ nets: string[]; totals: object }>("POST", `${R}/sales/calculate`, { items: this.rows().map((x) => this.body(x)), discountPercent, day: documentDate });
				if (turn !== this.turn) return;
				this.rows().forEach((x, i) => { x.net = nets[i]; });
				this.model.setProperty("/totals", totals);
				this.model.refresh();
			} catch (e) { if (turn === this.turn && !this.mark(e)) this.host.showError(e); }
		}, 250);
	}
	onChange = () => this.touched();
	onPrice = (event: { getSource(): unknown }) => {
		const row = this.row(event);
		if (row.priceSource !== undefined || this.host.internal()) row.priceSource = "manual";
		this.touched();
	};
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
				await request("PUT", `${R}/sales/documents/${this.id}/items`, { items: this.rows().map((x) => this.body(x)) }, { "If-Match": `W/"${this.version}"` });
				ok = true;
			} catch (e) {
				if (!this.mark(e)) throw e;
				MessageToast.show(this.host.text("sal.checkLines"), { duration: 5000 });
			}
		});
		if (!ok) return false;
		this.drafts.delete(this.id);
		MessageToast.show(this.host.text("saved"));
		await this.host.load();
		return true;
	}
	onDiscard = async () => {
		this.drafts.delete(this.id);
		await this.host.load();
	};

	// ── Zeilen ──
	private row(event: { getSource(): unknown }) { return (event.getSource() as Control).getBindingContext("l")!.getObject() as EditLine; }
	private setRows(rows: EditLine[]) { this.model.setProperty("/rows", rows); this.touched(); }
	private move(from: number, to: number) {
		const rows = [...this.rows()];
		if (to < 0 || to >= rows.length || from === to) return;
		rows.splice(to, 0, ...rows.splice(from, 1));
		this.setRows(rows);
	}
	onDrop = (event: DropInfo$DropEvent) => {
		const index = (c: unknown) => this.rows().indexOf((c as Control).getBindingContext("l")!.getObject() as EditLine);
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
				...(row.kind === "item" && this.host.isQuote() ? [item(row.optional ? "sal.makeFixed" : "sal.makeOptional", "bullet-text", () => { row.optional = !row.optional; this.touched(); })] : []),
				item("sal.duplicate", "copy", () => { const { id: _id, ...copy } = row; this.setRows([...rows.slice(0, at + 1), { ...copy, errors: {} }, ...rows.slice(at + 1)]); }),
				item("delete", "delete", () => this.setRows(rows.filter((x) => x !== row)))
			],
			closed: () => setTimeout(() => menu.destroy())
		});
		source.addDependent(menu);
		menu.openBy(source);
	};
	private blank(kind: "item" | "text"): Line {
		return {
			kind, productId: null, productNumber: null, stocked: false, name: "", description: "", quantity: "1", unit: "Stück", unitCode: "C62", unitPrice: "0", discountPercent: "0", taxClass: "standard", unitCost: null, optional: false, priceSource: "", bundleName: ""
		};
	}
	onAddFree = () => this.detail(this.edit(this.blank("item")), true);
	onAddText = () => this.detail(this.edit(this.blank("text")), true);
	onDetail = (event: Button$PressEvent) => this.detail(this.row(event), false);
	private detail(row: EditLine, isNew: boolean) {
		const { host } = this, item = row.kind === "item", internal = host.internal();
		void openRecord(host, {
			title: host.text(isNew ? (item ? "sal.addFree" : "sal.addText") : "sal.editLine"), saveText: host.text("sal.apply"),
			data: { name: row.name, description: row.description, qty: row.qty, unitCode: row.unitCode, price: row.price, discount: row.discount, taxClass: row.taxClass, cost: showDecimal(row.unitCost, 2), optional: row.optional },
			fields: [
				{ name: "name", label: item ? "sal.item" : "sal.textTitle", required: true }, { name: "description", label: "description", type: "area", maxLength: 5000 },
				...(item ? [
					{ name: "qty", label: "sal.quantity", type: "number" as const, required: true }, { name: "unitCode", label: "sal.unit", type: "select" as const, options: UNITS.map(([key, text]) => ({ key, text })) },
					{ name: "price", label: "sal.unitPrice", type: "number" as const, required: true }, { name: "discount", label: "sal.discount", type: "number" as const }, { name: "taxClass", label: "sal.taxClass", type: "select" as const, options: this.taxes() },
					...(internal ? [{ name: "cost", label: "sal.unitCost", type: "number" as const, hint: "sal.unitCostHint" }] : []), ...(host.isQuote() ? [{ name: "optional", label: "sal.optional", type: "check" as const, hint: "sal.optionalHint" }] : [])
				] : [])
			],
			save: (v) => {
				host.require(v, item ? ["name", "qty"] : ["name"], item ? ["qty", "price", "discount", "cost"] : []);
				if (item && row.price !== v.price && internal) row.priceSource = "manual";
				Object.assign(row, { name: v.name, description: v.description });
				if (item) Object.assign(row, {
					qty: v.qty, price: v.price, discount: v.discount, taxClass: v.taxClass, optional: v.optional, unitCode: v.unitCode, unit: UNITS.find(([key]) => key === v.unitCode)?.[1] ?? row.unit, ...(internal ? { unitCost: parseDecimal(v.cost) || null } : {})
				});
				if (isNew) this.setRows([...this.rows(), row]); else this.touched();
				return Promise.resolve();
			}
		});
	}
	private taxes(): Option[] { return TAXES.map((key) => ({ key, text: this.host.text(`sal.tax.${key}`) })); }

	// ── Artikel ──
	onSuggest = (event: Input$SuggestEvent) => {
		const term = (event.getParameter("suggestValue") ?? "").trim();
		clearTimeout(this.suggestTimer);
		this.suggestTimer = setTimeout(async () => {
			const query = new URLSearchParams({ $select: "ID,Number,Name,Kind", $top: "20", $filter: "Active eq true", ...(term ? { $search: term } : {}) });
			try { this.model.setProperty("/products", (await request<List>("GET", `${O}/Products?${query.toString()}`)).value); } catch (e) { this.host.showError(e); }
		}, 250);
	};
	onProduct = async (event: Input$SuggestionItemSelectedEvent) => {
		const input: Input = event.getSource(), context = event.getParameter("selectedItem")?.getBindingContext("l");
		if (!context) return;
		const { ID, Kind, Name } = context.getObject() as { ID: string; Kind: string; Name: string };
		setTimeout(() => { input.setValue(""); });
		if (Kind !== "bundle") { await this.host.run(async () => this.insert(await this.fetch(ID, "1", false))); return; }
		await openRecord(this.host, {
			title: Name, saveText: this.host.text("sal.insert"), data: { qty: "1", resolve: true },
			fields: [{ name: "qty", label: "sal.quantity", type: "number", required: true }, { name: "resolve", label: "sal.resolve", type: "check", hint: "sal.resolveHint" }],
			save: async (v) => {
				this.host.require(v, ["qty"], ["qty"]);
				const { lines, mustResolve } = await this.fetch(ID, parseDecimal(v.qty)!, v.resolve as boolean);
				this.insert({ lines, mustResolve });
				if (mustResolve && !v.resolve) MessageToast.show(this.host.text("sal.mustResolve"), { duration: 6000 });
			}
		});
	};
	private fetch(productId: string, quantity: string, resolve: boolean) {
		const { partner, documentDate } = this.host.doc();
		return request<{ lines: Line[]; mustResolve: boolean }>("GET", `${R}/sales/products/${productId}/lines?${new URLSearchParams({ partnerId: partner.id, quantity, day: documentDate, resolve: String(resolve) }).toString()}`);
	}
	private insert({ lines }: { lines: Line[]; mustResolve: boolean }) { this.setRows([...this.rows(), ...lines.map(this.edit)]); }
	/** Ermittelt Preise zur aktuellen Menge neu, z. B. für Staffeln. Aufgelöste Pakete und freie Positionen bleiben. */
	onReprice = () => this.host.run(async () => {
		const rows = this.rows().filter((x) => x.productId && !x.bundleName && parseDecimal(x.qty));
		let changed = 0;
		for (const row of rows) {
			const [line] = (await this.fetch(row.productId!, parseDecimal(row.qty)!, false)).lines;
			if (line?.productId !== row.productId) continue;
			const next = this.edit(line);
			if (next.price === row.price && next.discount === row.discount) continue;
			Object.assign(row, { price: next.price, discount: next.discount, priceSource: line.priceSource });
			changed++;
		}
		MessageToast.show(this.host.text("sal.repriced", [String(changed), String(rows.length)]));
		if (changed) this.touched();
	});
}
