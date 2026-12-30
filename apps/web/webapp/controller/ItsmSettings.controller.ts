import Button, { type Button$PressEvent } from "sap/m/Button";
import CheckBox from "sap/m/CheckBox";
import Column from "sap/m/Column";
import ColumnListItem from "sap/m/ColumnListItem";
import Dialog from "sap/m/Dialog";
import type FlexBox from "sap/m/FlexBox";
import Input from "sap/m/Input";
import Label from "sap/m/Label";
import MessageBox from "sap/m/MessageBox";
import MessageStrip from "sap/m/MessageStrip";
import MessageToast from "sap/m/MessageToast";
import ObjectIdentifier from "sap/m/ObjectIdentifier";
import ObjectStatus from "sap/m/ObjectStatus";
import Select from "sap/m/Select";
import Table from "sap/m/Table";
import Text from "sap/m/Text";
import Title from "sap/m/Title";
import Toolbar from "sap/m/Toolbar";
import VBox from "sap/m/VBox";
import InvisibleText from "sap/ui/core/InvisibleText";
import Item from "sap/ui/core/Item";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import { request } from "../service/Api";
import { choices, enumOptions, etag, hours, minutesOf, orNull, plain } from "../service/itsmTools";
import { SetupTable, type SetupConfig } from "../service/setupTable";
import ItsmBase from "./ItsmBase";
import { openRecord, type Field, type Values } from "./RecordDialog";

const O = "/odata/v4", I = "/api/v1/itsm", TABS = ["queues", "rules", "priority", "recurring", "templates", "events", "devices", "telephony"];
const CI_TYPES = ["workstation", "server", "vm", "network", "printer", "mobile", "cloud_service", "domain", "certificate", "software", "service", "other"];
const D = "/api/v1/devices/sources", PRIORITIES = [1, 2, 3, 4];
interface DevicePreview {
	previewId: string; counts: Record<string, number>;
	rows: { key: string; status: string; reason: string; safe: boolean; device: { name: string; serial: string; manufacturer: string; model: string; seen: string | null } | null; item: { name: string; number: string } | null; changes: { field: string; from: string; to: string }[] }[];
}
interface DeviceLine { key: string; status: string; selected: boolean; selectable: boolean }
type Named = { Name?: string; DisplayName?: string } | null;
const WORK_RULES = ["workProgress", "workWaiting", "workResolve", "workWarn"] as const;
type WorkRules = Record<(typeof WORK_RULES)[number], boolean>;
interface Settings extends WorkRules { version: number; priorityMatrix: number[]; autoCloseDays: number | null; expiryDays: number[]; followupDays: number | null; followupCloseDays: number | null; followupText: string }
interface TestResult { rules: { name: string; matches: boolean; applied: boolean; met: string[]; failed: string[] }[]; result: { queue: string | null; assignee: string | null; priority: number | null; tags: string[] } }

/**
 * Einstellungen des ITSM-Ausbaus: Warteschlangen, Tags, Regeln, Prioritäten, Vorlagen und Ereigniseingang.
 * @namespace nexora.web.controller
 */
export default class ItsmSettings extends ItsmBase {
	private tables: Record<string, SetupTable[]> = {};
	private matrix: Select[] = [];
	private deliveries: Table | undefined;
	private version = 0;

	onInit() {
		const admin = this.may("tenant.write");
		this.setJson("m", { tab: "queues", admin, ready: false, autoClose: false, closeDays: 7, followup: false, followupDays: 3, followupClose: false, followupCloseDays: 7, followupText: "", expiryDays: "", expiryState: "None" });
		const setup = (tab: string, config: Omit<SetupConfig, "write">) => {
			const table = new SetupTable(this, { ...config, write: admin });
			(this.tables[tab] ??= []).push(table);
			(this.byId(`${tab}-box`) as VBox).addItem(table.table);
		};
		this.queues(setup);
		this.rules(setup);
		this.recurring(setup);
		this.templates(setup);
		if (admin) { this.events(setup); this.devices(setup); this.telephony(setup); }
		this.buildMatrix(admin);
		this.router().getRoute("itsmSettings")!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const { tab } = event.getParameter("arguments") as { tab?: string };
			this.json("m").setProperty("/tab", TABS.includes(tab ?? "") && (!["events", "devices", "telephony"].includes(tab!) || admin) ? tab : "queues");
			void this.load();
		});
	}
	onTab() { this.router().navTo("itsmSettings", { tab: this.json("m").getProperty("/tab") as string }, true); }
	private async load() {
		const tab = this.json("m").getProperty("/tab") as string;
		// Solange die gespeicherten Werte fehlen, würden sie eine frühe Eingabe überschreiben
		if (tab === "priority") this.lockSettings(false);
		await this.run(async () => {
			await Promise.all((this.tables[tab] ?? []).map((t) => t.load()));
			if (tab === "priority") this.showSettings(await request<Settings>("GET", `${I}/settings`));
			if (tab === "events") await this.loadDeliveries();
		});
	}
	private name(value: unknown) { const v = value as Named; return v?.Name ?? v?.DisplayName ?? ""; }

	// ── Warteschlangen und Tags ──
	private targets(r: Values) {
		const line = (takeover: unknown, completion: unknown) => ([["takeover", takeover], ["completion", completion]] as const).filter(([, m]) => m).map(([key, m]) => this.text(`itm.ola.${key}In`, [this.formatter.duration(m as number)])).join(", ");
		return [line(r.TakeoverMinutes, r.CompletionMinutes), ...PRIORITIES.map((p) => ({ p, text: line(r[`TakeoverP${p}`], r[`CompletionP${p}`]) })).filter((x) => x.text).map((x) => `${this.text(`priority.${x.p}`)}: ${x.text}`)].filter(Boolean).join("\n") || "–";
	}
	/** Eine Zeile je Priorität; leer gilt der Wert darüber */
	private priorityTargets() {
		const label = (key: string) => new Text({ text: this.text(key) }), input = (name: string, key: string, p: number) => new Input({ value: `{r>/${name}${p}}`, valueLiveUpdate: true, width: "7rem", ariaLabelledBy: [new InvisibleText({ text: `${this.text(`priority.${p}`)}, ${this.text(key)}` }).toStatic()] });
		const table = new Table({
			visible: "{r>/byPriority}", ariaLabelledBy: [new InvisibleText({ text: this.text("itm.ola.byPriority") }).toStatic()],
			columns: [new Column({ header: label("priority") }), new Column({ width: "9rem", header: label("itm.ola.takeoverShort") }), new Column({ width: "9rem", header: label("itm.ola.completionShort") })],
			items: PRIORITIES.map((p) => new ColumnListItem({ vAlign: "Middle", cells: [new Text({ text: this.text(`priority.${p}`) }), input("takeover", "itm.ola.takeoverHours", p), input("completion", "itm.ola.completionHours", p)] }))
		});
		const check = new CheckBox({ text: this.text("itm.ola.byPriority"), selected: "{r>/byPriority}", wrapping: true });
		const box = new VBox({ renderType: "Bare", items: [check, table] });
		box.addStyleClass("nxStack sapUiSmallMarginBeginEnd purEditor");
		return [box];
	}
	private queues(setup: (tab: string, config: Omit<SetupConfig, "write">) => void) {
		type Member = { UserID: string; Agent: { DisplayName: string } };
		setup("queues", {
			id: "queueTable", set: "TicketQueues", query: "$expand=Members($expand=Agent($select=DisplayName))&$orderby=Name", title: "itm.queues", add: "itm.queue.add",
			columns: [{ label: "name", text: (r) => r.Name as string, sub: (r) => r.Description as string }, { label: "itm.members", text: (r) => (r.Members as Member[]).map((m) => m.Agent.DisplayName).sort().join(", ") }, { label: "itm.ola.title", text: (r) => this.targets(r) }],
			empty: { Name: "", Description: "", memberIds: [], takeover: "", completion: "", HoursPolicyID: "", byPriority: false },
			extra: () => this.priorityTargets(),
			fields: async (row) => {
				row.memberIds = ((row.Members as Member[] | undefined) ?? []).map((m) => m.UserID);
				row.olaHint = this.text("itm.ola.hint");
				[row.takeover, row.completion] = [hours(row.TakeoverMinutes), hours(row.CompletionMinutes)];
				for (const p of PRIORITIES) [row[`takeover${p}`], row[`completion${p}`]] = [hours(row[`TakeoverP${p}`]), hours(row[`CompletionP${p}`])];
				row.HoursPolicyID ||= "standard"; // ein leerer Schlüssel bliebe in der Auswahl unsichtbar
				row.byPriority = PRIORITIES.some((p) => row[`takeover${p}`] || row[`completion${p}`]);
				const { value: policies } = await request<{ value: { id: string; name: string; isDefault: boolean }[] }>("GET", "/api/v1/sla-policies"), standard = policies.find((x) => x.isDefault)?.name ?? "";
				return [{ name: "Name", label: "name", required: true, maxLength: 100 }, { name: "Description", label: "description", maxLength: 1000 }, { name: "memberIds", label: "itm.members", type: "multi", options: await choices("Agents", false) },
					{ name: "olaHint", label: "itm.ola.title", type: "strip", hint: "info" }, { name: "takeover", label: "itm.ola.takeoverHours", type: "number" }, { name: "completion", label: "itm.ola.completionHours", type: "number" },
					{ name: "HoursPolicyID", label: "itm.ola.hours", type: "select", options: [{ key: "standard", text: this.text("itm.ola.hoursDefault", [standard]) }, ...policies.filter((x) => !x.isDefault || x.id === row.HoursPolicyID).map((x) => ({ key: x.id, text: x.name }))] }];
			},
			body: () => ({}),
			save: async (d, row) => {
				const minutes = (name: string) => minutesOf(d[name], name, this.text("itm.ola.invalid"));
				const body = {
					Name: d.Name, Description: d.Description, Active: d.Active, TakeoverMinutes: minutes("takeover"), CompletionMinutes: minutes("completion"), HoursPolicyID: d.HoursPolicyID === "standard" ? null : d.HoursPolicyID,
					...Object.fromEntries(PRIORITIES.flatMap((p) => [[`TakeoverP${p}`, d.byPriority ? minutes(`takeover${p}`) : null], [`CompletionP${p}`, d.byPriority ? minutes(`completion${p}`) : null]]))
				};
				const { ID } = await (row ? request<{ ID: string }>("PATCH", `${O}/TicketQueues(${row.ID})`, body, { "If-Match": row["@odata.etag"] }) : request<{ ID: string }>("POST", `${O}/TicketQueues`, body));
				await request("PUT", `${I}/queues/${ID}/members`, { userIds: d.memberIds });
			}
		});
		setup("queues", {
			id: "categoryQueues", set: "TicketCategories", query: "$expand=DefaultQueue($select=Name)&$orderby=Name", title: "itm.defaultQueues", add: "addCategory",
			columns: [{ label: "category", text: (r) => r.Name as string }, { label: "itm.defaultQueue", text: (r) => this.name(r.DefaultQueue) }], empty: { Name: "", DefaultQueueID: "" },
			fields: async (row) => [{ name: "Name", label: "name", required: true, maxLength: 100 }, { name: "DefaultQueueID", label: "itm.defaultQueue", type: "select", options: await choices("TicketQueues", true, row.DefaultQueueID) }],
			body: (d) => ({ Name: d.Name, DefaultQueueID: orNull(d.DefaultQueueID) })
		});
		// Der feste Status dahinter bestimmt Fristen und Kundenanzeige und ist nur beim Anlegen wählbar
		const base = (r: Record<string, unknown>) => (r.Status === "waiting" ? this.text(`waiting.${r.WaitReason as string}`) : this.text("ticketStatus.in_progress"));
		setup("queues", {
			id: "stateTable", set: "TicketStates", query: "$orderby=Position,Name", title: "tk.ownStates", add: "tk.ownState.add",
			columns: [{ label: "name", text: (r) => r.Name as string }, { label: "tk.ownState.base", text: base }, { label: "itm.position", width: "7rem", text: (r) => String(r.Position) }],
			empty: { Name: "", base: "in_progress", Position: "10" },
			fields: (row) => {
				const options = [{ key: "in_progress", text: this.text("ticketStatus.in_progress") }, ...["customer", "supplier", "appointment"].map((key) => ({ key, text: this.text(`waiting.${key}`) }))];
				return [{ name: "Name", label: "name", required: true, maxLength: 40 }, ...(row.ID ? [] : [{ name: "base", label: "tk.ownState.base", type: "select" as const, options, hint: "tk.ownState.baseHint" }]), { name: "Position", label: "itm.position", type: "number", required: true }];
			},
			body: (d, isNew) => ({ Name: d.Name, Position: Number(d.Position), ...(!isNew ? {} : d.base === "in_progress" ? { Status: "in_progress" } : { Status: "waiting", WaitReason: d.base }) })
		});
		setup("queues", { id: "tagTable", set: "TicketTags", title: "itm.tags", add: "itm.tag.add", columns: [{ label: "name", text: (r) => r.Name as string }], empty: { Name: "" }, fields: () => [{ name: "Name", label: "name", required: true, maxLength: 40 }], body: (d) => ({ Name: d.Name }) });
	}

	// ── Zuordnungsregeln ──
	private rules(setup: (tab: string, config: Omit<SetupConfig, "write">) => void) {
		setup("rules", {
			id: "ruleTable", set: "AssignmentRules", query: "$expand=Category($select=Name),Partner($select=Name),Queue($select=Name),Assignee($select=DisplayName),Tag($select=Name)&$orderby=Position,Name", title: "itm.rules", add: "itm.rule.add", remove: true,
			buttons: () => [new Button(this.createId("testRules"), { text: this.text("itm.rule.test"), type: "Transparent", icon: "sap-icon://lab", press: () => void this.testRules() }), new Button(this.createId("testRecent"), { text: this.text("itm.rule.testRecent"), type: "Transparent", press: () => void this.testRecent() })],
			columns: [
				{ label: "name", text: (r) => `${r.Position as number}. ${r.Name as string}`, sub: (r) => (r.Stop ? this.text("itm.rule.stops") : "") },
				{ label: "itm.rule.when", text: (r) => [r.Category && `${this.text("category")}: ${this.name(r.Category)}`, r.Partner && `${this.text("customer")}: ${this.name(r.Partner)}`, r.Sender && `${this.text("itm.rule.sender")}: ${r.Sender as string}`, r.Keywords && `${this.text("itm.rule.keywords")}: ${r.Keywords as string}`].filter(Boolean).join("\n") },
				{ label: "itm.rule.then", text: (r) => [r.Queue && `${this.text("itm.queue")}: ${this.name(r.Queue)}`, r.Assignee && `${this.text("assignee")}: ${this.name(r.Assignee)}`, r.SetPriority && `${this.text("priority")}: ${this.text(`priority.${r.SetPriority as number}`)}`, r.Tag && `${this.text("itm.tag")}: ${this.name(r.Tag)}`].filter(Boolean).join("\n") }
			],
			empty: { Position: "10", Name: "", Stop: false, CategoryID: "", PartnerID: "", Sender: "", Keywords: "", SetQueueID: "", SetAssigneeID: "", SetPriority: "", SetTagID: "" },
			fields: async (row) => {
				const [categories, partners, queues, agents, tags] = await Promise.all([choices("TicketCategories", true, row.CategoryID), this.partnerChoices([row.PartnerID as string]), choices("TicketQueues", true, row.SetQueueID), choices("Agents", true, row.SetAssigneeID), choices("TicketTags", true, row.SetTagID)]);
				const none = { key: "", text: "–" };
				return [
					{ name: "Name", group: "mc.g.rule", label: "name", required: true, maxLength: 100 }, { name: "Position", label: "itm.position", type: "number" },
					{ name: "CategoryID", group: "mc.g.when", label: "category", type: "select", options: categories }, { name: "PartnerID", label: "customer", type: "select", options: [none, ...partners] }, { name: "Sender", label: "itm.rule.sender", hint: "itm.rule.senderHint", maxLength: 500 }, { name: "Keywords", label: "itm.rule.keywords", hint: "itm.rule.keywordsHint", maxLength: 1000 },
					{ name: "SetQueueID", group: "mc.g.then", label: "itm.rule.setQueue", type: "select", options: queues }, { name: "SetAssigneeID", label: "itm.rule.setAssignee", type: "select", options: agents }, { name: "SetPriority", label: "itm.rule.setPriority", type: "select", options: [none, ...enumOptions(this, "priority.", [1, 2, 3, 4])] }, { name: "SetTagID", label: "itm.rule.setTag", type: "select", options: tags },
					{ name: "Stop", label: "itm.rule.order", type: "check", hint: "itm.rule.stop" }
				];
			},
			body: (d) => ({
				Position: Number(d.Position), Name: d.Name, Stop: d.Stop, CategoryID: orNull(d.CategoryID), PartnerID: orNull(d.PartnerID), Sender: d.Sender, Keywords: d.Keywords, SetQueueID: orNull(d.SetQueueID), SetAssigneeID: orNull(d.SetAssigneeID), SetPriority: d.SetPriority ? Number(d.SetPriority) : null, SetTagID: orNull(d.SetTagID)
			})
		});
	}
	private async testRules() {
		let categories: Awaited<ReturnType<typeof choices>> = [], partners: Awaited<ReturnType<typeof choices>> = [], test: TestResult | undefined;
		if (!(await this.run(async () => { [categories, partners] = await Promise.all([choices("TicketCategories"), this.partnerChoices()]); }))) return;
		if (!(await openRecord(this, {
			title: this.text("itm.rule.test"), saveText: this.text("itm.rule.run"),
			fields: [{ name: "title", label: "ticketTitle", maxLength: 200 }, { name: "description", label: "description", type: "area", maxLength: 10_000 }, { name: "partnerId", label: "customer", type: "select", options: [{ key: "", text: "–" }, ...partners] }, { name: "categoryId", label: "category", type: "select", options: categories }, { name: "sender", label: "itm.rule.sender", maxLength: 254 }],
			data: { title: "", description: "", partnerId: "", categoryId: "", sender: "" },
			save: async (d: Values) => { test = await request<TestResult>("POST", `${I}/rules/test`, { title: d.title, description: d.description, sender: d.sender, partnerId: orNull(d.partnerId), categoryId: orNull(d.categoryId) }); }
		})) || !test) return;
		const { result, rules } = test, t = (key: string) => this.text(key), conditions = (list: string[]) => list.map((c) => t(`itm.condition.${c}`)).join(", ");
		const table = new Table({
			autoPopinMode: true, noDataText: t("itm.nothingYet"),
			columns: [new Column({ header: new Text({ text: t("name") }) }), new Column({ width: "9rem", header: new Text({ text: t("import.result") }) }), new Column({ header: new Text({ text: t("itm.rule.why") }) })],
			items: rules.map((r) => new ColumnListItem({ cells: [
				new ObjectIdentifier().setTitle(r.name), new ObjectStatus({ text: t(r.applied ? "itm.rule.applied" : r.matches ? "itm.rule.skipped" : "itm.rule.noMatch"), state: r.applied ? "Success" : "None" }),
				plain([r.met.length ? this.text("itm.rule.met", [conditions(r.met)]) : "", r.failed.length ? this.text("itm.rule.failed", [conditions(r.failed)]) : ""].filter(Boolean).join(" · "))
			] }))
		});
		const line = [[t("itm.queue"), result.queue], [t("assignee"), result.assignee], [t("priority"), result.priority && t(`priority.${result.priority}`)], [t("itm.tags"), result.tags.join(", ")]].map(([k, v]) => `${k}: ${v || "–"}`).join("\n");
		this.show(t("itm.rule.result"), [new Title({ text: t("itm.rule.then"), level: "H2" }), plain(line), table, plain(t("itm.rule.testHint"), "nxMuted")]);
	}
	private async testRecent() {
		let test: { tickets: { id: string; number: string; title: string; rules: string[] }[]; matched: number } | undefined;
		if (!(await this.run(async () => { test = await request("POST", `${I}/rules/test`, { recent: 50 }); }))) return;
		const table = new Table({
			autoPopinMode: true, noDataText: this.text("itm.nothingYet"), columns: [new Column({ header: new Text({ text: this.text("ticket") }) }), new Column({ header: new Text({ text: this.text("itm.rules") }) })],
			items: test!.tickets.map((x) => new ColumnListItem({ cells: [new ObjectIdentifier().setTitle(x.title).setText(x.number), plain(x.rules.join(", ") || "–")] }))
		});
		this.show(this.text("itm.rule.testRecent"), [plain(this.text("itm.rule.matched", [String(test!.matched), String(test!.tickets.length)])), table, plain(this.text("itm.rule.testHint"), "nxMuted")]);
	}
	private show(title: string, content: (Title | Text | Table | MessageStrip | Label | Input | Button)[]) {
		const dialog = new Dialog({ title, contentWidth: "44rem", content: [new VBox({ renderType: "Bare", items: content }).addStyleClass("nxStack sapUiSmallMargin")], endButton: new Button({ text: this.text("close"), press: () => dialog.close() }), afterClose: () => dialog.destroy() });
		this.getView()!.addDependent(dialog);
		dialog.open();
	}

	// ── Prioritätsmatrix und Automatik ──
	private buildMatrix(admin: boolean) {
		const box = this.byId("matrix") as FlexBox, t = (key: string) => this.text(key), items = () => [1, 2, 3, 4].map((p) => new Item({ key: String(p), text: t(`priority.${p}`) }));
		const table = new Table(this.createId("matrixTable"), {
			autoPopinMode: false, ariaLabelledBy: [new InvisibleText({ text: t("itm.priorityMatrix") }).toStatic()],
			columns: [new Column({ width: "26%", header: new Text({ text: `${t("impact")} / ${t("urgency")}` }) }), ...[1, 2, 3].map((u) => new Column({ header: new Text({ text: t(`urgency.${u}`) }) }))],
			items: [1, 2, 3].map((i) => new ColumnListItem({ vAlign: "Middle", cells: [new Text({ text: t(`impact.${i}`) }), ...[1, 2, 3].map((u) => {
				const select = new Select(this.createId(`matrix-${i}-${u}`), { width: "100%", enabled: admin, items: items(), ariaLabelledBy: [new InvisibleText({ text: `${t(`impact.${i}`)}, ${t(`urgency.${u}`)}` }).toStatic()], change: () => this.checkMatrix() });
				this.matrix.push(select);
				return select;
			})] }))
		});
		box.addItem(table);
	}
	/** Mehr Auswirkung oder Dringlichkeit darf nie eine niedrigere Priorität ergeben; verbindlich prüft der Server. */
	private checkMatrix() {
		const v = this.matrix.map((s) => Number(s.getSelectedKey()));
		let ok = true;
		this.matrix.forEach((s, i) => {
			const wrong = (i % 3 > 0 && v[i] < v[i - 1]) || (i > 2 && v[i] < v[i - 3]);
			s.setValueState(wrong ? "Error" : "None").setValueStateText(wrong ? this.text("itm.matrixOrder") : "");
			ok &&= !wrong;
		});
		return ok;
	}
	private lockSettings(ready: boolean) {
		this.json("m").setProperty("/ready", ready);
		if (this.may("tenant.write")) this.matrix.forEach((select) => select.setEnabled(ready));
	}
	private showSettings(s: Settings) {
		this.version = s.version;
		this.matrix.forEach((select, i) => select.setSelectedKey(String(s.priorityMatrix[i])));
		this.checkMatrix();
		this.patch(this.json("m"), { autoClose: s.autoCloseDays !== null, closeDays: s.autoCloseDays ?? 7, followup: s.followupDays !== null, followupDays: s.followupDays ?? 3, followupClose: s.followupCloseDays !== null, followupCloseDays: s.followupCloseDays ?? 7, followupText: s.followupText, expiryDays: s.expiryDays.join(", "), expiryState: "None", ...Object.fromEntries(WORK_RULES.map((k) => [k, s[k]])) });
		this.lockSettings(true);
	}
	async onSaveSettings() {
		const m = this.json("m").getData() as { autoClose: boolean; closeDays: number; expiryDays: string; followup: boolean; followupDays: number; followupClose: boolean; followupCloseDays: number; followupText: string } & WorkRules;
		const days = [...new Set(m.expiryDays.split(/[,; ]+/).filter(Boolean).map(Number))], valid = days.length > 0 && days.length <= 10 && days.every((d) => Number.isInteger(d) && d >= 0 && d <= 365);
		this.json("m").setProperty("/expiryState", valid ? "None" : "Error");
		if (!valid || !this.checkMatrix()) return;
		if (await this.run(async () => this.showSettings(await request<Settings>("PUT", `${I}/settings`, { priorityMatrix: this.matrix.map((s) => Number(s.getSelectedKey())), autoCloseDays: m.autoClose ? m.closeDays : null, expiryDays: days,
			followupDays: m.followup ? m.followupDays : null, followupCloseDays: m.followup && m.followupClose ? m.followupCloseDays : null, ...(m.followupText.trim() ? { followupText: m.followupText } : {}), ...Object.fromEntries(WORK_RULES.map((k) => [k, m[k]])) }, etag(this.version))))) this.toast();
	}

	// ── Wiederkehrende Tickets ──
	private recurring(setup: (tab: string, config: Omit<SetupConfig, "write">) => void) {
		const f = this.formatter;
		setup("recurring", {
			id: "scheduleTable", set: "TicketSchedules", query: "$expand=Partner($select=Name),Queue($select=Name),Assignee($select=DisplayName)&$orderby=NextOn,Title", title: "itm.recurringTickets", add: "itm.sch.add", active: true,
			columns: [
				{ label: "ticketTitle", text: (r) => r.Title as string, sub: (r) => this.name(r.Partner) }, { label: "itm.sch.rhythm", width: "11rem", text: (r) => (r.Count === 1 ? this.text(`itm.sch.one.${r.Unit as string}`) : this.text(`itm.sch.every.${r.Unit as string}`, [String(r.Count)])) },
				{ label: "itm.sch.next", width: "12rem", text: (r) => (!r.Active || (r.EndsOn && (r.NextOn as string) > (r.EndsOn as string)) ? this.text("itm.sch.ended") : r.LastError ? this.text("itm.sch.failed", [f.day(r.NextOn as string)]) : f.day(r.NextOn as string)) },
				{ label: "assignee", low: true, text: (r) => this.name(r.Assignee) || this.name(r.Queue) }
			],
			empty: { Title: "", Description: "", PartnerID: "", CategoryID: "", QueueID: "", AssigneeID: "", StepTemplateID: "", Hours: "", Unit: "month", Count: "1", FirstOn: "", EndsOn: "" },
			fields: async (row) => {
				row.Hours = hours(row.EstimatedMinutes ? Number(row.EstimatedMinutes) : null);
				const [partners, categories, queues, agents, steps] = await Promise.all([this.partnerChoices([row.PartnerID as string]), choices("TicketCategories", true, row.CategoryID), choices("TicketQueues", true, row.QueueID), choices("Agents", true, row.AssigneeID), choices("StepTemplates", true, row.StepTemplateID)]);
				return [
					{ name: "PartnerID", group: "mc.g.ticket", label: "customer", type: "select", required: true, options: partners }, { name: "Title", label: "ticketTitle", required: true, maxLength: 200 }, { name: "Description", label: "description", type: "area", maxLength: 10_000, hint: "itm.sch.descriptionHint" },
					{ name: "FirstOn", group: "mc.g.rhythm", label: "itm.sch.first", type: "date", required: true }, { name: "Count", label: "itm.sch.count", type: "number", required: true, maxLength: 2 }, { name: "Unit", label: "itm.sch.unit", type: "select", options: enumOptions(this, "itm.sch.unit.", ["week", "month", "year"]) }, { name: "EndsOn", label: "itm.sch.ends", type: "date" },
					{ name: "AssigneeID", group: "mc.g.who", label: "assignee", type: "select", options: agents }, { name: "QueueID", label: "itm.queue", type: "select", options: queues }, { name: "CategoryID", label: "category", type: "select", options: categories },
					{ name: "StepTemplateID", label: "itm.steps", type: "select", options: steps }, { name: "Hours", label: "itm.effort.hours", type: "number" }
				];
			},
			body: (d) => ({
				PartnerID: orNull(d.PartnerID), Title: d.Title, Description: d.Description, CategoryID: orNull(d.CategoryID), QueueID: orNull(d.QueueID), AssigneeID: orNull(d.AssigneeID), StepTemplateID: orNull(d.StepTemplateID),
				EstimatedMinutes: minutesOf(d.Hours, "Hours", this.text("itm.effort.invalid"), 60_000), Unit: d.Unit, Count: Number(d.Count), FirstOn: orNull(d.FirstOn), EndsOn: orNull(d.EndsOn)
			})
		});
	}

	// ── Vorlagen ──
	private templates(setup: (tab: string, config: Omit<SetupConfig, "write">) => void) {
		setup("templates", {
			id: "replyTable", set: "ReplyTemplates", query: "$expand=Category($select=Name)&$orderby=Name", title: "itm.replyTemplates", add: "itm.replyTemplate.add", remove: true,
			columns: [{ label: "name", width: "16rem", text: (r) => r.Name as string, sub: (r) => this.name(r.Category) || this.text("itm.allCategories") }, { label: "itm.templateText", text: (r) => (r.Body as string).slice(0, 200), sub: (r) => (r.NextStatus ? this.text(`tt.next.${r.NextStatus as string}`) : "") }], empty: { Name: "", Body: "", CategoryID: "", NextStatus: "" },
			fields: async (row) => [{ name: "Name", label: "name", required: true, maxLength: 100 }, { name: "CategoryID", label: "itm.onlyCategory", type: "select", options: await choices("TicketCategories", true, row.CategoryID) }, { name: "Body", label: "itm.templateText", type: "area", required: true, maxLength: 10_000, hint: "itm.placeholders" }, { name: "NextStatus", label: "tt.next", type: "select", options: ["", "waiting", "resolved"].map((key) => ({ key, text: this.text(`tt.next.${key || "none"}`) })) }],
			body: (d) => ({ Name: d.Name, Body: d.Body, CategoryID: orNull(d.CategoryID), NextStatus: orNull(d.NextStatus) })
		});
		setup("templates", {
			id: "macroTable", set: "TicketMacros", query: "$expand=Category($select=Name)&$orderby=Name", title: "tf.macros", hint: "tf.macrosHint", add: "tf.addMacro", active: true, remove: true,
			columns: [{ label: "name", width: "16rem", text: (r) => r.Name as string, sub: (r) => this.name(r.Category) || this.text("itm.allCategories") }, { label: "itm.templateText", text: (r) => (r.Body as string).slice(0, 200) }, { label: "status", width: "10rem", text: (r) => (r.NextStatus ? this.text(`ticketStatus.${r.NextStatus as string}`) : "–") }],
			empty: { Name: "", CategoryID: "", Body: "", Visibility: "public", NextStatus: "", WaitReason: "customer", Outcome: "", AssignMe: false, SetAssigneeID: "", SetQueueID: "", SetPriority: "", SetTagID: "", StepTemplateID: "" },
			fields: async (row) => {
				const [categories, agents, queues, tags, steps] = await Promise.all([choices("TicketCategories", true, row.CategoryID), choices("Agents", true, row.SetAssigneeID), choices("TicketQueues", true, row.SetQueueID), choices("TicketTags", true, row.SetTagID), choices("StepTemplates", true, row.StepTemplateID)]);
				const none = { key: "", text: this.text("tf.unchanged") };
				return [
					{ name: "Name", group: "tf.g.message", label: "name", required: true, maxLength: 100 }, { name: "CategoryID", label: "itm.onlyCategory", type: "select", options: categories },
					{ name: "Body", label: "itm.templateText", type: "area", maxLength: 10_000, hint: "itm.placeholders" }, { name: "Visibility", label: "col.visibility", type: "select", options: [{ key: "public", text: this.text("replyPublic") }, { key: "internal", text: this.text("replyInternal") }] },
					{ name: "NextStatus", group: "tf.g.status", label: "status", type: "select", options: [none, ...enumOptions(this, "ticketStatus.", ["in_progress", "waiting", "resolved"])] },
					{ name: "WaitReason", label: "waitReason", type: "select", options: enumOptions(this, "waitReason.", ["customer", "supplier", "appointment"]), visible: "${r>/NextStatus} === 'waiting'" },
					{ name: "Outcome", label: "tf.outcome", type: "select", options: [{ key: "", text: "–" }, ...enumOptions(this, "tf.outcome.", ["fixed", "workaround", "advice", "no_fault", "third_party", "no_response"])], visible: "${r>/NextStatus} === 'resolved'" },
					{ name: "AssignMe", group: "mc.g.assignment", label: "assignee", type: "check", hint: "tf.assignMe" }, { name: "SetAssigneeID", label: "tf.assignTo", type: "select", options: agents, visible: "!${r>/AssignMe}" }, { name: "SetQueueID", label: "itm.queue", type: "select", options: queues },
					{ name: "SetPriority", label: "priority", type: "select", options: [none, ...enumOptions(this, "priority.", PRIORITIES)] }, { name: "SetTagID", label: "itm.tag", type: "select", options: tags }, { name: "StepTemplateID", label: "itm.steps", type: "select", options: steps }
				];
			},
			body: (d) => ({
				Name: d.Name, CategoryID: orNull(d.CategoryID), Body: d.Body, Visibility: d.Visibility, NextStatus: orNull(d.NextStatus), WaitReason: d.NextStatus === "waiting" ? d.WaitReason || "customer" : null, Outcome: d.NextStatus === "resolved" ? orNull(d.Outcome) : null, AssignMe: d.AssignMe,
				SetAssigneeID: d.AssignMe ? null : orNull(d.SetAssigneeID), SetQueueID: orNull(d.SetQueueID), SetPriority: d.SetPriority ? Number(d.SetPriority) : null, SetTagID: orNull(d.SetTagID), StepTemplateID: orNull(d.StepTemplateID)
			})
		});
		setup("templates", {
			id: "stepTable", set: "StepTemplates", title: "itm.stepTemplates", add: "itm.stepTemplate.add", remove: true, columns: [{ label: "name", width: "16rem", text: (r) => r.Name as string }, { label: "itm.steps", text: (r) => r.Items as string }], empty: { Name: "", Items: "" },
			fields: () => [{ name: "Name", label: "name", required: true, maxLength: 100 }, { name: "Items", label: "itm.stepsPerLine", type: "area", required: true, maxLength: 5000 }], body: (d) => ({ Name: d.Name, Items: d.Items })
		});
		setup("templates", {
			id: "ticketTemplateTable", set: "TicketTemplates", title: "dsk.templates", hint: "dsk.templatesHint", add: "dsk.addTemplate", active: true, remove: true,
			buttons: () => [new Button({ text: this.text("tw.starter"), icon: "sap-icon://download-from-cloud", type: "Transparent", press: () => void this.starterTemplates() })],
			columns: [{ label: "name", text: (r) => r.Name as string, sub: (r) => r.Title as string }, { label: "ticketType", width: "8rem", text: (r) => this.text(`ticketType.${r.Type as string}`) }, { label: "dsk.questions", text: (r) => (r.Questions as string).slice(0, 200) }],
			empty: { Name: "", Type: "incident", Title: "", Questions: "", Solution: "", Impact: "3", Urgency: "3", CategoryID: "", QueueID: "", StepTemplateID: "" },
			fields: async (row) => [
				{ name: "Name", label: "name", required: true, maxLength: 100 }, { name: "Type", label: "ticketType", type: "select", options: enumOptions(this, "ticketType.", ["incident", "request", "material"]) }, { name: "Title", label: "ticketTitle", required: true, maxLength: 200 },
				{ name: "Questions", group: "mc.g.texts", label: "dsk.questions", type: "area", maxLength: 5000, hint: "dsk.questionsHint" }, { name: "Solution", label: "dsk.usualSolution", type: "area", maxLength: 10_000 },
				{ name: "Impact", group: "mc.g.classification", label: "impact", type: "select", options: enumOptions(this, "impact.", [1, 2, 3]) }, { name: "Urgency", label: "urgency", type: "select", options: enumOptions(this, "urgency.", [1, 2, 3]) },
				{ name: "CategoryID", label: "category", type: "select", options: await choices("TicketCategories", true, row.CategoryID) }, { name: "QueueID", label: "itm.queue", type: "select", options: await choices("TicketQueues", true, row.QueueID) },
				{ name: "StepTemplateID", label: "itm.steps", type: "select", options: await choices("StepTemplates", true, row.StepTemplateID) }
			],
			body: (d) => ({ Name: d.Name, Type: d.Type, Title: d.Title, Questions: d.Questions, Solution: d.Solution, Impact: Number(d.Impact), Urgency: Number(d.Urgency), CategoryID: orNull(d.CategoryID), QueueID: orNull(d.QueueID), StepTemplateID: orNull(d.StepTemplateID) })
		});
		if (this.may("ci.internal")) setup("templates", {
			id: "ciTemplateTable", set: "CiTemplates", title: "itm.ciTemplates", add: "itm.ciTemplate.add", remove: true,
			columns: [{ label: "name", text: (r) => r.Name as string }, { label: "assetType", width: "10rem", text: (r) => this.text(`ciType.${r.Type as string}`) }, { label: "assetModel", text: (r) => [r.Manufacturer, r.Model].filter(Boolean).join(" ") }, { label: "itm.warrantyMonths", width: "9rem", low: true, text: (r) => String((r.WarrantyMonths as number | null) ?? "–") }],
			empty: { Name: "", Type: "workstation", Manufacturer: "", Model: "", Criticality: "2", WarrantyMonths: "", Notes: "" },
			fields: () => [{ name: "Name", label: "name", required: true, maxLength: 100 }, { name: "Type", label: "assetType", type: "select", options: enumOptions(this, "ciType.", CI_TYPES) }, { name: "Manufacturer", label: "manufacturer", maxLength: 100 }, { name: "Model", label: "assetModel", maxLength: 100 },
				{ name: "Criticality", label: "criticality", type: "select", options: enumOptions(this, "criticality.", [1, 2, 3]) }, { name: "WarrantyMonths", label: "itm.warrantyMonths", type: "number" }, { name: "Notes", label: "assetNotes", type: "area", maxLength: 5000 }],
			body: (d) => ({ Name: d.Name, Type: d.Type, Manufacturer: d.Manufacturer, Model: d.Model, Criticality: Number(d.Criticality), WarrantyMonths: d.WarrantyMonths ? Number(d.WarrantyMonths) : null, Notes: d.Notes })
		});
	}

	// ── Ereigniseingang ──
	private events(setup: (tab: string, config: Omit<SetupConfig, "write">) => void) {
		// Fremde Systeme senden an eine eigene Adresse; signieren können sie nicht
		const url = (id: string, format: unknown) => `${window.location.origin}/api/v1/events/${id}${format === "nexora" ? "" : "/alerts"}`;
		setup("events", {
			id: "sourceTable", set: "EventSources", query: "$expand=Partner($select=Name),Queue($select=Name)&$orderby=Name", title: "itm.alert.sources", add: "itm.source.add",
			columns: [{ label: "name", text: (r) => r.Name as string, sub: (r) => url(r.ID, r.Format) }, { label: "mon.format", width: "12rem", text: (r) => `${this.text(`mon.format.${r.Format as string}`)}\n${this.text(r.Format === "nexora" ? "mon.signed" : "mon.unsigned")}` }, { label: "customer", width: "12rem", low: true, text: (r) => this.name(r.Partner) || this.text("itm.source.byDevice") }, { label: "itm.source.ticketFrom", width: "9rem", text: (r) => this.text(`itm.severity.${r.TicketSeverity as number}`) }],
			empty: { Name: "", Format: "nexora", PartnerID: "", QueueID: "", TicketSeverity: "3", AutoResolve: true, renew: false, hint: this.text("mon.unsignedHint") },
			fields: async (row) => [
				{ name: "Name", label: "name", required: true, maxLength: 100 }, ...(row.ID ? [] : [{ name: "Format", label: "mon.format", type: "select" as const, options: enumOptions(this, "mon.format.", ["nexora", "alertmanager", "grafana", "uptime_kuma"]) }]),
				{ name: "hint", label: "mon.proof", type: "strip", hint: "warning", visible: "${r>/Format} !== 'nexora'" }, { name: "PartnerID", group: "mc.g.assignment", label: "itm.source.partner", type: "select", options: [{ key: "", text: this.text("itm.source.byDevice") }, ...await this.partnerChoices([row.PartnerID as string])] }, { name: "QueueID", label: "itm.queue", type: "select", options: await choices("TicketQueues", true, row.QueueID) },
				{ name: "TicketSeverity", group: "mc.g.reaction", label: "itm.source.ticketFrom", type: "select", options: enumOptions(this, "itm.severity.", [1, 2, 3, 4]) }, { name: "AutoResolve", label: "itm.source.recovery", type: "check", hint: "itm.source.autoResolve" }, ...(row.ID ? [{ name: "renew", label: "itm.source.key", type: "check" as const, hint: "itm.source.renew" }] : [])
			],
			body: () => ({}),
			save: async (d, row) => {
				let issued: { id: string; key: string } | undefined;
				if (!row) issued = await request("POST", `${I}/event-sources`, { name: d.Name, format: d.Format, partnerId: orNull(d.PartnerID), queueId: orNull(d.QueueID), ticketSeverity: Number(d.TicketSeverity), autoResolve: d.AutoResolve });
				else {
					const saved = await request<{ "@odata.etag": string }>("PATCH", `${O}/EventSources(${row.ID})`, { Name: d.Name, PartnerID: orNull(d.PartnerID), QueueID: orNull(d.QueueID), TicketSeverity: Number(d.TicketSeverity), AutoResolve: d.AutoResolve, Active: d.Active }, { "If-Match": row["@odata.etag"] });
					if (d.renew) issued = await request("POST", `${I}/event-sources/${row.ID}/key`, undefined, { "If-Match": saved["@odata.etag"] });
				}
				if (issued) setTimeout(() => this.showKey(url(issued!.id, d.Format), issued!.key, d.Format === "nexora" ? undefined : `mon.howTo.${d.Format as string}`), 300);
			}
		});
		const title = new Title({ text: this.text("itm.deliveries"), level: "H2" });
		this.deliveries = new Table(this.createId("deliveries"), {
			autoPopinMode: true, growing: true, growingThreshold: 20, noDataText: this.text("itm.nothingYet"), ariaLabelledBy: [title], headerToolbar: new Toolbar({ content: [title] }),
			columns: [new Column({ width: "11rem", header: new Text({ text: this.text("itm.receivedAt") }) }), new Column({ header: new Text({ text: this.text("itm.alert.source") }) }), new Column({ width: "10rem", header: new Text({ text: this.text("import.result") }) }), new Column({ header: new Text({ text: this.text("import.notes") }) })]
		});
		(this.byId("events-box") as VBox).addItem(this.deliveries);
	}
	// ── Geräteabgleich ──
	private devices(setup: (tab: string, config: Omit<SetupConfig, "write">) => void) {
		const json = "${r>/Kind} === 'json'", graph = "${r>/Kind} === 'intune'", map = ["ID", "Name", "Serial", "Manufacturer", "Model", "Seen"];
		setup("devices", {
			id: "deviceTable", set: "DeviceSources", query: "$expand=Partner($select=Name)&$orderby=Name", title: "dev.sources", add: "dev.add",
			action: { label: (row) => (row.Pending ? this.text("dev.review", [String(row.Pending)]) : this.text("dev.fetch")), press: (row) => void this.fetchDevices(row, Number(row.Pending) > 0) },
			columns: [{ label: "name", text: (r) => r.Name as string, sub: (r) => this.text(`dev.kind.${r.Kind as string}`) }, { label: "customer", text: (r) => this.name(r.Partner) }, { label: "dev.fetchedAt", width: "11rem", text: (r) => (r.FetchedAt ? this.formatter.dateTime(r.FetchedAt as string) : this.text("dev.never")) },
				{ label: "dev.refresh", width: "14rem", low: true, text: (r) => [this.text(`dev.refresh.${r.Refresh as string}`), r.LastError ? this.text("dev.refreshFailed", [this.text(`dev.error.${r.LastError as string}`)]) : ""].filter(Boolean).join("\n") }],
			empty: { Name: "", Kind: "json", PartnerID: "", Url: "", AuthHeader: "Authorization", ListPath: "", MapID: "id", MapName: "name", MapSerial: "serialNumber", MapManufacturer: "manufacturer", MapModel: "model", MapSeen: "lastSeen", DirectoryID: "", ClientID: "", DeviceType: "workstation", Refresh: "manual", secret: "" },
			fields: async (row) => {
				row.secret = "";
				row.graphHint = this.text("dev.graphHint");
				row.mapHint = this.text("dev.mapHint");
				return [
					{ name: "Name", label: "name", required: true, maxLength: 100 },
					...(row.ID ? [] : [{ name: "Kind", label: "dev.kind", type: "select" as const, options: enumOptions(this, "dev.kind.", ["json", "intune"]) }, { name: "PartnerID", label: "customer", type: "select" as const, required: true, options: [{ key: "", text: "–" }, ...await this.partnerChoices()] }]),
					{ name: "graphHint", label: "dev.setup", type: "strip", hint: "info", visible: graph }, { name: "DirectoryID", group: "mc.g.connection", label: "dev.directory", required: true, maxLength: 100, visible: graph }, { name: "ClientID", label: "dev.client", required: true, maxLength: 100, visible: graph },
					{ name: "Url", label: "dev.url", required: true, maxLength: 1000, hint: "dev.urlHint", visible: json }, { name: "AuthHeader", label: "dev.authHeader", maxLength: 60, visible: json },
					{ name: "secret", label: "dev.secret", type: "secret", maxLength: 4000, hint: row.ID ? "dev.secretKeep" : "dev.secretHint" }, ...(row.ID ? [{ name: "clear", label: "dev.clear", type: "check" as const, hint: "dev.clearHint", visible: json }] : []),
					{ name: "mapHint", label: "dev.mapping", type: "strip", hint: "info", visible: json }, { name: "ListPath", label: "dev.listPath", maxLength: 200, hint: "dev.listPathHint", visible: json },
					...map.map((k): Field => ({ name: `Map${k}`, label: `dev.map.${k}`, maxLength: 200, required: k === "ID" || k === "Name", visible: json })),
					{ name: "DeviceType", group: "mc.g.takeover", label: "dev.type", type: "select", options: enumOptions(this, "ciType.", CI_TYPES) },
					{ name: "Refresh", label: "dev.refresh", type: "select", hint: "dev.refreshHint", options: enumOptions(this, "dev.refresh.", ["manual", "daily", "weekly"]) }
				];
			},
			body: () => ({}),
			save: (d, row) => {
				const secret = (d.secret as string).trim(), body = {
					name: d.Name, deviceType: d.DeviceType, refresh: d.Refresh, active: d.Active, ...(secret ? { secret } : d.clear ? { secret: null } : {}),
					...(d.Kind === "json" ? { url: d.Url, authHeader: d.AuthHeader, listPath: d.ListPath, ...Object.fromEntries(map.map((k) => [`map${k === "ID" ? "Id" : k}`, d[`Map${k}`]])) } : { directoryId: d.DirectoryID, clientId: d.ClientID })
				};
				return row ? request("PUT", `${D}/${row.ID}`, body, { "If-Match": row["@odata.etag"] }) : request("POST", D, { ...body, kind: d.Kind, partnerId: orNull(d.PartnerID) });
			}
		});
	}
	/** Ruft die Quelle ab oder zeigt mit `stored` die vorbereitete Vorschau des geplanten Abrufs. */
	private async fetchDevices(source: Values, stored = false) {
		let p: DevicePreview | undefined;
		if (!(await this.run(async () => { p = await (stored ? request<DevicePreview>("GET", `${D}/${source.ID as string}/preview`) : request<DevicePreview>("POST", `${D}/${source.ID as string}/fetch`)); }))) return;
		if (!stored) await this.load();
		const t = (key: string, args?: string[]) => this.text(key, args), rows = p!.rows.map((r) => ({
			key: r.key, status: r.status, selected: r.safe && (r.status === "new" || r.status === "changed"), selectable: r.status === "new" || r.status === "changed", seen: r.device?.seen ?? null,
			title: r.item ? r.item.name : r.device!.name || "–", serial: [r.item?.number, r.device?.serial].filter(Boolean).join(" · "), statusText: t(r.status === "changed" && !r.changes.length ? "dev.status.link" : `dev.status.${r.status}`),
			state: r.status === "new" ? "Success" : r.status === "changed" ? "Information" : r.status === "unchanged" ? "None" : "Warning", reasonText: r.reason ? t(`dev.reason.${r.reason}`) : "",
			changesText: r.status === "new" ? [r.device!.manufacturer, r.device!.model].filter(Boolean).join(" ") : r.changes.map((c) => `${t(`dev.map.${c.field[0]!.toUpperCase()}${c.field.slice(1)}`)}: ${c.from ? `${c.from} → ` : ""}${c.to}`).join("\n")
		}));
		this.setJson("dev", { id: source.ID, name: source.Name, previewId: p!.previewId, rows, all: false, summary: ["new", "changed", "unchanged", "missing", "unclear"].map((k) => `${t(`dev.status.${k}`)}: ${p!.counts[k]}`).join(" · ") });
		this.onDeviceFilter();
		await this.openDialog("DeviceSync");
	}
	async onDeviceRefetch(event: Button$PressEvent) {
		const m = this.json("dev"), dialog = event.getSource().getParent() as Dialog;
		dialog.close();
		await this.fetchDevices({ ID: m.getProperty("/id") as string, Name: m.getProperty("/name") as string });
	}
	onDeviceFilter() {
		const m = this.json("dev"), rows = m.getProperty("/rows") as DeviceLine[];
		m.setProperty("/visible", m.getProperty("/all") ? rows : rows.filter((r) => r.status !== "unchanged"));
		this.onDeviceSelect();
	}
	onDeviceSelect() { this.json("dev").setProperty("/count", (this.json("dev").getProperty("/rows") as DeviceLine[]).filter((r) => r.selected).length); }
	private selectDevices(selected: boolean) {
		for (const r of this.json("dev").getProperty("/rows") as DeviceLine[]) r.selected = selected && r.selectable;
		this.json("dev").refresh(true);
		this.onDeviceSelect();
	}
	onDeviceSelectAll() { this.selectDevices(true); }
	onDeviceSelectNone() { this.selectDevices(false); }
	async onDeviceApply(event: Button$PressEvent) {
		const m = this.json("dev"), dialog = event.getSource().getParent() as Dialog;
		let done: { created: number; updated: number; linked: number } | undefined;
		if (!(await this.run(async () => { done = await request("POST", `${D}/${m.getProperty("/id") as string}/apply`, { previewId: m.getProperty("/previewId") as string, keys: (m.getProperty("/rows") as DeviceLine[]).filter((r) => r.selected).map((r) => r.key) }); }, dialog))) return;
		dialog.close();
		MessageToast.show(this.text("dev.done", [String(done!.created), String(done!.updated), String(done!.linked - done!.created - done!.updated)]));
		await this.load();
	}
	// ── Telefonanlage ──
	private telephony(setup: (tab: string, config: Omit<SetupConfig, "write">) => void) {
		const T = "/api/v1/telephony/sources", url = (id: string) => `${window.location.origin}/api/v1/telephony/${id}/events`;
		setup("telephony", {
			id: "phoneTable", set: "TelephonySources", query: "$orderby=Name", title: "ph.system", add: "ph.add",
			columns: [{ label: "name", text: (r) => r.Name as string, sub: (r) => url(r.ID) }, { label: "ph.dialling.column", width: "9rem", text: (r) => this.text(r.DialUrl ? "bool.true" : "bool.false") }, { label: "ph.lastEvent", width: "11rem", text: (r) => (r.LastEventAt ? this.formatter.dateTime(r.LastEventAt as string) : this.text("ph.never")) }],
			empty: { Name: "", MissedCallback: true, DialUrl: "", DialMethod: "POST", DialBody: "", auth: "", renew: false },
			fields: (row) => [
				{ name: "Name", label: "name", required: true, maxLength: 100 }, { name: "MissedCallback", label: "ph.missed", type: "check", hint: "ph.missedHint" },
				{ name: "DialUrl", label: "ph.dialUrl", maxLength: 1000, hint: "ph.dialUrlHint" },
				{ name: "DialMethod", label: "ph.dialMethod", type: "select", options: [{ key: "POST", text: "POST" }, { key: "GET", text: "GET" }], visible: "!!${r>/DialUrl}" },
				{ name: "DialBody", label: "ph.dialBody", type: "area", maxLength: 2000, hint: "ph.dialBodyHint", visible: "!!${r>/DialUrl} && ${r>/DialMethod} === 'POST'" },
				{ name: "auth", label: "ph.dialAuth", maxLength: 2000, hint: row.ID ? "ph.dialAuthKeep" : "ph.dialAuthHint", visible: "!!${r>/DialUrl}" },
				...(row.ID ? [{ name: "renew", label: "itm.source.key", type: "check" as const, hint: "itm.source.renew" }] : [])
			],
			body: () => ({}),
			save: async (d, row) => {
				const body = { name: d.Name, missedCallback: d.MissedCallback, active: d.Active, dialUrl: d.DialUrl, dialMethod: d.DialMethod, dialBody: d.DialBody, ...((d.auth as string).trim() ? { dialAuth: (d.auth as string).trim() } : {}) };
				let issued: { id: string; key: string } | undefined;
				if (!row) issued = await request("POST", T, body);
				else {
					const saved = await request<{ version: number }>("PUT", `${T}/${row.ID}`, body, { "If-Match": row["@odata.etag"] });
					if (d.renew) issued = await request("POST", `${T}/${row.ID}/key`, undefined, etag(saved.version));
				}
				if (issued) setTimeout(() => this.showKey(`${url(issued!.id)}?key=${issued!.key}&event=ringing&number=`, issued!.key, "ph.howTo"), 300);
			}
		});
		setup("telephony", {
			id: "extensionTable", set: "TelephonyExtensions", query: "$expand=Source($select=Name),Agent($select=DisplayName)&$orderby=Extension", title: "ph.extensions", add: "ph.addExtension", active: false, remove: true,
			columns: [{ label: "ph.extension", text: (r) => r.Extension as string }, { label: "ph.person", text: (r) => this.name(r.Agent) }, { label: "ph.system", low: true, text: (r) => this.name(r.Source) }],
			empty: { SourceID: "", Extension: "", UserID: "" },
			fields: async (row) => {
				const [sources, agents] = await Promise.all([request<{ value: { ID: string; Name: string }[] }>("GET", `${O}/TelephonySources?$orderby=Name`), request<{ value: { ID: string; DisplayName: string }[] }>("GET", `${O}/Agents?$orderby=DisplayName`)]);
				if (!row.SourceID && sources.value[0]) row.SourceID = sources.value[0].ID;
				return [
					...(row.ID ? [] : [{ name: "SourceID", label: "ph.system", type: "select" as const, required: true, options: sources.value.map((s) => ({ key: s.ID, text: s.Name })) }]),
					{ name: "Extension", label: "ph.extension", required: true, maxLength: 50, hint: "ph.extensionHint" }, { name: "UserID", label: "ph.person", type: "select", required: true, options: [{ key: "", text: "–" }, ...agents.value.map((a) => ({ key: a.ID, text: a.DisplayName }))] }
				];
			},
			body: (d, isNew) => ({ ...(isNew ? { SourceID: orNull(d.SourceID) } : {}), Extension: (d.Extension as string).trim(), UserID: orNull(d.UserID) })
		});
	}
	/** Fertige Vorlagen für häufige Anliegen; eigene gleichen Namens bleiben, wie sie sind */
	private async starterTemplates() {
		await this.run(async () => {
			const { created, skipped } = await request<{ created: number; skipped: number }>("POST", "/api/v1/itsm/ticket-templates/starter");
			await Promise.all(this.tables.templates.map((t) => t.load()));
			MessageToast.show(this.text("tw.starterDone", [String(created), String(skipped)]));
		});
	}
	private async loadDeliveries() {
		if (!this.deliveries) return;
		const { value } = await request<{ value: { CreatedAt: string; Result: string; Reason: string; Source: { Name: string }; Alert: { Title: string } | null }[] }>("GET", `${O}/EventDeliveries?$expand=Source($select=Name),Alert($select=Title)&$orderby=CreatedAt desc&$top=100`);
		this.deliveries.destroyItems();
		const reason = (r: string) => (r ? this.itm.text.call(this, "itm.reason.", r) : "").replace(/^itm\.reason\./, "");
		for (const d of value) this.deliveries.addItem(new ColumnListItem({ cells: [new Text({ text: this.formatter.dateTime(d.CreatedAt) }), plain(d.Source.Name), new ObjectStatus({ text: this.text(`itm.delivery.${d.Result}`), state: this.itm.state(d.Result) }), plain([d.Alert?.Title, reason(d.Reason)].filter(Boolean).join(" · ") || "–")] }));
	}
	private showKey(url: string, key: string, howTo = "itm.source.howTo") {
		const field = (label: string, value: string) => { const input = new Input({ editable: false, width: "100%" }).setValue(value); return [new Label({ text: this.text(label), labelFor: input }), input]; };
		this.show(this.text("itm.source.key"), [
			new MessageStrip({ type: "Warning", showIcon: true, text: this.text("itm.source.keyOnce") }), ...field("itm.source.url", url), ...field("itm.source.key", key),
			new Button({ text: this.text("itm.source.copy"), icon: "sap-icon://copy", press: () => { navigator.clipboard.writeText(key).then(() => this.toast("itm.source.copied"), () => MessageBox.information(this.text("itm.source.copyFailed"))); } }),
			plain(this.text(howTo), "nxMuted")
		]);
	}
}
