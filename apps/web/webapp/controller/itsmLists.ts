import type Control from "sap/ui/core/Control";
import ObjectIdentifier from "sap/m/ObjectIdentifier";
import ObjectStatus from "sap/m/ObjectStatus";
import RatingIndicator from "sap/m/RatingIndicator";
import Text from "sap/m/Text";
import type Context from "sap/ui/model/odata/v4/Context";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import formatter from "../model/formatter";
import itm from "../model/itsmFormatter";
import { berlinDay } from "../service/dates";
import { readAll } from "../service/itsmTools";
import type { ListField, ListGroup, ListSort, Option } from "../service/ListSupport";
import type ItsmList from "./ItsmList.controller";

export interface ItsmColumn { key: string; label: string; width?: string; low?: boolean; hidden?: boolean; cell: () => Control }
export interface ItsmListConfig {
	set: string; title: string; noData: string; create?: { text: string; permission: string; danger?: boolean; run: () => void };
	second?: { text: string; icon: string; permission: string; run: () => void };
	select?: string;
	columns: ItsmColumn[]; fields: ListField[]; sorts: ListSort[]; groups?: ListGroup[];
	open: (row: Context) => void;
}

const raw = (path: string) => ({ path, targetType: "any" });
const eq = (path: string, value: unknown) => new Filter(path, FilterOperator.EQ, value);
const ne = (path: string, value: unknown) => new Filter(path, FilterOperator.NE, value);

/** Spalten, Filter und Aktionen je Liste. Der Schlüssel ist zugleich Route und Name der gespeicherten Ansichten. */
export function listConfig(key: string, owner: ItsmList): ItsmListConfig {
	const t = (k: string) => owner.text(k);
	const go = (route: string) => (row: Context) => owner.router().navTo(route, { id: row.getProperty("ID") as string });
	const text = (path: string, f?: (v: never) => string) => () => new Text({ text: f ? { ...raw(path), formatter: f } : { path } });
	const title = (path: string, sub: string) => () => new ObjectIdentifier({ title: { path }, text: { path: sub } });
	const status = (path: string, prefix: string, state = itm.state) => () => new ObjectStatus({ text: { ...raw(path), formatter: (v: string) => itm.text.call(owner, prefix, v) }, state: { ...raw(path), formatter: state as never } });
	const priority = () => new ObjectStatus({ text: { ...raw("Priority"), formatter: formatter.priority.bind(owner) }, state: { ...raw("Priority"), formatter: formatter.priorityState } });
	const assignee = (path = "Assignee/DisplayName") => () => new Text({ text: { path, formatter: (n: string | null) => n ?? t("unassigned") } });
	const options = (prefix: string, keys: (string | number)[]): Option[] => keys.map((k) => ({ key: String(k), text: t(prefix + k) }));
	const all = { key: "all", text: t("view.all") };
	const names = (set: string, field = "Name") => async () => [{ key: "none", text: t("tk.none") }, ...(await readAll<Record<string, string>>(`/odata/v4/${set}?$select=ID,${field}&$orderby=${field}`)).map((x) => ({ key: x.ID, text: x[field] }))];
	const anyOf = (path: string) => (ids: string[]) => (ids.length ? new Filter({ and: false, filters: ids.map((id) => eq(path, id === "none" ? null : id)) }) : undefined);
	const search: ListField = { key: "q", label: "search", kind: "search" };
	/** Umfang: „offen“ ist die Voreinstellung, ein gewählter Status hat Vorrang */
	const scope = (final: string[], more: Record<string, () => Filter[]>): ListField => ({
		key: "view", label: "tk.scope", kind: "select", initial: "open", options: options("itm.view.", ["open", ...Object.keys(more), "all"]),
		filter: ([v]) => (v === "all" ? [] : v === "open" ? (owner.state("status") ? [] : final.map((s) => ne("Status", s))) : more[v]?.() ?? [])
	});
	const statuses = (keys: string[]): ListField => ({ key: "status", label: "status", kind: "multi", path: "Status", options: options("itm.state.", keys) });
	const byAssignee: ListField = { key: "assignee", label: "assignee", kind: "multi", options: names("Agents", "DisplayName"), filter: anyOf("AssigneeID") };
	const groupStatus: ListGroup = { key: "status", label: "status", path: "Status", text: (r) => t(`itm.state.${r.getProperty("Status") as string}`) };
	const groupAssignee: ListGroup = { key: "assignee", label: "assignee", path: "Assignee/DisplayName", text: (r) => (r.getProperty("Assignee/DisplayName") as string | null) ?? t("unassigned") };
	const groupPartner: ListGroup = { key: "partner", label: "customer", path: "Partner/Name", text: (r) => (r.getProperty("Partner/Name") as string | null) ?? t("itm.noCustomer") };
	const created: ListSort = { key: "CreatedAt", label: "sort.CreatedAt", desc: true };
	const updated: ListSort = { key: "UpdatedAt", label: "sort.UpdatedAt", desc: true };

	switch (key) {
		case "problems": return {
			set: "Problems", title: "itm.problems", noData: "itm.problem.none", create: { text: "itm.problem.create", permission: "problem.write", run: () => void owner.editProblem() }, open: go("problem"),
			columns: [
				{ key: "title", label: "ticketTitle", cell: title("Title", "Number") }, { key: "status", label: "status", width: "10rem", cell: status("Status", "itm.state.") },
				{ key: "priority", label: "priority", width: "6.5rem", cell: priority }, { key: "tickets", label: "tickets", width: "6rem", cell: text("TicketCount") }, { key: "assignee", label: "assignee", width: "9rem", cell: assignee() },
				{ key: "category", label: "category", width: "9rem", low: true, hidden: true, cell: text("Category/Name") }, { key: "updated", label: "sort.UpdatedAt", width: "9rem", low: true, cell: text("UpdatedAt", formatter.dateTime as never) }
			],
			fields: [
				search, scope(["resolved", "closed", "cancelled"], { mine: () => [eq("AssigneeID", owner.session().id), ne("Status", "closed"), ne("Status", "cancelled")], known: () => [eq("Status", "known_error")] }), statuses(["new", "analysis", "known_error", "resolved", "closed", "cancelled"]),
				{ key: "prio", label: "priority", kind: "multi", path: "Priority", numeric: true, options: options("priority.", [1, 2, 3, 4]) }, byAssignee, { key: "category", label: "category", kind: "multi", options: names("TicketCategories"), filter: anyOf("CategoryID") }
			],
			sorts: [created, { key: "Priority", label: "sort.Priority" }, { key: "TicketCount", label: "itm.sort.tickets", desc: true }, updated], groups: [groupStatus, groupAssignee]
		};
		case "changes": return {
			set: "Changes", title: "itm.changes", noData: "itm.change.none", create: { text: "itm.change.create", permission: "change.write", run: () => void owner.createChange() }, second: { text: "itm.planning", icon: "sap-icon://appointment-2", permission: "change.read", run: () => owner.router().navTo("changePlanning", {}) }, open: go("change"),
			columns: [
				{ key: "title", label: "ticketTitle", cell: title("Title", "Number") }, { key: "type", label: "itm.change.type", width: "7rem", cell: status("Type", "itm.type.", (v) => (v === "emergency" ? itm.state(v) : itm.state(null))) },
				{ key: "status", label: "status", width: "9rem", cell: status("Status", "itm.state.") }, { key: "risk", label: "itm.risk", width: "6rem", cell: status("Risk", "itm.level.", itm.riskState as never) },
				{ key: "planned", label: "itm.plannedStart", width: "9rem", cell: text("PlannedStart", formatter.dateTime as never) }, { key: "assignee", label: "assignee", width: "9rem", cell: assignee() },
				{ key: "approval", label: "approval", width: "9rem", low: true, hidden: true, cell: status("Approval", "itm.approval.") }, { key: "outcome", label: "itm.outcome", width: "8rem", low: true, hidden: true, cell: status("Outcome", "itm.outcome.") }
			],
			fields: [
				search, scope(["closed", "cancelled", "rejected"], {
					mine: () => [eq("AssigneeID", owner.session().id), ne("Status", "closed"), ne("Status", "cancelled")], decide: () => [eq("Approval", "pending")],
					next7: () => [new Filter("PlannedStart", FilterOperator.GE, new Date().toISOString()), new Filter("PlannedStart", FilterOperator.LE, new Date(Date.now() + 7 * 86_400_000).toISOString())]
				}), statuses(["draft", "approval", "approved", "implementing", "review", "closed", "rejected", "cancelled"]),
				{ key: "type", label: "itm.change.type", kind: "select", initial: "all", path: "Type", options: [all, ...options("itm.type.", ["standard", "normal", "emergency"])] }, { key: "risk", label: "itm.risk", kind: "multi", path: "Risk", numeric: true, options: options("itm.level.", [1, 2, 3]) }, byAssignee,
				{ key: "period", label: "itm.plannedStart", kind: "period", path: "PlannedStart" }
			],
			sorts: [created, { key: "PlannedStart", label: "itm.plannedStart", filter: ne("PlannedStart", null) }, { key: "Risk", label: "itm.risk" }, updated], groups: [groupStatus, { key: "type", label: "itm.change.type", path: "Type", text: (r) => t(`itm.type.${r.getProperty("Type") as string}`) }, groupAssignee]
		};
		case "majors": return {
			set: "MajorIncidents", title: "itm.majors", noData: "itm.major.none", create: { text: "itm.major.create", permission: "ticket.write", danger: true, run: () => void owner.declareMajor() }, open: go("major"),
			columns: [
				{ key: "title", label: "ticketTitle", cell: title("Title", "Number") }, { key: "status", label: "status", width: "10rem", cell: status("Status", "itm.state.") }, { key: "tickets", label: "tickets", width: "6rem", cell: text("TicketCount") },
				{ key: "manager", label: "itm.major.manager", width: "10rem", cell: assignee("Manager/DisplayName") }, { key: "started", label: "itm.startedAt", width: "9rem", cell: text("StartedAt", formatter.dateTime as never) }, { key: "resolved", label: "itm.resolvedAt", width: "9rem", low: true, cell: text("ResolvedAt", formatter.dateTime as never) }
			],
			fields: [search, scope(["resolved", "closed"], { review: () => [eq("Status", "resolved")] }), statuses(["investigating", "identified", "monitoring", "resolved", "closed"]), { key: "period", label: "itm.startedAt", kind: "period", path: "StartedAt" }],
			sorts: [{ key: "StartedAt", label: "itm.startedAt", desc: true }, { key: "TicketCount", label: "itm.sort.tickets", desc: true }], groups: [groupStatus]
		};
		case "licenses": return {
			set: "Licenses", title: "itm.licenses", noData: "itm.license.none", create: { text: "itm.license.create", permission: "ci.write", run: () => void owner.editLicense() }, second: { text: "itm.expiring", icon: "sap-icon://date-time", permission: "ci.internal", run: () => owner.router().navTo("expiring", {}) }, open: go("license"),
			columns: [
				{ key: "name", label: "name", cell: title("Name", "Number") }, { key: "vendor", label: "manufacturer", width: "9rem", low: true, cell: text("Vendor") }, { key: "partner", label: "customer", cell: text("Partner/Name") }, { key: "metric", label: "itm.metric", width: "8rem", low: true, cell: text("Metric", ((v: string) => itm.text.call(owner, "itm.metric.", v)) as never) },
				{ key: "usage", label: "itm.usage", width: "8rem", cell: () => new ObjectStatus({
					text: { parts: [raw("Assigned"), raw("Quantity")], formatter: (a: number | null, q: number | null) => `${a ?? 0} / ${q ?? 0}` }, state: { parts: [raw("Available"), raw("Assigned"), raw("Quantity")], formatter: (free: number | null, _a: number, q: number) => (free === null ? "None" : free < 0 ? "Error" : free === 0 && q > 0 ? "Warning" : "Success") } as never
				}) },
				{ key: "expires", label: "expiresOn", width: "8.5rem", cell: () => new ObjectStatus({ text: { ...raw("ExpiresOn"), formatter: formatter.day }, state: { parts: [raw("ExpiresOn"), raw("AutoRenew")], formatter: (d: string | null, renew: boolean) => (d && !renew ? itm.daysState((Date.parse(d) - Date.parse(berlinDay())) / 86_400_000) : "None") } as never }) }
			],
			fields: [
				search, { key: "partner", label: "customer", kind: "partner", path: "PartnerID" }, { key: "use", label: "itm.usage", kind: "select", initial: "all", options: [all, ...options("itm.use.", ["over", "free", "unused"])], filter: ([v]) => (v === "over" ? new Filter("Available", FilterOperator.LT, 0) : v === "free" ? new Filter("Available", FilterOperator.GT, 0) : v === "unused" ? eq("Assigned", 0) : undefined) },
				{ key: "expiring", label: "expiringSoon", kind: "check", filter: ([v]) => (v === "1" ? new Filter("ExpiresOn", FilterOperator.LE, berlinDay(60)) : undefined) }, { key: "inactive", label: "itm.showInactive", kind: "check", initial: "0", filter: ([v]) => (v === "1" ? undefined : eq("Active", true)) }
			],
			sorts: [{ key: "Name", label: "sort.Name" }, { key: "ExpiresOn", label: "expiresOn", filter: ne("ExpiresOn", null) }, { key: "Available", label: "itm.available" }, updated], groups: [groupPartner, { key: "vendor", label: "manufacturer", path: "Vendor", text: (r) => (r.getProperty("Vendor") as string) || "–" }]
		};
		case "alerts": return {
			set: "EventAlerts", title: "itm.alerts", noData: "itm.alert.none", select: "TicketID,PartnerID,Status", open: (row) => void owner.openAlert(row), ...(owner.may("tenant.write") ? { second: { text: "itm.alert.sources", icon: "sap-icon://action-settings", permission: "tenant.write", run: () => owner.router().navTo("itsmSettings", { tab: "events" }) } } : {}),
			columns: [
				{ key: "title", label: "itm.alert.title", cell: title("Title", "Device") }, { key: "severity", label: "itm.severity", width: "7rem", cell: status("Severity", "itm.severity.", itm.severityState as never) }, { key: "status", label: "status", width: "7rem", cell: status("Status", "itm.alertState.", ((v: string) => itm.state(v)) as never) },
				{ key: "partner", label: "customer", cell: () => new ObjectStatus({ text: { path: "Partner/Name", formatter: (n: string | null) => n ?? t("itm.alert.unassigned") }, state: { path: "Partner/Name", formatter: (n: string | null) => (n ? "None" : "Warning") } as never }) }, { key: "ticket", label: "ticket", width: "7.5rem", cell: text("Ticket/Number") },
				{ key: "count", label: "itm.alert.count", width: "5.5rem", low: true, cell: text("Occurrences") }, { key: "last", label: "itm.alert.last", width: "9rem", cell: text("LastAt", formatter.dateTime as never) }, { key: "source", label: "itm.alert.source", width: "9rem", low: true, hidden: true, cell: text("Source/Name") }, { key: "device", label: "asset", width: "10rem", low: true, hidden: true, cell: text("Ci/Name") }
			],
			fields: [
				search, { key: "view", label: "tk.scope", kind: "select", initial: "open", options: options("itm.alertView.", ["open", "unassigned", "resolved", "all"]), filter: ([v]) => (v === "all" ? [] : v === "resolved" ? [eq("Status", "resolved")] : [eq("Status", "open"), ...(v === "unassigned" ? [eq("PartnerID", null)] : [])]) },
				{ key: "severity", label: "itm.severity", kind: "multi", path: "Severity", numeric: true, options: options("itm.severity.", [1, 2, 3, 4]) }, { key: "partner", label: "customer", kind: "partner", path: "PartnerID" }, { key: "source", label: "itm.alert.source", kind: "multi", options: async () => (await names("EventSources")()).slice(1), filter: anyOf("SourceID") }, { key: "period", label: "itm.alert.last", kind: "period", path: "LastAt" }
			],
			sorts: [{ key: "LastAt", label: "itm.alert.last", desc: true }, { key: "Severity", label: "itm.severity" }, { key: "Occurrences", label: "itm.alert.count", desc: true }], groups: [groupPartner, { key: "source", label: "itm.alert.source", path: "Source/Name", text: (r) => r.getProperty("Source/Name") as string }]
		};
		default: return {
			set: "TicketRatings", title: "itm.ratings", noData: "itm.rating.none", select: "TicketID", open: (row) => owner.router().navTo("ticket", { id: row.getProperty("TicketID") as string }), second: { text: "itm.quality", icon: "sap-icon://bar-chart", permission: "ticket.internal", run: () => owner.router().navTo("quality", {}) },
			columns: [
				{ key: "ticket", label: "ticket", cell: title("Ticket/Title", "Ticket/Number") }, { key: "score", label: "itm.rating", width: "9rem", cell: () => new RatingIndicator({ value: raw("Score") as never, displayOnly: true, iconSize: "1rem", tooltip: { ...raw("Score"), formatter: (s: number | null) => owner.text("itm.ratingOf", [String(s ?? "")]) } as never }) },
				{ key: "comment", label: "itm.rating.comment", cell: text("Comment") }, { key: "partner", label: "customer", cell: text("Partner/Name") }, { key: "by", label: "itm.rating.by", width: "9rem", low: true, cell: text("RatedByName") }, { key: "at", label: "itm.rating.at", width: "9rem", low: true, cell: text("CreatedAt", formatter.dateTime as never) }
			],
			fields: [search, { key: "score", label: "itm.rating", kind: "multi", path: "Score", numeric: true, options: options("itm.score.", [5, 4, 3, 2, 1]) }, { key: "partner", label: "customer", kind: "partner", path: "PartnerID" }, { key: "period", label: "itm.rating.at", kind: "period", path: "CreatedAt" }],
			sorts: [created, { key: "Score", label: "itm.rating" }], groups: [groupPartner, { key: "score", label: "itm.rating", path: "Score", text: (r) => t(`itm.score.${r.getProperty("Score") as number}`) }]
		};
	}
}
