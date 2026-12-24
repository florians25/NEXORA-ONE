import type UIComponent from "sap/ui/core/UIComponent";
import JSONModel from "sap/ui/model/json/JSONModel";
import { ApiError, request } from "./Api";

export interface ActiveTimer {
	id: string; version: number; orderId: string | null; taskId: string | null; projectId: string | null; projectItemId: string | null; costCenterId: string | null; projectNumber: string | null; projectTitle: string | null; activityTypeId: string; description: string; orderNumber: string | null; orderTitle: string | null; ticketNumber: string | null;
	ticketTitle: string | null; partner: string | null; paused: boolean; kind: "work" | "travel"; segmentStartedAt: string; workedSeconds: number; pausedSeconds: number; forgotten: boolean;
}
interface State { active: ActiveTimer | null; now: string; replayed?: boolean }
export interface TimerTarget { orderId?: string; taskId?: string; projectId?: string; projectItemId?: string; costCenterId?: string; activityTypeId?: string; kind?: "work" | "travel"; description?: string }

/** Auch ohne sicheren Kontext (Zugriff per http im eigenen Netz) eine UUID v4 */
export function newId(): string {
	if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
	const b = crypto.getRandomValues(new Uint8Array(16));
	b[6] = (b[6] & 15) | 64;
	b[8] = (b[8] & 63) | 128;
	return [...b].map((x, i) => ([4, 6, 8, 10].includes(i) ? "-" : "") + x.toString(16).padStart(2, "0")).join("");
}
const LAST_ACTIVITY = "nexora.lastActivity";

/** Ein Timer für die ganze Anwendung. Angezeigt wird immer die Differenz zu Serverzeitpunkten, nie ein lokaler Zähler. */
export default class Timer {
	readonly model = new JSONModel({ active: null, text: "", activities: [] });
	private skew = 0;
	private listeners: (() => void)[] = [];
	private static instances = new WeakMap<UIComponent, Timer>();

	static of(component: UIComponent): Timer {
		let timer = Timer.instances.get(component);
		if (!timer) {
			Timer.instances.set(component, timer = new Timer());
			component.setModel(timer.model, "timer");
			timer.watch();
		}
		return timer;
	}
	private watch() {
		setInterval(() => this.tick(), 1000);
		// Ein anderes Gerät kann den Timer bewegt haben
		document.addEventListener("visibilitychange", () => { if (!document.hidden) void this.refresh().catch(() => undefined); });
	}
	onChange(listener: () => void) { this.listeners.push(listener); }
	active() { return this.model.getProperty("/active") as ActiveTimer | null; }

	async refresh() { this.apply(await request<State>("GET", "/api/v1/time/timer")); }
	async activities(): Promise<{ ID: string; Name: string; Billable: boolean }[]> {
		const known = this.model.getProperty("/activities") as { ID: string; Name: string; Billable: boolean }[];
		if (known.length) return known;
		const { value } = await request<{ value: typeof known }>("GET", "/odata/v4/ActivityTypes?$filter=Active eq true&$select=ID,Name,Billable");
		this.model.setProperty("/activities", value);
		return value;
	}
	/** Zuletzt benutzte Leistungsart; für interne Zeit eine nicht abrechenbare */
	async defaultActivity(customer: boolean): Promise<string> {
		const list = await this.activities();
		const last = localStorage.getItem(`${LAST_ACTIVITY}.${customer}`);
		return (list.find((a) => a.ID === last) ?? list.find((a) => a.Billable === customer) ?? list[0])?.ID ?? "";
	}
	private apply(state: State) {
		this.skew = new Date(state.now).getTime() - Date.now();
		this.model.setProperty("/active", state.active);
		this.tick();
	}
	private tick() {
		const a = this.active();
		if (!a) { if (this.model.getProperty("/text")) this.model.setProperty("/text", ""); return; }
		const running = (Date.now() + this.skew - new Date(a.segmentStartedAt).getTime()) / 1000;
		const seconds = Math.max(0, Math.floor(a.paused ? a.workedSeconds : a.workedSeconds + running));
		const two = (n: number) => String(n).padStart(2, "0");
		this.model.setProperty("/text", `${Math.floor(seconds / 3600)}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}`);
	}

	/** Startet, oder wechselt, wenn bereits etwas läuft. */
	async start(target: TimerTarget) {
		const customer = !!(target.orderId || target.taskId || target.projectId);
		const activityTypeId = target.activityTypeId || await this.defaultActivity(customer);
		localStorage.setItem(`${LAST_ACTIVITY}.${customer}`, activityTypeId);
		await this.refresh();
		await this.send(this.active() ? "switch" : "start", { ...target, activityTypeId });
	}
	pause() { return this.send("pause"); }
	resume() { return this.send("resume"); }
	stop(more: { occurredAt?: string; description?: string } = {}) { return this.send("stop", more); }

	private async send(action: string, more: object = {}) {
		const active = this.active();
		const body = { id: newId(), action, ...(active && action !== "start" ? { entryId: active.id } : {}), ...more };
		for (let attempt = 1; ; attempt++) {
			try {
				this.apply(await request<State>("POST", "/api/v1/time/operations", body));
				break;
			} catch (e) {
				// Verbindung verloren: mit derselben UUID wiederholen, der Server führt sie höchstens einmal aus
				if (!(e instanceof ApiError) && attempt < 3) { await new Promise((r) => setTimeout(r, 500 * attempt)); continue; }
				if (e instanceof ApiError && ["TIMER_STATE", "TIMER_ACTIVE"].includes(e.code)) await this.refresh();
				throw e;
			}
		}
		this.listeners.forEach((l) => l());
	}
}
