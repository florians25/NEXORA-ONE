import TextArea from "sap/m/TextArea";
import Label from "sap/m/Label";
import type VBox from "sap/m/VBox";
import Kpi from "../control/Kpi";
import { ApiError, request } from "../service/Api";
import { etag, plain } from "../service/itsmTools";
import { Grid } from "../service/workflowTools";
import WfBase, { R } from "./WfBase";

interface Settings { version: number; enabled: boolean; provider: string; baseUrl: string; model: string; hasKey: boolean; redactEmail: boolean; redactPhone: boolean; redactIban: boolean; includeInternal: boolean; monthlyRequests: number; acceptedByName: string; acceptedAt: string | null; used: number; owner: boolean; claudeHost: string }
type Form = Settings & { apiKey: string; dropKey: boolean; accept: boolean; saved: Settings; errors: Record<string, string> };
interface Entry { id: string; number: string; userName: string; kind: string; host: string; model: string; sent: string; redactions: number; status: string; error: string; inputTokens: number | null; outputTokens: number | null; used: boolean | null; createdAt: string }

/**
 * KI-Hilfe: ab Werk aus. Ziel, Datenschutz, Einwilligung und Protokoll der gesendeten Daten.
 * @namespace nexora.web.controller
 */
export default class WfAssistant extends WfBase {
	private log: Grid;
	onInit() {
		this.setJson("m", { errors: {} });
		this.log = new Grid(this, "log", { title: "wf.ai.log", noData: "wf.ai.noLog", columns: [{ label: "wf.ai.purpose" }, { label: "wf.person", width: "11rem" }, { label: "wf.ai.sentTo", width: "13rem" }, { label: "status", width: "11rem" }, { label: "wf.at", width: "11rem" }] });
		(this.byId("logBox") as VBox).addItem(this.log.table);
		this.router().getRoute("wfAssistant")!.attachPatternMatched(() => void this.load());
	}
	private form() { return this.json("m").getData() as Form; }
	private async load() {
		await this.run(async () => {
			const [s, log] = await Promise.all([request<Settings>("GET", `${R}/ai/settings`), request<{ value: Entry[] }>("GET", `${R}/ai/requests`)]);
			this.json("m").setData({ ...s, saved: s, apiKey: "", dropKey: false, accept: false, errors: {}, stateText: this.text(s.enabled ? "wf.ai.on" : "wf.ai.off"), keyHint: this.text(s.hasKey ? "wf.ai.keySet" : "wf.ai.keyMissing"), acceptedText: s.acceptedAt ? this.text("wf.ai.acceptedBy", [s.acceptedByName, this.formatter.dateTime(s.acceptedAt)]) : "" });
			this.onChange();
			const box = this.byId("kpis") as VBox, failed = log.value.filter((e) => e.status === "failed").length, taken = log.value.filter((e) => e.used).length;
			box.destroyItems();
			for (const [label, value, hint, state] of [["wf.ai.usage", `${s.used} / ${s.monthlyRequests}`, this.text("wf.ai.thisMonth"), s.used >= s.monthlyRequests && s.enabled ? "Warning" : "None"], ["wf.ai.taken", String(taken), this.text("wf.ai.last200"), "None"], ["wf.kpi.failed", String(failed), this.text("wf.ai.last200"), failed ? "Error" : "None"]]) box.addItem(new Kpi({ label: this.text(label), value, hint, state } as object));
			this.log.show(log.value.map((e) => ({
				cells: [this.text(`wf.ai.kind.${e.kind}`), e.userName, e.host, this.status("wf.ai.status.", e.status), this.formatter.dateTime(e.createdAt)], sub: e.number, press: () => {
					const area = new TextArea({ width: "100%", rows: 18, editable: false }).setValue(e.sent);
					this.show(`${this.text(`wf.ai.kind.${e.kind}`)}, ${e.number}`, [plain([`${this.text("wf.ai.sentTo")}: ${e.host}, ${e.model}`, this.text("wf.ai.redacted", [String(e.redactions)]), e.inputTokens !== null ? this.text("wf.ai.tokens", [String(e.inputTokens), String(e.outputTokens)]) : "", e.used === null ? "" : this.text(e.used ? "wf.ai.wasUsed" : "wf.ai.wasDiscarded"), e.error].filter(Boolean).join("\n")), new Label({ text: this.text("wf.ai.sent"), labelFor: area }), area]);
				}
			})));
		});
	}
	/** Neues Ziel oder mehr Daten verlangt eine neue Einwilligung; verbindlich entscheidet der Server */
	onChange() {
		const f = this.form(), s = f.saved, moved = f.provider !== s.provider || (f.provider === "compatible" && f.baseUrl !== s.baseUrl);
		const wider = moved || (f.includeInternal && !s.includeInternal) || (!f.redactEmail && s.redactEmail) || (!f.redactPhone && s.redactPhone) || (!f.redactIban && s.redactIban);
		let host = f.claudeHost;
		if (f.provider === "compatible") try { host = new URL(f.baseUrl).host; } catch { host = "–"; }
		this.patch(this.json("m"), { needsConsent: wider || !s.acceptedAt || !s.enabled, destination: this.text("wf.ai.destination", [host || "–"]) });
	}
	async onSave() {
		const f = this.form();
		this.json("m").setProperty("/errors", {});
		try {
			await request("PUT", `${R}/ai/settings`, {
				enabled: f.enabled, provider: f.provider, baseUrl: f.provider === "compatible" ? f.baseUrl : "", model: f.model, accept: f.accept, redactEmail: f.redactEmail, redactPhone: f.redactPhone, redactIban: f.redactIban, includeInternal: f.includeInternal, monthlyRequests: f.monthlyRequests,
				...(f.apiKey.trim() ? { apiKey: f.apiKey.trim() } : f.dropKey ? { apiKey: null } : {})
			}, etag(f.version));
			this.toast();
			await this.load();
		} catch (e) {
			const details = e instanceof ApiError ? e.details : [];
			if (!details.length) { this.showError(e); return; }
			this.json("m").setProperty("/errors", Object.fromEntries(details.map((d) => [d.target, d.message])));
			(this.byId(details[0].target) as unknown as { focus?: () => void } | undefined)?.focus?.();
		}
	}
}
