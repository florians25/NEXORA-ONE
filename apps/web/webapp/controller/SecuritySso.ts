import type { Button$PressEvent } from "sap/m/Button";
import MessageBox from "sap/m/MessageBox";
import MessageToast from "sap/m/MessageToast";
import { request } from "../service/Api";
import { openRecord, type Field, type Values } from "./RecordDialog";
import type Security from "./Security.controller";

const P = "/api/v1/security/sso", D = "/api/v1/security/sso-domains";
interface Provider { id: string; kind: "entra" | "oidc"; name: string; issuer: string; clientId: string; trustMfa: boolean; active: boolean; version: number; startUrl: string; linked: number; domains: { id: string; domain: string }[] }
const match = (row: Provider) => ({ "If-Match": `W/"${row.version}"` });

/** Firmenanmeldung einrichten (nur Inhaber): Anbieter, Prüfung, Domänen. */
export default class SecuritySso {
	private host: Security;
	constructor(host: Security) { this.host = host; }

	async load() {
		if (!this.host.json("s").getProperty("/owner")) return;
		const data = await request<{ value: Provider[]; redirectUri: string; portalRedirectUri: string | null }>("GET", P);
		this.host.patch(this.host.json("s"), { providers: data.value, redirectUri: data.redirectUri, portalRedirectUri: data.portalRedirectUri });
	}
	private row(event: Button$PressEvent) { return event.getSource().getBindingContext("s")!.getObject() as Provider; }
	private async changed(saved: Promise<boolean>) { if (await saved) { MessageToast.show(this.host.text("saved")); await this.host.load(); } }
	private fields(existing?: Provider): Field[] {
		const t = (key: string) => this.host.text(key);
		return [
			...(existing ? [] : [
				{ name: "kind", group: "mc.g.basics", label: "sec.sso.kind", type: "select", required: true, options: [{ key: "entra", text: t("sec.sso.entra") }, { key: "oidc", text: t("sec.sso.oidc") }] },
				{ name: "directoryId", label: "sec.sso.directory", required: true, visible: "${r>/kind} === 'entra'", maxLength: 36 }, { name: "issuer", label: "sec.sso.issuer", required: true, visible: "${r>/kind} === 'oidc'", hint: "sec.sso.issuerHint", maxLength: 500 }
			] as Field[]),
			{ name: "name", label: "name", required: true, maxLength: 60 }, { name: "clientId", group: "mc.g.connection", label: "sec.sso.clientId", required: true },
			{ name: "clientSecret", label: "sec.sso.clientSecret", required: !existing, maxLength: 500, ...(existing ? { hint: "sec.sso.secretKept" } : {}) },
			{ name: "trustMfa", label: "sec.sso.trust", type: "check", hint: "sec.sso.trustHint" }
		];
	}
	onAdd = () => void this.changed(openRecord(this.host, {
		page: true,
		title: this.host.text("sec.sso.add"), fields: this.fields(), data: { kind: "entra", directoryId: "", issuer: "", name: "Microsoft", clientId: "", clientSecret: "", trustMfa: false },
		save: (v: Values) => request("POST", P, { kind: v.kind, name: v.name, clientId: v.clientId, clientSecret: v.clientSecret, trustMfa: v.trustMfa, ...(v.kind === "entra" ? { directoryId: String(v.directoryId).trim() || undefined } : { issuer: v.issuer }) })
	}));
	onEdit = (event: Button$PressEvent) => {
		const s = this.row(event);
		void this.changed(openRecord(this.host, {
			title: s.name, fields: this.fields(s), data: { name: s.name, clientId: s.clientId, clientSecret: "", trustMfa: s.trustMfa },
			save: (v) => request("PATCH", `${P}/${s.id}`, { name: v.name, clientId: v.clientId, trustMfa: v.trustMfa, ...(v.clientSecret ? { clientSecret: v.clientSecret } : {}) }, match(s))
		}));
	};
	onToggle = (event: Button$PressEvent) => { const s = this.row(event); void this.changed(this.host.run(() => request("PATCH", `${P}/${s.id}`, { active: !s.active }, match(s)))); };
	onTest = (event: Button$PressEvent) => {
		const s = this.row(event);
		void this.host.run(async () => { const r = await request<{ issuer: string }>("POST", `${P}/${s.id}/test`); MessageBox.success(this.host.text("sec.sso.testOk", [r.issuer])); });
	};
	onRemove = (event: Button$PressEvent) => { const s = this.row(event); void this.host.after(this.host.text("sec.sso.removeConfirm", [s.name, String(s.linked)]), this.host.text("delete"), () => request("DELETE", `${P}/${s.id}`, undefined, match(s))); };
	onCopy = async (event: Button$PressEvent) => {
		try { await navigator.clipboard.writeText(event.getSource().data("value") as string); MessageToast.show(this.host.text("copied")); } catch { MessageToast.show(this.host.text("copyFailed")); }
	};

	// ── Domänen ──
	onAddDomain = (event: Button$PressEvent) => {
		const s = this.row(event);
		void this.changed(openRecord(this.host, { title: this.host.text("sec.sso.addDomain"), fields: [{ name: "domain", label: "sec.sso.domain", required: true, hint: "sec.sso.domainHint", maxLength: 253 }], data: { domain: "" }, save: (v) => request("POST", `${P}/${s.id}/domains`, { domain: v.domain }) }));
	};
	onVerify = (event: Button$PressEvent) => { const { id } = this.row(event); void this.changed(this.host.run(() => request("POST", `${D}/${id}/verify`))); };
	onRemoveDomain = (event: Button$PressEvent) => {
		const { id, domain } = event.getSource().getBindingContext("s")!.getObject() as { id: string; domain: string };
		void this.host.after(this.host.text("sec.sso.removeDomain", [domain]), this.host.text("sec.remove"), () => request("DELETE", `${D}/${id}`));
	};
}
