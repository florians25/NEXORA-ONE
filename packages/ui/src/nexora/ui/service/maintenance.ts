/** Wartung: angekündigt, gerade im Gang oder mit einer neuen Version beendet; `down`: Störung, die Anwendung antwortet nicht */
export interface Maintenance { state: "none" | "planned" | "now" | "down" | "updated"; at: string | null; text: string }

const URL = "/api/v1/maintenance";
const SLOW = 60_000, FAST = 4_000;
let current: Maintenance = { state: "none", at: null, text: "" };
let started = false, version: string | undefined, timer: ReturnType<typeof setTimeout> | undefined, waiting: (() => void)[] = [];
const listeners = new Set<() => void>();

export const maintenance = () => current;
export const subscribeMaintenance = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

function set(next: Maintenance) {
	if (next.state === current.state && next.at === current.at && next.text === current.text) return;
	current = next;
	for (const listener of listeners) listener();
}
const away = () => current.state === "now" || current.state === "down";
/** Antwortet der Proxy anstelle der Anwendung? Fehler der Anwendung selbst tragen immer einen eigenen Code. */
export function outageOf(status: number, code?: string): "now" | "down" | undefined {
	if (status === 503 && code === "MAINTENANCE") return "now";
	return [502, 503, 504].includes(status) && (!code || code === "UNAVAILABLE") ? "down" : undefined;
}
const installed = () => fetch("/api/v1/version").then((r) => (r.ok ? r.text() : undefined), () => undefined);

async function check() {
	clearTimeout(timer);
	const res = await fetch(URL, { cache: "no-store" }).catch(() => undefined);
	const data = await res?.json().catch(() => undefined) as (Maintenance & { error?: { code: string } }) | undefined;
	if (res?.ok && data?.state) {
		const back = away();
		if (back) { const go = waiting; waiting = []; for (const done of go) done(); }
		const now = back && version ? await installed() : undefined;
		// Die offene Seite stammt noch aus der alten Version; neu geladen wird erst, wenn alles gesichert ist
		if (now && now !== version) set({ state: "updated", at: null, text: "" });
		else if (current.state !== "updated" || data.state === "planned") set({ state: data.state, at: data.at, text: data.text });
	} else if (res) {
		const state = outageOf(res.status, data?.error?.code);
		if (state) set({ state, at: null, text: "" });
	}
	// Alles andere, etwa eine kurze Netzstörung, ändert den Stand nicht
	timer = setTimeout(() => { if (document.hidden && !away()) schedule(); else void check(); }, away() ? FAST : SLOW);
}
function schedule() { clearTimeout(timer); timer = setTimeout(() => void check(), SLOW); }

/** Einmal beim Start der Oberfläche; `signedIn`: die Version lässt sich nur angemeldet abfragen */
export async function startMaintenance(signedIn: boolean) {
	if (started) return;
	started = true;
	document.addEventListener("visibilitychange", () => { if (!document.hidden) void check(); });
	if (signedIn) version = await installed();
	await check();
}
/** Zeigt das Wartefenster und kehrt zurück, sobald die Anwendung wieder antwortet. */
export function untilBack(state: "now" | "down"): Promise<void> {
	const done = new Promise<void>((resolve) => { waiting.push(resolve); });
	set({ state, at: null, text: "" });
	clearTimeout(timer);
	timer = setTimeout(() => void check(), FAST);
	return done;
}
/** Uhrzeit, an anderen Tagen mit Datum */
export function maintenanceTime(at: string, language: string): string {
	const date = new Date(at), today = date.toDateString() === new Date().toDateString();
	return new Intl.DateTimeFormat(language, today ? { timeStyle: "short" } : { dateStyle: "short", timeStyle: "short" }).format(date);
}
