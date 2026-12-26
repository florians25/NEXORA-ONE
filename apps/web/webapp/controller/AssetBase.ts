import type Dialog from "sap/m/Dialog";
import MessageToast from "sap/m/MessageToast";
import { request } from "../service/Api";
import { toDecimal } from "../model/supplyFormatter";
import { berlinDay } from "../service/dates";
import BaseController from "./BaseController";

interface CiTemplate { ID: string; Type: string; Manufacturer: string; Model: string; Criticality: number; WarrantyMonths: number | null; Notes: string }
const FIELDS = ["Name", "Type", "Manufacturer", "Model", "SerialNumber", "InventoryNumber", "Room", "Ownership"] as const;
const OPTIONAL = ["SiteID", "ContactID", "WarrantyUntil", "ExpiresOn", "PurchasedOn", "ReplaceOn"] as const;
const INTERNAL = ["Notes", "SecretReference", "Supplier", "ReceiptReference", "ValueVisible"] as const;

export const emptyAsset = (): Record<string, unknown> => ({
	own: false, PartnerID: "", Name: "", Type: "workstation", Status: "active", Criticality: "2", Manufacturer: "", Model: "", SerialNumber: "", InventoryNumber: "",
	SiteID: "", ContactID: "", WarrantyUntil: "", ExpiresOn: "", Notes: "", SecretReference: "",
	Room: "", Ownership: "customer", OwnershipUntil: "", PurchasedOn: "", ReplaceOn: "", PurchaseValue: "", ValueVisible: false, Supplier: "", ReceiptReference: "", StewardID: "", stewards: [], sites: [], contacts: [], duplicate: "", templates: [], templateId: ""
});

/**
 * Gemeinsamer Dialog zum Anlegen und Bearbeiten eines Geräts.
 * @namespace nexora.web.controller
 */
export default class AssetBase extends BaseController {
	protected async openAssetForm(data: Record<string, unknown>) {
		this.json("ci").setData({ ...emptyAsset(), ...data, own: data.ID ? !data.PartnerID : !!data.own, ...(!data.ID && data.own ? { Ownership: "provider" } : {}), Criticality: String(data.Criticality ?? 2) });
		if (data.PartnerID) await this.run(() => this.loadChoices(data.PartnerID as string));
		if (this.session().permissions.includes("ci.internal")) await this.run(async () => {
			const { value } = await request<{ value: { ID: string; DisplayName: string }[] }>("GET", "/odata/v4/Agents?$select=ID,DisplayName&$filter=Active eq true&$orderby=DisplayName");
			this.json("ci").setProperty("/stewards", [{ key: "", text: "–" }, ...value.map((a) => ({ key: a.ID, text: a.DisplayName }))]);
		});
		if (!data.ID && this.session().permissions.includes("ci.internal")) await this.run(async () => {
			const { value } = await request<{ value: object[] }>("GET", "/odata/v4/CiTemplates?$filter=Active eq true&$orderby=Name");
			this.json("ci").setProperty("/templates", value.length ? [{ ID: "", Name: "–" }, ...value] : []);
		});
		await this.openDialog("AssetForm");
	}
	/** Übernimmt die Werte der Vorlage; alles bleibt änderbar. */
	onTemplate() {
		const model = this.json("ci"), { templates, templateId } = model.getData() as { templates: CiTemplate[]; templateId: string };
		const t = templates.find((x) => x.ID === templateId);
		if (!t?.ID) return;
		const until = new Date(`${berlinDay()}T00:00:00Z`);
		if (t.WarrantyMonths) until.setUTCMonth(until.getUTCMonth() + t.WarrantyMonths);
		this.patch(model, { Type: t.Type, Manufacturer: t.Manufacturer, Model: t.Model, Criticality: String(t.Criticality), Notes: t.Notes, ...(t.WarrantyMonths ? { WarrantyUntil: until.toISOString().slice(0, 10) } : {}) });
	}
	/** Standorte und Ansprechpartner des gewählten Kunden */
	private async loadChoices(partnerId: string) {
		const [sites, contacts] = await Promise.all([
			request<{ value: object[] }>("GET", `/odata/v4/BusinessPartners(${partnerId})/Sites?$select=ID,Name`),
			request<{ value: { ID: string; FirstName: string; LastName: string }[] }>("GET", `/odata/v4/BusinessPartners(${partnerId})/Contacts?$select=ID,FirstName,LastName`)
		]);
		const none = { ID: "", Name: "–" };
		this.json("ci").setProperty("/sites", [none, ...sites.value]);
		this.json("ci").setProperty("/contacts", [none, ...contacts.value.map((c) => ({ ID: c.ID, Name: `${c.FirstName} ${c.LastName}`.trim() }))]);
	}
	/** Eigenes Gerät: kein Kunde und damit kein Standort und keine Person des Kunden */
	onOwn() {
		const model = this.json("ci"), own = model.getProperty("/own") as boolean;
		this.patch(model, { PartnerID: "", SiteID: "", ContactID: "", ValueVisible: false, Ownership: own ? "provider" : "customer" });
	}
	async onPartnerChange() {
		const model = this.json("ci");
		model.setProperty("/SiteID", "");
		model.setProperty("/ContactID", "");
		const partnerId = model.getProperty("/PartnerID") as string;
		if (partnerId) await this.run(() => this.loadChoices(partnerId));
	}
	async onCheckSerial() {
		const d = this.json("ci").getData() as Record<string, string>;
		const query = new URLSearchParams({ serialNumber: d.SerialNumber, manufacturer: d.Manufacturer, ...(d.ID ? { excludeId: d.ID } : {}) }).toString();
		try {
			const { value } = await request<{ value: { number: string; name: string }[] }>("GET", `/api/v1/configuration-items/duplicates?${query}`);
			this.json("ci").setProperty("/duplicate", value.map((v) => `${v.number} ${v.name}`).join(", "));
		} catch (e) { this.showError(e); }
	}
	async onSaveAsset() {
		const data = this.json("ci").getData() as Record<string, unknown>;
		const internal = this.session().permissions.includes("ci.internal");
		const body: Record<string, unknown> = { Criticality: Number(data.Criticality) };
		for (const key of [...FIELDS, ...(internal ? INTERNAL : [])]) body[key] = data[key];
		for (const key of OPTIONAL) body[key] = data[key] || null;
		body.OwnershipUntil = data.Ownership === "customer" ? null : data.OwnershipUntil || null;
		if (internal) Object.assign(body, { StewardID: data.StewardID || null, PurchaseValue: toDecimal(data.PurchaseValue) || null });
		// Den Zustand ändert später nur der eigene Vorgang, weil er begründet und festgehalten wird
		if (!data.ID) Object.assign(body, { ...(data.own ? { PartnerID: null } : data.PartnerID ? { PartnerID: data.PartnerID } : {}), Status: data.Status });
		const dialog = this.byId("assetDialog") as Dialog;
		let id = "";
		const saved = await this.run(async () => {
			id = (data.ID
				? await request<{ ID: string }>("PATCH", `/odata/v4/ConfigurationItems(${data.ID as string})`, body, { "If-Match": data["@odata.etag"] as string })
				: await request<{ ID: string }>("POST", "/odata/v4/ConfigurationItems", body)).ID;
		}, dialog);
		if (!saved) return;
		dialog.close();
		MessageToast.show(this.text("saved"));
		this.assetSaved(id);
	}
	protected assetSaved(_id: string) { /* je Ansicht */ }
}
