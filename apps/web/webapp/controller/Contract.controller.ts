import type { Button$PressEvent } from "sap/m/Button";
import type { Link$PressEvent } from "sap/m/Link";
import type { ListBase$DeleteEvent } from "sap/m/ListBase";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import Menu from "sap/m/Menu";
import MenuItem from "sap/m/MenuItem";
import MessageBox from "sap/m/MessageBox";
import type Control from "sap/ui/core/Control";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type { PeriodCell } from "../control/ContractPeriods";
import type { Booking, ContractAccount, ContractHead, ContractItem, ContractLine, ContractOverview, Coverage, Entry, Schedule, TopUp } from "../model/contractTypes";
import { ApiError, request } from "../service/Api";
import { berlinDay } from "../service/dates";
import ContractBase, { decimal, etag, fromMinutes, input, NONE, O, R, toMinutes, read, type List } from "./ContractBase";
import { addFlowSection, loadDocumentFlow } from "../service/documentFlow";
import { openRecord, type Field } from "./RecordDialog";
import { InvoiceFrom } from "../service/invoiceFrom";
import { pathOf, WorkPage } from "../service/workPage";
import { RecordExtras } from "../service/recordExtras";
import { addDocumentSection, loadDocumentSection } from "../service/documents";

const REVERSIBLE = ["opening", "payment", "refund", "correction", "expiry", "settlement"];
const monthIndex = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;

/** Weg über die Zustände; Pausen gehören zum laufenden Schritt */
const PATH = ["draft", "active", "terminated", "ended"];
/**
 * @namespace nexora.web.controller
 */
export default class Contract extends ContractBase {
	private work: WorkPage;
	private readonly invoice = new InvoiceFrom(this);
	private custom: RecordExtras | undefined;
	private contractId = "";
	private sections: Promise<void>;

	onInit() {
		this.setJson("c", { state: "loading" });
		this.setJson("j", { value: [], account: "", unit: "money" });
		this.sections = this.addSections();
		this.router().getRoute("contract")!.attachPatternMatched(async (event: Route$PatternMatchedEvent) => {
			const { id } = event.getParameter("arguments") as { id: string };
			if (id !== this.contractId) { this.json("c").setData({ state: "loading" }); this.json("j").setData({ value: [], account: "", unit: "money" }); }
			this.contractId = id;
			await this.sections;
			void this.load();
			void this.run(() => loadDocumentFlow(this, "contract", id));
			void loadDocumentSection(this, "contract", id, () => (this.json("c").getProperty("/head/PartnerID") as string | undefined) ?? null);
		});
	}
	private async addSections() {
		this.work = new WorkPage(this, "contract", ["customerCard", "termCard", "moneyCard", "detailCard"], [this.invoice.step()]);
		await this.work.fill([
			["contract.read", "ContractItems", "itemHost"], ["contract.read", "ContractBilling", "billingHost"], ["contract.internal", "ContractCosts", "billingHost"],
			["contract.read", "ContractAccounts", "serviceHost"], ["contract.read", "ContractService", "serviceHost"]
		]);
		await addDocumentSection(this);
		await addFlowSection(this);
		await this.work.fill([["contract.read", "ContractHistory", "filesHost"]]);
	}

	private async load() {
		const id = this.contractId;
		if (!/^[0-9a-f-]{36}$/i.test(id)) { this.json("c").setData({ state: "missing" }); return; }
		const expand = ["Partner($select=Name,Number,CustomerNumber,Phone,Email)", "Coverages($expand=ActivityType($select=Name),Account($select=Name))", ...(this.may("ticket.internal") ? ["Owner($select=DisplayName)"] : []), ...(this.may("ci.read") ? ["Assets($expand=Ci($select=Name,Number,Type))"] : [])].join(",");
		try {
			const [head, k, open, sla] = await Promise.all([
				read<ContractHead>(`${O}/Contracts(${id})?$expand=${expand}`), request<ContractOverview>("GET", `${R}/contracts/${id}/overview`), request<List<{ settlement: string; kind: string }>>("GET", `${R}/contracts/${id}/preview`),
				this.may("partner.internal") ? request<List<{ id: string; name: string }>>("GET", `${R}/sla-policies`) : { value: [] }
			]);
			if (id !== this.contractId) return;
			const live = ["active", "paused", "terminated"].includes(k.status);
			const today = k.today, openPause = k.pauses.find((p) => !p.to || p.to >= today) ?? null;
			const time = (kind: string) => (kind === "grant" || kind === "expiry" ? "time" : "money");
			this.json("c").setData({
				...k, head, state: "ready", path: k.status === "cancelled" ? null : pathOf(PATH.map((s) => this.text(`con.status.${s}`)), PATH.indexOf(k.status === "paused" ? "active" : k.status), k.status === "ended" ? "done" : "current"), live, openPause, mayWrite: this.may("contract.write") && (live || k.status === "draft"), mayBill: this.may("billing.run"), mayProduct: this.may("product.read"), mayInvoice: this.may("invoice.internal"), endsOn: k.termination?.endsOn ?? head.EndDate ?? k.term.termEnd,
				slaName: sla.value.find((p) => p.id === head.SlaPolicyID)?.name ?? "", dueCount: String(live ? open.value.length : 0), preview: live ? open.value.map((l) => ({ ...l, unit: time(l.kind) })) : [],
				terminationText: k.termination ? this.text("con.terminationText", [this.cf.day(k.termination.receivedOn), this.text(`con.by.${k.termination.by}`), this.cf.day(k.termination.endsOn), k.termination.reason]) : "",
				pauseText: openPause ? this.text("con.pauseText", [this.cf.range(openPause.from, openPause.to), openPause.reason]) : "",
				consumerText: [this.text("con.consumerText"), ...k.consumerHints.map((h) => this.text(`con.hint.${h}`)), ...(k.consumerConfirmedBy ? [this.text("con.consumerConfirmed", [k.consumerConfirmedBy])] : [])].join(" "),
				accounts: k.accounts.map((a) => ({ ...a, low: a.lowBalance !== null && Number(a.free) <= Number(a.lowBalance) })), calendar: this.calendar(k.schedule, today),
				lines: k.lines.map((l) => ({
					...l, unit: time((l as unknown as { kind: string }).kind), billableText: this.text(l.settlement === "account" && !l.billableStatus ? "con.settlement.account" : `con.billable.${l.billableStatus ?? "none"}`),
					mayWithdraw: !l.withdrawnAt && !["drafted", "invoiced"].includes(l.billableStatus ?? "") && this.may("billing.run")
				})),
				costs: k.costs && { ...k.costs, planned: (k.costs.planned as { actual: string; difference: string }[]).map((p) => ({ ...p, actualText: this.cf.money(p.actual), differenceText: this.cf.money(p.difference) })) }
			});
			this.work.show(id);
			void this.invoice.load(id);
			await this.loadJournal();
			void (this.custom ??= new RecordExtras(this, "contract", "extras", () => this.load())).load(id);
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) this.json("c").setData({ state: "missing" });
			else this.showError(e);
		}
	}
	/** Sechs Monate zurück, neun voraus */
	private calendar(schedule: Schedule[], today: string) {
		const first = monthIndex(today) - 6, count = 16;
		const months = Array.from({ length: count }, (_, i) => this.cf.month(`${Math.floor((first + i) / 12)}-${String(((first + i) % 12) + 1).padStart(2, "0")}-01`));
		const rows = [...new Set(schedule.map((s) => s.itemId))].map((item) => {
			const periods = schedule.filter((s) => s.itemId === item);
			const cells: PeriodCell[] = [];
			let at = 0;
			const gap = (to: number) => { for (; at < to; at++) cells.push({ span: 1, state: "none", text: "" }); };
			for (const [i, p] of periods.entries()) {
				const start = Math.max(monthIndex(p.key) - first, at, 0);
				const next = periods[i + 1] ? monthIndex(periods[i + 1].key) - first : monthIndex(p.to) - first + 1;
				const end = Math.min(Math.max(next, start + 1), count);
				if (start >= count || end <= start || monthIndex(p.to) < first) continue;
				gap(start);
				const state = p.billed ? "billed" : p.due ? "due" : "open";
				cells.push({ span: end - start, state, text: `${this.cf.range(p.from, p.to)}: ${this.text(`con.period.${state}`)}` });
				at = end;
			}
			gap(count);
			return { label: periods[0].name, cells };
		}).filter((r) => r.cells.some((c) => c.state !== "none"));
		return { months, current: 6, rows, legend: { billed: this.text("con.period.billed"), due: this.text("con.period.due"), open: this.text("con.period.open") } };
	}
	private async loadJournal() {
		const accounts = this.data().accounts;
		const chosen = accounts.find((a) => a.id === this.json("j").getProperty("/account")) ?? accounts[0];
		if (!chosen) return;
		const { value } = await read<List<Entry & { Reserved: string }>>(`${O}/ContractEntries?$filter=AccountID eq ${chosen.id}&$top=500`);
		this.json("j").setSizeLimit(500);
		this.json("j").setData({
			account: chosen.id, unit: chosen.unit,
			value: value.map((e) => ({ ...e, shown: ["reserve", "release"].includes(e.Type) ? e.Reserved : e.Amount, reversible: REVERSIBLE.includes(e.Type) && !(e.DocumentType === "payment" || e.Rule === "payment_returned") && this.may("billing.run") }))
		});
	}
	onJournal() { void this.run(() => this.loadJournal()); }

	private data() { return this.json("c").getData() as ContractOverview & { head: ContractHead; openPause: { from: string } | null }; }
	private row<T>(source: Control, model = "c") { return source.getBindingContext(model)!.getObject() as T; }
	private send(method: string, path: string, body?: object) { const k = this.data(); return request(method, `${R}/contracts/${k.id}/${path}`, body, etag(k.etag)); }
	/** Führt eine Änderung aus und zeigt danach immer den tatsächlichen Stand. */
	private async change(action: () => Promise<unknown>) {
		if (await this.run(action)) this.toast();
		await this.load();
	}
	private async after(saved: Promise<boolean>) { if (await saved) { this.toast(); await this.load(); } }
	private target() { const k = this.data(); return { id: k.id, etag: k.etag, draft: k.status === "draft", start: k.head.StartDate, accounts: k.accounts }; }

	onNavBack() { this.router().navTo("contracts"); }
	onOpenPartner() { this.router().navTo("partner", { id: this.data().head.PartnerID }); }
	onEdit() { if (this.json("c").getProperty("/mayWrite")) void this.editContract(this.data().head).then((id) => { if (id) void this.load(); }); }
	onRun() { void this.previewRun({ contractId: this.contractId }); }

	// ── Laufzeit ──
	async onActivate() {
		const k = this.data();
		if (!k.consumerHints.length) { if (await this.confirm(this.text("con.activateText"), this.text("con.do.activate"))) await this.change(() => this.send("POST", "activate", {})); return; }
		await this.after(openRecord(this, {
			title: this.text("con.do.activate"), saveText: this.text("con.do.activate"), data: { acknowledgeConsumer: false, hint: k.consumerHints.map((h) => this.text(`con.hint.${h}`)).join("\n") },
			fields: [{ name: "hint", label: "con.consumer", type: "strip" }, { name: "acknowledgeConsumer", label: "con.reviewed", type: "check", hint: "con.reviewedHint" }], save: (v) => this.send("POST", "activate", { acknowledgeConsumer: v.acknowledgeConsumer })
		}));
	}
	async onDiscard() { if (await this.confirm(this.text("con.discardText"), this.text("con.do.discard"))) await this.change(() => this.send("POST", "discard")); }
	onPause() {
		void this.after(openRecord(this, {
			title: this.text("con.do.pause"), data: { from: berlinDay(), to: "", suspendBilling: true, reason: "" },
			fields: [{ name: "from", label: "con.pause.from", type: "date", required: true }, { name: "to", label: "con.pause.to", type: "date" }, { name: "suspendBilling", label: "con.billing", type: "check", hint: "con.pause.suspend" }, { name: "reason", label: "con.reason", type: "area", required: true }],
			save: (v) => { this.require(v, "from", "reason"); return this.send("POST", "pause", { from: v.from, to: v.to || null, suspendBilling: v.suspendBilling, reason: v.reason }); }
		}));
	}
	onResume() {
		void this.after(openRecord(this, {
			title: this.text("con.do.resume"), data: { lastDay: berlinDay() }, fields: [{ name: "lastDay", label: "con.pause.lastDay", type: "date", required: true }], save: (v) => { this.require(v, "lastDay"); return this.send("POST", "resume", { lastDay: v.lastDay }); }
		}));
	}
	onTerminate() {
		const k = this.data();
		void this.after(openRecord(this, {
			title: this.text("con.do.terminate"), saveText: this.text("con.do.terminate"), data: { receivedOn: berlinDay(), by: "customer", endsOn: k.term.earliestEnd, extraordinary: false, reason: "" },
			fields: [
				{ name: "receivedOn", label: "con.receivedOn", type: "date", required: true }, { name: "by", label: "con.terminatedBy", type: "select", options: this.options("con.by.", ["customer", "provider"]) }, { name: "endsOn", label: "con.endsOn", type: "date" },
				{ name: "extraordinary", label: "con.extraordinary", type: "check", hint: "con.extraordinaryHint" }, { name: "reason", label: "con.reason", type: "area", required: true }
			],
			save: (v) => { this.require(v, "receivedOn", "reason"); return this.send("POST", "terminate", { receivedOn: v.receivedOn, by: v.by, reason: v.reason, extraordinary: v.extraordinary, ...(v.endsOn ? { endsOn: v.endsOn } : {}) }); }
		}));
	}
	onWithdrawTermination() { void this.withReason("con.do.withdrawTermination", (reason) => this.send("POST", "withdraw-termination", { reason })).then((ok) => { if (ok) void this.load(); }); }

	// ── Positionen ──
	private menu(source: Button$PressEvent, entries: [text: string, action: () => void][]) {
		const menu = new Menu({ items: entries.map(([text, press]) => new MenuItem({ text: this.text(text), press })), closed: () => setTimeout(() => menu.destroy()) });
		this.getView()!.addDependent(menu);
		menu.openBy(source.getSource());
	}
	onAddItem() { void this.editItem(this.target()).then((ok) => { if (ok) void this.load(); }); }
	onItemMenu(event: Button$PressEvent) {
		const item = this.row<ContractItem>(event.getSource()), draft = this.data().status === "draft";
		this.menu(event, [
			...(draft ? [["con.item.edit", () => void this.editItem(this.target(), item).then((ok) => { if (ok) void this.load(); })] as [string, () => void]] : []),
			...(item.priceModel === "agreed" && !draft ? [["con.item.change", () => this.changeItem(item)] as [string, () => void]] : []),
			...(draft ? [["delete", () => void this.removeItem(item)] as [string, () => void]] : [["con.item.end", () => this.endItem(item)] as [string, () => void]]),
			...(this.may("contract.internal") ? [["con.item.planned", () => void this.planCosts(item)] as [string, () => void]] : [])
		]);
	}
	private async removeItem(item: ContractItem) { if (await this.confirm(this.text("con.item.removeText", [item.name]), this.text("delete"))) await this.change(() => this.send("DELETE", `items/${item.id}`)); }
	private changeItem(item: ContractItem) {
		void this.after(openRecord(this, {
			title: `${this.text("con.item.change")}: ${item.name}`, data: { validFrom: berlinDay(), quantity: input(item.quantity), unitPrice: input(item.unitPrice), discountPercent: input(item.discountPercent), minQuantity: input(item.minQuantity), reason: "" },
			fields: [
				{ name: "validFrom", label: "con.validFrom", type: "date", required: true }, { name: "quantity", label: "con.quantity", type: "number", required: true }, { name: "unitPrice", label: "con.unitPrice", type: "number", required: true },
				{ name: "discountPercent", label: "con.discount", type: "number" }, { name: "minQuantity", label: "con.minQuantity", type: "number" }, { name: "reason", label: "con.reason", type: "area", required: true, hint: "con.retroHint" }
			],
			save: (v) => {
				this.require(v, "validFrom", "quantity", "unitPrice", "reason");
				return this.send("POST", `items/${item.id}/change`, { validFrom: v.validFrom, reason: v.reason, quantity: decimal(v.quantity), unitPrice: decimal(v.unitPrice), discountPercent: decimal(v.discountPercent) || "0", minQuantity: decimal(v.minQuantity) || "0" });
			}
		}));
	}
	private endItem(item: ContractItem) {
		void this.after(openRecord(this, {
			title: `${this.text("con.item.end")}: ${item.name}`, data: { validTo: berlinDay(), reason: "" }, fields: [{ name: "validTo", label: "con.lastDay", type: "date", required: true }, { name: "reason", label: "con.reason", type: "area", required: true }],
			save: (v) => { this.require(v, "validTo", "reason"); return this.send("POST", `items/${item.id}/end`, { validTo: v.validTo, reason: v.reason }); }
		}));
	}
	private async planCosts(item: ContractItem) {
		let suppliers = [NONE];
		if (!(await this.run(async () => { suppliers = await this.suppliers(); }))) return;
		await this.after(openRecord(this, {
			title: `${this.text("con.item.planned")}: ${item.name}`, data: { plannedCost: input(item.plannedCost), supplierId: item.supplierId ?? "" },
			fields: [{ name: "plannedCost", label: "con.plannedCost", type: "number" }, { name: "supplierId", label: "con.supplier", type: "select", options: suppliers }], save: (v) => this.send("PUT", `items/${item.id}/planned-cost`, { plannedCost: decimal(v.plannedCost) || null, supplierId: v.supplierId || null })
		}));
	}
	onOpenProduct(event: Link$PressEvent) { this.router().navTo("product", { id: this.row<ContractItem>(event.getSource()).productId! }); }
	onVersions(event: Link$PressEvent) {
		const item = this.row<ContractItem>(event.getSource());
		MessageBox.information(item.versions.map((v) => `${this.text("con.from")} ${this.cf.day(v.validFrom)}: ${this.cf.quantity(v.quantity)} ${item.unit} × ${this.cf.price.call(this, v.unitPrice, item.priceModel, item.markupPercent)}`).join("\n"), { title: item.name });
	}

	// ── Konto ──
	onAddAccount() { this.accountDialog(); }
	private accountDialog(a?: ContractAccount) {
		const k = this.data();
		const show = (value: string | null | undefined) => (a?.unit === "time" ? fromMinutes(value) : input(value));
		const fields: Field[] = [
			{ name: "Name", label: "name", required: true, maxLength: 100, group: "ma.g.account" }, { name: "Unit", label: "con.unitKind", type: "select", options: this.options("con.unitKind.", ["money", "time"]), visible: "!!${r>/isNew}" },
			{ name: "PlannedAmount", label: "con.planned", type: "number", hint: "ma.plannedHint" }, { name: "GrantAmount", label: "con.grant", type: "number", hint: "ma.grantHint" }, { name: "GrantIntervalMonths", label: "con.grantInterval", type: "number", hint: "ma.months" },
			{ name: "OverdraftRule", label: "con.overdraftRule", type: "select", options: this.options("con.overdraft.", ["bill", "allow", "block"]), group: "ma.g.rules" }, { name: "OverdraftLimit", label: "con.overdraftLimit", type: "number", visible: "${r>/OverdraftRule} === 'allow'" },
			{ name: "OveragePrice", label: "con.overagePrice", type: "number", visible: "${r>/Unit} === 'time'" }, { name: "RolloverRule", label: "con.rolloverRule", type: "select", options: this.options("con.rollover.", ["keep", "limit", "expire"]) },
			{ name: "RolloverLimit", label: "con.rolloverLimit", type: "number", required: true, visible: "${r>/RolloverRule} === 'limit'" }, { name: "RolloverClause", label: "con.rolloverClause", required: true, maxLength: 500, hint: "con.rolloverClauseHint", visible: "${r>/RolloverRule} !== 'keep'" },
			{ name: "LowBalance", label: "con.lowLimit", type: "number", group: "ma.g.validity" }, { name: "ValidFrom", label: "con.validFrom", type: "date" }, { name: "ValidTo", label: "con.validTo", type: "date" }, { name: "Active", label: "con.activeFlag", type: "check" }
		];
		void this.after(openRecord(this, {
			title: this.text(a ? "con.account.edit" : "con.account.add"), fields,
			data: {
				isNew: !a, Name: a?.name ?? "", Unit: a?.unit ?? "money", PlannedAmount: show(a?.plannedAmount), GrantAmount: show(a?.grantAmount), GrantIntervalMonths: String(a?.grantIntervalMonths ?? 1), OverdraftRule: a?.overdraftRule ?? "bill", OverdraftLimit: show(a?.overdraftLimit ?? "0"),
				OveragePrice: input(a?.overagePrice), RolloverRule: a?.rolloverRule ?? "keep", RolloverLimit: show(a?.rolloverLimit), RolloverClause: a?.rolloverClause ?? "", LowBalance: show(a?.lowBalance), ValidFrom: a?.validFrom ?? k.head.StartDate, ValidTo: a?.validTo ?? "", Active: a?.active ?? true
			},
			save: (v) => {
				this.require(v, "Name");
				// OData-Dezimalzahlen: der Server nimmt Zahl oder Zeichenkette; Zeiten in Minuten
				const read = (value: unknown) => (v.Unit === "time" ? toMinutes(value) : decimal(value)) || null;
				const body = {
					Name: v.Name, PlannedAmount: read(v.PlannedAmount), GrantAmount: read(v.GrantAmount), GrantIntervalMonths: Number.parseInt(String(v.GrantIntervalMonths), 10) || 1, OverdraftRule: v.OverdraftRule, OverdraftLimit: read(v.OverdraftLimit) ?? "0", OveragePrice: decimal(v.OveragePrice) || null,
					RolloverRule: v.RolloverRule, RolloverLimit: read(v.RolloverLimit), RolloverClause: v.RolloverClause, LowBalance: read(v.LowBalance), ...(v.ValidFrom ? { ValidFrom: v.ValidFrom } : {}), ValidTo: v.ValidTo || null, Active: v.Active
				};
				return a ? request("PATCH", `${O}/ContractAccounts(${a.id})`, body, etag(a.etag)) : request("POST", `${O}/ContractAccounts`, { ...body, ContractID: k.id, Unit: v.Unit });
			}
		}));
	}
	onAccountMenu(event: Button$PressEvent) {
		const a = this.row<ContractAccount>(event.getSource()), write = this.may("contract.write"), bill = this.may("billing.run"), entries: [string, () => void][] = [];
		if (write) entries.push(["con.book", () => this.book(a)], ["con.reserve", () => void this.reserve(a)], ["con.account.edit", () => this.accountDialog(a)]);
		if (bill && a.active) entries.push(["con.topUp", () => this.topUp(a)]);
		if (bill) entries.push(["con.transfer", () => void this.transfer(a)]);
		if (bill && a.balance.startsWith("-")) entries.push(["con.settleOverdraft", () => void this.settleOverdraft(a)]);
		this.menu(event, entries);
	}
	/** Antrag; wirksam wird die Buchung erst mit der Freigabe */
	private book(a: ContractAccount) {
		const time = a.unit === "time";
		void this.after(openRecord(this, {
			title: `${this.text("con.book")}: ${a.name}`, saveText: this.text("con.book.request"), data: { type: "payment", amount: "", grossAmount: "", taxAmount: "", bookedOn: berlinDay(), documentLabel: "", note: "", money: !time },
			fields: [
				{ name: "type", label: "con.movement", type: "select", options: this.options("con.entry.", ["payment", "opening", "refund", "correction"]) }, { name: "amount", label: time ? "con.hours" : "con.net", type: "number", required: true },
				{ name: "grossAmount", label: "con.gross", type: "number", visible: "!!${r>/money}" }, { name: "taxAmount", label: "con.tax", type: "number", visible: "!!${r>/money}" }, { name: "bookedOn", label: "con.day", type: "date", required: true },
				{ name: "documentLabel", label: "con.document", required: true, hint: "con.documentHint" }, { name: "note", label: "con.note", type: "area", maxLength: 1000, hint: "con.bookHint" }
			],
			save: (v) => {
				this.require(v, "amount", "bookedOn", "documentLabel");
				return request("POST", `${R}/contract-accounts/${a.id}/bookings`, {
					type: v.type, amount: time ? toMinutes(v.amount) : decimal(v.amount), bookedOn: v.bookedOn, documentLabel: v.documentLabel, note: v.note, ...(v.grossAmount ? { grossAmount: decimal(v.grossAmount) } : {}), ...(v.taxAmount ? { taxAmount: decimal(v.taxAmount) } : {})
				});
			}
		}));
	}
	/** Guthaben in Rechnung stellen; gutgeschrieben wird mit der Zahlung */
	private topUp(a: ContractAccount) {
		const time = a.unit === "time", operationId = crypto.randomUUID();
		void this.after(openRecord(this, {
			title: `${this.text("con.topUp")}: ${a.name}`, saveText: this.text("con.topUp.pass"), data: { hint: this.text("con.topUp.hint"), amount: time ? "" : input(a.outstanding && !a.outstanding.startsWith("-") ? a.outstanding : ""), unitPrice: input(a.overagePrice), taxClass: "standard" },
			fields: [
				{ name: "hint", label: "con.topUp.flow", type: "strip" }, { name: "amount", label: time ? "con.hours" : "con.net", type: "number", required: true }, ...(time ? [{ name: "unitPrice", label: "con.topUp.price", type: "number" as const, required: true }] : []),
				{ name: "taxClass", label: "con.taxClass", type: "select", options: this.options("con.taxClass.", ["standard", "reduced", "exempt"]) }
			],
			save: (v) => { this.require(v, "amount", ...(time ? ["unitPrice"] : [])); return request("POST", `${R}/contract-accounts/${a.id}/top-ups`, { operationId, amount: decimal(v.amount), taxClass: v.taxClass, ...(time ? { unitPrice: decimal(v.unitPrice) } : {}) }); }
		}));
	}
	onOpenTopUp(event: Link$PressEvent) { this.router().navTo("finInvoice", { id: this.row<TopUp>(event.getSource()).invoiceId! }); }
	private async reserve(a: ContractAccount) {
		let orders = [NONE];
		const loaded = await this.run(async () => {
			const { value } = await read<List>(`${O}/ServiceOrders?$select=ID,Number,Title&$filter=${encodeURIComponent(`PartnerID eq ${this.data().head.PartnerID} and Status ne 'closed' and Status ne 'cancelled'`)}`);
			orders = value.map((o) => ({ key: o.ID as string, text: `${o.Number as string} ${o.Title as string}` }));
		});
		if (!loaded) return;
		if (!orders.length) { MessageBox.information(this.text("con.reserve.none")); return; }
		await this.after(openRecord(this, {
			title: `${this.text("con.reserve")}: ${a.name}`, data: { orderId: orders[0].key, amount: "" },
			fields: [{ name: "orderId", label: "con.order", type: "select", options: orders }, { name: "amount", label: a.unit === "time" ? "con.hours" : "con.net", type: "number", required: true, hint: "con.reserveHint" }],
			save: (v) => { this.require(v, "amount"); return request("POST", `${R}/contract-accounts/${a.id}/reservations`, { orderId: v.orderId, amount: a.unit === "time" ? toMinutes(v.amount) : decimal(v.amount) }); }
		}));
	}
	private async transfer(a: ContractAccount) {
		let targets = [NONE];
		const loaded = await this.run(async () => {
			const { value } = await read<List>(`${O}/ContractAccounts?$expand=Contract($select=Number)&$filter=${encodeURIComponent(`PartnerID eq ${this.data().head.PartnerID} and Unit eq '${a.unit}' and Active eq true and ID ne ${a.id}`)}`);
			targets = value.map((x) => ({ key: x.ID as string, text: `${(x.Contract as { Number: string }).Number} · ${x.Name as string}` }));
		});
		if (!loaded) return;
		if (!targets.length) { MessageBox.information(this.text("con.transfer.none")); return; }
		await this.after(openRecord(this, {
			title: `${this.text("con.transfer")}: ${a.name}`, data: { targetId: targets[0].key, amount: a.unit === "time" ? fromMinutes(a.free) : input(a.free), reason: "" },
			fields: [{ name: "targetId", label: "con.transfer.to", type: "select", options: targets }, { name: "amount", label: a.unit === "time" ? "con.hours" : "con.net", type: "number", required: true }, { name: "reason", label: "con.reason", type: "area", required: true }],
			save: (v) => { this.require(v, "amount", "reason"); return request("POST", `${R}/contract-accounts/${a.id}/transfer`, { targetId: v.targetId, amount: a.unit === "time" ? toMinutes(v.amount) : decimal(v.amount), reason: v.reason }); }
		}));
	}
	private async settleOverdraft(a: ContractAccount) { if (await this.confirm(this.text("con.settleOverdraftText", [this.cf.amount(a.balance.slice(1), a.unit)]), this.text("con.settleOverdraft"))) await this.change(() => request("POST", `${R}/contract-accounts/${a.id}/settle-overdraft`, {})); }
	async onApproveBooking(event: Button$PressEvent) {
		const q = this.row<Booking>(event.getSource());
		if (await this.confirm(this.text("con.approveText", [this.cf.entryType.call(this, q.type), this.cf.amount(q.amount, q.unit), q.documentLabel]), this.text("con.approve"))) await this.change(() => request("POST", `${R}/contract-bookings/${q.id}/decision`, { decision: "approve" }, etag(q.etag)));
	}
	onRejectBooking(event: Button$PressEvent) {
		const q = this.row<Booking>(event.getSource());
		void this.withReason("con.reject", (note) => request("POST", `${R}/contract-bookings/${q.id}/decision`, { decision: "reject", note }, etag(q.etag)), "con.reject").then((ok) => { if (ok) void this.load(); });
	}
	onReverseEntry(event: Button$PressEvent) {
		const e = this.row<Entry>(event.getSource(), "j");
		void this.withReason("con.reverse", (reason) => request("POST", `${R}/contract-entries/${e.ID}/reverse`, { reason }), "con.reverse").then((ok) => { if (ok) void this.load(); });
	}
	onOpenDocument(event: Link$PressEvent) { const e = this.row<Entry>(event.getSource(), "j"); if (e.DocumentID) this.router().navTo(e.DocumentType === "ticket" ? "ticket" : "order", { id: e.DocumentID }); }

	// ── Abrechnung und Leistungen ──
	onOpenRun(event: Link$PressEvent) { this.router().navTo("billingRun", { id: this.row<ContractLine>(event.getSource()).runId }); }
	onWithdrawLine(event: Button$PressEvent) {
		const l = this.row<ContractLine>(event.getSource());
		void this.withReason("con.line.withdraw", (reason) => request("POST", `${R}/billing-run-lines/${l.id}/withdraw`, { reason }), "con.line.withdraw").then((ok) => { if (ok) void this.load(); });
	}
	onOpenService(event: Link$PressEvent) { const s = this.row<{ orderId: string | null; ticketId: string | null }>(event.getSource()); if (s.orderId) this.router().navTo("order", { id: s.orderId }); else if (s.ticketId) this.router().navTo("ticket", { id: s.ticketId }); }
	onAddCoverage() { void this.coverageDialog(); }
	onEditCoverage(event: ListItemBase$PressEvent) { void this.coverageDialog(this.row<Coverage>(event.getSource())); }
	private async coverageDialog(rule?: Coverage) {
		const k = this.data(), accounts = k.accounts.map((a) => ({ key: a.id, text: a.name }));
		let activities = [NONE];
		if (!(await this.run(async () => { activities = [{ key: "", text: this.text("con.allActivities") }, ...await this.pickList("ActivityTypes")]; }))) return;
		await this.after(openRecord(this, {
			title: this.text(rule ? "con.coverage.edit" : "con.coverage.add"), data: { ActivityTypeID: rule?.ActivityTypeID ?? "", Mode: rule?.Mode ?? "included", AccountID: rule?.AccountID ?? accounts[0]?.key ?? "", ChargeSurcharges: rule?.ChargeSurcharges ?? false },
			fields: [
				{ name: "ActivityTypeID", label: "con.activity", type: "select", options: activities }, { name: "Mode", label: "con.coverage", type: "select", options: this.options("con.coverage.", ["included", ...(accounts.length ? ["quota"] : []), "excluded"]) },
				{ name: "AccountID", label: "con.account", type: "select", options: accounts, visible: "${r>/Mode} === 'quota'" }, { name: "ChargeSurcharges", label: "con.surcharges", type: "check", hint: "con.surchargesHint" }
			],
			save: (v) => {
				const body = { ActivityTypeID: v.ActivityTypeID || null, Mode: v.Mode, AccountID: v.Mode === "quota" ? v.AccountID : null, ChargeSurcharges: v.ChargeSurcharges };
				return rule ? request("PATCH", `${O}/ContractCoverages(${rule.ID})`, body, etag(rule["@odata.etag"])) : request("POST", `${O}/ContractCoverages`, { ...body, ContractID: k.id });
			},
			...(rule ? { remove: { text: this.text("delete"), action: () => request("DELETE", `${O}/ContractCoverages(${rule.ID})`, undefined, etag(rule["@odata.etag"])) } } : {})
		}));
	}
	async onAddDevice() {
		const k = this.data();
		let devices = [NONE];
		if (!(await this.run(async () => { devices = (await this.pickList("ConfigurationItems", "Name", `PartnerID eq ${k.head.PartnerID} and Present eq true`)).filter((d) => !k.head.Assets?.some((a) => a.CiID === d.key)); }))) return;
		if (!devices.length) { MessageBox.information(this.text("con.device.empty")); return; }
		await this.after(openRecord(this, { title: this.text("con.device.add"), data: { CiID: devices[0].key }, fields: [{ name: "CiID", label: "con.device", type: "select", options: devices }], save: (v) => request("POST", `${O}/ContractAssets`, { ContractID: k.id, CiID: v.CiID }) }));
	}
	onRemoveDevice(event: ListBase$DeleteEvent) {
		const a = event.getParameter("listItem")!.getBindingContext("c")!.getObject() as { ID: string; "@odata.etag"?: string };
		void this.change(() => request("DELETE", `${O}/ContractAssets(${a.ID})`, undefined, etag(a["@odata.etag"] ?? "*")));
	}
	onOpenDevice(event: ListItemBase$PressEvent) { this.router().navTo("asset", { id: this.row<{ CiID: string }>(event.getSource()).CiID }); }
	onOpenAllocation(event: ListItemBase$PressEvent) { this.router().navTo("costAllocation", { id: this.row<{ invoiceItemId: string }>(event.getSource()).invoiceItemId }); }
}
