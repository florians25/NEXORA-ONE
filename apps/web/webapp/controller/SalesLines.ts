import MessageToast from "sap/m/MessageToast";
import { parseDecimal, showDecimal } from "../model/salesFormatter";
import { request } from "../service/Api";
import type { Article } from "../service/articles";
import LineEditor, { type EditorRow, type NumberField } from "./LineEditor";
import { R } from "./OrderBase";
import { openRecord } from "./RecordDialog";
import type SalesDocument from "./SalesDocument.controller";
import SalesLinePage from "./SalesLinePage";

export interface Line {
	id?: string; kind: "item" | "text"; productId: string | null; productNumber: string | null; stocked: boolean; name: string; description: string; quantity: string; unit: string; unitCode: string; unitPrice: string; discountPercent: string; taxClass: string;
	unitCost?: string | null; optional: boolean; selected?: boolean; priceSource?: string; bundleName: string; netAmount?: string;
	/** Beschaffung, nur intern */
	costFixed?: boolean; supplierId?: string | null; supplierName?: string | null; sourcing?: "stock" | "order"; neededOn?: string | null; internalNote?: string;
}
export interface EditLine extends Line, EditorRow { id?: string; name: string }

/** Positionseditor von Angebot und Auftrag. Die View erreicht ihn über `onLine…` am Controller. */
export default class SalesLines extends LineEditor<SalesDocument, Line, EditLine> {
	protected productFilter = "Active eq true and ForService eq true";

	/** Eine Zeile zeigt alles Wichtige; der Rest steht in den Details. */
	protected describe(rows: EditLine[]) {
		let no = 0;
		for (const x of rows) {
			const item = x.kind === "item";
			x.no = item ? String(++no) : "";
			x.info = [x.supplierName, x.sourcing === "order" ? this.host.text("sal.sourcing.order") : "", x.neededOn && this.host.of.day(x.neededOn), x.bundleName, x.priceSource && !["base", "bundle"].includes(x.priceSource.split(":")[0]) && this.host.sf.priceSource.call(this.host, x.priceSource), x.description.split("\n")[0]].filter(Boolean).join(" · ");
			x.summary = item ? `${x.qty} ${x.unit} × ${x.price} €${x.discount ? ` − ${x.discount} %` : ""}` : "";
			// Auf dem Telefon fehlen die Eingabespalten, dort nennt die Zeile auch deren Fehler
			x.problem = [x.errors.number, x.errors.supplierId, x.errors.name, x.errors.description, x.errors.unitCost, x.errors.taxClass, ...(window.innerWidth < 600 ? [x.errors.quantity, x.errors.unitPrice, x.errors.discountPercent] : [])].filter(Boolean).join(" ");
		}
	}
	protected edit(x: Line): EditLine {
		return {
			...x, number: x.productNumber ?? "", unitCost: x.unitCost ?? null, qty: x.kind === "text" ? "" : showDecimal(x.quantity), price: x.kind === "text" ? "" : showDecimal(x.unitPrice, 2), discount: /[1-9]/.test(x.discountPercent) ? showDecimal(x.discountPercent) : "", net: x.netAmount ?? "0", errors: {}
		};
	}
	body(x: EditLine) {
		return {
			...(x.id ? { id: x.id } : {}), kind: x.kind, name: x.name, description: x.description,
			...(x.kind === "text" ? {} : {
				productId: x.productId, quantity: parseDecimal(x.qty) || "0", unit: x.unit, unitCode: x.unitCode, unitPrice: parseDecimal(x.price) || "0", discountPercent: parseDecimal(x.discount) || "0", taxClass: x.taxClass, optional: x.optional, bundleName: x.bundleName,
				...(this.host.internal() ? { unitCost: x.unitCost ?? null, priceSource: x.priceSource ?? "", costFixed: x.costFixed ?? false, supplierId: x.supplierId ?? null, sourcing: x.sourcing ?? "stock", neededOn: x.neededOn || null, internalNote: x.internalNote ?? "" } : {})
			})
		};
	}
	protected numbers(x: EditLine): NumberField[] { return x.kind === "text" ? [] : [["quantity", x.qty, 6], ["unitPrice", x.price, 6], ["discountPercent", x.discount, 6]]; }
	protected async evaluate(rows: EditLine[], current: () => boolean) {
		const { discountPercent, documentDate } = this.host.doc();
		const { nets, totals } = await request<{ nets: string[]; totals: object }>("POST", `${R}/sales/calculate`, { items: rows.map((x) => this.body(x)), discountPercent, day: documentDate });
		if (!current()) return null;
		rows.forEach((x, i) => { x.net = nets[i]; });
		return totals;
	}
	protected store(items: object[], headers: Record<string, string>) { return request("PUT", `${R}/sales/documents/${this.id}/items`, { items }, headers); }
	protected reload() { return this.host.load(); }
	protected menu(row: EditLine) {
		return row.kind === "item" && this.host.isQuote() ? [{ key: row.optional ? "sal.makeFixed" : "sal.makeOptional", icon: "bullet-text", press: () => { row.optional = !row.optional; this.touched(); } }] : [];
	}
	onPrice = (event: { getSource(): unknown }) => {
		const row = this.row(event);
		if (row.priceSource !== undefined || this.host.internal()) row.priceSource = "manual";
		this.touched();
	};

	blank(kind: "item" | "text"): Line {
		return {
			kind, productId: null, productNumber: null, stocked: false, name: "", description: "", quantity: "1", unit: "Stück", unitCode: "C62", unitPrice: "0", discountPercent: "0", taxClass: "standard", unitCost: null, optional: false, priceSource: "", bundleName: ""
		};
	}
	private readonly dialog = new SalesLinePage(this);
	fresh(kind: "item" | "text") { return this.edit(this.blank(kind)); }
	onAddFree = () => this.dialog.open(this.fresh("item"), true);
	onAddText = () => this.dialog.open(this.fresh("text"), true);
	onDetail = (event: { getSource(): unknown }) => this.dialog.open(this.row(event), false);

	protected async rowsFor({ ID, Kind, Name }: Article, quantity: string): Promise<EditLine[]> {
		let rows: EditLine[] = [];
		if (Kind !== "bundle") {
			await this.host.run(async () => { rows = (await this.fetch(ID, quantity, false)).lines.map((x) => this.edit(x)); });
			return rows;
		}
		await openRecord(this.host, {
			title: Name, saveText: this.host.text("sal.insert"), data: { qty: showDecimal(quantity), resolve: true },
			fields: [{ name: "qty", label: "sal.quantity", type: "number", required: true }, { name: "resolve", label: "sal.resolve", type: "check", hint: "sal.resolveHint" }],
			save: async (v) => {
				this.host.require(v, ["qty"], ["qty"]);
				const { lines, mustResolve } = await this.fetch(ID, parseDecimal(v.qty)!, v.resolve as boolean);
				rows = lines.map((x) => this.edit(x));
				if (mustResolve && !v.resolve) MessageToast.show(this.host.text("sal.mustResolve"), { duration: 6000 });
			}
		});
		return rows;
	}
	private fetch(productId: string, quantity: string, resolve: boolean) {
		const { partner, documentDate } = this.host.doc();
		return request<{ lines: Line[]; mustResolve: boolean }>("GET", `${R}/sales/products/${productId}/lines?${new URLSearchParams({ partnerId: partner.id, quantity, day: documentDate, resolve: String(resolve) }).toString()}`);
	}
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
