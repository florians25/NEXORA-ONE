import type { MetadataOptions } from "sap/ui/core/Element";
import type RenderManager from "sap/ui/core/RenderManager";
import Control from "sap/ui/core/Control";
import { addDays } from "../service/dates";

export interface GanttRow { id: string; name: string; depth: number; kind: "phase" | "package" | "task" | "milestone"; start: string | null; end: string | null; progress: number; critical: boolean; late: boolean; done: boolean; movable: boolean; dates: string; state: string; person: string; baseStart?: string | null; baseEnd?: string | null }
export interface GanttEdge { from: string; to: string; type: string }
export interface GanttText { task: string; dates: string; state: string; today: string; due: string; months: string[] }

const ROW = 36, HEAD = 44, PIXELS: Record<string, number> = { day: 28, week: 10, month: 3.5 };
const diff = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * Balkenplan als echte Tabelle: Vorleseprogramme lesen Vorgang, Termine und Stand je Zeile, Sehende den Balken.
 * Tastatur: Pfeil hoch/runter wechselt die Zeile, Eingabe öffnet, Alt+Pfeil verschiebt um einen Tag, Alt+Umschalt+Pfeil ändert die Dauer.
 * Mit dem Zeiger lassen sich Balken ziehen und am rechten Rand verlängern. Der Server rechnet danach neu.
 * @namespace nexora.web.control
 */
export default class Gantt extends Control {
	static readonly metadata: MetadataOptions = {
		properties: {
			/** GanttRow[] in Anzeigereihenfolge */
			rows: { type: "object", defaultValue: null },
			/** GanttEdge[] */
			edges: { type: "object", defaultValue: null },
			/** GanttText */
			texts: { type: "object", defaultValue: null },
			/** arbeitsfreie Tage als JJJJ-MM-TT[] */
			freeDays: { type: "object", defaultValue: null },
			from: { type: "string", defaultValue: "" },
			to: { type: "string", defaultValue: "" },
			today: { type: "string", defaultValue: "" },
			due: { type: "string", defaultValue: "" },
			/** day, week oder month */
			zoom: { type: "string", defaultValue: "week" },
			caption: { type: "string", defaultValue: "" }
		},
		events: { open: { parameters: { id: { type: "string" } } }, move: { parameters: { id: { type: "string" }, days: { type: "int" } } }, resize: { parameters: { id: { type: "string" }, days: { type: "int" } } } }
	};
	private active = "";
	private drag: { id: string; bar: HTMLElement; x: number; resize: boolean; days: number; width: number } | undefined;
	private suppress = false;
	private scrolledFor = "";

	private get<T>(name: string) { return this.getProperty(name) as T; }
	private rows() { return this.get<GanttRow[] | null>("rows") ?? []; }

	static renderer = {
		apiVersion: 2,
		render(rm: RenderManager, gantt: Gantt) {
			const rows = gantt.rows(), texts = gantt.get<GanttText | null>("texts"), from = gantt.get<string>("from"), to = gantt.get<string>("to"), px = PIXELS[gantt.get<string>("zoom")] ?? PIXELS.week;
			rm.openStart("div", gantt).class("prjGantt").openEnd();
			if (!rows.length || !texts || !from) { rm.close("div"); return; }
			const width = Math.ceil((diff(from, to) + 1) * px), x = (day: string) => diff(from, day) * px;
			if (!rows.some((r) => r.id === gantt.active)) gantt.active = rows[0].id;
			rm.openStart("table").openEnd().openStart("caption").class("nxHidden").openEnd().text(gantt.get("caption")).close("caption");
			rm.openStart("thead").openEnd().openStart("tr").openEnd().openStart("th").attr("scope", "col").class("prjName").openEnd().text(texts.task).close("th");
			for (const label of [texts.dates, texts.state]) rm.openStart("th").attr("scope", "col").class("nxHidden").openEnd().text(label).close("th");
			rm.openStart("td").attr("aria-hidden", "true").class("prjAxis").style("min-width", `${width}px`).style("width", `${width}px`).style("height", `${HEAD}px`).openEnd();
			axis(rm, from, to, px, texts.months);
			gantt.drawing(rm, rows, x, px, width, texts);
			rm.close("td").close("tr").close("thead").openStart("tbody").openEnd();
			for (const r of rows) {
				rm.openStart("tr", `${gantt.getId()}-row-${r.id}`).class(`prjRow-${r.kind}`).openEnd().openStart("th").attr("scope", "row").class("prjName").openEnd();
				rm.openStart("button", `${gantt.getId()}-name-${r.id}`).attr("type", "button").attr("data-key", r.id).attr("tabindex", r.id === gantt.active ? "0" : "-1").attr("title", r.name).class("nxLink").style("padding-inline-start", `${r.depth * 0.875}rem`).openEnd().text(r.name).close("button").close("th");
				for (const value of [r.dates, r.state]) rm.openStart("td").class("nxHidden").openEnd().text(value).close("td");
				rm.openStart("td").attr("aria-hidden", "true").class("prjCell").openEnd();
				// Festgehaltener Planstand als dünner Strich unter dem Balken
				if (r.baseStart && r.baseEnd) {
					const left = Math.max(0, x(r.baseStart)), right = Math.min(width, x(r.baseEnd) + px);
					if (right > left) rm.openStart("span").class("prjBase").style("left", `${left}px`).style("width", `${right - left}px`).openEnd().close("span");
				}
				if (r.start && r.end) {
					const left = x(r.start), size = Math.max(4, x(r.end) - left + px);
					rm.openStart("span", `${gantt.getId()}-bar-${r.id}`).class("prjBar").class(`prjBar-${r.kind}`).attr("data-key", r.id).attr("title", `${r.name}\n${r.dates}\n${r.state}`);
					if (r.critical) rm.class("prjBarCritical");
					if (r.late) rm.class("prjBarLate");
					if (r.done) rm.class("prjBarDone");
					if (r.movable) rm.class("prjBarMovable").attr("data-move", "true");
					rm.style("left", `${r.kind === "milestone" ? left + px / 2 - 8 : left}px`);
					if (r.kind !== "milestone") rm.style("width", `${size}px`);
					rm.openEnd();
					if (r.kind !== "milestone") rm.openStart("i").style("width", `${r.progress}%`).openEnd().close("i");
					if (r.movable && r.kind === "task") rm.openStart("b").attr("data-grip", "true").openEnd().close("b");
					rm.close("span");
					rm.openStart("span").class("prjBarText").style("left", `${(r.kind === "milestone" ? left + px / 2 + 12 : left + size + 6)}px`).openEnd().text(r.kind === "milestone" ? r.name : [r.progress ? `${r.progress} %` : "", r.person].filter(Boolean).join(" · ")).close("span");
				}
				rm.close("td").close("tr");
			}
			rm.close("tbody").close("table").close("div");
		}
	};
	/** Arbeitsfreie Tage, heute, zugesagtes Ende und Abhängigkeiten hinter den Balken */
	private drawing(rm: RenderManager, rows: GanttRow[], x: (day: string) => number, px: number, width: number, texts: GanttText) {
		const height = rows.length * ROW, from = this.get<string>("from"), to = this.get<string>("to"), zoom = this.get<string>("zoom");
		const number = (tag: string, values: Record<string, number>) => { rm.openStart(tag); for (const [k, v] of Object.entries(values)) rm.attr(k, String(v)); return rm; };
		number("svg", { width, height }).class("prjLines").attr("focusable", "false").openEnd();
		if (zoom !== "month") for (const d of this.get<string[] | null>("freeDays") ?? []) if (d >= from && d <= to) number("rect", { x: x(d), y: 0, width: px, height }).class("prjFree").openEnd().close("rect");
		const index = new Map(rows.map((r, i) => [r.id, i]));
		for (const e of this.get<GanttEdge[] | null>("edges") ?? []) {
			const a = rows[index.get(e.from) ?? -1], b = rows[index.get(e.to) ?? -1];
			if (!a?.end || !b?.start || !a.start || !b.end) continue;
			const mid = (r: GanttRow) => x(r.start!) + px / 2;
			const x1 = a.kind === "milestone" ? mid(a) + (e.type[0] === "F" ? 8 : -8) : e.type[0] === "F" ? x(a.end) + px : x(a.start), x2 = b.kind === "milestone" ? mid(b) + (e.type[1] === "S" ? -8 : 8) : e.type[1] === "S" ? x(b.start) : x(b.end) + px;
			const y1 = index.get(a.id)! * ROW + ROW / 2, y2 = index.get(b.id)! * ROW + ROW / 2, out = e.type[0] === "F" ? 6 : -6, into = e.type[1] === "S" ? -8 : 8, half = y1 + Math.sign(y2 - y1) * (ROW / 2 - 2);
			const direct = e.type === "FS" && x2 + into >= x1 + out;
			rm.openStart("path").class("prjEdge").attr("d", direct ? `M${x1} ${y1}H${x2 + into}V${y2}H${x2}` : `M${x1} ${y1}h${out}V${half}H${x2 + into}V${y2}H${x2}`);
			if (a.critical && b.critical) rm.class("prjEdgeCritical");
			rm.openEnd().close("path");
			rm.openStart("path").class("prjArrow").attr("d", `M${x2} ${y2}l${into > 0 ? 5 : -5} -4v8z`);
			if (a.critical && b.critical) rm.class("prjEdgeCritical");
			rm.openEnd().close("path");
		}
		for (const [day, css, label] of [[this.get<string>("today"), "prjToday", texts.today], [this.get<string>("due"), "prjDue", texts.due]]) {
			if (!day || day < from || day > to) continue;
			const at = x(day) + (css === "prjDue" ? px : px / 2);
			number("line", { x1: at, x2: at, y1: 0, y2: height }).class(css).openEnd().openStart("title").openEnd().text(label).close("title").close("line");
		}
		rm.close("svg");
	}

	onAfterRendering() {
		const box = this.getDomRef() as HTMLElement | null, key = `${this.get<string>("from")}|${this.get<string>("zoom")}`;
		if (!box || this.scrolledFor === key || !this.get<string>("from")) return;
		this.scrolledFor = key;
		// Heute steht zu Beginn im ersten Drittel
		box.scrollLeft = Math.max(0, diff(this.get("from"), this.get("today")) * (PIXELS[this.get<string>("zoom")] ?? 10) - box.clientWidth / 3);
	}
	private focusRow(id: string) {
		const name = (key: string) => document.getElementById(`${this.getId()}-name-${key}`);
		name(this.active)?.setAttribute("tabindex", "-1");
		this.active = id;
		const next = name(id);
		next?.setAttribute("tabindex", "0");
		next?.focus();
	}
	onkeydown(event: { key: string; altKey: boolean; shiftKey: boolean; target: HTMLElement; preventDefault(): void; stopPropagation(): void }) {
		const id = event.target.closest?.("button[data-key]")?.getAttribute("data-key"), rows = this.rows(), at = rows.findIndex((r) => r.id === id);
		if (at < 0) return;
		const side = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
		if (event.altKey && side) {
			event.preventDefault(); event.stopPropagation();
			const r = rows[at];
			if (r.movable && (!event.shiftKey || r.kind === "task")) this.fireEvent(event.shiftKey ? "resize" : "move", { id, days: side });
			return;
		}
		const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 }[event.key];
		if (next === undefined || event.altKey) return;
		event.preventDefault(); event.stopPropagation();
		if (rows[next]) this.focusRow(rows[next].id);
	}
	onclick(event: { target: HTMLElement }) {
		if (this.suppress) { this.suppress = false; return; }
		const id = event.target.closest?.("[data-key]")?.getAttribute("data-key");
		if (id) { this.active = id; this.fireEvent("open", { id }); }
	}
	onmousedown(event: { button: number; clientX: number; target: HTMLElement; preventDefault(): void }) {
		const bar = event.target.closest?.("[data-move]") as HTMLElement | null;
		this.suppress = false;
		if (!bar || event.button) return;
		event.preventDefault();
		this.drag = { id: bar.getAttribute("data-key")!, bar, x: event.clientX, resize: !!event.target.closest("[data-grip]"), days: 0, width: bar.offsetWidth };
		document.addEventListener("mousemove", this.track);
		document.addEventListener("mouseup", this.release, { once: true });
	}
	private track = (event: MouseEvent) => {
		const d = this.drag!, px = PIXELS[this.get<string>("zoom")] ?? 10;
		d.days = Math.round((event.clientX - d.x) / px);
		if (d.resize) d.bar.style.width = `${Math.max(px, d.width + d.days * px)}px`;
		else d.bar.style.transform = d.days ? `translateX(${d.days * px}px)` : "";
	};
	private release = () => {
		document.removeEventListener("mousemove", this.track);
		const d = this.drag!;
		this.drag = undefined;
		d.bar.style.transform = "";
		if (d.resize) d.bar.style.width = `${d.width}px`;
		if (!d.days) return;
		this.suppress = true;
		this.fireEvent(d.resize ? "resize" : "move", { id: d.id, days: d.days });
	};
	exit() { document.removeEventListener("mousemove", this.track); document.removeEventListener("mouseup", this.release); }
}

/** Zwei Zeilen: Monate, darunter Tage oder Wochenanfänge */
function axis(rm: RenderManager, from: string, to: string, px: number, months: string[]) {
	const label = (css: string, left: number, text: string, width: number) => rm.openStart("span").class(css).style("left", `${left}px`).style("width", `${width}px`).openEnd().text(text).close("span");
	for (let day = from, i = 0; day <= to; i++) {
		const next = addDays(`${day.slice(0, 7)}-28`, 4).slice(0, 7) + "-01", end = next > to ? addDays(to, 1) : next, width = diff(day, end) * px;
		label("prjMonth", diff(from, day) * px, width > 100 ? `${months[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}` : width > 24 ? months[Number(day.slice(5, 7)) - 1].slice(0, 3) : "", width);
		day = end;
		if (i > 200) break;
	}
	for (let i = 0, day = from; day <= to && px >= 7; i++, day = addDays(from, i)) {
		if (px >= 20) label("prjDay", i * px, String(Number(day.slice(8))), px);
		else if (new Date(`${day}T00:00:00Z`).getUTCDay() === 1) label("prjDay", i * px, `${Number(day.slice(8))}.`, 7 * px);
	}
}
