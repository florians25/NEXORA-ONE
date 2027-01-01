import { request } from "./Api";

const O = "/odata/v4";
export interface ProductGroup { ID: string; Name: string; ParentID: string | null }

/** Alle aktiven Warengruppen; die Schnittstelle liefert höchstens 200 je Seite */
export async function loadGroups(filter = "Active eq true"): Promise<ProductGroup[]> {
	const all: ProductGroup[] = [];
	for (let skip = 0; ; skip += 200) {
		const { value } = await request<{ value: ProductGroup[] }>("GET", `${O}/ProductGroups?${new URLSearchParams({ $select: "ID,Name,ParentID", $filter: filter, $orderby: "Name", $top: "200", $skip: String(skip) }).toString()}`);
		all.push(...value);
		if (value.length < 200) return all;
	}
}
/** Auswahl „Warengruppe“ und darunter „Warengruppe / Untergruppe“ */
export function groupOptions(groups: ProductGroup[]): { key: string; text: string }[] {
	const names = new Map(groups.map((g) => [g.ID, g.Name]));
	return groups.map((g) => ({ key: g.ID, text: g.ParentID && names.has(g.ParentID) ? `${names.get(g.ParentID)!} / ${g.Name}` : g.Name })).sort((a, b) => a.text.localeCompare(b.text, "de"));
}
