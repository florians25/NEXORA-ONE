import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import type { Route$PatternMatchedEvent } from "sap/ui/core/routing/Route";
import type Event from "sap/ui/base/Event";
import type Control from "sap/ui/core/Control";
import { ensureConfirmed } from "nexora/ui/service/stepUp";
import { ApiError, request } from "../service/Api";
import BaseController from "./BaseController";

interface Count { table: string; count: number }
interface Access { membershipId: string; name: string; email: string; roles: string[]; action: "disable" | "move" }
interface Side { id: string; number: string; name: string; customerNumber: string | null; supplierNumber: string | null; status: string }
interface Preview {
	token: string; source: Side; target: Side; warnings: string[];
	fields: { key: string; source: string; target: string; same: boolean; suggest: boolean }[];
	moved: Count[]; copied: Count[]; kept: (Count & { reason: string; numbers: string[] })[];
	blockers: { code: string; table?: string; number?: string; because?: { table: string; number: string } }[]; blockerCount: number;
	access: { source: Access[]; target: Access[]; mayMove: boolean; gained: Count[]; existing: Count[]; lost: Count[] };
}

/**
 * Zwei Geschäftspartner vergleichen und zusammenführen. Der Server prüft alles noch einmal gegen den Stand der Vorschau.
 * @namespace nexora.web.controller
 */
export default class PartnerMerge extends BaseController {
	private ids: { source: string; target: string };

	onInit() {
		this.setJson("m", { state: "loading" });
		this.router().getRoute("partnerMerge")!.attachPatternMatched((event: Route$PatternMatchedEvent) => { this.ids = event.getParameter("arguments") as { source: string; target: string }; void this.load(); });
	}
	private entity(table: string) { return this.formatter.auditEntity.call(this, table); }
	private list(counts: Count[]) { return counts.map((c) => `${this.entity(c.table)}: ${c.count}`).join(", ") || "–"; }

	private async load() {
		const model = this.json("m"), { source, target } = this.ids;
		model.setData({ state: "loading" });
		try {
			const p = await request<Preview>("GET", `/api/v1/partners/merge-preview?${new URLSearchParams({ sourceId: source, targetId: target }).toString()}`);
			if (source !== this.ids.source || target !== this.ids.target) return;
			const gains = p.access.gained.length > 0;
			model.setData({
				...p, state: "ready", confirmed: false,
				kindDiffers: p.warnings.includes("KIND_DIFFERS"),
				fields: p.fields.map((f) => ({ ...f, take: f.suggest, append: f.key === "InternalNote" && !!f.source && !!f.target, label: this.text(`mrg.field.${f.key}`) })),
				scope: [
					...p.moved.map((c) => ({ what: this.entity(c.table), count: c.count, state: "Success", effect: this.text("mrg.moves"), why: "" })),
					...p.copied.map((c) => ({ what: this.entity(c.table), count: c.count, state: "Information", effect: this.text("mrg.copied"), why: this.text("mrg.copiedWhy") })),
					...p.kept.map((c) => ({ what: this.entity(c.table), count: c.count, state: "None", effect: this.text("mrg.stays"), why: [this.text(`mrg.kept.${c.reason}`), c.numbers.join(", ")].filter(Boolean).join(" ") }))
				],
				blockers: p.blockers.map((b) => ({ what: b.table ? [this.entity(b.table), b.number].filter(Boolean).join(" ") : "", why: this.text(`mrg.block.${b.code}`, b.because ? [[this.entity(b.because.table), b.because.number].filter(Boolean).join(" ")] : []) })),
				accounts: p.access.source.map((a) => ({ ...a, about: [a.email, a.roles.map((r) => this.formatter.roleName.call(this, r)).join(", ")].join(" · "), action: "disable" })),
				gainText: gains && p.access.target.length ? this.text("mrg.portal.gains", [p.access.target.map((a) => a.name).join(", "), this.list(p.access.gained)]) : "",
				moveText: this.text("mrg.portal.moves", [this.list(p.access.existing), this.list(p.access.lost)])
			});
			this.onAccess();
		} catch (e) {
			model.setData({ state: e instanceof ApiError && e.status === 404 ? "missing" : "failed" });
			if (!(e instanceof ApiError && e.status === 404)) this.showError(e);
		}
	}
	/** Bestätigung ist nötig, sobald irgendein Kundenzugang danach mehr sieht als vorher. */
	onAccess() {
		const model = this.json("m"), accounts = model.getProperty("/accounts") as Access[];
		const moving = accounts.some((a) => a.action === "move");
		this.patch(model, { moving, needsConfirm: moving || !!model.getProperty("/gainText") });
	}
	onSwap() { this.router().navTo("partnerMerge", { source: this.ids.target, target: this.ids.source }, true); }
	onReload() { void this.load(); }
	onNavPartners() { this.router().navTo("partners"); }
	onNavBack() { this.router().navTo("partnerDuplicates"); }
	onPartner(event: Event) { this.router().navTo("partner", { id: this.ids[(event.getSource() as Control).data("side") as "source" | "target"] }); }

	onMerge() {
		const { source, target } = this.json("m").getData() as Preview, action = this.text("mrg.do");
		MessageBox.warning(this.text("mrg.confirm", [`${source.number} ${source.name}`, `${target.number} ${target.name}`]), {
			actions: [action, MessageBox.Action.CANCEL], emphasizedAction: action, onClose: (chosen: string | null) => { if (chosen === action) void this.merge(); }
		});
	}
	private async merge() {
		const data = this.json("m").getData() as Omit<Preview, "fields"> & { fields: { key: string; take: boolean }[]; accounts: Access[]; confirmed: boolean };
		let stale = false;
		const done = await this.run(async () => {
			if (!(await ensureConfirmed())) throw Object.assign(new Error(), { canceled: true });
			try {
				await request("POST", "/api/v1/partners/merge", {
					sourceId: this.ids.source, targetId: this.ids.target, token: data.token, take: data.fields.filter((f) => f.take).map((f) => f.key),
					access: data.accounts.map((a) => ({ membershipId: a.membershipId, action: a.action })), confirmAccess: data.confirmed
				});
			} catch (e) { stale = e instanceof ApiError && e.status === 409; throw e; }
		});
		if (stale) void this.load();
		if (!done) return;
		MessageToast.show(this.text("mrg.done"));
		this.router().navTo("partner", { id: this.ids.target }, true);
	}
}
