import { CsvError, parseCsv, toCsv, unescapeFormula } from "./csv.ts";
import { isIsoDate } from "./cmdb.ts";
import { type DependencyType, PROJECT_ITEM_KINDS, type ProjectItemStatus } from "./projects.ts";

// Projektplan als Tabelle und Vergleich mit einem festgehaltenen Planstand. Reine Rechenregeln ohne Datenbank.

type Kind = (typeof PROJECT_ITEM_KINDS)[number];

// ── Vergleich ──
export interface BaselineItem { id: string; kind: Kind; name: string; start: string | null; end: string | null; effort: number }
export type PlanChange = "added" | "removed" | "moved" | "same";
export interface ComparedItem { id: string; kind: Kind; name: string; change: PlanChange; baseStart: string | null; baseEnd: string | null; start: string | null; end: string | null; baseEffort: number; effort: number; /** Kalendertage, um die das Ende später liegt; negativ: früher */ days: number | null }
const between = (from: string | null, to: string | null) => (from && to ? Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) : null);
/** Stellt den heutigen Plan einem Planstand gegenüber. Abgebrochene Vorgänge gelten als entfallen. */
export function comparePlan(base: BaselineItem[], now: (BaselineItem & { status: ProjectItemStatus })[]): ComparedItem[] {
  const before = new Map(base.map((b) => [b.id, b])), current = now.filter((i) => i.status !== "cancelled"), known = new Set(current.map((i) => i.id));
  return [
    ...current.map((i): ComparedItem => {
      const b = before.get(i.id), moved = !!b && (b.start !== i.start || b.end !== i.end || b.effort !== i.effort);
      return { id: i.id, kind: i.kind, name: i.name, change: !b ? "added" : moved ? "moved" : "same", baseStart: b?.start ?? null, baseEnd: b?.end ?? null, start: i.start, end: i.end, baseEffort: b?.effort ?? 0, effort: i.effort, days: b ? between(b.end, i.end) : null };
    }),
    ...base.filter((b) => !known.has(b.id)).map((b): ComparedItem => ({ id: b.id, kind: b.kind, name: b.name, change: "removed", baseStart: b.start, baseEnd: b.end, start: null, end: null, baseEffort: b.effort, effort: 0, days: null })),
  ];
}

// ── Tabelle ──
export type PlanLang = "de" | "en";
/** Laufende Nummer und Ebene statt „1.2.3“: Tabellenprogramme machen daraus sonst ein Datum. */
const COLUMNS = [
  ["no", "Nr.", "No.", "Nr", "No", "ID"], ["level", "Ebene", "Level", "Gliederungsebene", "Outline Level"], ["kind", "Art", "Type"], ["name", "Vorgang", "Task", "Name", "Vorgangsname", "Task Name"], ["description", "Beschreibung", "Description"],
  ["duration", "Dauer (Arbeitstage)", "Duration (working days)", "Dauer", "Duration"], ["effort", "Aufwand (Stunden)", "Effort (hours)", "Aufwand", "Effort"], ["notBefore", "Frühestens ab", "Not before"], ["assignee", "Zuständig", "Assignee"],
  ["predecessors", "Vorgänger", "Predecessors"], ["priority", "Priorität", "Priority"],
  // errechnet, beim Einlesen ohne Wirkung
  ["start", "Beginn", "Start", "Anfang"], ["end", "Ende", "End", "Finish"], ["status", "Status", "Status"], ["progress", "Fortschritt (%)", "Progress (%)"],
] as const;
type Column = (typeof COLUMNS)[number][0];
const FIELDS = new Map<string, Column>(COLUMNS.flatMap(([key, ...names]) => names.map((n) => [n.toLowerCase(), key] as const)));
export const COMPUTED_PLAN_COLUMNS: readonly string[] = ["start", "end", "status", "progress"];
const KINDS: Record<Kind, string[]> = { phase: ["Phase", "Phase"], package: ["Arbeitspaket", "Work package", "Paket", "package"], task: ["Aufgabe", "Task", "Vorgang"], milestone: ["Meilenstein", "Milestone"] };
const LINKS: Record<DependencyType, [string, string]> = { FS: ["EA", "FS"], SS: ["AA", "SS"], FF: ["EE", "FF"], SF: ["AE", "SF"] };
export const planColumn = (field: string, lang: PlanLang): string => COLUMNS.find(([key]) => key === field)?.[lang === "en" ? 2 : 1] ?? field;

export interface PlanFileItem {
  id: string; parentId: string | null; kind: Kind; name: string; description: string; durationDays: number; effortMinutes: number; notBefore: string | null; assignee: string | null; priority: number;
  start: string | null; end: string | null; status: string; progress: number;
}
export interface PlanFileLink { fromId: string; toId: string; type: DependencyType; lagDays: number }
const dayOut = (day: string | null, lang: PlanLang) => (day && lang === "de" ? day.split("-").reverse().join(".") : day ?? "");
/** Schreibt den Plan in Gliederungsreihenfolge; `statusText` liefert die lesbare Bezeichnung. */
export function writePlan(items: PlanFileItem[], links: PlanFileLink[], lang: PlanLang, statusText: (status: string) => string): string {
  const children = Map.groupBy(items, (i) => i.parentId), rows: { item: PlanFileItem; level: number }[] = [];
  const walk = (parent: string | null, level: number) => { for (const item of children.get(parent) ?? []) { rows.push({ item, level }); walk(item.id, level + 1); } };
  walk(null, 1);
  const no = new Map(rows.map((r, i) => [r.item.id, i + 1])), at = lang === "en" ? 1 : 0;
  const before = (id: string) => links.filter((l) => l.toId === id && no.has(l.fromId)).map((l) => `${no.get(l.fromId)}${l.type === "FS" && !l.lagDays ? "" : LINKS[l.type][at]}${l.lagDays ? `${l.lagDays > 0 ? "+" : ""}${l.lagDays}` : ""}`).join("; ");
  const hours = (minutes: number) => String(Math.round(minutes / 0.6) / 100).replace(".", lang === "en" ? "." : ",");
  return toCsv([COLUMNS.map((c) => c[at + 1]!), ...rows.map(({ item: i, level }, n) => {
    const task = i.kind === "task";
    return [String(n + 1), String(level), KINDS[i.kind][at]!, i.name, i.description, task ? String(i.durationDays) : "", task ? hours(i.effortMinutes) : "", dayOut(i.notBefore, lang), i.assignee ?? "", before(i.id), String(i.priority),
      dayOut(i.start, lang), dayOut(i.end, lang), statusText(i.status), String(i.progress)];
  })]);
}

export interface PlanFileRow {
  line: number; no: string; /** Zeile der Tabelle, unter der dieser Vorgang hängt */ parent: number | null; kind: Kind; name: string; description: string; durationDays?: number; effortMinutes?: number; notBefore?: string; assignee: string; priority?: number;
  predecessors: { row: number; type: DependencyType; lagDays: number }[]; issues: { field: string; code: string }[];
}
export interface PlanFile { rows: PlanFileRow[]; unknown: string[]; ignored: string[] }

const readDay = (value: string): string | null => {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value), day = m ? `${m[3]}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}` : value;
  return isIsoDate(day) ? day : null;
};
/** Liest die Tabelle. Fehlt die Ebene, ergibt sie sich aus der Art: Aufgaben hängen am letzten Paket oder der letzten Phase. */
export function readPlan(text: string, maxRows = 2000): PlanFile {
  const doc = parseCsv(text, { maxRows, maxColumns: 100, maxCellLength: 10_000 });
  const fields = doc.header.map((h) => FIELDS.get(h.toLowerCase())), used = fields.filter((f): f is Column => !!f);
  if (new Set(used).size !== used.length) throw new CsvError("IMPORT_COLUMN_TWICE", 1);
  if (!used.includes("name")) throw new CsvError("PLAN_NO_NAME", 1);
  if (!doc.rows.length) throw new CsvError("CSV_EMPTY", 1);
  const cells = doc.rows.map(({ cells: c }) => { const v: Partial<Record<Column, string>> = {}; fields.forEach((f, i) => { if (f) v[f] = unescapeFormula((c[i] ?? "").trim()).trim(); }); return v; });
  const numbers = new Map<string, number>(), open: number[] = [], levels: number[] = [], rows: PlanFileRow[] = [];
  cells.forEach((v, n) => { const no = v.no || String(n + 1); if (!numbers.has(no)) numbers.set(no, n); });
  cells.forEach((v, n) => {
    const issues: PlanFileRow["issues"] = [], bad = (field: Column, code = "INVALID_VALUE") => { issues.push({ field, code }); };
    const kind = v.kind ? PROJECT_ITEM_KINDS.find((k) => KINDS[k].some((w) => w.toLowerCase() === v.kind!.toLowerCase())) : "task";
    if (!kind) bad("kind");
    if (!v.name) bad("name", "REQUIRED"); else if (v.name.length > 200) bad("name", "TOO_LONG");
    if (v.no && numbers.get(v.no) !== n) bad("no", "DUPLICATE");
    let parent: number | null = null;
    if (v.level) {
      const level = /^[1-3]$/.test(v.level) ? Number(v.level) : 0;
      // Eine Ebene tiefer geht nur direkt unter dem Vorgang darüber
      if (!level || level > open.length + 1) bad("level");
      else { open.length = level - 1; parent = open.at(-1) ?? null; }
      open.push(n);
    } else {
      const rank = kind === "phase" ? 1 : kind === "package" ? 2 : 3;
      while (levels.length && rankOf(rows[levels.at(-1)!]!.kind) >= rank) levels.pop();
      parent = levels.at(-1) ?? null;
      if (rank < 3) levels.push(n);
    }
    const whole = (field: "duration" | "priority", min: number, max: number) => { const x = v[field]; if (!x) return undefined; if (/^\d{1,4}$/.test(x) && Number(x) >= min && Number(x) <= max) return Number(x); bad(field); return undefined; };
    const durationDays = kind === "task" ? whole("duration", 1, 2000) : undefined, priority = whole("priority", 1, 4);
    let effortMinutes: number | undefined, notBefore: string | undefined;
    if (v.effort && kind === "task") { if (/^\d{1,5}([.,]\d{1,2})?$/.test(v.effort)) effortMinutes = Math.round(Number(v.effort.replace(",", ".")) * 60); else bad("effort"); }
    if (v.notBefore) { const day = readDay(v.notBefore); if (day) notBefore = day; else bad("notBefore"); }
    const predecessors: PlanFileRow["predecessors"] = [];
    for (const part of (v.predecessors ?? "").split(/[;,]/).map((x) => x.trim()).filter(Boolean)) {
      const m = /^(\d+)\s*([A-Za-z]{2})?\s*([+-]\s*\d{1,3})?(?:\s*(?:Tage?|days?|d|t))?$/i.exec(part), row = m ? numbers.get(m[1]!) : undefined;
      const type = m?.[2] ? (Object.keys(LINKS) as DependencyType[]).find((k) => LINKS[k].includes(m[2]!.toUpperCase())) : "FS", lagDays = m?.[3] ? Number(m[3].replace(/\s/g, "")) : 0;
      if (!m || !type || Math.abs(lagDays) > 365) bad("predecessors"); else if (row === undefined) bad("predecessors", "NOT_FOUND"); else if (row === n) bad("predecessors"); else predecessors.push({ row, type, lagDays });
    }
    if (doc.rows[n]!.cells.slice(doc.header.length).some((x) => x.trim())) issues.push({ field: "", code: "IMPORT_EXTRA_CELLS" });
    rows.push({
      line: doc.rows[n]!.line, no: v.no || String(n + 1), parent, kind: kind ?? "task", name: v.name ?? "", description: v.description ?? "", ...(durationDays ? { durationDays } : {}), ...(effortMinutes === undefined ? {} : { effortMinutes }), ...(notBefore ? { notBefore } : {}),
      assignee: v.assignee ?? "", ...(priority ? { priority } : {}), predecessors, issues,
    });
  });
  return { rows, unknown: doc.header.filter((h, i) => h && !fields[i]), ignored: doc.header.filter((_h, i) => COMPUTED_PLAN_COLUMNS.includes(fields[i] ?? "")) };
}
const rankOf = (kind: Kind) => (kind === "phase" ? 1 : kind === "package" ? 2 : 3);
