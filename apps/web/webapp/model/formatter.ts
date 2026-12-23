import type Controller from "sap/ui/core/mvc/Controller";
import type ResourceBundle from "sap/base/i18n/ResourceBundle";
import type ResourceModel from "sap/ui/model/resource/ResourceModel";
import DateFormat from "sap/ui/core/format/DateFormat";
import { ValueState } from "sap/ui/core/library";

const bundle = (c: Controller) => (c.getOwnerComponent()!.getModel("i18n") as ResourceModel).getResourceBundle() as ResourceBundle;

/** Übersetzt Schlüssel; unbekannte technische Werte bleiben sichtbar statt verloren zu gehen. */
const lookup = (c: Controller, prefix: string, key: string) => (bundle(c).hasText(prefix + key) ? bundle(c).getText(prefix + key)! : key);

function show(value: unknown, c: Controller): string {
	if (value === null || value === undefined || value === "") return "–";
	if (typeof value === "boolean") return lookup(c, "bool.", String(value));
	return Array.isArray(value) ? value.join(", ") : String(value);
}

export default {
	status(this: Controller, status: string | null) { return status ? lookup(this, "status.", status) : ""; },
	statusState(status: string | null) { return status === "active" ? ValueState.Success : status === "blocked" ? ValueState.Error : ValueState.None; },
	roles(this: Controller, customer: boolean, supplier: boolean, prospect: boolean) {
		return [customer && "customer", supplier && "supplier", prospect && "prospect"].filter(Boolean).map((r) => lookup(this, "partnerRole.", r as string)).join(", ");
	},
	roleName(this: Controller, key: string) { return lookup(this, "role.", key); },
	roleNames(this: Controller, roles: { key: string }[] | null) { return (roles ?? []).map((r) => lookup(this, "role.", r.key)).join(", "); },
	address(street: string, postalCode: string, city: string, country: string) {
		return [street, [postalCode, city].filter(Boolean).join(" "), country === "DE" ? "" : country].filter(Boolean).join(", ");
	},
	siteUse(this: Controller, primary: boolean, billing: boolean, delivery: boolean) {
		return [primary && "primary", billing && "billing", delivery && "delivery"].filter(Boolean).map((r) => lookup(this, "siteUse.", r as string)).join(", ");
	},
	ciType(this: Controller, type: string | null) { return type ? lookup(this, "ciType.", type) : ""; },
	ciKind(this: Controller, kind: string | null) { return kind ? lookup(this, "kind.", kind) : ""; },
	ciKindReverse(this: Controller, kind: string | null) { return kind ? lookup(this, "kindReverse.", kind) : ""; },
	ciState(status: string | null) { return status === "active" ? ValueState.Success : status === "in_repair" ? ValueState.Warning : ValueState.None; },
	criticality(this: Controller, value: number | null) { return value ? lookup(this, "criticality.", String(value)) : ""; },
	/** Kalendertag YYYY-MM-DD in der Sprache der Oberfläche */
	day(value: string | null) { return value ? DateFormat.getDateInstance({ style: "medium", UTC: true }).format(new Date(`${value}T00:00:00Z`)) : "–"; },
	fullName: (first: string, last: string) => [first, last].filter(Boolean).join(" "),
	auditAction(this: Controller, action: string | null) { return action ? lookup(this, "action.", action) : ""; },
	auditEntity(this: Controller, entity: string | null) { return entity ? lookup(this, "entity.", entity) : ""; },
	auditChanges(this: Controller, action: string | null, changes: string | null) {
		const entries = Object.entries(JSON.parse(changes || "{}") as Record<string, { old?: unknown; new?: unknown }>)
			.filter(([k, v]) => !k.endsWith("_id") && (action === "update" || ![null, undefined, "", false].includes((v.new ?? v.old) as never)));
		return entries.map(([k, v]) => {
			const label = lookup(this, "col.", k);
			const value = (raw: unknown) => ((k === "status" || k === "kind") && raw ? lookup(this, `${k}.`, raw as string)
				: k === "type" && raw ? lookup(this, "ciType.", raw as string) : show(raw, this));
			return action === "update" ? `${label}: ${value(v.old)} → ${value(v.new)}` : `${label}: ${value(v.new ?? v.old)}`;
		}).join("\n");
	}
};
