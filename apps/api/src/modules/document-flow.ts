import type { FastifyInstance } from "fastify";
import type { Client, Database, Principal } from "../db.ts";
import { AppError } from "../errors.ts";
import { requirePrincipal } from "./auth.ts";
import { uuid } from "./rest.ts";

/** Beschreibt, wie ein Belegtyp im Belegfluss erscheint. Bezeichnungen übersetzt die Oberfläche unter `flow.<type>`. */
export interface DocumentType {
  type: string;
  table: string;
  /** Recht zum Lesen; ohne dieses erscheint nur die Art, nie Nummer oder Titel */
  permission: string;
  /** Spalten bzw. feste SQL-Ausdrücke über den Alias t, nie aus Benutzereingaben */
  number: string;
  title: string;
  status: string;
  date: string;
  /** Betrag mit eigenem Leserecht, z. B. Einkaufswerte */
  amount?: { column: string; permission: string };
  /** zusätzliche Bedingung, wenn sich Typen eine Tabelle teilen */
  where?: string;
  /** Unterart mit eigener Bezeichnung `flow.<variant>`, sonst NULL */
  variant?: string;
  /** Ziel in der Oberfläche; {id} wird ersetzt */
  route: string | null;
  /**
   * Stammsatz statt Vorgang (Gerät, Exemplar, Artikel): zeigt nur seine direkt verbundenen Vorgänge und erscheint selbst in keinem anderen Belegfluss.
   * Sonst hinge jede Lieferung über das Gerät an allen späteren Tickets.
   */
  anchor?: boolean;
}
const types = new Map<string, DocumentType>();
/** Module melden ihre Belegtypen beim Laden an. */
export function registerDocumentType(type: DocumentType) { types.set(type.type, type); }
/** Adresse eines Vorgangs in der Oberfläche; null, wenn die Person ihn nicht öffnen darf oder es keine Seite gibt */
export function documentRoute(p: Principal, type: string, id: string | null): string | null {
  const known = types.get(type);
  return id && known?.route && !p.partnerId && p.permissions.has(known.permission) ? known.route.replace("{id}", id) : null;
}

const sales = { table: "sales_document", permission: "sales.read", title: "t.title", status: "t.status", date: "t.document_date", amount: { column: "t.net_total", permission: "sales.read" } };
registerDocumentType({ ...sales, type: "quote", number: "t.number || CASE WHEN t.revision > 1 THEN '-F' || t.revision ELSE '' END", where: "t.kind = 'quote'", variant: "CASE WHEN t.estimate THEN 'estimate' END", route: "quotes/{id}" });
registerDocumentType({ ...sales, type: "order", number: "t.number", where: "t.kind = 'order'", route: "sales-orders/{id}" });
registerDocumentType({ type: "service_order", table: "service_order", permission: "order.read", number: "t.number", title: "t.title", status: "t.status", date: "(t.created_at AT TIME ZONE 'Europe/Berlin')::date", route: "orders/{id}" });
registerDocumentType({ type: "ticket", table: "task", permission: "ticket.read", number: "t.number", title: "t.title", status: "t.status", date: "(t.created_at AT TIME ZONE 'Europe/Berlin')::date", route: "tickets/{id}" });
registerDocumentType({ type: "repair", table: "repair_order", permission: "repair.read", number: "t.number", title: "t.device_name", status: "t.status", date: "(t.created_at AT TIME ZONE 'Europe/Berlin')::date", route: "workshop/repairs/{id}" });
registerDocumentType({ type: "lead", table: "sales_lead", permission: "sales.read", number: "t.number", title: "coalesce(nullif(t.company, ''), concat_ws(' ', nullif(t.first_name, ''), t.last_name))", status: "t.status", date: "(t.created_at AT TIME ZONE 'Europe/Berlin')::date", route: "leads/{id}" });
// Die Phasen einer Verkaufschance sind frei benannt; der Status nennt deshalb nur offen, gewonnen oder verloren
registerDocumentType({ type: "opportunity", table: "opportunity", permission: "sales.read", number: "t.number", title: "t.title", status: "(SELECT s.kind FROM pipeline_stage s WHERE s.id = t.stage_id)", date: "(t.created_at AT TIME ZONE 'Europe/Berlin')::date", route: "opportunities/{id}" });
const erp = { title: "''", status: "t.status" };
registerDocumentType({ ...erp, type: "delivery", table: "delivery", permission: "stock.read", number: "t.number", variant: "CASE WHEN t.kind = 'return' THEN 'delivery_return' END", date: "t.delivered_on", route: "stock/deliveries/{id}" });
registerDocumentType({ ...erp, type: "inbound_delivery", table: "inbound_delivery", permission: "stock.read", number: "t.number", date: "t.expected_on", route: "stock/inbound/{id}" });
registerDocumentType({ ...erp, type: "goods_receipt", table: "goods_receipt", permission: "stock.read", number: "t.number", variant: "CASE t.kind WHEN 'return' THEN 'supplier_return' WHEN 'reversal' THEN 'receipt_reversal' END", status: "''", date: "t.delivered_on", route: "stock/receipts/{id}" });
registerDocumentType({ ...erp, type: "claim", table: "claim", permission: "stock.read", number: "t.number", variant: "CASE t.side WHEN 'supplier' THEN 'claim_supplier' END", date: "(t.created_at AT TIME ZONE 'Europe/Berlin')::date", route: "stock/claims/{id}" });
registerDocumentType({ ...erp, type: "supplier_inquiry", table: "supplier_inquiry", permission: "purchase.read", number: "t.number", date: "(t.created_at AT TIME ZONE 'Europe/Berlin')::date", route: "purchase/inquiries/{id}" });
registerDocumentType({ ...erp, type: "purchase_agreement", table: "purchase_agreement", permission: "purchase.read", number: "t.number", date: "t.valid_from", route: "purchase/agreements/{id}" });
registerDocumentType({ ...erp, type: "purchase_order", table: "purchase_order", permission: "purchase.read", number: "t.number", date: "t.order_date", amount: { column: "t.net_total", permission: "purchase.read" }, route: "purchase/orders/{id}" });
registerDocumentType({ ...erp, type: "supplier_invoice", table: "supplier_invoice", permission: "purchase.read", number: "t.number", title: "t.supplier_number", date: "t.invoice_date", amount: { column: "t.net_total", permission: "purchase.read" }, route: "purchase/invoices/{id}" });
registerDocumentType({ ...erp, type: "einvoice_inbound", table: "einvoice_inbound", permission: "purchase.read", number: "t.number", title: "t.seller_name", date: "t.invoice_date", route: null });
registerDocumentType({ ...erp, type: "invoice", table: "invoice", permission: "invoice.internal", number: "coalesce(t.number, '')", title: "t.title", date: "t.invoice_date", amount: { column: "t.net_total", permission: "invoice.internal" }, route: "finance/invoices/{id}" });
registerDocumentType({ ...erp, type: "contract", table: "contract", permission: "contract.read", number: "t.number", title: "t.title", date: "t.start_date", route: "contracts/{id}" });
registerDocumentType({ ...erp, type: "project", table: "project", permission: "project.read", number: "t.number", title: "t.title", date: "t.start_date", route: "projects/{id}" });

registerDocumentType({ ...erp, type: "payment", table: "payment", permission: "finance.read", number: "to_char(t.paid_on, 'DD.MM.YYYY')", title: "t.reference", status: "t.kind", date: "t.paid_on", route: "finance/bank?tab=payments" });
const master = { anchor: true, status: "''" };
registerDocumentType({ ...master, type: "asset", table: "configuration_item", permission: "ci.read", number: "t.number", title: "t.name", status: "t.status", date: "t.purchased_on", route: "assets/{id}" });
registerDocumentType({ ...master, type: "serial", table: "stock_serial", permission: "stock.read", number: "t.number", title: "(SELECT x.name FROM product x WHERE x.id = t.product_id)", status: "t.status", date: "(t.created_at AT TIME ZONE 'Europe/Berlin')::date", route: "stock/serials/{id}" });
registerDocumentType({ ...master, type: "product", table: "product", permission: "product.read", number: "t.number", title: "t.name", date: "NULL::date", route: "products/{id}" });
// Service Management: dieselben Rechte wie auf den Seiten der Vorgänge
const itsm = { number: "t.number", title: "t.title", status: "t.status", date: "(t.created_at AT TIME ZONE 'Europe/Berlin')::date" };
registerDocumentType({ ...itsm, type: "problem", table: "problem", permission: "problem.read", route: "problems/{id}" });
registerDocumentType({ ...itsm, type: "change", table: "change_request", permission: "change.read", route: "changes/{id}" });
registerDocumentType({ ...itsm, type: "major", table: "major_incident", permission: "ticket.internal", date: "(t.started_at AT TIME ZONE 'Europe/Berlin')::date", route: "majors/{id}" });
registerDocumentType({ type: "dunning", table: "dunning_notice", permission: "finance.read", number: "(SELECT r.number FROM dunning_run r WHERE r.id = t.run_id)", title: "coalesce((SELECT l.name FROM dunning_level l WHERE l.tenant_id = t.tenant_id AND l.level = t.level), '')", status: "(SELECT r.status FROM dunning_run r WHERE r.id = t.run_id)", date: "(SELECT r.day FROM dunning_run r WHERE r.id = t.run_id)", route: "finance/dunning" });
registerDocumentType({ ...erp, type: "billing_run", table: "billing_run", permission: "contract.read", number: "t.number", date: "t.as_of", route: "billing-runs/{id}" });
registerDocumentType({ type: "fixed_asset", table: "fixed_asset", permission: "finance.read", number: "t.number", title: "t.name", status: "t.status", date: "t.purchased_on", route: "finance/fixed-assets/{id}" });

/**
 * Alle Verknüpfungen. Was die Fachtabelle selbst festhält, wird dort gelesen statt ein zweites Mal gespeichert:
 * das Ticket am Serviceauftrag, die Chance eines Leads und eines Angebots, der Vertrag einer Reparatur, die Vorgänge und Bestellungen eines Projekts, die Vorlage eines Angebots, die Zuordnung von Zahlungen, Mahnungen, Abrechnungsläufe und die Vorgänge des Service Managements. Verrechnungen zweier Belege bewegen kein Geld und sind keine Zahlung.
 */
const LINKS = `(SELECT from_type, from_id, from_item_id, to_type, to_id, to_item_id, quantity, created_at, id FROM document_flow
  UNION ALL SELECT 'ticket', task_id, NULL, 'service_order', id, NULL, NULL, created_at, id FROM service_order WHERE task_id IS NOT NULL
  UNION ALL SELECT 'service_order', origin_id, NULL, 'service_order', id, NULL, NULL, created_at, id FROM service_order WHERE origin_id IS NOT NULL
  UNION ALL SELECT 'lead', id, NULL, 'opportunity', opportunity_id, NULL, NULL, converted_at, id FROM sales_lead WHERE opportunity_id IS NOT NULL
  UNION ALL SELECT 'opportunity', opportunity_id, NULL, kind, id, NULL, NULL, created_at, id FROM sales_document d WHERE opportunity_id IS NOT NULL AND source_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM document_flow x WHERE x.from_type = 'quote' AND x.to_type = 'order' AND x.to_id = d.id)
  UNION ALL SELECT 'project', project_id, NULL, CASE WHEN order_id IS NULL THEN 'ticket' ELSE 'service_order' END, coalesce(order_id, task_id), NULL, NULL, created_at, id FROM project_link
  UNION ALL SELECT 'project', m.project_id, NULL, 'purchase_order', i.order_id, NULL, NULL, m.created_at, m.id FROM project_commitment m JOIN purchase_order_item i ON i.id = m.order_item_id
  UNION ALL SELECT 'contract', contract_id, NULL, 'repair', id, NULL, NULL, created_at, id FROM repair_order WHERE contract_id IS NOT NULL
  UNION ALL SELECT DISTINCT kind, document_id, NULL::uuid, 'purchase_order', order_id, NULL::uuid, NULL::numeric, min(created_at) OVER (PARTITION BY kind, document_id, order_id), order_id FROM purchase_item_reference
  UNION ALL SELECT DISTINCT f.kind, f.document_id, NULL::uuid, 'supplier_inquiry', i.inquiry_id, NULL::uuid, NULL::numeric, min(i.created_at) OVER (PARTITION BY f.kind, f.document_id, i.inquiry_id), i.inquiry_id FROM supplier_inquiry_reference f JOIN supplier_inquiry_item i ON i.id = f.item_id
  UNION ALL SELECT 'order', o.sales_document_id, NULL, 'delivery', d.id, NULL, NULL, d.created_at, d.id FROM delivery_order o JOIN delivery d ON d.id = o.delivery_id WHERE d.status IN ('draft', 'picked')
  UNION ALL SELECT 'quote', source_id, NULL, 'quote', id, NULL, NULL, created_at, id FROM sales_document WHERE source_id IS NOT NULL
  UNION ALL SELECT reference_type, reference_id, NULL, 'invoice', id, NULL, NULL, created_at, id FROM invoice WHERE status = 'draft' AND reference_id IS NOT NULL AND reference_type <> ''
  UNION ALL SELECT 'invoice', o.invoice_id, NULL, 'payment', a.payment_id, NULL, NULL, a.created_at, a.id FROM payment_allocation a JOIN open_item o ON o.id = a.open_item_id JOIN payment p ON p.id = a.payment_id
    WHERE o.invoice_id IS NOT NULL AND p.kind <> 'clearing' AND (a.amount <> 0 OR a.discount <> 0)
  UNION ALL SELECT 'supplier_invoice', o.supplier_invoice_id, NULL, 'payment', a.payment_id, NULL, NULL, a.created_at, a.id FROM payment_allocation a JOIN open_item o ON o.id = a.open_item_id JOIN payment p ON p.id = a.payment_id
    WHERE o.supplier_invoice_id IS NOT NULL AND p.kind <> 'clearing' AND (a.amount <> 0 OR a.discount <> 0)
  UNION ALL SELECT 'invoice', corrects_id, NULL, 'invoice', id, NULL, NULL, created_at, id FROM invoice WHERE status = 'draft' AND corrects_id IS NOT NULL
  UNION ALL SELECT 'invoice', test_of_id, NULL, 'invoice', id, NULL, NULL, created_at, id FROM invoice WHERE test_of_id IS NOT NULL
  UNION ALL SELECT 'invoice', o.invoice_id, NULL, 'dunning', d.notice_id, NULL, NULL, d.created_at, d.id FROM dunning_notice_item d JOIN open_item o ON o.id = d.open_item_id JOIN dunning_notice n ON n.id = d.notice_id JOIN dunning_run r ON r.id = n.run_id WHERE o.invoice_id IS NOT NULL AND n.selected AND r.status <> 'discarded'
  UNION ALL SELECT DISTINCT 'billing_run', l.run_id, NULL::uuid, 'invoice', i.invoice_id, NULL::uuid, NULL::numeric, v.created_at, v.id FROM billing_run_line l JOIN invoice_item i ON i.billable_item_id = l.billable_id JOIN invoice v ON v.id = i.invoice_id
  UNION ALL SELECT 'supplier_invoice', i.invoice_id, NULL, 'fixed_asset', a.id, NULL, NULL, a.created_at, a.id FROM fixed_asset a JOIN supplier_invoice_item i ON i.id = a.invoice_item_id
  UNION ALL SELECT 'ticket', task_id, NULL, CASE WHEN problem_id IS NOT NULL THEN 'problem' WHEN change_id IS NOT NULL THEN 'change' ELSE 'major' END, coalesce(problem_id, change_id, major_id), NULL, NULL, created_at, id FROM itsm_link WHERE task_id IS NOT NULL
  UNION ALL SELECT CASE WHEN major_id IS NOT NULL THEN 'major' ELSE 'problem' END, coalesce(major_id, target_problem_id), NULL, CASE WHEN major_id IS NOT NULL THEN 'problem' ELSE 'change' END, CASE WHEN major_id IS NOT NULL THEN target_problem_id ELSE change_id END, NULL, NULL, created_at, id
    FROM itsm_link WHERE target_problem_id IS NOT NULL AND (major_id IS NOT NULL OR change_id IS NOT NULL))`;

/** Vorgänge zu einem Stammsatz; beim Artikel nur offene, sonst stünde dort seine ganze Verkaufsgeschichte */
const ANCHORS = `(SELECT 'asset' AS from_type, ci_id AS from_id, NULL::uuid AS from_item_id, 'ticket' AS to_type, task_id AS to_id, NULL::uuid AS to_item_id, NULL::numeric AS quantity, created_at, id FROM task_ci
  UNION ALL SELECT 'asset', ci_id, NULL, 'repair', id, NULL, NULL, created_at, id FROM repair_order WHERE ci_id IS NOT NULL
  UNION ALL SELECT 'asset', ci_id, NULL, 'service_order', order_id, NULL, NULL, created_at, id FROM service_order_ci
  UNION ALL SELECT 'contract', contract_id, NULL, 'asset', ci_id, NULL, NULL, created_at, id FROM contract_ci
  UNION ALL SELECT 'delivery', i.delivery_id, NULL, 'asset', a.ci_id, NULL, NULL, a.created_at, a.id FROM serial_asset a JOIN delivery_item_serial s ON s.serial_id = a.serial_id JOIN delivery_item i ON i.id = s.item_id JOIN delivery d ON d.id = i.delivery_id WHERE d.status = 'posted' AND d.kind = 'delivery'
  UNION ALL SELECT 'serial', serial_id, NULL, 'asset', ci_id, NULL, NULL, created_at, id FROM serial_asset
  UNION ALL SELECT 'goods_receipt', document_id, NULL, 'serial', serial_id, NULL, NULL, created_at, id FROM stock_movement WHERE serial_id IS NOT NULL AND document_type = 'goods_receipt'
  UNION ALL SELECT 'serial', serial_id, NULL, document_type, document_id, NULL, NULL, created_at, id FROM stock_movement WHERE serial_id IS NOT NULL AND document_type IN ('delivery', 'service_order', 'repair', 'order')
  UNION ALL SELECT 'serial', x.serial_id, NULL, 'claim', i.claim_id, NULL, NULL, x.created_at, x.id FROM claim_item_serial x JOIN claim_item i ON i.id = x.item_id
  UNION ALL SELECT 'serial', serial_id, NULL, 'repair', order_id, NULL, NULL, created_at, id FROM repair_loan
  UNION ALL SELECT 'product', i.product_id, NULL, 'purchase_order', i.order_id, NULL, i.quantity, i.created_at, i.id FROM purchase_order_item i JOIN purchase_order o ON o.id = i.order_id WHERE o.status IN ('draft', 'approval', 'approved', 'ordered')
  UNION ALL SELECT 'product', i.product_id, NULL, d.kind, i.document_id, NULL, i.quantity, i.created_at, i.id FROM sales_item i JOIN sales_document d ON d.id = i.document_id WHERE d.kind = 'order' AND d.status = 'open'
  UNION ALL SELECT 'product', x.product_id, NULL, 'repair', x.order_id, NULL, x.quantity, x.created_at, x.id FROM repair_part x JOIN repair_order o ON o.id = x.order_id WHERE x.product_id IS NOT NULL AND o.status NOT IN ('handed_over', 'closed', 'cancelled'))`;

export interface FlowNode { key: string; type: string; variant: string | null; id: string | null; depth: number; number: string; title: string; status: string; date: string | null; amount: string | null; route: string | null; /** false: vorhanden, aber ohne Leserecht oder Modul */ readable: boolean }
export interface FlowEdge { from: string; to: string; items: { fromItemId: string | null; toItemId: string | null; quantity: string | null }[] }
const MAX_NODES = 200, MAX_DEPTH = 8;

/** Vorgänger (negative Tiefe) und Nachfolger (positive) eines Belegs aus allen Verknüpfungen. */
export async function documentFlow(c: Client, p: Principal, type: string, id: string): Promise<{ nodes: FlowNode[]; edges: FlowEdge[]; truncated: boolean }> {
  const found = new Map<string, { type: string; id: string; depth: number }>([[`${type}:${id}`, { type, id, depth: 0 }]]);
  const anchor = types.get(type)?.anchor, links = anchor ? ANCHORS : LINKS;
  let truncated = false;
  // Je Richtung getrennt: Geschwisterbelege eines gemeinsamen Vorgängers gehören nicht zum Fluss dieses Belegs
  for (const [here, there, step] of [["from", "to", 1], ["to", "from", -1]] as const) {
    let front = [{ type, id }];
    for (let depth = 1; front.length && !(anchor && depth > 1); depth++) {
      const { rows } = await c.query(
        `SELECT DISTINCT f.${there}_type AS type, f.${there}_id AS id FROM ${links} f JOIN unnest($1::text[], $2::uuid[]) AS x(type, id) ON f.${here}_type = x.type AND f.${here}_id = x.id ORDER BY 1, 2`,
        [front.map((x) => x.type), front.map((x) => x.id)]);
      front = [];
      for (const row of rows as { type: string; id: string }[]) {
        if (found.has(`${row.type}:${row.id}`)) continue;
        if (found.size >= MAX_NODES || depth > MAX_DEPTH) { truncated = true; continue; }
        found.set(`${row.type}:${row.id}`, { ...row, depth: depth * step });
        front.push(row);
      }
    }
  }
  const details = new Map<string, Record<string, string | null>>();
  for (const [name, group] of Map.groupBy(found.values(), (x) => x.type)) {
    const t = types.get(name);
    if (!t || !p.permissions.has(t.permission)) continue;
    const amount = t.amount && p.permissions.has(t.amount.permission) ? `${t.amount.column}::text` : "NULL";
    const { rows } = await c.query(
      `SELECT t.id, ${t.number} AS number, ${t.title} AS title, ${t.status} AS status, ${t.variant ?? "NULL"} AS variant, (${t.date})::text AS date, ${amount} AS amount FROM ${t.table} t WHERE t.id = ANY($1) AND ${t.where ?? "true"}`, [group.map((x) => x.id)]);
    for (const row of rows) details.set(`${name}:${row.id}`, row);
    // Mit Leserecht unauffindbar heißt: Den Beleg gibt es nicht mehr. Ein Verweis ins Leere ist keine fehlende Berechtigung.
    for (const x of group) if (x.depth !== 0 && !details.has(`${name}:${x.id}`)) found.delete(`${name}:${x.id}`);
  }
  // Ohne Leserecht bleibt auch die Kennung verborgen; ein laufender Schlüssel genügt für die Kanten
  const keys = new Map([...found.keys()].map((k, i) => [k, details.has(k) ? k : `hidden:${i}`]));
  const nodes = [...found].map(([k, x]): FlowNode => {
    const d = details.get(k);
    return {
      key: keys.get(k)!, type: x.type, variant: d?.variant ?? null, id: d ? x.id : null, depth: x.depth, number: d?.number ?? "", title: d?.title ?? "", status: d?.status ?? "", date: d?.date ?? null, amount: d?.amount ?? null,
      route: d ? types.get(x.type)!.route?.replace("{id}", x.id) ?? null : null, readable: Boolean(d),
    };
  }).sort((a, b) => a.depth - b.depth || (a.date ?? "").localeCompare(b.date ?? "") || a.number.localeCompare(b.number));
  const { rows } = await c.query(
    `SELECT from_type, from_id, from_item_id, to_type, to_id, to_item_id, quantity::text FROM ${links} f
     WHERE from_type || ':' || from_id = ANY($1) AND to_type || ':' || to_id = ANY($1) AND from_id = ANY($2) ORDER BY created_at, id`, [[...found.keys()], [...found.values()].map((x) => x.id)]);
  const edges = new Map<string, FlowEdge>();
  for (const r of rows) {
    const [from, to] = [keys.get(`${r.from_type}:${r.from_id}`)!, keys.get(`${r.to_type}:${r.to_id}`)!];
    const edge = edges.get(`${from}>${to}`) ?? { from, to, items: [] };
    // Positionen nur, wenn beide Belege lesbar sind; dieselbe Verbindung kann im Beleg und in der Fachtabelle stehen
    if (!from.startsWith("hidden") && !to.startsWith("hidden") && !(r.quantity === null && edge.items.some((i) => i.fromItemId === r.from_item_id && i.toItemId === r.to_item_id))) edge.items.push({ fromItemId: r.from_item_id, toItemId: r.to_item_id, quantity: r.quantity });
    edges.set(`${from}>${to}`, edge);
  }
  return { nodes, edges: [...edges.values()], truncated };
}

/** Wann ein Vorgang eines Geschäftspartners offen ist; Reihenfolge wie in der Oberfläche */
const OPEN: Record<string, string> = {
  ticket: "t.status NOT IN ('resolved', 'closed', 'rejected', 'cancelled')",
  repair: "t.status NOT IN ('handed_over', 'closed', 'cancelled')",
  service_order: "t.status NOT IN ('closed', 'cancelled')",
  opportunity: "t.closed_at IS NULL",
  quote: "t.status IN ('draft', 'sent')",
  order: "t.status = 'open'",
  claim: "t.status NOT IN ('done', 'cancelled')",
  project: "t.status NOT IN ('completed', 'cancelled')",
  invoice: "(t.status = 'draft' OR EXISTS (SELECT 1 FROM open_item o WHERE o.invoice_id = t.id AND o.open_amount <> 0))",
};
const PER_TYPE = 10;
export interface OpenProcess { type: string; variant: string | null; id: string; number: string; title: string; status: string; date: string | null; route: string }
/** Offene Vorgänge eines Geschäftspartners, je Art die neuesten; Arten ohne Leserecht fehlen ganz. */
export async function openProcesses(c: Client, p: Principal, partnerId: string): Promise<{ value: OpenProcess[]; counts: Record<string, number> }> {
  const value: OpenProcess[] = [], counts: Record<string, number> = {};
  for (const [type, open] of Object.entries(OPEN)) {
    const t = types.get(type)!;
    if (!p.permissions.has(t.permission)) continue;
    const { rows } = await c.query(
      `SELECT t.id, ${t.number} AS number, ${t.title} AS title, ${t.status} AS status, ${t.variant ?? "NULL"} AS variant, (${t.date})::text AS date, count(*) OVER ()::int AS total
       FROM ${t.table} t WHERE t.partner_id = $1 AND ${t.where ?? "true"} AND ${open} ORDER BY t.created_at DESC, t.id LIMIT ${PER_TYPE}`, [partnerId]);
    if (rows.length) counts[type] = rows[0].total;
    for (const { total: _total, ...row } of rows) value.push({ ...row, type, route: t.route!.replace("{id}", row.id) });
  }
  return { value, counts };
}

const nullableText = { type: ["string", "null"] } as const, str = { type: "string" } as const;
export async function documentFlowPlugin(app: FastifyInstance, { db }: { db: Database }) {
  app.get("/api/v1/partners/:id/open-processes", {
    config: { permission: "partner.read" },
    schema: {
      tags: ["document-flow"], summary: `Offene Vorgänge eines Geschäftspartners, je Art die neuesten ${PER_TYPE}; das Leserecht gilt je Belegtyp`, params: { type: "object", required: ["id"], properties: { id: uuid } },
      response: { 200: { type: "object", properties: {
        value: { type: "array", items: { type: "object", properties: { type: str, variant: nullableText, id: str, number: str, title: str, status: str, date: nullableText, route: str } } },
        counts: { type: "object", additionalProperties: { type: "integer" }, description: "Anzahl aller offenen Vorgänge je Art" },
      } } },
    },
  }, async (req) => {
    const p = requirePrincipal(req), { id } = req.params as { id: string };
    if (p.partnerId) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, async (c) => {
      if (!(await c.query("SELECT 1 FROM business_partner WHERE id = $1", [id])).rowCount) throw new AppError(404, "NOT_FOUND");
      return openProcesses(c, p, id);
    });
  });
  app.get("/api/v1/document-flow/:type/:id", {
    schema: {
      tags: ["document-flow"], summary: "Vorgänger und Nachfolger eines Belegs; das Leserecht gilt je Belegtyp",
      params: { type: "object", required: ["type", "id"], properties: { type: { type: "string", pattern: "^[a-z_]{3,40}$" }, id: uuid } },
      response: {
        200: {
          type: "object", properties: {
            nodes: { type: "array", items: { type: "object", properties: { key: str, type: str, variant: nullableText, id: nullableText, depth: { type: "integer", description: "0 = dieser Beleg, negativ = Vorgänger" }, number: str, title: str, status: str, date: nullableText, amount: nullableText, route: nullableText, readable: { type: "boolean" } } } },
            edges: { type: "array", items: { type: "object", properties: { from: str, to: str, items: { type: "array", items: { type: "object", properties: { fromItemId: nullableText, toItemId: nullableText, quantity: nullableText } } } } } },
            truncated: { type: "boolean" },
          },
        },
      },
    },
  }, async (req) => {
    const p = requirePrincipal(req);
    const { type, id } = req.params as { type: string; id: string };
    const known = types.get(type);
    if (!known) throw new AppError(404, "NOT_FOUND");
    // Der Belegfluss verrät interne Zusammenhänge; Kunden sehen ihre Belege im Portal
    if (p.partnerId || !p.permissions.has(known.permission)) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, async (c) => {
      const flow = await documentFlow(c, p, type, id);
      if (!flow.nodes.find((n) => n.depth === 0)?.readable) throw new AppError(404, "NOT_FOUND");
      return flow;
    });
  });
}
