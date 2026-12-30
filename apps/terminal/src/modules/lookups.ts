import type { App, Field, Values } from "../app.ts";
import { quoted } from "../api.ts";
import { str } from "../format.ts";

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
/** Auswahlliste aus einer kleinen Tabelle */
export const options = async (app: App, set: string, name = "Name", filter = "Active eq true") =>
  (await app.api.list(set, { filter, orderby: name, top: 200 })).rows.map((r) => ({ id: str(r.ID), name: str(r[name]) }));
export const partnerField = (app: App, value?: { id: string; name: string }): Field => ({ key: "partnerId", label: "Kunde", kind: "lookup", required: true, find: customers(app), ...(value ? { value: value.id, shown: value.name } : {}) });
export const map = (m: Record<string, string>, keys = Object.keys(m)) => keys.map((id) => ({ id, name: m[id] ?? id }));
