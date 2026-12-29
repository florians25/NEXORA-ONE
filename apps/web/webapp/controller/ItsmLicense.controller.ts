import type Event from "sap/ui/base/Event";
import type VBox from "sap/m/VBox";
import type Control from "sap/ui/core/Control";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import { ApiError, request } from "../service/Api";
import { berlinDay } from "../service/dates";
import { orNull, pick, readAll, searchItems } from "../service/itsmTools";
import { foldCard } from "../service/foldCard";
import ItsmBase from "./ItsmBase";
import { openRecord, type Values } from "./RecordDialog";

const O = "/odata/v4";
type License = Values & { ID: string; PartnerID: string; Name: string; Metric: "user" | "device"; Quantity: number; Available: number; ExpiresOn: string | null; AutoRenew: boolean; "@odata.etag": string };
interface Assignment { ID: string; "@odata.etag": string; ContactID: string | null; CiID: string | null; Contact: { FirstName: string; LastName: string; Email: string } | null; Ci: { Name: string; Number: string } | null; itemId?: string | null }

/**
 * Lizenz mit Zuweisungen an Benutzer oder Geräte.
 * @namespace nexora.web.controller
 */
export default class ItsmLicense extends ItsmBase {
	private licenseId = "";

	onInit() {
		this.setJson("l", { state: "loading" });
		foldCard(this, "license-detailCard", this.byId("detailCard") as VBox, true);
		this.router().getRoute("license")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const { id } = event.getParameter("arguments") as { id: string };
			if (id !== this.licenseId) this.json("l").setData({ state: "loading" });
			this.licenseId = id;
			void this.load();
		});
	}
	private data() { return this.json("l").getData() as { record: License; assignments: Assignment[] }; }
	private async load() {
		const id = this.licenseId;
		if (!/^[0-9a-f-]{36}$/i.test(id)) { this.json("l").setData({ state: "missing" }); return; }
		try {
			const [record, assignments] = await Promise.all([
				request<License>("GET", `${O}/Licenses(${id})?$expand=Partner($select=Name)`),
				readAll<Assignment>(`${O}/LicenseAssignments?$filter=LicenseID eq ${id}&$expand=Contact($select=FirstName,LastName,Email),Ci($select=Name,Number)&$orderby=CreatedAt`)
			]);
			if (id !== this.licenseId) return;
			const days = record.ExpiresOn ? Math.round((Date.parse(record.ExpiresOn) - Date.parse(berlinDay())) / 86_400_000) : null;
			this.json("l").setData({
				state: "ready", record, expires: record.ExpiresOn ? `${this.formatter.day(record.ExpiresOn)} (${record.AutoRenew ? this.text("itm.renewsItself") : this.itm.days.call(this, days)})` : "–", expiresState: record.AutoRenew ? "None" : this.itm.daysState(days),
				overText: this.text("itm.overLicensed", [String(-record.Available)]), freeText: this.text("itm.underLicensed", [String(record.Available)]),
				assignments: assignments.map((a) => ({ ...a, itemId: a.CiID, title: a.Contact ? `${a.Contact.FirstName} ${a.Contact.LastName}`.trim() : a.Ci?.Name ?? "–", sub: a.Contact?.Email ?? a.Ci?.Number ?? "" }))
			});
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) this.json("l").setData({ state: "missing" });
			else this.showError(e);
		}
	}
	private contacts(partnerId: string) {
		return async (q: string) => (await request<{ value: { ID: string; FirstName: string; LastName: string; Email: string }[] }>("GET", `${O}/BusinessPartners(${partnerId})/Contacts?${new URLSearchParams({ $select: "ID,FirstName,LastName,Email", $top: "50", ...(q ? { $search: q } : {}) }).toString()}`))
			.value.map((c) => ({ id: c.ID, title: `${c.FirstName} ${c.LastName}`.trim(), description: c.Email }));
	}
	async onAssign() {
		const { record, assignments } = this.data(), user = record.Metric === "user";
		const taken = new Set(assignments.map((a) => a.ContactID ?? a.CiID)), find = user ? this.contacts(record.PartnerID) : searchItems(this, record.PartnerID);
		const ids = await pick(this, { title: this.text(user ? "itm.assignUsers" : "itm.assignDevices"), multi: true, search: async (q) => (await find(q)).filter((c) => !taken.has(c.id)) });
		if (!ids.length) return;
		if (await this.run(async () => { for (const id of ids) await request("POST", `${O}/LicenseAssignments`, { LicenseID: record.ID, [user ? "ContactID" : "CiID"]: id }); })) this.toast();
		await this.load();
	}
	private row(event: Event) { return (event.getSource() as unknown as Control).getBindingContext("l")!.getObject() as Assignment; }
	async onUnassign(event: Event) {
		const row = this.row(event);
		if (await this.run(() => request("DELETE", `${O}/LicenseAssignments(${row.ID})`, undefined, { "If-Match": row["@odata.etag"] }))) this.toast();
		await this.load();
	}
	onOpenDevice(event: Event) { const { itemId } = this.row(event); if (itemId) this.router().navTo("asset", { id: itemId }); }
	onOpenPartner() { this.router().navTo("partner", { id: this.data().record.PartnerID }); }
	onNavBack() { this.router().navTo("licenses", {}); }
	async onEdit() {
		if (!this.may("ci.write") || this.json("l").getProperty("/state") !== "ready") return;
		const { record } = this.data();
		if (await openRecord(this, {
			title: this.text("itm.license.edit"),
			fields: [{ name: "Name", group: "mc.g.license", label: "name", required: true }, { name: "Vendor", label: "manufacturer", maxLength: 100 }, { name: "Quantity", group: "mc.g.scope", label: "itm.quantity", type: "number", required: true }, { name: "ExpiresOn", label: "expiresOn", type: "date" }, { name: "AutoRenew", label: "itm.renewal", type: "check", hint: "itm.autoRenew" },
				{ name: "SecretReference", group: "mc.g.more", label: "secretReference", hint: "secretReferenceHint", maxLength: 300 }, { name: "Notes", label: "assetNotes", type: "area", maxLength: 5000 }, { name: "Active", label: "status", type: "check", hint: "itm.activeHint" }],
			data: { ...record, Quantity: String(record.Quantity), ExpiresOn: record.ExpiresOn ?? "" },
			save: (d) => this.send("Licenses", record, { Name: d.Name, Vendor: d.Vendor, Quantity: Number(d.Quantity), ExpiresOn: orNull(d.ExpiresOn), AutoRenew: d.AutoRenew, SecretReference: d.SecretReference, Notes: d.Notes, Active: d.Active })
		})) { this.toast(); await this.load(); }
	}
}
