import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import type ODataModel from "sap/ui/model/odata/v4/ODataModel";
import type BaseController from "../controller/BaseController";
import { request } from "./Api";
import { customRules } from "./customFilter";
import { addDays, berlinDay, berlinStart } from "./dates";
import { all, defaultsOf, filtersOf, searchOf, type ListField, type ListSort, type Option, type State } from "./ListSupport";

/**
 * Filter und Sortierung der wichtigsten Listen an einer Stelle: Die Seite zeigt damit ihre Treffer, und eine Kachel der
 * Startseite zählt mit denselben Bedingungen, ohne die Seite zu laden.
 */
interface Extras {
	/** Eigene Felder der Person; beim Zählen stehen hier nur die Bedingungen */
	custom?: ListField[];
	/** Warteschlangen, in denen die Person Mitglied ist; null, solange sie nicht feststehen */
	queues?: () => string[] | null;
}
export interface ListRules {
	/** i18n-Schlüssel der Bezeichnung */
	label: string;
	route: string;
	/** OData-Menge und Recht zum Lesen */
	set: string;
	permission: string;
	/** Die Liste hat außer der Tabelle weitere Darstellungen; eine Kachel führt immer zur Tabelle */
	modes?: boolean;
	extra?: State;
	fields(owner: BaseController, extras: Extras): ListField[];
	sorts(owner: BaseController): ListSort[];
}

const eq = (path: string, value: unknown) => new Filter(path, FilterOperator.EQ, value);
const ne = (path: string, value: unknown) => new Filter(path, FilterOperator.NE, value);
const set = (path: string) => ne(path, null);
const either = (path: string, values: unknown[]) => new Filter({ and: false, filters: values.map((v) => eq(path, v)) });
/** „none“ steht für „nicht gesetzt“ */
const anyOf = (path: string, ids: string[]) => (ids.length ? either(path, ids.map((id) => (id === "none" ? null : id))) : undefined);
const may = (owner: BaseController, permission: string) => owner.session().permissions.includes(permission);
const options = (owner: BaseController, prefix: string, keys: readonly string[]): Option[] => keys.map((key) => ({ key, text: owner.text(prefix + key) }));
const any = (owner: BaseController, key = "status.all"): Option => ({ key: "all", text: owner.text(key) });
const days = (path: string) => ([value]: string[]) => {
	const [from, to] = value.split("..");
	return [from && new Filter(path, FilterOperator.GE, from), to && new Filter(path, FilterOperator.LE, to)].filter((x): x is Filter => !!x);
};
const SEARCH: ListField = { key: "q", label: "search", kind: "search" };
const PARTNER: ListField = { key: "partner", label: "customer", kind: "partner", path: "PartnerID" };

type Rows<T = Record<string, string>> = { value: T[] };
const pick = (from: string, name = "Name", filter = "Active eq true", more = "") => async (): Promise<Option[]> =>
	(await request<Rows>("GET", `/odata/v4/${from}?$select=ID,${name}&$filter=${encodeURIComponent(filter)}${more}`)).value.map((x) => ({ key: x.ID, text: x[name] }));
/** Auswahlliste mit „–“ für „nicht gesetzt“; Ausgeschiedene bleiben filterbar, stehen aber hinten. */
async function names(owner: BaseController, url: string): Promise<Option[]> {
	const { value } = await request<Rows<{ ID: string; Name?: string; DisplayName?: string; Active: boolean }>>("GET", `/odata/v4/${url}`);
	return [{ key: "none", text: owner.text("tk.none") }, ...value.sort((a, b) => Number(b.Active) - Number(a.Active)).map((x) => ({ key: x.ID, text: x.Name ?? x.DisplayName! }))];
}

// ── Tickets ──
export const TICKET_FINAL = ["resolved", "closed", "rejected", "cancelled"];
/** Eine Kennung, die es nicht gibt: ohne Mitgliedschaft bleibt die Liste leer */
const NOBODY = "00000000-0000-0000-0000-000000000000";
function ticketScope(owner: BaseController, view: string, state: State, queues: () => string[] | null): Filter[] {
	// Am Board bestimmen die Spalten den Status; „Gelöst“ soll dort nicht leer bleiben
	const open = state.mode === "board" ? [] : TICKET_FINAL.map((s) => ne("Status", s)), now = new Date().toISOString();
	// Ein ausdrücklich gewählter Status hat Vorrang vor der Voreinstellung „Offen“
	if (view === "open") return state.status ? [] : open;
	return ({
		all: () => [], waiting: () => [eq("Status", "waiting")], approval: () => [eq("Status", "approval")], resolved: () => [eq("Status", "resolved")],
		...(may(owner, "ticket.internal") ? {
			mine: () => [...open, eq("AssigneeID", owner.session().id)], myQueues: () => { const mine = queues(); return [...open, either("QueueID", mine?.length ? mine : [NOBODY])]; },
			unassigned: () => [...open, eq("AssigneeID", null)], unanswered: () => [...open, eq("Unanswered", true)], escalated: () => [set("EscalatedAt")], overdue: () => [new Filter("DueAt", FilterOperator.LT, now)],
			dueToday: () => [new Filter("DueAt", FilterOperator.GE, now), new Filter("DueAt", FilterOperator.LT, berlinStart(berlinDay(1)))]
		} : {})
	} as Record<string, () => Filter[]>)[view]?.() ?? open;
}
/** Dieselben Bedingungen wie im Qualitätsbericht; Duplikate zählen dort nicht */
function ticketQuality(value: string): Filter[] {
	if (value === "all") return [];
	const zero = [eq("ReopenCount", 0), eq("HandoffCount", 0)];
	return [eq("DuplicateOfID", null), ...({ responseMissed: [eq("ResponseMet", false)], resolutionMissed: [eq("ResolutionMet", false)], firstTime: zero, reopened: [new Filter("ReopenCount", FilterOperator.GT, 0)] }[value] ?? [])];
}

// ── Inventar ──
export const CI_TYPES = ["workstation", "server", "vm", "network", "printer", "mobile", "cloud_service", "domain", "certificate", "software", "service", "other"];
const CI_STATUSES = ["planned", "stock", "active", "in_repair", "lost", "retired", "disposed"];
const PERSONAL = ["workstation", "mobile"], HARDWARE = ["workstation", "server", "network", "printer", "mobile"], GAPS = ["noPerson", "noSite", "noSerial", "warrantyOver", "warrantyDue", "replaceDue", "ownershipDue"];
/** Ende des gewählten Vorlaufs in Monaten */
export function assetsUntil(months: string) { const day = new Date(`${berlinDay()}T00:00:00Z`); day.setUTCMonth(day.getUTCMonth() + (Number(months) || 6)); return day.toISOString().slice(0, 10); }
/** Lücken und fällige Geräte; dieselben Regeln wie die Kennzahlen des Servers */
function assetGap(key: string, state: State): Filter[] | undefined {
	const due = (path: string) => [set(path), new Filter(path, FilterOperator.LE, assetsUntil(state.months))];
	const rules: Record<string, () => Filter[]> = {
		noPerson: () => [eq("ContactID", null), either("Type", PERSONAL)], noSite: () => [eq("SiteID", null), either("Type", HARDWARE)], noSerial: () => [eq("SerialNumber", ""), either("Type", HARDWARE)],
		warrantyOver: () => [set("WarrantyUntil"), new Filter("WarrantyUntil", FilterOperator.LT, berlinDay())], warrantyDue: () => [new Filter("WarrantyUntil", FilterOperator.GE, berlinDay()), ...due("WarrantyUntil")],
		replaceDue: () => due("ReplaceOn"), ownershipDue: () => due("OwnershipUntil")
	};
	return rules[key] ? [eq("Present", true), new Filter({ and: true, filters: rules[key]() })] : undefined;
}
/** Vorlauf für „läuft bald ab“; „1“ steht in älteren Ansichten für 60 Tage */
export const expiringKey = (preset: string) => (preset === "60" ? "1" : preset);
/** Ablauf (auch bereits abgelaufen) oder Garantieende bis zu diesem Tag */
function assetExpiring(value: string) {
	const until = value === "year" ? `${berlinDay().slice(0, 4)}-12-31` : berlinDay(value === "1" ? 60 : Number(value) || 60);
	return new Filter({ and: false, filters: [new Filter("ExpiresOn", FilterOperator.LE, until), new Filter({ and: true, filters: [new Filter("WarrantyUntil", FilterOperator.GE, berlinDay()), new Filter("WarrantyUntil", FilterOperator.LE, until)] })] });
}
function assetEnds(value: string) {
	const [from, to] = value.split("..");
	return value ? new Filter({ and: false, filters: ["ExpiresOn", "WarrantyUntil"].map((path) => new Filter({ and: true, filters: [new Filter(path, FilterOperator.GE, from), new Filter(path, FilterOperator.LE, to)] })) }) : undefined;
}

// ── Vertrieb ──
export const LEAD_STATUSES = ["new", "contacted", "qualified", "converted", "lost"];
export const LEAD_SOURCES = ["website", "phone", "email", "referral", "event", "campaign", "other"];
const OWNER: ListField = { key: "owner", label: "sal.owner", kind: "multi", path: "OwnerID", options: pick("SalesPeople", "DisplayName") };
function quoteStatus(value: string): Filter[] {
	const kind = eq("Kind", "quote");
	if (value === "all") return [kind];
	if (value === "active") return [kind, either("Status", ["draft", "sent", "accepted"])];
	if (value === "due") return [kind, eq("Status", "sent"), new Filter("FollowUpOn", FilterOperator.LE, berlinDay())];
	if (value === "expiring") return [kind, eq("Status", "sent"), new Filter("ValidUntil", FilterOperator.LE, berlinDay(7))];
	return [kind, eq("Status", value)];
}

const PARTNER_VIEWS: Record<string, string> = { customers: "IsCustomer", suppliers: "IsSupplier", prospects: "IsProspect" };
export const CONTRACT_KINDS = ["managed_services", "support", "maintenance", "hosting", "cloud_license", "backup", "device_rental", "retainer", "hour_quota", "sla"];
const PROJECT_OPEN = ["draft", "active", "on_hold"], PROJECT_CLOSED = ["completed", "cancelled"];
const REPAIR_STATUSES = ["registered", "received", "diagnosis", "waiting_approval", "parts", "in_repair", "external", "quality", "ready", "handed_over", "closed", "cancelled"];

export const LISTS: Record<string, ListRules> = {
	tickets: {
		label: "tickets", route: "tickets", set: "Tickets", permission: "ticket.read", modes: true, extra: { mode: "table" },
		fields(owner, { custom = [], queues = () => null }) {
			const internal = may(owner, "ticket.internal");
			return [
				SEARCH,
				{ key: "view", label: "tk.scope", kind: "select", initial: "open", options: options(owner, "ticketView.", ["open", ...(internal ? ["mine", "myQueues", "unassigned", "overdue", "dueToday", "unanswered", "escalated"] : []), "waiting", "approval", "resolved", "all"]), filter: ([v], state) => ticketScope(owner, v, state, queues) },
				{ key: "status", label: "status", kind: "multi", path: "Status", options: options(owner, "ticketStatus.", ["new", "approval", "in_progress", "waiting", ...TICKET_FINAL]) },
				{ key: "prio", label: "priority", kind: "multi", path: "Priority", numeric: true, options: options(owner, "priority.", ["1", "2", "3", "4"]) },
				...(internal ? [
					PARTNER,
					{ key: "category", label: "category", kind: "multi" as const, options: () => names(owner, "TicketCategories?$select=ID,Name,Active"), filter: (ids: string[]) => anyOf("CategoryID", ids) },
					{ key: "assignee", label: "assignee", kind: "multi" as const, options: () => names(owner, "Agents?$select=ID,DisplayName,Active"), filter: (ids: string[]) => anyOf("AssigneeID", ids) },
					{ key: "own", label: "tk.ownState", kind: "multi" as const, options: () => names(owner, "TicketStates?$select=ID,Name,Active"), filter: (ids: string[]) => anyOf("StateID", ids) },
					{ key: "queue", label: "itm.queue", kind: "multi" as const, options: () => names(owner, "TicketQueues?$select=ID,Name,Active"), filter: (ids: string[]) => anyOf("QueueID", ids) },
					{ key: "tag", label: "itm.tag", kind: "multi" as const, options: async () => (await names(owner, "TicketTags?$select=ID,Name,Active")).slice(1).map((o) => ({ key: o.text, text: o.text })), filter: (tags: string[]) => (tags.length ? new Filter({ and: false, filters: tags.map((n) => new Filter("Tags", FilterOperator.Contains, `|${n}|`)) }) : undefined) },
					{ key: "quality", label: "itm.quality", kind: "select" as const, initial: "all", options: [any(owner, "view.all"), ...options(owner, "itm.qf.", ["unique", "responseMissed", "resolutionMissed", "firstTime", "reopened"])], filter: ([v]: string[]) => ticketQuality(v) },
					...custom,
					{ key: "resolved", label: "itm.resolvedPeriod", kind: "period" as const, path: "ResolvedAt" }
				] : []),
				{ key: "type", label: "ticketType", kind: "select", initial: "all", path: "Type", options: [any(owner, "view.all"), ...options(owner, "ticketType.", ["incident", "request", "material"])] },
				{ key: "period", label: "tk.period", kind: "period", path: "CreatedAt" }
			];
		},
		sorts: (owner) => [
			{ key: "CreatedAt", label: "sort.CreatedAt", desc: true }, ...(may(owner, "ticket.internal") ? [{ key: "DueAt", label: "sort.DueAt", filter: set("DueAt") }] : []),
			{ key: "Priority", label: "sort.Priority" }, { key: "UpdatedAt", label: "sort.UpdatedAt", desc: true }, { key: "Partner", label: "customer", path: "Partner/Name" }
		]
	},
	partners: {
		label: "partners", route: "partners", set: "BusinessPartners", permission: "partner.read",
		fields: (owner, { custom = [] }) => [
			SEARCH,
			{ key: "view", label: "role", kind: "select", initial: "all", options: options(owner, "view.", ["all", "customers", "prospects", "suppliers"]), filter: ([v]) => (PARTNER_VIEWS[v] ? eq(PARTNER_VIEWS[v], true) : undefined) },
			{ key: "status", label: "status", kind: "select", initial: "open", options: options(owner, "status.", ["open", "active", "blocked", "archived", "all"]), filter: ([v]) => (v === "all" ? undefined : v === "open" ? ne("Status", "archived") : eq("Status", v)) },
			{ key: "kind", label: "ls.kind", kind: "select", initial: "all", path: "Kind", options: [any(owner, "view.all"), { key: "company", text: owner.text("ls.kindCompany") }, { key: "person", text: owner.text("ls.kindPerson") }] },
			...(may(owner, "partner.internal") ? [{ key: "walkIn", label: "fd.walkIn", kind: "check" as const, filter: ([v]: string[]) => (v === "1" ? eq("WalkIn", true) : undefined) }] : []),
			...custom
		],
		sorts: () => [{ key: "Name", label: "sort.Name" }, { key: "Number", label: "sort.Number" }, { key: "UpdatedAt", label: "sort.UpdatedAt", desc: true }, { key: "CreatedAt", label: "sort.CreatedAt", desc: true }]
	},
	assets: {
		label: "assets", route: "assets", set: "ConfigurationItems", permission: "ci.read", extra: { site: "", room: "", person: "", months: "6" },
		fields: (owner, { custom = [] }) => [
			SEARCH,
			// Kunde, eingegrenzt auf Standort, Raum und Person
			{ key: "partner", label: "partner", kind: "partner", filter: ([v], { site, room, person }) => (v ? [eq("PartnerID", v), ...(site ? [eq("SiteID", site)] : []), ...(room ? [eq("Room", room)] : []), ...(person ? [eq("ContactID", person)] : [])] : undefined) },
			{ key: "type", label: "assetType", kind: "select", initial: "all", path: "Type", options: [any(owner), ...options(owner, "ciType.", CI_TYPES)] },
			{ key: "status", label: "status", kind: "select", initial: "all", filter: ([v]) => (v === "all" ? undefined : v === "present" ? eq("Present", true) : eq("Status", v)), options: [any(owner), ...options(owner, "status.", ["present", ...CI_STATUSES])] },
			{ key: "managed", label: "fd.care", kind: "select", initial: "managed", filter: ([v]) => (v === "all" ? undefined : v === "own" ? eq("PartnerID", null) : eq("Managed", v === "managed")), options: [{ key: "managed", text: owner.text("fd.managed") }, { key: "own", text: owner.text("own.devices") }, { key: "foreign", text: owner.text("fd.foreignPlural") }, any(owner)] },
			{ key: "gap", label: "inv.gap", kind: "select", initial: "all", filter: ([v], state) => assetGap(v, state), options: [any(owner), ...options(owner, "inv.gap.", GAPS)] },
			{ key: "expiring", label: "expiresSoon", kind: "select", options: [{ key: "", text: owner.text("status.all") }, ...["7", "14", "30", "60", "90"].map((n) => ({ key: expiringKey(n), text: owner.text("per.next", [n]) })), { key: "year", text: owner.text("per.restOfYear") }], filter: ([v]) => (v ? assetExpiring(v) : undefined) },
			{ key: "ends", label: "expiresBetween", kind: "period", filter: ([v]) => assetEnds(v) },
			...custom
		],
		sorts: () => [
			{ key: "Name", label: "sort.Name" }, { key: "Number", label: "sort.Number" }, { key: "UpdatedAt", label: "sort.UpdatedAt", desc: true },
			{ key: "ExpiresOn", label: "expiresOn", filter: set("ExpiresOn") }, { key: "WarrantyUntil", label: "warrantyUntil", filter: set("WarrantyUntil") }, { key: "ReplaceOn", label: "inv.replaceOn", filter: set("ReplaceOn") }
		]
	},
	contracts: {
		label: "con.nav", route: "contracts", set: "Contracts", permission: "contract.read",
		fields: (owner, { custom = [] }) => [
			SEARCH,
			{ key: "status", label: "status", kind: "select", initial: "open", options: [...options(owner, "con.view.", ["open"]), ...options(owner, "con.status.", ["draft", "active", "paused", "terminated", "ended", "cancelled"]), any(owner, "view.all")], filter: ([v]) => (v === "all" ? undefined : v === "open" ? [ne("Status", "ended"), ne("Status", "cancelled")] : eq("Status", v)) },
			{ key: "kind", label: "con.kind", kind: "multi", path: "Kind", options: options(owner, "con.kind.", CONTRACT_KINDS) }, PARTNER,
			...(may(owner, "ticket.internal") ? [{ key: "owner", label: "con.owner", kind: "select" as const, initial: "all", path: "OwnerID", options: async () => [any(owner, "view.all"), ...await pick("Agents", "DisplayName")()] }] : []),
			{ key: "notice", label: "con.noticeSoon", kind: "check", filter: ([v]) => (v ? [new Filter("NoticeBy", FilterOperator.GE, berlinDay()), new Filter("NoticeBy", FilterOperator.LE, addDays(berlinDay(), 90))] : undefined) }, { key: "consumer", label: "con.consumer", kind: "check", path: "Consumer" },
			...custom
		],
		sorts: () => [{ key: "Number", label: "sort.Number", desc: true }, { key: "Title", label: "con.title" }, { key: "MonthlyValue", label: "con.monthly", desc: true }, { key: "NoticeBy", label: "con.noticeBy", filter: set("NoticeBy") }, { key: "UpdatedAt", label: "sort.UpdatedAt", desc: true }]
	},
	projects: {
		label: "prj.nav", route: "projects", set: "Projects", permission: "project.read",
		fields: (owner, { custom = [] }) => {
			const plain = eq("Template", false);
			return [
				SEARCH,
				{
					key: "status", label: "status", kind: "select", initial: "open", options: [...options(owner, "prj.view.", ["open"]), ...options(owner, "prj.status.", [...PROJECT_OPEN, ...PROJECT_CLOSED]), ...options(owner, "prj.view.", ["templates"]), any(owner, "view.all")],
					filter: ([v]) => (v === "templates" ? eq("Template", true) : v === "all" ? plain : v === "open" ? [plain, either("Status", PROJECT_OPEN)] : [plain, eq("Status", v)])
				},
				{ key: "health", label: "prj.health", kind: "multi", path: "Health", options: options(owner, "prj.health.", ["green", "yellow", "red"]) }, { key: "billing", label: "prj.billing", kind: "multi", path: "BillingType", options: options(owner, "prj.billing.", ["fixed", "time_material", "internal"]) },
				PARTNER, { key: "lead", label: "prj.lead", kind: "select", initial: "all", path: "LeadID", options: async () => [any(owner, "view.all"), ...await pick("Agents", "DisplayName")()] },
				{ key: "due", label: "prj.overdue", kind: "check", filter: ([v]) => (v ? [new Filter("DueDate", FilterOperator.LT, berlinDay()), either("Status", PROJECT_OPEN)] : undefined) },
				...custom
			];
		},
		sorts: () => [{ key: "Number", label: "sort.Number", desc: true }, { key: "Title", label: "prj.title" }, { key: "PlannedEnd", label: "prj.plannedEnd", filter: set("PlannedEnd") }, { key: "Progress", label: "prj.progress", desc: true }, { key: "UpdatedAt", label: "sort.UpdatedAt", desc: true }]
	},
	orders: {
		label: "orders", route: "orders", set: "ServiceOrders", permission: "order.read",
		fields: (owner, { custom = [] }) => {
			const internal = may(owner, "order.internal"), open = ["completed", "closed", "cancelled"].map((s) => ne("Status", s));
			const views: Record<string, Filter[]> = { all: [], open, ...(internal ? { mine: [...open, eq("LeadID", owner.session().id)], overdue: [...open, new Filter("DueOn", FilterOperator.LT, berlinDay())] } : {}) };
			return [
				SEARCH,
				{ key: "view", label: "status", kind: "select", initial: "open", options: options(owner, "order.view.", ["open", ...(internal ? ["mine", "overdue"] : []), "new", "scheduled", "in_progress", "on_hold", "completed", "closed", "cancelled", "all"]), filter: ([v]) => views[v] ?? eq("Status", v) },
				{ key: "type", label: "order.type", kind: "select", initial: "all", path: "Type", options: [any(owner, "view.all"), ...options(owner, "order.type.", ["onsite", "remote", "installation", "maintenance", "project"])] },
				PARTNER, ...custom
			];
		},
		sorts: (owner) => [
			{ key: "CreatedAt", label: "sort.CreatedAt", desc: true }, { key: "DueOn", label: "order.sort.DueOn", filter: set("DueOn") },
			...(may(owner, "order.internal") ? [{ key: "Priority", label: "order.sort.Priority" }] : []), { key: "Number", label: "order.sort.Number", desc: true }
		]
	},
	repairs: {
		label: "rep.repairs", route: "repairs", set: "Repairs", permission: "repair.read",
		fields: (owner) => [
			SEARCH, { key: "status", label: "status", kind: "multi", path: "Status", options: options(owner, "rep.status.", REPAIR_STATUSES) }, PARTNER,
			{ key: "assignee", label: "rep.assignee", kind: "multi", path: "AssigneeID", options: pick("Agents", "DisplayName") }, { key: "billing", label: "rep.billingLabel", kind: "multi", path: "Billing", options: options(owner, "rep.billing.", ["effort", "flat", "warranty", "contract", "goodwill"]) },
			{ key: "open", label: "rep.onlyOpen", kind: "check", initial: "1", filter: ([v], state) => (v === "1" && !state.status ? new Filter({ and: true, filters: ["handed_over", "closed", "cancelled"].map((s) => ne("Status", s)) }) : undefined) }, { key: "overdue", label: "rep.overdue", kind: "check", filter: ([v]) => (v === "1" ? eq("Overdue", true) : undefined) }, { key: "parts", label: "rep.partsMissing", kind: "check", filter: ([v]) => (v === "1" ? eq("PartsMissing", true) : undefined) },
			{ key: "mine", label: "rep.mine", kind: "check", filter: ([v]) => (v === "1" ? eq("AssigneeID", owner.session().id) : undefined) }
		],
		sorts: () => [{ key: "CreatedAt", label: "pur.newestFirst", desc: true }, { key: "StatusSince", label: "rep.longestWait" }, { key: "PromisedOn", label: "rep.promisedOn", filter: set("PromisedOn") }, { key: "Priority", label: "priority" }, { key: "PartnerName", label: "customer" }]
	},
	"purchase-orders": {
		label: "pur.nav.orders", route: "purchaseOrders", set: "PurchaseOrders", permission: "purchase.read",
		fields: (owner) => [
			SEARCH, { key: "status", label: "status", kind: "multi", path: "Status", options: options(owner, "pur.po.", ["draft", "approval", "approved", "ordered", "completed", "cancelled"]) },
			{ key: "supplier", label: "pur.supplier", kind: "select", initial: "all", path: "SupplierID", options: async () => [any(owner), ...await pick("BusinessPartners", "Name", "IsSupplier eq true and Status ne 'archived'", "&$orderby=Name&$top=500")()] },
			{ key: "overdue", label: "pur.overdue", kind: "check", filter: ([v]) => (v === "1" ? eq("Overdue", true) : undefined) },
			{ key: "replies", label: "pur.reply.new", kind: "check", filter: ([v]) => (v === "1" ? new Filter("NewReplies", FilterOperator.GT, 0) : undefined) }
		],
		sorts: () => [{ key: "CreatedAt", label: "pur.newestFirst", desc: true }, { key: "ExpectedOn", label: "pur.expectedOn", filter: set("ExpectedOn") }, { key: "SupplierName", label: "pur.supplier" }, { key: "NetTotal", label: "pur.netTotal", desc: true }]
	},
	invoices: {
		label: "fin.invoices", route: "finInvoices", set: "Invoices", permission: "invoice.internal",
		fields: (owner) => [
			SEARCH, PARTNER, {
				key: "status", label: "status", kind: "select", initial: "active",
				options: [...options(owner, "fin.view.", ["active", "open"]), ...options(owner, "fin.state.", ["overdue", "draft", "paid"]), { key: "issued", text: owner.text("fin.view.issued") }, ...options(owner, "fin.state.", ["cancelled", "test"]), any(owner)],
				filter: ([v]) => (v === "all" ? undefined : v === "active" ? either("State", ["draft", "open", "partial", "overdue"]) : v === "open" ? either("State", ["open", "partial", "overdue"]) : v === "issued" ? eq("Status", v) : eq("State", v))
			},
			{ key: "kind", label: "fin.kind", kind: "multi", path: "Kind", options: options(owner, "fin.kind.", ["invoice", "advance", "partial", "final", "correction", "cancellation"]) },
			{ key: "period", label: "fin.date", kind: "period", filter: days("InvoiceDate") }
		],
		sorts: () => [{ key: "CreatedAt", label: "fin.sort.created", desc: true }, { key: "Number", label: "number", desc: true, filter: set("Number") }, { key: "InvoiceDate", label: "fin.date", desc: true, filter: set("InvoiceDate") }, { key: "DueOn", label: "fin.due", filter: set("DueOn") }, { key: "GrossTotal", label: "fin.gross", desc: true }]
	},
	quotes: {
		label: "sal.quotesAndEstimates", route: "quotes", set: "SalesDocuments", permission: "sales.read",
		fields: (owner) => [
			SEARCH, PARTNER,
			{ key: "status", label: "status", kind: "select", initial: "active", options: [...options(owner, "sal.view.", ["active", "due", "expiring"]), ...options(owner, "sal.status.", ["draft", "sent", "accepted", "rejected", "expired", "superseded"]), any(owner)], filter: ([v]) => quoteStatus(v) },
			{ key: "form", label: "sal.form", kind: "select", initial: "all", options: [any(owner), ...options(owner, "sal.form.", ["quote", "estimate"])], filter: ([v]) => (v === "all" ? undefined : eq("Estimate", v === "estimate")) },
			OWNER, { key: "period", label: "sal.documentDate", kind: "period", filter: days("DocumentDate") }
		],
		sorts: () => [{ key: "DocumentDate", label: "sal.sort.newest", desc: true }, { key: "ValidUntil", label: "sal.validUntil" }, { key: "FollowUpOn", label: "sal.followUpOn", filter: set("FollowUpOn") }, { key: "NetTotal", label: "sal.net", desc: true }, { key: "Number", label: "sort.Number" }]
	},
	"sales-orders": {
		label: "sal.orders", route: "salesOrders", set: "SalesDocuments", permission: "sales.read",
		fields: (owner) => [
			SEARCH, PARTNER,
			{ key: "status", label: "status", kind: "select", initial: "open", options: [...options(owner, "sal.status.", ["open", "completed", "cancelled"]), { key: "overdue", text: owner.text("sal.view.overdue") }, any(owner)], filter: ([v]) => [eq("Kind", "order"), ...(v === "all" ? [] : v === "overdue" ? [eq("Status", "open"), new Filter("DeliveryDate", FilterOperator.LT, berlinDay())] : [eq("Status", v)])] }, OWNER
		],
		sorts: () => [{ key: "DocumentDate", label: "sal.sort.newest", desc: true }, { key: "DeliveryDate", label: "sal.deliveryDate", filter: set("DeliveryDate") }, { key: "NetTotal", label: "sal.net", desc: true }, { key: "Number", label: "sort.Number" }]
	},
	leads: {
		label: "sal.leads", route: "leads", set: "Leads", permission: "sales.read",
		fields: (owner) => [
			SEARCH, { key: "status", label: "status", kind: "select", initial: "open", options: [{ key: "open", text: owner.text("sal.view.openLeads") }, ...options(owner, "sal.leadStatus.", LEAD_STATUSES), any(owner)], filter: ([v]) => (v === "all" ? undefined : v === "open" ? either("Status", LEAD_STATUSES.slice(0, 3)) : eq("Status", v)) },
			{ key: "source", label: "sal.leadSource", kind: "multi", path: "Source", options: options(owner, "sal.source.", LEAD_SOURCES) }, OWNER
		],
		sorts: () => [{ key: "CreatedAt", label: "sort.CreatedAt", desc: true }, { key: "Company", label: "sal.company" }, { key: "Number", label: "sort.Number" }]
	}
};
export const listAllowed = (owner: BaseController, list: string) => !!LISTS[list] && may(owner, LISTS[list].permission);
/** Warteschlangen der angemeldeten Person */
export const myQueues = async () => (await request<{ value: { id: string; mine: boolean }[] }>("GET", "/api/v1/itsm/queues")).value.filter((q) => q.mine).map((q) => q.id);

/** Treffer einer gespeicherten Ansicht, gezählt vom Server mit den Rechten der angemeldeten Person. */
export async function countView(owner: BaseController, list: string, saved: State): Promise<number> {
	const rules = LISTS[list], queues = list === "tickets" && saved.view === "myQueues" ? await myQueues() : null;
	const fields = rules.fields(owner, { custom: customRules, queues: () => queues }), sorts = rules.sorts(owner);
	const state: State = { ...defaultsOf(fields, sorts, rules.extra), ...saved, ...(rules.modes ? { mode: "table" } : {}) }, sort = sorts.find((s) => s.key === state.sort);
	const search = searchOf(fields, state), filters = [...filtersOf(fields, state), ...(sort?.filter ? [sort.filter] : [])];
	const binding = (owner.getOwnerComponent()!.getModel() as ODataModel).bindList(`/${rules.set}`, undefined, undefined, all(filters), { $count: true, $select: "ID", ...(search ? { $search: search } : {}) });
	try {
		const url = (await binding.requestDownloadUrl()) as unknown as string;
		return Number((await request<{ "@odata.count": number }>("GET", `${url}${url.includes("?") ? "&" : "?"}$top=0`))["@odata.count"]);
	} finally { binding.destroy(); }
}
