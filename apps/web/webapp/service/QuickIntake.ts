import Button from "sap/m/Button";
import Dialog from "sap/m/Dialog";
import Label from "sap/m/Label";
import List from "sap/m/List";
import SearchField from "sap/m/SearchField";
import type { SearchField$SearchEvent } from "sap/m/SearchField";
import StandardListItem from "sap/m/StandardListItem";
import Text from "sap/m/Text";
import VBox from "sap/m/VBox";
import type JSONModel from "sap/ui/model/json/JSONModel";
import type BaseController from "../controller/BaseController";
import { openRecord, type Field, type Values } from "../controller/RecordDialog";
import { toDecimal } from "../model/supplyFormatter";
import { ApiError, request } from "./Api";
import { block } from "./formBlocks";
import { openTicket, TICKET } from "./RepairDialogs";
import { NONE } from "./SupplyDialogs";

const R = "/api/v1";
interface Device { id: string; number: string; name: string; type: string; managed: boolean; manufacturer: string; model: string; serial: string; partnerId: string; partnerName: string; repairs: number; open: { id: string; number: string } | null }
interface Customer { id: string; number: string; name: string; email: string; phone: string; walkIn: boolean }
interface Past { id: string; number: string; name: string; partnerId: string; partnerName: string }
interface Found { devices: Device[]; repairs: Past[]; customers: Customer[] }
interface Start { device?: Device; partner?: { id: string; name: string }; deviceName?: string; query: string }
const TYPES = ["workstation", "mobile", "printer", "network", "server", "other"];

/** Geräteannahme am Tresen: erst nachsehen, ob Gerät oder Kunde bekannt ist, dann alles in einem Zug anlegen. */
export default class QuickIntake {
	private readonly owner: BaseController;
	constructor(owner: BaseController) { this.owner = owner; }
	private text(key: string, args?: string[]) { return this.owner.text(key, args); }
	private may(permission: string) { return this.owner.session().permissions.includes(permission); }

	/** Kennung der neuen oder der bereits laufenden Reparatur */
	async open(): Promise<{ id: string; isNew: boolean } | undefined> {
		const start = await this.find();
		if (!start) return undefined;
		if (start.device?.open) return { id: start.device.open.id, isNew: false };
		const id = await this.form(start);
		return id ? { id, isNew: true } : undefined;
	}

	private find(): Promise<Start | undefined> {
		return new Promise((resolve) => {
			let result: Start | undefined, query = "";
			const pick = (start: Omit<Start, "query">) => { result = { ...start, query }; dialog.close(); };
			const list = new List({ noDataText: this.text("fd.nothing"), visible: false, headerText: this.text("fd.known"), headerLevel: "H3" });
			const row = (title: string, description: string, info: string, press: () => void) => {
				const item = new StandardListItem({ type: "Active", wrapping: true, press });
				// Text statt Bindung: Namen dürfen nie als Bindungsausdruck gelesen werden
				item.setTitle(title).setDescription(description).setInfo(info);
				if (info === this.text("fd.inShop")) item.setInfoState("Warning");
				return item;
			};
			const search = async (event: SearchField$SearchEvent) => {
				query = (event.getParameter("query") ?? "").trim();
				list.destroyItems(); list.setVisible(false);
				if (query.length < 3) return;
				await this.owner.run(async () => {
					const { devices, repairs, customers } = await request<Found>("GET", `${R}/repair-intake/lookup?q=${encodeURIComponent(query)}`);
					for (const d of devices) list.addItem(row(d.name, [d.partnerName, d.serial, d.managed ? "" : this.text("fd.foreign"), d.repairs ? this.text("fd.repairs", [String(d.repairs)]) : ""].filter(Boolean).join(" · "), this.text(d.open ? "fd.inShop" : "rep.device"), () => pick({ device: d })));
					for (const r of repairs) list.addItem(row(r.name, [r.partnerName, r.number].join(" · "), this.text("fd.earlier"), () => pick({ partner: { id: r.partnerId, name: r.partnerName }, deviceName: r.name })));
					for (const c of customers) list.addItem(row(c.name, [c.number, c.phone, c.email].filter(Boolean).join(" · "), this.text(c.walkIn ? "fd.walkIn" : "customer"), () => pick({ partner: c })));
					list.setVisible(true);
				}, dialog);
			};
			const field = new SearchField({ placeholder: this.text("fd.searchHint"), search: (event) => void search(event) });
			const mayNew = this.may("partner.walkin") || this.may("partner.write");
			const dialog = new Dialog({
				title: this.text("fd.quick"), contentWidth: "40rem", initialFocus: field,
				content: [new VBox({ renderType: "Bare", items: [new Label({ text: this.text("fd.search"), labelFor: field }), field, new Text({ text: this.text("fd.searchText") }).addStyleClass("nxMuted"), list] }).addStyleClass("nxStack sapUiSmallMargin")],
				buttons: [...(mayNew ? [new Button({ text: this.text("fd.newCustomer"), type: "Emphasized", press: () => pick({}) })] : []), new Button({ text: this.text("cancel"), press: () => dialog.close() })],
				afterClose: () => { dialog.destroy(); resolve(result); }
			});
			this.owner.getView()!.addDependent(dialog);
			dialog.open();
		});
	}

	private async form({ device, partner, deviceName, query }: Start): Promise<string | undefined> {
		const options = (prefix: string, keys: string[]) => keys.map((key) => ({ key, text: this.text(prefix + key) }));
		const known = device ? { id: device.partnerId, name: device.partnerName } : partner, isNew = !known;
		// Was gesucht wurde, muss niemand noch einmal tippen: Ziffern ohne Buchstaben sind eine Telefonnummer, sonst eher eine Seriennummer
		const mail = /^\S+@\S+\.\S+$/.test(query) ? query : "", phone = /^[+\d][\d\s/()-]{5,}$/.test(query) ? query : "", serial = !known && !mail && !phone && /\d/.test(query) && !/\s/.test(query) ? query : "";
		const company = "${r>/customer.kind} === 'company'";
		const customer: Field[] = [
			{ name: "customer.kind", label: "fd.kind", type: "select", options: [{ key: "person", text: this.text("ls.kindPerson") }, { key: "company", text: this.text("ls.kindCompany") }] },
			{ name: "customer.name", label: "fd.company", required: true, visible: company }, { name: "customer.firstName", label: "firstName", maxLength: 100 }, { name: "customer.lastName", label: "lastName", maxLength: 100, required: true, visible: `!(${company})` }, { name: "customer.contact", label: "lastName", maxLength: 100, visible: company },
			{ name: "customer.phone", label: "phone", maxLength: 50, hint: "fd.contactHint" }, { name: "customer.email", label: "email", maxLength: 254 },
			{ name: "customer.street", label: "street" }, { name: "customer.postalCode", label: "postalCode", maxLength: 20 }, { name: "customer.city", label: "city", maxLength: 100 },
			{ name: "separate", label: "fd.separate", type: "check", hint: "fd.separateHint", visible: "!!${r>/isKnown}" }
		];
		let id = "";
		const saved = await openRecord(this.owner, {
			title: this.text("fd.quick"), saveText: this.text("fd.accept"), wide: true,
			fields: [
				{ name: "hint", label: "rep.note", type: "strip" }, ...(isNew ? block("customer", customer) : []),
				...block("rep.device", [{ name: "deviceName", label: "rep.deviceName", required: true }, ...(device ? [] : [{ name: "type", label: "assetType", type: "select", options: options("ciType.", TYPES) } satisfies Field]),
				{ name: "manufacturer", label: "manufacturer", maxLength: 100 }, { name: "model", label: "assetModel", maxLength: 100 }, { name: "serialNumber", label: "serialNumber", maxLength: 100 }, { name: "serialMissingReason", label: "rep.serialMissing", maxLength: 300, visible: "!${r>/serialNumber}" }]),
				...block("mb.faultState", [{ name: "symptom", label: "rep.symptom", type: "area", required: true, maxLength: 5000 }, { name: "condition", label: "rep.condition", type: "area", required: true, maxLength: 5000 }, { name: "accessories", label: "rep.accessories", maxLength: 2000, required: true, hint: "rep.accessoriesHint" },
				{ name: "backupDuty", label: "rep.backupDuty", type: "select", required: true, options: [NONE, ...options("rep.backup.", ["customer", "provider", "not_needed"])] }, { name: "accessDuty", label: "rep.accessDuty", type: "select", required: true, options: [NONE, ...options("rep.access.", ["not_needed", "customer_present", "on_request"])] }]),
				...block("mb.next", [{ name: "promisedOn", label: "rep.promisedOn", type: "date" }, { name: "budgetLimit", label: "rep.budgetLimit", type: "number", hint: "rep.budgetHint" }, { name: "storagePlace", label: "rep.storagePlace", maxLength: 100 },
				...(this.may("ticket.create") ? [{ name: "openTicket", label: "order.ticket", type: "select", hint: "fd.ticketHint", options: TICKET.map((key) => ({ key, text: this.text(`rep.openTicket.${key}`) })) } satisfies Field] : [])])
			],
			data: {
				hint: `${this.text("rep.whatIs")} ${this.text("rep.noSecrets")}`, "customer.kind": "person", "customer.name": "", "customer.firstName": "", "customer.lastName": "", "customer.contact": "", "customer.phone": phone, "customer.email": mail, "customer.street": "", "customer.postalCode": "", "customer.city": "", separate: false, isKnown: false,
				deviceName: device?.name ?? deviceName ?? "", type: "workstation", manufacturer: device?.manufacturer ?? "", model: device?.model ?? "", serialNumber: device?.serial ?? serial, serialMissingReason: "", symptom: "", condition: "", accessories: "", backupDuty: "", accessDuty: "", budgetLimit: "", promisedOn: "", storagePlace: "", openTicket: "auto"
			},
			save: async (v, model) => { id = await this.save(v, model, known?.id, device?.id); }
		});
		return saved ? id : undefined;
	}
	private async save(v: Values, model: JSONModel, partnerId: string | undefined, ciId: string | undefined): Promise<string> {
		const c = (key: string) => String(v[`customer.${key}`] ?? "").trim(), isCompany = c("kind") === "company";
		const customer = { kind: c("kind"), firstName: c("firstName"), lastName: isCompany ? c("contact") : c("lastName"), phone: c("phone"), email: c("email"), street: c("street"), postalCode: c("postalCode"), city: c("city"), ...(isCompany ? { name: c("name") } : {}), ...(v.separate ? { separate: true } : {}) };
		try {
			return (await request<{ id: string }>("POST", `${R}/repairs`, {
				...(partnerId ? { partnerId } : { customer }), ...(ciId ? { ciId } : { device: { type: v.type } }), receive: true, openTicket: openTicket(v.openTicket),
				...Object.fromEntries(["deviceName", "manufacturer", "model", "serialNumber", "serialMissingReason", "symptom", "condition", "accessories", "storagePlace"].map((k) => [k, v[k]])),
				backupDuty: v.backupDuty || null, accessDuty: v.accessDuty || null, promisedOn: v.promisedOn || null, budgetLimit: v.budgetLimit ? toDecimal(v.budgetLimit) : null
			})).id;
		} catch (e) {
			if (e instanceof ApiError && e.code === "CUSTOMER_KNOWN") model.setProperty("/isKnown", true);
			throw e;
		}
	}
}
