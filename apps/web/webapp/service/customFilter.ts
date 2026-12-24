import Filter from "sap/ui/model/Filter";
import FilterOperator from "sap/ui/model/FilterOperator";
import type BaseController from "../controller/BaseController";
import type { Option } from "../controller/RecordDialog";
import { request } from "./Api";

interface CustomFilter { key: string; label: string; type: string; options: string[] }
/** Auswahl- und Ja/Nein-Felder als „Feld: Wert“. Schlüssel kodiert, weil die Liste gewählte Werte mit Komma trennt. */
export async function customOptions(owner: BaseController): Promise<Option[]> {
	const { value } = await request<{ value: CustomFilter[] }>("GET", "/api/v1/custom-filters/ticket");
	return value.flatMap((f) => (f.type === "boolean" ? [["true", owner.text("wf.yes")], ["false", owner.text("wf.no")]] : f.options.map((o) => [o, o])).map(([v, text]) => ({ key: encodeURIComponent(`${f.key}=${v}`), text: `${f.label}: ${text}` })));
}
/** Werte desselben Feldes gelten als Oder, verschiedene Felder als Und */
export function customFilter(keys: string[]): Filter | undefined {
	const groups = new Map<string, Filter[]>();
	for (const key of keys) { const pair = decodeURIComponent(key), field = pair.split("=")[0]; groups.set(field, [...(groups.get(field) ?? []), new Filter("CustomValues", FilterOperator.Contains, `|${pair}|`)]); }
	return groups.size ? new Filter({ and: true, filters: [...groups.values()].map((filters) => new Filter({ and: false, filters })) }) : undefined;
}
