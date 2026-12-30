import type { App } from "./app.ts";

// Statuszeile: laufende Uhr und was gerade offen ist. Fragt nur nach, solange jemand arbeitet; eine verlassene Sitzung soll ablaufen dürfen.

interface Timer { startedAt?: string; ticketNumber: string | null; orderNumber: string | null; description: string; paused?: boolean; segments?: { kind: string; startedAt: string; endedAt: string | null }[] }
const COUNTS = [
  { code: "TI", name: "Tickets", set: "Tickets", need: "ticket.read", filter: "Status ne 'closed' and Status ne 'cancelled' and Status ne 'rejected' and Status ne 'resolved'" },
  { code: "RP", name: "Reparaturen", set: "Repairs", need: "repair.read", filter: "Status ne 'closed' and Status ne 'cancelled' and Status ne 'handed_over'" },
  { code: "BV", name: "Bestellvorschläge", set: "PurchaseRequests", need: "stock.read", filter: "Status eq 'open'" },
];
/** Gearbeitete Minuten ohne Pausen */
export const worked = (t: Timer, now: number): number => (t.segments?.length ? t.segments.filter((x) => x.kind !== "break").reduce((n, x) => n + (x.endedAt ? Date.parse(x.endedAt) : now) - Date.parse(x.startedAt), 0) : t.startedAt ? now - Date.parse(t.startedAt) : 0) / 60_000;
/** Zeile unten rechts, ausgeschrieben: woran die Zeit läuft und wie lange schon */
export function tracked(t: Timer, paused: boolean, spent: number): string {
  const n = Math.floor(spent), long = n < 1 ? "" : n < 60 ? `${n} Min.` : `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")} Std.`, on = t.ticketNumber ? ` für Ticket ${t.ticketNumber}` : t.orderNumber ? ` für Auftrag ${t.orderNumber}` : t.description ? `: ${t.description}` : "";
  return `Zeiterfassung${on}, ${paused ? "Pause" : "läuft"}${long ? (paused ? ` nach ${long}` : ` seit ${long}`) : paused ? "" : ", gerade gestartet"}`;
}
export class Pulse {
  private counts = new Map<string, number>(); private timer: Timer | null = null; private at = 0; private api: unknown = null;
  async refresh(app: App): Promise<void> {
    const api = app.api;
    if (!api.session) return;
    this.at = Date.now();
    const [timer, ...counts] = await Promise.all([api.may("time.track") ? api.get<{ active: Timer | null }>("/api/v1/time/timer").catch(() => null) : null, ...COUNTS.map((c) => (api.may(c.need) ? api.list(c.set, { filter: c.filter, top: 1, count: true, select: "ID" }).then((r) => r.count).catch(() => null) : null))]);
    if (app.api !== api || !api.session) return;
    this.api = api; this.timer = timer?.active ?? null; this.counts.clear();
    COUNTS.forEach((c, i) => { const n = counts[i]; if (typeof n === "number") this.counts.set(c.code, n); });
    app.draw();
  }
  /** Von der Uhr aufgerufen */
  tick(app: App, touched: number) { if (app.api.session && !app.busy && Date.now() - this.at > 60_000 && Date.now() - touched < 120_000) void this.refresh(app); }
  line(app: App): { left: string; right: string } {
    if (this.api !== app.api) return { left: "", right: "" };
    const t = this.timer, paused = t && (t.paused ?? (t.segments?.length ? !t.segments.some((x) => !x.endedAt && x.kind !== "break") : false));
    return { left: COUNTS.filter((c) => this.counts.get(c.code)).map((c) => `${c.name} ${this.counts.get(c.code)!}`).join("   "), right: t ? tracked(t, Boolean(paused), worked(t, app.now().getTime())) : "" };
  }
}
