import type Control from "sap/ui/core/Control";
import { ApiError, request } from "../service/Api";
import CtlBase, { C } from "./CtlBase";
import { decimal, input } from "./FinanceBase";

interface Step { key: string; value: string; unit: string; percent: string | null; sum: boolean }
interface Hint { code: string; hourly?: string; minimum?: string; validFrom?: string }
interface Result { hints: Hint[]; steps: Step[]; labour: string; cost: string; sales: string; marginPercent: string | null; internal: { rate: string; validFrom: string; own: boolean; toLabour: string; toCost: string } | null }
type Numbers = Record<(typeof FIELDS)[number], string>;
interface Scheme extends Numbers { id: string; etag: string; name: string; qualificationId: string | null; qualification: string | null; note: string; result: Result }
interface Form extends Numbers { id: string; etag: string; name: string; qualificationId: string; note: string }
const FIELDS = ["salary", "social", "workdays", "vacation", "sick", "holidays", "hoursPerDay", "productive", "overhead", "profit"] as const, U = `${C}/rate-schemes`;

/**
 * Stundensatz-Kalkulation: gespeicherte Schemata mit sichtbarem Rechenweg und Vergleich zum internen Satz.
 * @namespace nexora.web.controller
 */
export default class CtlRates extends CtlBase {
	private saved = "";
	private turn = 0;

	onInit() {
		this.setJson("d", { loading: true, schemes: [], qualifications: [], steps: [], kpis: [], state: {}, write: false, dirty: false, hasForm: false });
		this.setJson("x", {});
		this.onRoute("ctlRates", (_args, query) => void this.load(query.id));
	}
	protected applyPeriod() { void this.load(); }
	private form() { return this.json("x").getData() as Form; }
	private async load(id?: string) {
		const model = this.json("d");
		model.setProperty("/loading", true);
		await this.run(async () => {
			const d = await request<{ value: Scheme[]; qualifications: { id: string; name: string }[] }>("GET", U), chosen = d.value.find((s) => s.id === id) ?? d.value[0];
			this.patch(model, { schemes: d.value, qualifications: this.pick(d.qualifications, this.text("ctl.rate.anyRole")), write: this.may("controlling.write") });
			if (chosen) this.edit(chosen); else this.blank();
		});
		model.setProperty("/loading", false);
	}
	private edit(s: Scheme) {
		this.turn++;
		this.json("x").setData({ id: s.id, etag: s.etag, name: s.name, qualificationId: s.qualificationId ?? "", note: s.note, ...Object.fromEntries(FIELDS.map((f) => [f, input(s[f]) || "0"])) });
		this.saved = JSON.stringify(this.form());
		this.patch(this.json("d"), { dirty: false, state: {}, hasForm: true });
		this.show(s.result);
	}
	private blank() {
		this.turn++;
		this.json("x").setData({ id: "", etag: "", name: "", qualificationId: "", note: "", ...Object.fromEntries(FIELDS.map((f) => [f, ""])) });
		this.saved = JSON.stringify(this.form());
		this.patch(this.json("d"), { dirty: false, state: {}, steps: [], kpis: [], internal: "", hints: "", hasForm: this.may("controlling.write") });
	}
	onScheme(event: { getSource(): Control }) { const { id } = this.row<Scheme>(event, "d"); void this.leave().then((ok) => { if (ok) this.router().navTo("ctlRates", { "?query": { id } }, true); }); }
	onNew() { void this.leave().then((ok) => { if (ok) this.blank(); }); }
	private async leave() { return !this.json("d").getProperty("/dirty") || this.confirm(this.text("ctl.rate.leaveAsk"), this.text("ctl.rate.leave")); }
	/** Zahlen der Maske als exakte Zeichenketten; unvollständige Angaben werden am Feld markiert */
	private numbers(mark: boolean): Numbers | undefined {
		const values = Object.fromEntries(FIELDS.map((f) => [f, decimal(this.form()[f])])), bad = FIELDS.filter((f) => values[f] === undefined || values[f]!.startsWith("-"));
		this.json("d").setProperty("/state", Object.fromEntries(bad.filter((f) => mark || this.form()[f] !== "").map((f) => [f, this.text(this.form()[f] === "" ? "fin.required" : "fin.number")])));
		return bad.length ? undefined : (values as Numbers);
	}
	onInput() {
		this.json("d").setProperty("/dirty", JSON.stringify(this.form()) !== this.saved);
		const values = this.numbers(false), turn = ++this.turn;
		if (!values) { this.patch(this.json("d"), { steps: [], kpis: [], internal: "", hints: "" }); return; }
		void request<Result>("POST", `${U}/calculate`, { ...values, qualificationId: this.form().qualificationId || null }).then((r) => { if (turn === this.turn) this.show(r); }, (e: unknown) => { if (turn === this.turn) this.fail(e); });
	}
	/** Fehler am Feld statt als Dialog, solange der Server sie einem Feld zuordnet */
	private fail(e: unknown) {
		const known = e instanceof ApiError ? e.details.filter((x) => (FIELDS as readonly string[]).includes(x.target ?? "")) : [];
		if (!known.length) { this.showError(e); return; }
		this.patch(this.json("d"), { state: Object.fromEntries(known.map((x) => [x.target!, x.message])), steps: [], kpis: [], internal: "", hints: "" });
	}
	private show(r: Result) {
		const unit = (s: Step) => (s.unit === "money" ? this.ff.money(s.value) : `${this.ff.quantity(s.value)}\u00a0${this.text(s.unit === "days" ? "ctl.days" : "ctl.hours")}`), rate = (key: string, value: string, hint: string) => ({ label: this.text(key), value: this.ff.money(value), hint, state: "None" }), i = r.internal;
		this.patch(this.json("d"), {
			steps: r.steps.map((s) => ({ ...s, name: this.text(`ctl.step.${s.key}`), valueText: unit(s), percentText: s.percent === null ? "" : this.cf.percent(s.percent) })),
			kpis: [rate("ctl.rate.labour", r.labour, this.text("ctl.rate.labourHint")), rate("ctl.rate.cost", r.cost, this.text("ctl.rate.costHint")), rate("ctl.rate.sales", r.sales, r.marginPercent === null ? "" : this.text("ctl.rate.margin", [this.cf.percent(r.marginPercent)])), ...(i ? [{ ...rate("ctl.rate.internal", i.rate, this.text(i.own ? "ctl.rate.ofRole" : "ctl.rate.general", [this.ff.day(i.validFrom)])), state: i.toLabour.startsWith("-") ? "Warning" : "None" }] : [])],
			hints: r.hints.map((h) => (h.code === "MINIMUM_WAGE" ? this.text("ctl.rate.minimumWage", [this.ff.money(h.hourly!), this.ff.money(h.minimum!), this.ff.day(h.validFrom!)]) : this.text("ctl.rate.workingTime"))).join(" "),
			internal: i ? this.text(i.toLabour.startsWith("-") ? "ctl.rate.below" : "ctl.rate.above", [this.cf.signed(i.toLabour), this.cf.signed(i.toCost)]) : this.text("ctl.rate.noInternal"), internalState: i?.toLabour.startsWith("-") ? "Warning" : "Information"
		});
	}
	async onSave() {
		const x = this.form(), values = this.numbers(true);
		if (!x.name.trim()) this.json("d").setProperty("/state/name", this.text("fin.required"));
		if (!values || !x.name.trim()) return;
		const body = { ...values, name: x.name, qualificationId: x.qualificationId || null, note: x.note };
		let id = x.id;
		try { if (id) await request("PUT", `${U}/${id}`, body, { "If-Match": x.etag }); else id = (await request<{ id: string }>("POST", U, body)).id; } catch (e) { this.fail(e); return; }
		this.toast();
		await this.load(id);
	}
	onCopy() { const x = this.form(); this.json("x").setData({ ...x, id: "", etag: "", name: this.text("ctl.rate.copyOf", [x.name]).slice(0, 100) }); this.json("d").setProperty("/dirty", true); }
	async onDelete() {
		const x = this.form();
		if (!(await this.confirm(this.text("ctl.deleteAsk", [x.name]), this.text("delete")))) return;
		if (await this.run(() => request("DELETE", `${U}/${x.id}`, undefined, { "If-Match": x.etag }))) { this.toast("ctl.deleted"); await this.load(); }
	}
	onRates() { this.go("projectSettings"); }
}
