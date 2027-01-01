import type { Issue } from "@nexora/domain";
import type { Client, Principal } from "../db.ts";

export type EdmType = "Edm.Guid" | "Edm.String" | "Edm.Int32" | "Edm.Int64" | "Edm.Decimal" | "Edm.Boolean" | "Edm.DateTimeOffset" | "Edm.Date";

export interface Property {
  /** SQL-Spalte */
  column: string;
  /** SQL-Ausdruck statt der Spalte, bezogen auf `t.id`; nur für berechnete Angaben */
  expression?: string;
  type: EdmType;
  maxLength?: number;
  scale?: number;
  nullable?: boolean;
  /** vom Server berechnet; Clients dürfen den Wert nicht setzen */
  computed?: boolean;
  /** nur beim Anlegen setzbar */
  immutable?: boolean;
  /** nur mit diesem Recht sichtbar und änderbar; bei mehreren genügt eines */
  permission?: string | readonly string[];
  /** Spalte mit demselben Wert nur aus a–z und 0–9: die Suche trifft auch ohne Trennzeichen */
  bareColumn?: string;
}

export interface Navigation {
  target: string;
  collection: boolean;
  /** Eigenschaft dieser Entität … */
  local: string;
  /** … entspricht dieser Eigenschaft des Ziels */
  remote: string;
}

export interface EntitySet {
  name: string;
  type: string;
  table: string;
  properties: Record<string, Property>;
  navigations: Record<string, Navigation>;
  permissions: { read: string; create?: string; update?: string; delete?: string };
  /** hat eine Spalte "version" und damit ETags */
  versioned: boolean;
  search: string[];
  defaultOrder: string;
  /** Vervollständigt und prüft Daten vor dem Schreiben. `before` ist null beim Anlegen. */
  prepare?: (c: Client, p: Principal, next: Row, before: Row | null) => Promise<Issue[]> | Issue[];
  /** Folgeschritte in derselben Transaktion, nachdem der Eintrag `id` geschrieben wurde. */
  after?: (c: Client, p: Principal, id: string, next: Row, before: Row | null) => Promise<void>;
}

/** Darf der Benutzer diese Eigenschaft sehen und setzen? */
export const mayUse = (p: Principal, { permission }: Property): boolean =>
  !permission || (typeof permission === "string" ? p.permissions.has(permission) : permission.some((x) => p.permissions.has(x)));

export type Row = Record<string, unknown>;
export type Model = Record<string, EntitySet>;
export const NAMESPACE = "nexora";

const xml = (v: string) => v.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function toCsdl(model: Model): string {
  const out: string[] = [];
  const core: string[] = [];
  for (const set of Object.values(model)) {
    out.push(`      <EntityType Name="${set.type}">`, `        <Key><PropertyRef Name="ID"/></Key>`);
    for (const [name, p] of Object.entries(set.properties)) {
      const facets = [
        p.nullable ? "" : ` Nullable="false"`,
        p.maxLength ? ` MaxLength="${p.maxLength}"` : "",
        p.type === "Edm.Decimal" ? ` Precision="15" Scale="${p.scale ?? 2}"` : "",
        p.type === "Edm.DateTimeOffset" ? ` Precision="3"` : "",
      ].join("");
      out.push(`        <Property Name="${xml(name)}" Type="${p.type}"${facets}/>`);
      if (p.computed || p.immutable)
        core.push(`      <Annotations Target="${NAMESPACE}.${set.type}/${name}"><Annotation Term="Org.OData.Core.V1.${p.computed ? "Computed" : "Immutable"}" Bool="true"/></Annotations>`);
    }
    for (const [name, n] of Object.entries(set.navigations)) {
      const target = `${NAMESPACE}.${model[n.target]!.type}`;
      out.push(`        <NavigationProperty Name="${name}" Type="${n.collection ? `Collection(${target})` : target}"/>`);
    }
    out.push("      </EntityType>");
  }
  out.push(`      <EntityContainer Name="Container">`);
  for (const set of Object.values(model)) {
    const bindings = Object.entries(set.navigations).map(([n, v]) => `<NavigationPropertyBinding Path="${n}" Target="${v.target}"/>`).join("");
    out.push(`        <EntitySet Name="${set.name}" EntityType="${NAMESPACE}.${set.type}">${bindings}</EntitySet>`);
  }
  out.push("      </EntityContainer>");
  return `<?xml version="1.0" encoding="UTF-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:Reference Uri="https://oasis-tcs.github.io/odata-vocabularies/vocabularies/Org.OData.Core.V1.xml"><edmx:Include Namespace="Org.OData.Core.V1"/></edmx:Reference>
  <edmx:DataServices>
    <Schema Namespace="${NAMESPACE}" xmlns="http://docs.oasis-open.org/odata/ns/edm">
${[...out, ...core].join("\n")}
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>
`;
}
