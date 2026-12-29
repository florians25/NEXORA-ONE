import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { request } from "../service/Api";
import { P } from "./DocBase";
import { match, type List, type Versioned } from "./FinanceBase";
import DocTabs, { type Tab } from "./DocTabs";
import { openPaper, type Paper } from "./DocPapers";
import { toInstant, toLocal, type Field, type Option, type Values } from "./RecordDialog";

interface Processor extends Versioned { name: string }
interface Period { area: string; days: number | null; min: number; max: number }
interface Replay extends Versioned { number: string }
interface Processing extends Versioned { name: string; processors: { id: string; name: string }[] }
const CHANNELS = ["email", "letter", "phone", "portal", "personal"], KINDS = ["access", "rectification", "erasure", "restriction", "portability", "objection"];

/**
 * Datenschutzzentrale: Anfragen, Vorfälle, Verzeichnis, Dienstleister, Vorlagen, Einwilligungen, Löschfristen.
 * @namespace nexora.web.controller
 */
export default class Privacy extends DocTabs {
	protected route = "privacy";
	protected tabs: Tab[] = [["requests", "PrvRequests"], ["incidents", "PrvIncidents"], ["processing", "PrvProcessing"], ["processors", "PrvProcessors"], ["papers", "PrvPapers"], ["consents", "PrvConsents"], ["periods", "PrvPeriods"]].map(([key, fragment]) => ({ key, permission: "privacy.manage", fragment }));

	onInit() { this.start({ open: "open", o: {}, requests: [], incidents: [], processing: [], processors: [], papers: [], consents: [], periods: {}, replays: [] }); }
	protected async fetch(tab: string) {
		if (tab === "periods") {
			const [o, periods, { value }] = await Promise.all([request<object>("GET", `${P}/overview`), request<object>("GET", `${P}/periods`), request<List<Replay>>("GET", `${P}/replays`)]);
			this.set({ o, periods, replays: value });
			return false;
		}
		const [o, { value }] = await Promise.all([request<object>("GET", `${P}/overview`), request<List<object>>("GET", `${P}/${tab}`)]);
		this.set({ o, [tab]: value });
		return false;
	}
	onKpi(event: { getSource(): { data(key: string): unknown } }) { this.router().navTo("privacy", { "?query": { tab: String(event.getSource().data("tab")) } }); }

	// ── Anfragen und Vorfälle ──
	onRequest() {
		void this.ask({
			title: this.text("doc.newRequest"), page: true, data: { kind: "access", personName: "", email: "", receivedOn: this.today(), channel: "email", description: "" },
			fields: [
				{ name: "kind", group: "mc.g.request", label: "doc.requestKind", type: "select", required: true, options: this.options("doc.request.", KINDS) }, { name: "personName", label: "doc.personName", required: true }, { name: "email", label: "email" },
				{ name: "receivedOn", group: "mc.g.receipt", label: "doc.receivedOn", type: "date", required: true }, { name: "channel", label: "doc.channelLabel", type: "select", required: true, options: this.options("doc.channel.", CHANNELS) }, { name: "description", label: "description", type: "area", maxLength: 5000 }
			],
			save: async (v) => { const { id } = await request<{ id: string }>("POST", `${P}/requests`, v.email ? pick(v, ["kind", "personName", "email", "receivedOn", "channel", "description"]) : pick(v, ["kind", "personName", "receivedOn", "channel", "description"])); this.router().navTo("privacyRequest", { id }); }
		});
	}
	onIncident() {
		void this.ask({
			title: this.text("doc.newIncident"), page: true, data: { hint: this.text("doc.clockHint"), title: "", role: "controller", knownAt: toLocal(Date.now()), occurredAt: "", description: "" },
			fields: [
				{ name: "hint", label: "fin.important", type: "strip" }, { name: "title", group: "mc.g.incident", label: "doc.title", required: true }, { name: "knownAt", label: "doc.knownAt", type: "datetime", required: true }, { name: "occurredAt", label: "doc.occurredAt", type: "datetime" },
				{ name: "role", group: "mc.g.classification", label: "doc.roleLabel", type: "select", required: true, options: this.options("doc.role.", ["controller", "processor"]) }, { name: "description", label: "description", type: "area", maxLength: 10000 }
			],
			save: async (v) => { const { id } = await request<{ id: string }>("POST", `${P}/incidents`, { title: v.title, role: v.role, description: v.description ?? "", knownAt: toInstant(v.knownAt), occurredAt: toInstant(v.occurredAt) ?? null }); this.router().navTo("privacyIncident", { id }); }
		});
	}
	onOpenRequest(event: ListItemBase$PressEvent) { this.router().navTo("privacyRequest", { id: this.row<Versioned>(event, "d").id }); }
	onOpenIncident(event: ListItemBase$PressEvent) { this.router().navTo("privacyIncident", { id: this.row<Versioned>(event, "d").id }); }
	/** Nach dem Einspielen einer Datensicherung erneut anzuwenden */
	onErasures() { void this.openFile(`${P}/erasures`); }

	// ── Register ──
	private register(path: string, title: string, fields: Field[], defaults: Values, x?: Versioned) {
		const names = fields.map((f) => f.name), data = Object.fromEntries(names.map((n) => [n, (x as Values | undefined)?.[n] ?? defaults[n] ?? ""]));
		this.after(this.ask({
			title, fields, data,
			// Leere Datums- und Auswahlfelder bedeuten "nicht angegeben"
			save: (v) => { const body = Object.fromEntries(names.map((n) => [n, v[n] === "" && (n.endsWith("On") || n === "transferBasis") ? null : (v[n] ?? "")])); return x ? request("PATCH", `${P}/${path}/${x.id}`, body, match(x)) : request("POST", `${P}/${path}`, body); }
		}));
	}
	private editProcessing(x?: Processing) {
		const area = (name: string): Field => ({ name, label: `doc.f.${name}`, type: "area", maxLength: 1000 });
		this.register("processing", this.text(x ? "doc.editProcessing" : "doc.newProcessing"), [
			{ name: "name", group: "mc.g.basics", label: "name", required: true }, { name: "role", label: "doc.roleLabel", type: "select", required: true, options: this.options("doc.role.", ["controller", "processor"]) }, area("purpose"), { name: "legalBasis", label: "doc.f.legalBasis", maxLength: 1000 }, area("dataSubjects"), area("dataCategories"), area("recipients"), area("retention"), area("measures"),
			{ name: "contact", group: "mc.g.state", label: "doc.f.contact", maxLength: 500 }, { name: "status", label: "status", type: "select", options: this.options("doc.entry.", ["draft", "active", "ended"]) }, { name: "nextReviewOn", label: "doc.nextReview", type: "date" }
		], { role: "controller", status: "draft" }, x);
	}
	onNewProcessing() { this.editProcessing(); }
	onEditProcessing(event: { getSource(): unknown }) { this.editProcessing(this.row<Processing>(event, "d")); }
	onReview(event: { getSource(): unknown }) {
		const x = this.row<Processing>(event, "d");
		void this.confirm(this.text("doc.reviewConfirm", [x.name]), this.text("doc.review")).then((ok) => { if (ok) this.after(this.run(() => request("POST", `${P}/processing/${x.id}/review`, undefined, match(x)))); });
	}
	onAssign(event: { getSource(): unknown }) {
		const x = this.row<Processing>(event, "d");
		void (async () => {
			let options: Option[] = [];
			if (!(await this.run(async () => { options = (await request<List<Processor>>("GET", `${P}/processors`)).value.map((o) => ({ key: o.id, text: o.name })); }))) return;
			if (!options.length) { this.toast("doc.noProcessors"); return; }
			this.after(this.ask({ title: `${this.text("doc.processors")}: ${x.name}`, data: { ids: x.processors.map((o) => o.id) }, fields: [{ name: "ids", label: "doc.processors", type: "multi", options }], save: (v) => request("PUT", `${P}/processing/${x.id}/processors`, { ids: v.ids }, match(x)) }));
		})();
	}
	private editProcessor(x?: Processor) {
		this.register("processors", this.text(x ? "doc.editProcessor" : "doc.newProcessor"), [
			{ name: "name", label: "name", required: true }, { name: "service", label: "doc.f.service", maxLength: 500 }, { name: "dataCategories", label: "doc.f.dataCategories", type: "area", maxLength: 1000 }, { name: "country", group: "mc.g.place", label: "doc.f.country", hint: "doc.countryHint", maxLength: 2 },
			{ name: "thirdCountry", label: "doc.f.thirdCountry", type: "check", hint: "doc.thirdCountryHint" }, { name: "transferBasis", label: "doc.f.transferBasis", type: "select", visible: "!!${r>/thirdCountry}", options: [{ key: "", text: "–" }, ...this.options("doc.transfer.", ["adequacy", "scc", "bcr", "exception"])] },
			{ name: "transferNote", label: "doc.f.transferNote", type: "area", visible: "!!${r>/thirdCountry}", maxLength: 1000 }, { name: "contractSignedOn", group: "mc.g.state", label: "doc.f.contractSignedOn", type: "date" }, { name: "status", label: "status", type: "select", options: this.options("doc.entry.", ["planned", "active", "ended"]) }, { name: "nextReviewOn", label: "doc.nextReview", type: "date" }
		], { country: "DE", thirdCountry: false, status: "planned" }, x);
	}
	onNewProcessor() { this.editProcessor(); }
	onEditProcessor(event: { getSource(): unknown }) { this.editProcessor(this.row<Processor>(event, "d")); }

	// ── Vorlagen ──
	onPaper(event: { getSource(): unknown }) { this.after(openPaper(this, this.row<Paper>(event, "d"))); }
	onFilePaper(event: { getSource(): unknown }) { const x = this.row<Paper>(event, "d"); this.after(this.run(() => request("POST", `${P}/papers/${x.id}/file`, undefined, match(x))), "doc.generated"); }
	onPaperDocument(event: { getSource(): unknown }) { this.router().navTo("document", { id: this.row<Paper>(event, "d").documentId! }); }

	// ── Einwilligungen ──
	onConsent() {
		const names = ["personName", "purpose", "wording", "channel", "evidence", "grantedOn"];
		this.after(this.ask({
			title: this.text("doc.newConsent"), data: { personName: "", email: "", partnerId: "", purpose: "", wording: "", channel: "web", evidence: "", grantedOn: this.today() },
			fields: [
				{ name: "personName", group: "mc.g.person", label: "doc.personName", required: true }, { name: "email", label: "email" }, { name: "partnerId", label: "customer", type: "partner" }, { name: "purpose", group: "mc.g.consent", label: "doc.f.purpose", required: true, maxLength: 300 }, { name: "wording", label: "doc.wording", type: "area", required: true, maxLength: 5000 },
				{ name: "channel", group: "mc.g.receipt", label: "doc.channelLabel", type: "select", required: true, options: this.options("doc.channel.", [...CHANNELS, "web"]) }, { name: "evidence", label: "doc.proof", maxLength: 1000 }, { name: "grantedOn", label: "doc.grantedOn", type: "date", required: true }
			],
			save: (v) => request("POST", `${P}/consents`, { ...pick(v, names), ...(v.email ? { email: v.email } : {}), ...(v.partnerId ? { partnerId: v.partnerId } : {}) })
		}));
	}
	onWithdraw(event: { getSource(): unknown }) {
		const x = this.row<Versioned>(event, "d");
		this.after(this.ask({
			title: this.text("doc.withdraw"), saveText: this.text("doc.withdraw"), data: { on: this.today(), channel: "email" }, fields: [{ name: "on", label: "doc.withdrawnOn", type: "date", required: true }, { name: "channel", label: "doc.channelLabel", type: "select", required: true, options: this.options("doc.channel.", [...CHANNELS, "web"]) }],
			save: (v) => request("POST", `${P}/consents/${x.id}/withdraw`, { on: v.on, channel: v.channel }, match(x))
		}));
	}

	// ── Löschfristen und Wiederholung nach einem Restore ──
	area = (key: string) => this.text(`ops.area.${key}`);
	areaHint = (key: string) => this.text(`ops.areaHint.${key}`);
	period = (days: number | null) => (days ? this.text("ops.days", [String(days)]) : this.text("ops.never"));
	private savePeriod(area: string, days: number | null, previewed?: number) {
		return this.run(() => request("PUT", `${P}/periods/${area}`, { days, ...(previewed === undefined ? {} : { previewed }) }, match({ version: this.json("d").getProperty("/periods/version") as number })));
	}
	onPeriod(event: { getSource(): unknown }) {
		const x = this.row<Period>(event, "d");
		void (async () => {
			let days = 0, found = { count: 0, oldest: null as string | null };
			// Erst zählen, dann entscheiden: ohne gesehene Anzahl nimmt der Server keine Frist an
			const asked = await this.ask({
				title: `${this.text("ops.setPeriod")}: ${this.area(x.area)}`, saveText: this.text("ops.preview"), data: { hint: this.areaHint(x.area), days: String(x.days ?? "") }, numbers: ["days"],
				fields: [{ name: "hint", label: "fin.important", type: "strip" }, { name: "days", label: "ops.daysLabel", type: "number", required: true, hint: `ops.min.${x.area}` }],
				save: async (v) => { days = Number(v.days); found = await request("GET", `${P}/periods/preview?area=${x.area}&days=${encodeURIComponent(v.days as string)}`); }
			});
			if (!asked) return;
			const text = found.count ? this.text("ops.confirmPeriod", [String(found.count), this.area(x.area), this.df.dateTime(found.oldest)]) : this.text("ops.confirmNone", [this.area(x.area), String(days)]);
			if (await this.confirm(text, this.text("ops.activate"))) this.after(this.savePeriod(x.area, days, found.count));
		})();
	}
	onClearPeriod(event: { getSource(): unknown }) { this.after(this.savePeriod(this.row<Period>(event, "d").area, null)); }
	onReplay(event: { getSource(): unknown }) {
		const x = this.row<Replay>(event, "d");
		void (async () => {
			let lines: { key: string; count: number; treatment: string }[] = [];
			if (!(await this.run(async () => { lines = (await request<List<typeof lines[number]>>("GET", `${P}/replays/${x.id}/preview`)).value; }))) return;
			const plan = lines.map((l) => `${this.df.person.call(this, l.key)} (${l.count}): ${this.df.treatment.call(this, l.treatment)}`).join("\n");
			if (await this.confirm(`${this.text("ops.replayConfirm", [x.number])}\n\n${plan || this.text("doc.nothingStored")}`, this.text("ops.replay"))) this.after(this.run(() => request("POST", `${P}/replays/${x.id}/run`, undefined, match(x))), "ops.replayed");
		})();
	}
}
const pick = (v: Values, names: string[]) => Object.fromEntries(names.map((n) => [n, v[n] ?? ""]));
