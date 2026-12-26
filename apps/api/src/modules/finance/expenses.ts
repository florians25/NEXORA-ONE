import { add, compare, type Issue } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Client, Database } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { enqueue, type Job } from "../communication/jobs.ts";
import { notifyStaff } from "../repair/maintenance.ts";
import { day as dayType, idOf, idParams, uuid } from "../rest.ts";
import { oneOf, string, today } from "./base.ts";

// Auslagen: Belege, die Mitarbeitende selbst bezahlt haben. Die Erstattung ist eine Aufzeichnung und bucht nichts;
// im Journal entsteht sie wie jeder andere Geldausgang aus dem Kontoumsatz oder der Kasse.

const OPEN = `r.paid_with = 'private' AND r.submitted_by IS NOT NULL AND r.direction = 'out' AND r.state <> 'discarded' AND NOT EXISTS (SELECT 1 FROM expense_refund_item x WHERE x.receipt_id = r.id AND x.active)`;
interface RefundInput { userId: string; paidOn: string; method: string; note?: string; items: { receiptId: string; amount: string }[] }

/** Die Person erfährt, dass ihre Auslagen erstattet sind */
export async function onExpenseRefund(c: Client, job: Job) {
  const f = (await c.query("SELECT user_id, total::text, paid_on::text AS day, method FROM expense_refund WHERE id = $1 AND withdrawn_at IS NULL", [job.payload.id])).rows[0];
  if (f) await notifyStaff(c, job.tenant_id, f.user_id, "", "expense_refund", `expense-refund:${String(job.payload.id)}`, { number: "", title: "", total: f.total, day: f.day, method: f.method, route: "" });
}

export function expenseRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const write = { permission: "finance.write" }, tags = ["finance"], R = "/api/v1/finance/expenses";

  app.get(R, { config: { permission: "finance.read" }, schema: { tags, summary: "Offene Auslagen je Person und die letzten Erstattungen" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const receipts = (await c.query(
      `SELECT r.id, r.number, r.seller, r.receipt_date::text AS "receiptDate", r.amount::text, r.note, r.state = 'booked' AS booked, r.created_at AS "createdAt", r.submitted_by AS "userId", u.display_name AS name
       FROM receipt_list r JOIN app_user u ON u.id = r.submitted_by WHERE ${OPEN} ORDER BY lower(u.display_name), u.id, r.created_at LIMIT 1000`)).rows as { userId: string; name: string; amount: string | null }[];
    const people = [...new Set(receipts.map((r) => r.userId))].map((userId) => {
      const own = receipts.filter((r) => r.userId === userId);
      return { userId, name: own[0]!.name, total: add("0.00", ...own.map((r) => r.amount ?? "0")), unread: own.filter((r) => !r.amount).length, receipts: own };
    });
    const refunds = (await c.query(
      `SELECT f.id, u.display_name AS name, f.paid_on::text AS "paidOn", f.method, f.total::text, f.note, f.withdrawn_at AS "withdrawnAt", f.withdrawn_reason AS "withdrawnReason", f.created_by_name AS "createdBy", f.created_at AS "createdAt",
              (SELECT json_agg(json_build_object('id', r.id, 'number', r.number, 'seller', r.seller, 'amount', x.amount::text) ORDER BY r.number) FROM expense_refund_item x JOIN receipt r ON r.id = x.receipt_id WHERE x.refund_id = f.id) AS receipts
       FROM expense_refund f JOIN app_user u ON u.id = f.user_id ORDER BY f.paid_on DESC, f.created_at DESC LIMIT 200`)).rows;
    return { people, refunds };
  }));

  app.post(R, {
    config: write, schema: { tags, summary: "Auslagen einer Person als erstattet festhalten. Jeder Beleg zählt nur einmal; bei gebuchten Belegen höchstens der gebuchte Betrag", body: {
      type: "object", additionalProperties: false, required: ["userId", "paidOn", "method", "items"], properties: { userId: uuid, paidOn: dayType, method: oneOf(["transfer", "cash", "payroll"]), note: string(500),
        items: { type: "array", minItems: 1, maxItems: 200, items: { type: "object", additionalProperties: false, required: ["receiptId", "amount"], properties: { receiptId: uuid, amount: { type: "string", pattern: "^\\d{1,10}(\\.\\d{1,2})?$" } } } },
    } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as RefundInput;
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const ids = b.items.map((i) => i.receiptId), issues: Issue[] = [];
      if (b.paidOn > today()) issues.push({ field: "paidOn", code: "INVALID_VALUE" });
      if (new Set(ids).size !== ids.length) throw new AppError(409, "EXPENSE_TAKEN");
      // Gleiche Reihenfolge der Sperren, damit zwei Erstattungen nicht aufeinander warten
      await c.query("SELECT 1 FROM receipt WHERE id = ANY($1) ORDER BY id FOR UPDATE", [ids]);
      const open = new Map((await c.query(`SELECT r.id, r.amount::text, r.state = 'booked' AS booked FROM receipt_list r WHERE r.id = ANY($1) AND r.submitted_by = $2 AND ${OPEN}`, [ids, b.userId])).rows.map((r) => [r.id as string, r as { amount: string | null; booked: boolean }]));
      if (open.size !== ids.length) throw new AppError(409, "EXPENSE_TAKEN");
      for (const [i, x] of b.items.entries()) {
        const r = open.get(x.receiptId)!;
        if (compare(x.amount, "0") <= 0 || (r.booked && compare(x.amount, r.amount!) > 0)) issues.push({ field: `items/${i}/amount`, code: "INVALID_VALUE" });
      }
      if (issues.length) throw validationError(issues);
      const total = add("0.00", ...b.items.map((i) => i.amount));
      const id = (await c.query("INSERT INTO expense_refund (tenant_id, user_id, paid_on, method, total, note) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [p.tenantId, b.userId, b.paidOn, b.method, total, b.note?.trim() ?? ""])).rows[0].id as string;
      for (const i of b.items) await c.query("INSERT INTO expense_refund_item (tenant_id, refund_id, receipt_id, amount) VALUES ($1,$2,$3,$4)", [p.tenantId, id, i.receiptId, i.amount]);
      // Hinweise an andere darf nur das System anlegen
      await enqueue(c, p.tenantId, "finance.expense_refund", `expense-refund:${id}`, null, { id });
      return { id, total };
    }));
  });

  app.post(`${R}/:id/withdraw`, { config: write, schema: { tags, summary: "Falsch erfasste Erstattung mit Begründung zurücknehmen; ihre Belege sind wieder offen", params: idParams, body: { type: "object", additionalProperties: false, required: ["reason"], properties: { reason: { type: "string", minLength: 3, maxLength: 1000, pattern: "\\S" } } } } }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      const f = (await c.query("SELECT withdrawn_at FROM expense_refund WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!f) throw new AppError(404, "NOT_FOUND");
      if (f.withdrawn_at) throw new AppError(409, "STATE_INVALID");
      await c.query("UPDATE expense_refund SET withdrawn_at = now(), withdrawn_reason = $2 WHERE id = $1", [idOf(req), (req.body as { reason: string }).reason.trim()]);
    });
    return reply.code(204).send();
  });
}
