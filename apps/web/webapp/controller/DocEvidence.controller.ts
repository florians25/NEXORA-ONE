import type { ListItemBase$PressEvent } from "sap/m/ListItemBase";
import { request } from "../service/Api";
import { download } from "../service/documents";
import { D } from "./DocBase";
import { match, type List, type Versioned } from "./FinanceBase";
import DocTabs, { type Tab } from "./DocTabs";
import { openPaper, type Paper } from "./DocPapers";

interface DocClass extends Versioned { key: string; name: string; description: string; system: boolean; active: boolean; years: number | null; basis: string; sourceUrl: string }
interface Rule { classId: string; validFrom: string }

/**
 * Aufbewahrung und Nachweise: Matrix, Sperren, Löschläufe, Prüfsummen, Prüfexport, Verfahrensdokumentation.
 * @namespace nexora.web.controller
 */
export default class DocEvidence extends DocTabs {
	protected route = "docEvidence";
	protected tabs: Tab[] = [
		{ key: "matrix", permission: "document.read", fragment: "DocMatrix" }, { key: "holds", permission: "document.read", fragment: "DocHolds" }, { key: "deletions", permission: "document.admin", fragment: "DocDeletions" },
		{ key: "integrity", permission: "document.audit", fragment: "DocIntegrity" }, { key: "exports", permission: "document.audit", fragment: "DocExports" }, { key: "procedure", permission: "document.audit", fragment: "DocProcedure" }
	];

	onInit() {
		this.start({ classes: [], holds: [], runs: [], checks: [], chains: [], exports: [], papers: [], document: null, mayExport: this.may("finance.read") && this.may("invoice.internal"), mayWrite: this.may("document.write") });
	}
	protected async fetch(tab: string) {
		switch (tab) {
			case "matrix": {
				const { classes, rules } = await request<{ classes: DocClass[]; rules: Rule[] }>("GET", `${D}/retention`), today = this.today();
				// Künftige Regeln stehen bei der Klasse, damit eine Änderung nicht übersehen wird
				this.set({ classes: classes.map((k) => ({ ...k, upcoming: rules.filter((r) => r.classId === k.id && r.validFrom > today).map((r) => this.df.day(r.validFrom)).join(", ") })) });
				return false;
			}
			case "holds": this.set({ holds: (await request<List<object>>("GET", `${D}/holds`)).value }); return false;
			case "deletions": {
				const { value, secondPerson } = await request<{ value: { status: string }[]; secondPerson: boolean }>("GET", `${D}/deletion-runs`);
				this.set({ runs: value, secondPerson });
				return value.some((r) => r.status === "approved");
			}
			case "integrity": {
				const { runs, chains, unsealed } = await request<{ runs: { status: string }[]; chains: object[]; unsealed: number }>("GET", `${D}/integrity`);
				this.set({ checks: runs, chains, unsealed });
				return runs.some((r) => r.status === "queued");
			}
			case "exports": {
				const { value } = await request<List<{ status: string }>>("GET", `${D}/exports`);
				this.set({ exports: value });
				return value.some((e) => e.status === "queued");
			}
			default: { const { value, document } = await request<{ value: Paper[]; document: object | null }>("GET", `${D}/procedure`); this.set({ papers: value, document, gaps: value.reduce((n, p) => n + p.gaps, 0) }); return false; }
		}
	}

	// ── Aufbewahrungsmatrix ──
	onClass() {
		this.after(this.ask({
			title: this.text("doc.newClass"), data: { key: "", name: "", description: "", periodStart: "year_end" },
			fields: [{ name: "name", label: "name", required: true, maxLength: 100 }, { name: "key", label: "doc.key", required: true, maxLength: 40, hint: "doc.keyHint" }, { name: "periodStart", label: "doc.periodStart", type: "select", options: this.options("doc.period.", ["year_end", "event"]) }, { name: "description", label: "description", type: "area", maxLength: 500 }],
			save: (v) => request("POST", `${D}/retention/classes`, { key: v.key, name: v.name, periodStart: v.periodStart, description: v.description ?? "" })
		}));
	}
	onRule(event: { getSource(): unknown }) {
		const k = this.row<DocClass>(event, "d");
		this.after(this.ask({
			title: `${this.text("doc.newRule")}: ${k.name}`, numbers: ["years"], data: { hint: this.text("doc.ruleHint"), validFrom: this.today(), years: k.years ? String(k.years) : "", basis: k.basis, sourceUrl: k.sourceUrl, verification: "own", checkedOn: "", note: "" },
			fields: [
				{ name: "hint", label: "fin.important", type: "strip" }, { name: "validFrom", group: "mc.g.period", label: "doc.validFrom", type: "date", required: true }, { name: "years", label: "doc.yearsLabel", type: "number", hint: "doc.yearsHint" }, { name: "basis", group: "mc.g.legal", label: "doc.basis", required: true, maxLength: 300 },
				{ name: "sourceUrl", label: "doc.sourceUrl", maxLength: 500 }, { name: "verification", label: "doc.checked", type: "select", required: true, options: this.options("doc.verification.", ["official", "secondary", "own", "unchecked"]) }, { name: "checkedOn", label: "doc.checkedOn", type: "date" }, { name: "note", group: "mc.g.more", label: "fin.note", type: "area", maxLength: 500 }
			],
			save: (v) => request("POST", `${D}/retention/rules`, { classId: k.id, validFrom: v.validFrom, years: v.years ? Number(v.years) : null, basis: v.basis, sourceUrl: v.sourceUrl ?? "", verification: v.verification, checkedOn: (v.checkedOn as string) || null, note: v.note ?? "" })
		}));
	}

	// ── Sperren ──
	onHold() {
		void (async () => {
			let classes: DocClass[] = [];
			if (!(await this.run(async () => { ({ classes } = await request<{ classes: DocClass[] }>("GET", `${D}/retention`)); }))) return;
			this.after(this.ask({
				title: this.text("doc.setHold"), data: { kind: "legal_hold", scope: "partner", classId: classes[0]?.id, partnerId: "", partnerName: "", until: "", reason: "" },
				fields: [
					{ name: "kind", group: "mc.g.hold", label: "doc.holdKind", type: "select", required: true, options: this.options("doc.holdKind.", ["legal_hold", "extension"]) }, { name: "scope", label: "doc.holdScope", type: "select", required: true, options: this.options("doc.holdScope.", ["partner", "class", "all"]) },
					{ name: "partnerId", label: "customer", type: "partner", visible: "${r>/scope} === 'partner'" }, { name: "classId", label: "doc.class", type: "select", visible: "${r>/scope} === 'class'", options: classes.map((k) => ({ key: k.id, text: k.name })) },
					{ name: "until", group: "mc.g.reason", label: "doc.holdUntil", type: "date" }, { name: "reason", label: "fin.reason", type: "area", required: true, maxLength: 1000 }
				],
				save: (v) => { const targetId = (v.scope === "partner" ? v.partnerId : v.scope === "class" ? v.classId : "") as string; return request("POST", `${D}/holds`, { kind: v.kind, scope: v.scope, ...(targetId ? { targetId } : {}), until: (v.until as string) || null, reason: v.reason }); }
			}));
		})();
	}
	onRelease(event: { getSource(): unknown }) { const h = this.row<Versioned>(event, "d"); this.after(this.reason(this.text("doc.release"), (reason) => request("POST", `${D}/holds/${h.id}/release`, { reason }, match(h)))); }
	onHoldDocument(event: { getSource(): unknown }) { this.router().navTo("document", { id: this.row<{ documentId: string }>(event, "d").documentId }); }

	// ── Löschläufe ──
	onPropose() {
		void this.ask({
			title: this.text("doc.propose"), saveText: this.text("doc.propose"), data: { hint: this.text("doc.proposeHint"), reason: "" }, fields: [{ name: "hint", label: "fin.important", type: "strip" }, { name: "reason", label: "fin.note", type: "area", maxLength: 500 }],
			save: async (v) => { const run = await request<{ id: string }>("POST", `${D}/deletion-runs`, { reason: v.reason ?? "" }); this.router().navTo("docDeletion", { id: run.id }); }
		});
	}
	onRun(event: ListItemBase$PressEvent) { this.router().navTo("docDeletion", { id: this.row<Versioned>(event, "d").id }); }

	// ── Prüfsummen ──
	onCheck() { this.after(this.run(() => request("POST", `${D}/integrity`)), "doc.started"); }
	onReport(event: ListItemBase$PressEvent) { const x = this.row<object>(event, "d"); void (async () => { this.setJson("r", x); await this.openDialog("DocReport"); })(); }

	// ── Prüfexport ──
	onExport() {
		const year = Number(this.today().slice(0, 4)) - 1;
		this.after(this.ask({
			title: this.text("doc.newExport"), saveText: this.text("doc.request"), data: { hint: this.text("doc.exportHint"), from: `${year}-01-01`, to: `${year}-12-31` }, fields: [{ name: "hint", label: "fin.important", type: "strip" }, { name: "from", label: "fin.from", type: "date", required: true }, { name: "to", label: "fin.to", type: "date", required: true }],
			save: (v) => request("POST", `${D}/exports`, { from: v.from, to: v.to })
		}), "doc.started");
	}
	onDownloadExport(event: { getSource(): unknown }) { download(`${D}/exports/${this.row<Versioned>(event, "d").id}/content`); }

	// ── Verfahrensdokumentation ──
	onPaper(event: { getSource(): unknown }) { this.after(openPaper(this, this.row<Paper>(event, "d"))); }
	onGenerate() { this.after(this.run(() => request("POST", `${D}/procedure`)), "doc.generated"); }
	onProcedure() { this.router().navTo("document", { id: this.json("d").getProperty("/document/id") as string }); }
}
