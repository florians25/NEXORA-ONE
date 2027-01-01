import { compare } from "@nexora/domain";
import type { App, Field, Values } from "../app.ts";
import type { Row } from "../api.ts";
import { price, str, typed } from "../format.ts";
import { ifMatch } from "./common.ts";
import { map, partners, productGroups } from "./lookups.ts";

// Artikel anlegen und ändern. Stamm, Lieferant und Mindestbestand liegen am Server getrennt; hier ist es eine Maske.

const TYPES: Record<string, string> = { trade: "Handelsware", spare: "Ersatzteil", accessory: "Zubehör", consumable: "Verbrauchsmaterial", service: "Leistung nach Zeit", flat: "Pauschale", license: "Lizenz oder Abo" };
const TAX = { standard: "Voller Steuersatz", reduced: "Ermäßigter Steuersatz", exempt: "Steuerfrei" }, TRACK = { none: "Nur Menge", serial: "Mit Seriennummer", batch: "Mit Charge" };
const UNIT: Record<string, string> = { C62: "Stück", HUR: "Stunde", DAY: "Tag", MON: "Monat", ANN: "Jahr", LS: "pauschal", MTR: "Meter", KMT: "Kilometer", KGM: "Kilogramm", SET: "Set", XPK: "Packung", XRO: "Rolle" }, USUAL: Record<string, string> = { service: "HUR", flat: "LS", license: "MON" };
export interface Preset { text?: string; supplier?: { id: string; name: string } }
interface Offer { version: number; supplierId: string; supplier: string; supplierNumber: string; supplierName: string; price: string; minimumQuantity: string; packSize: string; leadDays: number; validTo: string | null; website: string; note: string; preferred: boolean; blocked: boolean; tiers: { minQuantity: string; price: string }[] }
interface Level { available: string; onOrder: string; minimumStock: string; targetStock: string; locationId: string | null; planningVersion: number }
/** Was getippt wurde, sagt meist schon, was es ist: GTIN, Herstellernummer oder Bezeichnung */
export const guess = (text = ""): { name?: string; gtin?: string; code?: string } => (/^(\d{8}|\d{12,14})$/.test(text) ? { gtin: text } : /^\S*\d\S*$/.test(text) ? { code: text } : text ? { name: text } : {});
const at = (v: unknown) => (v === null || v === undefined ? "" : typed(v)), whole = (v: unknown) => Math.max(0, Math.floor(Number(v) || 0)), offers = (app: App, id: string) => app.api.get<{ value: Offer[] }>(`/api/v1/products/${id}/suppliers`).then((r) => r.value);
/** Was die Maske nicht zeigt, bleibt beim Speichern stehen */
const terms = (o?: Offer) => (o ? { supplierName: o.supplierName, minimumQuantity: o.minimumQuantity, packSize: o.packSize, validTo: o.validTo, website: o.website, note: o.note, blocked: o.blocked, tiers: o.tiers } : {});

async function mask(app: App, title: string, action: string, preset: Preset, row?: Row, offer?: Offer, plan?: Level, id?: string): Promise<string | undefined> {
  const seller = app.api.may("purchase.write"), cost = app.api.may("sales.internal") || app.api.may("purchase.read"), stock = app.api.may("stock.write", "stock.read"), known = guess(preset.text), groups = await app.run(() => productGroups(app)), unit = str(row?.UnitCode);
  if (!groups) return undefined;
  const supplier = offer ? { id: offer.supplierId, name: offer.supplier } : preset.supplier, bundle = row?.Kind === "bundle", is = (v: Values) => str(v.type) in TYPES && !["service", "flat", "license"].includes(str(v.type)), made = (v: Values) => is(v) || v.type === "license", stocked = (v: Values) => is(v) && v.Stocked === true, chosen = (v: Values) => Boolean(v.supplierId);
  let saved = id, now = id ? row : undefined;
  const fields: Field[] = [
    { key: "Name", label: "Bezeichnung", required: true, max: 200, value: row?.Name ?? known.name, retype: Boolean(row) && !id }, { key: "type", label: "Art", kind: "select", required: true, value: row ? (row.Kind === "goods" ? row.MaterialType : row.Kind) : "trade", options: bundle ? [{ id: "bundle", name: "Paket" }] : map(TYPES) },
    { key: "UnitCode", label: "Einheit", kind: "select", required: Boolean(row), value: unit, options: [...(unit && !UNIT[unit] ? [{ id: unit, name: str(row?.Unit) }] : []), ...map(UNIT)], help: row ? "" : "Leer lassen: Stück, bei Leistungen Stunde, bei Lizenzen Monat." }, { key: "GroupID", label: "Warengruppe", kind: "select", value: row?.GroupID, options: groups },
    { key: "h1", label: "Preise netto", kind: "head" }, { key: "SalesPrice", label: "Verkaufspreis", kind: "number", required: true, value: at(row?.SalesPrice) }, ...(cost ? [{ key: "PurchasePrice", label: "Einkaufspreis", kind: "number" as const, value: at(row?.PurchasePrice) }] : []), { key: "TaxClass", label: "Steuerklasse", kind: "select", required: true, value: row?.TaxClass, options: map(TAX) },
    { key: "h2", label: "Hersteller", kind: "head", when: made }, { key: "Manufacturer", label: "Hersteller", max: 100, value: row?.Manufacturer, when: made }, { key: "ManufacturerNumber", label: "Herstellernummer", max: 100, value: row?.ManufacturerNumber ?? known.code, when: made }, { key: "Gtin", label: "GTIN (EAN)", max: 14, value: row?.Gtin ?? known.gtin, when: is, help: "Strichcode auf der Packung. Lässt sich hier einscannen." },
    { key: "h3", label: "Lager", kind: "head", when: is }, { key: "Stocked", label: "Lagergeführt", kind: "check", value: row ? row.Stocked : true, when: is }, { key: "Tracking", label: "Verfolgung", kind: "select", required: true, value: row?.Tracking, options: map(TRACK), when: stocked },
    ...(stock ? [{ key: "minimumStock", label: "Mindestbestand", kind: "number" as const, value: Number(plan?.minimumStock) ? at(plan?.minimumStock) : "", when: stocked, help: "Darunter schlägt Nexora eine Bestellung vor." }, { key: "targetStock", label: "Auffüllen bis", kind: "number" as const, value: Number(plan?.targetStock) ? at(plan?.targetStock) : "", when: stocked, help: "Leer lassen: bis zum Mindestbestand." }] : []),
    ...(seller && !bundle ? [{ key: "h4", label: "Lieferant", kind: "head" as const }, { key: "supplierId", label: "Lieferant", kind: "lookup" as const, find: partners(app, "IsSupplier eq true and Status eq 'active'"), ...(supplier ? { value: supplier.id, shown: supplier.name } : {}) }, { key: "price", label: "Preis dort netto", kind: "number" as const, value: at(offer?.price), when: chosen, help: "Leer lassen: wie der Einkaufspreis oben." }, { key: "supplierNumber", label: "Bestellnummer dort", max: 100, value: offer?.supplierNumber, when: chosen }, { key: "leadDays", label: "Lieferzeit in Tagen", kind: "number" as const, value: offer ? String(offer.leadDays) : "", when: chosen }] : []),
    { key: "h5", label: "Texte", kind: "head" }, { key: "Description", label: "Beschreibung", kind: "long", value: row?.Description, help: "Steht auf Angebot, Auftrag und Rechnung." }, { key: "h6", label: "Verwendung", kind: "head" }, { key: "ForShop", label: "Verkauf an der Kasse", kind: "check", value: row ? row.ForShop : true, help: "Erscheint an der Kasse, am Verkäuferplatz und in der App" }, { key: "Plu", label: "PLU-Nummer", max: 5, value: row?.Plu, when: (v) => v.ForShop === true, help: "Kurznummer zum Eintippen an der Kasse, bis zu fünf Ziffern" }, { key: "ForService", label: "Dienstleistung", kind: "check", value: row ? row.ForService : true, help: "Erscheint in Angebot, Auftrag, Voranschlag, Ticket und Reparatur" }, ...(id ? [{ key: "Active", label: "Aktiv", kind: "check" as const, value: row?.Active }] : []),
  ];
  return app.form(title, fields, async (v) => {
    const text = (k: string) => str(v[k]).trim(), type = str(v.type), goods = is(v), keep = stocked(v), labor = type === "service" || type === "flat", code = str(v.UnitCode) || USUAL[type] || "C62";
    const body = {
      Name: text("Name"), Kind: goods ? "goods" : type, MaterialType: goods ? type : "trade", UnitCode: code, Unit: UNIT[code] ?? row?.Unit, GroupID: v.GroupID || null, SalesPrice: str(v.SalesPrice), ...(cost ? { PurchasePrice: str(v.PurchasePrice) || null } : {}), TaxClass: v.TaxClass, Stocked: keep, Tracking: keep ? v.Tracking : "none", Description: str(v.Description), ForShop: v.ForShop, Plu: v.ForShop ? text("Plu") || null : row?.Plu ?? null, ForService: v.ForService,
      Manufacturer: made(v) ? text("Manufacturer") : "", ManufacturerNumber: made(v) ? text("ManufacturerNumber") : "", Gtin: goods ? text("Gtin") || null : null, Construction: labor && row?.Construction === true, ReverseChargeGoods: goods && row?.ReverseChargeGoods === true, PlannedMinutes: labor ? row?.PlannedMinutes ?? null : null, ...(id ? { Active: v.Active } : {}),
    };
    // Scheitert ein späterer Schritt, ändert der nächste Versuch den schon angelegten Artikel, statt einen zweiten anzulegen
    const kept = now ? await app.api.change("Products", now, body) : await app.api.create("Products", body);
    saved = str(kept.ID); now = await app.api.one("Products", saved);
    const to = str(v.supplierId), own = str(v.price) || str(v.PurchasePrice);
    if (seller && to && (own || offer)) {
      const have = (await offers(app, saved)).find((o) => o.supplierId === to);
      await app.api.call("PUT", `/api/v1/products/${saved}/suppliers/${to}`, { ...terms(have ?? (offer?.supplierId === to ? offer : undefined)), preferred: !have?.blocked, price: own || "0", supplierNumber: text("supplierNumber"), leadDays: whole(v.leadDays) }, ifMatch(have?.version ?? 0));
    }
    if (stock && keep && (str(v.minimumStock) || Number(plan?.minimumStock))) {
      const low = str(v.minimumStock) || "0", high = str(v.targetStock), level = await app.api.get<Level>(`/api/v1/stock/products/${saved}`);
      await app.api.call("PUT", `/api/v1/stock/products/${saved}/planning`, { minimumStock: low, targetStock: high && compare(high, low) >= 0 ? high : low, locationId: level.locationId }, ifMatch(level.planningVersion));
    }
    return saved;
  }, action);
}
export const mayCreate = (app: App) => app.api.may("product.write");
const created = async (app: App, id: string | undefined) => { if (id) app.say(`Artikel ${str((await app.run(() => app.api.one("ProductList", id)))?.Number)} angelegt.`, "good"); return id; };
export const newArticle = async (app: App, preset: Preset = {}): Promise<string | undefined> => created(app, await mask(app, "Artikel anlegen", "Anlegen", preset));
const details = (app: App, id: string) => app.run(() => Promise.all([app.api.one("Products", id), app.api.may("purchase.read") ? offers(app, id) : [], app.api.may("stock.read") ? app.api.get<Level>(`/api/v1/stock/products/${id}`).catch(() => undefined) : undefined]));
export async function editArticle(app: App, id: string): Promise<boolean> {
  const d = await details(app, id);
  if (!d || !(await mask(app, `Artikel ${str(d[0].Number)} ändern`, "Speichern", {}, d[0], d[1].find((o) => !o.blocked), d[2], id))) return false;
  app.say("Artikel gespeichert.", "good");
  return true;
}
/** Neuer Artikel nach Vorlage. Die GTIN gehört nur zum Original. */
export async function copyArticle(app: App, id: string): Promise<string | undefined> {
  const d = await details(app, id);
  if (!d) return undefined;
  if (d[0].Kind === "bundle") { app.say("Ein Paket hat eine Stückliste; kopieren geht in der Weboberfläche.", "bad"); return undefined; }
  return created(app, await mask(app, `Neuer Artikel nach Vorlage ${str(d[0].Number)}`, "Anlegen", {}, { ...d[0], Gtin: null, Plu: null }, d[1].find((o) => !o.blocked), d[2]));
}
/** Konditionen eines Lieferanten */
export async function offerForm(app: App, id: string): Promise<boolean> {
  const list = await app.run(() => offers(app, id));
  if (!list) return false;
  const pick = list.length ? await app.choose<string>("Lieferant des Artikels", [...list.map((o) => ({ label: o.supplier, hint: `${price(o.price)}, ${o.leadDays} Tage${o.preferred ? ", bevorzugt" : ""}${o.blocked ? ", gesperrt" : ""}`, value: o.supplierId })), { label: "Weiterer Lieferant ...", value: "" }]) : "";
  if (pick === undefined) return false;
  const o = list.find((x) => x.supplierId === pick), ok = await app.form(o ? `Konditionen: ${o.supplier}` : "Lieferant zum Artikel", [
    ...(o ? [] : [{ key: "supplierId", label: "Lieferant", kind: "lookup" as const, required: true, find: partners(app, "IsSupplier eq true and Status eq 'active'") }]), { key: "price", label: "Preis netto", kind: "number", required: true, value: at(o?.price) }, { key: "supplierNumber", label: "Bestellnummer dort", max: 100, value: o?.supplierNumber }, { key: "leadDays", label: "Lieferzeit in Tagen", kind: "number", value: String(o?.leadDays ?? 0) },
    { key: "minimumQuantity", label: "Mindestmenge", kind: "number", value: typed(o?.minimumQuantity ?? "1") }, { key: "packSize", label: "Packungsgröße", kind: "number", value: typed(o?.packSize ?? "1") }, { key: "validTo", label: "Preis gültig bis", kind: "date", value: o?.validTo }, { key: "preferred", label: "Bevorzugt", kind: "check", value: o?.preferred ?? !list.length }, { key: "blocked", label: "Gesperrt", kind: "check", value: o?.blocked ?? false },
  ], async (v) => {
    const to = o?.supplierId ?? str(v.supplierId), have = o ?? list.find((x) => x.supplierId === to);
    await app.api.call("PUT", `/api/v1/products/${id}/suppliers/${to}`, { ...terms(have), price: v.price, supplierNumber: str(v.supplierNumber), leadDays: whole(v.leadDays), minimumQuantity: str(v.minimumQuantity) || "1", packSize: str(v.packSize) || "1", validTo: v.validTo, preferred: v.preferred, blocked: v.blocked }, ifMatch(have?.version ?? 0));
    return true;
  }, "Speichern");
  if (ok) app.say("Konditionen gespeichert.", "good");
  return ok === true;
}
