import { customFields } from "../service/customFilter";
import { printLabels } from "../service/labels";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { URLHelper } from "sap/m/library";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import type { ODataListBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataListBinding";
import { berlinDay } from "../service/dates";
import { ensureConfirmed } from "nexora/ui/service/stepUp";
import type Select from "sap/m/Select";
import type ComboBox from "sap/m/ComboBox";
import MessageToast from "sap/m/MessageToast";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import type Context from "sap/ui/model/odata/v4/Context";
import financeFormatter from "../model/financeFormatter";
import { request } from "../service/Api";
import { runBulk } from "../service/bulk";
import { INV, openHandover, openStatus, placesOf, sendStatus, startCount, STATUSES, type StatusChange } from "../service/InventoryDialogs";
import ListSupport, { type State } from "../service/ListSupport";
import { openRecord, type Option, type Values } from "./RecordDialog";
import AssetBase, { emptyAsset } from "./AssetBase";
import AssetImport from "./AssetImport";

const PERSONAL = ["workstation", "mobile"], HARDWARE = ["workstation", "server", "network", "printer", "mobile"], GAPS = ["noPerson", "noSite", "noSerial", "warrantyOver", "warrantyDue", "replaceDue", "ownershipDue"];
interface Overview {
	partner: string; total: number; value: string; noValue: number; noPerson: number; noSite: number; noSerial: number; warrantyOver: number; warrantyDue: number; replaceDue: number; ownershipDue: number;
	types: { key: string; count: number }[]; ages: { key: string; count: number }[]; sites: { id: string; name: string }[]; rooms: string[]; people: { id: string; name: string }[]; openCounts: { id: string; number: string; site: string }[];
}
const versionOf = (tag: string) => Number(/\d+/.exec(tag)![0]);
const TYPES = ["workstation", "server", "vm", "network", "printer", "mobile", "cloud_service", "domain", "certificate", "software", "service", "other"];

/**
 * @namespace nexora.web.controller
 */
export default class Assets extends AssetBase {
	private list: ListSupport;
	private loaded = "";
	private importer = new AssetImport(this, () => this.list.refresh());

	onInit() {
		this.setJson("ci", emptyAsset());
		this.setJson("ui", { selected: false });
		this.setJson("o", {});
		const options = (prefix: string, keys: string[]) => [{ key: "all", text: this.text("status.all") }, ...keys.map((key) => ({ key, text: this.text(prefix + key) }))];
		this.list = new ListSupport(this, {
			list: "assets", route: "assets", bar: "bar", table: "table", toolbar: "toolbar",
			fields: [
				{ key: "q", label: "search", kind: "search" },
				{ key: "partner", label: "partner", kind: "partner" as const, filter: ([v]: string[]) => (v ? this.scope(v) : undefined) },
				{ key: "type", label: "assetType", kind: "select", initial: "all", path: "Type", options: options("ciType.", TYPES) },
				{ key: "status", label: "status", kind: "select", initial: "all", filter: ([v]) => (v === "all" ? undefined : v === "present" ? new Filter("Present", FilterOperator.EQ, true) : new Filter("Status", FilterOperator.EQ, v)), options: [...options("status.", ["present", ...STATUSES])] },
				{ key: "managed", label: "fd.care", kind: "select", initial: "managed", filter: ([v]) => (v === "all" ? undefined : v === "own" ? new Filter("PartnerID", FilterOperator.EQ, null) : new Filter("Managed", FilterOperator.EQ, v === "managed")), options: [{ key: "managed", text: this.text("fd.managed") }, { key: "own", text: this.text("own.devices") }, { key: "foreign", text: this.text("fd.foreignPlural") }, { key: "all", text: this.text("status.all") }] },
				{ key: "gap", label: "inv.gap", kind: "select" as const, initial: "all", filter: ([v]: string[]) => this.gap(v), options: options("inv.gap.", GAPS) },
				{ key: "expiring", label: "expiringSoon", kind: "check", filter: ([v]) => (v === "1" ? this.expiring() : undefined) },
				...customFields(this, "asset")
			],
			sorts: [
				{ key: "Name", label: "sort.Name" }, { key: "Number", label: "sort.Number" }, { key: "UpdatedAt", label: "sort.UpdatedAt", desc: true },
				{ key: "ExpiresOn", label: "expiresOn", filter: new Filter("ExpiresOn", FilterOperator.NE, null) }, { key: "WarrantyUntil", label: "warrantyUntil", filter: new Filter("WarrantyUntil", FilterOperator.NE, null) },
				{ key: "ReplaceOn", label: "inv.replaceOn", filter: new Filter("ReplaceOn", FilterOperator.NE, null) }
			],
			extra: { site: "", room: "", person: "", months: "6" },
			onState: (state) => { this.json("ui").setProperty("/selected", false); void this.loadOverview(state); },
			groups: [
				{ key: "type", label: "assetType", path: "Type", text: (r) => this.formatter.ciType.call(this, r.getProperty("Type") as string) },
				{ key: "status", label: "status", path: "Status", text: (r) => this.formatter.status.call(this, r.getProperty("Status") as string) },
				{ key: "partner", label: "partner", path: "Partner/Name", text: (r) => (r.getProperty("Partner/Name") as string | null) ?? this.text("own.device") }
			]
		});
	}
	/** Kunde, eingegrenzt auf Standort, Raum und Person */
	private scope(partner: string) {
		const { site, room, person } = this.list.state;
		return [new Filter("PartnerID", FilterOperator.EQ, partner), ...(site ? [new Filter("SiteID", FilterOperator.EQ, site)] : []), ...(room ? [new Filter("Room", FilterOperator.EQ, room)] : []), ...(person ? [new Filter("ContactID", FilterOperator.EQ, person)] : [])];
	}
	/** Ende des gewählten Zeitraums */
	private until() { const day = new Date(`${berlinDay()}T00:00:00Z`); day.setUTCMonth(day.getUTCMonth() + (Number(this.list?.state.months) || 6)); return day.toISOString().slice(0, 10); }
	/** Lücken und fällige Geräte; dieselben Regeln wie die Kennzahlen des Servers */
	private gap(key: string): Filter[] | undefined {
		const is = (path: string, value: unknown) => new Filter(path, FilterOperator.EQ, value), types = (keys: string[]) => new Filter({ and: false, filters: keys.map((k) => is("Type", k)) });
		const due = (path: string) => [new Filter(path, FilterOperator.NE, null), new Filter(path, FilterOperator.LE, this.until())];
		const rules: Record<string, () => Filter[]> = {
			noPerson: () => [is("ContactID", null), types(PERSONAL)], noSite: () => [is("SiteID", null), types(HARDWARE)], noSerial: () => [is("SerialNumber", ""), types(HARDWARE)],
			warrantyOver: () => [new Filter("WarrantyUntil", FilterOperator.NE, null), new Filter("WarrantyUntil", FilterOperator.LT, berlinDay())], warrantyDue: () => [new Filter("WarrantyUntil", FilterOperator.GE, berlinDay()), ...due("WarrantyUntil")],
			replaceDue: () => due("ReplaceOn"), ownershipDue: () => due("OwnershipUntil")
		};
		return rules[key] ? [is("Present", true), new Filter({ and: true, filters: rules[key]() })] : undefined;
	}

	// ── Übersicht des Kunden ──
	private async loadOverview({ partner, site, room, months }: State) {
		if (!partner || !this.session().permissions.includes("ci.internal")) { this.json("o").setData({}); this.loaded = ""; return; }
		const query = new URLSearchParams({ partnerId: partner, ...(site ? { siteId: site } : {}), until: this.until() }).toString();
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
		const rows = this.list.table().getSelectedItems().map((i) => ({ item: i, c: i.getBindingContext() as Context }));
		return rows.map(({ item, c }) => ({ id: c.getProperty("ID") as string, name: c.getProperty("Name") as string, number: c.getProperty("Number") as string, etag: c.getProperty("@odata.etag") as string, partnerId: item.data("partner") as string, holder: item.data("holder") as string | null }));
	}
	async onIssueSelected() {
		const rows = this.selection();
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
	private done() { this.list.table().removeSelections(true); this.json("ui").setProperty("/selected", false); this.list.refresh(); void this.loadOverview(this.list.state); }

	/** Ablauf (auch bereits abgelaufen) oder Garantieende innerhalb von 60 Tagen */
	private expiring() {
		return new Filter({ and: false, filters: [
			new Filter("ExpiresOn", FilterOperator.LE, berlinDay(60)),
			new Filter({ and: true, filters: [new Filter("WarrantyUntil", FilterOperator.GE, berlinDay(0)), new Filter("WarrantyUntil", FilterOperator.LE, berlinDay(60))] })
		] });
	}
	onDataReceived(event: ODataListBinding$DataReceivedEvent) {
		const error = event.getParameter("error");
		if (error) this.showError(error);
		this.updateCount();
	}
	updateCount() { this.list.updateCount(); }
	onOpen(event: ListItemBase$PressEvent) { this.router().navTo("asset", { id: event.getSource().getBindingContext()!.getProperty("ID") as string }); }
	onSelect() { this.json("ui").setProperty("/selected", this.list.table().getSelectedContexts(true).length > 0); }
	onLabels() { void printLabels(this, "assets", this.list.table().getSelectedContexts(true).map((c) => c.getProperty("ID") as string)); }
	onImport() { void this.importer.open(); }
	onExport() { void this.run(async () => { if (await ensureConfirmed()) URLHelper.redirect("/api/v1/exports/items"); }); }
	onCreate() { void this.openAssetForm({ ...emptyAsset(), own: this.list.state.managed === "own" }); }
	protected assetSaved(id: string) {
		this.list.refresh();
		this.router().navTo("asset", { id });
	}
}
