import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import type Controller from "sap/ui/core/mvc/Controller";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import { dateTime } from "nexora/ui/model/format";
import formatter from "./formatter";

export interface RoleName { key: string; name: string }
const bundle = (c: Controller) => (c.getOwnerComponent()!.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle;
/** Übersetzt technische Werte; Unbekanntes bleibt sichtbar. */
const lookup = (c: Controller, prefix: string, key: string | null | undefined) => (key ? (bundle(c).hasText(prefix + key) ? bundle(c).getText(prefix + key)! : key) : "");

export default {
	dateTime,
	roleName(this: Controller, key: string | null, name: string | null) { return name || lookup(this, "role.", key); },
	permission(this: Controller, key: string | null) { return lookup(this, "sec.perm.", key); },
	permissions(this: Controller, keys: string[] | null) { return (keys ?? []).map((k) => lookup(this, "sec.perm.", k)).join(", ") || "–"; },
	area(this: Controller, key: string | null) { return lookup(this, "sec.area.", key); },
	method(this: Controller, method: string | null, mfa: boolean) { return [lookup(this, "sec.method.", method), mfa && method !== "passkey" && bundle(this).getText("sec.withFactor")].filter(Boolean).join(", "); },
	feature(this: Controller, key: string | null) { return lookup(this, "sec.feature.", key); },
	featureHint(this: Controller, key: string | null) { return key ? lookup(this, "sec.feature.", `${key}.hint`) : ""; },
	reason(this: Controller, key: string | null) { return lookup(this, "sec.reason.", key); },
	/** Zweiter Faktor einer Person: eingerichtet, freiwillig fehlend, Frist läuft, Frist abgelaufen */
	factorText(this: Controller, factor: boolean, deadline: string | null) {
		return factor ? bundle(this).getText("sec.factor.on")! : !deadline ? bundle(this).getText("sec.factor.off")! : bundle(this).getText(Date.parse(deadline) > Date.now() ? "sec.factor.until" : "sec.factor.due", [dateTime(deadline)])!;
	},
	factorState: (factor: boolean, deadline: string | null) => (factor ? "Success" : !deadline ? "None" : Date.parse(deadline) > Date.now() ? "Warning" : "Error"),
	event(this: Controller, action: string | null, entity: string | null) {
		const plain = ["insert", "update", "delete"].includes(action ?? "");
		return plain ? `${lookup(this, "entity.", entity)}: ${lookup(this, "action.", action)}` : lookup(this, "action.", action);
	},
	changes(this: Controller, action: string | null, changes: string | null) {
		const known = Object.fromEntries(Object.entries(JSON.parse(changes ?? "{}") as Record<string, { old?: unknown; new?: unknown }>).map(([k, v]) => {
			const text = (x: unknown) => (Array.isArray(x) && k === "permissions" ? x.map((y: string) => lookup(this, "sec.perm.", y)) : k === "method" ? String(x ?? "").split("+").map((y) => lookup(this, "sec.method.", y)).join(" + ") : k === "reason" ? lookup(this, "sec.sso.", x as string) : k === "mfa_scope" ? lookup(this, "sec.scope.", x as string) : k === "key" ? lookup(this, "sec.feature.", x as string) : x);
			// method heißt an anderer Stelle „Verteilung"
			return [k === "method" ? "sign_in_method" : k, { old: text(v.old), new: text(v.new) }];
		}));
		return formatter.auditChanges.call(this, action, JSON.stringify(known));
	}
};
