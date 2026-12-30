import type { ListBase$SelectionChangeEvent } from "sap/m/ListBase";
import HashChanger from "sap/ui/core/routing/HashChanger";
import { flowTexts } from "../service/documentFlow";
import { request } from "../service/Api";
import FinanceBase, { F, I, match, total, type List } from "./FinanceBase";

interface Item { id: string; version: number; name: string; quantity: string; unit: string; unitPrice: string; description: string; serviceFrom: string | null; serviceTo: string | null; netAmount: string; status: string; blockReason: string; invoiceId: string | null; parts: number; selected?: boolean }
interface Group { key: string; partnerId: string; partnerName: string; referenceType: string; referenceId: string | null; referenceLabel: string; route: string | null; items: Item[]; customerRefs: { orderNo: string; user: string; costCenter: string } | null }
/** Zeile der Tabelle: ein Vorgang mit Summe oder, aufgeklappt, eine Leistung darin */
interface Row { group: boolean; key: string; id?: string; title: string; route?: string | null; selected: boolean }

/**
 * Fakturavorrat: je Kunde und Vorgang eine Zeile, von dort in einem Schritt zum Rechnungsentwurf.
 * @namespace nexora.web.controller
 */
export default class FinBillables extends FinanceBase {
	private all: Group[] = [];
	private shown: Group[] = [];
	private readonly expanded = new Set<string>();

	onInit() {
		this.setJson("b", { q: "", state: "open", rows: [], selectable: true, allOpen: false, count: 0, partners: 0, selectedNet: "0.00", net: "0.00", loading: true });
		this.json("b").setSizeLimit(10000);
		this.onRoute("finBillables", (_a, q) => { if (q.q !== undefined) this.json("b").setProperty("/q", q.q); void this.load(); });
	}
	onRefresh() { void this.load(); }
	private async load() {
		this.json("b").setProperty("/loading", true);
		await this.run(async () => {
			this.all = (await request<List<Omit<Group, "key">>>("GET", `${F}/billables`)).value.map((g) => ({ ...g, key: `${g.partnerId}/${g.referenceType}/${g.referenceId ?? ""}/${g.referenceLabel}` }));
			this.onSearch();
		});
		this.json("b").setProperty("/loading", false);
	}
	private sourceText(g: Group) {
		if (!g.referenceType) return g.referenceLabel;
		const { typeText } = flowTexts(this, { type: g.referenceType, variant: null, status: "" });
		return !g.referenceLabel || g.referenceLabel.startsWith(typeText) ? g.referenceLabel || typeText : `${typeText} ${g.referenceLabel}`;
	}
	onSearch() {
		const { q, state } = this.json("b").getData() as { q: string; state: string }, term = q.trim().toLowerCase();
		const hit = (g: Group, i: Item) => `${g.partnerName} ${this.sourceText(g)} ${this.refsText(g)} ${i.name} ${i.description}`.toLowerCase().includes(term);
		this.shown = this.all.map((g) => ({ ...g, items: g.items.filter((i) => (!state || i.status === state) && (!term || hit(g, i))) })).filter((g) => g.items.length);
		// Was nicht mehr zu sehen ist, wird auch nicht berechnet
		const visible = new Set(this.shown.flatMap((g) => g.items.map((i) => i.id)));
		for (const g of this.all) for (const i of g.items) if (!visible.has(i.id)) i.selected = false;
		this.build();
	}
	/** Bestellnummer, Anwender und Kostenstelle des Kunden */
	private refsText(g: Group) {
		const r = g.customerRefs;
		return r ? ([["fin.orderReference", r.orderNo], ["rep.customerUser", r.user], ["rep.customerCostCenter", r.costCenter]] as const).filter(([, v]) => v).map(([k, v]) => `${this.text(k)}: ${v}`).join(" · ") : "";
	}
	private build() {
		const days = (list: (string | null)[]) => list.filter((d): d is string => !!d).sort();
		const rows = this.shown.flatMap((g): Row[] => {
			const open = g.items.filter((i) => i.status === "open"), expanded = this.expanded.has(g.key), n = g.items.length;
			const head = {
				group: true, key: g.key, title: g.partnerName, route: g.route, sourceText: this.sourceText(g), refsText: this.refsText(g), expanded, from: days(g.items.map((i) => i.serviceFrom))[0] ?? null, to: days(g.items.map((i) => i.serviceTo ?? i.serviceFrom)).pop() ?? null,
				volume: n === 1 ? this.text("fin.billable.service") : this.text("fin.billable.services", [String(n)]), net: total(g.items.map((i) => i.netAmount)), billable: open.length > 0, selected: open.length > 0 && open.every((i) => i.selected)
			};
			return [head, ...(expanded ? g.items.map((i) => ({
				...i, group: false, key: g.key, title: i.name, from: i.serviceFrom, to: i.serviceTo, net: i.netAmount, selected: !!i.selected, negative: i.quantity.startsWith("-"),
				volume: `${this.ff.quantity(i.quantity)} ${i.unit} × ${this.ff.price(i.unitPrice)}`, stateText: [this.text(`fin.billable.${i.status}`), i.blockReason].filter(Boolean).join(": ")
			})) : [])];
		});
		const chosen = this.selected(), partners = new Set(chosen.map((x) => x.group.partnerId)), n = chosen.length;
		const [only] = chosen, rest = partners.size === 1 && this.shown.some((g) => g.partnerId === only.group.partnerId && g.items.some((i) => i.status === "open" && !i.selected));
		this.patch(this.json("b"), {
			rows, net: total(this.shown.flatMap((g) => g.items.map((i) => i.netAmount))), selectable: this.shown.some((g) => g.items.some((i) => i.status === "open")), allOpen: this.shown.length > 0 && this.shown.every((g) => this.expanded.has(g.key)),
			count: n, countText: n === 1 ? this.text("fin.billable.service") : this.text("fin.billable.services", [String(n)]), partners: partners.size, selectedNet: total(chosen.map((x) => x.item.netAmount)), allOfText: rest ? this.text("fin.billable.allOf", [only.group.partnerName]) : ""
		});
	}
	private group(key: string) { return this.shown.find((g) => g.key === key)!; }
	private selected() { return this.shown.flatMap((group) => group.items.filter((i) => i.selected && i.status === "open").map((item) => ({ item, group }))); }
	onToggle(event: { getSource(): unknown }) {
		const { group, key } = this.row<Row>(event, "b");
		if (!group) return;
		if (!this.expanded.delete(key)) this.expanded.add(key);
		this.build();
	}
	onExpandAll() {
		const open = !(this.json("b").getProperty("/allOpen") as boolean);
		for (const g of this.shown) if (open) this.expanded.add(g.key); else this.expanded.delete(g.key);
		this.build();
	}
	/** Die Zeile eines Vorgangs steht für alle seine offenen Leistungen */
	onSelect(event: ListBase$SelectionChangeEvent) {
		const on = event.getParameter("selected")!;
		for (const line of event.getParameter("listItems") ?? []) {
			const row = line.getBindingContext("b")!.getObject() as Row;
			for (const i of this.group(row.key).items) if (row.group || i.id === row.id) i.selected = on && i.status === "open";
		}
		this.build();
	}
	onAllOf() {
		const { partnerId } = this.selected()[0].group;
		for (const g of this.shown) if (g.partnerId === partnerId) for (const i of g.items) i.selected = i.status === "open";
		this.build();
	}
	/** Bezug nur übernehmen, wenn alle Zeilen denselben haben */
	private body(chosen = this.selected()) {
		const [{ group }] = chosen, same = chosen.every((x) => x.group === group);
		return { partnerId: group.partnerId, billableItemIds: chosen.map((x) => x.item.id), title: same ? group.referenceLabel : "", ...(same && group.referenceId ? { reference: { type: group.referenceType, id: group.referenceId, label: group.referenceLabel } } : {}) };
	}
	async onPreview() {
		await this.run(async () => {
			this.setJson("v", await request<object>("POST", `${I}/preview`, this.body()));
			await this.openDialog("FinPreview");
		});
	}
	private async create(body: object) {
		await this.run(async () => {
			const { id } = await request<{ id: string }>("POST", I, body);
			this.router().navTo("finInvoice", { id });
		});
	}
	onCreate() { void this.create(this.body()); }
	/** In einem Schritt: alle offenen Leistungen dieser Zeile */
	onBill(event: { getSource(): unknown }) {
		const group = this.group(this.row<Row>(event, "b").key);
		void this.create(this.body(group.items.filter((i) => i.status === "open").map((item) => ({ item, group }))));
	}
	onOpenSource(event: { getSource(): unknown }) { HashChanger.getInstance().setHash(this.row<Row>(event, "b").route!); }
	/** Nur einen Teil abrechnen: die Zeile behält die Teilmenge, der Rest bleibt als eigene Zeile offen */
	onSplit(event: { getSource(): unknown }) {
		const item = this.row<Item>(event, "b");
		void this.ask({
			title: this.text("fin.splitTitle", [item.name]), numbers: ["quantity"], saveText: this.text("fin.split"), data: { quantity: "", hint: this.text("fin.splitHint", [`${this.ff.quantity(item.quantity)} ${item.unit}`]) },
			fields: [{ name: "hint", label: "fin.important", type: "strip", hint: "info" }, { name: "quantity", label: "fin.splitQuantity", type: "number", required: true }],
			save: (v) => request("POST", `${F}/billables/${item.id}/split`, { quantity: v.quantity }, match(item))
		}).then((ok) => { if (ok) void this.load(); });
	}
	onJoin(event: { getSource(): unknown }) { const item = this.row<Item>(event, "b"); void this.run(() => request("POST", `${F}/billables/${item.id}/join`, undefined, match(item))).then((ok) => { if (ok) void this.load(); }); }
	onBlock(event: { getSource(): unknown }) {
		const item = this.row<Item>(event, "b"), send = (reason: string) => request("POST", `${F}/billables/${item.id}/block`, { reason }, match(item));
		if (item.status === "blocked") void this.run(() => send("")).then((ok) => { if (ok) void this.load(); });
		else void this.reason(this.text("fin.block"), send).then((ok) => { if (ok) void this.load(); });
	}
}
