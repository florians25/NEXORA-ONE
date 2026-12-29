import type { Button$PressEvent } from "sap/m/Button";
import CheckBox from "sap/m/CheckBox";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type SearchField from "sap/m/SearchField";
import type { SearchField$SearchEvent } from "sap/m/SearchField";
import Title from "sap/m/Title";
import VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import InvisibleMessage from "sap/ui/core/InvisibleMessage";
import { InvisibleMessageMode } from "sap/ui/core/library";
import inventoryFormatter from "../model/inventoryFormatter";
import { scanCodes, type Said } from "../service/camera";
import { request, invalid } from "../service/Api";
import { INV } from "../service/InventoryDialogs";
import { etag } from "../service/SupplyDialogs";
import { path } from "../service/workPage";
import { openRecord } from "./RecordDialog";
import SupplyBase from "./SupplyBase";

interface Item { id: string; version: number; ciId: string | null; expected: boolean; number: string; name: string; type: string; serial: string; site: string; room: string; result: string; foundSite: string; foundRoom: string; note: string; applied: boolean; countedBy: string }
interface Count { id: string; version: number; number: string; partnerId: string; status: string; siteId: string | null; site: string; items: Item[]; sites: { id: string; name: string }[] }
interface Scan { result: string; repeated?: boolean; item?: Item; code?: string; partner?: string; number?: string; matches?: { id: string; number: string; name: string }[] }
const TYPES = ["workstation", "server", "vm", "network", "printer", "mobile", "other"], POLL = 20_000;

/**
 * Eine Inventur beim Kunden: scannen, von Hand abhaken, abschließen.
 * @namespace nexora.web.controller
 */
export default class InventoryCount extends SupplyBase {
	inv = inventoryFormatter;
	private poll: ReturnType<typeof setInterval>;

	onInit() {
		this.setJson("ui", { show: "all", siteId: "", room: "", message: "", state: "Information" });
		this.workPage("inventoryCount", ["resultCard", "infoCard"], [], false);
		this.page("inventoryCount", "inventory/counts", (n: Count) => {
			const ui = this.json("ui"), number = (result: string) => n.items.filter((i) => i.result === result).length;
			if (ui.getProperty("/count") !== n.id) ui.setData({ count: n.id, show: "all", siteId: n.siteId ?? "", room: "", message: "", state: "Information" });
			return {
				steps: n.status === "cancelled" ? null : path(["count", "close"].map((x) => this.text(`mb.cnt.step.${x}`)), n.status === "closed" ? 2 : number("open") ? 0 : 1), open: n.status === "open", total: n.items.length, done: n.items.length - number("open"), left: number("open"), found: number("found"), misplaced: number("misplaced"), missing: number("missing"), added: number("new"),
				siteOptions: [{ id: "", name: this.text("inv.anySite") }, ...n.sites], shown: this.filtered(n.items)
			};
		});
		// Mehrere Personen zählen zugleich; ihre Funde sollen ohne Zutun erscheinen
		this.poll = setInterval(() => { if (document.visibilityState === "visible" && (this.getView()!.getDomRef() as HTMLElement | null)?.offsetParent && this.json("d").getProperty("/open") && !document.querySelector(".sapMDialogOpen")) void this.reload(); }, POLL);
	}
	onExit() { clearInterval(this.poll); }
	onNavBack() { this.router().navTo("inventoryCounts"); }
	private filtered(items: Item[]) {
		const show = this.json("ui").getProperty("/show") as string;
		return items.filter((i) => show === "all" || (show === "open" ? i.result === "open" : ["misplaced", "missing", "new"].includes(i.result)));
	}
	onShow() { this.json("d").setProperty("/shown", this.filtered(this.doc<Count>().items)); }
	private place() { const { siteId, room } = this.json("ui").getData() as { siteId: string; room: string }; return { siteId: siteId || null, room }; }
	/** Letztes Ergebnis steht als Meldung unter dem Scanfeld und wird vorgelesen. */
	private say(text: string, state = "Success") { this.patchModel("ui", { message: text, state }); InvisibleMessage.getInstance().announce(text, InvisibleMessageMode.Assertive); }

	// ── Erfassen ──
	/** Handscanner tippen den Code und schließen mit der Eingabetaste ab. */
	async onScan(event: SearchField$SearchEvent) {
		const field = event.getSource(), code = (event.getParameter("query") ?? "").trim();
		if (event.getParameter("clearButtonPressed") || !code) return;
		field.setValue("");
		await this.scan(code);
		(this.byId("scan") as SearchField).focus();
	}
	onCamera() { void scanCodes(this, { many: true, onCode: async (code) => { await this.scan(code); const { message, state } = this.json("ui").getData() as { message: string; state: Said["state"] }; return { text: message, state }; } }); }
	private async scan(code: string) {
		let r: Scan | undefined;
		if (!(await this.run(async () => { r = await request<Scan>("POST", `${INV}/counts/${this.key}/scan`, { code, ...this.place() }); }))) return;
		const { result, item } = r!;
		if (item) {
			const text = `${item.name} · ${item.number || item.serial}: ${this.inv.result.call(this, result)}`;
			this.say(r!.repeated ? this.text("inv.alreadyCounted", [text]) : text, result === "found" ? "Success" : "Warning");
			await this.reload();
		} else if (result === "foreign") this.say(this.text("inv.foreign", [r!.number!, r!.partner!]), "Error");
		else if (result === "ambiguous") await this.choose(r!.matches!);
		else {
			this.say(this.text("inv.unknownCode", [r!.code || code]), "Warning");
			if (r!.code) await this.addNew(r!.code);
		}
	}
	private async choose(matches: { id: string; number: string; name: string }[]) {
		let number = "";
		if (await openRecord(this, {
			title: this.text("inv.ambiguous"), saveText: this.text("inv.markFound"), data: { number: matches[0].number }, fields: [{ name: "number", label: "asset", type: "select", options: matches.map((m) => ({ key: m.number, text: `${m.name} · ${m.number}` })) }],
			save: (v) => { number = v.number as string; return Promise.resolve(); }
		})) await this.scan(number);
	}
	onAdd() { void this.addNew(""); }
	private async addNew(serial: string) {
		const n = this.doc<Count>(), here = this.place();
		await this.after(openRecord(this, {
			title: this.text("inv.addNew"), data: { name: "", type: "workstation", serialNumber: serial, siteId: here.siteId ?? "", room: here.room, note: "", hint: this.text("inv.addNewHint") },
			fields: [
				{ name: "hint", label: "rep.note", type: "strip" }, { name: "name", label: "name", required: true }, { name: "type", label: "assetType", type: "select", options: this.options("ciType.", TYPES) }, { name: "serialNumber", label: "serialNumber", maxLength: 100 },
				{ name: "siteId", label: "site", type: "select", options: [{ key: "", text: "–" }, ...n.sites.map((s) => ({ key: s.id, text: s.name }))] }, { name: "room", label: "inv.room", maxLength: 100 }, { name: "note", label: "pur.remark", type: "area" }
			],
			save: async (v) => {
				if (!(v.name as string).trim()) throw invalid(this, "name");
				await request("POST", `${INV}/counts/${n.id}/items`, { name: v.name, type: v.type, serialNumber: v.serialNumber, siteId: v.siteId || null, room: v.room, note: v.note });
				this.say(`${v.name as string}: ${this.text("inv.result.new")}`, "Success");
			}
		}));
	}
	private set(item: Item, result: string, more: object = {}) { return request("POST", `${INV}/count-items/${item.id}/result`, { result, ...more }, etag(item.version)); }
	onFound(event: Button$PressEvent) { const item = this.row<Item>(event.getSource()); void this.change(() => this.set(item, "found", this.place())); }
	onReset(event: Button$PressEvent) { const item = this.row<Item>(event.getSource()); void this.change(() => this.set(item, "open")); }
	onMissing(event: Button$PressEvent) {
		const item = this.row<Item>(event.getSource());
		void this.after(openRecord(this, { title: `${item.name}: ${this.text("inv.result.missing")}`, data: { note: "" }, fields: [{ name: "note", label: "pur.remark", type: "area" }], save: (v) => this.set(item, "missing", { note: v.note }) }));
	}
	async onRestMissing() {
		const left = this.json("d").getProperty("/left") as number;
		if (await this.confirm(this.text("inv.restMissingConfirm", [String(left)]), this.text("inv.restMissing"))) await this.change(() => this.post(`inventory/counts/${this.key}/missing`));
	}

	// ── Abschluss ──
	onClose() {
		const n = this.doc<Count>(), rows = n.items.filter((i) => ["misplaced", "missing", "new"].includes(i.result));
		const effect = (i: Item) => (i.result === "missing" ? this.text("inv.effect.missing") : !i.ciId ? this.text("inv.effect.create", [inventoryFormatter.place(i.foundSite, i.foundRoom)]) : i.result === "new" && i.expected === false ? this.text("inv.effect.back", [inventoryFormatter.place(i.foundSite, i.foundRoom)]) : this.text("inv.effect.move", [inventoryFormatter.place(i.foundSite, i.foundRoom)]));
		void this.after(openRecord(this, {
			title: this.text("inv.closeCount"), saveText: this.text("inv.closeCount"), wide: rows.length > 0, fields: [{ name: "hint", label: "rep.note", type: "strip" }],
			data: { hint: this.text(rows.length ? "inv.closeHint" : "inv.closeClean"), rows: rows.map(() => ({ chosen: true })) },
			extra: rows.length ? [new VBox({ renderType: "Bare", items: [new Title({ text: this.text("inv.applyTitle"), level: "H2", titleStyle: "H5" }), ...rows.map((i, at) => new CheckBox({ selected: `{r>/rows/${at}/chosen}`, wrapping: true, text: `${i.name}${i.number ? ` · ${i.number}` : ""}: ${effect(i)}` }))] }).addStyleClass("sapUiSmallMargin")] : [],
			save: (v) => { const chosen = v.rows as { chosen: boolean }[]; return this.post(`inventory/counts/${n.id}/close`, { apply: rows.filter((_, at) => chosen[at].chosen).map((i) => ({ itemId: i.id, version: i.version })) }, n.version); }
		}));
	}
	onCancelCount() {
		const n = this.doc<Count>();
		void this.after(openRecord(this, { title: this.text("inv.cancelCount"), saveText: this.text("inv.cancelCount"), data: { note: "" }, fields: [{ name: "note", label: "inv.reason", type: "area", required: true }], save: (v) => { if (!(v.note as string).trim()) throw invalid(this, "note"); return this.post(`inventory/counts/${n.id}/cancel`, { note: v.note }, n.version); } }));
	}
	onPdf() { window.open(`${INV}/counts/${this.key}/pdf`, "_blank", "noopener"); }
	onOpenItem(event: ListItemBase$PressEvent) { const id = this.row<Item>(event.getSource() as Control).ciId; if (id) this.router().navTo("asset", { id }); }
	onPartner() { this.router().navTo("assets", { "?query": { partner: this.doc<Count>().partnerId, v: "std" } }); }
}
