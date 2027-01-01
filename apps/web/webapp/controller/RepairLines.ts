import type { Estimate, Repair as Doc } from "../model/repairTypes";
import orderFormatter from "../model/orderFormatter";
import { parseDecimal, showDecimal } from "../model/salesFormatter";
import { quantity } from "../model/supplyFormatter";
import { request } from "../service/Api";
import type { Article } from "../service/articles";
import LineEditor, { type EditorRow, type MenuEntry, type NumberField } from "./LineEditor";
import { R } from "./OrderBase";
import type Repair from "./Repair.controller";
import RepairLinePage from "./RepairLinePage";

interface Stored { productId: string | null; number: string; name: string; label?: string; description: string; quantity: string; unit: string; unitPrice: string; taxClass: string; stocked: boolean; net?: string }
export interface RepairRow extends EditorRow { productId: string | null; productNumber: string; label: string; description: string; unit: string; taxClass: string; stocked: boolean; cost: string | null; free?: boolean; standing?: string; standingState?: string }
interface DraftView { version: number; stored: boolean; /** Der Kunde zahlt nichts: freie Positionen ohne Artikel sind möglich */ free: boolean; items: Stored[]; nets: string[]; costs?: (string | null)[]; totals: object }
const positive = (x: string) => /[1-9]/.test(x) && !x.startsWith("-");

/**
 * Positionen des Voranschlags. Bearbeitet wird der nächste Stand, ausgestellte Fassungen sind nur zu lesen.
 * Zu Teilen steht hier, wie weit ihre Beschaffung an der Reparatur ist.
 */
export default class RepairLines extends LineEditor<Repair, Stored, RepairRow> {
	protected productFilter = "Active eq true and ForService eq true";
	/** Gewählte Fassung; leer zeigt den Entwurf oder die neueste */
	private chosen = "";
	/** Der Nutzer hat eine neue Fassung begonnen, gesichert ist sie noch nicht */
	private started = false;
	private order: Doc | undefined;
	private readonly page = new RepairLinePage(this);

	/** Zeigt Entwurf oder Fassung zum geladenen Stand der Reparatur. */
	async load(o: Doc, editable: boolean) {
		if (this.order?.id !== o.id) { this.chosen = ""; this.started = false; }
		this.order = o;
		const latest = o.estimates.at(0), open = o.estimates.find((e) => e.id === this.chosen);
		let draft: DraftView | undefined;
		if (editable) await this.host.run(async () => { draft = await request<DraftView>("GET", `${R}/repairs/${o.id}/estimate-draft`); });
		if (this.order !== o) return;
		// Ohne Fassung bleibt der gesicherte Stand auch nach dem Abschluss lesbar
		if (!editable && !latest && this.host.session().permissions.includes("repair.write")) await this.host.run(async () => { const x = await request<DraftView>("GET", `${R}/repairs/${o.id}/estimate-draft`); if (x.stored) draft = x; });
		if (this.order !== o) return;
		this.flags({ free: !!draft?.free });
		const own = draft && (draft.stored || !latest || this.started || this.pending(o.id));
		if (open || !own) { this.paper(open ?? latest, !!draft, !!own); return; }
		const { version, items, nets, costs, totals } = draft!;
		this.flags({ title: this.host.text("rep.lines.draft"), paper: false, mayStart: false, mayReturn: false });
		this.show({ id: o.id, version, items: items.map((x, i) => ({ ...x, net: nets[i] })), totals }, editable);
		if (!editable) this.flags({ paper: true });
		if (costs && !this.isDirty()) this.rows().forEach((x, i) => { x.cost = costs[i] ?? null; });
	}
	private isFree() { return this.model.getProperty("/free") as boolean; }
	/** Neue Position ohne Artikel */
	addFree() {
		this.setRows([...this.rows(), this.edit({ productId: null, number: "", name: "", label: "", description: "", quantity: "1", unit: "Stk", unitPrice: "0", taxClass: "standard", stocked: false })]);
		this.focusName(this.rows().length - 1);
	}
	private flags(flags: object) { for (const [key, value] of Object.entries(flags)) this.model.setProperty(`/${key}`, value); }
	private paper(e: Estimate | undefined, mayStart: boolean, mayReturn: boolean) {
		this.flags({ title: e ? this.host.text("rep.lines.revision", [String(e.revision)]) : "", paper: !!e, mayStart: mayStart && !mayReturn, mayReturn });
		// Eigener Schlüssel, damit ein ungesicherter Entwurf beim Ansehen einer Fassung erhalten bleibt
		this.show({ id: e?.id ?? "", version: 0, items: e?.items ?? [], totals: e ? { subtotal: e.net, net: e.net, gross: e.gross, tax: e.tax } : {} }, false);
	}
	choose(e: Estimate) { this.chosen = e.id; return this.load(this.order!, this.host.mayEstimate()); }
	/** Zurück zum begonnenen Entwurf */
	resume() { this.chosen = ""; return this.load(this.order!, this.host.mayEstimate()); }
	/** Neue Fassung: beginnt mit den Positionen der neuesten */
	async start() {
		const rows = this.order!.estimates[0].items.map((x) => this.edit(x));
		this.chosen = ""; this.started = true;
		await this.load(this.order!, true);
		if (this.isEditable()) this.setRows(rows);
	}
	/** Vorschlag aus erfasster Zeit, geplanten Teilen und Kosten */
	async suggest() {
		let items: Stored[] = [];
		if (await this.host.run(async () => { ({ items } = await request<DraftView>("GET", `${R}/repairs/${this.id}/estimate-draft?suggest=true`)); })) this.setRows(items.map((x) => this.edit(x)));
	}
	/** Geplante Teile der Reparatur, die im Voranschlag fehlen oder dort mit kleinerer Menge stehen */
	private absent(rows: RepairRow[]) {
		return (this.order?.parts ?? []).filter((x) => { const row = rows.find((r) => r.productId === x.productId); return !row || Number(parseDecimal(row.qty) ?? 0) < Number(x.quantity); });
	}
	async takeParts() {
		const rows = [...this.rows()], fresh: RepairRow[] = [];
		for (const x of this.absent(rows)) {
			const row = rows.find((r) => r.productId === x.productId);
			if (row) { row.qty = showDecimal(x.quantity); continue; }
			const [line] = await this.rowsFor({ ID: x.productId }, x.quantity);
			if (!line) return;
			fresh.push({ ...line, ...(x.unitPrice === null ? {} : { price: showDecimal(x.unitPrice, 2) }) });
		}
		this.setRows([...rows, ...fresh]);
	}
	/** Positionen zum Ausstellen; `null`, solange etwas fehlt */
	issue(): object[] | null {
		const rows = this.rows();
		this.describe(rows);
		if (!rows.length || rows.some((x) => x.problem || (!x.productId && !this.isFree()) || Object.keys(x.errors).length)) return null;
		return rows.map((x) => ({ productId: x.productId, ...(x.productId ? {} : { label: x.label.trim(), unit: x.unit.trim() }), description: x.description, quantity: parseDecimal(x.qty) || "0", unitPrice: parseDecimal(x.price) || "0" }));
	}
	issued() { this.chosen = ""; this.started = false; this.forget(); }

	/** Beschaffung eines Teils, wie sie auch im Reiter „Teile“ steht */
	standing(row: RepairRow): string {
		const part = row.productId && row.stocked ? this.order?.parts.find((x) => x.productId === row.productId) : undefined, text = (key: string, args: string[] = []) => this.host.text(key, args);
		if (!part) return row.stocked ? text("rep.lines.unplanned") : "";
		const n = (q: string) => `${quantity(q)} ${part.unit}`, orders = part.orders.filter((x) => x.status === "ordered"), due = orders.map((x) => x.expectedOn).filter((x): x is string => !!x).sort()[0];
		if (Number(part.issued) >= Number(part.quantity)) return text("rep.lines.built");
		if (positive(part.reserved)) return text("pf.at.ready", [n(part.reserved)]);
		if (orders.length) return due ? text("pf.at.expected", [n(part.missing), orderFormatter.day(due)]) : text("pf.at.ordered", [n(part.missing)]);
		return positive(part.missing) ? text("pf.at.missing", [n(part.missing)]) : "";
	}
	/** Fehlt etwas, das auch nicht bestellt ist? */
	private short(row: RepairRow) { const part = this.order?.parts.find((x) => x.productId === row.productId); return !!part && positive(part.missing) && !positive(part.reserved) && !part.orders.some((x) => x.status === "ordered"); }
	purchases(row: RepairRow) { return (row.productId && this.order?.parts.find((x) => x.productId === row.productId)?.orders) || []; }

	protected describe(rows: RepairRow[]) {
		const seen = new Set<string>();
		rows.forEach((x, i) => {
			x.no = String(i + 1);
			x.free = this.isFree() && !x.productId;
			if (x.free) x.name = x.label;
			x.standing = this.standing(x);
			x.standingState = !x.standing ? "None" : x.standing === this.host.text("rep.lines.unplanned") ? "Warning" : this.short(x) ? "Error" : "Success";
			x.info = [window.innerWidth < 1400 ? x.standing : "", x.description].filter(Boolean).join(" · ");
			x.summary = `${x.qty} ${x.unit} × ${x.price} €`;
			const twice = x.stocked && !!x.productId && seen.has(x.productId);
			if (x.productId) seen.add(x.productId);
			x.problem = [x.errors.number, x.errors.name, !this.isEditable() || x.errors.name ? "" : x.free ? (x.label.trim() ? "" : this.host.text("rep.lines.freeName")) : !x.productId ? this.host.text("rep.lineMissing", [x.label]) : twice ? this.host.text("rep.lines.twice") : "", x.errors.description, ...(window.innerWidth < 600 ? [x.errors.quantity, x.errors.unitPrice] : [])].filter(Boolean).join(" ");
		});
		const absent = this.isEditable() ? this.absent(rows) : [];
		this.model.setProperty("/absent", absent.length ? this.host.text(absent.length === 1 ? "rep.lines.absentOne" : "rep.lines.absent", [String(absent.length), absent.map((x) => x.name).join(", ")]) : "");
	}
	protected edit(x: Stored): RepairRow {
		return { productId: x.productId, productNumber: x.number, number: x.number, label: x.label ?? x.name, name: x.name || x.label || "", description: x.description, unit: x.unit, taxClass: x.taxClass, stocked: x.stocked, cost: null, qty: showDecimal(x.quantity), price: showDecimal(x.unitPrice, 2), discount: "", net: x.net ?? "0", errors: {} };
	}
	body(x: RepairRow) { return { productId: x.productId, label: x.label.trim().slice(0, 200), ...(x.productId ? {} : { unit: x.unit.trim() }), description: x.description, quantity: parseDecimal(x.qty) || "0", unitPrice: parseDecimal(x.price) || "0" }; }
	protected numbers(x: RepairRow): NumberField[] { return [["quantity", x.qty, 3], ["unitPrice", x.price, 4]]; }
	/** Beträge zu Positionen in beliebigem Stand */
	calculated(rows: RepairRow[]) {
		return request<{ nets: string[]; costs?: (string | null)[]; totals: { margin?: string; marginPercent?: string | null } }>("POST", `${R}/repairs/${this.order!.id}/estimate-calculate`, { items: rows.map((x) => { const { productId, quantity: n, unitPrice } = this.body(x); return { productId, quantity: n, unitPrice }; }) });
	}
	protected async evaluate(rows: RepairRow[], current: () => boolean) {
		const { nets, costs, totals } = await this.calculated(rows);
		if (!current()) return null;
		rows.forEach((x, i) => { x.net = nets[i]; x.cost = costs?.[i] ?? null; });
		return totals;
	}
	protected store(items: object[], headers: Record<string, string>) { return request("PUT", `${R}/repairs/${this.id}/estimate-draft`, { items }, headers); }
	protected reload() { this.started = false; return this.load(this.order!, this.host.mayEstimate()); }
	protected menu(row: RepairRow): MenuEntry[] { return [{ key: "rep.lines.open", icon: "detail-view", press: () => { this.page.open(row, false); } }]; }
	protected async rowsFor({ ID }: Pick<Article, "ID">, n: string): Promise<RepairRow[]> {
		let rows: RepairRow[] = [];
		await this.host.run(async () => { rows = [this.edit(await request<Stored>("GET", `${R}/repairs/${this.order!.id}/estimate-products/${ID}${/^\d{1,11}(\.\d{1,3})?$/.test(n) ? `?quantity=${n}` : ""}`))]; });
		return rows;
	}
	onDetail = (event: { getSource(): unknown }) => { this.page.open(this.row(event), false); };
	orderId() { return this.order!.id; }
}
