import type Button from "sap/m/Button";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type Switch from "sap/m/Switch";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import { request } from "../service/Api";
import type VBox from "sap/m/VBox";
import { foldCard } from "../service/foldCard";
import FinanceBase, { F, match, type Versioned } from "./FinanceBase";

interface VatCheck { result: "valid" | "differs" | "invalid" | "refused" | "unavailable"; nameMatch: string; streetMatch: string; postalCodeMatch: string; cityMatch: string; createdAt: string; createdBy: string; vatId: string; statusCode: string; requestId: string }
interface FinPartnerData extends Versioned {
	name: string; kind: string; vatId: string | null; business: boolean | null; vatStatus: string; vatCheckedId: string; vatChecks: VatCheck[]; vatCheckedOn: string | null; vatNote: string; evidence: string; invoiceFormat: string | null; invoiceEmail: string; dunningBlocked: boolean; dunningNote: string; vatCurrent: boolean;
}

/**
 * @namespace nexora.web.controller
 */
export default class FinPartner extends FinanceBase {
	private id = "";

	onInit() {
		this.setJson("p", { accounts: [], mandates: [] });
		for (const id of ["relatedLinks", "invoicingCard", "taxCard"]) foldCard(this, `fin-partner-${id}`, this.byId(id) as VBox, true);
		this.onRoute("finPartner", (args) => { this.id = args.id; void this.load(); });
	}
	private data() { return this.json("p").getData() as FinPartnerData; }
	private load() {
		return this.run(async () => {
			const p = await request<FinPartnerData>("GET", `${F}/partners/${this.id}`), outdated = p.vatStatus !== "unchecked" && !p.vatCurrent;
			this.json("p").setData({
				...p, vatForeign: !!p.vatId && !/^\s*DE/i.test(p.vatId), vatChecks: p.vatChecks.map((x) => ({ ...x, resultText: this.vatResult(x), resultState: { valid: "Success", invalid: "Error" }[x.result as string] ?? "Warning" })), businessText: this.text(p.business === null ? (p.kind === "person" ? "fin.consumerAuto" : "fin.businessAuto") : p.business ? "fin.business" : "fin.consumer"), formatText: p.invoiceFormat ? this.text(`fin.format.${p.invoiceFormat}`) : this.text("fin.standard"),
				vatText: outdated ? this.text("fin.vatOutdated", [p.vatCheckedId]) : [this.text(`fin.vat.${p.vatStatus}`), p.vatCheckedOn && this.ff.day(p.vatCheckedOn)].filter(Boolean).join(", "), vatState: outdated || p.vatStatus === "invalid" ? "Error" : p.vatStatus === "confirmed" ? "Success" : "None"
			});
		});
	}
	/** Ergebnis in Worten; Abweichungen nennen das Feld */
	private vatResult(x: VatCheck): string {
		const differs = (["name", "street", "postalCode", "city"] as const).filter((k) => x[`${k}Match`] === "B").map((k) => this.text(`vat.field.${k}`));
		if (x.result === "differs") return this.text("vat.differs", [differs.join(", ")]);
		if (x.result === "valid") return this.text(x.nameMatch === "A" ? "vat.valid" : x.nameMatch === "D" ? "vat.validHidden" : "vat.validSimple");
		return this.text(`vat.${x.result}`);
	}
	/** Fragt beim Bundeszentralamt an; ohne Auskunft bleibt der bisherige Stand */
	async onVatCheck() {
		const button = this.byId("vatCheck") as Button;
		button.setBusy(true);
		let done: VatCheck | undefined;
		await this.run(async () => { done = await request<VatCheck>("POST", `${F}/partners/${this.id}/vat-check`); });
		button.setBusy(false);
		if (!done) return;
		await this.load();
		const text = this.vatResult(done);
		if (done.result === "valid") MessageToast.show(text); else MessageBox[done.result === "invalid" ? "error" : "warning"](text);
	}
	private after(saved: Promise<boolean>) { void saved.then((ok) => { if (ok) this.toast(); void this.load(); }); }
	onStatement() { void this.openFile(`${F}/partners/${this.json("p").getProperty("/id") as string}/statement`); }
	onOverview() { this.router().navTo("finOverview"); }
	onOpenItems() { this.router().navTo("finOpenItems", { "?query": { q: this.data().name } }); }
	onPartner() { this.router().navTo("partner", { id: this.id }); }
	onEdit() {
		const p = this.data();
		this.after(this.ask({
			title: this.text("fin.finances"), data: { ...p, business: p.business === null ? "" : String(p.business), invoiceFormat: p.invoiceFormat ?? "", vatCheckedOn: p.vatCheckedOn ?? this.today(), hint: this.text("fin.vatHint") },
			fields: [
				{ name: "business", group: "mc.g.tax", label: "fin.recipientType", type: "select", options: [{ key: "", text: this.text("fin.auto") }, { key: "true", text: this.text("fin.business") }, { key: "false", text: this.text("fin.consumer") }] },
				{ name: "vatStatus", label: "fin.vatCheck", type: "select", options: this.options("fin.vat.", ["unchecked", "confirmed", "invalid"]) }, { name: "vatCheckedOn", label: "fin.vatCheckedOn", type: "date", visible: "${r>/vatStatus} !== 'unchecked'" },
				{ name: "vatNote", label: "fin.vatNote", hint: "fin.vatNoteHint", maxLength: 1000 }, { name: "evidence", label: "fin.evidence", type: "area", hint: "fin.evidenceHint" }, { name: "hint", label: "fin.important", type: "strip" },
				{ name: "invoiceFormat", group: "mc.g.invoicing", label: "fin.format", type: "select", options: [{ key: "", text: this.text("fin.standard") }, ...this.options("fin.format.", ["zugferd", "xrechnung", "xrechnung_ubl", "pdf"])], hint: "fin.formatHint" }, { name: "invoiceEmail", label: "fin.invoiceEmail", maxLength: 254 },
				{ name: "dunningBlocked", group: "mc.g.dunning", label: "fin.dunning", type: "check", hint: "fin.dunningBlocked" }, { name: "dunningNote", label: "fin.dunningNote", visible: "${r>/dunningBlocked}" }
			],
			save: (v) => request("PUT", `${F}/partners/${this.id}`, {
				business: v.business === "" ? null : v.business === "true", vatStatus: v.vatStatus, vatCheckedOn: v.vatStatus === "unchecked" ? null : v.vatCheckedOn || null, vatNote: v.vatNote, evidence: v.evidence, invoiceFormat: v.invoiceFormat || null, invoiceEmail: v.invoiceEmail, dunningBlocked: v.dunningBlocked, dunningNote: v.dunningBlocked ? v.dunningNote : ""
			}, match(p))
		}));
	}
	onAddAccount() {
		this.after(this.ask({
			title: this.text("fin.addAccount"), data: { holder: this.data().name, iban: "", bic: "", verifiedNote: "" }, fields: [{ name: "holder", label: "fin.holder", required: true, maxLength: 70 }, { name: "iban", label: "fin.iban", required: true }, { name: "bic", label: "fin.bic" }, { name: "verifiedNote", label: "fin.verifiedNote", type: "area", required: true, hint: "fin.verifiedHint", maxLength: 500 }],
			save: (v) => request("POST", `${F}/partners/${this.id}/accounts`, { holder: v.holder, iban: v.iban, bic: v.bic, verifiedNote: v.verifiedNote })
		}));
	}
	onAccountActive(event: Event<{ state: boolean }, Switch>) { const x = this.row<Versioned>(event, "p"); this.after(this.run(() => request("PATCH", `${F}/partner-accounts/${x.id}`, { active: event.getParameter("state") }, match(x)))); }
	onAddMandate() {
		this.after(this.ask({
			title: this.text("fin.addMandate"), data: { reference: "", scheme: "CORE", signedOn: this.today(), holder: this.data().name, iban: "", bic: "" },
			fields: [{ name: "reference", group: "mc.g.mandate", label: "fin.mandateReference", required: true, maxLength: 35 }, { name: "scheme", label: "fin.scheme", type: "select", options: [{ key: "CORE", text: "CORE" }, { key: "B2B", text: "B2B" }] }, { name: "signedOn", label: "fin.signedOn", type: "date", required: true }, { name: "holder", group: "mc.g.account", label: "fin.holder", required: true, maxLength: 70 }, { name: "iban", label: "fin.iban", required: true }, { name: "bic", label: "fin.bic" }],
			save: (v) => request("POST", `${F}/partners/${this.id}/mandates`, { reference: v.reference, scheme: v.scheme, signedOn: v.signedOn, holder: v.holder, iban: v.iban, bic: v.bic })
		}));
	}
	async onRevokeMandate(event: Event<object, Control>) {
		const x = this.row<Versioned & { reference: string }>(event, "p");
		if (await this.confirm(this.text("fin.revokeMandate", [x.reference]), this.text("fin.revoke"))) this.after(this.run(() => request("POST", `${F}/mandates/${x.id}/revoke`, undefined, match(x))));
	}
}
