import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import type BaseController from "../controller/BaseController";
import { request } from "./Api";
import type { ListField, Option } from "./ListSupport";

interface CustomFilter { key: string; label: string; type: string; options: string[] }
/** Recht, das der Server für eigene Felder je Art verlangt; ohne es entstehen weder Filter noch Anfragen */
const READ: Record<string, string> = { ticket: "ticket.internal", partner: "partner.internal", asset: "ci.internal", order: "order.internal", item: "product.read", contract: "contract.internal", project: "project.read" };

/** Auswahl- und Ja/Nein-Felder als „Feld: Wert“. Schlüssel kodiert, weil die Liste gewählte Werte mit Komma trennt. */
const optionsOf = (owner: BaseController, fields: CustomFilter[]): Option[] =>
	fields.flatMap((f) => (f.type === "boolean" ? [["true", owner.text("wf.yes")], ["false", owner.text("wf.no")]] : f.options.map((o) => [o, o])).map(([v, text]) => ({ key: encodeURIComponent(`${f.key}=${v}`), text: `${f.label}: ${text}` })));
/** Werte desselben Feldes gelten als Oder, verschiedene Felder als Und */
export function customFilter(keys: string[]): Filter | undefined {
	const groups = new Map<string, Filter[]>();
	for (const key of keys) { const pair = decodeURIComponent(key), field = pair.split("=")[0]; groups.set(field, [...(groups.get(field) ?? []), new Filter("CustomValues", FilterOperator.Contains, `|${pair}|`)]); }
	return groups.size ? new Filter({ and: true, filters: [...groups.values()].map((filters) => new Filter({ and: false, filters })) }) : undefined;
}
/** Angaben für die Filterleiste: Auswahlliste und Textsuche, jeweils nur, wenn es passende Felder gibt. */
export function customFilters(owner: BaseController, object: string) {
	const fields = owner.session().permissions.includes(READ[object]) ? request<{ value: CustomFilter[] }>("GET", `/api/v1/custom-filters/${object}`).then((r) => r.value) : Promise.resolve([]);
	const options = fields.then((f) => optionsOf(owner, f));
	return { options, hasText: fields.then((f) => f.some((x) => x.type !== "boolean" && x.type !== "select")) };
}
/** Nur die Bedingungen: genügt, um eine gespeicherte Ansicht zu zählen */
export const customRules: ListField[] = [
	{ key: "custom", label: "wf.customFields", kind: "multi", filter: customFilter },
	{ key: "customText", label: "wf.customText", kind: "search", filter: ([v]) => (v.trim() ? new Filter("CustomValues", FilterOperator.Contains, v.trim()) : undefined) }
];
/** Zwei Felder für ListSupport */
export function customFields(owner: BaseController, object: string): ListField[] {
	if (!owner.session().permissions.includes(READ[object])) return [];
	const { options, hasText } = customFilters(owner, object);
	return [{ ...customRules[0], options: () => options, available: options.then((o) => o.length > 0) }, { ...customRules[1], available: hasText }];
}
