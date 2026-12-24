import { readFile } from "node:fs/promises";
import { join } from "node:path";

// Bewertung des Betriebs. Dieselben Regeln gelten für die Anwendung (Glocke, E-Mail) und für die Betriebsüberwachung (cli/watch.ts: Webhook, Totmannschalter).

/** Letzter Lauf eines Skripts in infra/, geschrieben als <name>.json und bei Erfolg zusätzlich als <name>-success.json */
export interface RunState { result: "ok" | "failed"; at: string; file: string; bytes: number; error: string; target?: string }
export interface Channel { configured: boolean; ok: boolean | null; at: string | null; error: string }
/** Stand der Betriebsüberwachung in watch.json; die Anwendung liest nur diese Datei */
export interface WatchState {
  at: string;
  backup: { automatic: boolean; maxAgeHours: number; last: RunState | null; success: RunState | null };
  offsite: { type: "" | "sftp" | "s3"; last: RunState | null; success: RunState | null };
  disk: Disk | null;
  webhook: Channel; ping: Channel;
  alerts: OpenAlert[];
}
export interface Disk { freeBytes: number; totalBytes: number; minBytes: number }
export type ProblemKind = "app" | "database" | "backup" | "offsite" | "watch" | "worker" | "jobs" | "mail" | "disk";
export type Detail = Record<string, string | number>;
export interface Problem { kind: ProblemKind; subject: string; detail: Detail; graceMinutes: number }
type Key = Pick<Problem, "kind" | "subject">;
export interface OpenAlert { kind: ProblemKind; subject: string; detail: Detail; since: string; notified: boolean }

const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** So lange darf der Hintergrunddienst schweigen; einzelne Aufgaben dürfen bis zu fünf Minuten dauern. */
export const WORKER_SILENT_MINUTES = 15;
export const WATCH_SILENT_MINUTES = 10;
/** Danach gilt eine Sicherung ohne Kopie am zweiten Ort als Störung */
const OFFSITE_HOURS = 6;
const age = (at: string, now: number) => now - Date.parse(at);
const problem = (kind: ProblemKind, detail: Detail = {}, graceMinutes = 0, subject = ""): Problem => ({ kind, subject, detail, graceMinutes });

/** Sicherung, Auslagerung und Speicherplatz des Servers. `open` hält eine Speicherwarnung, bis wieder deutlich Platz ist. */
export function hostProblems(s: Pick<WatchState, "backup" | "offsite" | "disk">, now: number, open: readonly Pick<OpenAlert, "kind">[] = []): Problem[] {
  const out: Problem[] = [], { backup: b, offsite: o, disk: d } = s;
  const tooOld = b.success && age(b.success.at, now) > b.maxAgeHours * HOUR;
  if (b.last?.result === "failed") out.push(problem("backup", { reason: "failed", at: b.last.at, error: b.last.error }));
  else if (b.automatic && !b.success) out.push(problem("backup", { reason: "missing" }, 60));
  else if (b.automatic && tooOld) out.push(problem("backup", { reason: "old", at: b.success!.at }));
  if (o.type) {
    const missing = b.success && (!o.success || Date.parse(o.success.at) < Date.parse(b.success.at));
    if (o.last?.result === "failed") out.push(problem("offsite", { reason: "failed", at: o.last.at, error: o.last.error }));
    else if (missing && age(b.success!.at, now) > OFFSITE_HOURS * HOUR) out.push(problem("offsite", { reason: "old", at: o.success?.at ?? "" }, 60));
  }
  if (d && d.freeBytes < d.minBytes * (open.some((a) => a.kind === "disk") ? 1.2 : 1)) out.push(problem("disk", { freeMb: Math.floor(d.freeBytes / 1048576), minMb: Math.round(d.minBytes / 1048576) }));
  return out;
}
/** Was die Datenbank meldet: Hintergrunddienst und Aufgaben (Funktion system_problems). `pending`: ein neuer Versuch läuft, das Ergebnis steht aus. */
export function databaseProblems(pulse: Date, rows: { kind: "jobs" | "mail"; subject: string; n: number }[], now: number): { problems: Problem[]; pending: Key[] } {
  const failing = rows.filter((r) => r.n > 0);
  const problems = [
    ...(now - pulse.getTime() > WORKER_SILENT_MINUTES * MINUTE ? [problem("worker", { at: pulse.toISOString() }, 2)] : []),
    // Ein einzelner Fehlversuch beim Postfachabruf ist noch keine Störung
    ...failing.map((r) => problem(r.kind, { count: r.n }, r.kind === "mail" || r.subject === "mail.fetch" ? 15 : 0, r.subject)),
  ];
  return { problems, pending: rows.filter((r) => r.n === 0) };
}

export interface Change { start: OpenAlert[]; update: OpenAlert[]; notify: OpenAlert[]; resolve: OpenAlert[]; drop: OpenAlert[] }
export const sameAlert = (a: Key, b: Key) => a.kind === b.kind && a.subject === b.subject;
/** Je Störung genau eine Meldung und eine Entwarnung; was innerhalb der Karenzzeit vergeht, bleibt still. Was sich gerade nicht messen lässt oder noch läuft (`undecided`), bleibt unverändert offen: keine falsche Entwarnung. */
export function reconcile(open: readonly OpenAlert[], problems: readonly Problem[], now: number, undecided: (a: OpenAlert) => boolean = () => false): Change {
  const change: Change = { start: [], update: [], notify: [], resolve: [], drop: [] };
  for (const p of problems) {
    const known = open.find((a) => sameAlert(a, p));
    const alert: OpenAlert = { kind: p.kind, subject: p.subject, detail: p.detail, since: known?.since ?? new Date(now).toISOString(), notified: known?.notified ?? false };
    (known ? change.update : change.start).push(alert);
    if (!alert.notified && age(alert.since, now) >= p.graceMinutes * MINUTE) change.notify.push(alert);
  }
  for (const a of open) if (!problems.some((p) => sameAlert(a, p))) (undecided(a) ? change.update : a.notified ? change.resolve : change.drop).push(a);
  return change;
}

const TITLES: Record<ProblemKind, [de: string, en: string]> = {
  app: ["Anwendung nicht erreichbar", "Application unreachable"], database: ["Datenbank nicht erreichbar", "Database unreachable"], backup: ["Sicherung", "Backup"], offsite: ["Auslagerung der Sicherung", "Off-site copy of the backup"],
  watch: ["Betriebsüberwachung meldet sich nicht", "Operations monitor is silent"], worker: ["Hintergrunddienst steht", "Background service stopped"], jobs: ["Hintergrundaufgaben endgültig gescheitert", "Background tasks failed for good"],
  mail: ["Mailversand nicht möglich", "Mail cannot be sent"], disk: ["Speicherplatz knapp", "Disk space is low"],
};
const REASONS: Record<string, [de: string, en: string]> = {
  "backup.failed": ["Der letzte Lauf ist fehlgeschlagen.", "The last run failed."], "backup.missing": ["Es gibt noch keine Sicherung.", "There is no backup yet."], "backup.old": ["Die letzte erfolgreiche Sicherung ist zu alt.", "The last successful backup is too old."],
  "offsite.failed": ["Die Übertragung ist fehlgeschlagen.", "The transfer failed."], "offsite.old": ["Die neueste Sicherung liegt noch nicht am zweiten Ort.", "The latest backup has not reached the second location yet."],
};
/** Kurztext für E-Mail, Webhook und Kommandozeile; die Oberfläche übersetzt selbst. */
export function describeAlert(a: Pick<OpenAlert, "kind" | "subject" | "detail">, resolved: boolean, language: "de" | "en" = "de"): { title: string; text: string } {
  const i = language === "en" ? 1 : 0, d = a.detail, when = (at: unknown) => (at ? new Intl.DateTimeFormat(i ? "en-GB" : "de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Berlin" }).format(new Date(String(at))) : "");
  const title = `${resolved ? ["Behoben", "Resolved"][i] : ["Störung", "Problem"][i]}: ${TITLES[a.kind][i]}`;
  if (resolved) return { title, text: ["Die Störung ist behoben.", "The problem has been resolved."][i]! };
  const parts = [
    d.reason ? REASONS[`${a.kind}.${d.reason}`]?.[i] : TITLES[a.kind][i] + ".",
    a.kind === "jobs" ? `${d.count} × ${a.subject}` : "",
    a.kind === "mail" ? [`${d.count} Nachrichten warten.`, `${d.count} messages are waiting.`][i] : "",
    a.kind === "disk" ? [`Frei: ${d.freeMb} MB, Warnschwelle ${d.minMb} MB.`, `Free: ${d.freeMb} MB, threshold ${d.minMb} MB.`][i] : "",
    d.at ? `${["Zuletzt", "Last"][i]}: ${when(d.at)}.` : "", d.error ? String(d.error) : "",
  ];
  return { title, text: parts.filter(Boolean).join(" ") };
}

export async function readState<T>(directory: string, name: string): Promise<T | null> {
  // Fehlend oder gerade beschädigt: wie nicht vorhanden behandeln, die Bewertung meldet dann die Lücke
  try { return JSON.parse(await readFile(join(directory, `${name}.json`), "utf8")) as T; } catch { return null; }
}
