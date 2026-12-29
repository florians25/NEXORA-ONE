import { printLabels } from "../service/labels";
import type Button from "sap/m/Button";
import type { Button$PressEvent } from "sap/m/Button";
import type Dialog from "sap/m/Dialog";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type Table from "sap/m/Table";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type VBox from "sap/m/VBox";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import type Context from "sap/ui/model/odata/v4/Context";
import type { ODataContextBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataContextBinding";
import type ODataListBinding from "sap/ui/model/odata/v4/ODataListBinding";
import inventoryFormatter from "../model/inventoryFormatter";
import { quantity, toInput } from "../model/supplyFormatter";
import repairFormatter from "../model/repairFormatter";
import itsmFormatter from "../model/itsmFormatter";
import { request } from "../service/Api";
import { historyRow, type HistoryEntry, type HistoryRow } from "../service/deviceHistory";
import { INV, openHandover, openStatus, sendStatus, type HandoverItem } from "../service/InventoryDialogs";
import { etag } from "../service/SupplyDialogs";
import { openRecord } from "./RecordDialog";
import MaintenanceDialogs from "../service/MaintenanceDialogs";
import type { MapEdge, MapNode } from "../control/ServiceMap";
import AssetBase, { emptyAsset } from "./AssetBase";
import { itsmRows } from "../service/itsmTools";
import { RecordExtras } from "../service/recordExtras";
import { addDocumentSection, loadDocumentSection } from "../service/documents";
import { addFlowSection, loadDocumentFlow } from "../service/documentFlow";
import { addRelated } from "../service/related";
import { foldCard } from "../service/foldCard";
import { WorkPage } from "../service/workPage";

interface InventoryItem extends HandoverItem { partnerId: string; contactId: string | null; status: string; specKeys: string[]; specs: Record<string, string> }
interface RawNode { id: string; name: string; type: string; status: string; depth: number }

/**
 * @namespace nexora.web.controller
 */
export default class Asset extends AssetBase {
	private custom: RecordExtras | undefined;
	rf = repairFormatter;
	itm = itsmFormatter;
	inv = inventoryFormatter;
	private inventoryLoad = Promise.resolve();
	private assetId: string;
	private work: WorkPage;

	onInit() {
		this.setJson("ui", { found: true, history: this.mayHistory(), mayRepair: this.may("repair.write"), mayTicket: false });
		this.setJson("ci", emptyAsset());
		this.setJson("impact", { value: [] });
		this.setJson("inv", {});
		this.setJson("itsm", { rows: [] });
		this.setJson("map", { nodes: [], edges: [], rows: [], show: "map" });
		this.setJson("relation", { Kind: "depends_on", TargetID: "", targets: [] });
		this.work = new WorkPage(this, "asset", ["deviceCard", "termsCard"]);
		addRelated(this, 0, [
			{ id: "newTicket", text: this.text("createTicket"), model: "ui", path: "/mayTicket", press: () => void this.onNewTicket() },
			{ id: "newRepair", text: this.text("rep.create"), model: "ui", path: "/mayRepair", press: () => this.onNewRepair() }
		]);
		const sections = this.addPermittedSections();
		this.router().getRoute("asset")!.attachPatternMatched(async (event: Route$PatternMatchedEvent) => {
			const { id } = event.getParameter("arguments") as { id: string };
			await sections;
			this.bind(id);
		});
	}
	private may(permission: string) { return this.session().permissions.includes(permission); }
	/** Abschnitte mit geschützten Bindungen erst laden, wenn das Recht besteht. */
	private async addPermittedSections() {
		if (this.mayHistory()) { this.setJson("hist", { kind: "all" }); await this.work.place("AssetHistory", "historyHost"); }
		if (this.mayService()) { this.setJson("svc", {}); await this.work.place("AssetRepairs", "serviceHost"); }
		if (this.may("ci.internal")) {
			await this.work.place("AssetInventory", "usageHost"); await this.work.place("AssetItsm", "itsmHost"); await this.work.place("AssetInternal", "side");
			foldCard(this, "asset-internalCard", this.byId("internalCard") as VBox, true);
		}
		if (this.mayOrigin()) { this.setJson("origin", { value: [] }); await this.work.place("AssetOrigin", this.may("ci.internal") ? "usageHost" : "tab-dependencies"); }
		await addDocumentSection(this);
		await addFlowSection(this);
	}
	private mayHistory() { return ["ticket.internal", "repair.read", "order.internal", "stock.read", "ci.internal"].some((x) => this.may(x)); }
	private mayService() { return this.may("repair.read"); }
	private mayOrigin() { return this.may("stock.read"); }
	private context() { return this.getView()!.getBindingContext() as Context; }

	private bind(id: string) {
		this.assetId = id;
		this.json("ui").setProperty("/found", /^[0-9a-f-]{36}$/i.test(id));
		this.json("impact").setData({ value: [] });
		if (this.json("inv").getProperty("/id") !== id) this.json("inv").setData({});
		if (!this.json("ui").getProperty("/found")) return;
		const path = `/ConfigurationItems(${id})`;
		if (this.context()?.getPath() === path) this.context().refresh();
		else this.getView()!.bindElement({
			path,
			events: {
				dataReceived: (event: ODataContextBinding$DataReceivedEvent) => {
					const error = event.getParameter("error") as (Error & { status?: number }) | undefined;
					if (error?.status === 404) this.json("ui").setProperty("/found", false);
					else if (error) this.showError(error);
					else { this.json("ui").setProperty("/mayTicket", !!this.context().getProperty("PartnerID") && this.may("ticket.create") && this.may("ci.write")); this.work.settle(id); }
				}
			}
		});
		void this.loadImpact();
		void (this.custom ??= new RecordExtras(this, "asset", "side", () => this.custom!.load(this.assetId))).load(id);
		void this.loadService();
		void this.loadOrigin();
		void this.loadHistory();
		void loadDocumentSection(this, "asset", id, () => (this.context()?.getProperty("PartnerID") as string | undefined) ?? null);
		if (this.may("ci.internal")) void this.loadItsm();
		void this.loadInventory().then(() => { if (id === this.assetId) this.work.settle(id); });
		void loadDocumentFlow(this, "asset", id).catch((e: unknown) => { if ((e as { status?: number }).status !== 404) this.showError(e); });
	}
	// ── Verlauf: Tickets, Reparaturen, Aufträge, Lieferung und Übergaben in einer Liste ──
	private async loadHistory() {
		if (!this.mayHistory()) return;
		const id = this.assetId, hist = this.json("hist");
		if (hist.getProperty("/id") !== id) hist.setData({ id, kind: "all", rows: [], entries: [], kinds: [] });
		try {
			interface Elsewhere { ciId: string | null; repairId: string | null; number: string; name: string; partnerName: string; managed: boolean; repairs: number }
			const d = await request<{ entries: HistoryEntry[]; truncated: boolean; elsewhere: Elsewhere[] }>("GET", `/api/v1/configuration-items/${id}/history`);
			if (id !== this.assetId) return;
			const entries = d.entries.map((e) => historyRow(this, e)), used = [...new Set(entries.map((e) => e.kind))];
			hist.setData({
				id, kind: "all", entries, rows: entries, truncated: d.truncated, kinds: [{ key: "all", text: this.text("view.all") }, ...used.map((key) => ({ key, text: this.text(`fd.kind.${key}`) }))],
				elsewhere: d.elsewhere.map((x) => ({ ...x, text: [x.partnerName, x.number].join(" · "), info: x.repairs ? this.text("fd.repairs", [String(x.repairs)]) : "" }))
			});
		} catch (e) { if ((e as { status?: number }).status !== 404) this.showError(e); }
	}
	onHistoryKind() { const hist = this.json("hist"), { kind, entries } = hist.getData() as { kind: string; entries: HistoryRow[] }; hist.setProperty("/rows", entries.filter((e) => kind === "all" || e.kind === kind)); }
	onOpenHistory(event: ListItemBase$PressEvent) { const e = event.getSource().getBindingContext("hist")!.getObject() as HistoryRow; if (e.route) this.router().navTo(e.route, { id: e.id }); }
	onOpenElsewhere(event: ListItemBase$PressEvent) { const x = event.getSource().getBindingContext("hist")!.getObject() as { ciId: string | null; repairId: string }; this.router().navTo(x.ciId ? "asset" : "repair", { id: x.ciId ?? x.repairId }); }
	/** Fremdgerät ins betreute Inventar übernehmen oder zurück */
	onManaged() {
		const context = this.context(), managed = context.getProperty("Managed") as boolean, action = this.text(managed ? "fd.release" : "fd.manage");
		MessageBox.confirm(this.text(managed ? "fd.releaseText" : "fd.manageText"), { title: action, actions: [action, MessageBox.Action.CANCEL], emphasizedAction: action, onClose: (chosen: string | null) => {
			if (chosen !== action) return;
			void this.run(() => request("PATCH", `/odata/v4/ConfigurationItems(${this.assetId})`, { Managed: !managed }, { "If-Match": context.getProperty("@odata.etag") as string })).then((done) => { if (done) MessageToast.show(this.text("saved")); context.refresh(); void this.loadInventory(); });
		} });
	}
	// ── Inventar: technische Daten, Zustand, Besitzer ──
	owned(ownership: string | null, until: string | null) { return ownership ? [this.text(`inv.own.${ownership}`), until && this.text("inv.untilDay", [this.formatter.day(until)])].filter(Boolean).join(" ") : ""; }
	valueText(value: string | null | undefined) { return value ?? "–"; }
	private loadInventory(): Promise<void> { return this.inventoryLoad = this.fetchInventory(); }
	private async fetchInventory() {
		if (!this.may("ci.internal")) return;
		const id = this.assetId;
		try {
			const d = await request<InventoryItem & { value: string | null; valueVisible: boolean }>("GET", `${INV}/items/${id}`);
			if (id !== this.assetId) return;
			const shown = d.value === null ? null : `${quantity(d.value)} €${d.valueVisible ? ` (${this.text("inv.released")})` : ""}`;
			this.json("inv").setData({ ...d, value: shown, specRows: d.specKeys.filter((key) => d.specs[key]).map((key) => ({ key, value: d.specs[key] })) });
		} catch (e) { if ((e as { status?: number }).status !== 404) this.showError(e); }
	}
	private async inventoryChanged(done: Promise<boolean>) {
		if (!(await done)) return;
		MessageToast.show(this.text("saved"));
		this.context().refresh();
		await this.loadInventory();
	}
	/** Beim Zurückkehren steht noch der frühere Stand da; Dialoge warten, bis der aktuelle geladen ist. */
	private async item() { await this.inventoryLoad; return this.json("inv").getData() as InventoryItem; }
	async onIssue() { const d = await this.item(); void this.inventoryChanged(openHandover(this, "issue", { partnerId: d.partnerId }, [d])); }
	async onReturn() { const d = await this.item(); void this.inventoryChanged(openHandover(this, "return", { partnerId: d.partnerId, contactId: d.contactId! }, [d])); }
	async onChangeStatus() { const d = await this.item(); void this.inventoryChanged(openStatus(this, d.status, (change) => sendStatus(d.id, d.version, change))); }
	async onEditSpecs() {
		const d = await this.item();
		void this.inventoryChanged(openRecord(this, {
			title: this.text("inv.specs"), data: Object.fromEntries(d.specKeys.map((k) => [`specs/${k}`, d.specs[k] ?? ""]).map(([k, v]) => [k.slice(6), v])),
			fields: d.specKeys.map((name) => ({ name, label: `inv.spec.${name}`, maxLength: 200 })),
			save: (v) => request("PUT", `${INV}/items/${d.id}/specs`, { specs: Object.fromEntries(d.specKeys.map((k) => [k, v[k]])) }, etag(d.version))
		}));
	}
	private pdf(source: Control, key: string) { window.open(`${INV}/protocols/${source.getBindingContext("inv")!.getProperty(key) as string}/pdf`, "_blank", "noopener"); }
	onProtocol(event: Event) { this.pdf(event.getSource() as Control, "issueId"); }
	onReturnProtocol(event: Event) { this.pdf(event.getSource() as Control, "returnId"); }
	onHolder(event: Event) { this.router().navTo("inventoryPerson", { id: (event.getSource() as Control).getBindingContext("inv")!.getProperty("contactId") as string }); }
	// ── Reparaturen und Wartung ──
	private async loadService() {
		if (!this.mayService()) return;
		const id = this.assetId;
		try {
			const data = await request<object>("GET", `/api/v1/configuration-items/${id}/service-history`);
			if (id === this.assetId) this.json("svc").setData(data);
		} catch (e) { if ((e as { status?: number }).status !== 404) this.showError(e); }
	}
	/** Exemplare aus dem Lager, aus denen das Gerät stammt */
	private async loadOrigin() {
		if (!this.mayOrigin()) return;
		const id = this.assetId;
		this.json("origin").setData({ value: [] });
		try {
			const data = await request<object>("GET", `/api/v1/stock/assets/${id}/origin`);
			if (id === this.assetId) this.json("origin").setData(data);
		} catch (e) { this.showError(e); }
	}
	onOpenOrigin(event: { getSource(): Control }) { this.router().navTo(event.getSource().data("route") as string, { id: event.getSource().data("ref") as string }); }
	onNewRepair() { this.router().navTo("repairs", { "?query": { newForDevice: this.assetId } }); }
	onOpenRepair(event: ListItemBase$PressEvent) { this.router().navTo("repair", { id: event.getSource().data("ref") as string }); }
	onOpenOrder(event: ListItemBase$PressEvent) { this.router().navTo("order", { id: event.getSource().data("ref") as string }); }
	onOpenPartner() { this.router().navTo("partner", { id: this.context().getProperty("PartnerID") as string }); }
	/** Ticket des Kunden, gleich mit diesem Gerät verbunden */
	private async onNewTicket() {
		let id = "";
		const saved = await openRecord(this, {
			title: `${this.text("createTicket")}: ${this.context().getProperty("Name") as string}`, saveText: this.text("createTicket"), data: { Type: "incident", Title: "", Description: "" },
			fields: [
				{ name: "Type", label: "ticketType", type: "select", options: ["incident", "request"].map((key) => ({ key, text: this.text(`ticketType.${key}`) })) },
				{ name: "Title", label: "ticketTitle", required: true, maxLength: 200 }, { name: "Description", label: "description", type: "area", required: true }
			],
			save: async (v) => { id = (await request<{ ID: string }>("POST", "/odata/v4/Tickets", { PartnerID: this.context().getProperty("PartnerID") as string, Type: v.Type, Title: v.Title, Description: v.Description })).ID; }
		});
		if (saved && (await this.run(() => request("POST", "/odata/v4/TicketItems", { TicketID: id, CiID: this.assetId })))) MessageToast.show(this.text("saved"));
		if (id) this.router().navTo("ticket", { id });
	}
	async onMeter() {
		const unit = (this.json("svc").getProperty("/readings/0/unit") as string | undefined) ?? "";
		if (await new MaintenanceDialogs(this).meter(this.assetId, this.context().getProperty("Name") as string, unit)) { MessageToast.show(this.text("saved")); await this.loadService(); }
	}
	private async loadMap() {
		const id = this.assetId;
		const { nodes, edges, truncated } = await request<{ nodes: RawNode[]; edges: { source: string; target: string; kind: string }[]; truncated: boolean }>("GET", `/api/v1/configuration-items/${id}/map`);
		if (id !== this.assetId) return;
		const name = new Map(nodes.map((n) => [n.id, n.name]));
		this.json("map").setData({
			truncated, count: edges.length,
			nodes: nodes.map((n): MapNode => ({
				id: n.id, name: n.name, depth: n.depth, detail: `${this.formatter.ciType.call(this, n.type)} · ${this.formatter.status.call(this, n.status)}`,
				css: n.status === "in_repair" ? "nxMapWarn" : n.status === "active" ? "nxMapOk" : "nxMapOff"
			})),
			edges: edges.map((e): MapEdge => ({ source: e.source, target: e.target, label: this.formatter.ciKind.call(this, e.kind), directed: e.kind !== "connected_to" })),
			rows: edges.map((e) => ({ text: `${name.get(e.source)} ${this.formatter.ciKind.call(this, e.kind)} ${name.get(e.target)}` }))
		}, true);
	}
	onOpenNode(event: Event<{ id: string }>) { this.router().navTo("asset", { id: event.getParameter("id") }); }
	private async loadImpact() {
		try {
			await this.loadMap();
			this.json("impact").setData(await request<object>("GET", `/api/v1/configuration-items/${this.assetId}/impact`));
		} catch (e) {
			if ((e as { status?: number }).status !== 404) this.showError(e);
		}
	}

	/** Problems, Changes, Major Incidents, Lizenzen und Meldungen zu diesem Gerät */
	private async loadItsm() {
		const id = this.assetId;
		this.json("itsm").setData({ rows: [] });
		try {
			const rows = await itsmRows(this, id);
			if (id === this.assetId) this.json("itsm").setData({ rows });
		} catch (e) { if ((e as { status?: number }).status !== 404) this.showError(e); }
	}
	onOpenProcess(event: ListItemBase$PressEvent) {
		const { route, id } = event.getSource().getBindingContext("itsm")!.getObject() as { route: string; id: string };
		if (id) this.router().navTo(route, { id });
	}

	onNavBack() { this.router().navTo("assets"); }
	onLabel() { void printLabels(this, "assets", [this.assetId]); }
	async onEdit() {
		if (!this.may("ci.write") || !this.json("ui").getProperty("/found")) return;
		let data: Record<string, unknown> | undefined;
		if (!(await this.run(async () => { data = await request<Record<string, unknown>>("GET", `/odata/v4/ConfigurationItems(${this.assetId})`, undefined, { Accept: "application/json;IEEE754Compatible=true" }); }))) return;
		for (const key of Object.keys(data!)) data![key] ??= "";
		await this.openAssetForm({ ...data!, PurchaseValue: toInput(data!.PurchaseValue as string, 2) });
	}
	protected assetSaved() { this.context().refresh(); void this.loadInventory(); }

	// ── Beziehungen ──
	async onAddRelation() {
		if (!(await this.run(async () => {
			const own = await request<{ PartnerID: string }>("GET", `/odata/v4/ConfigurationItems(${this.assetId})?$select=PartnerID`);
			const { value } = await request<{ value: object[] }>("GET",
				`/odata/v4/ConfigurationItems?$select=ID,Name,Number&$filter=${encodeURIComponent(`PartnerID eq ${own.PartnerID} and ID ne ${this.assetId}`)}`);
			this.json("relation").setData({ Kind: "depends_on", TargetID: "", targets: value });
		}))) return;
		await this.openDialog("AssetRelation");
	}
	async onSaveRelation() {
		const { Kind, TargetID } = this.json("relation").getData() as { Kind: string; TargetID: string };
		const dialog = this.byId("relationDialog") as Dialog;
		if (await this.run(() => request("POST", `/odata/v4/ConfigurationItems(${this.assetId})/Relations`, { Kind, TargetID: TargetID || null }), dialog)) {
			dialog.close();
			this.relationsChanged();
		}
	}
	onRemoveRelation(event: Button$PressEvent) {
		const context = (event.getSource() as Button).getBindingContext() as Context;
		const id = context.getProperty("ID") as string;
		const etag = context.getProperty("@odata.etag") as string;
		MessageBox.confirm(this.text("removeRelationConfirm"), {
			onClose: async (action: string | null) => {
				if (action === (MessageBox.Action.OK as string) && (await this.run(() => request("DELETE", `/odata/v4/CiRelations(${id})`, undefined, { "If-Match": etag }))))
					this.relationsChanged();
			}
		});
	}
	private relationsChanged() {
		MessageToast.show(this.text("saved"));
		for (const id of ["relations", "dependents"]) ((this.byId(id) as Table).getBinding("items") as ODataListBinding).refresh();
		void this.loadImpact();
	}
	onOpenRelated(event: ListItemBase$PressEvent) { this.router().navTo("asset", { id: event.getSource().data("ref") as string }); }
	onOpenImpact(event: ListItemBase$PressEvent) { this.router().navTo("asset", { id: event.getSource().getBindingContext("impact")!.getProperty("id") as string }); }
}
