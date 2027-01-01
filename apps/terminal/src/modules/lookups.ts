import type { App, Field, Filled, Values } from "../app.ts";
import { quoted, ServerError, type Row } from "../api.ts";
import { amount, price, str, sub } from "../format.ts";

export const partners = (app: App, filter = "Status ne 'archived'") => async (q: string) =>
  (await app.api.list("BusinessPartners", { search: q, filter, orderby: "Name", top: 60, select: "ID,Number,Name,CustomerNumber" })).rows.map((r) => ({ id: str(r.ID), name: str(r.Name), hint: str(r.CustomerNumber) || str(r.Number) }));
export const customers = (app: App) => partners(app, "IsCustomer eq true and Status eq 'active'");
export const contacts = (app: App, key = "partnerId") => async (_q: string, v: Values) =>
  (await app.api.list("Contacts", { filter: `PartnerID eq ${str(v[key])}`, orderby: "LastName", top: 60 })).rows.map((r) => ({ id: str(r.ID), name: `${str(r.FirstName)} ${str(r.LastName)}`.trim(), hint: str(r.Phone) || str(r.Mobile) }));
export const sites = (app: App, key = "partnerId") => async (_q: string, v: Values) =>
  (await app.api.list("Sites", { filter: `PartnerID eq ${str(v[key])}`, orderby: "IsPrimary desc,Name", top: 60 })).rows.map((r) => ({ id: str(r.ID), name: str(r.Name), hint: [str(r.Street), str(r.City)].filter(Boolean).join(", ") }));
export const agents = (app: App) => async (q: string) =>
  (await app.api.list("Agents", { filter: ["Active eq true", ...(q ? [`contains(DisplayName,${quoted(q)})`] : [])].join(" and "), orderby: "DisplayName", top: 60 })).rows.map((r) => ({ id: str(r.ID), name: str(r.DisplayName) }));
export const products = (app: App, filter = "Active eq true") => async (q: string) =>
  (await app.api.list("ProductList", { search: q, filter, orderby: "Number", top: 60 })).rows.map((r) => ({ id: str(r.ID), name: str(r.Name), hint: str(r.Number) }));
/** Artikelsuche der Positionserfassung mit freiem Bestand und Preis */
export const articles = (app: App, buying = false) => async (q: string) => {
  const rows = (await app.api.list("ProductList", { search: q, filter: buying ? "Active eq true" : "Active eq true and ForService eq true", orderby: "Number", top: 60 }).then((x) => ({ rows: wholeFirst(q, x.rows) }))).rows, goods = rows.filter((r) => r.Stocked === true), stock = goods.length && app.api.may("stock.read") ? (await app.api.list("StockProducts", { filter: goods.map((r) => `ID eq ${str(r.ID)}`).join(" or "), top: 60 })).rows : [];
  return rows.map((r) => { const s = stock.find((x) => x.ID === r.ID); return { id: str(r.ID), name: `${str(r.Number)}  ${str(r.Name)}${r.ManufacturerNumber && !str(r.Name).includes(str(r.ManufacturerNumber)) ? `  ${str(r.ManufacturerNumber)}` : ""}`, hint: `${s ? `frei ${amount(s.Available)}` : ""} ${price(buying ? r.PurchasePrice : r.SalesPrice).padStart(10)}` }; });
};
/** Eine Zeile zum Artikel: freier Bestand, was unterwegs ist, Lieferant */
export const articleInfo = (app: App) => async (id: string): Promise<string> => {
  const [r, s] = await Promise.all([app.api.list("ProductList", { filter: `ID eq ${id}`, top: 1 }).then((x) => x.rows[0]), app.api.may("stock.read") ? app.api.list("StockProducts", { filter: `ID eq ${id}`, top: 1 }).then((x) => x.rows[0]) : undefined]);
  return r ? [s ? `frei ${amount(s.Available)} ${str(r.Unit)}` : "", s && Number(s.OnOrder) ? `bestellt ${amount(s.OnOrder)}` : "", str(r.MainSupplier) ? `Lieferant ${str(r.MainSupplier)}` : r.Stocked && app.api.may("purchase.read") ? "ohne Lieferant" : ""].filter(Boolean).join(", ") : "";
};
/** Artikel zu einer getippten oder gescannten Nummer */
export const articleId = async (app: App, code: string, buying = false): Promise<string | undefined> => {
  const c = quoted(code), bare = code.toLowerCase().replace(/[^a-z0-9]/g, ""), find = (maker: string) => app.api.list("ProductList", { filter: `(Number eq ${c} or Gtin eq ${c}${maker}) and Active eq true${buying ? "" : " and ForService eq true"}`, top: 3 });
  // Ein Server vor Migration 0130 kennt den Vergleich ohne Trennzeichen nicht; dann gilt die Herstellernummer, wie sie geschrieben steht
  const { rows } = await find(bare.length > 2 ? ` or ManufacturerKey eq ${quoted(bare)}` : "").catch((e: unknown) => { if (e instanceof ServerError && e.status === 400) return find(` or ManufacturerNumber eq ${c}`); throw e; });
  // Die eigene Nummer geht vor, dann der Strichcode, zuletzt die Herstellernummer, wenn sie eindeutig ist
  const hit = rows.find((r) => r.Number === code) ?? rows.find((r) => r.Gtin === code) ?? (rows.length === 1 ? rows[0] : undefined);
  return hit ? str(hit.ID) : undefined;
};
/** Ohne Eindeutigkeit entscheidet die Suche; eine ganze Nummer steht darin oben */
const wholeFirst = (q: string, rows: Row[]) => { const t = q.trim().toLowerCase().replace(/[^a-z0-9]/g, ""); return t.length > 2 ? [...rows.filter((r) => [r.Number, r.Gtin, r.ManufacturerKey].includes(t)), ...rows.filter((r) => ![r.Number, r.Gtin, r.ManufacturerKey].includes(t))] : rows; };
const DEVICES = "PartnerID ne null and Status ne 'retired' and Status ne 'disposed' and Status ne 'lost'";
/**
 * Gerät aus der Gerätedatenbank, auch ohne gewählten Kunden: sucht nach Seriennummer, Gerätenummer, Name, Modell oder Kunde.
 * Der Kunde des Geräts kommt mit; wechselt er danach, entfällt das Gerät. `fill` nennt weitere Felder der Maske.
 */
export function deviceFields(app: App, partner: Field, more: Partial<Field> = {}, fill: (device: Row) => Filled = () => ({})): { partner: Field; device: Field[] } {
  if (!app.api.may("ci.read")) return { partner, device: [] };
  const seen = new Map<string, Row>();
  const load = (filter: string, search = "") => app.api.list("ConfigurationItems", { search, filter, orderby: "Name", top: 60, expand: "Partner($select=Name)" }).then((x) => x.rows);
  const find = async (q: string, v: Values) => {
    // Ein Name im Kundenfeld grenzt nur ein, wenn er auch gewählt ist
    const own = v.partnerId ? `${DEVICES} and PartnerID eq ${str(v.partnerId)}` : DEVICES, who = q.length > 1 && !v.partnerId ? (await app.api.list("BusinessPartners", { search: q, top: 20, select: "ID" })).rows : [];
    const rows = (await Promise.all([load(own, q), who.length ? load(`${DEVICES} and PartnerID in (${who.map((x) => str(x.ID)).join(",")})`) : []])).flat();
    for (const r of rows) seen.set(str(r.ID), r);
    return [...new Map(rows.map((r) => [str(r.ID), r])).values()].map((r) => ({ id: str(r.ID), name: [str(r.Name), str(r.SerialNumber)].filter(Boolean).join("  "), hint: v.partnerId ? [str(r.Manufacturer), str(r.Model)].filter(Boolean).join(" ") || str(r.Number) : str(sub(r, "Partner").Name) }));
  };
  return {
    partner: { ...partner, filled: (id, v): Filled => (v.ciId && seen.has(str(v.ciId)) && str(seen.get(str(v.ciId))!.PartnerID) !== id ? { ciId: null } : {}) },
    device: [{ key: "ciId", label: "Gerät suchen", kind: "lookup", hot: true, find, help: "Seriennummer, Gerätenummer, Name, Modell oder Kunde. Enter ohne Eingabe überspringt, F4 zeigt alle.", ...more, filled: (id) => { const r = seen.get(id)!; return { partnerId: { id: str(r.PartnerID), name: str(sub(r, "Partner").Name) }, ...fill(r) }; } }],
  };
}
/** Warengruppen als „Warengruppe / Untergruppe“ */
export const productGroups = async (app: App) => {
  const all: Row[] = [];
  for (let skip = 0; ; skip += 200) { const { rows } = await app.api.list("ProductGroups", { filter: "Active eq true", orderby: "Name", top: 200, skip }); all.push(...rows); if (rows.length < 200) break; }
  const names = new Map(all.map((r) => [str(r.ID), str(r.Name)]));
  return all.map((r) => ({ id: str(r.ID), name: names.has(str(r.ParentID)) ? `${names.get(str(r.ParentID))!} / ${str(r.Name)}` : str(r.Name) })).sort((a, b) => a.name.localeCompare(b.name, "de"));
};
/** Auswahlliste aus einer kleinen Tabelle */
export const options = async (app: App, set: string, name = "Name", filter = "Active eq true") =>
  (await app.api.list(set, { filter, orderby: name, top: 200 })).rows.map((r) => ({ id: str(r.ID), name: str(r[name]) }));
export const partnerField = (app: App, value?: { id: string; name: string }): Field => ({ key: "partnerId", label: "Kunde", kind: "lookup", required: true, find: customers(app), ...(value ? { value: value.id, shown: value.name } : {}) });
export const map = (m: Record<string, string>, keys = Object.keys(m)) => keys.map((id) => ({ id, name: m[id] ?? id }));
