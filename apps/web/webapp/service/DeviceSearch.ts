import type Dialog from "sap/m/Dialog";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import type { SearchField$LiveChangeEvent } from "sap/m/SearchField";
import type Table from "sap/m/Table";
import type Control from "sap/ui/core/Control";
import Fragment from "sap/ui/core/Fragment";
import JSONModel from "sap/ui/model/json/JSONModel";
import type BaseController from "../controller/BaseController";
import { request } from "./Api";

const O = "/odata/v4", LIMIT = 100;
/** Ausgeschiedene Geräte nimmt kein neuer Vorgang mehr an; eigene Geräte ohne Kunden gehören nicht hierher */
const USABLE = "PartnerID ne null and Status ne 'retired' and Status ne 'disposed' and Status ne 'lost'";
export interface Device { ID: string; Number: string; Name: string; Type: string; Status: string; Manufacturer: string; Model: string; SerialNumber: string; InventoryNumber: string; PartnerID: string; SiteID: string | null; ContactID: string | null; Partner: { Name: string; Number: string } }
export interface DeviceScope {
	partnerId?: string; partnerName?: string;
	/** Der Kunde steht fest: nur seine Geräte */
	fixed?: boolean;
	multiple?: boolean;
}
type Found = { value: Device[]; "@odata.count": number };

const search = (filter: string, term = "") => request<Found>("GET", `${O}/ConfigurationItems?${new URLSearchParams({
	$select: "ID,Number,Name,Type,Status,Manufacturer,Model,SerialNumber,InventoryNumber,PartnerID,SiteID,ContactID", $expand: "Partner($select=Name,Number)", $filter: filter, $orderby: "Name", $top: String(LIMIT), $count: "true", ...(term ? { $search: term } : {})
}).toString()}`);

/** Gerätesuche als Fenster: über alle Kunden nach Seriennummer, Gerätenummer, Name, Hersteller, Modell oder Kunde. */
export default class DeviceSearch {
	private readonly owner: BaseController;
	private readonly model = new JSONModel({});
	private dialog: Dialog | undefined;
	private timer: ReturnType<typeof setTimeout>;
	private turn = 0;
	private done: ((devices: Device[]) => void) | undefined;
	constructor(owner: BaseController) { this.owner = owner; }

	static possible(owner: BaseController) { return owner.session().permissions.includes("ci.read"); }
	private get base() { return this.owner.getView()!.createId("device"); }
	private table() { return Fragment.byId(this.base, "hits") as Table; }

	/** Liefert die gewählten Geräte; leer nach Abbruch */
	async open(scope: DeviceScope = {}): Promise<Device[]> {
		if (!this.dialog) {
			this.dialog = (await Fragment.load({ id: this.base, name: "nexora.web.fragment.DeviceSearch", controller: this as never })) as Dialog;
			this.dialog.setModel(this.model, "d");
			this.owner.getView()!.addDependent(this.dialog);
		}
		this.model.setData({
			term: "", hits: [], more: "", chosen: 0, busy: false, multiple: !!scope.multiple, partnerId: scope.partnerId ?? "", fixed: !!scope.fixed, own: !!scope.partnerId,
			ownText: this.owner.text("dvs.own", [scope.partnerName ?? ""])
		});
		this.table().removeSelections(true);
		this.dialog.open();
		void this.load();
		return new Promise((resolve) => { this.done = resolve; });
	}
	private async load() {
		const turn = ++this.turn, { term: raw, own, partnerId } = this.model.getData() as { term: string; own: boolean; partnerId: string }, term = raw.trim();
		this.model.setProperty("/busy", true);
		try {
			const scope = own && partnerId ? `${USABLE} and PartnerID eq ${partnerId}` : USABLE;
			// Der Kunde steht nicht am Gerät: seine Treffer kommen aus der Kundensuche dazu
			const [direct, customers] = await Promise.all([search(scope, term), term.length > 1 && !(own && partnerId) ? request<{ value: { ID: string }[] }>("GET", `${O}/BusinessPartners?${new URLSearchParams({ $select: "ID", $top: "20", $search: term }).toString()}`) : { value: [] }]);
			const more = customers.value.length ? await search(`${USABLE} and PartnerID in (${customers.value.map((x) => x.ID).join(",")})`) : null;
			if (turn !== this.turn) return;
			const hits = [...new Map([...direct.value, ...(more?.value ?? [])].map((x) => [x.ID, x])).values()], cut = Number(direct["@odata.count"]) > direct.value.length || Number(more?.["@odata.count"] ?? 0) > (more?.value.length ?? 0);
			this.table().removeSelections(true);
			this.model.setProperty("/chosen", 0);
			this.model.setProperty("/hits", hits.map((x) => ({ ...x, details: [x.Manufacturer, x.Model, x.InventoryNumber].filter(Boolean).join(" · "), partner: x.Partner.Name, state: this.owner.text(`status.${x.Status}`) })));
			this.model.setProperty("/more", cut ? this.owner.text("dvs.more", [String(hits.length)]) : "");
		} catch (e) { if (turn === this.turn) this.owner.showError(e); } finally { if (turn === this.turn) this.model.setProperty("/busy", false); }
	}
	private finish(devices: Device[]) {
		const { done } = this;
		this.done = undefined;
		this.dialog!.close();
		done?.(devices);
	}
	onLive = (event: SearchField$LiveChangeEvent) => {
		const field = event.getSource();
		clearTimeout(this.timer);
		this.timer = setTimeout(() => { this.model.setProperty("/term", field.getValue()); void this.load(); }, 250);
	};
	/** Eingabetaste oder Scanner: Bleibt genau ein Treffer, ist er gemeint. */
	onSearch = async (event: { getSource(): { getValue(): string } }) => {
		clearTimeout(this.timer);
		this.model.setProperty("/term", event.getSource().getValue());
		await this.load();
		const hits = this.model.getProperty("/hits") as Device[];
		if (hits.length === 1 && this.model.getProperty("/term")) this.finish(hits);
	};
	onOwn = () => { void this.load(); };
	onSelection = () => { this.model.setProperty("/chosen", this.table().getSelectedItems().length); };
	onPick = (event: ListItemBase$PressEvent) => { this.finish([(event.getSource() as Control).getBindingContext("d")!.getObject() as Device]); };
	onTake = () => { this.finish(this.table().getSelectedItems().map((i) => i.getBindingContext("d")!.getObject() as Device)); };
	onCancel = () => { this.finish([]); };
	onClosed = () => { this.turn++; clearTimeout(this.timer); this.done?.([]); this.done = undefined; };
}

const searches = new WeakMap<BaseController, DeviceSearch>();
/** Gerätesuche der Seite; ein Fenster je Seite genügt */
export function searchDevices(owner: BaseController, scope?: DeviceScope): Promise<Device[]> {
	let found = searches.get(owner);
	if (!found) searches.set(owner, found = new DeviceSearch(owner));
	return found.open(scope);
}
/** Trägt den Kunden eines gefundenen Geräts in eine Maske mit Kundenfeld ein. Liefert false, wenn er schon dort stand. */
export function takeCustomer(model: JSONModel, field: string, device: Device): boolean {
	if (model.getProperty(`/${field}`) === device.PartnerID) return false;
	// Ohne passenden Vorschlag verwirft das Eingabefeld den Schlüssel
	model.setProperty("/partners", [{ ID: device.PartnerID, ...device.Partner }]);
	model.setProperty("/partnerName", device.Partner.Name);
	model.setProperty(`/${field}`, device.PartnerID);
	return true;
}
