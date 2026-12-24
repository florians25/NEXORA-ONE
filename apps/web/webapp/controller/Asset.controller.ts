import { printLabels } from "../service/labels";
import type Button from "sap/m/Button";
import type { Button$PressEvent } from "sap/m/Button";
import type Dialog from "sap/m/Dialog";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type Table from "sap/m/Table";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type ObjectPageLayout from "sap/uxap/ObjectPageLayout";
import type ObjectPageSection from "sap/uxap/ObjectPageSection";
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
import { INV, openHandover, openStatus, sendStatus, type HandoverItem } from "../service/InventoryDialogs";
import { etag } from "../service/SupplyDialogs";
import { openRecord } from "./RecordDialog";
import MaintenanceDialogs from "../service/MaintenanceDialogs";
import type { MapEdge, MapNode } from "../control/ServiceMap";
import AssetBase, { emptyAsset } from "./AssetBase";
import { itsmRows } from "../service/itsmTools";
import { RecordExtras } from "../service/recordExtras";
import { addDocumentSection, loadDocumentSection } from "../service/documents";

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

	onInit() {
		this.setJson("ui", { found: true });
		this.setJson("ci", emptyAsset());
		this.setJson("impact", { value: [] });
		this.setJson("inv", {});
		this.setJson("itsm", { rows: [] });
		this.setJson("map", { nodes: [], edges: [], rows: [], show: "map" });
		this.setJson("relation", { Kind: "depends_on", TargetID: "", targets: [] });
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
		const page = this.byId("page") as ObjectPageLayout;
		const load = async (name: string) => await this.loadFragment({ name: `nexora.web.fragment.${name}`, addToDependents: false }) as ObjectPageSection;
		if (this.may("ci.internal")) { page.insertSection(await load("AssetInternal"), 1); page.insertSection(await load("AssetInventory"), 1); }
		if (this.may("ticket.read")) page.addSection(await load("AssetTickets"));
		if (this.mayService()) { this.setJson("svc", {}); page.addSection(await load("AssetRepairs")); }
		if (this.may("ci.internal")) page.addSection(await load("AssetItsm"));
		if (this.mayOrigin()) { this.setJson("origin", { value: [] }); page.addSection(await load("AssetOrigin")); }
		await addDocumentSection(this);
	}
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
				}
			}
		});
		void this.loadImpact();
		void (this.custom ??= new RecordExtras(this, "asset", "page", () => this.custom!.load(this.assetId))).load(id);
		void this.loadService();
		void this.loadOrigin();
		void loadDocumentSection(this, "asset", id, () => (this.context()?.getProperty("PartnerID") as string | undefined) ?? null);
		if (this.may("ci.internal")) void this.loadItsm();
		void this.loadInventory();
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
	onOpenTicket(event: ListItemBase$PressEvent) { this.router().navTo("ticket", { id: event.getSource().data("ref") as string }); }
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
