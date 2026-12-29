import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import type UIComponent from "sap/ui/core/UIComponent";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import NumberFormat from "sap/ui/core/format/NumberFormat";
import { ValueState } from "sap/ui/core/library";

interface Owner { getOwnerComponent(): unknown }
const t = (o: Owner, key: string, args?: string[]) => (((o.getOwnerComponent() as UIComponent).getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle).getText(key, args)!;
const code = (prefix: string) => function (this: Owner, value: string | null | undefined) { return value ? t(this, prefix + value) : ""; };
const states = (map: Record<string, ValueState>) => (value: string | null | undefined) => map[value ?? ""] ?? ValueState.None;
const { Success, Error: Bad, Warning, Information } = ValueState;

/** Menge ohne überflüssige Nullen. Werte bleiben Zeichenketten, gerechnet wird nur auf dem Server. */
export const quantity = (value: string | number | null | undefined) => (value === null || value === undefined || value === "" ? "–" : NumberFormat.getFloatInstance({ maxFractionDigits: 3 }).format(value as string));
/** Einkaufspreise haben bis zu vier Nachkommastellen */
export const price = (value: string | number | null | undefined) => (value === null || value === undefined || value === "" ? "–" : `${NumberFormat.getFloatInstance({ minFractionDigits: 2, maxFractionDigits: 4 }).format(value as string)} €`);
/** "1.234,50" und "1234.50" werden zu "1234.50" */
export const toDecimal = (value: unknown) => { const s = String(value ?? "").replace(/\s|€/g, ""); return s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s; };
/** Anzeige in Eingabefeldern: Komma, keine überflüssigen Nullen */
export const toInput = (value: string | number | null | undefined, digits = 0) => {
	if (value === null || value === undefined || value === "") return "";
	const [whole, fraction = ""] = String(value).split(".");
	const rest = fraction.replace(/0+$/, "").padEnd(digits, "0");
	return rest ? `${whole},${rest}` : whole;
};

/** Ausgabe für Einkauf und Lager; als `sf` am Controller. */
export default {
	quantity, price,
	amount(value: string | null, unit: string | null) { return value === null ? "–" : `${quantity(value)} ${unit ?? ""}`.trim(); },
	kind: code("pur.kind."),
	kindIcon: (kind: string | null) => (/^(receipt|opening|custody_in|issue_return|delivery_return|inventory_gain)$/.test(kind ?? "") ? "sap-icon://add-document" : /^(transfer|state_change|reserve|release)$/.test(kind ?? "") ? "sap-icon://journey-change" : kind === "reversal" ? "sap-icon://undo" : "sap-icon://outbox"),
	state: code("pur.state."),
	stateState: states({ available: Success, reserved: Information, blocked: Warning, defective: Bad }),
	locationKind: code("pur.location."),
	serialStatus: code("pur.serial."),
	serialState: states({ in_stock: Success, delivered: Information, installed: Information, lost: Bad, scrapped: Bad, voided: Bad }),
	orderStatus: code("pur.po."),
	orderState: states({ approval: Warning, approved: Information, ordered: Information, completed: Success }),
	requestStatus: code("pur.request."),
	source: code("pur.source."),
	claimStatus: code("clm.status."), claimReason: code("clm.reason."), claimWish: code("clm.wish."), claimOutcome: code("clm.outcome."),
	claimState: states({ open: Warning, received: Warning, sent: Information, decided: Information, done: Success }),
	deliveryStatus: code("pur.delivery."),
	deliveryState: states({ draft: Information, picked: Warning, posted: Success }),
	/** Wofür bestellt wurde; ohne Bezug fürs Lager */
	purpose(this: Owner, references: { number: string; partner: string }[] | null | undefined) {
		const all = [...new Map((references ?? []).map((r) => [r.number, `${r.number} · ${r.partner}`])).values()];
		return all.length ? all.join(", ") : t(this, "pur.purpose.stock");
	},
	inquiryStatus: code("pur.inq.status."),
	inquiryState: states({ open: Information, ordered: Success }),
	agreementState: code("pur.rv.state."),
	agreementColor: states({ upcoming: Information, active: Success, expiring: Warning, expired: Bad }),
	quoteStatus: code("pur.inq.quoteStatus."),
	quoteState: states({ invited: Information, quoted: Success }),
	/** Setzt Werte in einen Text ein: "{0} von {1}" */
	filled: (text: string | null, ...values: unknown[]) => (text ?? "").replace(/\{(\d)\}/g, (_m, n: string) => String(values[Number(n)] ?? "")),
	inboundStatus: code("pur.inbound."),
	inboundState: states({ announced: Information, received: Success }),
	deliveryKind: code("pur.deliveryKind."),
	receiptKind: code("pur.receiptKind."),
	shipping: code("pur.shipping."),
	condition: code("pur.condition."),
	conditionState: states({ ok: Success, damaged: Bad, wrong: Warning }),
	inspection: code("pur.inspection."),
	inspectionState: states({ pending: Warning, passed: Success, failed: Bad }),
	countStatus: code("pur.count."),
	countState: states({ open: Information, posted: Success }),
	invoiceStatus: code("pur.invoice."),
	invoiceState: states({ received: Information, review: Warning, approved: Success, rejected: Bad }),
	costState: code("pur.cost.state."),
	costColor: states({ draft: Information, partial: Warning, done: Success }),
	invoiceKind: code("pur.invoiceKind."),
	category: code("pur.category."),
	approval: code("pur.approval."),
	billing: code("pur.billing."),
	costBasis: code("pur.cost."),
	linkType: code("pur.link."),
	scan: code("pur.scan."),
	tracking: code("pur.tracking."),
	findType: code("pur.find."),
	foundIcon: (type: string | null) => ({ product: "sap-icon://product", serial: "sap-icon://bar-code", location: "sap-icon://factory", asset: "sap-icon://it-host" })[type ?? ""] ?? "",
	/** Woher und wohin, z. B. "HL → FZG-01" */
	way(this: Owner, from: string | null, fromState: string | null, to: string | null, toState: string | null) {
		const part = (place: string | null, state: string | null) => (place ? `${place}${state && state !== "available" ? ` (${t(this, `pur.state.${state}`)})` : ""}` : "–");
		return `${part(from, fromState)} → ${part(to, toState)}`;
	},
	/** Vorzeichen je nach Richtung */
	signed: (value: string | null, from: string | null, to: string | null) => `${from && to ? "" : to ? "+" : "−"}${quantity(value)}`,
	signedState: (from: string | null, to: string | null) => (from && to ? ValueState.None : to ? Success : Warning),
	deviations(this: Owner, codes: string[] | null) { return codes?.length ? codes.map((c) => t(this, `pur.dev.${c}`)).join(" · ") : t(this, "pur.dev.none"); },
	deviation(this: Owner, value: string | null, position: number | null) { return value ? `${position ? `${t(this, "pur.position")} ${position}: ` : ""}${t(this, `pur.dev.${value}`)}` : ""; },
	serials: (list: { number: string }[] | null) => (list ?? []).map((s) => s.number).join(", "),
	percentState: (percent: number | null) => (percent === 100 ? Success : Information),
	size: (bytes: number | null) => (bytes ? (bytes < 1_048_576 ? `${Math.ceil(bytes / 1024)} KB` : `${toInput((bytes / 1_048_576).toFixed(1))} MB`) : "")
};
