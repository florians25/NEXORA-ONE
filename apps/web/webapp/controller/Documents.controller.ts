import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { request } from "../service/Api";
import { download, fileUrl, openFile, type DocumentPage, type FileRow } from "../service/documents";
import DocBase, { D } from "./DocBase";

const FILTERS = ["q", "class", "source", "visibility", "state", "from", "to", "sort", "partnerId", "objectId"];
const SOURCES = ["document", "attachment", "service_report", "sales_file", "supply_pdf", "invoice", "dunning", "einvoice_inbound", "supplier_invoice_file", "supply_reply_file", "bank_statement", "payment_run", "receipt"];

/**
 * Gemeinsame Suche über abgelegte Dokumente und Belegdateien. Filter stehen in der Adresse.
 * @namespace nexora.web.controller
 */
export default class Documents extends DocBase {
	private query: Record<string, string> = {};
	private ticket = 0;

	onInit() {
		const any = { key: "", text: this.text("doc.any") };
		this.setJson("d", {
			value: [], count: 0, more: false, loading: true, filter: {}, overview: {}, classes: [any], sources: [any, ...this.options("doc.source.", SOURCES)],
			states: [any, ...this.options("doc.state.", ["hold", "expired", "blocked"])], sorts: this.options("doc.sort.", ["", "date", "title", "retention"]), visibilities: [any, ...this.options("doc.visibility.", ["internal", "customer"])]
		});
		this.onRoute("documents", (_a, q) => {
			this.query = Object.fromEntries(FILTERS.filter((f) => q[f]).map((f) => [f, q[f]]));
			this.json("d").setProperty("/filter", { q: "", class: "", source: "", visibility: "", state: "", from: "", to: "", sort: "", ...this.query });
			this.json("d").setProperty("/narrowed", !!(this.query.partnerId || this.query.objectId));
			void this.load();
			void this.overview();
		});
	}
	private url(skip = 0) { return `${D}?${new URLSearchParams({ ...this.query, ...(skip ? { skip: String(skip) } : {}) }).toString()}`; }
	private async load() {
		const model = this.json("d"), ticket = ++this.ticket;
		model.setProperty("/loading", true);
		await this.run(async () => {
			const page = await request<DocumentPage>("GET", this.url());
			if (ticket === this.ticket) this.patch(model, { value: page.value, count: page.count, more: page.count > page.value.length }); // spätere Suche gewinnt
		});
		if (ticket === this.ticket) model.setProperty("/loading", false);
	}
	private async overview() {
		await this.run(async () => {
			const o = await request<{ classes: { key: string; name: string }[] }>("GET", `${D}/overview`);
			this.patch(this.json("d"), { overview: o, classes: [{ key: "", text: this.text("doc.any") }, ...o.classes.map((c) => ({ key: c.key, text: c.name }))] });
		});
	}
	onMore() {
		void this.run(async () => {
			const model = this.json("d"), value = model.getProperty("/value") as FileRow[], page = await request<DocumentPage>("GET", this.url(value.length));
			this.patch(model, { value: [...value, ...page.value], more: page.count > value.length + page.value.length });
		});
	}
	private go(query: Record<string, string>) { this.router().navTo("documents", { "?query": Object.fromEntries(Object.entries(query).filter(([, v]) => v)) }); }
	onFilter() { this.go({ ...this.query, ...(this.json("d").getProperty("/filter") as Record<string, string>) }); }
	onReset() { this.go({}); }
	/** Kennzahl setzt genau diesen Filter */
	onKpi(event: { getSource(): { data(key: string): unknown } }) { const [key, value] = String(event.getSource().data("filter")).split("="); this.go(key ? { [key]: value } : {}); }
	onOpen(event: ListItemBase$PressEvent) { openFile(this.row<FileRow>(event, "d")); }
	onPreview(event: { getSource(): unknown }) { const f = this.row<FileRow>(event, "d"); this.preview(f, fileUrl(f)); }
	onDownload(event: { getSource(): unknown }) { download(fileUrl(this.row<FileRow>(event, "d"))); }
	onNew() { void this.create(null).then((id) => { if (id) this.router().navTo("document", { id }); }); }
}
