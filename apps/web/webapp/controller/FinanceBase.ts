import type { Button$PressEvent } from "sap/m/Button";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type Control from "sap/ui/core/Control";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import financeFormatter from "../model/financeFormatter";
import { ApiError, request } from "../service/Api";
import { berlinDay } from "../service/dates";
import BaseController from "./BaseController";
import { openRecord, type Field, type Option, type Values } from "./RecordDialog";

export const F = "/api/v1/finance";
export const I = "/api/v1/invoices";
export interface List<T> { value: T[] }
export interface Versioned { id: string; version: number }
export const match = (x: { version: number }) => ({ "If-Match": `W/"${x.version}"` });

/** "1.234,56" oder "1234.56" als exakte Zeichenkette; sonst undefined */
export function decimal(input: unknown): string | undefined {
	let s = String(input ?? "").replace(/[\s€%]/g, "");
	if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
	else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
	return /^-?\d+(\.\d+)?$/.test(s) ? s : undefined;
}
/** Exakte Zeichenkette für ein Eingabefeld */
export const input = (value: string | null | undefined) => (value ? (value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value).replace(".", ",") : "");
/** Exakte Summe zweistelliger Beträge */
export function total(values: string[]): string {
	const sum = values.reduce((a, v) => { const [w, f = ""] = v.replace("-", "").split("."); const n = BigInt(w + `${f}00`.slice(0, 2)); return v.startsWith("-") ? a - n : a + n; }, 0n);
	const text = String(sum < 0n ? -sum : sum).padStart(3, "0");
	return `${sum < 0n ? "-" : ""}${text.slice(0, -2)}.${text.slice(-2)}`;
}

export const negate = (value: string) => (value.startsWith("-") ? value.slice(1) : `-${value}`);

export interface Allocation { openItemId: string; amount: string; discount?: string; writeOff?: string; note?: string }
export interface OpenItem extends Versioned {
	side: "receivable" | "payable"; kind: string; number: string; partnerId: string; partnerName: string; invoiceId: string | null; dueOn: string; discountOn: string | null; discountPercent: string; amount: string; open: string;
	daysOverdue: number; dunningBlocked: boolean; dunningNote: string; paymentBlocked: boolean; inPaymentRun: boolean; hasAccount: boolean; mandate: string | null; imported: boolean;
}
/** Mehr als fünf Angaben gehören auf eine Eingabeseite, wenige bleiben ein Fenster */
const paged = (o: AskOptions) => o.page ?? o.fields.filter((f) => f.type !== "strip").length > 5;
export interface AskOptions { title: string; fields: Field[]; data?: Values; numbers?: string[]; saveText?: string; page?: boolean; save: (values: Values) => Promise<unknown> }

/**
 * Gemeinsames für alle Finanzseiten.
 * @namespace nexora.web.controller
 */
export default abstract class FinanceBase extends BaseController {
	ff = financeFormatter;

	protected may(permission: string) { return this.session().permissions.includes(permission); }
	protected options(prefix: string, keys: string[]): Option[] { return keys.map((key) => ({ key, text: this.text(prefix + key) })); }
	protected toast(key = "saved") { MessageToast.show(this.text(key)); }
	protected today() { return berlinDay(); }
	/** Meldet das Öffnen der Route mit Parametern und Abfrage */
	protected onRoute(name: string, handler: (args: Record<string, string>, query: Record<string, string>) => void) {
		this.router().getRoute(name)!.attachPatternMatched((event: Route$PatternMatchedEvent) => {
			const args = event.getParameter("arguments") as Record<string, string> & { "?query"?: Record<string, string> };
			handler(args, args["?query"] ?? {});
		});
	}
	/** Zeile, zu der das Bedienelement gehört */
	protected row<T>(event: { getSource(): unknown }, model: string): T { return (event.getSource() as Control).getBindingContext(model)!.getObject() as T; }

	/** Dialog für wenige Angaben; Zahlenfelder werden als exakte Zeichenkette übergeben. */
	protected ask(o: AskOptions): Promise<boolean> {
		return openRecord(this, {
			title: o.title, fields: o.fields, data: o.data ?? {}, ...(o.saveText ? { saveText: o.saveText } : {}), ...(paged(o) ? { page: true } : {}),
			save: async (values) => {
				const errors: { code: string; message: string; target: string }[] = [], clean: Values = {};
				for (const f of o.fields) {
					let value = values[f.name];
					if (typeof value === "string") value = value.trim();
					if (f.required && (value === "" || value === undefined || value === null)) errors.push({ code: "REQUIRED", message: this.text("fin.required"), target: f.name });
					else if (o.numbers?.includes(f.name) && value !== "" && value !== undefined) {
						const n = decimal(value);
						if (n === undefined) errors.push({ code: "INVALID_VALUE", message: this.text("fin.number"), target: f.name });
						value = n;
					}
					clean[f.name] = value;
				}
				if (errors.length) throw new ApiError(422, "VALIDATION", errors[0].message, errors);
				await o.save({ ...values, ...clean });
			}
		});
	}
	/** Kontoauszug auswählen und einlesen; true, wenn eine Datei übergeben wurde */
	protected async importStatement(): Promise<boolean> {
		let accounts: Option[] = [];
		if (!(await this.run(async () => { accounts = await this.bankAccounts(); }))) return false;
		if (!accounts.length) { MessageBox.information(this.text("fin.noBankAccount")); return false; }
		let accountId = accounts[0].key;
		if (accounts.length > 1 && !(await this.ask({ title: this.text("fin.importStatement"), saveText: this.text("fin.chooseFile"), data: { accountId }, fields: [{ name: "accountId", label: "fin.bankAccount", type: "select", options: accounts }], save: (v) => { accountId = v.accountId as string; return Promise.resolve(); } }))) return false;
		const file = await this.pickFile(".xml,.csv,.camt,.txt");
		if (!file) return false;
		await this.run(async () => {
			const r = await request<{ entries: number; booked: number; created: number; skipped: number; similar: number }>("POST", `${F}/bank-accounts/${accountId}/statements?fileName=${encodeURIComponent(file.name)}`, file, { "Content-Type": "application/octet-stream" });
			MessageBox.success([this.text("fin.importResult", [String(r.created), String(r.skipped)]), r.booked ? this.text("qb.importBooked", [String(r.booked)]) : "", r.similar ? this.text("fin.importSimilar", [String(r.similar)]) : ""].filter(Boolean).join("\n"));
		});
		return true;
	}	/** Begründung abfragen und ausführen */
	protected reason(title: string, save: (reason: string) => Promise<unknown>, label = "fin.reason") {
		return this.ask({ title, saveText: title, fields: [{ name: "reason", label, type: "area", required: true, maxLength: 1000 }], data: { reason: "" }, save: (v) => save(v.reason as string) });
	}
	protected confirm(text: string, action: string): Promise<boolean> {
		return new Promise((done) => MessageBox.confirm(text, { title: action, actions: [action, MessageBox.Action.CANCEL], emphasizedAction: action, onClose: (a: string | null) => done(a === action) }));
	}
	/** Lädt eine Datei des Servers herunter; Fehler erscheinen als Meldung statt als leere Seite. */
	protected async openFile(url: string) {
		await this.run(async () => {
			const res = await fetch(url, { headers: { "Accept-Language": document.documentElement.lang || "de" } });
			if (!res.ok) { const e = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string } }; throw new ApiError(res.status, e.error?.code ?? "", e.error?.message ?? res.statusText); }
			const link = document.createElement("a"), blob = URL.createObjectURL(await res.blob());
			link.href = blob;
			link.download = decodeURIComponent(/filename\*=UTF-8''([^;]+)/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "Beleg");
			link.click();
			setTimeout(() => URL.revokeObjectURL(blob), 60_000);
		});
	}
	/** PDF in neuem Tab ansehen */
	protected view(url: string) { window.open(url, "_blank", "noopener"); }
	/** Dateiauswahl ohne eigenes Bedienelement; die Schaltfläche davor trägt die Beschriftung. */
	protected pickFile(accept: string): Promise<File | undefined> {
		return new Promise((done) => {
			const field = Object.assign(document.createElement("input"), { type: "file", accept });
			field.addEventListener("change", () => done(field.files?.[0]));
			field.addEventListener("cancel", () => done(undefined));
			field.click();
		});
	}

	/** Zahlung zu einem Posten erfassen, mit Skonto und Ausbuchung */
	protected recordPayment(item: OpenItem, accounts: Option[]): Promise<boolean> {
		const incoming = item.side === "receivable", credit = item.open.startsWith("-"), absolute = item.open.replace("-", "");
		// Kontosicht: Eingang positiv, Ausgang negativ
		const sign = incoming === credit ? "-" : "";
		return this.ask({
			title: this.text(credit ? "fin.recordRefund" : "fin.recordPayment"), saveText: this.text("fin.book"), numbers: ["amount", "discount", "writeOff"],
			data: { paidOn: this.today(), amount: input(absolute), discount: "", writeOff: "", note: "", reference: item.number, bankAccountId: accounts[0]?.key ?? "" },
			fields: [
				{ name: "paidOn", group: "mc.g.payment", label: "fin.paidOn", type: "date", required: true }, { name: "amount", label: "fin.amount", type: "number", required: true, hint: "fin.amountHint" },
				{ name: "bankAccountId", label: "fin.bankAccount", type: "select", options: [{ key: "", text: this.text("fin.noAccount") }, ...accounts] }, { name: "reference", label: "fin.reference" },
				...(credit ? [] : [{ name: "discount", group: "mc.g.difference", label: "fin.discountTaken", type: "number" as const }, { name: "writeOff", label: "fin.writeOff", type: "number" as const }, { name: "note", label: "fin.differenceReason" }])
			],
			save: async (v) => {
				const amount = v.amount as string, due = total([absolute, negate((v.discount as string) || "0"), negate((v.writeOff as string) || "0")]);
				const over = total([amount, negate(due)]), surplus = !credit && !over.startsWith("-") && over !== "0.00", side = credit ? "-" : "";
				if (surplus && !(await this.confirm(this.text("fin.overpaid", [this.ff.money(over)]), this.text("fin.book")))) throw new ApiError(409, "CANCELLED", this.text("fin.notBooked"));
				await request("POST", `${F}/payments`, {
					kind: credit ? "refund" : "payment", partnerId: item.partnerId, bankAccountId: (v.bankAccountId as string) || null, paidOn: v.paidOn, amount: `${sign}${amount}`, reference: v.reference, onAccount: surplus,
					allocations: [{ openItemId: item.id, amount: `${side}${surplus ? due : amount}`, ...(v.discount ? { discount: v.discount } : {}), ...(v.writeOff ? { writeOff: v.writeOff } : {}), note: v.note ?? "" }]
				});
			}
		});
	}
	protected async bankAccounts(): Promise<Option[]> {
		const { bankAccounts } = await request<{ bankAccounts: { id: string; name: string; iban: string; active: boolean; isDefault: boolean }[] }>("GET", `${F}/settings`);
		return bankAccounts.filter((a) => a.active).sort((a, b) => Number(b.isDefault) - Number(a.isDefault)).map((a) => ({ key: a.id, text: `${a.name} · ${a.iban.slice(-4)}` }));
	}
	onFinanceNav(event: Button$PressEvent) { const [route, query] = String(event.getSource().data("to")).split("?"); this.router().navTo(route, query ? { "?query": Object.fromEntries(new URLSearchParams(query)) } : {}); }
	onOpenInvoice(event: { getSource(): Control }) { this.router().navTo("finInvoice", { id: String(event.getSource().data("id")) }); }
	onOpenFinPartner(event: { getSource(): Control }) { this.router().navTo("finPartner", { id: String(event.getSource().data("id")) }); }
}
