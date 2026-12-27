import { compare, COVERAGE_MODES, OVERDRAFT_RULES, ROLLOVER_RULES, SURCHARGE_KINDS, validateContract, type ContractStatus, type Issue } from "@nexora/domain";
import type { Client } from "../../db.ts";
import { AppError } from "../../errors.ts";
import type { EntitySet, Model, Row } from "../../odata/edm.ts";
import { customValues, defaults, flag, id, nextNumber, prop, stamps, text } from "../fields.ts";
import { lockContract, recordVersion, refreshContract, todayOf } from "./store.ts";

const computed = { computed: true }, immutable = { immutable: true }, nullable = { nullable: true }, internal = { permission: "contract.internal" };
const guid = (column: string, more: object = {}) => prop(column, "Edm.Guid", more);
const int = (column: string, more: object = {}) => prop(column, "Edm.Int32", more);
const date = (column: string, more: object = {}) => prop(column, "Edm.Date", more);
const at = (column: string, more: object = {}) => prop(column, "Edm.DateTimeOffset", { ...computed, ...more });
const money = (column: string, more: object = {}, scale = 2) => prop(column, "Edm.Decimal", { scale, ...more });
const one = (target: string, local: string) => ({ target, collection: false, local, remote: "ID" });
const many = (target: string, remote: string) => ({ target, collection: true, local: "ID", remote });
const required = (next: Row, ...fields: string[]): Issue[] => fields.filter((f) => next[f] === undefined || next[f] === null || next[f] === "").map((field) => ({ field, code: "REQUIRED" }));
const oneOf = (next: Row, field: string, allowed: readonly unknown[]): Issue[] => (allowed.includes(next[field]) ? [] : [{ field, code: "INVALID_VALUE" }]);
const range = (next: Row, field: string, low: string, high: string): Issue[] =>
  (next[field] === null || next[field] === undefined || (/^-?\d+(\.\d+)?$/.test(String(next[field])) && compare(String(next[field]), low) >= 0 && compare(String(next[field]), high) <= 0) ? [] : [{ field, code: "INVALID_VALUE" }]);
const order = (next: Row): Issue[] => (next.ValidTo && next.ValidFrom && String(next.ValidTo) < String(next.ValidFrom) ? [{ field: "ValidTo", code: "INVALID_VALUE" }] : []);

const read = { read: "contract.read" };
const write = { ...read, create: "contract.write", update: "contract.write", delete: "contract.write" };
const CLOSED: ContractStatus[] = ["ended", "cancelled"];
/** Bedingungen, die nach der Aktivierung nur als neue Vertragsversion weiterlaufen. */
const TERMS = ["EndDate", "MinTermMonths", "RenewalMonths", "NoticeCount", "NoticeUnit", "NoticeTo", "DevicesOnly", "SlaPolicyID"];

/** Teile eines Vertrags erben den Kunden; ein beendeter Vertrag nimmt nichts mehr an. */
async function inherit(c: Client, next: Row) {
  const k = await lockContract(c, String(next.ContractID), null);
  if (CLOSED.includes(k.status)) throw new AppError(409, "CONTRACT_CLOSED");
  next.PartnerID = k.partner_id;
  return k;
}
async function priceScope(c: Client, next: Row): Promise<Issue[]> {
  if (!next.ContractID) return [];
  const k = (await c.query("SELECT partner_id FROM contract WHERE id = $1", [next.ContractID])).rows[0];
  if (!k) return [{ field: "ContractID", code: "INVALID_VALUE" }];
  if (next.PartnerID && next.PartnerID !== k.partner_id) return [{ field: "PartnerID", code: "INVALID_VALUE" }];
  next.PartnerID = k.partner_id;
  return [];
}
const table = (name: string, type: string, sql: string, permissions: EntitySet["permissions"], properties: EntitySet["properties"], more: Partial<EntitySet> = {}): EntitySet => ({
  name, type, table: sql, versioned: true, permissions, search: [], defaultOrder: "CreatedAt", properties: { ...id, ...properties }, navigations: {}, ...more,
});

/** OData-Entitäten für Verträge und Preise. Positionen, Laufzeitbefehle, Buchungen und Läufe folgen über REST. */
export const contracts: Model = {
  Contracts: table("Contracts", "Contract", "contract", { read: "contract.read", create: "contract.write", update: "contract.write" }, {
    Number: text("number", 20, computed), PreviousNumber: text("previous_number", 50, computed), PartnerID: guid("partner_id", immutable), Kind: text("kind", 30), Title: text("title", 200), Description: text("description", 10_000),
    InternalNote: text("internal_note", 5000), CustomerReference: text("customer_reference", 200), Status: text("status", 20, computed),
    StartDate: date("start_date"), EndDate: date("end_date", nullable), BillingFrom: date("billing_from"), MinTermMonths: int("min_term_months"), RenewalMonths: int("renewal_months"),
    NoticeCount: int("notice_count"), NoticeUnit: text("notice_unit", 10), NoticeTo: text("notice_to", 10), TerminatedOn: date("terminated_on", { ...nullable, ...computed }), EffectiveEnd: date("effective_end", { ...nullable, ...computed }),
    Consumer: flag("consumer"), SlaPolicyID: guid("sla_policy_id", nullable), OwnerID: guid("owner_id", nullable), DevicesOnly: flag("devices_only"), Currency: text("currency", 3, computed),
    CustomValues: customValues("contract", "contract.internal"), MonthlyValue: money("monthly_value", computed), TermEnd: date("term_end", { ...nullable, ...computed }), NoticeBy: date("notice_by", { ...nullable, ...computed }), CreatedByName: text("created_by_name", 200, computed), ...stamps,
  }, {
    search: ["Number", "PreviousNumber", "Title", "CustomerReference"], defaultOrder: "Number desc",
    navigations: { Partner: one("BusinessPartners", "PartnerID"), Owner: one("Agents", "OwnerID"), Assets: many("ContractAssets", "ContractID"), Coverages: many("ContractCoverages", "ContractID"), Accounts: many("ContractAccounts", "ContractID") },
    async prepare(c, _p, next, before) {
      defaults(next, { Kind: "managed_services", MinTermMonths: 0, RenewalMonths: 0, NoticeCount: 1, NoticeUnit: "month", NoticeTo: "term_end", DevicesOnly: false });
      if (!next.BillingFrom || (before && before.BillingFrom === before.StartDate && next.BillingFrom === before.BillingFrom)) next.BillingFrom = next.StartDate;
      if (before) {
        if (CLOSED.includes(before.Status as ContractStatus)) throw new AppError(409, "CONTRACT_CLOSED");
        // Beginn, Abrechnungsstart und Art tragen bereits berechnete Perioden
        if (before.Status !== "draft" && ["StartDate", "BillingFrom", "Kind", "Consumer"].some((f) => next[f] !== before[f])) throw new AppError(409, "CONTRACT_ACTIVE");
      }
      const issues = validateContract(next);
      if (issues.length) return issues;
      if (!before) {
        const partner = (await c.query("SELECT kind, is_customer FROM business_partner WHERE id = $1", [next.PartnerID])).rows[0];
        if (!partner) throw new AppError(409, "REFERENCE_INVALID");
        if (!partner.is_customer) return [{ field: "PartnerID", code: "NOT_A_CUSTOMER" }];
        next.Consumer = partner.kind === "person";
        next.Number = await nextNumber(c, "contract");
      }
      return [];
    },
    async after(c, p, contractId, next, before) {
      const today = await todayOf(c, p);
      await refreshContract(c, contractId, today);
      const changed = before && before.Status !== "draft" ? TERMS.filter((f) => next[f] !== before[f]) : [];
      if (changed.length) await recordVersion(c, p, await lockContract(c, contractId, null), "terms", today, changed.join(", "));
    },
  }),
  ContractAssets: table("ContractAssets", "ContractAsset", "contract_ci", { read: "contract.read", create: "contract.write", delete: "contract.write" }, {
    ContractID: guid("contract_id", immutable), PartnerID: guid("partner_id", computed), CiID: guid("ci_id", immutable), CreatedAt: stamps.CreatedAt,
  }, {
    navigations: { Contract: one("Contracts", "ContractID"), Ci: one("ConfigurationItems", "CiID") },
    async prepare(c, _p, next) { const issues = required(next, "ContractID", "CiID"); if (!issues.length) await inherit(c, next); return issues; },
  }),
  ContractCoverages: table("ContractCoverages", "ContractCoverage", "contract_coverage", write, {
    ContractID: guid("contract_id", immutable), PartnerID: guid("partner_id", computed), ActivityTypeID: guid("activity_type_id", nullable), Mode: text("mode", 20), AccountID: guid("account_id", nullable), ChargeSurcharges: flag("charge_surcharges"), ...stamps,
  }, {
    navigations: { Contract: one("Contracts", "ContractID"), ActivityType: one("ActivityTypes", "ActivityTypeID"), Account: one("ContractAccounts", "AccountID") },
    async prepare(c, _p, next) {
      defaults(next, { Mode: "included", ChargeSurcharges: false });
      const issues = [...required(next, "ContractID"), ...oneOf(next, "Mode", COVERAGE_MODES), ...(next.Mode === "quota" ? required(next, "AccountID") : [])];
      if (next.Mode !== "quota") next.AccountID = null;
      if (!issues.length) await inherit(c, next);
      return issues;
    },
  }),
  ContractAccounts: table("ContractAccounts", "ContractAccount", "contract_account", { read: "contract.read", create: "contract.write", update: "contract.write" }, {
    ContractID: guid("contract_id", immutable), PartnerID: guid("partner_id", computed), Name: text("name", 100), Unit: text("unit", 10, immutable), ValidFrom: date("valid_from"), ValidTo: date("valid_to", nullable),
    PlannedAmount: money("planned_amount", nullable), GrantAmount: money("grant_amount", nullable), GrantIntervalMonths: int("grant_interval_months"), OverdraftRule: text("overdraft_rule", 10), OverdraftLimit: money("overdraft_limit"),
    OveragePrice: money("overage_price", nullable, 4), RolloverRule: text("rollover_rule", 10), RolloverLimit: money("rollover_limit", nullable), RolloverClause: text("rollover_clause", 500), LowBalance: money("low_balance", nullable), Active: flag("active"), ...stamps,
  }, {
    search: ["Name"], navigations: { Contract: one("Contracts", "ContractID"), Entries: many("ContractEntries", "AccountID") },
    async prepare(c, _p, next, before) {
      defaults(next, { Unit: "money", GrantIntervalMonths: 1, OverdraftRule: "bill", OverdraftLimit: "0", RolloverRule: "keep", RolloverClause: "", Active: true });
      const issues = [
        ...required(next, "ContractID", "Name"), ...oneOf(next, "Unit", ["money", "time"]), ...oneOf(next, "OverdraftRule", OVERDRAFT_RULES), ...oneOf(next, "RolloverRule", ROLLOVER_RULES), ...range(next, "GrantIntervalMonths", "1", "60"),
        ...["PlannedAmount", "GrantAmount"].flatMap((f) => range(next, f, "0.01", "9999999999")), ...["OverdraftLimit", "OveragePrice", "RolloverLimit", "LowBalance"].flatMap((f) => range(next, f, "0", "9999999999")), ...order(next),
        // Verfall und Obergrenze nur mit Fundstelle im Vertrag
        ...(next.RolloverRule !== "keep" ? required(next, "RolloverClause") : []), ...(next.RolloverRule === "limit" ? required(next, "RolloverLimit") : []),
      ];
      if (issues.length) return issues;
      const k = await inherit(c, next);
      next.ValidFrom ??= k.start_date;
      if (before && before.ValidFrom !== next.ValidFrom && (await c.query("SELECT 1 FROM contract_entry WHERE account_id = $1", [before.ID])).rowCount) throw new AppError(409, "CONTRACT_ACTIVE");
      return order(next);
    },
  }),
  ContractEntries: table("ContractEntries", "ContractEntry", "contract_entry", read, {
    AccountID: guid("account_id", computed), ContractID: guid("contract_id", computed), PartnerID: guid("partner_id", computed), Sequence: prop("seq", "Edm.Int64", computed), Type: text("type", 20, computed),
    Amount: money("amount", computed), Reserved: money("reserved", computed), BalanceAfter: money("balance_after", computed), ReservedAfter: money("reserved_after", computed), BookedOn: date("booked_on", computed),
    ServiceFrom: date("service_from", { ...nullable, ...computed }), ServiceTo: date("service_to", { ...nullable, ...computed }), DocumentType: text("document_type", 40, computed), DocumentID: guid("document_id", { ...nullable, ...computed }),
    DocumentLabel: text("document_label", 200, computed), Rule: text("rule", 40, computed), Note: text("note", 2000, computed), OriginID: guid("origin_id", { ...nullable, ...computed }), ApprovedByName: text("approved_by_name", 200, computed),
    CreatedByName: text("created_by_name", 200, computed), CreatedAt: stamps.CreatedAt,
  }, { versioned: false, search: ["DocumentLabel", "Note"], defaultOrder: "Sequence desc", navigations: { Account: one("ContractAccounts", "AccountID"), Contract: one("Contracts", "ContractID") } }),
  HourlyRates: table("HourlyRates", "HourlyRate", "hourly_rate", write, {
    Name: text("name", 100), Price: money("price", {}, 4), ActivityTypeID: guid("activity_type_id", nullable), PartnerID: guid("partner_id", nullable), ContractID: guid("contract_id", nullable), QualificationID: guid("qualification_id", nullable),
    ProductID: guid("product_id", nullable), ValidFrom: date("valid_from"), ValidTo: date("valid_to", nullable), ...stamps,
  }, {
    search: ["Name"], defaultOrder: "Name,ValidFrom desc",
    navigations: { ActivityType: one("ActivityTypes", "ActivityTypeID"), Partner: one("BusinessPartners", "PartnerID"), Contract: one("Contracts", "ContractID"), Qualification: one("Qualifications", "QualificationID") },
    async prepare(c, _p, next) {
      const issues = [...required(next, "Name", "Price", "ValidFrom"), ...range(next, "Price", "0", "9999999"), ...order(next)];
      return issues.length ? issues : priceScope(c, next);
    },
  }),
  SurchargeRules: table("SurchargeRules", "SurchargeRule", "surcharge_rule", write, {
    Name: text("name", 100), Kind: text("kind", 10), Percent: money("percent"), FromTime: text("from_time", 5, nullable), ToTime: text("to_time", 5, nullable), ValidFrom: date("valid_from"), ValidTo: date("valid_to", nullable), ...stamps,
  }, {
    search: ["Name"], defaultOrder: "Name",
    prepare(_c, _p, next) {
      const time = (f: string, last: boolean): Issue[] => (!next[f] || /^([01]\d|2[0-3]):[0-5]\d$/.test(String(next[f])) || (last && next[f] === "24:00") ? [] : [{ field: f, code: "INVALID_VALUE" }]);
      return [
        ...required(next, "Name", "Percent", "ValidFrom"), ...oneOf(next, "Kind", SURCHARGE_KINDS), ...range(next, "Percent", "0.01", "500"), ...time("FromTime", false), ...time("ToTime", true), ...order(next),
        ...(next.Kind === "time" || next.FromTime || next.ToTime ? required(next, "FromTime", "ToTime") : []), ...(next.FromTime && next.FromTime === next.ToTime ? [{ field: "ToTime", code: "INVALID_VALUE" }] : []),
      ];
    },
  }),
  PositionPrices: table("PositionPrices", "PositionPrice", "position_price", write, {
    Kind: text("kind", 10), PartnerID: guid("partner_id", nullable), ContractID: guid("contract_id", nullable), Mode: text("mode", 10), UnitPrice: money("unit_price", nullable, 4), MarkupPercent: money("markup_percent"),
    ValidFrom: date("valid_from"), ValidTo: date("valid_to", nullable), ...stamps,
  }, {
    defaultOrder: "Kind,ValidFrom desc", navigations: { Partner: one("BusinessPartners", "PartnerID"), Contract: one("Contracts", "ContractID") },
    async prepare(c, _p, next) {
      defaults(next, { Mode: "unit", MarkupPercent: "0" });
      if (next.Mode !== "unit") next.UnitPrice = null;
      const issues = [...required(next, "ValidFrom", ...(next.Mode === "unit" ? ["UnitPrice"] : [])), ...oneOf(next, "Kind", ["mileage", "expense", "external"]), ...oneOf(next, "Mode", ["unit", "cost", "included"]), ...range(next, "UnitPrice", "0", "9999999"), ...range(next, "MarkupPercent", "0", "1000"), ...order(next)];
      return issues.length ? issues : priceScope(c, next);
    },
  }),
  BillingRuns: table("BillingRuns", "BillingRun", "billing_run", { read: "contract.read" }, {
    Number: text("number", 20, computed), AsOf: date("as_of", computed), PartnerID: guid("partner_id", { ...nullable, ...computed }), ContractID: guid("contract_id", { ...nullable, ...computed }), Status: text("status", 20, computed),
    LineCount: int("line_count", computed), InvoiceTotal: money("invoice_total", computed), AccountTotal: money("account_total", computed), ApprovedByName: text("approved_by_name", 200, computed), ApprovedAt: at("approved_at", nullable), StartedAt: at("started_at", nullable),
    FinishedAt: at("finished_at", nullable), Message: text("message", 1000, { ...computed, ...internal }), CreatedByName: text("created_by_name", 200, computed), ...stamps,
  }, { search: ["Number"], defaultOrder: "Number desc", navigations: { Partner: one("BusinessPartners", "PartnerID"), Contract: one("Contracts", "ContractID") } }),
};
