import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import type Component from "sap/ui/core/Component";
import { ValueState } from "sap/ui/core/library";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import { relative } from "nexora/ui/model/format";
import fileFormatter from "nexora/ui/model/fileFormatter";
import communicationFormatter from "./communicationFormatter";
import financeFormatter from "./financeFormatter";

interface Owner { getOwnerComponent(): Component | undefined }
export interface Run { result: "ok" | "failed"; at: string; file: string; bytes: number; error: string }
export interface Fault { id: string; kind: string; subject: string; detail: Record<string, string | number>; since: string; resolvedAt: string | null }
export interface Channel { configured: boolean; ok: boolean | null; at: string | null; error: string }
export interface SystemState {
	version: string; commit: string | null; watch: { at: string | null; ok: boolean } | null; worker: { at: string; ok: boolean }; mail: { mode: string; lastSentAt: string | null };
	backup: { automatic: boolean; last: Run | null; success: Run | null } | null; offsite: { type: string; last: Run | null; success: Run | null } | null; disk: { freeBytes: number; totalBytes: number; minBytes: number } | null; webhook: Channel | null; ping: Channel | null;
	jobs: { kind: string; waiting: number; failed: number; lastDone: string | null; waitingSince: string | null }[]; alerts: Fault[];
}
const text = (o: Owner, key: string, args?: unknown[]) => ((o.getOwnerComponent()!.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle).getText(key, args as string[])!;
const { Error: bad, Success: good } = ValueState;
const dateTime = financeFormatter.dateTime;

export default {
	dateTime, relative: (at: string | null) => (at ? relative(at) : "–"),
	job: communicationFormatter.jobKind,
	kind(this: Owner, kind: string | null, subject: string | null) {
		return kind ? [text(this, `ops.kind.${kind}`), kind === "jobs" && subject ? communicationFormatter.jobKind.call(this as never, subject) : ""].filter(Boolean).join(": ") : "";
	},
	/** Was los ist und seit wann, in einem Satz; technische Fehlertexte stehen dahinter */
	detail(this: Owner, kind: string | null, d: Fault["detail"] | null) {
		if (!kind || !d) return "";
		const parts = [text(this, d.reason ? `ops.why.${kind}.${d.reason}` : `ops.why.${kind}`, [d.count ?? d.freeMb ?? "", d.minMb ?? ""]), d.at ? text(this, "ops.lastAt", [dateTime(String(d.at))]) : "", d.error ? String(d.error) : ""];
		return parts.filter(Boolean).join(" ");
	},
	runLine(this: Owner, r: Run | null) { return r ? `${dateTime(r.at)} · ${fileFormatter.size(r.bytes)}` : text(this, "ops.none"); },
	channel(this: Owner, c: Channel | null) {
		return !c?.configured ? text(this, "ops.notConfigured") : c.ok === null ? text(this, "ops.unused") : c.ok ? text(this, "ops.delivered", [dateTime(c.at)]) : text(this, "ops.undelivered", [c.error]);
	},
	channelState: (c: Channel | null) => (!c?.configured || c.ok === null ? ValueState.None : c.ok ? good : bad),
	mailMode(this: Owner, mode: string | null) { return mode ? text(this, `ops.mail.${mode}`) : ""; }
};

export interface Tile { key: string; label: string; value: string; hint: string; state: string }
/** Kennzahlen der Seite; der Zusatz sagt in Worten, was die Farbe zeigt. */
export function tiles(o: Owner, s: SystemState): Tile[] {
	const t = (key: string, args?: unknown[]) => text(o, key, args), open = s.alerts.filter((a) => !a.resolvedAt), hit = (kind: string) => open.some((a) => a.kind === kind);
	const run = (kind: "backup" | "offsite", x: { last: Run | null; success: Run | null }, off: string) => ({
		key: kind, label: t(`ops.kind.${kind}`), value: x.success ? relative(x.success.at) : t("ops.none"),
		hint: x.last?.result === "failed" ? t("ops.lastFailed") : off || (x.success ? dateTime(x.success.at) : ""), state: hit(kind) || x.last?.result === "failed" ? "Error" : x.success ? (off ? "Warning" : "Success") : "Warning"
	});
	return [
		{ key: "faults", label: t("ops.open"), value: String(open.length), hint: t(open.length ? "ops.act" : "ops.allGood"), state: open.length ? "Error" : "Success" },
		...(s.backup ? [run("backup", s.backup, s.backup.automatic ? "" : t("ops.manualOnly"))] : []),
		...(s.offsite ? [s.offsite.type ? run("offsite", s.offsite, "") : { key: "offsite", label: t("ops.kind.offsite"), value: t("ops.off"), hint: t("ops.offsiteOff"), state: "Warning" }] : []),
		...(s.disk ? [{ key: "disk", label: t("ops.free"), value: fileFormatter.size(s.disk.freeBytes), hint: t("ops.ofTotal", [fileFormatter.size(s.disk.totalBytes)]), state: hit("disk") || s.disk.freeBytes < s.disk.minBytes ? "Error" : "Success" }] : []),
		{ key: "worker", label: t("ops.worker"), value: t(s.worker.ok ? "ops.running" : "ops.stopped"), hint: relative(s.worker.at), state: s.worker.ok ? "Success" : "Error" },
		{ key: "version", label: t("ops.version"), value: s.version, hint: s.commit?.slice(0, 7) ?? "", state: "None" }
	];
}
