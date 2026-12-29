import type { Button$PressEvent } from "sap/m/Button";
import Column from "sap/m/Column";
import ColumnListItem from "sap/m/ColumnListItem";
import type { Input$SuggestEvent, Input$SuggestionItemSelectedEvent } from "sap/m/Input";
import MessageToast from "sap/m/MessageToast";
import ObjectStatus from "sap/m/ObjectStatus";
import type Table from "sap/m/Table";
import Text from "sap/m/Text";
import VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import { toDecimal, toInput } from "../model/supplyFormatter";
import type { Inquiry, InquiryItem, InquirySupplier } from "../model/supplyTypes";
import { request } from "../service/Api";
import docFormatter from "../model/docFormatter";
import { download, fileUrl, preview, quickDocument, type FileRow } from "../service/documents";
import { awardTable, priceTable } from "../service/InquiryTables";
import { etag } from "../service/SupplyDialogs";
import { isOut, mailInquiry, mailState, owesCancellation } from "../service/SupplyMail";
import { newId } from "../service/Timer";
import { path } from "../service/workPage";
import { O, R } from "./OrderBase";
import { openRecord, type Option } from "./RecordDialog";
import SupplyBase from "./SupplyBase";

type Line = Record<string, string>;
type OfferFile = FileRow & { partnerId: string; scanStatus: string };

/**
 * Lieferantenanfrage: Positionen, angefragte Lieferanten, Angebotsvergleich und Bestellung daraus.
 * @namespace nexora.web.controller
 */
export default class SupplierInquiry extends SupplyBase {
	fileFormatter = docFormatter;
	private suggestion: ReturnType<typeof setTimeout> | undefined;
	onInit() {
		this.setJson("l", { term: "", products: [] });
		this.workPage("supplierInquiry", ["infoCard"]);
		this.page("supplierInquiry", "purchase/inquiries", async (q: Inquiry) => {
			const files = this.may("document.read") ? (await request<{ value: OfferFile[] }>("GET", `${R}/documents?objectId=${q.id}`)).value.filter((f) => f.source === "document") : [];
			const write = this.may("purchase.write"), active = write && ["draft", "open"].includes(q.status);
			return {
				steps: q.status === "cancelled" ? null : path(["draft", "quotes", "order"].map((x) => this.text(`mb.inq.step.${x}`)), q.status === "draft" ? 0 : q.status === "ordered" ? 3 : q.quotes ? 2 : 1),
				...this.messages(q, Object.fromEntries(q.suppliers.map((s) => [s.id, s.name]))), active, draft: write && q.status === "draft", open: write && q.status === "open", mayOrder: write && q.status === "open" && q.quotes > 0, compared: q.quotes > 0, references: q.items.flatMap((i) => i.references), cancelMail: write && q.suppliers.some((s) => owesCancellation(q.status, s.mails)), mailed: q.suppliers.every((s) => s.status !== "invited" || s.mails.some(isOut)),
				suppliers: q.suppliers.map((s) => ({ ...s, files: files.filter((f) => f.partnerId === s.supplierId), mayFile: q.status !== "draft" && this.may("document.write"), mailText: s.mails[0] ? `${mailState(this, s.mails[0]).text}, ${this.formatter.dateTime(s.mails[0].createdAt)}` : q.status === "open" ? this.text("pur.mail.notYet") : "–", mailState: s.mails[0] ? mailState(this, s.mails[0]).state : "None", mailTo: s.mails[0]?.recipient ?? "" })),
				items: q.items.map((i) => ({ ...i, entered: toInput(i.quantity), info: [i.productNumber, i.manufacturerNumber && this.text("pur.mpn", [i.manufacturerNumber]), i.description.split("\n")[0]].filter(Boolean).join(" · ") }))
			};
		}, "supplier_inquiry");
		const load = this.reload;
		this.reload = async () => {
			await load();
			if (this.json("d").getProperty("/state") === "ready") this.compare();
		};
	}
	onExit() { clearTimeout(this.suggestion); }
	private inquiry() { return this.doc<Inquiry>(); }
	private act(path: string, body?: object) { return this.post(`purchase/inquiries/${this.key}/${path}`, body, this.inquiry().version); }

	/** Eine Spalte je Lieferant mit Angebot, darunter Ware, Versand und Summe. Auf schmalen Seiten rücken die Lieferanten untereinander. */
	private compare() {
		const table = this.byId("compare") as Table, q = this.inquiry(), offers = q.suppliers.filter((s) => s.status === "quoted");
		table.destroyColumns();
		table.destroyItems();
		const strong = (text: string) => { const t = new Text({ text }); t.addStyleClass("salStrong"); return t; }, muted = (text: string) => { const t = new Text({ text }); t.addStyleClass("nxMuted"); return t; };
		const pair = (top: Control, below: string) => new VBox({ renderType: "Bare", items: [top, ...(below ? [muted(below)] : [])] }), offer = (top: Control, below: string) => { const box = pair(top, below); box.addStyleClass("purOffer"); return box; };
		table.addColumn(new Column({ header: new Text({ text: this.text("pur.product") }) }));
		offers.forEach((s, i) => table.addColumn(new Column({ hAlign: "End", minScreenWidth: `${30 + 12 * i}rem`, demandPopin: true, header: new Text({ text: s.name }) })));
		for (const item of q.items) table.addItem(new ColumnListItem({ cells: [
			pair(strong(`${item.position}. ${item.name}`), [this.sf.amount(item.quantity, item.unit), item.settled && q.status === "open" ? this.text("pur.inq.settled") : ""].filter(Boolean).join(" · ")),
			...offers.map((s) => {
				const p = s.prices.find((x) => x.itemId === item.id);
				if (!p) return muted(this.text("pur.inq.notOffered"));
				const mark = p.awarded ? "pur.inq.awarded" : item.cheapest.includes(s.id) ? "pur.inq.cheapest" : "";
				return offer(mark ? new ObjectStatus({ text: this.sf.price(p.unitPrice), icon: p.awarded ? "sap-icon://cart" : "sap-icon://accept", state: "Success", tooltip: this.text(mark) }) : new Text({ text: this.sf.price(p.unitPrice) }), [this.of.money(p.net), p.availableOn ? this.of.day(p.availableOn) : ""].filter(Boolean).join(" · "));
			})
		] }));
		const row = (key: string, cell: (s: InquirySupplier) => Control) => table.addItem(new ColumnListItem({ cells: [new Text({ text: this.text(key) }), ...offers.map(cell)] }));
		row("pur.inq.goods", (s) => new Text({ text: this.of.money(s.goods) }));
		row("pur.inq.shipping", (s) => new Text({ text: this.of.money(s.shippingCost) }));
		row("pur.inq.total", (s) => offer(s.best ? new ObjectStatus({ text: this.of.money(s.total), icon: "sap-icon://accept", state: "Success", tooltip: this.text("pur.inq.best") }) : strong(this.of.money(s.total)),
			s.expired ? this.text("pur.inq.expired") : s.complete ? (s.best ? this.text("pur.inq.best") : "") : this.text("pur.inq.partial", [String(s.offered), String(q.items.length)])));
	}

	onSupplier(event: { getSource(): Control }) { this.go("partner", this.row<InquirySupplier>(event.getSource()).supplierId); }
	onArticle(event: { getSource(): Control }) { this.go("product", this.row<{ productId: string | null }>(event.getSource()).productId); }
	onNavBack() { this.router().navTo("supplierInquiries"); }
	async onEdit() { await this.after(this.supply.inquiry(this.inquiry())); }
	async onSend() { if (await this.confirm(this.text("pur.inq.sendConfirm"), this.text("pur.inq.send"))) await this.change(() => this.act("send")); }
	async onMail() { if (await mailInquiry(this, this.inquiry())) await this.reload(); }
	async onCancel() {
		if (await this.confirm(this.text("pur.inq.cancelConfirm"), this.text("pur.inq.cancel"))) await this.change(() => this.act("cancel"));
		if (this.inquiry().suppliers.some((s) => owesCancellation(this.inquiry().status, s.mails))) await this.onMail();
	}

	// ── Positionen: jede Änderung wird gleich gesichert ──
	private save(items: object[]) { return this.change(() => request("PUT", `${R}/purchase/inquiries/${this.key}/items`, { items }, etag(this.inquiry().version))); }
	private kept() { return (this.inquiry().items as (InquiryItem & { entered: string })[]).map((i) => ({ id: i.id, quantity: toDecimal(i.entered) })); }
	onSuggest(event: Input$SuggestEvent) {
		const term = (event.getParameter("suggestValue") ?? "").trim();
		clearTimeout(this.suggestion);
		this.suggestion = setTimeout(async () => {
			const query = new URLSearchParams({ $select: "ID,Number,Name", $top: "20", $filter: "Active eq true", ...(term ? { $search: term } : {}) });
			try { this.patchModel("l", { products: (await request<{ value: object[] }>("GET", `${O}/Products?${query.toString()}`)).value }); } catch (e) { this.showError(e); }
		}, 250);
	}
	onProduct(event: Input$SuggestionItemSelectedEvent) {
		const id = event.getParameter("selectedItem")?.getKey();
		if (!id) return;
		event.getSource().setValue("");
		void this.save([...this.kept(), { productId: id, quantity: "1" }]);
	}
	onQuantity() { void this.save(this.kept()); }
	onRemoveItem(event: Button$PressEvent) { const { id } = this.row<InquiryItem>(event.getSource()); void this.save(this.kept().filter((i) => i.id !== id)); }
	onAddFree() {
		void this.after(openRecord(this, {
			title: this.text("sal.addFree"), saveText: this.text("pur.inq.add"), data: { name: "", manufacturerNumber: "", quantity: "1", unit: "Stück", description: "" },
			fields: [{ name: "name", label: "pur.product", required: true }, { name: "manufacturerNumber", label: "pur.manufacturerNumber", maxLength: 100 }, { name: "quantity", label: "pur.quantity", type: "number", required: true }, { name: "unit", label: "pur.unit", maxLength: 20 }, { name: "description", label: "description", type: "area" }],
			save: (v) => {
				if (!(v.name as string).trim()) throw this.supply.invalid("name");
				if (["", "0"].includes(toDecimal(v.quantity as string))) throw this.supply.invalid("quantity");
				return request("PUT", `${R}/purchase/inquiries/${this.key}/items`, { items: [...this.kept(), { name: v.name, manufacturerNumber: v.manufacturerNumber, unit: v.unit, description: v.description, quantity: toDecimal(v.quantity as string) }] }, etag(this.inquiry().version));
			}
		}));
	}

	// ── Lieferanten und Angebote ──
	onAddSupplier() {
		void (async () => {
			let suppliers: Option[] = [];
			const there = this.inquiry().suppliers.map((s) => s.supplierId);
			if (!(await this.run(async () => { suppliers = (await this.supply.suppliers()).filter((s) => !there.includes(s.key)); }))) return;
			await this.after(openRecord(this, {
				title: this.text("pur.inq.addSupplier"), saveText: this.text("pur.inq.add"), data: { supplierIds: [] }, fields: [{ name: "supplierIds", label: "pur.inq.suppliers", type: "multi", options: suppliers, required: true }],
				save: (v) => { if (!(v.supplierIds as string[]).length) throw this.supply.invalid("supplierIds"); return this.act("suppliers", { supplierIds: v.supplierIds }); }
			}));
		})();
	}
	onRemoveSupplier(event: Button$PressEvent) { const s = this.row<InquirySupplier>(event.getSource()); void this.change(() => request("DELETE", `${R}/purchase/inquiries/${this.key}/suppliers/${s.id}`, undefined, etag(this.inquiry().version))); }
	/** Angebot des Lieferanten als Datei zur Anfrage legen */
	onFile(event: Button$PressEvent) {
		const s = this.row<InquirySupplier>(event.getSource()), q = this.inquiry();
		void quickDocument(this, { title: this.text("pur.inq.fileTitle", [s.name, q.number]).slice(0, 200), classKey: "business_letter", partnerId: s.supplierId, link: { type: "supplier_inquiry", id: q.id } }).then((ok) => { if (ok) void this.reload(); });
	}
	onOpenFile(event: { getSource(): unknown }) {
		const f = this.row<OfferFile>(event.getSource() as Control);
		if (docFormatter.previewable(f.mimeType, f.scanStatus)) preview(this, f, fileUrl(f)); else download(fileUrl(f));
	}
	onPdf(event: Button$PressEvent) { this.open(`${R}/purchase/inquiries/${this.key}/suppliers/${this.row<InquirySupplier>(event.getSource()).id}/pdf`); }
	onQuote(event: Button$PressEvent) {
		const s = this.row<InquirySupplier>(event.getSource()), q = this.inquiry(), days = [...new Set(s.prices.map((p) => p.availableOn ?? ""))], shared = days.length === 1 ? days[0] : "";
		let before = shared;
		void this.after(openRecord(this, {
			title: `${this.text(s.status === "quoted" ? "pur.inq.quoteEdit" : "pur.inq.quote")}: ${s.name}`, saveText: this.text("save"), wide: true,
			data: {
				declined: s.status === "declined", quoteNumber: s.quoteNumber, validUntil: s.validUntil ?? "", shippingCost: s.status === "quoted" ? toInput(s.shippingCost, 2) : "", availableOn: shared, note: s.note,
				items: q.items.map((i) => { const p = s.prices.find((x) => x.itemId === i.id); return { id: i.id, name: `${i.position}. ${i.name}`, amount: this.sf.amount(i.quantity, i.unit), unitPrice: p ? toInput(p.unitPrice, 2) : "", availableOn: p?.availableOn ?? "" }; })
			},
			fields: [
				{ name: "quoteNumber", label: "pur.inq.quoteNumber", maxLength: 100, visible: "!${r>/declined}" }, { name: "validUntil", label: "pur.inq.validUntil", type: "date", visible: "!${r>/declined}" }, { name: "shippingCost", label: "pur.inq.shippingNet", type: "number", visible: "!${r>/declined}" },
				{ name: "availableOn", label: "pur.inq.availableAll", type: "date", visible: "!${r>/declined}" }, { name: "note", label: "pur.internalNote", type: "area" }, { name: "declined", label: "pur.inq.answer", type: "check", hint: "pur.inq.declined" }
			],
			extra: [priceTable(this)],
			// Der gemeinsame Liefertag gilt für alle Zeilen, die keinen eigenen haben
			changed: (name, model) => {
				if (name !== "availableOn") return;
				const day = model.getProperty("/availableOn") as string;
				model.setProperty("/items", (model.getProperty("/items") as Line[]).map((i) => (!i.availableOn || i.availableOn === before ? { ...i, availableOn: day } : i)));
				before = day;
			},
			save: (v) => {
				const url = `${R}/purchase/inquiries/${q.id}/suppliers/${s.id}/quote`, stand = etag(q.version);
				if (v.declined) return request("PUT", url, { declined: true, note: v.note }, stand);
				const rows = (v.items as Line[]).map((x, index) => ({ x, index })).filter(({ x }) => x.unitPrice.trim());
				if (!rows.length) throw this.supply.invalid("items/0/unitPrice", "pur.inq.noPrice");
				return this.supply.mapped(rows.map((r) => r.index), () => request("PUT", url, {
					quoteNumber: v.quoteNumber, validUntil: v.validUntil || null, shippingCost: toDecimal(v.shippingCost as string) || "0", note: v.note, prices: rows.map(({ x }) => ({ itemId: x.id, unitPrice: toDecimal(x.unitPrice), availableOn: x.availableOn || null }))
				}, stand), "prices");
			}
		}));
	}
	async onOrder() {
		const q = this.inquiry(), offers = q.suppliers.filter((s) => s.offered > 0), operationId = newId(), single = offers.length === 1;
		const picks = (from: string) => q.items.map((i) => {
			const able = offers.filter((s) => s.prices.some((p) => p.itemId === i.id));
			return from === "cheapest" ? (able.find((s) => i.cheapest.includes(s.id)) ?? able[0])?.id ?? "" : able.some((s) => s.id === from) ? from : "";
		});
		const start = (offers.find((s) => s.best) ?? (single ? offers[0] : undefined))?.id ?? "cheapest", chosen = picks(start);
		let orders: { id: string; number: string }[] = [];
		const saved = await openRecord(this, {
			title: `${this.text("pur.inq.order")}: ${q.number}`, saveText: this.text("pur.inq.orderNow"), wide: true,
			data: {
				from: start, note: "",
				items: q.items.map((i, k) => ({ id: i.id, name: `${i.position}. ${i.name}`, amount: this.sf.amount(i.quantity, i.unit), pick: chosen[k], options: [{ key: "", text: this.text("pur.inq.skip") }, ...offers.flatMap((s) => { const p = s.prices.find((x) => x.itemId === i.id); return p ? [{ key: s.id, text: `${s.name} · ${this.sf.price(p.unitPrice)}` }] : []; })] }))
			},
			fields: [
				{ name: "from", label: "pur.inq.orderAt", type: "select", required: true, options: [...offers.map((s) => ({ key: s.id, text: `${s.name} · ${this.of.money(s.total)}${s.complete ? "" : ` (${this.text("pur.inq.partial", [String(s.offered), String(q.items.length)])})`}` })), ...(single ? [] : [{ key: "cheapest", text: this.text("pur.inq.perItem") }])] },
				{ name: "note", label: "pur.inq.awardNote", hint: "pur.inq.awardHint", maxLength: 2000 }
			],
			extra: [awardTable(this)],
			changed: (name, model) => { if (name === "from") { const next = picks(model.getProperty("/from") as string); model.setProperty("/items", (model.getProperty("/items") as Line[]).map((i, k) => ({ ...i, pick: next[k] }))); } },
			save: async (v) => {
				const awards = (v.items as Line[]).filter((i) => i.pick).map((i) => ({ itemId: i.id, invitationId: i.pick }));
				if (!awards.length) throw this.supply.invalid("from", "pur.inq.nothingChosen");
				orders = (await request<{ orders: typeof orders }>("POST", `${R}/purchase/inquiries/${q.id}/order`, { operationId, note: v.note, awards }, etag(q.version))).orders;
			}
		});
		if (!saved) return;
		MessageToast.show(this.text("pur.request.created", [orders.map((o) => o.number).join(", ")]));
		if (orders.length === 1) this.router().navTo("purchaseOrder", { id: orders[0].id });
		else await this.reload();
	}
}
