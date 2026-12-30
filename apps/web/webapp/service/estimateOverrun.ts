import type BaseController from "../controller/BaseController";
import { openRecord } from "../controller/RecordDialog";
import financeFormatter from "../model/financeFormatter";
import orderFormatter from "../model/orderFormatter";
import type { EstimateState } from "../model/repairTypes";

/** Angenommener Kostenvoranschlag gegen bisherigen Aufwand, wie ihn Reparatur und Kundenauftrag liefern */
export interface Overrun { accepted: string; current: string; excess: string; percent: string | null; threshold: number; warn: boolean; informed: { at: string; by: string; net: string; note: string } | null }

/** Sätze für die Kopfzeile: die offene Warnung und die letzte Information des Kunden; leer, solange es nichts zu sagen gibt */
export function overrunTexts(owner: BaseController, o: Overrun | null | undefined): { overrunWarn: string; overrunInformed: string } {
	const money = (v: string) => financeFormatter.money(v);
	if (!o) return { overrunWarn: "", overrunInformed: "" };
	const facts = [money(o.accepted), money(o.current), money(o.excess)];
	return {
		overrunWarn: !o.warn ? "" : o.percent ? owner.text("est.over.warn", [...facts, o.percent]) : owner.text("est.over.warnPlain", facts),
		overrunInformed: !o.informed ? "" : [owner.text("est.over.informed", [owner.formatter.dateTime(o.informed.at), o.informed.by, money(o.informed.net)]), o.warn ? "" : owner.text("est.over.informedNow", [money(o.current), money(o.accepted)]), o.informed.note].filter(Boolean).join(" ")
	};
}
/** Angenommener Voranschlag neben dem Stand: Zeilen je Kostenart, Stunden und der Hinweis auf Mehrzeit */
export function estimateView(owner: BaseController, s: EstimateState | null, open: boolean) {
	const of = orderFormatter;
	if (!s) return { estRows: [], estTitle: "", estTime: "", timeWarn: "", mayCharge: false };
	const time = s.plannedMinutes === null ? "" : owner.text("rep.est.time", [of.minutes(s.bookedMinutes), of.minutes(s.plannedMinutes)]);
	return {
		estTitle: owner.text("rep.est.title", [String(s.revision), owner.text(`rep.estBilling.${s.mode}`)]), estTime: time,
		estRows: [...s.rows, { kind: "total", agreed: s.agreed, current: s.current, over: s.rows.some((r) => r.over) }].map((r) => ({ ...r, name: owner.text(`rep.est.${r.kind}`), hint: r.kind === "work" ? time : "", state: r.over ? "Warning" : "None" })),
		timeWarn: s.excessMinutes ? owner.text(`rep.est.over.${s.mode}`, [of.minutes(s.bookedMinutes), of.minutes(s.plannedMinutes!), of.minutes(s.excessMinutes)]) : "", mayCharge: open && s.mode === "agreed"
	};
}
/** Stunden der Serviceaufträge eines Kundenauftrags gegen den Voranschlag */
export interface AgreedTime { planned: number; booked: number; excess: number }
export const agreedTimeText = (owner: BaseController, t: AgreedTime | null | undefined) => {
	const [booked, planned, excess] = t ? [t.booked, t.planned, t.excess].map((m) => orderFormatter.minutes(m)) : [];
	return { agreedTime: t ? owner.text(t.excess ? "sal.agreedOver" : "sal.agreedTime", [booked, planned, excess]) : "", agreedOver: !!t?.excess };
};
/** Hält fest, dass jemand den Kunden informiert hat. Verschickt wird nichts. */
export const informOverrun = (owner: BaseController, send: (body: { note: string }) => Promise<unknown>) => openRecord(owner, {
	title: owner.text("est.over.inform"), saveText: owner.text("est.over.inform"), data: { hint: owner.text("est.over.informHint"), note: "" },
	fields: [{ name: "hint", label: "rep.note", type: "strip" }, { name: "note", label: "est.over.note", type: "area", maxLength: 2000 }], save: (v) => send({ note: v.note as string })
});
