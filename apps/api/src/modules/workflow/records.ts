import { customWorkflowFields, WF_CATALOG, type CustomField, type WfField, type WfObject, type WfRecord, type WfValue } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";

// Datensätze für Bedingungen und Texte. Jede Art hat eine feste Abfrage; Feldnamen kommen nie in SQL.
const user = (column: string) => `CASE WHEN ${column} IS NOT NULL THEN jsonb_build_array(${column}, (SELECT display_name FROM app_user u WHERE u.id = ${column})) END`;
const SOURCES: Record<WfObject, string> = {
  ticket: `SELECT x.id, x.version, jsonb_build_object('number', x.number, 'title', x.title, 'description', x.description, 'partner', jsonb_build_array(x.partner_id, b.name), 'type', x.type, 'status', x.status, 'waitReason', x.wait_reason, 'priority', x.priority,
      'impact', x.impact, 'urgency', x.urgency, 'category', CASE WHEN k.id IS NOT NULL THEN jsonb_build_array(k.id, k.name) END, 'queue', CASE WHEN q.id IS NOT NULL THEN jsonb_build_array(q.id, q.name) END, 'assignee', ${user("x.assignee_id")},
      'tags', to_jsonb(array_remove(string_to_array(x.tags, '|'), '')), 'source', x.source, 'unanswered', x.unanswered, 'dueAt', x.due_at, 'reopenCount', x.reopen_count, 'createdAt', x.created_at) AS data
    FROM task x JOIN business_partner b ON b.id = x.partner_id LEFT JOIN ticket_category k ON k.id = x.category_id LEFT JOIN ticket_queue q ON q.id = x.queue_id`,
  order: `SELECT x.id, x.version, jsonb_build_object('number', x.number, 'title', x.title, 'description', x.description, 'partner', jsonb_build_array(x.partner_id, b.name), 'type', x.type, 'status', x.status, 'priority', x.priority, 'assignee', ${user("x.lead_id")},
      'dueOn', x.due_on, 'plannedMinutes', x.planned_minutes, 'createdAt', x.created_at) AS data FROM service_order x JOIN business_partner b ON b.id = x.partner_id`,
  contract: `SELECT x.id, x.version, jsonb_build_object('number', x.number, 'title', x.title, 'partner', jsonb_build_array(x.partner_id, b.name), 'type', x.kind, 'status', x.status, 'amount', x.monthly_value::text, 'assignee', ${user("x.owner_id")},
      'startDate', x.start_date, 'termEnd', coalesce(x.effective_end, x.term_end), 'noticeBy', x.notice_by, 'createdAt', x.created_at) AS data FROM contract x JOIN business_partner b ON b.id = x.partner_id`,
  quote: `SELECT x.id, x.version, jsonb_build_object('number', x.number, 'title', x.title, 'partner', jsonb_build_array(x.partner_id, b.name), 'status', x.status, 'amount', x.net_total::text, 'discount', approval_measure('quote', x.id, 'discount')::text,
      'assignee', ${user("x.owner_id")}, 'validUntil', x.valid_until, 'createdAt', x.created_at) AS data FROM sales_document x JOIN business_partner b ON b.id = x.partner_id WHERE x.kind = 'quote'`,
  purchase_order: `SELECT x.id, x.version, jsonb_build_object('number', x.number, 'title', b.name, 'partner', jsonb_build_array(x.supplier_id, b.name), 'status', x.status, 'amount', x.net_total::text, 'creator', ${user("x.created_by")}, 'expectedOn', x.expected_on, 'createdAt', x.created_at) AS data
    FROM purchase_order x JOIN business_partner b ON b.id = x.supplier_id`,
  supplier_invoice: `SELECT x.id, x.version, jsonb_build_object('number', x.number, 'title', b.name, 'supplierNumber', x.supplier_number, 'partner', jsonb_build_array(x.supplier_id, b.name), 'type', x.kind, 'status', x.status, 'amount', x.net_total::text, 'creator', ${user("x.created_by")},
      'dueOn', x.due_on, 'createdAt', x.created_at) AS data FROM supplier_invoice x JOIN business_partner b ON b.id = x.supplier_id`,
  asset: `SELECT x.id, x.version, jsonb_build_object('number', x.number, 'title', x.name, 'partner', CASE WHEN x.partner_id IS NOT NULL THEN jsonb_build_array(x.partner_id, b.name) END, 'type', x.type, 'status', x.status, 'criticality', x.criticality, 'warrantyUntil', x.warranty_until, 'expiresOn', x.expires_on, 'createdAt', x.created_at) AS data
    FROM configuration_item x LEFT JOIN business_partner b ON b.id = x.partner_id`,
  partner: `SELECT x.id, x.version, jsonb_build_object('number', x.number, 'title', x.name, 'partner', jsonb_build_array(x.id, x.name), 'status', x.status, 'customer', x.is_customer, 'supplier', x.is_supplier, 'prospect', x.is_prospect, 'createdAt', x.created_at) AS data FROM business_partner x`,
  // Vorlagen stehen in derselben Tabelle und nehmen an keinem Ablauf teil
  project: `SELECT x.id, x.version, jsonb_build_object('number', x.number, 'title', x.title, 'description', x.description, 'partner', CASE WHEN x.partner_id IS NOT NULL THEN jsonb_build_array(x.partner_id, b.name) END, 'type', x.billing_type, 'status', x.status,
      'health', x.health, 'progress', x.progress, 'assignee', ${user("x.lead_id")}, 'startDate', x.start_date, 'dueDate', x.due_date, 'plannedEnd', x.planned_end, 'createdAt', x.created_at) AS data FROM project x LEFT JOIN business_partner b ON b.id = x.partner_id WHERE NOT x.template`,
};

export interface LoadedRecord {
  id: string; version: number; number: string; title: string; partnerId: string | null;
  /** Rohwerte für Bedingungen */
  values: WfRecord;
  /** lesbare Werte für Texte und Anzeige */
  labels: Record<string, string>;
}
export const CUSTOM_COLUMNS = `f.id, f.version, f.object, f.key, f.type, f.label_de AS "labelDe", f.label_en AS "labelEn", f.help, f.required, f.options, f.format, trim_scale(f.min_value)::text AS "minValue", trim_scale(f.max_value)::text AS "maxValue",
  f.max_length AS "maxLength", f.position, f.customer_visible AS "customerVisible", f.active`;
export const customFields = async (c: Client, object: string): Promise<(CustomField & { id: string; version: number })[]> =>
  (await c.query(`SELECT ${CUSTOM_COLUMNS} FROM custom_field f WHERE f.object = $1 AND f.active ORDER BY f.position, f.key`, [object])).rows;
/** Feldkatalog einer Art mit den eigenen Feldern des Mandanten */
export async function fieldsOf(c: Client, object: WfObject): Promise<{ all: WfField[]; custom: WfField[] }> {
  const custom = customWorkflowFields(object, await customFields(c, object));
  return { all: [...WF_CATALOG[object].fields, ...custom], custom };
}

const DATE = (locale: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
function label(field: WfField, raw: WfValue, name: string | undefined, lang: 0 | 1, zone: string): string {
  if (raw === null || raw === "") return "";
  const locale = lang ? "en-GB" : "de-DE";
  if (field.type === "ref") return name ?? "";
  if (field.type === "tags") return (raw as string[]).join(", ");
  if (field.type === "boolean") return raw === true ? ["ja", "yes"][lang]! : ["nein", "no"][lang]!;
  if (field.type === "enum") return field.options?.find((o) => o[0] === raw)?.[lang + 1] ?? String(raw);
  if (field.type === "date") return DATE(locale).format(new Date(String(raw)));
  if (field.type === "datetime") return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: zone }).format(new Date(String(raw)));
  // Dezimaltext ohne Umweg über Gleitkomma
  if (field.type === "number") { const [i, d] = String(raw).split("."); return `${i!.replace(/\B(?=(\d{3})+$)/g, lang ? "," : ".")}${d ? (lang ? "." : ",") + d : ""}`; }
  return String(raw);
}
const zoneOf = async (c: Client) => (await c.query("SELECT time_zone, (now() AT TIME ZONE time_zone)::date::text AS today, clock_timestamp() AS now FROM tenant WHERE id = current_tenant()")).rows[0] as { time_zone: string; today: string; now: Date };
export const clock = zoneOf;

interface Options { ids?: string[]; after?: string; limit?: number; lang?: 0 | 1; /** ohne diese Rechte fehlen geschützte Felder */ permissions: ReadonlySet<string> }
/** Lädt Datensätze einer Art, nach Kennung geordnet. Wer die Art nicht lesen darf, erhält nichts. */
export async function loadRecords(c: Client, object: WfObject, o: Options): Promise<LoadedRecord[]> {
  if (!o.permissions.has(WF_CATALOG[object].read)) return [];
  const { all } = await fieldsOf(c, object), { time_zone: zone } = await zoneOf(c), lang = o.lang ?? 0;
  const { rows } = await c.query(`SELECT * FROM (${SOURCES[object]}) r WHERE ($1::uuid[] IS NULL OR id = ANY($1)) AND ($2::uuid IS NULL OR id > $2) ORDER BY id LIMIT $3`, [o.ids ?? null, o.after ?? null, o.limit ?? 500]);
  const own = new Map<string, Record<string, string>>();
  if (all.some((x) => x.key.startsWith("custom.")))
    for (const v of (await c.query("SELECT v.record_id, f.key, v.value FROM custom_value v JOIN custom_field f ON f.id = v.field_id WHERE v.object = $1 AND v.record_id = ANY($2) AND f.active", [object, rows.map((r) => r.id)])).rows)
      own.set(v.record_id, { ...own.get(v.record_id), [`custom.${v.key}`]: v.value });
  return rows.map((r) => {
    const values: WfRecord = {}, labels: Record<string, string> = {};
    for (const field of all) {
      if (field.permission && !o.permissions.has(field.permission)) continue;
      let raw = field.key.startsWith("custom.") ? own.get(r.id)?.[field.key] ?? null : r.data[field.key] ?? null;
      let name: string | undefined;
      if (field.type === "ref" && raw) [raw, name] = raw as [string, string];
      if (field.type === "boolean" && typeof raw === "string") raw = raw === "true";
      if (typeof raw === "number") raw = String(raw);
      if (field.type === "datetime" && raw) raw = new Date(raw as string).toISOString();
      values[field.key] = raw as WfValue;
      labels[field.key] = label(field, raw as WfValue, name, lang, zone);
    }
    return { id: r.id, version: r.version, number: labels.number!, title: labels.title!, partnerId: object === "partner" ? r.id : (r.data.partner?.[0] ?? null), values, labels };
  });
}
export async function loadRecord(c: Client, object: WfObject, id: string, permissions: ReadonlySet<string>, lang: 0 | 1 = 0): Promise<LoadedRecord | null> {
  return (await loadRecords(c, object, { ids: [id], permissions, lang }))[0] ?? null;
}

/** Aktuelle Rechte einer internen Person; null, wenn sie nicht mehr aktiv ist. */
export async function permissionsOf(c: Client, userId: string): Promise<Set<string> | null> {
  const { rows } = await c.query(
    `SELECT ARRAY(SELECT DISTINCT unnest(r.permissions) FROM membership_role x JOIN role r ON r.id = x.role_id WHERE x.membership_id = m.id) AS permissions
     FROM membership m WHERE m.user_id = $1 AND m.active AND m.partner_id IS NULL`, [userId]);
  return rows[0] ? new Set(rows[0].permissions) : null;
}
/** Personen, die alle genannten Rechte haben */
export async function entitled(c: Client, userIds: string[], permissions: string[]): Promise<string[]> {
  return (await c.query(
    `SELECT m.user_id FROM membership m WHERE m.active AND m.partner_id IS NULL AND m.user_id = ANY($1)
       AND $2::text[] <@ ARRAY(SELECT unnest(r.permissions) FROM membership_role x JOIN role r ON r.id = x.role_id WHERE x.membership_id = m.id)`, [[...new Set(userIds)], permissions])).rows.map((r) => r.user_id);
}
export const intersect = (a: ReadonlySet<string>, b: ReadonlySet<string>) => new Set([...a].filter((x) => b.has(x)));
export function assertObject(p: Principal, object: string): asserts object is WfObject {
  if (!Object.hasOwn(WF_CATALOG, object)) throw new AppError(404, "NOT_FOUND");
  if (p.partnerId || !p.permissions.has(WF_CATALOG[object as WfObject].read)) throw new AppError(403, "FORBIDDEN");
}
