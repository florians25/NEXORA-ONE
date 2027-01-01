import type Input from "sap/m/Input";
import type { Input$SuggestEvent, Input$SuggestionItemSelectedEvent } from "sap/m/Input";
import type Control from "sap/ui/core/Control";
import { price, quantity, toDecimal, toInput } from "../model/supplyFormatter";
import { request } from "../service/Api";
import { printPrices } from "../service/labels";
import { R } from "./OrderBase";
import PromotionBase, { P, type Promotion as Head } from "./PromotionBase";
import { openRecord, type Field, type Option } from "./RecordDialog";

interface Item {
	id: string; productId: string; number: string; plu: string; gtin: string; name: string; unit: string; group: string; gross: string; regular: string; lowest: string; percent: string; planned: string | null; available: string | null; problem: string | null; conflict: string | null;
}
type Doc = Head & { items: Item[] };
const ENDINGS = ["", "99", "95", "90", "00"];

/**
 * Eine Aktion: Kopfdaten, Artikel mit Angebotspreisen, Freigabe und Auswertung.
 * @namespace nexora.web.controller
 */
export default class Promotion extends PromotionBase {
	/** Der Bericht steht auf zwei Seiten und kommt deshalb aus einem Fragment. */
	private ready: Promise<void>;
	private typing: ReturnType<typeof setTimeout> | undefined;

	onInit() {
		this.setJson("rep", { rows: [], totals: {} });
		this.setJson("add", { code: "", productId: "", kind: "percent", value: "10", ending: "99", products: [] });
		this.workPage("promotion", ["infoCard"], [], false);
		this.ready = this.work!.place("PromotionReport", "reportHost");
		this.page("promotion", "cash/promotions", async (a: Doc) => {
			const draft = a.status === "draft", manage = this.may("cash.manage");
			this.json("rep").setData({ rows: [], totals: {} });
			if (a.status === "active" || a.status === "ended") { await this.ready; await this.loadReport(`${P}/${a.id}/report`); }
			return {
				...this.statusOf(a.status), span: this.span(a.validFrom, a.validTo), draft, manage, edit: draft && manage, reported: a.status === "active" || a.status === "ended",
				releasedText: a.releasedAt ? `${a.releasedBy}, ${this.formatter.dateTime(a.releasedAt)}` : "–",
				items: a.items.map((i) => ({
					...i, numbers: [i.number, i.plu && `PLU ${i.plu}`, i.group].filter(Boolean).join(" · "), percentText: `${quantity(i.percent)} %`,
					stockText: i.planned ? this.text("promo.stockOf", [quantity(i.available), quantity(i.planned)]) : quantity(i.available),
					hint: [i.problem ? this.text(`promo.problem.${i.problem}`) : "", i.conflict ? this.text("promo.conflict", [i.conflict]) : ""].filter(Boolean).join(" ")
				}))
			};
		});
	}
	onNavBack() { this.router().navTo("promotions"); }
	private version() { return this.doc<Doc>().version; }
	private send(method: string, path: string, body?: object) { return request(method, `${P}/${this.key}${path}`, body, { "If-Match": `W/"${this.version()}"` }); }

	// ── Kopf ──
	onEdit() { void this.after(this.editPromotion(this.doc<Doc>())); }
	onCopy() { void this.editPromotion(undefined, this.doc<Doc>()).then((id) => { if (id) this.router().navTo("promotion", { id }); }); }
	async onRelease() {
		const a = this.doc<Doc & { span: string }>();
		if (await this.confirm(this.text("promo.releaseConfirm", [String(a.items.length), a.span]), this.text("promo.release"))) await this.change(() => this.send("POST", "/release"));
	}
	async onEnd() {
		const planned = this.doc<Doc>().status === "planned";
		if (await this.confirm(this.text(planned ? "promo.withdrawConfirm" : "promo.endConfirm"), this.text(planned ? "promo.withdraw" : "promo.end"))) await this.change(() => this.send("POST", "/end"));
	}
	async onDelete() {
		if (await this.confirm(this.text("promo.deleteConfirm", [this.doc<Doc>().title]), this.text("delete")) && await this.run(() => this.send("DELETE", ""))) { this.toast(); this.onNavBack(); }
	}
	onLabels() { void printPrices(this, this.doc<Doc>().items.map((i) => i.productId)); }
	onOwnScanList() { this.showScanList({ promotionId: this.key }); }

	// ── Artikel ──
	onSuggest(event: Input$SuggestEvent) {
		const q = (event.getParameter("suggestValue") ?? "").trim();
		clearTimeout(this.typing);
		if (q.length < 2) return;
		this.typing = setTimeout(() => void request<{ value: { id: string; name: string; number: string }[] }>("GET", `${R}/cash/products?${new URLSearchParams({ q }).toString()}`)
			.then((r) => this.json("add").setProperty("/products", r.value), (e: unknown) => this.showError(e)), 250);
	}
	onSuggested(event: Input$SuggestionItemSelectedEvent) { this.json("add").setProperty("/productId", event.getParameter("selectedItem")?.getKey() ?? ""); }
	onTyped() { this.json("add").setProperty("/productId", ""); }
	async onAdd() {
		const add = this.json("add"), { code, productId, kind, value, ending } = add.getData() as Record<string, string>, field = this.byId("code") as Input;
		if (!code.trim()) { field.focus(); return; }
		const done = await this.change(() => this.send("POST", "/items", { ...(productId ? { productIds: [productId] } : { code: code.trim() }), ...this.pricing(kind, value, ending) }));
		if (done) this.patchModel("add", { code: "", productId: "", products: [] });
		field.focus();
	}
	private pricing(kind: string, value: string, ending: string) { return kind === "gross" ? { gross: toDecimal(value) } : { percent: toDecimal(value), ...(ending ? { ending } : {}) }; }
	async onAddGroup() {
		let groups: Option[] = [];
		if (!(await this.run(async () => { groups = await this.groups(); }))) return;
		const last = this.json("add").getData() as Record<string, string>;
		await this.after(openRecord(this, {
			title: this.text("promo.addGroup"), saveText: this.text("promo.add"), data: { groupId: groups[0]?.key ?? "", percent: last.kind === "percent" ? last.value : "10", ending: last.ending },
			fields: [
				{ name: "groupId", label: "sal.group", type: "select", options: groups, required: true }, { name: "percent", label: "promo.percent", type: "number", required: true },
				{ name: "ending", label: "promo.ending", type: "select", options: ENDINGS.map((key) => ({ key, text: key ? this.text("promo.ending.at", [key]) : this.text("promo.ending.none") })) }
			],
			save: (v) => this.send("POST", "/items", { groupId: v.groupId, ...this.pricing("percent", v.percent as string, v.ending as string) })
		}));
	}
	onItem(event: { getSource(): Control }) {
		const i = this.row<Item>(event.getSource()), fields: Field[] = [
			{ name: "info", label: "promo.note", type: "strip" }, { name: "gross", label: "promo.price", type: "number", required: true }, { name: "planned", label: "promo.planned", type: "number", hint: "promo.plannedHint" }
		];
		void this.after(openRecord(this, {
			title: i.name, fields, data: { info: this.text("promo.itemInfo", [price(i.regular), price(i.lowest)]), gross: toInput(i.gross, 2), planned: toInput(i.planned) },
			save: (v) => this.send("PATCH", `/items/${i.id}`, { gross: toDecimal(v.gross), planned: v.planned ? toDecimal(v.planned) : null })
		}));
	}
	onRemove(event: { getSource(): Control }) { const i = this.row<Item>(event.getSource()); void this.change(() => this.send("DELETE", `/items/${i.id}`)); }
}
