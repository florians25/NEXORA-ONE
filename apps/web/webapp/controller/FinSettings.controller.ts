import type { CheckBox$SelectEvent } from "sap/m/CheckBox";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import { ApiError, request } from "../service/Api";
import FinanceBase, { F, input, match, type Versioned } from "./FinanceBase";
import type { Field, Values } from "./RecordDialog";

interface SettingsView {
	settings: Values & { version: number; defaultFormat: string; dunningInterest: boolean }; currentPeriod: { scheme: string; accounting: string } | null; releases: { revokedAt: string | null }[]; treatments: string[];
	rules: { interest: { consumer: string; business: string; source: string } }; accounts: { type: string }[]; tools: Record<string, string> | null;
}
const TABS = ["release", "invoice", "dunning", "ledger", "rules"];

/**
 * @namespace nexora.web.controller
 */
export default class FinSettings extends FinanceBase {
	onInit() {
		this.setJson("s", { tab: "release", loading: true, settings: {}, periods: [], releases: [], bankAccounts: [], dunningLevels: [], baseRates: [], accounts: [], rules: { list: [] } });
		this.onRoute("finSettings", (_a, q) => { this.json("s").setProperty("/tab", TABS.includes(q.tab) ? q.tab : "release"); void this.load(); });
	}
	onTab() { const tab = this.json("s").getProperty("/tab") as string; this.router().navTo("finSettings", tab === "release" ? {} : { "?query": { tab } }, true); }
	private data() { return this.json("s").getData() as SettingsView; }
	private async load() {
		await this.run(async () => {
			const s = await request<SettingsView>("GET", `${F}/settings`), i = s.rules.interest;
			this.patch(this.json("s"), {
				...s, release: s.releases.find((r) => !r.revokedAt) ?? null, owner: this.may("tenant.write"), formatText: this.text(`fin.format.${s.settings.defaultFormat}`), interestText: this.text("fin.interestRule", [i.consumer, i.business, i.source]),
				accounts: s.accounts.map((a) => ({ ...a, typeText: this.text(`fin.account.${a.type}`) })), toolsText: s.tools ? this.text("fin.toolsActive", [s.tools.validator, s.tools.configuration, s.tools.verapdf]) : this.text("fin.toolsNone")
			});
		});
		this.json("s").setProperty("/loading", false);
	}
	private after(saved: Promise<boolean>) { void saved.then((ok) => { if (ok) this.toast(); void this.load(); }); }
	private save(body: object) { return request("PATCH", `${F}/settings`, body, match(this.data().settings)); }

	// ── Freigabe und Steuermodus ──
	onRelease() {
		const { currentPeriod: period, treatments } = this.data();
		if (!period) { this.toast("fin.periodFirst"); return; }
		this.after(this.ask({
			title: this.text("fin.enterRelease"), saveText: this.text("fin.enterRelease"),
			data: { hint: this.text("fin.releaseHint", [this.text(`fin.scheme.${period.scheme}`), this.text(`fin.accounting.${period.accounting}`)]), advisorName: "", approvedOn: this.today(), scope: "", treatments: [], confirmed: false },
			fields: [
				{ name: "hint", label: "fin.important", type: "strip" }, { name: "advisorName", label: "fin.advisor", required: true }, { name: "approvedOn", label: "fin.approvedOn", type: "date", required: true }, { name: "scope", label: "fin.scope", type: "area", required: true, maxLength: 4000, hint: "fin.scopeHint" },
				{ name: "treatments", label: "fin.approvedTreatments", type: "multi", options: this.options("fin.tax.", treatments) }, { name: "confirmed", label: "fin.confirmation", type: "check", hint: "fin.confirmText" }
			],
			save: (v) => {
				const missing = (v.treatments as string[]).length ? (v.confirmed ? undefined : "confirmed") : "treatments";
				if (missing) throw new ApiError(422, "VALIDATION", this.text(`fin.missing.${missing}`));
				return request("POST", `${F}/release`, { advisorName: v.advisorName, approvedOn: v.approvedOn, scope: v.scope, scheme: period.scheme, accounting: period.accounting, treatments: v.treatments, confirmed: true });
			}
		}));
	}
	onRevoke() { this.after(this.reason(this.text("fin.revokeRelease"), (reason) => request("POST", `${F}/release/revoke`, { reason }))); }
	onAddPeriod() {
		this.after(this.ask({
			title: this.text("fin.addTaxPeriod"), data: { validFrom: this.today(), scheme: "regular", accounting: "accrual", note: "" },
			fields: [{ name: "validFrom", label: "fin.validFrom", type: "date", required: true }, { name: "scheme", label: "fin.taxScheme", type: "select", options: this.options("fin.scheme.", ["regular", "small_business"]) }, { name: "accounting", label: "fin.accountingMode", type: "select", options: this.options("fin.accounting.", ["accrual", "cash"]) }, { name: "note", label: "fin.note" }],
			save: (v) => request("POST", `${F}/tax-periods`, { validFrom: v.validFrom, scheme: v.scheme, accounting: v.accounting, note: v.note })
		}));
	}
	onRemovePeriod(event: Event<object, Control>) { const x = this.row<Versioned>(event, "s"); this.after(this.run(() => request("DELETE", `${F}/tax-periods/${x.id}`))); }

	// ── Rechnungsangaben und Konten ──
	onEditInvoice() {
		const { settings: s } = this.data(), names = ["contactName", "contactPhone", "contactEmail", "defaultFormat", "invoiceIntro", "invoiceClosing", "legalFooter", "defaultNotice", "creditorId"];
		this.after(this.ask({
			title: this.text("fin.tab.invoice"), numbers: ["priorTurnover"], data: { ...Object.fromEntries(names.map((n) => [n, s[n]])), priorTurnover: input(s.priorTurnover as string | null) },
			fields: [
				{ name: "contactName", label: "fin.contactName" }, { name: "contactPhone", label: "phone", maxLength: 50 }, { name: "contactEmail", label: "email", maxLength: 254 }, { name: "defaultFormat", label: "fin.format", type: "select", options: this.options("fin.format.", ["zugferd", "xrechnung", "pdf"]) },
				{ name: "invoiceIntro", label: "fin.intro", type: "area" }, { name: "invoiceClosing", label: "fin.closing", type: "area" }, { name: "legalFooter", label: "fin.legalFooter", type: "area", maxLength: 500, hint: "fin.legalFooterHint" }, { name: "defaultNotice", label: "fin.defaultNotice", type: "check", hint: "fin.defaultNoticeHint" },
				{ name: "creditorId", label: "fin.creditorId", maxLength: 35 }, { name: "priorTurnover", label: "fin.priorTurnover", type: "number", hint: "fin.priorTurnoverHint" }
			] as Field[],
			save: (v) => this.save({ ...Object.fromEntries(names.map((n) => [n, v[n]])), priorTurnover: v.priorTurnover || null })
		}));
	}
	onAddBank() {
		this.after(this.ask({
			title: this.text("fin.addAccount"), data: { name: "", holder: "", iban: "", bic: "", bankName: "", isDefault: false },
			fields: [{ name: "name", label: "name", required: true, maxLength: 100 }, { name: "holder", label: "fin.holder", required: true, maxLength: 70 }, { name: "iban", label: "fin.iban", required: true }, { name: "bic", label: "fin.bic" }, { name: "bankName", label: "fin.bankName", maxLength: 100 }, { name: "isDefault", label: "fin.standard", type: "check", hint: "fin.useAsDefault" }],
			save: (v) => request("POST", `${F}/bank-accounts`, { name: v.name, holder: v.holder, iban: v.iban, bic: v.bic, bankName: v.bankName, isDefault: v.isDefault })
		}));
	}
	onEditBank(event: Event<object, Control>) {
		const a = this.row<Versioned & Values>(event, "s");
		this.after(this.ask({
			title: this.text("fin.bankAccount"), data: { name: a.name, bankName: a.bankName, bic: a.bic, active: a.active, isDefault: a.isDefault }, fields: [{ name: "name", label: "name", required: true, maxLength: 100 }, { name: "bankName", label: "fin.bankName", maxLength: 100 }, { name: "bic", label: "fin.bic" }, { name: "isDefault", label: "fin.standard", type: "check", hint: "fin.useAsDefault" }, { name: "active", label: "status", type: "check", hint: "fin.active" }],
			save: (v) => request("PATCH", `${F}/bank-accounts/${a.id}`, { name: v.name, bankName: v.bankName, bic: v.bic, active: v.active, ...(v.isDefault && !a.isDefault ? { isDefault: true } : {}) }, match(a))
		}));
	}

	// ── Mahnwesen ──
	onEditLevel(event: Event<object, Control>) {
		const l = this.row<Versioned & { name: string; daysAfterDue: number; paymentDays: number; text: string }>(event, "s");
		this.after(this.ask({
			title: this.text("fin.dunningLevel", [String(this.row<{ level: number }>(event, "s").level)]), numbers: ["daysAfterDue", "paymentDays"], data: { name: l.name, daysAfterDue: String(l.daysAfterDue), paymentDays: String(l.paymentDays), text: l.text },
			fields: [{ name: "name", label: "name", required: true, maxLength: 100 }, { name: "daysAfterDue", label: "fin.daysAfterDue", type: "number", required: true }, { name: "paymentDays", label: "fin.paymentDays", type: "number", required: true }, { name: "text", label: "fin.letterText", type: "area", maxLength: 4000 }],
			save: (v) => request("PATCH", `${F}/dunning-levels/${l.id}`, { name: v.name, daysAfterDue: Number(v.daysAfterDue), paymentDays: Number(v.paymentDays), text: v.text }, match(l))
		}));
	}
	onClaimInterest(event: CheckBox$SelectEvent) { this.after(this.run(() => this.save({ dunningInterest: event.getParameter("selected") }))); }
	onAddRate() {
		this.after(this.ask({
			title: this.text("fin.addBaseRate"), numbers: ["rate"], data: { validFrom: "", rate: "", source: "" }, fields: [{ name: "validFrom", label: "fin.validFrom", type: "date", required: true }, { name: "rate", label: "fin.interestRate", type: "number", required: true }, { name: "source", label: "fin.source", required: true, hint: "fin.rateSourceHint" }],
			save: (v) => request("POST", `${F}/base-rates`, { validFrom: v.validFrom, rate: v.rate, source: v.source })
		}));
	}

	// ── Buchführung ──
	onEditDatev() {
		const { settings: s } = this.data();
		this.after(this.ask({ title: this.text("fin.editDatev"), data: { consultantNumber: s.consultantNumber, clientNumber: s.clientNumber }, fields: [{ name: "consultantNumber", label: "fin.consultantNumber", maxLength: 7 }, { name: "clientNumber", label: "fin.clientNumber", maxLength: 5 }], save: (v) => this.save({ consultantNumber: v.consultantNumber, clientNumber: v.clientNumber }) }));
	}
	onAddLedgerAccount() {
		this.after(this.ask({
			title: this.text("fin.addLedgerAccount"), data: { number: "", name: "", type: "expense" }, fields: [{ name: "number", label: "number", required: true, maxLength: 4 }, { name: "name", label: "name", required: true, maxLength: 100 }, { name: "type", label: "fin.accountType", type: "select", options: this.options("fin.account.", ["asset", "liability", "revenue", "expense"]) }],
			save: (v) => request("POST", `${F}/ledger/accounts`, { number: v.number, name: v.name, type: v.type })
		}));
	}
	onEditLedgerAccount(event: Event<object, Control>) {
		const a = this.row<Versioned & Values>(event, "s");
		this.after(this.ask({
			title: this.text("fin.account"), data: { number: a.number, name: a.name, active: a.active }, fields: [{ name: "number", label: "number", required: true, maxLength: 4 }, { name: "name", label: "name", required: true, maxLength: 100 }, { name: "active", label: "status", type: "check", hint: "fin.active" }],
			save: (v) => request("PATCH", `${F}/ledger/accounts/${a.id}`, { ...(v.number === a.number ? {} : { number: v.number }), name: v.name, active: v.active }, match(a))
		}));
	}
	onCheckSeals() {
		void this.run(async () => {
			const r = await request<{ ok: boolean; count: number; findings: { code: string; number?: string }[] }>("GET", `${F}/seals`);
			this.patch(this.json("s"), { sealOk: r.ok, sealText: r.ok ? this.text("fin.sealsOk", [String(r.count)]) : [this.text("fin.sealsBroken"), ...r.findings.map((f) => `${f.number ?? ""} ${this.text(`fin.seal.${f.code}`)}`)].join("\n") });
		});
	}
}
