import type List from "sap/m/List";
import type Button from "sap/m/Button";
import type Dialog from "sap/m/Dialog";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import Menu from "sap/m/Menu";
import MenuItem from "sap/m/MenuItem";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type Table from "sap/m/Table";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import HashChanger from "sap/ui/core/routing/HashChanger";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import Messaging from "sap/ui/core/Messaging";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import type Context from "sap/ui/model/odata/v4/Context";
import type { ODataContextBinding$DataReceivedEvent } from "sap/ui/model/odata/v4/ODataContextBinding";
import type ODataListBinding from "sap/ui/model/odata/v4/ODataListBinding";
import type ODataModel from "sap/ui/model/odata/v4/ODataModel";
import contractFormatter from "../model/contractFormatter";
import projectFormatter from "../model/projectFormatter";
import orderFormatter from "../model/orderFormatter";
import type { Contact, Site } from "../model/types";
import formatter from "../model/formatter";
import { request } from "../service/Api";
import BaseController from "./BaseController";
import { openRecord } from "./RecordDialog";
import PartnerSales from "./PartnerSales";
import PartnerTimes from "./PartnerTimes";
import { RecordExtras } from "../service/recordExtras";
import { addDocumentSection, loadDocumentSection } from "../service/documents";
import { FLOW_ICONS, flowTexts } from "../service/documentFlow";
import { WorkPage } from "../service/workPage";
import { relatedRow } from "../service/related";

const EDIT_GROUP = "partnerEdit";
const PER_TYPE = 3;
const newSite = (): Site => ({
	Name: "", Street: "", AddressAddition: "", PostalCode: "", City: "", Country: "DE", FederalState: null, Phone: "", AccessNote: "", IsPrimary: false, IsBilling: false, IsDelivery: false
});
interface OpenProcess { type: string; variant: string | null; id: string; number: string; title: string; status: string; route: string }
/** Vorgänge, die sich für einen Partner anlegen lassen: Recht, Bezeichnung, Ziel. Die Zielseite öffnet ihre Anlage mit dem Partner. */
const CREATE = [["ticket.create", "createTicket", "tickets"], ["order.write", "order.create", "orders"], ["sales.write", "sal.quote.create", "quotes"], ["sales.write", "sal.order.create", "salesOrders"], ["sales.write", "sal.opportunity.create", "pipeline"], ["contract.write", "con.create", "contracts"], ["project.write", "prj.create", "projects"]];
interface Undeliverable { id: string; address: string; code: string; since: string }
const newContact = (): Contact => ({ SiteID: null, Salutation: "", FirstName: "", LastName: "", JobTitle: "", Email: "", Phone: "", Mobile: "", IsPrimary: false, StatusMail: false });

/**
 * @namespace nexora.web.controller
 */
export default class Partner extends BaseController {
	private custom: RecordExtras | undefined;
	cf = contractFormatter;
	pf = projectFormatter;
	of = orderFormatter;
	private partnerId: string;
	private work: WorkPage;
	sales: PartnerSales | undefined;
	times: PartnerTimes | undefined;

	onInit() {
		this.setJson("ui", { edit: false, found: true, siteCount: 0, contactCount: 0, mayCreate: CREATE.some(([permission]) => this.may(permission)) });
		this.setJson("open", { value: [], more: "" });
		this.setJson("site", newSite());
		this.setJson("contact", { ...newContact(), sites: [] });
		this.setJson("undeliverable", { byAddress: {} });
		this.setJson("sla", { value: [] });
		this.setJson("summary", { tiles: [] });
		if (this.may("partner.internal")) request<object>("GET", "/api/v1/sla-policies").then((r) => this.json("sla").setData(r), (e) => this.showError(e));
		if (this.may("sales.read")) this.sales = new PartnerSales(this);
		if (this.may("time.read")) this.times = new PartnerTimes(this);
		this.work = new WorkPage(this, "partner", []);
		(this.byId("openProcesses") as List).bindItems({ path: "open>/value", templateShareable: false, template: relatedRow("open", (event) => this.onOpenProcess(event as never)) });
		const sections = this.addParts();
		this.router().getRoute("partner")!.attachPatternMatched(async (event: Route$PatternMatchedEvent) => {
			const { id } = event.getParameter("arguments") as { id: string };
			await sections;
			this.bind(id);
		});
	}
	private may(permission: string) { return this.session().permissions.includes(permission); }
	private async addParts() {
		await this.work.fill([
			["ticket.read", "PartnerTickets", "serviceHost"], ["order.read", "PartnerOrders", "serviceHost"], ["project.read", "PartnerProjects", "serviceHost"], ["time.read", "PartnerTimes", "serviceHost"],
			["sales.read", "PartnerSales", "salesHost"], ["contract.read", "PartnerContracts", "salesHost"], ["ci.read", "PartnerAssets", "assetHost"], ["partner.internal", "PartnerInternal", "masterHost"]
		]);
		await addDocumentSection(this);
		await this.work.fill([["audit.read", "PartnerHistory", "filesHost"]]);
	}
	private odata() { return this.getOwnerComponent()!.getModel() as ODataModel; }
	private context() { return this.getView()!.getBindingContext() as Context; }

	private bind(id: string) {
		if (this.odata().hasPendingChanges(EDIT_GROUP)) this.odata().resetChanges(EDIT_GROUP);
		this.partnerId = id;
		this.json("ui").setData({ edit: false, found: /^[0-9a-f-]{36}$/i.test(id) }, true);
		if (!this.json("ui").getProperty("/found")) return;
		this.getView()!.bindElement({
			path: `/BusinessPartners(${id})`,
			parameters: { $$updateGroupId: EDIT_GROUP },
			events: {
				dataReceived: (event: ODataContextBinding$DataReceivedEvent) => {
					const error = event.getParameter("error") as (Error & { status?: number }) | undefined;
					if (error?.status === 404) this.json("ui").setProperty("/found", false);
					else if (error) this.showError(error);
				}
			}
		});
		this.work.show(id);
		void this.loadOpen(id);
		void this.loadSummary(id);
		void this.loadUndeliverable(id);
		void (this.custom ??= new RecordExtras(this, "partner", "extras", () => this.custom!.load(this.partnerId))).load(id);
		void this.sales?.load(id);
		void this.times?.load(id);
		void loadDocumentSection(this, "partner", id, () => id);
		if (this.may("audit.read")) {
			const history = (this.byId("history") as Table).getBinding("items") as ODataListBinding;
			history.filter(new Filter("PartnerID", FilterOperator.EQ, id));
			if (history.isSuspended()) history.resume();
		}
	}

	// ── Unzustellbare Adressen ──
	private async loadUndeliverable(id: string) {
		this.json("undeliverable").setData({ byAddress: {} });
		try {
			const { value } = await request<{ value: Undeliverable[] }>("GET", `/api/v1/communication/undeliverable?partnerId=${id}`);
			if (id === this.partnerId) this.json("undeliverable").setData({ byAddress: Object.fromEntries(value.map((u) => [u.address, u])) });
		} catch (e) { this.showError(e); }
	}
	isUndeliverable(email: string | null, byAddress: Record<string, Undeliverable> | null) { return !!email && !!byAddress?.[email.toLowerCase()]; }
	onReachable() {
		const { id } = this.json("contact").getProperty("/undeliverable") as Undeliverable;
		void this.run(async () => {
			await request("DELETE", `/api/v1/communication/undeliverable/${id}`);
			this.json("contact").setProperty("/undeliverable", null);
			MessageToast.show(this.text("mbx.reachableDone"));
			await this.loadUndeliverable(this.partnerId);
		}, this.byId("contactDialog") as Dialog);
	}

	/** Kennzahlen im Kopf; nur Werte, die der Server für diese Rechte liefert, werden zu Kacheln. */
	private async loadSummary(id: string) {
		this.json("summary").setData({ tiles: [] });
		try {
			const data = await request<Record<string, number | null> & { lastActivity?: string | null }>("GET", `/api/v1/partners/${id}/summary`);
			if (id !== this.partnerId) return;
			const tile = (key: string, route: string, query: Record<string, string>, state = "None") =>
				(data[key] === undefined ? [] : [{ label: this.text(`hm.kpi.${key}`), value: String(data[key]), state: data[key] ? state : "None", route, query: { ...query, partner: id, v: "std" } }]);
			this.json("summary").setData({
				tiles: [
					...tile("open", "tickets", {}), ...tile("overdue", "tickets", { view: "overdue" }, "Error"), ...tile("unanswered", "tickets", { view: "unanswered" }, "Warning"),
					...tile("devices", "assets", {}), ...tile("expiring", "assets", { expiring: "1" }, "Warning")
				],
				activity: data.lastActivity === undefined ? "" : this.text("pt.lastActivity", [this.formatter.dateTime(data.lastActivity)])
			});
		} catch (e) { if ((e as { status?: number }).status !== 404) this.showError(e); }
	}
	onSummary(event: Event) {
		const { route, query } = (event.getSource() as Control).getBindingContext("summary")!.getObject() as { route: string; query: Record<string, string> };
		this.router().navTo(route, { "?query": query });
	}
	onOpenAsset(event: ListItemBase$PressEvent) { this.router().navTo("asset", { id: (event.getSource().getBindingContext() as Context).getProperty("ID") as string }); }

	onOpenInventory() { this.router().navTo("assets", { "?query": { partner: this.partnerId, status: "present", v: "std" } }); }
	onPersonInventory(event: { getSource(): Control }) { this.router().navTo("inventoryPerson", { id: event.getSource().getBindingContext()!.getProperty("ID") as string }); }

	onSiteCount() { this.setCount("sites", "/siteCount"); }
	onContactCount() { this.setCount("contacts", "/contactCount"); }
	private setCount(table: string, path: string) { this.json("ui").setProperty(path, ((this.byId(table) as Table).getBinding("items") as ODataListBinding).getCount() ?? 0); }

	/** Was gerade läuft: Tickets, Reparaturen, Aufträge, Angebote, Rechnungen – je nach Recht */
	private async loadOpen(id: string) {
		this.json("open").setData({ value: [], more: "" });
		try {
			const { value, counts } = await request<{ value: OpenProcess[]; counts: Record<string, number> }>("GET", `/api/v1/partners/${id}/open-processes`);
			if (id !== this.partnerId) return;
			const shown = (type: string) => value.filter((x) => x.type === type).slice(0, PER_TYPE);
			const more = Object.entries(counts).filter(([type, n]) => n > shown(type).length).map(([type, n]) => `${n - shown(type).length} × ${flowTexts(this, { type, variant: null, status: "" }).typeText}`);
			this.json("open").setData({
				value: Object.keys(counts).flatMap(shown).map((x) => ({ ...x, ...flowTexts(this, x), heading: [x.number, x.title].filter(Boolean).join(" · "), icon: `sap-icon://${FLOW_ICONS[x.type] ?? "document"}` })),
				more: more.length ? this.text("ma.openMore", [more.join(", ")]) : ""
			});
		} catch (e) { if ((e as { status?: number }).status !== 404) this.showError(e); }
	}
	onOpenProcess(event: ListItemBase$PressEvent) { HashChanger.getInstance().setHash((event.getSource().getBindingContext("open")!.getObject() as OpenProcess).route); }
	onNewProcess(event: { getSource(): Button }) {
		const source = event.getSource(), items = CREATE.filter(([permission]) => this.may(permission)).map(([, text, route]) => new MenuItem({ text: this.text(text), press: () => this.router().navTo(route, { "?query": { newFor: this.partnerId } }) }));
		const menu = new Menu({ items, closed: () => setTimeout(() => menu.destroy()) });
		source.addDependent(menu);
		menu.openBy(source);
	}
	onAddTicket() { this.router().navTo("tickets", { "?query": { newFor: this.partnerId } }); }
	onAddContract() { this.router().navTo("contracts", { "?query": { newFor: this.partnerId } }); }
	onOpenContract(event: ListItemBase$PressEvent) { this.router().navTo("contract", { id: (event.getSource().getBindingContext() as Context).getProperty("ID") as string }); }
	onAddProject() { this.router().navTo("projects", { "?query": { newFor: this.partnerId } }); }
	onOpenProject(event: ListItemBase$PressEvent) { this.router().navTo("project", { id: (event.getSource().getBindingContext() as Context).getProperty("ID") as string }); }
	onAddOrder() { this.router().navTo("orders", { "?query": { newFor: this.partnerId } }); }
	onOpenOrder(event: ListItemBase$PressEvent) { this.router().navTo("order", { id: (event.getSource().getBindingContext() as Context).getProperty("ID") as string }); }
	onOpenTicket(event: ListItemBase$PressEvent) { this.router().navTo("ticket", { id: (event.getSource().getBindingContext() as Context).getProperty("ID") as string }); }

	onNavBack() { this.router().navTo("partners"); }
	/** Den angezeigten Partner mit einem anderen zusammenführen; welcher bleibt, lässt sich auf der Vergleichsseite tauschen. */
	async onMergeWith() {
		let other = "";
		if (await openRecord(this, {
			title: this.text("mrg.with"), saveText: this.text("mrg.compare"), data: { partnerId: "" }, fields: [{ name: "partnerId", label: "mrg.other", type: "partner", required: true }],
			save: async (v) => { other = await Promise.resolve(String(v.partnerId)); }
		}) && other) this.router().navTo("partnerMerge", { source: other, target: this.partnerId });
	}
	onOpenMerged() { this.router().navTo("partner", { id: this.context().getProperty("MergedIntoID") as string }); }

	// ── Stammdaten: Zwei-Wege-Bindung mit eigener Änderungsgruppe und ETag-Prüfung ──
	onEdit() {
		if (this.context()?.getProperty("MergedIntoID")) return;
		if (!this.json("ui").getProperty("/found") || !this.may("partner.write")) return;
		this.work.open("overview");
		this.json("ui").setProperty("/edit", true);
		const field = (this.byId("name") as Control).getVisible() ? "name" : "email";
		setTimeout(() => (this.byId(field) as Control).focus());
	}
	onCancel() {
		const discard = () => {
			this.odata().resetChanges(EDIT_GROUP);
			Messaging.removeAllMessages();
			this.json("ui").setProperty("/edit", false);
		};
		if (!this.odata().hasPendingChanges(EDIT_GROUP)) { discard(); return; }
		MessageBox.confirm(this.text("discardChanges"), { onClose: (action: string | null) => { if (action === (MessageBox.Action.OK as string)) discard(); } });
	}
	async onSave() {
		if (!this.json("ui").getProperty("/edit")) return;
		(document.activeElement as HTMLElement | null)?.blur(); // letzte Eingabe übernehmen
		if (!this.odata().hasPendingChanges(EDIT_GROUP)) { this.json("ui").setProperty("/edit", false); return; }
		Messaging.removeAllMessages();
		await this.run(() => this.odata().submitBatch(EDIT_GROUP) as unknown as Promise<void>);
		if (!this.odata().hasPendingChanges(EDIT_GROUP)) {
			this.json("ui").setProperty("/edit", false);
			MessageToast.show(this.text("saved"));
			this.refreshHistory();
			// Vom Server abgeleitete Werte (Name, Nummern) nachladen
			void this.context().requestSideEffects([{ $PropertyPath: "*" }]);
			return;
		}
		const messages = Messaging.getMessageModel().getData() as { getMessage(): string; getTechnicalDetails(): { httpStatus?: number } | undefined; getTargets(): string[] }[];
		if (messages.some((m) => m.getTechnicalDetails()?.httpStatus === 412)) {
			MessageBox.warning(this.text("conflict"), {
				actions: [this.text("reloadCurrent"), MessageBox.Action.CANCEL],
				emphasizedAction: this.text("reloadCurrent"),
				onClose: (action: string | null) => {
					if (action !== this.text("reloadCurrent")) return;
					this.odata().resetChanges(EDIT_GROUP);
					Messaging.removeAllMessages();
					this.context().refresh();
				}
			});
		} else MessageBox.error([...new Set(messages.map((m) => m.getMessage()))].join("\n") || this.text("networkError"));
	}
	private refreshHistory() {
		if (this.may("audit.read")) ((this.byId("history") as Table).getBinding("items") as ODataListBinding).refresh();
	}

	// ── Standorte und Ansprechpartner ──
	private canWrite() { return this.may("partner.write"); }
	onAddSite() { this.json("site").setData(newSite()); void this.openDialog("Site"); }
	onAddContact() { void this.openContact(newContact()); }
	async onOpenSite(event: ListItemBase$PressEvent) {
		const id = (event.getSource().getBindingContext() as Context).getProperty("ID") as string;
		await this.run(async () => this.json("site").setData(await request<object>("GET", `/odata/v4/Sites(${id})`)));
		void this.openDialog("Site");
	}
	async onOpenContact(event: ListItemBase$PressEvent) {
		const id = (event.getSource().getBindingContext() as Context).getProperty("ID") as string;
		let contact: Contact | undefined;
		if (await this.run(async () => { contact = await request<Contact>("GET", `/odata/v4/Contacts(${id})`); })) await this.openContact(contact!);
	}
	private async openContact(contact: Contact) {
		await this.run(async () => {
			const { value } = await request<{ value: object[] }>("GET", `/odata/v4/BusinessPartners(${this.partnerId})/Sites?$select=ID,Name`);
			const gone = (this.json("undeliverable").getProperty("/byAddress") as Record<string, Undeliverable>)[contact.Email.toLowerCase()];
			this.json("contact").setData({ ...contact, undeliverable: gone ? { ...gone, text: this.text("mbx.contactUndeliverable", [gone.address, formatter.dateTime(gone.since), gone.code]) } : null, SiteID: contact.SiteID ?? "", sites: [{ ID: "", Name: "–" }, ...value] });
			await this.openDialog("Contact");
		});
	}
	onSaveSite() { return this.saveChild("Sites", "site", newSite()); }
	onSaveContact() { return this.saveChild("Contacts", "contact", newContact()); }

	private async saveChild(set: string, name: "site" | "contact", template: object) {
		if (!this.canWrite()) return;
		const data = this.json(name).getData() as Record<string, unknown>;
		// Nur änderbare Felder senden; leere Auswahl bedeutet "nicht gesetzt"
		const body = Object.fromEntries(Object.keys(template).map((k) => [k, ["SiteID", "FederalState"].includes(k) ? data[k] || null : data[k]]));
		const dialog = this.byId(`${name}Dialog`) as Dialog;
		const saved = await this.run(() => data.ID
			? request("PATCH", `/odata/v4/${set}(${data.ID as string})`, body, { "If-Match": data["@odata.etag"] as string })
			: request("POST", `/odata/v4/BusinessPartners(${this.partnerId})/${set}`, body), dialog);
		if (saved) this.childChanged(dialog);
	}
	onDeleteSite() { this.deleteChild("Sites", "site"); }
	onDeleteContact() { this.deleteChild("Contacts", "contact"); }
	private deleteChild(set: string, name: "site" | "contact") {
		const data = this.json(name).getData() as Record<string, string>;
		const dialog = this.byId(`${name}Dialog`) as Dialog;
		MessageBox.confirm(this.text(name === "site" ? "deleteSiteConfirm" : "deleteContactConfirm"), {
			actions: [this.text("delete"), MessageBox.Action.CANCEL],
			emphasizedAction: this.text("delete"),
			onClose: async (action: string | null) => {
				if (action === this.text("delete") && (await this.run(() => request("DELETE", `/odata/v4/${set}(${data.ID})`, undefined, { "If-Match": data["@odata.etag"] }), dialog)))
					this.childChanged(dialog);
			}
		});
	}
	private childChanged(dialog: Dialog) {
		dialog.close();
		MessageToast.show(this.text("saved"));
		void this.loadUndeliverable(this.partnerId);
		// Beide Listen: Ansprechpartner zeigen Standortnamen, Haupteinträge wechseln mit
		for (const id of ["sites", "contacts"]) ((this.byId(id) as Table).getBinding("items") as ODataListBinding).refresh();
		this.refreshHistory();
	}
}
