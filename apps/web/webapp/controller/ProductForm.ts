import MessageToast from "sap/m/MessageToast";
import { showDecimal } from "../model/salesFormatter";
import { request } from "../service/Api";
import { block } from "../service/formBlocks";
import { O } from "./OrderBase";
import { openRecord, type Field, type Option } from "./RecordDialog";
import type SalesBase from "./SalesBase";
import { UNITS, type Row } from "./SalesBase";

/** Artikelart in der Oberfläche: Ware steht mit ihrer Materialart, alles andere mit der Art */
const MATERIALS = ["trade", "spare", "consumable", "accessory"];
export const PRODUCT_TYPES = ["service", "flat", ...MATERIALS, "license", "bundle"];
export const typeOf = (product: Row) => (product.Kind === "goods" ? product.MaterialType : product.Kind) as string;
const NONE: Option = { key: "", text: "–" };
const EXACT = { Accept: "application/json;IEEE754Compatible=true" };
/** Übliche Einheit je Artikelart, nur beim Anlegen vorgeschlagen */
const USUAL_UNIT: Record<string, string> = { service: "HUR", flat: "LS", license: "MON" };
const shape = (type: string) => ({ goods: MATERIALS.includes(type), labor: type === "service" || type === "flat", made: MATERIALS.includes(type) || type === "license" });
const whole = (value: unknown) => (/^\d+$/.test(String(value).trim()) ? Number(value) : null);

export async function productGroups(): Promise<Option[]> {
	const { value } = await request<{ value: Row[] }>("GET", `${O}/ProductGroups?$filter=${encodeURIComponent("Active eq true")}`, undefined, EXACT);
	return [NONE, ...value.map((g) => ({ key: g.ID, text: g.Name as string }))];
}
export const taxClasses = (owner: SalesBase): Option[] => ["standard", "reduced", "exempt"].map((key) => ({ key, text: owner.text(`sal.tax.${key}`) }));

/** Artikel anlegen oder ändern; liefert die Kennung. */
export async function editProduct(owner: SalesBase, existing?: Row): Promise<string | undefined> {
	const may = (p: string) => owner.session().permissions.includes(p), costs = may("sales.internal") || may("purchase.read");
	let id: string | undefined, groups: Option[] = [];
	if (!(await owner.run(async () => { groups = await productGroups(); }))) return undefined;
	const plain = ["Name", "Description", "Manufacturer", "ManufacturerNumber", "Gtin", "Plu"], type = existing ? typeOf(existing) : "service";
	const fields: Field[] = [
		{ name: "Type", group: "masterData", label: "sal.productKind", type: "select", options: PRODUCT_TYPES.map((key) => ({ key, text: owner.text(`sal.kind.${key}`) })) }, { name: "Name", label: "sal.product", required: true },
		{ name: "Description", label: "description", type: "area", maxLength: 5000, hint: "sal.productDescriptionHint" }, { name: "GroupID", label: "sal.group", type: "select", options: groups },
		{ name: "UnitCode", label: "sal.unit", type: "select", options: UNITS.map(([key, text]) => ({ key, text })) }, { name: "SalesPrice", group: "mask.prices", label: "sal.salesPrice", type: "number", required: true },
		...(costs ? [{ name: "PurchasePrice", label: "sal.purchasePrice", type: "number" as const, hint: "sal.unitCostHint" }] : []), { name: "TaxClass", label: "sal.taxClass", type: "select", options: taxClasses(owner) },
		{ name: "PlannedMinutes", group: "mask.stockDetails", label: "sal.plannedMinutes", type: "number", hint: "sal.plannedHint", visible: "!!${r>/labor}" }, { name: "Construction", label: "sal.construction", type: "check", hint: "sal.constructionHint", visible: "!!${r>/labor}" },
		{ name: "ReverseChargeGoods", label: "sal.reverseCharge", type: "check", hint: "sal.reverseChargeHint", visible: "!!${r>/goods}" },
		{ name: "Stocked", label: "sal.stocked", type: "check", hint: "sal.stockedHint", visible: "!!${r>/goods}" }, { name: "Tracking", label: "sal.trackingLabel", type: "select", options: ["none", "serial", "batch"].map((key) => ({ key, text: owner.text(`sal.tracking.${key}`) })), visible: "!!${r>/goods} && !!${r>/Stocked}" },
		{ name: "ForShop", group: "sal.usageFlags", label: "sal.forShop", type: "check", hint: "sal.forShopHint" }, { name: "Plu", label: "sal.plu", hint: "sal.pluHint", maxLength: 5, visible: "!!${r>/ForShop}" }, { name: "ForService", label: "sal.forService", type: "check", hint: "sal.forServiceHint" },
		{ name: "Manufacturer", group: "sal.furtherData", label: "sal.manufacturer", visible: "!!${r>/made}" }, { name: "ManufacturerNumber", label: "sal.manufacturerNumber", visible: "!!${r>/made}" }, { name: "Gtin", label: "sal.gtin", visible: "!!${r>/goods}", maxLength: 14 },
		...(costs ? [{ name: "InternalNote", label: "sal.internalNote", type: "area" as const, maxLength: 5000, hint: "sal.internalNoteHint" }] : []), ...(existing ? [{ name: "Active", label: "sal.active", type: "check" as const, hint: "sal.activeHint" }] : [])
	];
	const saved = await openRecord(owner, {
		title: owner.text(existing ? "sal.product.edit" : "sal.product.create"), saveText: owner.text(existing ? "save" : "create"), fields,
		data: {
			...Object.fromEntries(plain.map((k) => [k, existing?.[k] ?? ""])), Type: type, ...shape(type), GroupID: existing?.GroupID ?? "", UnitCode: existing?.UnitCode ?? USUAL_UNIT[type], TaxClass: existing?.TaxClass ?? "standard", SalesPrice: showDecimal(existing?.SalesPrice as string, 2),
			PurchasePrice: showDecimal(existing?.PurchasePrice as string, 2), PlannedMinutes: String((existing?.PlannedMinutes as number | null) ?? ""), Stocked: existing?.Stocked ?? false, Construction: existing?.Construction ?? false, ReverseChargeGoods: existing?.ReverseChargeGoods ?? false, Tracking: existing?.Tracking ?? "none", InternalNote: existing?.InternalNote ?? "", ForShop: existing?.ForShop ?? true, ForService: existing?.ForService ?? true, Active: existing?.Active ?? true
		},
		changed: (name, model) => {
			if (name !== "Type") return;
			const next = model.getProperty("/Type") as string, { goods, ...rest } = shape(next);
			model.setData({ goods, ...rest, ...(existing ? {} : { UnitCode: USUAL_UNIT[next] ?? "C62", Stocked: goods }) }, true);
		},
		save: async (v) => {
			const { SalesPrice, PurchasePrice, PlannedMinutes } = owner.decimals(v, ["SalesPrice", "PlannedMinutes", ...(costs ? ["PurchasePrice"] : [])]);
			const { goods, labor } = shape(v.Type as string), stocked = goods && !!v.Stocked;
			const body = {
				...Object.fromEntries(plain.map((k) => [k, v[k]])), Gtin: goods ? v.Gtin || null : null, Plu: String(v.Plu ?? "").trim() || null, Kind: goods ? "goods" : v.Type, MaterialType: goods ? v.Type : "trade", GroupID: v.GroupID || null, UnitCode: v.UnitCode, Unit: UNITS.find(([key]) => key === v.UnitCode)?.[1] ?? existing?.Unit, TaxClass: v.TaxClass, SalesPrice: SalesPrice ?? "0",
				PlannedMinutes: labor && PlannedMinutes ? whole(PlannedMinutes) ?? 0 : null, ForShop: !!v.ForShop, ForService: !!v.ForService, Stocked: stocked, Construction: labor && !!v.Construction, ReverseChargeGoods: goods && !!v.ReverseChargeGoods, Tracking: stocked ? v.Tracking : "none", ...(costs ? { PurchasePrice, InternalNote: v.InternalNote } : {}), ...(existing ? { Active: v.Active } : {})
			};
			if (existing) await request("PATCH", `${O}/Products(${existing.ID})`, body, { "If-Match": existing["@odata.etag"] });
			id = existing?.ID ?? (await request<Row>("POST", `${O}/Products`, body)).ID;
		}
	});
	if (saved) MessageToast.show(owner.text("saved"));
	return saved ? id : undefined;
}

/** Selten gebrauchte Angaben: Bestelltext, Garantie, Nachfolger, Außenhandel */
export function editProductDetails(owner: SalesBase, product: Row): Promise<boolean> {
	const costs = "PurchaseText" in product, goods = product.Kind === "goods";
	return openRecord(owner, {
		title: owner.text("sal.moreData"), page: true,
		data: {
			PurchaseText: product.PurchaseText ?? "", WarrantyMonths: String((product.WarrantyMonths as number | null) ?? ""), Website: product.Website ?? "", SuccessorID: product.SuccessorID ?? "", productName: (product.Successor as Row | null)?.Name ?? "",
			NetWeight: showDecimal(product.NetWeight as string), OriginCountry: product.OriginCountry ?? "", CustomsNumber: product.CustomsNumber ?? ""
		},
		fields: [
			...block("mb.purchase", [...(costs ? [{ name: "PurchaseText", label: "sal.purchaseText", type: "area" as const, maxLength: 2000, hint: "sal.purchaseTextHint" }] : []), { name: "SuccessorID", label: "sal.successor", type: "product", hint: "sal.addProduct" }, { name: "Website", label: "sal.website", maxLength: 500 }]),
			...block("mb.foreignTrade", goods ? [{ name: "WarrantyMonths", label: "sal.warrantyMonths", type: "number" as const }, { name: "NetWeight", label: "sal.netWeight", type: "number" as const }, { name: "OriginCountry", label: "sal.originCountry", maxLength: 2, hint: "sal.originHint" }, { name: "CustomsNumber", label: "sal.customsNumber", maxLength: 11 }] : [])
		],
		save: async (v) => {
			const { NetWeight, WarrantyMonths } = owner.decimals(v, ["NetWeight", "WarrantyMonths"]);
			await request("PATCH", `${O}/Products(${product.ID})`, {
				...(costs ? { PurchaseText: v.PurchaseText } : {}), Website: v.Website, SuccessorID: (v.productName && v.SuccessorID) || null, WarrantyMonths: WarrantyMonths ? whole(WarrantyMonths) ?? -1 : null, NetWeight, OriginCountry: (v.OriginCountry as string).trim().toUpperCase() || null, CustomsNumber: (v.CustomsNumber as string).trim() || null
			}, { "If-Match": product["@odata.etag"] });
		}
	});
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
			...block("mask.prices", [{ name: "mode", label: "sal.price.mode", type: "select", options: ["price", "discount"].map((key) => ({ key, text: owner.text(`sal.price.mode.${key}`) })) }, { name: "UnitPrice", label: "sal.unitPrice", type: "number", required: true, visible: "${r>/mode} === 'price'" },
			{ name: "DiscountPercent", label: "sal.discount", type: "number", required: true, visible: "${r>/mode} === 'discount'" }, { name: "MinQuantity", label: "sal.minQuantity", type: "number", hint: "sal.minQuantityHint" }]), ...block("sal.validity", [{ name: "ValidFrom", label: "sal.validFrom", type: "date" }, { name: "ValidTo", label: "sal.validTo", type: "date" }])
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
