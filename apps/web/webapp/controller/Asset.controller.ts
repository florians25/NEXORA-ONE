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
import type Context from "sap/ui/model/odata/v4/Context";
import type { ODataContextBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataContextBinding";
import type ODataListBinding from "sap/ui/model/odata/v4/ODataListBinding";
import { request } from "../service/Api";
import AssetBase, { emptyAsset } from "./AssetBase";

/**
 * @namespace nexora.web.controller
 */
export default class Asset extends AssetBase {
	private assetId: string;

	onInit() {
		this.setJson("ui", { found: true });
		this.setJson("ci", emptyAsset());
		this.setJson("impact", { value: [] });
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
		if (this.may("ci.internal")) page.insertSection(await load("AssetInternal"), 1);
		if (this.may("ticket.read")) page.addSection(await load("AssetTickets"));
	}
	private context() { return this.getView()!.getBindingContext() as Context; }

	private bind(id: string) {
		this.assetId = id;
		this.json("ui").setProperty("/found", /^[0-9a-f-]{36}$/i.test(id));
		this.json("impact").setData({ value: [] });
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
	}
	private async loadImpact() {
		try {
			this.json("impact").setData(await request<object>("GET", `/api/v1/configuration-items/${this.assetId}/impact`));
		} catch (e) {
			if ((e as { status?: number }).status !== 404) this.showError(e);
		}
	}

	onNavBack() { this.router().navTo("assets"); }
	async onEdit() {
		if (!this.may("ci.write") || !this.json("ui").getProperty("/found")) return;
		let data: Record<string, unknown> | undefined;
		if (!(await this.run(async () => { data = await request<Record<string, unknown>>("GET", `/odata/v4/ConfigurationItems(${this.assetId})`); }))) return;
		for (const key of Object.keys(data!)) data![key] ??= "";
		await this.openAssetForm(data!);
	}
	protected assetSaved() { this.context().refresh(); }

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
