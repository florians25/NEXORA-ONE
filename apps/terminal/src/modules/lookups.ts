import type { App, Field, Values } from "../app.ts";
import { quoted } from "../api.ts";
import { amount, price, str } from "../format.ts";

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
  const rows = (await app.api.list("ProductList", { search: q, filter: "Active eq true", orderby: "Number", top: 60 })).rows, goods = rows.filter((r) => r.Stocked === true), stock = goods.length && app.api.may("stock.read") ? (await app.api.list("StockProducts", { filter: goods.map((r) => `ID eq ${str(r.ID)}`).join(" or "), top: 60 })).rows : [];
  return rows.map((r) => { const s = stock.find((x) => x.ID === r.ID); return { id: str(r.ID), name: `${str(r.Number)}  ${str(r.Name)}`, hint: `${s ? `frei ${amount(s.Available)}` : ""} ${price(buying ? r.PurchasePrice : r.SalesPrice).padStart(10)}` }; });
};
/** Eine Zeile zum Artikel: freier Bestand, was unterwegs ist, Lieferant */
export const articleInfo = (app: App) => async (id: string): Promise<string> => {
  const [r, s] = await Promise.all([app.api.list("ProductList", { filter: `ID eq ${id}`, top: 1 }).then((x) => x.rows[0]), app.api.may("stock.read") ? app.api.list("StockProducts", { filter: `ID eq ${id}`, top: 1 }).then((x) => x.rows[0]) : undefined]);
  return r ? [s ? `frei ${amount(s.Available)} ${str(r.Unit)}` : "", s && Number(s.OnOrder) ? `bestellt ${amount(s.OnOrder)}` : "", str(r.MainSupplier) ? `Lieferant ${str(r.MainSupplier)}` : r.Stocked && app.api.may("purchase.read") ? "ohne Lieferant" : ""].filter(Boolean).join(", ") : "";
};
/** Artikel zu einer getippten oder gescannten Nummer */
export const articleId = async (app: App, code: string): Promise<string | undefined> => { const c = quoted(code), r = await app.api.list("ProductList", { filter: `(Number eq ${c} or Gtin eq ${c}) and Active eq true`, top: 2 }); return r.rows.length === 1 ? str(r.rows[0]!.ID) : undefined; };
/** Auswahlliste aus einer kleinen Tabelle */
export const options = async (app: App, set: string, name = "Name", filter = "Active eq true") =>
  (await app.api.list(set, { filter, orderby: name, top: 200 })).rows.map((r) => ({ id: str(r.ID), name: str(r[name]) }));
export const partnerField = (app: App, value?: { id: string; name: string }): Field => ({ key: "partnerId", label: "Kunde", kind: "lookup", required: true, find: customers(app), ...(value ? { value: value.id, shown: value.name } : {}) });
export const map = (m: Record<string, string>, keys = Object.keys(m)) => keys.map((id) => ({ id, name: m[id] ?? id }));
