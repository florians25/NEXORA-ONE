import { customFields } from "../service/customFilter";
import { printLabels } from "../service/labels";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { URLHelper } from "sap/m/library";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import { ensureConfirmed } from "nexora/ui/service/stepUp";
import type Select from "sap/m/Select";
import type ComboBox from "sap/m/ComboBox";
import MessageToast from "sap/m/MessageToast";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import financeFormatter from "../model/financeFormatter";
import { request } from "../service/Api";
import { runBulk } from "../service/bulk";
import { Picker } from "../service/pick";
import { INV, openHandover, openStatus, placesOf, sendStatus, startCount, type StatusChange } from "../service/InventoryDialogs";
import { assetsUntil, LISTS } from "../service/listFields";
import ListSupport, { type State } from "../service/ListSupport";
import { openRecord, type Option, type Values } from "./RecordDialog";
import AssetBase, { emptyAsset } from "./AssetBase";
import AssetImport from "./AssetImport";

interface Overview {
	partner: string; total: number; value: string; noValue: number; noPerson: number; noSite: number; noSerial: number; warrantyOver: number; warrantyDue: number; replaceDue: number; ownershipDue: number;
	types: { key: string; count: number }[]; ages: { key: string; count: number }[]; sites: { id: string; name: string }[]; rooms: string[]; people: { id: string; name: string }[]; openCounts: { id: string; number: string; site: string }[];
}
const versionOf = (tag: string) => Number(/\d+/.exec(tag)![0]);

/**
 * @namespace nexora.web.controller
 */
export default class Assets extends AssetBase {
	private list: ListSupport;
	private picker: Picker;
	private loaded = "";
	private importer = new AssetImport(this, () => this.list.refresh());

	onInit() {
		this.setJson("ci", emptyAsset());
		this.setJson("ui", { selected: false });
		this.setJson("o", {});
		this.list = new ListSupport(this, {
			list: "assets", route: "assets", bar: "bar", table: "table", toolbar: "toolbar",
			fields: LISTS.assets.fields(this, { custom: customFields(this, "asset") }), sorts: LISTS.assets.sorts(this), extra: LISTS.assets.extra,
			onState: (state) => { this.picker.clear(); void this.loadOverview(state); },
			groups: [
				{ key: "type", label: "assetType", path: "Type", text: (r) => this.formatter.ciType.call(this, r.getProperty("Type") as string) },
				{ key: "status", label: "status", path: "Status", text: (r) => this.formatter.status.call(this, r.getProperty("Status") as string) },
				{ key: "partner", label: "partner", path: "Partner/Name", text: (r) => (r.getProperty("Partner/Name") as string | null) ?? this.text("own.device") }
			]
		});
		this.picker = new Picker(this, this.list, "toolbar", (count) => this.json("ui").setProperty("/selected", count > 0));
	}
	// ── Übersicht des Kunden ──
	private async loadOverview({ partner, site, room, months }: State) {
		if (!partner || !this.session().permissions.includes("ci.internal")) { this.json("o").setData({}); this.loaded = ""; return; }
		const query = new URLSearchParams({ partnerId: partner, ...(site ? { siteId: site } : {}), until: assetsUntil(months) }).toString();
		try {
			const o = await request<Overview>("GET", `${INV}/overview?${query}`);
			if (this.list.state.partner !== partner || this.list.state.site !== site || this.list.state.months !== months) return;
			// Standort, Raum und Person gehören zum vorigen Kunden
			if ((this.loaded && this.loaded !== partner && (site || room || this.list.state.person)) || (site && !o.sites.some((s) => s.id === site))) { this.loaded = partner; this.list.set({ site: "", room: "", person: "" }); return; }
			this.loaded = partner;
			const any = { id: "", name: this.text("status.all") }, rows = (prefix: string, list: { key: string; count: number }[]) => list.map((x) => ({ key: x.key, label: this.text(prefix + x.key), end: String(x.count), segments: [{ value: x.count, css: "nxFill1", label: this.text("itm.count") }] }));
			const gap = (key: string, count: number, state = "Warning") => ({ gap: key, label: this.text(`inv.gap.${key}`), value: String(count), hint: "", state });
			this.json("o").setData({
				ready: true, partner: o.partner, siteOptions: [any, ...o.sites], roomOptions: [any, ...o.rooms.map((r) => ({ id: r, name: r }))], peopleOptions: [any, ...o.people], typeRows: rows("ciType.", o.types), ageRows: rows("inv.age.", o.ages),
				kpis: [
					{ gap: "all", label: this.text("inv.total"), value: String(o.total), hint: "", state: "None" }, { gap: "all", label: this.text("inv.valueSum"), value: financeFormatter.money(o.value), hint: o.noValue ? this.text("inv.withoutValue", [String(o.noValue)]) : "", state: "None" },
					// Nur was Aufmerksamkeit braucht; Nullen stünden sonst zwischen den Befunden
					...[gap("noPerson", o.noPerson), gap("noSite", o.noSite), gap("noSerial", o.noSerial), gap("warrantyOver", o.warrantyOver), gap("warrantyDue", o.warrantyDue), gap("replaceDue", o.replaceDue), gap("ownershipDue", o.ownershipDue)].filter((k) => k.value !== "0")
				],
				openCount: o.openCounts[0] ? { id: o.openCounts[0].id, text: this.text("inv.countRunning", [o.openCounts[0].number, o.openCounts[0].site || this.text("inv.allSites")]) } : null
			});
		} catch (e) { this.json("o").setData({}); if ((e as { status?: number }).status !== 404) this.showError(e); }
	}
	onPlace(event: Event) {
		const key = (event.getSource() as Control).getId().replace(/^.*--(\w+)Filter$/, "$1"), value = (event.getSource() as Select | ComboBox).getSelectedKey();
		this.list.set({ [key]: value, ...(key === "site" ? { room: "" } : {}) });
	}
	onKpi(event: Event) { this.list.set({ gap: (event.getSource() as Control).getBindingContext("o")!.getProperty("gap") as string, status: "present" }); }
	onType(event: Event<{ key: string }>) { this.list.set({ type: event.getParameter("key"), status: "present" }); }
	onCounts() { const { partner } = this.list.state; this.router().navTo("inventoryCounts", partner ? { "?query": { partner, v: "std" } } : {}); }
	onOpenCount() { this.router().navTo("inventoryCount", { id: this.json("o").getProperty("/openCount/id") as string }); }
	async onStartCount() { const { partner, site } = this.list.state, id = await startCount(this, partner, this.json("o").getProperty("/partner") as string, site); if (id) this.router().navTo("inventoryCount", { id }); }
	private reportQuery() { const { partner, site } = this.list.state; return new URLSearchParams({ partnerId: partner, ...(site ? { siteId: site } : {}) }).toString(); }
	onReportPdf() { window.open(`${INV}/report?${this.reportQuery()}`, "_blank", "noopener"); }
	onReportCsv() { void this.run(async () => { if (await ensureConfirmed()) URLHelper.redirect(`/api/v1/exports/inventory?${this.reportQuery()}`); }); }

	// ── Mehrere Geräte ──
	private selection() {
		return this.picker.rows().map((r) => ({ id: r.ID, name: r.Name as string, number: r.Number as string, etag: r["@odata.etag"], partnerId: r.PartnerID as string, holder: r.ContactID as string | null }));
	}
	async onIssueSelected() {
		const rows = this.selection();
		if (rows.length > 100) { MessageToast.show(this.text("ls.pickLimit", ["100"])); return; }
		if (new Set(rows.map((r) => r.partnerId)).size > 1) { MessageToast.show(this.text("inv.oneCustomer")); return; }
		if (!rows[0].partnerId) { MessageToast.show(this.text("own.noHandover")); return; }
		if (rows.some((r) => r.holder)) { MessageToast.show(this.text("inv.alreadyHeld")); return; }
		if (await openHandover(this, "issue", { partnerId: rows[0].partnerId }, rows.map((r) => ({ id: r.id, name: r.name, number: r.number, version: versionOf(r.etag) })))) { MessageToast.show(this.text("saved")); this.done(); }
	}
	async onChangeSelected() {
		const rows = this.selection(), one = !!rows[0].partnerId && new Set(rows.map((r) => r.partnerId)).size === 1, title = this.text("inv.bulkTitle", [String(rows.length)]), items = rows.map((r) => ({ id: r.id, label: `${r.name} · ${r.number}`, etag: r.etag }));
		let places = { sites: [] as Option[], people: [] as Option[] }, chosen: Values = {};
		if (one && !(await this.run(async () => { places = await placesOf(rows[0].partnerId); }))) return;
		const kinds = (one ? ["site", "person", "status"] : ["status"]).map((key) => ({ key, text: this.text(`inv.bulk.${key}`) })), kind = (k: string) => `\${r>/kind} === '${k}'`;
		if (!(await openRecord(this, {
			title, saveText: this.text("inv.next"), data: { kind: kinds[0].key, siteId: "", room: "", contactId: "", hint: this.text("inv.bulkPersonHint") },
			fields: [{ name: "kind", label: "inv.bulkWhat", type: "select", options: kinds }, { name: "siteId", label: "site", type: "select", options: places.sites, visible: kind("site") }, { name: "room", label: "inv.room", maxLength: 100, visible: kind("site") },
				{ name: "contactId", label: "inv.person", type: "select", options: places.people, visible: kind("person") }, { name: "hint", label: "rep.note", type: "strip", visible: kind("person") }],
			save: (v) => { chosen = { ...v }; return Promise.resolve(); }
		}))) return;
		if (chosen.kind === "status") {
			let change: StatusChange | undefined;
			if (!(await openStatus(this, "", (c) => { change = c; return Promise.resolve(); }))) return;
			await runBulk(this, title, items, (i) => sendStatus(i.id, versionOf(i.etag), change!));
		} else {
			const body = chosen.kind === "site" ? { SiteID: chosen.siteId || null, Room: chosen.room } : { ContactID: chosen.contactId || null };
			await runBulk(this, title, items, (i) => request("PATCH", `/odata/v4/ConfigurationItems(${i.id})`, body, { "If-Match": i.etag }));
		}
		this.done();
	}
	private done() { this.picker.clear(); this.list.refresh(); void this.loadOverview(this.list.state); }

	onDataReceived(event: ODataListBinding$DataReceivedEvent) {
		const error = event.getParameter("error");
		if (error) this.showError(error);
		this.updateCount();
	}
	updateCount() { this.list.updateCount(); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("asset", { id: event.getSource().getBindingContext()!.getProperty("ID") as string }); }
	onLabels() { void printLabels(this, "assets", this.picker.rows().map((r) => r.ID)); }
	onImport() { void this.importer.open(); }
	onExport() { void this.run(async () => { if (await ensureConfirmed()) URLHelper.redirect("/api/v1/exports/items"); }); }
	onCreate() { void this.openAssetForm({ ...emptyAsset(), own: this.list.state.managed === "own" }); }
	protected assetSaved(id: string) {
		this.list.refresh();
		this.router().navTo("asset", { id });
	}
}
