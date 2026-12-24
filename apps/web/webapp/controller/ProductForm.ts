import MessageToast from "sap/m/MessageToast";
import { showDecimal } from "../model/salesFormatter";
import { request } from "../service/Api";
import { O } from "./OrderBase";
import { openRecord, type Field, type Option } from "./RecordDialog";
import type SalesBase from "./SalesBase";
import { UNITS, type Row } from "./SalesBase";

export const PRODUCT_KINDS = ["service", "goods", "license", "bundle"];
const NONE: Option = { key: "", text: "–" };
const EXACT = { Accept: "application/json;IEEE754Compatible=true" };

/** Artikel anlegen oder ändern; liefert die Kennung. */
export async function editProduct(owner: SalesBase, existing?: Row): Promise<string | undefined> {
	const may = (p: string) => owner.session().permissions.includes(p), costs = may("sales.internal") || may("purchase.read");
	let id: string | undefined, groups: Option[] = [];
	if (!(await owner.run(async () => {
		const { value } = await request<{ value: Row[] }>("GET", `${O}/ProductGroups?$filter=${encodeURIComponent("Active eq true")}`, undefined, EXACT);
		groups = [NONE, ...value.map((g) => ({ key: g.ID, text: g.Name as string }))];
	}))) return undefined;
	const plain = ["Name", "Description", "Manufacturer", "ManufacturerNumber", "Gtin"];
	const fields: Field[] = [
		{ name: "Name", label: "sal.product", required: true }, { name: "Description", label: "description", type: "area", maxLength: 5000, hint: "sal.productDescriptionHint" },
		{ name: "Kind", label: "sal.productKind", type: "select", options: PRODUCT_KINDS.map((key) => ({ key, text: owner.text(`sal.kind.${key}`) })) }, { name: "GroupID", label: "sal.group", type: "select", options: groups },
		{ name: "UnitCode", label: "sal.unit", type: "select", options: UNITS.map(([key, text]) => ({ key, text })) }, { name: "TaxClass", label: "sal.taxClass", type: "select", options: ["standard", "reduced", "exempt"].map((key) => ({ key, text: owner.text(`sal.tax.${key}`) })) },
		{ name: "SalesPrice", label: "sal.salesPrice", type: "number", required: true }, ...(costs ? [{ name: "PurchasePrice", label: "sal.purchasePrice", type: "number" as const, hint: "sal.unitCostHint" }] : []),
		{ name: "Construction", label: "sal.construction", type: "check", hint: "sal.constructionHint", visible: "${r>/Kind} === 'service'" },
		{ name: "Stocked", label: "sal.stocked", type: "check", hint: "sal.stockedHint", visible: "${r>/Kind} === 'goods'" }, { name: "Tracking", label: "sal.trackingLabel", type: "select", options: ["none", "serial", "batch"].map((key) => ({ key, text: owner.text(`sal.tracking.${key}`) })), visible: "${r>/Kind} === 'goods' && !!${r>/Stocked}" },
		{ name: "Manufacturer", label: "sal.manufacturer", visible: "${r>/Kind} === 'goods' || ${r>/Kind} === 'license'" }, { name: "ManufacturerNumber", label: "sal.manufacturerNumber", visible: "${r>/Kind} === 'goods' || ${r>/Kind} === 'license'" }, { name: "Gtin", label: "sal.gtin", visible: "${r>/Kind} === 'goods'", maxLength: 14 },
		...(costs ? [{ name: "InternalNote", label: "sal.internalNote", type: "area" as const, maxLength: 5000, hint: "sal.internalNoteHint" }] : []), ...(existing ? [{ name: "Active", label: "sal.active", type: "check" as const, hint: "sal.activeHint" }] : [])
	];
	const saved = await openRecord(owner, {
		title: owner.text(existing ? "sal.product.edit" : "sal.product.create"), saveText: owner.text(existing ? "save" : "create"), fields,
		data: {
			...Object.fromEntries(plain.map((k) => [k, existing?.[k] ?? ""])), Kind: existing?.Kind ?? "service", GroupID: existing?.GroupID ?? "", UnitCode: existing?.UnitCode ?? "C62", TaxClass: existing?.TaxClass ?? "standard", SalesPrice: showDecimal(existing?.SalesPrice as string, 2),
			PurchasePrice: showDecimal(existing?.PurchasePrice as string, 2), Stocked: existing?.Stocked ?? false, Construction: existing?.Construction ?? false, Tracking: existing?.Tracking ?? "none", InternalNote: existing?.InternalNote ?? "", Active: existing?.Active ?? true
		},
		save: async (v) => {
			const { SalesPrice, PurchasePrice } = owner.decimals(v, ["SalesPrice", ...(costs ? ["PurchasePrice"] : [])]);
			const goods = v.Kind === "goods", stocked = goods && !!v.Stocked;
			const body = {
				...Object.fromEntries(plain.map((k) => [k, v[k]])), Gtin: goods ? v.Gtin || null : null, Kind: v.Kind, GroupID: v.GroupID || null, UnitCode: v.UnitCode, Unit: UNITS.find(([key]) => key === v.UnitCode)?.[1] ?? existing?.Unit, TaxClass: v.TaxClass, SalesPrice: SalesPrice ?? "0",
				Stocked: stocked, Construction: v.Kind === "service" && !!v.Construction, Tracking: stocked ? v.Tracking : "none", ...(costs ? { PurchasePrice, InternalNote: v.InternalNote } : {}), ...(existing ? { Active: v.Active } : {})
			};
			if (existing) await request("PATCH", `${O}/Products(${existing.ID})`, body, { "If-Match": existing["@odata.etag"] });
			id = existing?.ID ?? (await request<Row>("POST", `${O}/Products`, body)).ID;
		}
	});
	if (saved) MessageToast.show(owner.text("saved"));
	return saved ? id : undefined;
}

/** Preis pflegen: für eine Liste oder einen Kunden, als fester Preis oder Rabatt. */
export function editPrice(owner: SalesBase, keys: { ProductID?: string; PriceListID?: string; PartnerID?: string }, targets: { products?: Option[]; lists?: Option[] }, existing?: Row): Promise<boolean> {
	const mode = existing?.DiscountPercent !== undefined && existing.DiscountPercent !== null ? "discount" : "price";
	return openRecord(owner, {
		title: owner.text(existing ? "sal.price.edit" : "sal.price.create"),
		data: {
			ProductID: keys.ProductID ?? "", target: keys.PartnerID || !targets.lists?.length ? "partner" : "list", PriceListID: keys.PriceListID ?? targets.lists?.[0]?.key ?? "", PartnerID: keys.PartnerID ?? "", partnerName: "", mode, MinQuantity: showDecimal(existing?.MinQuantity as string) || "0",
			UnitPrice: showDecimal(existing?.UnitPrice as string, 2), DiscountPercent: showDecimal(existing?.DiscountPercent as string), ValidFrom: existing?.ValidFrom ?? "", ValidTo: existing?.ValidTo ?? ""
		},
		fields: [
			...(!existing && targets.products ? [{ name: "ProductID", label: "sal.product", type: "select" as const, required: true, options: targets.products }] : []),
			...(!existing && targets.lists ? [
				{ name: "target", label: "sal.price.target", type: "select" as const, options: [...(targets.lists.length ? [{ key: "list", text: owner.text("sal.priceList") }] : []), { key: "partner", text: owner.text("customer") }] },
				{ name: "PriceListID", label: "sal.priceList", type: "select" as const, options: targets.lists, visible: "${r>/target} === 'list'" }, { name: "PartnerID", label: "customer", type: "partner" as const, required: true, visible: "${r>/target} === 'partner'" }
			] : []),
			{ name: "mode", label: "sal.price.mode", type: "select", options: ["price", "discount"].map((key) => ({ key, text: owner.text(`sal.price.mode.${key}`) })) }, { name: "UnitPrice", label: "sal.unitPrice", type: "number", required: true, visible: "${r>/mode} === 'price'" },
			{ name: "DiscountPercent", label: "sal.discount", type: "number", required: true, visible: "${r>/mode} === 'discount'" }, { name: "MinQuantity", label: "sal.minQuantity", type: "number", hint: "sal.minQuantityHint" }, { name: "ValidFrom", label: "sal.validFrom", type: "date" }, { name: "ValidTo", label: "sal.validTo", type: "date" }
		],
		save: async (v) => {
			const n = owner.decimals(v, ["MinQuantity", v.mode === "price" ? "UnitPrice" : "DiscountPercent"]);
			const body = { MinQuantity: n.MinQuantity ?? "0", UnitPrice: n.UnitPrice ?? null, DiscountPercent: n.DiscountPercent ?? null, ValidFrom: v.ValidFrom || null, ValidTo: v.ValidTo || null };
			if (existing) await request("PATCH", `${O}/ProductPrices(${existing.ID})`, body, { "If-Match": existing["@odata.etag"] });
			else {
				const list = keys.PriceListID ?? (targets.lists && v.target === "list" ? v.PriceListID : undefined);
				await request("POST", `${O}/ProductPrices`, { ...body, ProductID: v.ProductID || undefined, ...(list ? { PriceListID: list } : { PartnerID: keys.PartnerID ?? (v.PartnerID || undefined) }) });
			}
		},
		...(existing ? { remove: { text: owner.text("delete"), action: () => request("DELETE", `${O}/ProductPrices(${existing.ID})`, undefined, { "If-Match": existing["@odata.etag"] }) } } : {})
	});
}
