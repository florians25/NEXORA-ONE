import type { Client, Principal } from "../../db.ts";
import { expiryStep, type MailLanguage } from "@nexora/domain";
import type { Job, JobContext, JobHandler } from "./jobs.ts";
import { enqueue } from "./jobs.ts";
import { loadSettings } from "./mail.ts";
import { dayText, internalUrl } from "./notices.ts";
import { notify, pick, user, withPermission, type Person } from "./notify.ts";
import { EXPIRING } from "../itsm/jobs.ts";

// Hinweise auf offene Entscheidungen und auf Artikel zur Wiedervorlage, dazu die Sammelmail zu ablaufenden Lizenzen und Geräten

interface Request { permission: string; type: "article" | "order"; number: string; title: string; route: string; partner?: string }
/** Bittet alle mit dem Recht um eine Entscheidung; wer selbst fragt, erhält nichts. */
export const askForDecision = (c: Client, p: Principal, key: string, request: Request) =>
  enqueue(c, p.tenantId, "decision.ask", `decision.ask:${key}`, null, { ...request, key, actor: p.userId });

const KIND: Record<Request["type"], [string, string]> = { article: ["Artikel freigeben", "Approve article"], order: ["Bestellung genehmigen", "Approve order"] };
const LISTED = 50;
const company = async (c: Client) => (await c.query("SELECT name FROM tenant WHERE id = current_tenant()")).rows[0].name as string;
const listed = (lines: string[], language: MailLanguage) =>
  [...lines.slice(0, LISTED), ...(lines.length > LISTED ? [pick([`und ${lines.length - LISTED} weitere`, `and ${lines.length - LISTED} more`], language)] : [])].join("\n");

async function onDecision(c: Client, job: Job, { config }: JobContext) {
  const r = job.payload as unknown as Request & { key: string; actor: string };
  const people = (await withPermission(c, r.permission)).filter((x) => x.userId !== r.actor);
  const actor = (await c.query("SELECT display_name FROM app_user WHERE id = $1", [r.actor])).rows[0]?.display_name as string ?? "System", name = await company(c);
  await notify(c, {
    event: "decision_needed", key: `decision:${r.key}`, tenantId: job.tenant_id, settings: await loadSettings(c), config, people, template: "staff_decision_needed",
    data: { type: r.type, number: r.number, title: r.title, actor, route: r.route, ...(r.partner ? { partner: r.partner } : {}) },
    values: (language) => ({
      "company.name": name, "decision.kind": pick(KIND[r.type], language), "record.number": r.number, "record.title": r.title, "actor.name": actor, "customer.name": r.partner ?? "–", "record.url": internalUrl(config, r.route),
    }),
  });
}

/** Fällige Wiedervorlagen: an die Person, die den Artikel angelegt hat, sonst an alle, die veröffentlichen dürfen. Je Artikel und Datum einmal. */
async function onKnowledgeDue(c: Client, job: Job, { config }: JobContext) {
  const { rows } = await c.query(
    `WITH fresh AS (
       INSERT INTO due_reminder (tenant_id, article_id, due_on) SELECT a.tenant_id, a.id, a.review_due FROM kb_article a JOIN tenant n ON n.id = a.tenant_id
         WHERE a.status <> 'archived' AND a.review_due <= (now() AT TIME ZONE n.time_zone)::date
       ON CONFLICT DO NOTHING RETURNING article_id, due_on)
     SELECT a.id, a.number, v.title, a.created_by, f.due_on::text AS due FROM fresh f JOIN kb_article a ON a.id = f.article_id JOIN kb_version v ON v.article_id = a.id AND v.no = a.latest_no ORDER BY f.due_on, a.number`);
  if (!rows.length) return;
  const writers = await withPermission(c, "knowledge.write"), publishers = await withPermission(c, "knowledge.publish"), groups = new Map<string, { person: Person; items: typeof rows }>();
  for (const a of rows) {
    const [author] = await user(c, a.created_by);
    for (const person of author && writers.some((w) => w.userId === author.userId) ? [author] : publishers) {
      const group = groups.get(person.userId!) ?? { person, items: [] };
      group.items.push(a);
      groups.set(person.userId!, group);
    }
  }
  const settings = await loadSettings(c), name = await company(c);
  for (const { person, items } of groups.values()) {
    const route = items.length === 1 ? `knowledge/edit/${items[0].id}` : "knowledge/editorial?due=true";
    await notify(c, {
      event: "knowledge_due", key: job.key, tenantId: job.tenant_id, settings, config, people: [person], template: "staff_knowledge_due",
      data: { count: items.length, route, ...(items.length === 1 ? { number: items[0].number, title: items[0].title } : {}) },
      values: (language) => ({
        "company.name": name, "article.count": String(items.length), "record.url": internalUrl(config, route),
        "article.list": listed(items.map((a) => `${a.number} ${a.title}: ${dayText(a.due, language)}`), language),
      }),
    });
  }
}

/** Eine Mail je Lauf mit allem, was eine neue Stufe erreicht hat; in der Anwendung steht jeder Eintrag einzeln. */
export async function mailExpiry(c: Client, job: Job, { config }: JobContext, days: number[]) {
  const reached = (await c.query(`${EXPIRING} SELECT * FROM expiring WHERE "daysLeft" <= $1 AND NOT renews ORDER BY "daysLeft", number`, [Math.max(...days)])).rows;
  const fresh: typeof reached = [];
  for (const r of reached) {
    const step = expiryStep(r.daysLeft, days);
    if (step === null) continue;
    const added = await c.query("INSERT INTO due_reminder (tenant_id, ci_id, license_id, due_on, step) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
      [job.tenant_id, r.source === "item" ? r.id : null, r.source === "license" ? r.id : null, r.expiresOn, step]);
    if (added.rowCount) fresh.push(r);
  }
  if (!fresh.length) return;
  const name = await company(c);
  await notify(c, {
    event: "itsm_expiry", key: `expiry-mail:${job.key}`, tenantId: job.tenant_id, settings: await loadSettings(c), config, people: await withPermission(c, "ci.write"), template: "staff_expiry", noApp: true, data: {},
    values: (language) => ({
      "company.name": name, "expiry.count": String(fresh.length), "record.url": internalUrl(config, "expiring"),
      "expiry.list": listed(fresh.map((r) => `${r.number} ${r.name} (${r.partnerName}): ${pick(r.daysLeft < 0 ? ["abgelaufen am", "expired on"] : ["läuft ab am", "expires on"], language)} ${dayText(r.expiresOn, language)}`), language),
    }),
  });
}

export const decisionJobs: Record<string, JobHandler> = { "decision.ask": { tx: onDecision }, "knowledge.due": { tx: onKnowledgeDue } };
