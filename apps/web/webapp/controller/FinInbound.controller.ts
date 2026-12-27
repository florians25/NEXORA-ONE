import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { request } from "../service/Api";
import FinanceBase, { F, match, type List, type Versioned } from "./FinanceBase";

interface Inbound extends Versioned { status: string; supplierId: string | null; supplierName: string | null; content: { seller: { name: string } } }
/** Einheiten mit eigener Beschriftung; andere Codes erscheinen unverändert */
const UNITS = ["HUR", "C62", "LS", "DAY", "MON", "MTR", "KGM"];

/**
 * @namespace nexora.web.controller
 */
export default class FinInbound extends FinanceBase {
	private id = "";
	channel = (value: string | null) => (value ? this.text(`fin.channel.${value}`) : "");
	unit = (code: string | null) => (code && UNITS.includes(code) ? this.text(`fin.unit.${code}`) : (code ?? ""));

	onInit() {
		this.setJson("e", { list: [], x: null, open: false, loading: true });
		this.onRoute("finInbound", (_a, q) => { this.id = q.id ?? ""; void this.load(); });
	}
	private async load() {
		await this.run(async () => {
			const [list, x] = await Promise.all([request<List<object>>("GET", `${F}/einvoices`), this.id ? request<Inbound>("GET", `${F}/einvoices/${this.id}`) : null]);
			this.patch(this.json("e"), { list: list.value, x, open: x?.status === "new" && this.may("purchase.write") });
		});
		this.json("e").setProperty("/loading", false);
	}
	private current() { return this.json("e").getProperty("/x") as Inbound; }
	private show(id: string) { this.router().navTo("finInbound", { "?query": { id } }); }
	onOpen(event: ListItemBase$PressEvent) { this.show(this.row<Versioned>(event, "e").id); }
	onCloseOne() { this.router().navTo("finInbound", {}); }
	onOriginal() { void this.openFile(`${F}/einvoices/${this.current().id}/original`); }
	async onUpload() {
		const file = await this.pickFile(".xml,.pdf");
		if (!file) return;
		await this.run(async () => {
			const r = await request<{ id: string; created: boolean }>("POST", `${F}/einvoices?fileName=${encodeURIComponent(file.name)}`, file, { "Content-Type": "application/octet-stream" });
			this.toast(r.created ? "saved" : "fin.alreadyReceived");
			this.show(r.id);
		});
		await this.load();
	}
	/** Eingegangene Nachrichten, deren Anhänge E-Rechnungen sein können */
	onMail() {
		void (async () => {
			let mails: { id: string; from: string; subject: string; attachmentCount: number }[] = [];
			if (!(await this.run(async () => { mails = (await request<List<(typeof mails)[number]>>("GET", "/api/v1/communication/inbound")).value.filter((m) => m.attachmentCount > 0); }))) return;
			if (!mails.length) { MessageBox.information(this.text("fin.noMailAttachments")); return; }
			let value: { id?: string; fileName: string; error?: string }[] = [];
			const ok = await this.ask({
				title: this.text("fin.fromMail"), saveText: this.text("fin.acceptFiles"), data: { mail: mails[0].id }, fields: [{ name: "mail", label: "fin.message", type: "select", options: mails.map((m) => ({ key: m.id, text: `${m.from}: ${m.subject}` })) }],
				save: async (v) => { ({ value } = await request<{ value: typeof value }>("POST", `${F}/einvoices/from-mail/${v.mail as string}`)); }
			});
			const failed = value.filter((x) => x.error).map((x) => x.fileName), first = value.find((x) => x.id);
			if (failed.length) MessageBox.warning(this.text("fin.filesFailed", [failed.join(", ")]));
			if (ok && first) this.show(first.id!);
		})();
	}
	onAccept() {
		const x = this.current();
		let result = { matched: 0, lines: 0 };
		void this.ask({
			title: this.text("fin.acceptInvoice"), saveText: this.text("fin.acceptInvoice"), data: { hint: this.text("fin.acceptHint"), supplierId: x.supplierId ?? "", partnerName: x.supplierName ?? "" }, fields: [{ name: "supplierId", label: "fin.supplier", type: "partner", required: true }, { name: "hint", label: "fin.important", type: "strip" }],
			save: async (v) => { result = await request<typeof result>("POST", `${F}/einvoices/${x.id}/accept`, { supplierId: v.supplierId }, match(x)); }
		}).then((ok) => { if (!ok) return; if (result.matched) MessageToast.show(this.text("fin.matchedLines", [String(result.matched), String(result.lines)])); else this.toast(); void this.load(); });
	}
	onReject() { const x = this.current(); void this.reason(this.text("fin.rejectInvoice"), (reason) => request("POST", `${F}/einvoices/${x.id}/reject`, { reason }, match(x))).then((ok) => { if (ok) void this.load(); }); }
}
