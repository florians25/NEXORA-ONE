import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import type { TrendSeries } from "../control/TrendLines";
import ctlFormatter, { type Change } from "../model/ctlFormatter";
import { request } from "../service/Api";
import FinanceBase from "./FinanceBase";
import { ensureConfirmed } from "nexora/ui/service/stepUp";
import type { Option } from "./RecordDialog";

export const C = "/api/v1/controlling";
export type Figures = Record<string, string | null>;
export interface Headline {
	figures: Figures; issues: { unrated: number; uncosted: number }; compared: { from: string; to: string; figures: Figures; changes: Record<string, Change | null> };
	plan: { figures: Figures; changes: Record<string, Change | null> } | null; months: (Figures & { month: string })[]; range: { from: string; to: string };
}
export interface Period { preset: string; from: string; to: string; basis: string; compare: string }
export interface Options { partners: Item[]; contracts: Item[]; projects: Item[]; costCenters: Item[]; products: Item[]; productGroups: Item[]; people: Item[] }
interface Item { id: string; name: string }
export const PRESETS = ["month", "last_month", "quarter", "last_quarter", "year", "last_year", "last_12"];
/** Kennzahlen der Übersichtstabelle; mit Sprung zu den Belegen, wo es welche gibt */
const FIGURES = ["revenue", "advance", "material", "external", "gross_profit", "labour", "contribution", "contribution_percent", "overhead", "hours", "labour_internal", "hours_internal"];
/** Seite zum Originalbeleg je Belegart */
const DOCUMENT: Record<string, string> = { invoice: "finInvoice", service_order: "order", ticket: "ticket", project: "project", delivery: "delivery", supplier_invoice: "supplierInvoice", contract: "contract", purchase_order: "purchaseOrder", sales_order: "salesOrder", opportunity: "opportunity" };

/** Volle Kalendermonate, wie ctlRange im Server */
export function presetRange(preset: string, today: string): { from: string; to: string } {
	const [y, m] = today.split("-").map(Number), month = y * 12 + m - 1, quarter = month - ((m - 1) % 3), year = y * 12;
	const [start, length] = ({ month: [month, 1], last_month: [month - 1, 1], quarter: [quarter, 3], last_quarter: [quarter - 3, 3], year: [year, 12], last_year: [year - 12, 12], last_12: [month - 11, 12] } as Record<string, [number, number]>)[preset] ?? [month, 1];
	const day = (index: number, d: number) => new Date(Date.UTC(Math.floor(index / 12), index % 12, d)).toISOString().slice(0, 10);
	return { from: day(start, 1), to: day(start + length, 0) };
}
const isDay = (v: string | undefined) => /^\d{4}-\d\d-\d\d$/.test(v ?? "");

/**
 * Gemeinsames der Controllingseiten: Zeitraum in der Adresse, Kennzahlentabelle, Sprung zu Belegen und Details.
 * @namespace nexora.web.controller
 */
export default abstract class CtlBase extends FinanceBase {
	cf = ctlFormatter;
	private lists: Promise<Options> | undefined;

	/** Liest den Zeitraum aus der Adresse; ohne Angabe der laufende Monat gegen den Vormonat nach Leistungszeitraum */
	protected period(query: Record<string, string>, fallback = "month"): Period {
		const own = query.preset === "own" && isDay(query.from) && isDay(query.to) && query.from <= query.to, preset = own ? "own" : PRESETS.includes(query.preset) ? query.preset : fallback;
		return { preset, ...(own ? { from: query.from, to: query.to } : presetRange(preset, this.today())), basis: query.basis === "booking" ? "booking" : "service", compare: query.compare === "year" ? "year" : "previous" };
	}
	protected periodQuery(p: Period): Record<string, string> { return { preset: p.preset, ...(p.preset === "own" ? { from: p.from, to: p.to } : {}), ...(p.basis === "booking" ? { basis: p.basis } : {}), ...(p.compare === "year" ? { compare: p.compare } : {}) }; }
	protected current() { return this.json("q").getData() as Period; }
	protected search(extra: Record<string, string> = {}, compare = true) { const { from, to, basis, compare: mode } = this.current(); return new URLSearchParams({ from, to, basis, ...(compare ? { compare: mode } : {}), ...extra }).toString(); }
	/** Jede Seite legt fest, wohin ein geänderter Zeitraum führt */
	protected abstract applyPeriod(query: Record<string, string>): void;
	onPeriod() { this.applyPeriod(this.periodQuery(this.current())); }
	onDates(event: Event<{ valid?: boolean }>) {
		const { from, to } = this.current();
		if (event.getParameter("valid") === false || !isDay(from) || !isDay(to) || from > to) return;
		this.json("q").setProperty("/preset", "own");
		this.onPeriod();
	}

	protected loadOptions(): Promise<Options> { return (this.lists ??= request<Options>("GET", `${C}/options`)); }
	protected pick(list: Item[], none = this.text("view.all")): Option[] { return [{ key: "", text: none }, ...list.map((x) => ({ key: x.id, text: x.name }))]; }
	protected figureRows(h: Headline) {
		return FIGURES.filter((k) => k !== "advance" || h.figures.advance !== "0.00" || h.compared.figures.advance !== "0.00")
			.map((key) => ({ key, value: h.figures[key], before: h.compared.figures[key], change: h.compared.changes[key], plan: h.plan?.figures[key] ?? null, planChange: h.plan?.changes[key] ?? null, lines: key !== "contribution_percent", strong: ["revenue", "gross_profit", "contribution"].includes(key) }));
	}
	protected trend(label: string, slot: 1 | 2, values: (string | null)[]): TrendSeries { return { css: `nxFill${slot}`, line: `ctlLine${slot}`, label, values: values.map((v) => Number(v ?? 0)), texts: values.map((v) => this.ff.money(v)) }; }
	protected headlineView(h: Headline) {
		return {
			...h, figureRows: this.figureRows(h), comparedText: this.text("ctl.comparedWith", [this.ff.period(h.compared.from, h.compared.to)]), rangeText: this.ff.period(h.range.from, h.range.to),
			trendLabels: h.months.map((m) => this.ff.month(m.month)), trendSeries: [this.trend(this.text("ctl.m.revenue"), 1, h.months.map((m) => m.revenue)), this.trend(this.text("ctl.m.contribution"), 2, h.months.map((m) => m.contribution))]
		};
	}
	/** Bezug der Seite, der beim Sprung zu den Belegen als Filter mitgeht */
	protected scope(): Record<string, string> { return {}; }
	protected toLines(metric: string) { this.router().navTo("ctlLines", { "?query": { ...this.periodQuery(this.current()), metric, ...this.scope() } }); }
	onFigure(event: Event<object, Control>) { this.toLines(event.getSource().getBindingContext("d")!.getProperty("key") as string); }
	protected toDetail(type: string, id: string | null) { if (id) this.router().navTo("ctlDetail", { type, id, "?query": this.periodQuery(this.json("q") ? this.current() : this.period({})) }); }
	onDetail(event: { getSource(): Control }) { const source = event.getSource(); this.toDetail(String(source.data("type")), source.data("id") as string | null); }
	protected go(route: string, query: Record<string, string> = {}) { this.router().navTo(route, Object.keys(query).length ? { "?query": query } : {}); }
	protected openDocument(type: string, id: string | null) { if (id && DOCUMENT[type]) this.router().navTo(DOCUMENT[type], { id }); }
	onDocument(event: { getSource(): Control }) { const source = event.getSource(); this.openDocument(String(source.data("type")), source.data("id") as string | null); }
	/** Zahl ohne Währungszeichen für dichte Tabellen; null und leer als Strich */
	protected plain(value: string | null | undefined) { return !value || /^-?0(\.0+)?$/.test(value) ? "–" : this.ff.money(value).replace(/\s?€/, ""); }
	/** Letzter abgeschlossener Monat, solange die Adresse keinen nennt */
	protected monthOf(query: Record<string, string>) { return /^20\d\d-(0[1-9]|1[0-2])$/.test(query.month ?? "") ? query.month : presetRange("last_month", this.today()).from.slice(0, 7); }
	/** Tabellen verlassen das System nur nach erneuter Bestätigung der Anmeldung */
	protected async download(url: string) {
		let ok = false;
		await this.run(async () => { ok = await ensureConfirmed(); });
		if (ok) await this.openFile(url);
	}
	onCockpit() { this.go("controlling"); }
}
