import Button from "sap/m/Button";
import CustomListItem from "sap/m/CustomListItem";
import Dialog from "sap/m/Dialog";
import List from "sap/m/List";
import MessageStrip from "sap/m/MessageStrip";
import MessageToast from "sap/m/MessageToast";
import ObjectStatus from "sap/m/ObjectStatus";
import Text from "sap/m/Text";
import Title from "sap/m/Title";
import VBox from "sap/m/VBox";
import type JSONModel from "sap/ui/model/json/JSONModel";
import type BaseController from "../controller/BaseController";
import { openRecord } from "../controller/RecordDialog";
import { ApiError, request } from "./Api";

const API = "/api/v1/communication";
interface Server { host: string; port: number; security: string }
interface Suggestion { found: boolean; name: string; oauth: string | null; smtp: Server | null; imap: Server | null }
interface Stand { version: number; fromAddress: string; fromName: string; inboundEnabled: boolean; mode: string }
interface Finding { key: string; state: "ok" | "warning" | "error" | "skipped"; code: string; value: string }
interface Result { version: number; mode: string; findings: Finding[]; recommend: { plusAddressing?: boolean; trustedAuthserv?: string } }
// Nicht „version“ nennen: Das Bauwerkzeug ersetzt diesen Platzhalter durch die Programmversion
const etag = (stand: number) => ({ "If-Match": `W/"${stand}"` });
const SECURITY = [{ key: "tls", text: "TLS" }, { key: "starttls", text: "STARTTLS" }];
const STATE = { ok: "Success", warning: "Warning", error: "Error", skipped: "None" } as const;
const ICON = { ok: "sap-icon://message-success", warning: "sap-icon://message-warning", error: "sap-icon://message-error", skipped: "sap-icon://message-information" } as const;

/** Adresse und Kennwort genügen bei bekannten Anbietern; Serverfelder erscheinen erst, wenn sie gebraucht werden. Liefert true, wenn gesichert wurde. */
export async function setupMailbox(owner: BaseController): Promise<boolean> {
	let stand: Stand | undefined, asked = "", known: Suggestion | undefined;
	await owner.run(async () => { stand = await request<Stand>("GET", `${API}/settings`); });
	if (!stand) return false;
	const now = stand, manual = "${r>/manual}", receiving = "${r>/manual} && ${r>/inbound}";
	const lookUp = async (model: JSONModel) => {
		const address = (model.getProperty("/address") as string).trim();
		if (!address.includes("@")) return undefined;
		if (address === asked) return known;
		known = await request<Suggestion>("POST", `${API}/setup/suggest`, { address });
		asked = address;
		for (const kind of ["smtp", "imap"] as const) {
			const server = known[kind];
			model.setProperty(`/${kind}Host`, server?.host ?? ""); model.setProperty(`/${kind}Port`, String(server?.port ?? (kind === "smtp" ? 465 : 993))); model.setProperty(`/${kind}Security`, server?.security ?? "tls");
		}
		model.setProperty("/manual", !known.found && !known.oauth);
		model.setProperty("/provider", known.oauth ? owner.text(`mbs.oauth.${known.oauth}`) : known.found ? owner.text("mbs.found", [known.name || asked.split("@")[1]]) : owner.text("mbs.unknown"));
		return known;
	};
	return openRecord(owner, {
		title: owner.text("mbs.setup"), saveText: owner.text("mbs.save"),
		data: { hint: owner.text(now.mode === "live" ? "mbs.hintLive" : "mbs.hint"), provider: "", address: now.fromAddress, password: "", fromName: now.fromName, inbound: now.inboundEnabled || !now.fromAddress, user: "", manual: false, smtpHost: "", smtpPort: "465", smtpSecurity: "tls", imapHost: "", imapPort: "993", imapSecurity: "tls" },
		fields: [
			{ name: "hint", label: "pur.note", type: "strip", hint: "info" },
			{ name: "address", label: "mbs.address", required: true, maxLength: 254, hint: "mbs.addressHint" }, { name: "password", label: "password", type: "secret", required: true, maxLength: 500 },
			{ name: "provider", label: "mbs.provider", type: "strip", hint: "info", visible: "!!${r>/provider}" },
			{ name: "fromName", label: "col.from_name" }, { name: "inbound", label: "comm.tab.incoming", type: "check", hint: "mbs.inbound" },
			{ name: "manual", label: "mbs.server", type: "check", hint: "mbs.manual" },
			{ name: "user", label: "comm.loginName", maxLength: 254, hint: "mbs.userHint", visible: manual },
			{ name: "smtpHost", label: "mbs.smtpHost", required: true, maxLength: 253, visible: manual }, { name: "smtpPort", label: "mbs.smtpPort", type: "number", visible: manual }, { name: "smtpSecurity", label: "mbs.smtpSecurity", type: "select", options: SECURITY, visible: manual },
			{ name: "imapHost", label: "mbs.imapHost", required: true, maxLength: 253, visible: receiving }, { name: "imapPort", label: "mbs.imapPort", type: "number", visible: receiving }, { name: "imapSecurity", label: "mbs.imapSecurity", type: "select", options: SECURITY, visible: receiving }
		],
		changed: async (name, model) => { if (name === "address") await lookUp(model); },
		save: async (v, model) => {
			const required = (["address", "password"] as const).filter((k) => !(v[k] as string).trim());
			if (required.length) throw new ApiError(422, "VALIDATION", owner.text("pur.checkInput"), required.map((target) => ({ code: "REQUIRED", target, message: owner.text("pur.required") })));
			const found = await lookUp(model);
			if (found?.oauth && !v.manual) throw new ApiError(422, "MAIL_OAUTH", owner.text(`mbs.oauth.${found.oauth}`));
			const server = (kind: "smtp" | "imap") => ({ host: (v[`${kind}Host`] as string).trim(), port: Number(v[`${kind}Port`]) || 0, security: v[`${kind}Security`] });
			try {
				await request("POST", `${API}/setup`, { address: (v.address as string).trim(), password: v.password, user: v.manual ? v.user : "", fromName: v.fromName, inbound: v.inbound, smtp: server("smtp"), ...(v.inbound ? { imap: server("imap") } : {}) }, etag(now.version));
			} catch (e) {
				if (e instanceof ApiError && e.details.some((d) => /Host$/.test(d.target))) model.setProperty("/manual", true); // sonst bliebe das Feld mit dem Fehler verborgen
				throw e;
			}
		}
	});
}

/** Prüft den ganzen Weg und zeigt je Punkt, was gilt und was zu tun ist. Liefert true, wenn Vorschläge übernommen wurden. */
export async function checkMailbox(owner: BaseController): Promise<boolean> {
	let result: Result | undefined;
	MessageToast.show(owner.text("mbc.running"), { duration: 6000 });
	await owner.run(async () => { result = await request<Result>("POST", `${API}/check`); });
	if (!result) return false;
	const { findings, recommend, version, mode } = result, open = Object.keys(recommend).length > 0;
	const line = (f: Finding) => {
		const problem = f.code.startsWith("MAIL_");
		return new CustomListItem({ content: [new VBox({ renderType: "Bare", items: [
			new ObjectStatus({ title: owner.text(`mbc.${f.key}`), text: owner.text(`mbc.state.${f.state}`), state: STATE[f.state], icon: ICON[f.state] }),
			new Text({ text: owner.text(problem ? `mbc.${f.code}` : `mbc.${f.key}.${f.code}`, [f.value]) }),
			...(problem && f.value ? [new Text({ text: owner.text("mbc.answer", [f.value]) }).addStyleClass("nxMuted")] : [])
		] }).addStyleClass("sapUiSmallMargin")] });
	};
	const hints = [...(recommend.plusAddressing === undefined ? [] : [owner.text(recommend.plusAddressing ? "mbc.plusOn" : "mbc.plusOff")]), ...(recommend.trustedAuthserv ? [owner.text("mbc.trust", [recommend.trustedAuthserv])] : [])];
	const bad = findings.some((f) => f.state === "error" && ["smtp", "imap", "arrival"].includes(f.key));
	return new Promise((resolve) => {
		let applied = false;
		const dialog: Dialog = new Dialog({
			title: owner.text("mbc.title"), contentWidth: "44rem",
			content: [
				new MessageStrip({ showIcon: true, type: bad ? "Error" : mode === "live" ? "Success" : "Information", text: owner.text(bad ? "mbc.bad" : `mbc.good.${mode}`) }).addStyleClass("sapUiSmallMargin"),
				new List({ items: findings.map(line), ariaLabelledBy: [] }),
				...(open ? [new VBox({ renderType: "Bare", items: [new Title({ text: owner.text("mbc.suggestions"), level: "H2" }), ...hints.map((text) => new Text({ text }).addStyleClass("sapUiTinyMarginTop"))] }).addStyleClass("sapUiSmallMargin")] : [])
			],
			buttons: [
				...(open ? [new Button({ text: owner.text("mbc.apply"), type: "Emphasized", press: () => void (async () => {
					if (!(await owner.run(() => request("POST", `${API}/check/apply`, recommend, etag(version)), dialog))) return;
					applied = true; MessageToast.show(owner.text("saved")); dialog.close();
				})() })] : []),
				new Button({ text: owner.text("close"), press: () => dialog.close() })
			],
			afterClose: () => { dialog.destroy(); resolve(applied); }
		});
		owner.getView()!.addDependent(dialog);
		dialog.open();
	});
}
