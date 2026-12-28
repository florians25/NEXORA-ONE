import DateRangeSelection from "sap/m/DateRangeSelection";
import type FlexBox from "sap/m/FlexBox";
import Label from "sap/m/Label";
import Select from "sap/m/Select";
import VBox from "sap/m/VBox";
import InvisibleText from "sap/ui/core/InvisibleText";
import Item from "sap/ui/core/Item";
import type BaseController from "../controller/BaseController";
import formatter from "../model/formatter";
import { request } from "./Api";
import { addDays, berlinDay } from "./dates";

/** Zeitraum einer Auswertung; beide Randtage zählen. Der Server prüft und rechnet mit denselben Regeln (modules/period.ts). */
export interface Period { preset: string; from: string; to: string }
interface Choice { preset: string; from?: string; to?: string }
const DAYS = ["7", "14", "30", "60", "90"], MAX_DAYS = 731;

const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v));
const length = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
export const validPeriod = (from: unknown, to: unknown) => isDay(from) && isDay(to) && length(from, to) >= 1 && length(from, to) <= MAX_DAYS;

/** Kalendertage einer Wahl. Der Zeitraum `ahead` blickt voraus statt zurück. */
export function periodOf({ preset, from, to }: Choice, ahead = false): Period {
	const today = berlinDay(), year = today.slice(0, 4);
	if (preset === "own") return { preset, from: from!, to: to! };
	if (preset === "year") return ahead ? { preset, from: today, to: `${year}-12-31` } : { preset, from: `${year}-01-01`, to: today };
	const days = preset === "12m" ? 365 : Number(preset);
	return ahead ? { preset, from: today, to: addDays(today, days) } : { preset, from: addDays(today, 1 - days), to: today };
}
/** „Letzte 14 Tage“, „Laufendes Jahr“ oder „01.03.2026 – 31.03.2026“ */
export function periodText(owner: BaseController, { preset, from, to }: Period, ahead = false): string {
	if (preset === "own") return owner.text("per.span", [formatter.day.call(owner, from), formatter.day.call(owner, to)]);
	if (preset === "year") return owner.text(ahead ? "per.restOfYear" : "itm.thisYear");
	return preset === "12m" ? owner.text("itm.last12m") : owner.text(ahead ? "per.next" : "per.last", [preset]);
}

export interface PeriodOptions {
	/** Name der Auswertung; die Wahl liegt unter `period:<name>` bei der Person */
	name: string;
	/** Bezeichnung für Vorleseprogramme oder, mit `label`, als sichtbare Beschriftung */
	about: string;
	label?: boolean;
	preset: string;
	ahead?: boolean;
	/** Zusätzliche Auswahl „Letzte 12 Monate“ */
	months?: boolean;
	/** Das Datumsfeld steht immer da und zeigt auch bei fester Auswahl die Tage; eine Eingabe dort schaltet auf „Eigener Zeitraum“ */
	dates?: boolean;
	changed: (period: Period) => void;
}

/** Auswahl eines Auswertungszeitraums. Sie bleibt je Person und Auswertung erhalten. */
export class PeriodPicker {
	value: Period;
	private readonly select: Select;
	private readonly range: DateRangeSelection;
	private readonly rangeBox: VBox;
	private readonly owner: BaseController;
	private readonly options: PeriodOptions;

	constructor(owner: BaseController, box: string, options: PeriodOptions) {
		this.owner = owner;
		this.options = options;
		const { ahead, about, label, dates } = options, id = (name: string) => owner.getView()!.createId(`${box}-${name}`), host = owner.byId(box) as FlexBox;
		this.value = periodOf({ preset: options.preset }, ahead);
		const texts = [...DAYS, "year", ...(options.months ? ["12m"] : [])].map((key) => new Item({ key, text: periodText(owner, { preset: key, from: "", to: "" }, ahead) }));
		this.select = new Select(id("preset"), { items: [...texts, new Item({ key: "own", text: owner.text("itm.ownPeriod") })], change: (event) => this.onPreset(event.getParameter("selectedItem")!.getKey()) });
		this.range = new DateRangeSelection(id("range"), { width: "16rem", change: (event) => this.onRange((event.getParameters() as { valid?: boolean }).valid !== false) });
		this.rangeBox = new VBox({ renderType: "Bare", items: [this.range] });
		if (label) {
			host.addItem(new VBox({ items: [new Label({ text: about, labelFor: this.select }), this.select] }));
			this.rangeBox.insertItem(new Label({ text: owner.text("per.range"), labelFor: this.range }), 0);
			host.addItem(this.rangeBox);
		} else {
			const hidden = (key: string) => new InvisibleText({ text: owner.text(key, [about]) }), [one, two] = [hidden("per.of"), hidden("per.rangeOf")];
			this.select.addAriaLabelledBy(one);
			this.range.addAriaLabelledBy(two);
			for (const control of [one, two, this.select, this.rangeBox]) host.addItem(control);
		}
		if (!dates) this.rangeBox.setVisible(false);
		this.show(this.value);
	}

	/** Zeigt einen Zeitraum, ohne ihn zu speichern */
	show(period: Period) {
		this.value = period;
		this.select.setSelectedKey(period.preset);
		const local = (day: string) => { const [y, m, d] = day.split("-").map(Number); return new Date(y, m - 1, d); };
		this.range.setValueState("None");
		this.range.setDateValue(local(period.from) as never);
		this.range.setSecondDateValue(local(period.to) as never);
		if (!this.options.dates) this.rangeBox.setVisible(period.preset === "own");
	}
	/** Zuletzt gewählter Zeitraum; Unlesbares ergibt die Vorgabe */
	async load(): Promise<Period> {
		const { value } = await request<{ value: Choice | null }>("GET", `/api/v1/me/preferences/period:${this.options.name}`);
		const known = value && (value.preset === "own" ? validPeriod(value.from, value.to) : [...DAYS, "year", "12m"].includes(value.preset));
		const period = periodOf(known ? value : { preset: this.options.preset }, this.options.ahead);
		this.show(period);
		return period;
	}

	private onPreset(preset: string) {
		// „Eigener Zeitraum“ beginnt mit den bisherigen Tagen
		void this.save(preset === "own" ? { ...this.value, preset } : periodOf({ preset }, this.options.ahead));
	}
	private onRange(valid: boolean) {
		const iso = (d: Date | null) => (d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : "");
		const from = iso(this.range.getDateValue() as Date | null), to = iso(this.range.getSecondDateValue() as Date | null) || from;
		const wrong = !valid || !isDay(from) || length(from, to) < 1 ? "per.invalid" : length(from, to) > MAX_DAYS ? "per.tooLong" : "";
		this.range.setValueState(wrong ? "Error" : "None").setValueStateText(wrong && this.owner.text(wrong));
		if (!wrong) void this.save({ preset: "own", from, to });
	}
	private async save(period: Period) {
		const before = this.value, value: Choice = period.preset === "own" ? period : { preset: period.preset };
		this.show(period);
		if (await this.owner.run(() => request("PUT", `/api/v1/me/preferences/period:${this.options.name}`, { value }))) this.options.changed(period);
		else this.show(before);
	}
}
