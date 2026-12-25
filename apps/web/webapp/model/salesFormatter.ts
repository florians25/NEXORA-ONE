import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import Localization from "sap/base/i18n/Localization";
import type UIComponent from "sap/ui/core/UIComponent";
import NumberFormat from "sap/ui/core/format/NumberFormat";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import { ValueState } from "sap/ui/core/library";
import { berlinDay } from "../service/dates";
import orderFormatter from "./orderFormatter";

interface Owner { getOwnerComponent(): unknown }
const bundle = (o: Owner) => ((o.getOwnerComponent() as UIComponent).getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle;
const code = (prefix: string) => function (this: Owner, value: string | null | undefined) { return value ? (bundle(this).hasText(prefix + value) ? bundle(this).getText(prefix + value)! : value) : ""; };
const german = () => Localization.getLanguage().startsWith("de");

/** Eingabe zu "1234.5"; leer ergibt "", Unlesbares null. In deutscher Oberfläche gruppiert der Punkt nur vor genau drei Ziffern. */
export function parseDecimal(input: unknown): string | null {
	const text = String(input ?? "").replace(/[\s€%]/g, "");
	if (!text) return "";
	const [group, point] = german() ? ["\\.", ","] : [",", "\\."];
	if (new RegExp(`^-?[1-9]\\d{0,2}(${group}\\d{3})+(${point}\\d+)?$`).test(text)) return text.replace(new RegExp(group, "g"), "").replace(",", ".");
	return /^-?\d+([.,]\d+)?$/.test(text) ? text.replace(",", ".") : null;
}
/** Wert für ein Eingabefeld: ohne Tausenderpunkte, mit Dezimalzeichen der Sprache. Beträge bleiben Zeichenketten. */
export function showDecimal(value: string | number | null | undefined, minimum = 0): string {
	if (value === null || value === undefined || value === "") return "";
	const [whole, fraction = ""] = String(value).split(".");
	const rest = fraction.replace(/0+$/, "").padEnd(minimum, "0");
	return rest ? `${whole}${german() ? "," : "."}${rest}` : whole;
}
/** Exakte Summe von Beträgen mit höchstens zwei Nachkommastellen. */
export function sumMoney(values: (string | null | undefined)[]): string {
	const cents = values.reduce((sum, v) => { const [whole, fraction = ""] = String(v ?? "0").split("."); return sum + BigInt(whole + fraction.padEnd(2, "0").slice(0, 2)); }, BigInt(0));
	const text = String(cents < BigInt(0) ? -cents : cents).padStart(3, "0");
	return `${cents < BigInt(0) ? "-" : ""}${text.slice(0, -2)}.${text.slice(-2)}`;
}
const money = (amount: string | null | undefined) => orderFormatter.money(amount ?? null);
const percent = (value: string | null | undefined) => (value === null || value === undefined ? "–" : `${NumberFormat.getFloatInstance({ maxFractionDigits: 2 }).format(value)} %`);
const quantity = (value: string | null | undefined) => orderFormatter.quantity(value ?? "0");
const STATES: Record<string, ValueState> = {
	sent: ValueState.Information, accepted: ValueState.Success, rejected: ValueState.Error, expired: ValueState.Warning, open: ValueState.Information, completed: ValueState.Success, qualified: ValueState.Success, new: ValueState.Information, converted: ValueState.Success,
	drafted: ValueState.Information, invoiced: ValueState.Success
};
const ACTIVITY_ICONS: Record<string, string> = { call: "outgoing-call", meeting: "appointment", task: "task", note: "notes", email: "email" };
const zero = (v: string | null | undefined) => !v || /^-?0*(\.0*)?$/.test(v);

/** Ausgabe für den Vertrieb; als `sf` am Controller. */
export default {
	money, percent, quantity, zero,
	/** Preis je Einheit mit zwei bis vier Nachkommastellen */
	price: (value: string | null | undefined) => (value === null || value === undefined ? "–" : `${NumberFormat.getFloatInstance({ minFractionDigits: 2, maxFractionDigits: 4 }).format(value)} €`),
	/** Runder Betrag für Kennzahlen; ohne Recht auf Beträge ein Strich */
	whole: (value: string | null | undefined) => (value === null || value === undefined ? "–" : `${NumberFormat.getFloatInstance({ maxFractionDigits: 0 }).format(value)} €`),
	amount: (value: string | null | undefined, unit: string | null | undefined) => `${quantity(value)} ${unit ?? ""}`.trim(),
	status: code("sal.status."), statusState: (s: string | null) => STATES[s ?? ""] ?? ValueState.None,
	leadStatus: code("sal.leadStatus."), kind: code("sal.kind."), tax: code("sal.tax."), source: code("sal.source."), lost: code("sal.lost."), activity: code("sal.activity."), tracking: code("sal.tracking."), billable: code("sal.billable."), channel: code("sal.channel."),
	step: code("sal.step."), priceKind: code("sal.priceSource."),
	activityIcon: (kind: string | null) => `sap-icon://${ACTIVITY_ICONS[kind ?? ""] ?? "notes"}`,
	/** Gespeicherte Preisherkunft, z. B. "list:Rahmenvertrag+discount" */
	priceSource(this: Owner, value: string | null | undefined): string {
		if (!value) return "";
		const discount = value.endsWith("+discount");
		const [kind, ...label] = value.replace(/\+discount$/, "").split(":");
		const name = bundle(this).hasText(`sal.priceSource.${kind}`) ? bundle(this).getText(`sal.priceSource.${kind}`)! : kind;
		return [name, label.join(":"), discount && bundle(this).getText("sal.customerDiscount")].filter(Boolean).join(" · ");
	},
	range(this: Owner, from: string | null, to: string | null) { return from || to ? `${from ? orderFormatter.day(from) : "…"} – ${to ? orderFormatter.day(to) : "…"}` : bundle(this).getText("sal.unlimited")!; },
	number: (number: string | null, revision: number | null) => (number ? `${number}${(revision ?? 1) > 1 ? `-F${revision}` : ""}` : ""),
	/** Kostenvoranschläge stehen in derselben Liste wie Angebote und werden benannt */
	quoteNumber(this: Owner, number: string | null, revision: number | null, estimate: boolean | null) {
		return number ? `${number}${(revision ?? 1) > 1 ? `-F${revision}` : ""}${estimate ? ` · ${bundle(this).getText("sal.form.estimate")}` : ""}` : "";
	},
	/** Überschrittene Tage hervorheben, solange der Beleg offen ist */
	dayState: (day: string | null, open: boolean | null) => (open && day && day < berlinDay() ? ValueState.Error : open && day && day <= berlinDay(7) ? ValueState.Warning : ValueState.None),
	validState: (day: string | null, status: string | null) => (status !== "sent" || !day ? ValueState.None : day < berlinDay() ? ValueState.Error : day <= berlinDay(7) ? ValueState.Warning : ValueState.None),
	followState: (day: string | null, status: string | null) => (status === "sent" && day && day <= berlinDay() ? ValueState.Warning : ValueState.None),
	deliveryState: (day: string | null, status: string | null) => (status === "open" && day && day < berlinDay() ? ValueState.Error : ValueState.None),
	dueState: (due: string | null, done: string | null) => (due && !done ? (new Date(due) < new Date() ? ValueState.Error : ValueState.None) : ValueState.None),
	marginState: (value: string | null) => (value?.startsWith("-") ? ValueState.Error : ValueState.None),
	facts: (...parts: (string | null)[]) => parts.filter(Boolean).join(" · "),
	/** Anteil in Prozent für Fortschrittsbalken; nur zur Darstellung */
	share: (part: string | null, whole: string | null) => (zero(whole) ? 0 : Math.max(0, Math.min(100, Math.round((100 * Number(part ?? 0)) / Number(whole)))))
};
