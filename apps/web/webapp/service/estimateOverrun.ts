import type BaseController from "../controller/BaseController";
import { openRecord } from "../controller/RecordDialog";
import financeFormatter from "../model/financeFormatter";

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
/** Hält fest, dass jemand den Kunden informiert hat. Verschickt wird nichts. */
export const informOverrun = (owner: BaseController, send: (body: { note: string }) => Promise<unknown>) => openRecord(owner, {
	title: owner.text("est.over.inform"), saveText: owner.text("est.over.inform"), data: { hint: owner.text("est.over.informHint"), note: "" },
	fields: [{ name: "hint", label: "rep.note", type: "strip" }, { name: "note", label: "est.over.note", type: "area", maxLength: 2000 }], save: (v) => send({ note: v.note as string })
});
