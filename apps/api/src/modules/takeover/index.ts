import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { toCsv } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, errorBody, pickLang, toAppError, type Lang } from "../../errors.ts";
import type { Model } from "../../odata/edm.ts";
import { ODataService } from "../../odata/service.ts";
import { requirePermission, requirePrincipal } from "../auth.ts";
import { today } from "../finance/base.ts";
import { nextNumber } from "../fields.ts";
import { idOf, idParams } from "../rest.ts";
import { reverseMovement } from "../supply/core.ts";
import { balances, reverseBalances } from "./balances.ts";
import { contracts } from "./contracts.ts";
import { openItems } from "./open-items.ts";
import { MAX_BYTES, readDocument, type Kind, type Message, type Takeover } from "./read.ts";
import { quotes, salesOrders } from "./sales.ts";
import { stock } from "./stock.ts";
import { tickets } from "./tickets.ts";

// Datenübernahme aus einem Altsystem: Probelauf, Import mit Herkunft je Zeile, Verlauf und Rücknahme.

interface Report {
  dryRun: boolean; encoding: string; unknownColumns: string[]; total: number; created: number; errors: number; totals: Record<string, string | number>;
  rows: { line: number; status: "new" | "error"; number: string; name: string; messages: Message[]; hints: string[] }[];
}
class Rollback extends Error { report: Report; constructor(report: Report) { super("rollback"); this.report = report; } }
const URLS: Record<Kind, string> = { open_items: "open-items", contracts: "contracts", stock: "stock", quotes: "quotes", sales_orders: "sales-orders", tickets: "tickets", balances: "contract-balances" };
const NAMES: Record<Kind, string> = { open_items: "offene-posten", contracts: "vertraege", stock: "bestaende", quotes: "angebote", sales_orders: "auftraege", tickets: "tickets", balances: "vertragsguthaben" };
const TITLES: Record<Kind, string> = { open_items: "Offene Posten", contracts: "Verträge", stock: "Anfangsbestände", quotes: "Offene Angebote", sales_orders: "Offene Kundenaufträge", tickets: "Offene Tickets", balances: "Guthaben auf Vertragskonten" };
/** Recht je Art, auch für den Verlauf */
const RIGHTS: Record<string, string> = { partners: "partner.write", assets: "ci.write", products: "product.write", open_items: "finance.write", contracts: "contract.write", stock: "stock.write", quotes: "sales.write", sales_orders: "sales.write", tickets: "ticket.write", balances: "billing.run" };

const HISTORY = `
  SELECT r.id, CASE WHEN r.kind <> '' THEN r.kind WHEN EXISTS (SELECT 1 FROM import_row x WHERE x.run_id = r.id AND x.ci_id IS NOT NULL) THEN 'assets' ELSE 'partners' END AS kind, r.file_name AS "fileName", r.total_rows AS total, r.created_rows AS created,
         coalesce(u.display_name, '') AS "createdBy", r.created_at AS "createdAt", w.created_at AS "withdrawnAt", coalesce(w.reason, '') AS "withdrawnReason", coalesce(v.display_name, '') AS "withdrawnBy"
  FROM import_run r LEFT JOIN app_user u ON u.id = r.created_by LEFT JOIN import_withdrawal w ON w.run_id = r.id LEFT JOIN app_user v ON v.id = w.created_by
  UNION ALL SELECT id, 'products', file_name, total_rows, created_rows + updated_rows, created_by_name, created_at, NULL, '', '' FROM product_import`;

export async function takeoverPlugin(app: FastifyInstance, { db, model }: { db: Database; model: Model }) {
  app.addContentTypeParser("text/csv", { parseAs: "buffer", bodyLimit: MAX_BYTES }, (_req, body, done) => done(null, body));
  const service = new ODataService(model, db), kinds: Takeover[] = [openItems, contracts(service), balances(service), quotes(service), salesOrders(service), tickets, stock], tags = ["import"];

  async function run(c: Client, p: Principal, lang: Lang, t: Takeover, input: unknown, q: { fileName: string; dryRun: boolean; activate: boolean }): Promise<Report & { id: string }> {
    const doc = readDocument(input, t.columns, lang);
    const sha256 = createHash("sha256").update(`${t.kind}\n`).update(Buffer.isBuffer(input) ? input : JSON.stringify(input)).digest("hex");
    // Eine Übernahme je Art zugleich, damit Prüfungen auf Vorhandenes gelten
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`${p.tenantId}:takeover:${t.kind}`]);
    const earlier = (await c.query("SELECT count(*)::int AS runs, count(w.id)::int AS withdrawn FROM import_run r LEFT JOIN import_withdrawal w ON w.run_id = r.id WHERE r.sha256 = $1", [sha256])).rows[0];
    if (earlier.runs > earlier.withdrawn) throw new AppError(409, "IMPORT_ALREADY_DONE");
    // Nichts Übernommenes löst E-Mail, Ablauf oder Frist aus; gilt nur für diese Transaktion
    await c.query("SELECT set_config('app.import', 'on', true)");
    const id = (await c.query("INSERT INTO import_run (tenant_id, kind, file_name, sha256, attempt, total_rows, created_rows, skipped_rows) VALUES ($1,$2,$3,$4,$5,$6,$6,0) RETURNING id", [p.tenantId, t.kind, q.fileName, sha256, earlier.runs + 1, doc.lines.length])).rows[0].id as string;
    const context = { c, p, lang, today: today(), runId: id, fileName: q.fileName, activate: q.activate };
    const unit = await t.start(context), groups = t.group ? [...Map.groupBy(doc.lines, (x) => t.group!(x)).values()] : doc.lines.map((x) => [x]);
    for (const lines of groups) {
      await c.query("SAVEPOINT takeover_unit");
      try { await unit(lines); } catch (e) {
        const error = toAppError(e);
        if (error.status >= 500) throw e;
        lines[0]!.problem("", error.code);
      }
      if (lines.some((x) => x.messages.length)) { await c.query("ROLLBACK TO SAVEPOINT takeover_unit"); for (const x of lines) x.ref = undefined; }
      await c.query("RELEASE SAVEPOINT takeover_unit");
    }
    const done = doc.lines.filter((x) => x.ref), column = <T>(pick: (x: (typeof done)[number]) => T) => done.map(pick);
    await c.query(
      `INSERT INTO import_row (tenant_id, run_id, line, label, partner_id, product_id, open_item_id, contract_id, stock_document_id, sales_document_id, task_id, contract_entry_id)
       SELECT $1, $2, * FROM unnest($3::int[], $4::text[], $5::uuid[], $6::uuid[], $7::uuid[], $8::uuid[], $9::uuid[], $10::uuid[], $11::uuid[], $12::uuid[])`,
      [p.tenantId, id, column((x) => x.line), column((x) => x.number), column((x) => x.ref!.partnerId ?? null).map((v, i) => (done[i]!.ref!.productId ? null : v)), column((x) => x.ref!.productId ?? null), column((x) => x.ref!.openItemId ?? null), column((x) => x.ref!.contractId ?? null), column((x) => x.ref!.stockDocumentId ?? null),
        column((x) => x.ref!.salesDocumentId ?? null), column((x) => x.ref!.taskId ?? null), column((x) => x.ref!.contractEntryId ?? null)]);
    const errors = doc.lines.filter((x) => x.messages.length).length;
    const report = {
      id, dryRun: q.dryRun, encoding: doc.encoding, unknownColumns: doc.unknownColumns, total: doc.lines.length, created: doc.lines.length - errors, errors, totals: await t.totals(context),
      rows: doc.lines.map((x) => ({ line: x.line, status: x.messages.length ? "error" as const : "new" as const, number: x.number, name: x.name, messages: x.messages, hints: x.hints })),
    };
    if (q.dryRun || errors) throw new Rollback(report);
    return report;
  }

  for (const t of kinds) {
    app.post(`/api/v1/imports/${URLS[t.kind]}`, {
      bodyLimit: MAX_BYTES, config: { permission: t.permission },
      schema: {
        tags, summary: `${TITLES[t.kind]} aus CSV (text/csv) oder JSON (Liste von Objekten) übernehmen; standardmäßig nur Probelauf. Ein Fehler verwirft alles.`,
        querystring: { type: "object", additionalProperties: false, properties: { dryRun: { type: "string", enum: ["true", "false"] }, fileName: { type: "string", maxLength: 200 }, ...(t.kind === "contracts" ? { activate: { type: "string", enum: ["true", "false"], description: "Verträge gleich aktivieren; sonst bleiben sie Entwurf" } } : {}) } },
      },
    }, async (req, reply) => {
      const p = requirePrincipal(req), lang = pickLang(req.headers["accept-language"]), q = req.query as { dryRun?: string; fileName?: string; activate?: string };
      if (p.partnerId) throw new AppError(403, "FORBIDDEN");
      try { return await db.asPrincipal(p, (c) => run(c, p, lang, t, req.body, { fileName: q.fileName?.trim() || "import", dryRun: q.dryRun !== "false", activate: q.activate === "true" })); } catch (e) {
        if (!(e instanceof Rollback)) throw e;
        const { id: _, ...report } = e.report as Report & { id: string };
        if (report.dryRun) return report;
        return reply.code(422).send({ ...errorBody(new AppError(422, "IMPORT_HAS_ERRORS"), lang), report: { ...report, created: 0 } });
      }
    });
    app.get(`/api/v1/imports/${URLS[t.kind]}/template`, { config: { permission: t.permission }, schema: { tags, summary: "Leere Vorlage mit allen Spalten und einer Beispielzeile" } }, async (_req, reply) =>
      reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="vorlage-${NAMES[t.kind]}.csv"`).send(`\uFEFF${toCsv([t.columns.map(([header]) => header), t.columns.map(([, field]) => t.example[field] ?? "")])}`));
  }

  const visible = (p: Principal) => Object.entries(RIGHTS).filter(([, right]) => p.permissions.has(right)).map(([kind]) => kind);
  app.get("/api/v1/imports", { schema: { tags, summary: "Verlauf aller Importe, neueste zuerst; nur Arten, die man selbst importieren darf" } }, async (req) => {
    const p = requirePrincipal(req);
    if (p.partnerId || !visible(p).length) throw new AppError(403, "FORBIDDEN");
    return db.asPrincipal(p, async (c) => ({ value: (await c.query(`SELECT * FROM (${HISTORY}) h WHERE kind = ANY($1) ORDER BY "createdAt" DESC LIMIT 200`, [visible(p)])).rows }));
  });
  /** Importlauf, den die Person selbst hätte ausführen dürfen */
  const load = async (c: Client, p: Principal, id: string) => {
    const r = p.partnerId ? undefined : (await c.query(`SELECT * FROM (${HISTORY}) h WHERE id = $1 AND kind = ANY($2)`, [id, visible(p)])).rows[0];
    if (!r) throw new AppError(404, "NOT_FOUND");
    return r as { id: string; kind: string; fileName: string; withdrawnAt: Date | null };
  };
  app.get("/api/v1/imports/:id", { schema: { tags, summary: "Herkunft: welche Zeile der Datei welchen Eintrag erzeugt hat", params: idParams } }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => ({
      ...await load(c, p, idOf(req)),
      rows: (await c.query(
        `SELECT x.line, x.label, x.partner_id AS "partnerId", x.product_id AS "productId", x.contract_id AS "contractId", x.ci_id AS "ciId", x.sales_document_id AS "salesDocumentId", s.kind AS "salesKind", x.task_id AS "ticketId", coalesce(b.name, a.name) AS name, coalesce(s.number, t.number, k.number, d.number, i.number, '') AS created, o.open_amount AS open
         FROM import_row x LEFT JOIN business_partner b ON b.id = x.partner_id LEFT JOIN product a ON a.id = x.product_id LEFT JOIN contract k ON k.id = x.contract_id LEFT JOIN stock_document d ON d.id = x.stock_document_id LEFT JOIN configuration_item i ON i.id = x.ci_id
         LEFT JOIN open_item o ON o.id = x.open_item_id LEFT JOIN sales_document s ON s.id = x.sales_document_id LEFT JOIN task t ON t.id = x.task_id WHERE x.run_id = $1 ORDER BY x.line`, [idOf(req)])).rows,
    }));
  });
  app.post("/api/v1/imports/:id/withdraw", {
    schema: { tags, summary: "Übernahme als Ganzes zurücknehmen, solange nichts davon benutzt wurde", params: idParams, body: { type: "object", additionalProperties: false, required: ["reason"], properties: { reason: { type: "string", minLength: 1, maxLength: 500, pattern: "\\S" } } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), reason = (req.body as { reason: string }).reason.trim();
    await db.asPrincipal(p, async (c) => {
      const r = await load(c, p, idOf(req));
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`${p.tenantId}:takeover:${r.kind}`]);
      if ((await load(c, p, r.id)).withdrawnAt) throw new AppError(409, "IMPORT_WITHDRAWN");
      if (!(r.kind in URLS)) throw new AppError(409, "IMPORT_IN_USE");
      requirePermission(p, RIGHTS[r.kind]!);
      if (r.kind === "balances") await reverseBalances(c, p, r.id, today(), reason);
      if (r.kind === "stock") {
        const moves = (await c.query("SELECT m.id, EXISTS (SELECT 1 FROM stock_movement x WHERE x.reverses_id = m.id) AS reversed FROM stock_movement m WHERE m.document_type = 'stock_document' AND m.document_id IN (SELECT stock_document_id FROM import_row WHERE run_id = $1) ORDER BY m.seq DESC", [r.id])).rows;
        const doc = (await c.query("INSERT INTO stock_document (tenant_id, number, kind, reason) VALUES ($1,$2,'reversal',$3) RETURNING id", [p.tenantId, await nextNumber(c, "stock_document"), reason])).rows[0].id as string;
        for (const m of moves) if (!m.reversed) await reverseMovement(c, p, m.id, { type: "stock_document", id: doc }, reason);
      }
      await c.query("INSERT INTO import_withdrawal (tenant_id, run_id, reason) VALUES ($1,$2,$3)", [p.tenantId, r.id, reason]);
    });
    return reply.code(204).send();
  });
}
