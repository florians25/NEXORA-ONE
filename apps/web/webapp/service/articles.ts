import type Input from "sap/m/Input";
import { request } from "./Api";

export interface Article { ID: string; Number: string; Name: string; Kind: string; Gtin?: string | null; PreviousNumber?: string; ManufacturerNumber?: string }
const O = "/odata/v4", quoted = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** Artikel zu einer eingetippten Nummer: eigene, frühere, GTIN oder Herstellernummer, auch ohne deren Trennzeichen. Die eigene geht vor. */
export async function articleByNumber(number: string, filter = "Active eq true and ForService eq true"): Promise<Article | "many" | null> {
	const bare = number.toLowerCase().replace(/[^a-z0-9]/g, "");
	const same = ["Number", "PreviousNumber", "Gtin", "ManufacturerNumber"].map((f) => `${f} eq ${quoted(number)}`).join(" or ") + (bare.length > 2 ? ` or ManufacturerKey eq ${quoted(bare)}` : "");
	const { value } = await request<{ value: Article[] }>("GET", `${O}/Products?${new URLSearchParams({ $select: "ID,Number,Name,Kind,Gtin,PreviousNumber,ManufacturerNumber", $top: "5", $filter: `${filter} and (${same})` }).toString()}`);
	return value.find((x) => x.Number === number) ?? value.find((x) => x.Gtin === number || x.PreviousNumber === number) ?? value.find((x) => x.ManufacturerNumber === number) ?? (value.length > 1 ? "many" : value[0] ?? null);
}
/** Eingabefeld mit Vorschlägen: Eine ganze Nummer wirkt, als wäre der Artikel aus der Liste gewählt. */
export async function takeNumber(input: Input, load: (id: string, article: Article) => Promise<object[]>, show: (products: object[]) => void): Promise<void> {
	const term = input.getValue().trim();
	if (input.getSelectedKey() || !/^[\w./-]*\d[\w./-]{3,}$/.test(term)) return;
	const hit = await articleByNumber(term);
	if (!hit || hit === "many" || input.getValue().trim() !== term) return;
	const products = await load(hit.ID, hit);
	if (!products.length) return;
	show(products);
	input.setSelectedKey(hit.ID);
}
