import { nextStep, permissionFor, placeholders, validateDefinition, walk, WF_CATALOG, type Expr, type WfDefinition, type WfIssue, type WfStep } from "@nexora/domain";
import type { Config } from "../../config.ts";
import type { Client, Principal } from "../../db.ts";
import { AppError, message, toAppError, type Lang } from "../../errors.ts";
import type { ODataService } from "../../odata/service.ts";
import { effectiveMode, loadSettings } from "../communication/mail.ts";
import { runAction, StepError } from "./actions.ts";
import { matches } from "./engine.ts";
import { clock, fieldsOf, loadRecord } from "./records.ts";

const leaves = (expr: Expr | null | undefined): string[] => (!expr ? [] : "all" in expr ? expr.all.flatMap(leaves) : "any" in expr ? expr.any.flatMap(leaves) : [expr.field]);
const refs = (expr: Expr | null | undefined): { field: string; ids: string[] }[] => (!expr ? [] : "all" in expr ? expr.all.flatMap(refs) : "any" in expr ? expr.any.flatMap(refs) : [{ field: expr.field, ids: Array.isArray(expr.value) ? expr.value : [] }]);

/** Vollständige Prüfung vor dem Veröffentlichen: Aufbau, dann Verweise, Rechte und Empfänger im Bestand. */
export async function checkDefinition(c: Client, p: Principal, config: Config, d: WfDefinition): Promise<WfIssue[]> {
  if (!Object.hasOwn(WF_CATALOG, d.object)) return validateDefinition(d);
  const { all, custom } = await fieldsOf(c, d.object), issues = validateDefinition(d, custom), fields = new Map(all.map((f) => [f.key, f]));
  const add = (step: string, field: string, code: string, detail?: string, level: WfIssue["level"] = "error") => issues.push({ step, field, code, level, ...(detail ? { detail } : {}) });
  if (!p.permissions.has(WF_CATALOG[d.object].read)) add("trigger", "object", "WF_PERMISSION", WF_CATALOG[d.object].read);
  const known = (step: string, field: string, keys: string[]) => { for (const key of keys) { const need = fields.get(key)?.permission; if (need && !p.permissions.has(need)) add(step, field, "WF_PERMISSION", key); } };
  known("condition", "condition", leaves(d.condition));
  const exists = async (sql: string, id: unknown) => !id || !/^[0-9a-f-]{36}$/i.test(String(id)) || Boolean((await c.query(sql, [id])).rowCount);
  const TABLES = {
    user: "SELECT 1 FROM membership WHERE user_id = $1 AND active AND partner_id IS NULL", queue: "SELECT 1 FROM ticket_queue WHERE id = $1 AND active", category: "SELECT 1 FROM ticket_category WHERE id = $1 AND active", tag: "SELECT 1 FROM ticket_tag WHERE id = $1 AND active",
    partner: "SELECT 1 FROM business_partner WHERE id = $1", endpoint: "SELECT 1 FROM workflow_endpoint WHERE id = $1 AND active", policy: "SELECT 1 FROM approval_policy WHERE id = $1 AND active AND binding = 'workflow'",
    role: "SELECT 1 FROM membership_role x JOIN membership m ON m.id = x.membership_id WHERE x.role_id = $1 AND m.active AND m.partner_id IS NULL",
  };
  const conditions = async (step: string, field: string, expr: Expr | null | undefined) => {
    for (const r of refs(expr)) { const kind = fields.get(r.field)?.ref; if (kind) for (const id of r.ids) if (!(await exists(TABLES[kind], id))) add(step, field, "WF_REFERENCE", r.field); }
  };
  await conditions("condition", "condition", d.condition);
  let mail = false;
  for (const { step } of walk(d.steps)) {
    const need = permissionFor(step.kind, d.object);
    if (need && !p.permissions.has(need)) add(step.id, "kind", "WF_PERMISSION", need);
    known(step.id, "when", leaves(step.when)); await conditions(step.id, "when", step.when);
    for (const key of ["title", "text", "subject", "description"]) if (typeof step.config[key] === "string") known(step.id, key, placeholders(step.config[key]));
    if (Array.isArray(step.config.fields)) known(step.id, "fields", step.config.fields.map(String));
    for (const [key, kind] of [["userId", "user"], ["queueId", "queue"], ["categoryId", "category"], ["tagId", "tag"], ["endpointId", "endpoint"], ["policyId", "policy"]] as const)
      if (!(await exists(TABLES[kind], step.config[key]))) add(step.id, key, "WF_REFERENCE");
    for (const r of Array.isArray(step.config.recipients) ? step.config.recipients as { type: string; id?: string }[] : [])
      if ((r?.type === "user" || r?.type === "role") && !(await exists(TABLES[r.type], r.id))) add(step.id, "recipients", "WF_NO_RECIPIENT");
    if (step.kind === "email") mail = true;
    if (step.kind === "notify" || step.kind === "email") {
      const list = (step.config.recipients ?? []) as { type: string }[];
      // Nur Empfänger, die am Datensatz fehlen können
      if (step.config.audience !== "customer" && list.length && list.every((r) => ["assignee", "manager", "creator", "queue"].includes(r?.type))) add(step.id, "recipients", "WF_RECIPIENT_MAY_BE_EMPTY", undefined, "warning");
    }
  }
  if (mail && effectiveMode(await loadSettings(c), config) !== "live") add("trigger", "email", "WF_MAIL_OFF", undefined, "warning");
  return issues;
}

export interface SimulatedStep { stepId: string; kind: string; name: string; result: string; detail: Record<string, unknown> }
/** Testlauf am echten Datensatz mit den eigenen Rechten. Die Transaktion ist schreibgeschützt, eine Wirkung also ausgeschlossen. */
export async function simulate(c: Client, p: Principal, config: Config, service: ODataService, d: WfDefinition, name: string, recordId: string, answers: Record<string, boolean>, lang: Lang) {
  await c.query("SET TRANSACTION READ ONLY");
  const { all: fields } = await fieldsOf(c, d.object), record = await loadRecord(c, d.object, recordId, p.permissions, lang === "en" ? 1 : 0);
  if (!record) throw new AppError(404, "NOT_FOUND");
  const { now, today } = await clock(c), steps: SimulatedStep[] = [];
  const push = (step: Pick<WfStep, "id" | "kind" | "name">, result: string, detail: Record<string, unknown> = {}) => steps.push({ stepId: step.id, kind: step.kind, name: step.name ?? "", result, detail });
  const values = (expr: Expr | null | undefined) => Object.fromEntries([...new Set(leaves(expr))].filter((k) => k in record.values).map((k) => [k, record.labels[k] ?? ""]));
  const applies = matches(d.condition, record, fields, now, today);
  steps.push({ stepId: "condition", kind: "condition", name: "", result: applies ? "yes" : "no", detail: { values: values(d.condition) } });
  let outcome = "completed";
  if (!applies) outcome = "not_started";
  else for (let step = nextStep(d.steps, null); step;) {
    const current: WfStep = step;
    if (current.kind === "end") { push(current, "done"); break; }
    if (current.kind === "branch") {
      const yes = matches(current.when ?? null, record, fields, now, today);
      push(current, yes ? "yes" : "no", { values: values(current.when) });
      step = nextStep(d.steps, current.id, yes);
      continue;
    }
    try {
      const x = await runAction({ c, config, service, tenantId: p.tenantId, permissions: p.permissions, object: d.object, record, fields, workflowName: name, runId: "", seq: 0, requesterId: p.userId, previewOnly: true }, current);
      const decided = x.wait === "approval" ? answers[current.id] ?? true : undefined;
      push(current, decided === undefined ? (x.state === "wait" ? "waiting" : "done") : decided ? "approved" : "rejected", { ...x.detail, ...(x.until ? { until: x.until.toISOString() } : {}) });
      step = nextStep(d.steps, current.id, decided);
    } catch (e) {
      const reason = e instanceof StepError ? e.message : (() => { const error = toAppError(e); if (error.status >= 500) throw e; return message(error.code, lang); })();
      push(current, "failed", { error: reason });
      outcome = "failed";
      break;
    }
  }
  const visited = new Set(steps.map((s) => s.stepId));
  return { record: { id: record.id, number: record.number, title: record.title }, outcome, steps, skipped: [...walk(d.steps)].filter(({ step }) => !visited.has(step.id)).map(({ step }) => step.id) };
}
