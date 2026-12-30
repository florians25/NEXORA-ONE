import type Button from "sap/m/Button";
import type { Button$PressEvent } from "sap/m/Button";
import type Dialog from "sap/m/Dialog";
import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import Menu from "sap/m/Menu";
import MessageBox from "sap/m/MessageBox";
import MenuItem from "sap/m/MenuItem";
import type SelectDialog from "sap/m/SelectDialog";
import type { SelectDialog$ConfirmEvent } from "sap/m/SelectDialog";
import type Event from "sap/ui/base/Event";
import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import type Context from "sap/ui/model/Context";
import type ListBinding from "sap/ui/model/ListBinding";
import HashChanger from "sap/ui/core/routing/HashChanger";
import { ApiError, request } from "../service/Api";
import { sendAnyway } from "../service/undeliverable";
import AccountingBase from "./AccountingBase";
import { F, I, decimal, input, match, type List, type OpenItem } from "./FinanceBase";
import type VBox from "sap/m/VBox";
import type DynamicPage from "sap/f/DynamicPage";
import type Control from "sap/ui/core/Control";
import { addFlowSection, flowTexts, loadDocumentFlow } from "../service/documentFlow";
import { addDocumentSection, loadDocumentSection } from "../service/documents";
import { foldCard } from "../service/foldCard";
import { addRelated } from "../service/related";
import { pathSteps, shownTab } from "../service/shownTab";
import { calmActions } from "../service/tidyPages";
import type { Field, Option, Values } from "./RecordDialog";

interface Item {
	id: string; position: number; kind: string; name: string; description: string; quantity: string; unit: string; unitCode: string; unitPrice: string; discountPercent: string; serviceFrom: string | null; serviceTo: string | null;
	taxClass: string; supply: string; treatment: string | null; category: string; rate: string; taxNote: string; taxManual: boolean; taxReason: string;
}
interface Invoice {
	id: string; version: number; number: string | null; kind: string; status: "draft" | "issued" | "test"; issuedAt: string | null; issuedBy: string; partnerId: string; partnerName: string; title: string; date: string | null; dueOn: string; discountOn: string | null; orderReference: string; customerUser: string; customerCostCenter: string; buyerReference: string; format: string; shipToCountry: string | null;
	netDays: number; discountDays: number; termsDiscountPercent: string; discountPercent: string; paymentMethod: string; bankAccountId: string | null; mandateId: string | null; intro: string; closing: string; internalNote: string; correctsId: string | null; correctionReason: string;
	items: Item[]; notes: string[]; issues: { code: string; message: string }[]; taxModeMissing: boolean; taxMode: { day: string; validFrom: string; scheme: string; accounting: string } | null; totals: { gross: string }; openItem: { id: string; amount: string; open: string; dueOn: string } | null; hasXml: boolean; buyer: { email?: string };
	sources: Source[]; entries: { id: string }[]; ledger: boolean;
	related: { id: string; number: string | null; kind: string; status: string; gross: string; date: string | null }[];
	payments: { kind: string; paidOn: string; reference: string; amount: string; discount: string; writeOff: string; note: string }[]; mails: { recipient: string; status: string; detail: string; bounce: string; bounceCode: string; createdAt: string }[];
}
interface Source { type: string; id: string; label: string; route: string | null; name?: string }
interface PickRow { id: string; title: string; text: string; info: string }
const UNITS = ["HUR", "C62", "LS", "DAY", "MON", "MTR", "KGM"];
const TREATMENTS = ["standard", "reduced", "small_business", "reverse_charge_domestic", "eu_service", "eu_supply", "third_country_service", "export", "exempt", "not_taxable"];

/**
 * @namespace nexora.web.controller
 */
export default class FinInvoice extends AccountingBase {
	private id = "";
	private picked: ((ids: string[]) => Promise<unknown>) | undefined;

	onInit() {
		this.setJson("v", { state: "", items: [], issues: [], checks: [], totals: { discount: "0.00", groups: [] } });
		this.setJson("t", {});
		this.setJson("p", { rows: [] });
		const sections = (async () => { await addDocumentSection(this); await addFlowSection(this); })();
		addRelated(this, 0);
		for (const id of ["addressCard", "paperCard", "termsCard", "textsCard"]) foldCard(this, `invoice-${id}`, this.byId(id) as VBox, true);
		this.onRoute("finInvoice", (args) => {
			this.id = args.id;
			void sections.then(() => this.load());
		});
	}
	protected reload() { void this.load(); }
	private inv() { return this.json("v").getData() as Invoice; }
	private async load() {
		try {
			const inv = await request<Invoice>("GET", `${I}/${this.id}`);
			this.show(inv);
			void loadDocumentSection(this, "invoice", inv.id, () => inv.partnerId);
		}
		catch (e) { if ((e as ApiError).status === 404 || (e as ApiError).status === 400) this.json("v").setProperty("/state", "missing"); else this.showError(e); }
	}
	private cancelled(inv: Invoice) { return inv.related.some((r) => r.kind === "cancellation" && r.status === "issued") && inv.kind !== "cancellation"; }
	/** Entwurf, festgeschrieben, versendet, bezahlt, mit Buchführung auch gebucht; Testbelege und Korrekturen haben keinen eigenen Weg */
	private steps(inv: Invoice) {
		if (inv.status === "test" || inv.correctsId) return [];
		const sent = this.sent(inv), paid = inv.openItem?.open === "0.00";
		if (this.cancelled(inv)) return pathSteps(this, "mc.step.", ["draft", "issued", "cancelled"], 2, [], "ended");
		// Gebucht wird beim Festschreiben und bei jeder Zahlung; vollständig ist es mit dem Ausgleich
		const names = ["draft", "issued", "sent", "paid", ...(inv.ledger && (inv.status === "draft" || inv.entries.length) ? ["posted"] : [])];
		return pathSteps(this, "mc.step.", names, inv.status === "draft" ? 0 : paid ? names.length - 1 : sent ? 2 : 1, sent ? [] : ["sent"], paid ? "done" : "current");
	}
	/** Wirklich hinausgegangen: nur aufgezeichnete, fehlgeschlagene und zurückgekommene E-Mails zählen nicht */
	private sent(inv: Invoice) { return inv.mails.some((m) => ["queued", "sending", "sent"].includes(m.status) && (!m.bounce || m.bounce === "delayed")); }
	/** Stand in einem Wort, so wie man ihn am Telefon nennen würde */
	private stand(inv: Invoice, late: boolean): [string, string] {
		const item = inv.openItem;
		if (inv.status !== "issued") return [`fin.status.${inv.status}`, inv.status === "test" ? "Warning" : "Information"];
		if (this.cancelled(inv)) return ["mc.step.cancelled", "Error"];
		if (!item || inv.correctsId) return ["fin.status.issued", "Success"];
		if (item.open === "0.00") return ["fin.state.paid", "Success"];
		return late ? ["fin.state.overdue", "Error"] : [item.open === item.amount ? "fin.state.open" : "fin.state.partial", "Information"];
	}
	private show(inv: Invoice) {
		const t = (key: string, args?: string[]) => this.text(key, args), kind = t(`fin.kind.${inv.kind}`), draft = inv.status === "draft" && this.may("invoice.write");
		const open = inv.openItem?.open, late = !!open && open !== "0.00" && inv.openItem!.dueOn < this.today();
		const [stateKey, stateColor] = this.stand(inv, late), owed = !!open && open !== "0.00", tried = inv.mails.some((m) => ["recorded", "suppressed"].includes(m.status));
		const sources = inv.sources.map((s) => ({ ...s, name: this.sourceName(s) }));
		this.json("v").setData({
			...inv, stateText: t(stateKey), stateColor, sent: this.sent(inv), next: !owed ? "" : open!.startsWith("-") || late || open !== inv.openItem!.amount || this.sent(inv) || tried ? "pay" : "send",
			sources, sourceText: sources.length > 1 ? t("fin.sources", [sources[0].name, String(sources.length - 1)]) : sources[0]?.name ?? "", sourceOpen: sources.some((s) => s.route), titleShown: !!inv.title && !inv.sources.some((s) => s.label === inv.title),
			...this.taxGap(inv, draft),
			state: "ready", tab: shownTab(this, "v", inv.id), steps: this.steps(inv), heading: inv.number ? `${kind} ${inv.number}` : `${kind} (${t("fin.status.draft")})`, draft, mayIssue: draft && !inv.taxModeMissing && this.may("invoice.issue"), late, mayDun: late && !open.startsWith("-") && this.may("finance.read"),
			mayPay: !!open && open !== "0.00" && this.may("finance.write"), mayCorrect: inv.status === "issued" && !inv.correctsId && this.may("invoice.issue"),
			kindText: kind, issuedText: inv.issuedAt ? [inv.issuedBy, this.ff.dateTime(inv.issuedAt)].filter(Boolean).join(", ") : "–", serviceText: this.serviceText(inv),
			formatText: t(`fin.format.${inv.format}`), methodText: t(`fin.method.${inv.paymentMethod}`), discountText: inv.discountDays ? t("fin.cashDiscountText", [this.ff.percent(inv.termsDiscountPercent), String(inv.discountDays)]) : "–", noteRows: inv.notes.map((text) => ({ text })),
			items: inv.items.map((x) => ({ ...x, info: [x.kind !== "deduction" && this.ff.period(x.serviceFrom, x.serviceTo), x.discountPercent !== "0.00" && `${t("fin.discountLine")} ${this.ff.percent(x.discountPercent)}`, x.description.split("\n")[0]].filter(Boolean).join(" · ") })),
			paymentRows: inv.payments.map((p) => ({ title: `${t(`fin.payment.${p.kind}`)}, ${this.ff.day(p.paidOn)}`, info: this.ff.money(p.amount), text: [p.reference, p.discount !== "0.00" && `${t("fin.discountTaken")} ${this.ff.money(p.discount)}`, p.writeOff !== "0.00" && `${t("fin.writeOff")} ${this.ff.money(p.writeOff)}`, p.note].filter(Boolean).join(" · ") })),
			mailRows: inv.mails.map((m) => ({ title: m.recipient, text: `${this.ff.dateTime(m.createdAt)} · ${t(`fin.mail.${m.status}`)}${m.detail ? ` · ${m.detail}` : ""}`, info: m.bounce ? `${t(`mbx.bounce.${m.bounce}`)}${m.bounceCode ? ` (${m.bounceCode})` : ""}` : "", infoState: m.bounce === "delayed" ? "Warning" : "Error" }))
		});
		calmActions((this.byId("page") as DynamicPage).getTitle().getActions() as Control[]);
		void this.run(() => loadDocumentFlow(this, "invoice", inv.id, Object.fromEntries(inv.items.map((x) => [x.id, x.name]))));
	}
	/** Leistungszeitraum über alle Positionen */
	private serviceText(inv: Invoice) {
		const days = inv.items.flatMap((x) => [x.serviceFrom, x.serviceTo]).filter((x): x is string => !!x).sort();
		return days.length ? this.ff.period(days[0], days[days.length - 1]) : "–";
	}
	/** Jede Änderung liefert den neu gerechneten Beleg zurück; bei einem Konflikt wird der Stand neu geladen. */
	private async change(method: string, path: string, body?: object) { this.show(await request<Invoice>(method, `${I}/${this.id}${path}`, body, match(this.inv()))); }
	private async act(action: () => Promise<unknown>): Promise<boolean> {
		return this.run(async () => {
			try { await action(); } catch (e) { if ((e as ApiError).status === 412) await this.load(); throw e; }
		});
	}

	private sourceName(s: Source) { const { typeText } = flowTexts(this, { type: s.type, variant: null, status: "" }); return !s.label ? typeText : s.label.startsWith(typeText) ? s.label : `${typeText} ${s.label}`; }
	/** Ein Vorgang öffnet sich direkt, mehrere stehen zur Auswahl */
	onSource(event: { getSource(): Control }) {
		const open = (s: Source) => HashChanger.getInstance().setHash(s.route!), list = (this.json("v").getProperty("/sources") as Source[]).filter((s) => s.route);
		if (list.length === 1) { open(list[0]); return; }
		const source = event.getSource(), menu = new Menu({ items: list.map((s) => new MenuItem({ text: s.name, press: () => open(s) })), closed: () => setTimeout(() => menu.destroy()) });
		source.addDependent(menu);
		menu.openBy(source);
	}
	onEntry(event: { getSource(): Control }) { void this.showEntry(this.row<{ id: string }>(event, "v").id); }
	onRemind() { this.router().navTo("finDunning", {}); }
	onList() { this.router().navTo("finInvoices"); }
	onPartner() { this.router().navTo("partner", { id: this.inv().partnerId }); }
	onPdf() { this.view(`${I}/${this.id}/pdf`); }
	onXml() { void this.openFile(`${I}/${this.id}/xml`); }

	// ── Kopf ──
	private edit(title: string, fields: Field[], names: string[], convert: (v: Values) => Values, more: Values = {}, numbers: string[] = []) {
		const inv = this.inv() as unknown as Values, old = { ...Object.fromEntries(names.map((n) => [n, numbers.includes(n) ? input(inv[n] as string) : inv[n] ?? ""])), ...more };
		void this.ask({ title, fields, data: old, numbers, save: (v) => this.change("PATCH", "", convert(Object.fromEntries(names.map((n) => [n, v[n]])))) });
	}
	onEditHead() {
		const { correctsId } = this.inv(), nothing = (v: unknown) => (v === "" ? null : v);
		this.edit(this.text("fin.editHead"), [
			{ name: "title", group: "mc.g.document", label: "fin.subject" }, ...(correctsId ? [{ name: "correctionReason", label: "fin.reason", type: "area" as const, required: true }] : [{ name: "kind", label: "fin.kind", type: "select" as const, options: this.options("fin.kind.", ["invoice", "advance", "partial", "final"]) }]),
			{ name: "date", label: "fin.date", type: "date", hint: "fin.dateHint" }, { name: "orderReference", group: "mc.g.references", label: "fin.orderReference", maxLength: 100 }, { name: "customerUser", label: "rep.customerUser", maxLength: 100 }, { name: "customerCostCenter", label: "rep.customerCostCenter", maxLength: 100 }, { name: "buyerReference", label: "fin.buyerReference", maxLength: 100, hint: "fin.buyerReferenceHint" },
			{ name: "format", group: "mc.g.dispatch", label: "fin.format", type: "select", options: this.options("fin.format.", ["zugferd", "xrechnung", "xrechnung_ubl", "pdf"]) }, { name: "shipToCountry", label: "fin.shipToCountry", maxLength: 2, hint: "fin.shipToHint" }
		], ["title", correctsId ? "correctionReason" : "kind", "date", "orderReference", "customerUser", "customerCostCenter", "buyerReference", "format", "shipToCountry"], (v) => ({ ...v, date: nothing(v.date), shipToCountry: nothing(String(v.shipToCountry).toUpperCase()) }));
	}
	onEditTerms() {
		void (async () => {
			const inv = this.inv(), none = { key: "", text: this.text("fin.standard") };
			let accounts: Option[] = [], mandates: Option[] = [];
			if (this.may("finance.read") && !(await this.run(async () => {
				accounts = await this.bankAccounts();
				mandates = (await request<{ mandates: { id: string; reference: string; scheme: string; status: string }[] }>("GET", `${F}/partners/${inv.partnerId}`)).mandates.filter((m) => m.status === "active").map((m) => ({ key: m.id, text: `${m.reference} (${m.scheme})` }));
			}))) return;
			this.edit(this.text("fin.editTerms"), [
				{ name: "netDays", group: "mc.g.due", label: "fin.netDays", type: "number", required: true }, { name: "discountDays", label: "fin.discountDays", type: "number" }, { name: "termsDiscountPercent", label: "fin.cashDiscountPercent", type: "number" }, { name: "discountPercent", label: "fin.discountPercent", type: "number" },
				{ name: "paymentMethod", group: "mc.g.payment", label: "fin.paymentMethod", type: "select", options: this.options("fin.method.", ["transfer", "direct_debit", "card", ...(inv.paymentMethod === "cash" ? ["cash"] : [])]) }, { name: "bankAccountId", label: "fin.bankAccount", type: "select", options: [none, ...accounts] },
				{ name: "mandateId", label: "fin.mandate", type: "select", options: [none, ...mandates], visible: "${r>/paymentMethod} === 'direct_debit'" }
			], ["netDays", "discountDays", "termsDiscountPercent", "discountPercent", "paymentMethod", "bankAccountId", "mandateId"], (v) => ({
				...v, netDays: this.days(v.netDays, "netDays"), discountDays: this.days(v.discountDays || "0", "discountDays"), termsDiscountPercent: v.termsDiscountPercent || "0", discountPercent: v.discountPercent || "0", bankAccountId: v.bankAccountId || null, mandateId: v.paymentMethod === "direct_debit" && v.mandateId ? v.mandateId : null
			}), {}, ["termsDiscountPercent", "discountPercent"]);
		})();
	}
	private days(value: unknown, target: string) {
		if (!/^\d{1,3}$/.test(String(value))) throw new ApiError(422, "VALIDATION", this.text("fin.number"), [{ code: "INVALID_VALUE", message: this.text("fin.number"), target }]);
		return Number(value);
	}
	onEditTexts() {
		this.edit(this.text("fin.editTexts"), [{ name: "intro", label: "fin.intro", type: "area", maxLength: 4000 }, { name: "closing", label: "fin.closing", type: "area", maxLength: 4000 }, { name: "internalNote", label: "fin.internalNote", type: "area", maxLength: 4000 }], ["intro", "closing", "internalNote"], (v) => v);
	}

	// ── Positionen ──
	private item(event: { getSource(): unknown }) { return this.row<Item>(event, "v"); }
	private itemDialog(item?: Item) {
		const units = UNITS.map((u) => ({ key: `${this.text(`fin.unit.${u}`)}|${u}`, text: this.text(`fin.unit.${u}`) })), own = item && `${item.unit}|${item.unitCode}`;
		if (own && !units.some((u) => u.key === own)) units.unshift({ key: own, text: item.unit });
		const names = ["name", "description", "quantity", "unit", "unitPrice", "discountPercent", "serviceFrom", "serviceTo", "taxClass", "supply"], numbers = ["quantity", "unitPrice", "discountPercent"];
		const old: Values = item ? { ...Object.fromEntries(names.map((n) => [n, numbers.includes(n) ? input((item as unknown as Values)[n] as string) || "0" : (item as unknown as Values)[n] ?? ""])), unit: own } : { name: "", description: "", quantity: "1", unit: units[0].key, unitPrice: "", discountPercent: "0", serviceFrom: this.today(), serviceTo: this.today(), taxClass: "standard", supply: "service" };
		void this.ask({
			title: this.text(item ? "fin.editItem" : "fin.addItem"), data: old, numbers,
			fields: [
				{ name: "name", group: "mc.g.service", label: "fin.service", required: true }, { name: "description", label: "fin.description", type: "area", maxLength: 4000 }, { name: "quantity", group: "mc.g.price", label: "fin.quantity", type: "number", required: true }, { name: "unit", label: "fin.unit", type: "select", options: units },
				{ name: "unitPrice", label: "fin.unitPriceNet", type: "number", required: true }, { name: "discountPercent", label: "fin.discountPercent", type: "number" }, { name: "serviceFrom", group: "mc.g.timeTax", label: "fin.serviceFrom", type: "date" }, { name: "serviceTo", label: "fin.serviceTo", type: "date" },
				{ name: "taxClass", label: "fin.taxClass", type: "select", options: this.options("fin.class.", ["standard", "reduced", "exempt"]) }, { name: "supply", label: "fin.supply", type: "select", options: this.options("fin.supply.", ["service", "electronic", "onsite", "construction", "goods", "goods_13b"]) }
			],
			save: async (v) => {
				// Nur Geändertes senden: Leistungsart und Tag verwerfen sonst eine fachliche Steuerentscheidung
				const changed = names.filter((n) => !item || (numbers.includes(n) ? v[n] !== decimal(old[n]) : v[n] !== old[n]));
				const body: Values = Object.fromEntries(changed.filter((n) => n !== "unit").map((n) => [n, n.startsWith("service") ? v[n] || null : n === "discountPercent" ? v[n] || "0" : v[n]]));
				if (changed.includes("unit")) [body.unit, body.unitCode] = String(v.unit).split("|");
				if (Object.keys(body).length) await this.change(item ? "PATCH" : "POST", item ? `/items/${item.id}` : "/items", body);
			}
		});
	}
	onAddItem() { this.itemDialog(); }
	private editable(item: Item) { return (this.json("v").getProperty("/draft") as boolean) && item.kind !== "deduction"; }
	/** Im Entwurf lässt sich die Position bearbeiten, sonst zeigt sie ihre steuerliche Einordnung. */
	onItemDetail(event: ListItemBase$PressEvent) {
		const item = this.item(event);
		if (this.editable(item)) this.itemDialog(item); else this.showTax(item);
	}
	onItemMenu(event: Button$PressEvent) {
		const source: Button = event.getSource(), item = this.item(event), draft = this.json("v").getProperty("/draft") as boolean, free = this.editable(item), last = this.inv().items.filter((x) => x.kind !== "deduction").length;
		const entry = (key: string, icon: string, press: () => void, enabled = true) => new MenuItem({ text: this.text(key), icon: `sap-icon://${icon}`, enabled, press });
		const move = (by: number) => void this.act(() => this.change("PATCH", `/items/${item.id}`, { position: item.position + by }));
		const menu = new Menu({
			items: [
				...(free ? [entry("edit", "edit", () => this.itemDialog(item))] : []), entry("fin.taxDetails", "sys-help-2", () => this.showTax(item)),
				...(free ? [entry("fin.moveUp", "navigation-up-arrow", () => move(-1), item.position > 1), entry("sal.moveDown", "navigation-down-arrow", () => move(1), item.position < last)] : []),
				...(draft ? [entry("fin.removeItem", "delete", () => void this.act(() => this.change("DELETE", `/items/${item.id}`)))] : [])
			],
			closed: () => setTimeout(() => menu.destroy())
		});
		source.addDependent(menu);
		menu.openBy(source);
	}

	private async pick(title: string, empty: string, rows: PickRow[], done: (ids: string[]) => Promise<unknown>) {
		this.picked = done;
		this.json("p").setData({ title, empty, rows });
		const dialog = (await this.openDialog("FinPick")) as unknown as SelectDialog;
		(dialog.getBinding("items") as ListBinding).filter([]);
	}
	onPickSearch(event: Event<{ value?: string }, SelectDialog>) {
		const value = event.getParameter("value");
		(event.getSource().getBinding("items") as ListBinding).filter(value ? [new Filter({ and: false, filters: ["title", "text"].map((path) => new Filter(path, FilterOperator.Contains, value)) })] : []);
	}
	onPicked(event: SelectDialog$ConfirmEvent) {
		const ids = (event.getParameter("selectedContexts") ?? []).map((c) => ((c as Context).getObject() as PickRow).id);
		if (ids.length) void this.act(() => this.picked!(ids));
	}
	onAddBillables() {
		void this.run(async () => {
			const { value } = await request<List<{ partnerId: string; referenceLabel: string; items: { id: string; name: string; netAmount: string; status: string; serviceFrom: string; serviceTo: string }[] }>>("GET", `${F}/billables`);
			const rows = value.filter((g) => g.partnerId === this.inv().partnerId).flatMap((g) => g.items.filter((i) => i.status === "open").map((i) => ({ id: i.id, title: i.name, text: [g.referenceLabel, this.ff.period(i.serviceFrom, i.serviceTo)].filter(Boolean).join(" · "), info: this.ff.money(i.netAmount) })));
			await this.pick(this.text("fin.fromBillables"), this.text("fin.noBillables"), rows, (ids) => this.change("POST", "/billables", { ids }));
		});
	}
	onDeduct() {
		void this.run(async () => {
			const { value } = await request<List<{ id: string; number: string; date: string; gross: string; open: string; referenceLabel: string }>>("GET", `${I}/${this.id}/advances`);
			const rows = value.map((a) => ({ id: a.id, title: a.number, text: [this.ff.day(a.date), a.referenceLabel, `${this.text("fin.openAmount")} ${this.ff.money(a.open)}`].filter(Boolean).join(" · "), info: this.ff.money(a.gross) }));
			await this.pick(this.text("fin.deduct"), this.text("fin.noAdvances"), rows, (advanceIds) => this.change("POST", "/deductions", { advanceIds }));
		});
	}

	// ── Steuer ──
	/** Sagt, warum die Steuer offen ist, und bietet den passenden Schritt an: Steuermodus festlegen oder Steuerfall wählen */
	private taxGap(inv: Invoice, draft: boolean) {
		const open = inv.items.filter((x) => !x.treatment), cases = open.filter((x) => x.taxReason !== "SCHEME_MISSING");
		return {
			// Der eigene Hinweis nennt Grund und Lösung; die allgemeine Meldung stünde nur doppelt da
			issues: open.length ? inv.issues.filter((x) => x.code !== "INVOICE_TAX_OPEN") : inv.issues,
			taxModeText: inv.taxMode ? this.text("fin.taxModeMissing", [this.ff.day(inv.taxMode.day)]) : "", maySetMode: draft && !!inv.taxMode && this.may("finance.write"),
			taxCaseText: cases.length ? this.text("fin.taxCaseOpen", [cases.map((x) => String(x.position)).join(", "), this.ff.review.call(this, cases[0].taxReason)]) : "", mayDecideTax: draft && !!cases.length && this.may("invoice.issue") && !inv.correctsId
		};
	}
	onTaxOpen(event: { getSource(): Control }) { const item = this.item(event as never); if (item.treatment || this.inv().status !== "draft") this.showTax(item); else if (item.taxReason === "SCHEME_MISSING") this.onTaxMode(); else this.showTax(item); }
	onTaxCase() { const item = this.inv().items.find((x) => !x.treatment && x.taxReason !== "SCHEME_MISSING"); if (item) this.decide(item); }
	private showTax(item: Item) {
		const inv = this.inv();
		this.json("t").setData({ ...item, supplyText: `${this.text(`fin.supply.${item.supply}`)}, ${this.text(`fin.class.${item.taxClass}`)}`, mayDecide: inv.status === "draft" && !inv.correctsId && item.kind !== "deduction" && this.may("invoice.issue") });
		void this.openDialog("FinTax");
	}
	private taxDialog() { return this.byId("taxDialog") as Dialog; }
	onDecideTax() {
		const item = this.json("t").getData() as Item;
		this.taxDialog().close();
		this.decide(item);
	}
	/** Gleiche offene Fälle derselben Rechnung lassen sich zusammen entscheiden */
	private decide(item: Item) {
		const same = item.treatment ? [] : this.inv().items.filter((x) => x.id !== item.id && !x.treatment && x.taxReason === item.taxReason), why = item.treatment ? "" : this.ff.review.call(this, item.taxReason);
		void this.ask({
			title: this.text("fin.decide"), data: { hint: [why, this.text("fin.decideHint")].filter(Boolean).join(" "), all: true, treatment: item.treatment ?? "standard", rate: input(item.rate) || "0", note: item.taxNote, reason: item.taxManual ? item.taxReason : "" }, numbers: ["rate"],
			fields: [
				{ name: "hint", label: "fin.important", type: "strip" }, { name: "treatment", label: "fin.taxTreatment", type: "select", options: this.options("fin.tax.", TREATMENTS) }, { name: "rate", label: "fin.taxRate", type: "number", visible: "${r>/treatment} === 'standard' || ${r>/treatment} === 'reduced'" },
				{ name: "note", label: "fin.taxNote", type: "area", maxLength: 500, hint: "fin.taxNoteHint", visible: "${r>/treatment} !== 'standard' && ${r>/treatment} !== 'reduced'" }, { name: "reason", label: "fin.decisionReason", type: "area", required: true, hint: "fin.decisionReasonHint" },
				...(same.length ? [{ name: "all", label: "fin.decideAll", type: "check" as const }] : [])
			],
			save: async (v) => { for (const x of [item, ...(v.all ? same : [])]) await this.change("PUT", `/items/${x.id}/tax-decision`, { treatment: v.treatment, reason: v.reason, ...(v.treatment === "standard" || v.treatment === "reduced" ? { rate: v.rate } : v.note ? { note: v.note } : {}) }); }
		});
	}
	onWithdrawTax() { const { id } = this.json("t").getData() as Item; this.taxDialog().close(); void this.act(() => this.change("DELETE", `/items/${id}/tax-decision`)); }

	// ── Abschluss ──
	async onIssue() {
		const inv = this.inv();
		if (!(await this.confirm(this.text("fin.issueConfirm", [this.ff.money(inv.totals.gross), inv.partnerName]), this.text("fin.issue")))) return;
		if (await this.act(() => this.change("POST", "/issue"))) this.toast("fin.issuedToast");
	}
	/** Ein Schritt: festschreiben, dann senden. Scheitert nur der Versand, ist die Rechnung trotzdem gültig und lässt sich erneut senden. */
	onIssueSend() {
		const inv = this.inv();
		let result = { status: "", recipient: "" }, failed: Error | undefined;
		void this.ask({
			title: this.text("fin.issueSend"), saveText: this.text("fin.issueSend"), data: { hint: this.text("fin.issueSendConfirm", [this.ff.money(inv.totals.gross), inv.partnerName]), recipient: inv.buyer.email ?? "" },
			fields: [{ name: "hint", label: "fin.important", type: "strip" }, { name: "recipient", label: "fin.recipient", required: true, maxLength: 254 }],
			save: async (v) => {
				const recipient = (v.recipient as string).trim();
				// Vor dem Festschreiben prüfen: danach gibt es kein Zurück
				if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) throw new ApiError(422, "VALIDATION", this.text("fin.emailInvalid"), [{ code: "INVALID_EMAIL", message: this.text("fin.emailInvalid"), target: "recipient" }]);
				await this.change("POST", "/issue");
				try { result = await sendAnyway(this, (confirm) => request<typeof result>("POST", `${I}/${inv.id}/send`, { recipient, ...confirm })); } catch (e) { failed = e as Error; }
			}
		}).then((ok) => {
			void this.load();
			if (!ok) return;
			if (failed) MessageBox.warning(this.text("fin.issuedNotSent", [failed.message]));
			else this.toast(result.status === "recorded" ? "fin.issuedRecorded" : "fin.issuedSent");
		});
	}
	onTestDocument() {
		void this.act(async () => {
			const { id } = await request<{ id: string }>("POST", `${I}/${this.id}/test-document`, undefined, match(this.inv()));
			this.router().navTo("finInvoice", { id });
		});
	}
	async onDiscard() {
		if (!(await this.confirm(this.text("fin.discardConfirm"), this.text("fin.discard")))) return;
		if (await this.act(() => request("DELETE", `${I}/${this.id}`, undefined, match(this.inv())))) this.onList();
	}
	private followUp(title: string, path: string, label?: string) {
		const inv = this.inv();
		let id = "";
		void this.reason(title, async (reason) => { ({ id } = await request<{ id: string }>("POST", `${I}/${inv.id}/${path}`, { reason }, match(inv))); }, label).then((ok) => { if (ok) this.router().navTo("finInvoice", { id }); });
	}
	onCorrect() { this.followUp(this.text("fin.correct"), "correction"); }
	onCancelInvoice() { this.followUp(this.text("fin.cancelInvoice"), "cancel", "fin.cancelReason"); }
	onSend() {
		const inv = this.inv();
		let result = { status: "", recipient: "" };
		void this.ask({
			title: this.text("fin.send"), saveText: this.text("fin.send"), data: { hint: this.text("fin.sendHint"), recipient: inv.buyer.email ?? "" }, fields: [{ name: "hint", label: "fin.important", type: "strip", hint: "info" }, { name: "recipient", label: "fin.recipient", required: true, maxLength: 254 }],
			save: async (v) => { result = await sendAnyway(this, (confirm) => request<typeof result>("POST", `${I}/${inv.id}/send`, { ...(v.recipient ? { recipient: v.recipient } : {}), ...confirm })); }
		}).then((ok) => { if (ok) { this.toast(result.status === "recorded" ? "fin.mailRecorded" : "fin.mailQueued"); void this.load(); } });
	}
	onPay() {
		const inv = this.inv();
		void (async () => {
			let accounts: Option[] = [];
			if (!(await this.run(async () => { accounts = await this.bankAccounts(); }))) return;
			const item = { id: inv.openItem!.id, side: "receivable", number: inv.number, partnerId: inv.partnerId, open: inv.openItem!.open } as OpenItem;
			if (await this.recordPayment(item, accounts)) {
				await this.load();
				// Zahlung und Buchung stehen im selben Reiter
				this.json("v").setProperty("/tab", "payments");
				this.toast(this.inv().openItem?.open === "0.00" ? "fin.paidToast" : "fin.partPaidToast");
			}
		})();
	}
	/** Abgezogene Abschlagsrechnung öffnen */
	onChain(event: ListItemBase$PressEvent) { const { number } = this.row<{ number: string }>(event, "v"), id = this.inv().related.find((r) => r.number === number)?.id; if (id) this.router().navTo("finInvoice", { id }); }
	/** Der Steuermodus lässt sich gleich hier festlegen; danach rechnet der Server alle Entwürfe neu */
	onTaxMode() {
		const mode = this.inv().taxMode;
		if (!mode) return;
		if (!this.may("finance.write")) { this.router().navTo("finSettings", {}); return; }
		void this.ask({
			title: this.text("fin.taxModeAdd"), data: { hint: this.text("fin.taxModeHint", [this.ff.day(mode.day)]), validFrom: mode.validFrom, scheme: mode.scheme, accounting: mode.accounting },
			fields: [{ name: "hint", label: "fin.important", type: "strip" }, { name: "scheme", label: "fin.taxScheme", type: "select", options: this.options("fin.scheme.", ["regular", "small_business"]) }, { name: "accounting", label: "fin.accountingMode", type: "select", options: this.options("fin.accounting.", ["accrual", "cash"]) }, { name: "validFrom", label: "fin.validFrom", type: "date", required: true }],
			save: (v) => request("POST", `${F}/tax-periods`, { validFrom: v.validFrom, scheme: v.scheme, accounting: v.accounting })
		}).then((ok) => { if (ok) { this.toast(); void this.load(); } });
	}
}
