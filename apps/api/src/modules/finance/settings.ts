import {
  BASE_RATES, RECIPIENT_TAXES, INVOICE_FORMATS, INVOICE_KINDS, isBic, isCreditorId, isEmail, isIban, normalizeIban, normalizeVatId, REVIEW_REASONS, groupsFor, TAX_KEYS, SMALL_BUSINESS_LIMITS, smallBusinessWatch, SUPPLY_KINDS, TAX_RULES, TAX_RULES_VERSION, TAX_TREATMENTS, INTEREST_MARGIN, type AccountType, type Issue,
} from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Config } from "../../config.ts";
import type { Client, Database } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { assertVersion, day as dayType, idOf, idParams, uuid } from "../rest.ts";
import { actorName, exactNumber, oneOf, string, today } from "./base.ts";
import { vatChecks } from "./vat-check.ts";
import { taxPeriodOn, turnover } from "./invoices.ts";
import { toolVersions } from "./validator.ts";

// Finanzeinstellungen, Steuerzeiträume, Freigabe-Tor und Finanzangaben zu Geschäftspartnern

export async function smallBusinessState(c: Client) {
  const now = today(), year = now.slice(0, 4), previous = String(Number(year) - 1), period = await taxPeriodOn(c, now);
  if (period?.scheme !== "small_business") return null;
  const entered = (await c.query("SELECT CASE WHEN prior_turnover_year = $1 THEN prior_turnover END AS n FROM finance_settings", [Number(previous)])).rows[0].n as string | null, before = entered ?? await turnover(c, previous), current = await turnover(c, year);
  return { ...smallBusinessWatch(before, current), previousTurnover: before, currentTurnover: current, previousEntered: entered !== null, limits: SMALL_BUSINESS_LIMITS };
}

async function view(c: Client, config: Config) {
  const s = (await c.query(
    `SELECT version, contact_name AS "contactName", contact_phone AS "contactPhone", contact_email AS "contactEmail", legal_footer AS "legalFooter", invoice_intro AS "invoiceIntro", invoice_closing AS "invoiceClosing", default_format AS "defaultFormat", default_notice AS "defaultNotice", creditor_id AS "creditorId",
            dunning_interest AS "dunningInterest", CASE WHEN prior_turnover_year = $1 THEN prior_turnover END AS "priorTurnover", $1::int AS "priorTurnoverYear", ledger_chart AS "ledgerChart", ledger_from::text AS "ledgerFrom", consultant_number AS "consultantNumber", client_number AS "clientNumber" FROM finance_settings`, [Number(today().slice(0, 4)) - 1])).rows[0];
  const list = async (sql: string) => (await c.query(sql)).rows;
  const company = (await list(`SELECT legal_name AS "legalName", street, postal_code AS "postalCode", city, country, vat_id AS "vatId", tax_number AS "taxNumber" FROM tenant`))[0];
  let tools: Record<string, string> | null = null;
  if (config.einvoiceTools) tools = await toolVersions(config.einvoiceTools).catch(() => null);
  return {
    settings: s, company, currentPeriod: await taxPeriodOn(c, today()),
    periods: await list(`SELECT id, valid_from::text AS "validFrom", scheme, accounting, note, created_at AS "createdAt", NOT EXISTS (SELECT 1 FROM invoice i WHERE i.status = 'issued' AND i.invoice_date >= t.valid_from) AS removable FROM tax_period t ORDER BY valid_from DESC`),
    releases: await list(`SELECT id, advisor_name AS "advisorName", approved_on::text AS "approvedOn", scope, scheme, accounting, treatments, rules_version AS "rulesVersion", entered_by_name AS "enteredBy", created_at AS "createdAt", revoked_at AS "revokedAt", revoked_by_name AS "revokedBy", revoke_reason AS "revokeReason" FROM finance_release ORDER BY created_at DESC`),
    bankAccounts: await list(`SELECT id, version, name, holder, iban, bic, bank_name AS "bankName", is_default AS "isDefault", active FROM bank_account ORDER BY is_default DESC, name`),
    baseRates: await list(`SELECT id, valid_from::text AS "validFrom", rate, source FROM base_rate ORDER BY valid_from DESC`), dunningLevels: await list(`SELECT id, version, level, name, days_after_due AS "daysAfterDue", payment_days AS "paymentDays", text FROM dunning_level ORDER BY level`),
    accounts: s.ledgerChart ? await list(`SELECT id, version, role, number, name, type, active, tax_key AS "taxKey", cost_center_required AS "costCenterRequired", report_group AS "reportGroup" FROM ledger_account ORDER BY number`) : [],
    rules: { version: TAX_RULES_VERSION, list: TAX_RULES, interest: INTEREST_MARGIN, knownBaseRates: BASE_RATES }, treatments: [...TAX_TREATMENTS, ...RECIPIENT_TAXES], supplyKinds: SUPPLY_KINDS, reviewReasons: REVIEW_REASONS, invoiceKinds: INVOICE_KINDS,
    smallBusiness: await smallBusinessState(c), tools,
  };
}

const SETTINGS: Record<string, string> = {
  contactName: "contact_name", contactPhone: "contact_phone", contactEmail: "contact_email", legalFooter: "legal_footer", invoiceIntro: "invoice_intro", invoiceClosing: "invoice_closing", defaultFormat: "default_format", defaultNotice: "default_notice", creditorId: "creditor_id",
  dunningInterest: "dunning_interest", priorTurnover: "prior_turnover", priorTurnoverYear: "prior_turnover_year", consultantNumber: "consultant_number", clientNumber: "client_number",
};
const accountIssues = (b: { iban?: string; bic?: string }) => {
  const issues: Issue[] = [];
  if (b.iban !== undefined && !isIban(b.iban)) issues.push({ field: "iban", code: "INVALID_IBAN" });
  if (b.bic && !isBic(b.bic)) issues.push({ field: "bic", code: "INVALID_BIC" });
  return issues;
};
const clean = <T extends { iban?: string; bic?: string }>(b: T): T => { if (b.iban !== undefined) b.iban = normalizeIban(b.iban); if (b.bic) b.bic = b.bic.replace(/\s/g, "").toUpperCase(); return b; };

export function settingsRoutes(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  const read = { permission: "finance.read" }, write = { permission: "finance.write" }, tags = ["finance"];
  /** Teilweise Änderung mit Versionsprüfung; Spaltennamen kommen nur aus der festen Zuordnung */
  async function patch(c: Client, table: string, id: string | null, ifMatch: string | undefined, columns: Record<string, string>, body: Record<string, unknown>) {
    const row = (await c.query(`SELECT id, version FROM ${table} ${id ? "WHERE id = $1" : ""} FOR UPDATE`, id ? [id] : [])).rows[0];
    if (!row) throw new AppError(404, "NOT_FOUND");
    assertVersion(ifMatch, row.version);
    const keys = Object.keys(body);
    await c.query(`UPDATE ${table} SET ${keys.map((k, i) => `${columns[k]} = $${i + 2}`).join(", ")} WHERE id = $1`, [row.id, ...keys.map((k) => body[k])]);
  }

  app.get("/api/v1/finance/settings", { config: read, schema: { tags, summary: "Finanzeinstellungen mit Steuerzeiträumen, Freigaben, Regeln und Quellen" } }, async (req) => db.asPrincipal(requirePrincipal(req), (c) => view(c, config)));
  app.patch("/api/v1/finance/settings", {
    config: write, schema: {
      tags, summary: "Finanzeinstellungen ändern; verlangt If-Match", body: {
        type: "object", additionalProperties: false, minProperties: 1, properties: {
          contactName: string(200), contactPhone: string(50), contactEmail: string(254), legalFooter: string(500), invoiceIntro: string(2000), invoiceClosing: string(2000), defaultFormat: oneOf(INVOICE_FORMATS), defaultNotice: { type: "boolean" }, creditorId: string(35), dunningInterest: { type: "boolean" },
          priorTurnover: { ...exactNumber(2), type: ["string", "null"] }, priorTurnoverYear: { type: "integer", minimum: 2020, maximum: 2100, description: "Kalenderjahr zu priorTurnover; ohne Angabe das Vorjahr" }, consultantNumber: { type: "string", pattern: "^\\d{0,7}$" }, clientNumber: { type: "string", pattern: "^\\d{0,5}$" },
        },
      },
    },
  }, async (req, reply) => {
    const b = req.body as Record<string, unknown> & { contactEmail?: string; creditorId?: string };
    if (b.creditorId) b.creditorId = b.creditorId.replace(/\s/g, "").toUpperCase();
    const issues: Issue[] = [];
    if (b.contactEmail && !isEmail(b.contactEmail)) issues.push({ field: "contactEmail", code: "INVALID_EMAIL" });
    if (b.creditorId && !isCreditorId(b.creditorId)) issues.push({ field: "creditorId", code: "INVALID_CREDITOR_ID" });
    if (issues.length) throw validationError(issues);
    if ("priorTurnover" in b) b.priorTurnoverYear ??= Number(today().slice(0, 4)) - 1;
    await db.asPrincipal(requirePrincipal(req), (c) => patch(c, "finance_settings", null, req.headers["if-match"], SETTINGS, b));
    return reply.code(204).send();
  });

  // ── Steuerzeiträume und Freigabe ──
  const scheme = oneOf(["regular", "small_business"]), accounting = oneOf(["accrual", "cash"]);
  app.post("/api/v1/finance/tax-periods", { config: write, schema: { tags, summary: "Steuermodus ab einem Tag festlegen", body: { type: "object", additionalProperties: false, required: ["validFrom", "scheme", "accounting"], properties: { validFrom: dayType, scheme, accounting, note: string(1000) } } } }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { validFrom: string; scheme: string; accounting: string; note?: string };
    await db.asPrincipal(p, async (c) => {
      // Ein neuer Zeitraum darf festgeschriebene Belege nicht nachträglich umdeuten
      if ((await c.query("SELECT 1 FROM invoice WHERE status = 'issued' AND invoice_date >= $1 LIMIT 1", [b.validFrom])).rowCount) throw new AppError(409, "TAX_PERIOD_USED");
      await c.query("INSERT INTO tax_period (tenant_id, valid_from, scheme, accounting, note) VALUES ($1,$2,$3,$4,$5)", [p.tenantId, b.validFrom, b.scheme, b.accounting, b.note?.trim() ?? ""]);
    });
    return reply.code(201).send();
  });
  app.delete("/api/v1/finance/tax-periods/:id", { config: write, schema: { tags, summary: "Ungenutzten Steuerzeitraum entfernen", params: idParams } }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      const t = (await c.query("SELECT valid_from FROM tax_period WHERE id = $1", [idOf(req)])).rows[0];
      if (!t) throw new AppError(404, "NOT_FOUND");
      if ((await c.query("SELECT 1 FROM invoice WHERE status = 'issued' AND invoice_date >= $1 LIMIT 1", [t.valid_from])).rowCount) throw new AppError(409, "TAX_PERIOD_USED");
      await c.query("DELETE FROM tax_period WHERE id = $1", [idOf(req)]);
    });
    return reply.code(204).send();
  });
  app.post("/api/v1/finance/release", {
    config: { permission: "tenant.write" }, schema: {
      tags, summary: "Dokumentierte Freigabe der Steuerberatung eintragen (nur Inhaber); erst danach lassen sich Rechnungen festschreiben", body: {
        type: "object", additionalProperties: false, required: ["advisorName", "approvedOn", "scope", "scheme", "accounting", "treatments", "confirmed"], properties: {
          advisorName: { type: "string", minLength: 3, maxLength: 200 }, approvedOn: dayType, scope: { type: "string", minLength: 10, maxLength: 4000 }, scheme, accounting, treatments: { type: "array", minItems: 1, uniqueItems: true, items: oneOf([...TAX_TREATMENTS, ...RECIPIENT_TAXES]) }, confirmed: { type: "boolean", const: true },
        },
      },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { advisorName: string; approvedOn: string; scope: string; scheme: string; accounting: string; treatments: string[] };
    const issues: Issue[] = [];
    if (b.approvedOn > today()) issues.push({ field: "approvedOn", code: "INVALID_VALUE" });
    if (b.advisorName.trim().length < 3) issues.push({ field: "advisorName", code: "REQUIRED" });
    if (b.scope.trim().length < 10) issues.push({ field: "scope", code: "REQUIRED" });
    if (issues.length) throw validationError(issues);
    await db.asPrincipal(p, async (c) => {
      const period = await taxPeriodOn(c, today());
      if (!period || period.scheme !== b.scheme || period.accounting !== b.accounting) throw new AppError(409, "RELEASE_MODE");
      if ((await c.query("SELECT 1 FROM finance_release WHERE revoked_at IS NULL FOR UPDATE")).rowCount) throw new AppError(409, "RELEASE_ACTIVE");
      await c.query("INSERT INTO finance_release (tenant_id, advisor_name, approved_on, scope, scheme, accounting, treatments, rules_version, entered_by, entered_by_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        [p.tenantId, b.advisorName.trim(), b.approvedOn, b.scope.trim(), b.scheme, b.accounting, b.treatments, TAX_RULES_VERSION, p.userId, await actorName(c, p)]);
    });
    return reply.code(201).send();
  });
  app.post("/api/v1/finance/release/revoke", { config: { permission: "tenant.write" }, schema: { tags, summary: "Freigabe widerrufen (nur Inhaber); weitere Rechnungen sind danach gesperrt", body: { type: "object", additionalProperties: false, required: ["reason"], properties: { reason: { type: "string", minLength: 3, maxLength: 1000 } } } } }, async (req, reply) => {
    const p = requirePrincipal(req);
    await db.asPrincipal(p, async (c) => {
      const { rowCount } = await c.query("UPDATE finance_release SET revoked_at = now(), revoked_by_name = $1, revoke_reason = $2 WHERE revoked_at IS NULL", [await actorName(c, p), (req.body as { reason: string }).reason.trim()]);
      if (!rowCount) throw new AppError(404, "NOT_FOUND");
    });
    return reply.code(204).send();
  });

  // ── Bankkonten, Basiszinssätze, Mahnstufen, Konten ──
  const account = { holder: { type: "string", minLength: 1, maxLength: 140 }, iban: string(50), bic: string(15) };
  const own = { name: { type: "string", minLength: 1, maxLength: 100 }, ...account, bankName: string(100), isDefault: { type: "boolean" }, active: { type: "boolean" } };
  app.post("/api/v1/finance/bank-accounts", { config: write, schema: { tags, summary: "Eigenes Bankkonto anlegen", body: { type: "object", additionalProperties: false, required: ["name", "holder", "iban"], properties: own } } }, async (req, reply) => {
    const p = requirePrincipal(req), b = clean(req.body as { name: string; holder: string; iban: string; bic?: string; bankName?: string; isDefault?: boolean });
    const issues = accountIssues(b);
    if (issues.length) throw validationError(issues);
    const id = await db.asPrincipal(p, async (c) => {
      const first = !(await c.query("SELECT 1 FROM bank_account LIMIT 1")).rowCount, main = first || Boolean(b.isDefault);
      if (main) await c.query("UPDATE bank_account SET is_default = false WHERE is_default");
      return (await c.query("INSERT INTO bank_account (tenant_id, name, holder, iban, bic, bank_name, is_default) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id", [p.tenantId, b.name.trim(), b.holder.trim(), b.iban, b.bic ?? "", b.bankName ?? "", main])).rows[0].id;
    });
    return reply.code(201).send({ id });
  });
  app.patch("/api/v1/finance/bank-accounts/:id", { config: write, schema: { tags, summary: "Bankkonto ändern; IBAN und Inhaber sind fest. Verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, minProperties: 1, properties: { name: own.name, bankName: own.bankName, bic: account.bic, isDefault: { type: "boolean", const: true }, active: { type: "boolean" } } } } }, async (req, reply) => {
    const b = clean(req.body as { bic?: string; isDefault?: boolean; active?: boolean });
    const issues = accountIssues(b);
    if (issues.length) throw validationError(issues);
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      if (b.active === false && (await c.query("SELECT 1 FROM bank_account WHERE id = $1 AND is_default", [idOf(req)])).rowCount) throw new AppError(409, "DEFAULT_REQUIRED");
      if (b.isDefault) await c.query("UPDATE bank_account SET is_default = false WHERE is_default AND id <> $1", [idOf(req)]);
      await patch(c, "bank_account", idOf(req), req.headers["if-match"], { name: "name", bankName: "bank_name", bic: "bic", isDefault: "is_default", active: "active" }, b as Record<string, unknown>);
    });
    return reply.code(204).send();
  });
  app.post("/api/v1/finance/base-rates", { config: write, schema: { tags, summary: "Basiszinssatz mit Quelle ergänzen", body: { type: "object", additionalProperties: false, required: ["validFrom", "rate", "source"], properties: { validFrom: dayType, rate: exactNumber(2), source: { type: "string", minLength: 5, maxLength: 500 } } } } }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { validFrom: string; rate: string; source: string };
    if (!/-0[17]-01$/.test(b.validFrom)) throw validationError([{ field: "validFrom", code: "BASE_RATE_DAY" }]);
    await db.asPrincipal(p, (c) => c.query("INSERT INTO base_rate (tenant_id, valid_from, rate, source) VALUES ($1,$2,$3,$4)", [p.tenantId, b.validFrom, b.rate, b.source.trim()]));
    return reply.code(201).send();
  });
  app.patch("/api/v1/finance/dunning-levels/:id", { config: write, schema: { tags, summary: "Mahnstufe ändern; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, minProperties: 1, properties: { name: { type: "string", minLength: 1, maxLength: 100 }, daysAfterDue: { type: "integer", minimum: 1, maximum: 365 }, paymentDays: { type: "integer", minimum: 0, maximum: 60 }, text: string(4000) } } } }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      await patch(c, "dunning_level", idOf(req), req.headers["if-match"], { name: "name", daysAfterDue: "days_after_due", paymentDays: "payment_days", text: "text" }, req.body as Record<string, unknown>);
      if ((await c.query("SELECT 1 FROM dunning_level a JOIN dunning_level b ON b.level > a.level AND b.days_after_due <= a.days_after_due")).rowCount) throw validationError([{ field: "daysAfterDue", code: "DUNNING_ORDER" }]);
    });
    return reply.code(204).send();
  });
  const accountFields = { number: { type: "string", pattern: "^\\d{4}$" }, name: { type: "string", minLength: 1, maxLength: 100 }, reportGroup: string(40), note: string(500), taxKey: oneOf(["", ...TAX_KEYS]), costCenterRequired: { type: "boolean" } } as const;
  interface AccountInput { number?: string; name?: string; type?: AccountType; reportGroup?: string; note?: string; taxKey?: string; costCenterRequired?: boolean; active?: boolean }
  const checkGroup = (type: AccountType, group: string | undefined) => { if (group && !groupsFor(type).includes(group)) throw validationError([{ field: "reportGroup", code: "REPORT_GROUP_INVALID" }]); };
  app.post("/api/v1/finance/ledger/accounts", { config: write, schema: { tags, summary: "Eigenes Sachkonto anlegen", body: { type: "object", additionalProperties: false, required: ["number", "name", "type"], properties: { ...accountFields, type: oneOf(["asset", "liability", "equity", "revenue", "expense"]) } } } }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as AccountInput;
    checkGroup(b.type!, b.reportGroup);
    return reply.code(201).send({ id: (await db.asPrincipal(p, (c) => c.query("INSERT INTO ledger_account (tenant_id, number, name, type, report_group, note, tax_key, cost_center_required) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id", [p.tenantId, b.number, b.name!.trim(), b.type, b.reportGroup ?? "", b.note ?? "", b.taxKey ?? "", b.costCenterRequired ?? false]))).rows[0].id });
  });
  app.patch("/api/v1/finance/ledger/accounts/:id", { config: write, schema: { tags, summary: "Konto anpassen; die Nummer nur, solange nichts gebucht ist. Verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, minProperties: 1, properties: { ...accountFields, active: { type: "boolean" } } } } }, async (req, reply) => {
    const b = req.body as AccountInput;
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      const a = (await c.query("SELECT type, role, number FROM ledger_account WHERE id = $1", [idOf(req)])).rows[0];
      if (!a) throw new AppError(404, "NOT_FOUND");
      checkGroup(a.type, b.reportGroup);
      if (b.number && b.number !== a.number && (await c.query("SELECT 1 FROM journal_line WHERE account_id = $1 LIMIT 1", [idOf(req)])).rowCount) throw new AppError(409, "IN_USE");
      // Konten des Buchungsschemas braucht jede automatische Buchung
      if (b.active === false && a.role) throw new AppError(409, "ACCOUNT_IN_USE");
      await patch(c, "ledger_account", idOf(req), req.headers["if-match"], { number: "number", name: "name", active: "active", reportGroup: "report_group", note: "note", taxKey: "tax_key", costCenterRequired: "cost_center_required" }, b as Record<string, unknown>);
    });
    return reply.code(204).send();
  });

  // ── Finanzangaben zum Geschäftspartner ──
  const partnerView = async (c: Client, id: string) => {
    const b = (await c.query(
      `SELECT b.id, b.name, b.kind, b.vat_id AS "vatId", b.buyer_reference AS "buyerReference", b.email, f.id IS NOT NULL AS stored, coalesce(f.version, 0) AS version, f.business, coalesce(f.vat_status, 'unchecked') AS "vatStatus", coalesce(f.vat_checked_id, '') AS "vatCheckedId", f.vat_checked_on::text AS "vatCheckedOn", coalesce(f.vat_note, '') AS "vatNote",
              coalesce(f.evidence, '') AS evidence, f.invoice_format AS "invoiceFormat", coalesce(f.invoice_email, '') AS "invoiceEmail", coalesce(f.dunning_blocked, false) AS "dunningBlocked", coalesce(f.dunning_note, '') AS "dunningNote" FROM business_partner b LEFT JOIN partner_finance f ON f.partner_id = b.id WHERE b.id = $1`, [id])).rows[0];
    if (!b) throw new AppError(404, "NOT_FOUND");
    return {
      ...b, vatChecks: await vatChecks(c, id), vatCurrent: b.vatStatus !== "unchecked" && Boolean(b.vatId) && normalizeVatId(b.vatId) === b.vatCheckedId,
      accounts: (await c.query(`SELECT id, version, holder, iban, bic, verified_note AS "verifiedNote", active FROM partner_bank_account WHERE partner_id = $1 ORDER BY active DESC, created_at`, [id])).rows,
      mandates: (await c.query(`SELECT id, version, reference, scheme, signed_on::text AS "signedOn", holder, iban, bic, status, last_used_on::text AS "lastUsedOn" FROM sepa_mandate WHERE partner_id = $1 ORDER BY status, signed_on DESC`, [id])).rows,
    };
  };
  app.get("/api/v1/finance/partners/:id", { config: read, schema: { tags, summary: "Finanzangaben, Bankverbindungen und Mandate eines Geschäftspartners", params: idParams } }, async (req) => db.asPrincipal(requirePrincipal(req), (c) => partnerView(c, idOf(req))));
  app.put("/api/v1/finance/partners/:id", {
    config: write, schema: {
      tags, summary: "Finanzangaben ändern; verlangt If-Match (W/\"0\" bei erster Anlage)", params: idParams, body: {
        type: "object", additionalProperties: false, properties: {
          business: { type: ["boolean", "null"] }, vatStatus: oneOf(["unchecked", "confirmed", "invalid"]), vatCheckedOn: { ...dayType, type: ["string", "null"] }, vatNote: string(1000), evidence: string(2000), invoiceFormat: { type: ["string", "null"], enum: [...INVOICE_FORMATS, null] }, invoiceEmail: string(254),
          dunningBlocked: { type: "boolean" }, dunningNote: string(500),
        },
      },
    },
  }, async (req) => {
    const p = requirePrincipal(req), b = req.body as { business?: boolean | null; vatStatus?: string; vatCheckedOn?: string | null; vatNote?: string; evidence?: string; invoiceFormat?: string | null; invoiceEmail?: string; dunningBlocked?: boolean; dunningNote?: string };
    if (b.invoiceEmail && !isEmail(b.invoiceEmail)) throw validationError([{ field: "invoiceEmail", code: "INVALID_EMAIL" }]);
    return db.asPrincipal(p, async (c) => {
      const partner = (await c.query("SELECT vat_id FROM business_partner WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!partner) throw new AppError(404, "NOT_FOUND");
      const old = (await c.query("SELECT *, vat_checked_on::text AS checked FROM partner_finance WHERE partner_id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      assertVersion(req.headers["if-match"], old?.version ?? 0);
      const pick = <T>(value: T | undefined, before: T): T => (value === undefined ? before : value), status = pick(b.vatStatus, old?.vat_status ?? "unchecked");
      const checkedOn = status === "unchecked" ? null : pick(b.vatCheckedOn, old?.checked ?? null) ?? today();
      // Das Ergebnis der Prüfung beim Bundeszentralamt trägt eine Person ein; es gilt nur für die aktuelle Nummer
      if (status !== "unchecked" && !partner.vat_id) throw validationError([{ field: "vatStatus", code: "INVOICE_BUYER_VAT_ID" }]);
      if (checkedOn && checkedOn > today()) throw validationError([{ field: "vatCheckedOn", code: "INVALID_VALUE" }]);
      const checkedId = status === "unchecked" ? "" : b.vatStatus !== undefined || !old ? normalizeVatId(partner.vat_id) : old.vat_checked_id;
      const values = [pick(b.business, old?.business ?? null), checkedId, status, checkedOn, pick(b.vatNote, old?.vat_note ?? ""), pick(b.evidence, old?.evidence ?? ""), pick(b.invoiceFormat, old?.invoice_format ?? null), pick(b.invoiceEmail, old?.invoice_email ?? "").toLowerCase(), pick(b.dunningBlocked, old?.dunning_blocked ?? false), pick(b.dunningNote, old?.dunning_note ?? "")];
      await c.query(
        `INSERT INTO partner_finance (tenant_id, partner_id, business, vat_checked_id, vat_status, vat_checked_on, vat_note, evidence, invoice_format, invoice_email, dunning_blocked, dunning_note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (tenant_id, partner_id) DO UPDATE SET business = excluded.business, vat_checked_id = excluded.vat_checked_id, vat_status = excluded.vat_status, vat_checked_on = excluded.vat_checked_on, vat_note = excluded.vat_note, evidence = excluded.evidence,
           invoice_format = excluded.invoice_format, invoice_email = excluded.invoice_email, dunning_blocked = excluded.dunning_blocked, dunning_note = excluded.dunning_note`, [p.tenantId, idOf(req), ...values]);
      return partnerView(c, idOf(req));
    });
  });
  app.post("/api/v1/finance/partners/:id/accounts", { config: write, schema: { tags, summary: "Bankverbindung des Partners hinterlegen", params: idParams, body: { type: "object", additionalProperties: false, required: ["holder", "iban", "verifiedNote"], properties: { ...account, verifiedNote: { type: "string", minLength: 3, maxLength: 500, description: "Woher die Angabe stammt und wie sie geprüft wurde" } } } } }, async (req, reply) => {
    const p = requirePrincipal(req), b = clean(req.body as { holder: string; iban: string; bic?: string; verifiedNote: string }), issues = accountIssues(b);
    if (issues.length) throw validationError(issues);
    return reply.code(201).send({ id: (await db.asPrincipal(p, (c) => c.query("INSERT INTO partner_bank_account (tenant_id, partner_id, holder, iban, bic, verified_note) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [p.tenantId, idOf(req), b.holder.trim(), b.iban, b.bic ?? "", b.verifiedNote.trim()]))).rows[0].id });
  });
  app.patch("/api/v1/finance/partner-accounts/:id", { config: write, schema: { tags, summary: "Bankverbindung ein- oder ausschalten; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["active"], properties: { active: { type: "boolean" } } } } }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), (c) => patch(c, "partner_bank_account", idOf(req), req.headers["if-match"], { active: "active" }, req.body as Record<string, unknown>));
    return reply.code(204).send();
  });
  app.post("/api/v1/finance/partners/:id/mandates", { config: write, schema: { tags, summary: "Unterschriebenes SEPA-Mandat erfassen", params: idParams, body: { type: "object", additionalProperties: false, required: ["reference", "scheme", "signedOn", "holder", "iban"], properties: { reference: { type: "string", pattern: "^[A-Za-z0-9+?/\\-:().,']{1,35}$" }, scheme: oneOf(["CORE", "B2B"]), signedOn: dayType, ...account } } } }, async (req, reply) => {
    const p = requirePrincipal(req), b = clean(req.body as { reference: string; scheme: string; signedOn: string; holder: string; iban: string; bic?: string }), issues = accountIssues(b);
    if (b.signedOn > today()) issues.push({ field: "signedOn", code: "INVALID_VALUE" });
    if (issues.length) throw validationError(issues);
    return reply.code(201).send({ id: (await db.asPrincipal(p, (c) => c.query("INSERT INTO sepa_mandate (tenant_id, partner_id, reference, scheme, signed_on, holder, iban, bic) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id", [p.tenantId, idOf(req), b.reference, b.scheme, b.signedOn, b.holder.trim(), b.iban, b.bic ?? ""]))).rows[0].id });
  });
  app.post("/api/v1/finance/mandates/:id/revoke", { config: write, schema: { tags, summary: "Mandat widerrufen; verlangt If-Match", params: { type: "object", required: ["id"], properties: { id: uuid } } } }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), (c) => patch(c, "sepa_mandate", idOf(req), req.headers["if-match"], { status: "status" }, { status: "revoked" }));
    return reply.code(204).send();
  });
}
