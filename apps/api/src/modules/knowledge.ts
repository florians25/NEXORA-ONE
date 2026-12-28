import type { FastifyInstance } from "fastify";
import { diffLines, escapeHtml, renderMarkdown, type Issue } from "@nexora/domain";
import { audit, type Client, type Database, type Principal } from "../db.ts";
import { AppError, assertValid } from "../errors.ts";
import { requirePrincipal } from "./auth.ts";
import { nextNumber } from "./fields.ts";
import type { StorageConfig } from "../config.ts";
import { askForDecision } from "./communication/decisions.ts";
import type { Stores } from "./communication/storage.ts";
import { draftFiles, dropUnused, knowledgeFileRoutes, lookup, publishedFiles } from "./knowledge-files.ts";

const uuid = { type: "string", format: "uuid" } as const;
export const idParams = { type: "object", required: ["id"], properties: { id: uuid } } as const;
export const assertVersion = (ifMatch: string | undefined, version: number) => {
  if (!ifMatch) throw new AppError(428, "PRECONDITION_REQUIRED");
  if (ifMatch !== "*" && ifMatch !== `W/"${version}"`) throw new AppError(412, "CONFLICT_VERSION");
};
export const assertMay = (p: Principal, permission: string) => { if (!p.permissions.has(permission)) throw new AppError(403, "FORBIDDEN"); };
export const found = <T>(row: T | undefined): T => { if (!row) throw new AppError(404, "NOT_FOUND"); return row; };

export interface ArticleInput {
  title: string; summary?: string; body?: string; tags?: string[]; note?: string;
  categoryId?: string | null; visibility?: "internal" | "customers" | "selected"; partnerIds?: string[]; reviewDue?: string | null; faq?: boolean;
}
const articleBody = {
  type: "object", additionalProperties: false, required: ["title"],
  properties: {
    title: { type: "string", maxLength: 200 }, summary: { type: "string", maxLength: 500 }, body: { type: "string", maxLength: 50_000 },
    tags: { type: "array", maxItems: 15, items: { type: "string", maxLength: 40 } }, note: { type: "string", maxLength: 500 },
    categoryId: { type: ["string", "null"], format: "uuid" }, visibility: { type: "string", enum: ["internal", "customers", "selected"] },
    partnerIds: { type: "array", maxItems: 500, uniqueItems: true, items: uuid }, reviewDue: { type: ["string", "null"], format: "date" },
    faq: { type: "boolean", description: "unter den häufigen Fragen zeigen" },
  },
} as const;

const clean = (input: ArticleInput) => {
  const title = input.title.trim();
  assertValid(title ? [] : [{ field: "title", code: "REQUIRED" }]);
  const tags = [...new Set((input.tags ?? []).map((t) => t.trim()).filter(Boolean))];
  return { title, summary: (input.summary ?? "").trim(), body: (input.body ?? "").replace(/\r\n?/g, "\n"), tags, note: (input.note ?? "").trim() };
};

async function setAudience(c: Client, p: Principal, articleId: string, partnerIds: string[]) {
  await c.query("DELETE FROM kb_audience WHERE article_id = $1 AND NOT partner_id = ANY($2::uuid[])", [articleId, partnerIds]);
  await c.query(
    `INSERT INTO kb_audience (tenant_id, article_id, partner_id) SELECT $1, $2, id FROM unnest($3::uuid[]) id ON CONFLICT (tenant_id, article_id, partner_id) DO NOTHING`,
    [p.tenantId, articleId, partnerIds]);
}

async function addVersion(c: Client, p: Principal, articleId: string, no: number, v: ReturnType<typeof clean>) {
  await c.query("INSERT INTO kb_version (tenant_id, article_id, no, title, summary, body, tags, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
    [p.tenantId, articleId, no, v.title, v.summary, v.body, v.tags, v.note]);
}

export async function createArticle(c: Client, p: Principal, input: ArticleInput): Promise<string> {
  const v = clean(input);
  const number = await nextNumber(c, "kb");
  const { rows } = await c.query("INSERT INTO kb_article (tenant_id, number, category_id, visibility, review_due, faq) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
    [p.tenantId, number, input.categoryId ?? null, input.visibility ?? "internal", input.reviewDue ?? null, input.faq ?? false]);
  const id: string = rows[0].id;
  await addVersion(c, p, id, 1, v);
  await setAudience(c, p, id, input.partnerIds ?? []);
  return id;
}

export type ArticleAction = "submit" | "publish" | "reject" | "archive" | "reactivate";
const ACTIONS: Record<ArticleAction, { from: string[]; to: string; permission: string }> = {
  submit: { from: ["draft"], to: "review", permission: "knowledge.write" },
  publish: { from: ["review"], to: "published", permission: "knowledge.publish" },
  reject: { from: ["review"], to: "draft", permission: "knowledge.publish" },
  archive: { from: ["draft", "review", "published"], to: "archived", permission: "knowledge.publish" },
  reactivate: { from: ["archived"], to: "draft", permission: "knowledge.publish" },
};
export const allowedArticleActions = (p: Principal, status: string) =>
  (Object.keys(ACTIONS) as ArticleAction[]).filter((a) => ACTIONS[a].from.includes(status) && p.permissions.has(ACTIONS[a].permission));

/** Einzige Stelle, an der sich der Status ändert und eine Fassung für Leser entsteht oder verschwindet. */
export async function changeArticle(c: Client, p: Principal, id: string, action: ArticleAction, note = "") {
  const a = found((await c.query("SELECT * FROM kb_article WHERE id = $1 FOR UPDATE", [id])).rows[0]);
  const rule = ACTIONS[action];
  assertMay(p, rule.permission);
  if (!rule.from.includes(a.status)) throw new AppError(409, "STATE_INVALID");
  if (action === "reject") assertValid(note.trim() ? [] : [{ field: "note", code: "REQUIRED" }]);
  await c.query(
    `UPDATE kb_article SET status = $2, review_note = $3, published_no = CASE WHEN $4 = 'publish' THEN latest_no WHEN $4 = 'archive' THEN NULL ELSE published_no END,
            review_due = CASE WHEN $4 = 'publish' AND (review_due IS NULL OR review_due <= (now() AT TIME ZONE 'Europe/Berlin')::date) THEN (now() AT TIME ZONE 'Europe/Berlin')::date + 365 ELSE review_due END
     WHERE id = $1`, [id, rule.to, action === "reject" ? note.trim() : "", action]);
  if (action === "submit") {
    const v = (await c.query("SELECT title FROM kb_version WHERE article_id = $1 AND no = $2", [id, a.latest_no])).rows[0];
    await askForDecision(c, p, `article:${id}:${a.version}`, { permission: "knowledge.publish", type: "article", number: a.number, title: v.title, route: `knowledge/edit/${id}` });
  }
  if (action === "archive") await c.query("DELETE FROM kb_publication WHERE id = $1", [id]);
  if (action === "publish")
    await c.query(
      `INSERT INTO kb_publication (id, tenant_id, number, category_id, visibility, version_no, title, summary, body, tags, file_ids, faq)
       SELECT a.id, a.tenant_id, a.number, a.category_id, a.visibility, v.no, v.title, v.summary, v.body, v.tags, ARRAY(SELECT f.id FROM kb_file f WHERE f.article_id = a.id AND f.removed_at IS NULL), a.faq
       FROM kb_article a JOIN kb_version v ON v.article_id = a.id AND v.no = a.latest_no WHERE a.id = $1
       ON CONFLICT (id) DO UPDATE SET category_id = excluded.category_id, visibility = excluded.visibility, version_no = excluded.version_no,
         title = excluded.title, summary = excluded.summary, body = excluded.body, tags = excluded.tags, file_ids = excluded.file_ids, faq = excluded.faq, published_at = now()`, [id]);
  if (action === "publish" || action === "archive") await dropUnused(c, p.tenantId, id);
}

/** Speichert eine neue Version. Die veröffentlichte Fassung bleibt, bis die neue freigegeben ist. */
async function saveArticle(c: Client, p: Principal, id: string, input: ArticleInput, ifMatch: string | undefined) {
  const a = found((await c.query("SELECT *, review_due::text AS due FROM kb_article WHERE id = $1 FOR UPDATE", [id])).rows[0]);
  assertVersion(ifMatch, a.version);
  if (a.status === "archived") throw new AppError(409, "STATE_INVALID");
  const v = clean(input);
  const current = (await c.query("SELECT title, summary, body, tags FROM kb_version WHERE article_id = $1 AND no = $2", [id, a.latest_no])).rows[0];
  const changed = JSON.stringify([v.title, v.summary, v.body, v.tags]) !== JSON.stringify([current.title, current.summary, current.body, current.tags]);
  const categoryId = input.categoryId === undefined ? a.category_id : input.categoryId;
  const visibility = input.visibility ?? a.visibility;
  const faq = input.faq ?? (a.faq as boolean);
  const before = (await c.query("SELECT partner_id FROM kb_audience WHERE article_id = $1 ORDER BY 1", [id])).rows.map((r) => r.partner_id as string);
  const partnerIds = input.partnerIds ? [...input.partnerIds].sort() : before;
  const exposure = visibility !== a.visibility || (visibility === "selected" && partnerIds.join() !== before.join());
  // Wer sieht, was schon veröffentlicht ist, entscheidet nur, wer veröffentlichen darf
  if (a.published_no !== null && exposure) assertMay(p, "knowledge.publish");
  if (changed) await addVersion(c, p, id, a.latest_no + 1, v);
  await c.query(
    `UPDATE kb_article SET category_id = $2, visibility = $3, review_due = $4, latest_no = $5, status = $6, faq = $7 WHERE id = $1`,
    [id, categoryId, visibility, input.reviewDue === undefined ? a.due : input.reviewDue, a.latest_no + (changed ? 1 : 0), changed ? "draft" : a.status, faq]);
  await setAudience(c, p, id, partnerIds);
  await c.query("UPDATE kb_publication SET category_id = $2, visibility = $3, faq = $4 WHERE id = $1 AND (category_id, visibility, faq) IS DISTINCT FROM ($2::uuid, $3, $4)", [id, categoryId, visibility, faq]);
}

/** Markiert Treffer mit <strong>, alles andere ist maskiert. */
const marked = (headline: string) => escapeHtml(headline).replaceAll("\u0001", "<strong>").replaceAll("\u0002", "</strong>");
const HEADLINE = "StartSel=\u0001, StopSel=\u0002, MaxFragments=2, MaxWords=22, MinWords=8, FragmentDelimiter=\" … \"";

/** Suchwörter, die auch mitten im Wort zählen: „drucker“ findet „Netzwerkdrucker“. Anführungszeichen, Ausschluss und „or“ gelten nur für die Volltextsuche. */
export const wordParts = (term: string): string[] => (/"|(^|\s)-|\sor\s/i.test(term) ? [] : term.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3).slice(0, 8));
/** Textstelle um den ersten Treffer, wenn die Volltextsuche selbst keine liefert */
function excerpt(text: string, words: string[]): string {
  const plain = text.replace(/\s+/g, " "), at = Math.max(0, Math.min(...words.map((w) => { const n = plain.toLowerCase().indexOf(w); return n < 0 ? Infinity : n; })));
  if (!Number.isFinite(at)) return plain.slice(0, 180);
  const from = at < 80 ? 0 : plain.indexOf(" ", at - 80) + 1, part = plain.slice(from > at ? at : from, at + 140);
  return `${from ? "… " : ""}${part.replace(new RegExp(`(${words.join("|")})`, "giu"), "\u0001$1\u0002")}${at + 140 < plain.length ? " …" : ""}`;
}

/** Suche über veröffentlichte Fassungen. Row Level Security begrenzt Externe, auch bei Zählungen. */
export async function searchArticles(c: Client, q: string, filter: { category?: string; tag?: string } = {}, anyWord = false, limit = 50) {
  const term = q.trim();
  const query = anyWord ? "replace(plainto_tsquery('german', $1)::text, '&', '|')::tsquery" : "websearch_to_tsquery('german', $1)";
  const words = anyWord ? [] : wordParts(term), patterns = words.map((w) => `%${w}%`);
  const text = "lower(p.title || ' ' || kb_tags_text(p.tags) || ' ' || p.summary || ' ' || p.body)";
  const prefix = term.length >= 3 && !anyWord ? `%${term.toLowerCase().replace(/[\\%_]/g, "\\$&")}%` : null;
  const { rows } = await c.query(
    `SELECT p.id, p.number, p.title, p.summary, p.tags, p.visibility, p.category_id AS "categoryId", k.name AS category, p.published_at AS "publishedAt",
            CASE WHEN $1 <> '' AND NOT p.search @@ ${query} THEN p.title || ' – ' || p.summary || ' ' || p.body END AS plain,
            CASE WHEN $1 = '' THEN '' ELSE ts_headline('german', p.title || ' – ' || p.summary || ' ' || p.body, ${query}, $5) END AS headline
     FROM kb_publication p LEFT JOIN kb_category k ON k.id = p.category_id
     WHERE ($1 = '' OR p.search @@ ${query} OR lower(p.title) LIKE $4 OR (cardinality($6::text[]) > 0 AND ${text} LIKE ALL ($6::text[])))
       AND ($2::uuid IS NULL OR p.category_id = $2) AND ($3::text IS NULL OR $3 = ANY(p.tags))
     ORDER BY CASE WHEN $1 = '' THEN 0 ELSE ts_rank_cd(p.search, ${query}) + CASE WHEN lower(p.title) LIKE $4 THEN 1 ELSE 0 END END DESC, lower(p.title), p.id
     LIMIT ${limit}`, [term, filter.category ?? null, filter.tag ?? null, prefix, HEADLINE, patterns]);
  return rows.map(({ headline, plain, ...row }) => ({ ...row, headline: marked(plain && words.length ? excerpt(plain, words) : headline) }));
}

export async function knowledgePlugin(app: FastifyInstance, { db, stores, storage }: { db: Database; stores: Stores; storage: StorageConfig }) {
  knowledgeFileRoutes(app, { db, stores, storage });
  const base = "/api/v1/knowledge";
  const read = { permission: "knowledge.read" }, write = { permission: "knowledge.write" };
  const tags = ["knowledge"];
  const run = <T>(req: Parameters<typeof requirePrincipal>[0], fn: (c: Client, p: Principal) => Promise<T>) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, (c) => fn(c, p));
  };
  const param = (req: { params: unknown }) => (req.params as { id: string }).id;

  app.get(`${base}/home`, { config: read, schema: { tags, summary: "Startseite: Kategorien, neue und hilfreiche Artikel" } }, (req) => run(req, async (c, p) => {
    const categories = (await c.query(
      `SELECT k.id, k.name, k.description, count(p.id)::int AS count FROM kb_category k LEFT JOIN kb_publication p ON p.category_id = k.id
       WHERE k.active GROUP BY k.id ORDER BY lower(k.name)`)).rows;
    const list = `SELECT p.id, p.number, p.title, p.summary, p.published_at AS "publishedAt" FROM kb_publication p`;
    const recent = (await c.query(`${list} ORDER BY p.published_at DESC LIMIT 6`)).rows;
    const helpful = p.partnerId ? [] : (await c.query(
      `${list} JOIN kb_feedback f ON f.article_id = p.id AND f.helpful GROUP BY p.id ORDER BY count(*) DESC, lower(p.title) LIMIT 6`)).rows;
    const total = (await c.query("SELECT count(*)::int AS n FROM kb_publication")).rows[0].n;
    const editorial = p.permissions.has("knowledge.write") ? (await c.query(
      `SELECT count(*) FILTER (WHERE status = 'draft')::int AS draft, count(*) FILTER (WHERE status = 'review')::int AS review,
              count(*) FILTER (WHERE status <> 'archived' AND review_due <= (now() AT TIME ZONE 'Europe/Berlin')::date)::int AS due FROM kb_article`)).rows[0] : null;
    return { categories, recent, helpful, total, editorial };
  }));

  app.get(`${base}/search`, {
    config: read, schema: { tags, summary: "Deutsche Volltextsuche mit Rangfolge und Hervorhebung", querystring: {
      type: "object", additionalProperties: false, properties: { q: { type: "string", maxLength: 200 }, category: uuid, tag: { type: "string", maxLength: 40 } } } },
  }, (req) => run(req, async (c) => {
    const q = req.query as { q?: string; category?: string; tag?: string };
    return { value: await searchArticles(c, q.q ?? "", q) };
  }));

  app.get(`${base}/suggest`, {
    config: read, schema: { tags, summary: "Vorschläge zu einem Ticketbetreff", querystring: { type: "object", required: ["q"], properties: { q: { type: "string", maxLength: 200 } } } },
  }, (req) => run(req, async (c) => {
    const { q } = req.query as { q: string };
    return { value: q.trim().length < 4 ? [] : (await searchArticles(c, q, {}, true, 4)).map(({ id, title, summary }) => ({ id, title, summary })) };
  }));

  app.get(`${base}/articles/:id`, { config: read, schema: { tags, summary: "Veröffentlichte Fassung lesen", params: idParams } }, (req) => run(req, async (c, p) => {
    const a = found((await c.query(
      `SELECT p.id, p.number, p.title, p.summary, p.body, p.tags, p.visibility, p.version_no AS "versionNo", p.published_at AS "publishedAt",
              p.category_id AS "categoryId", k.name AS category FROM kb_publication p LEFT JOIN kb_category k ON k.id = p.category_id WHERE p.id = $1`, [param(req)])).rows[0]);
    const { body, ...article } = a;
    const feedback = (await c.query("SELECT helpful, comment FROM kb_feedback WHERE article_id = $1 AND user_id = current_actor()", [a.id])).rows[0] ?? null;
    const votes = p.partnerId ? null : (await c.query(
      "SELECT count(*) FILTER (WHERE helpful)::int AS yes, count(*) FILTER (WHERE NOT helpful)::int AS no FROM kb_feedback WHERE article_id = $1", [a.id])).rows[0];
    const related = (await c.query(
      `SELECT id, title FROM kb_publication WHERE id <> $1 AND (category_id = $2 OR tags && $3::text[]) ORDER BY (tags && $3::text[]) DESC, published_at DESC LIMIT 5`,
      [a.id, a.categoryId, a.tags])).rows;
    const tickets = p.permissions.has("ticket.read") ? (await c.query(
      `SELECT t.id, t.number, t.title, t.status FROM task_article l JOIN task t ON t.id = l.task_id WHERE l.article_id = $1 ORDER BY l.created_at DESC LIMIT 20`, [a.id])).rows : [];
    const files = await publishedFiles(c, a.id), used = new Set<string>(), find = lookup(files);
    const content = renderMarkdown(body, (name) => { const url = find(name); if (url) used.add(url); return url; });
    // Was im Text steht, wird darunter nicht noch einmal aufgeführt
    return { ...article, ...content, files: files.filter((f) => !used.has(f.url)), feedback, votes, related, tickets };
  }));

  app.post(`${base}/articles/:id/feedback`, {
    config: read, schema: { tags, summary: "Rückmeldung hilfreich / nicht hilfreich", params: idParams,
      body: { type: "object", additionalProperties: false, required: ["helpful"], properties: { helpful: { type: "boolean" }, comment: { type: "string", maxLength: 1000 } } } },
  }, async (req, reply) => {
    const b = req.body as { helpful: boolean; comment?: string };
    await run(req, async (c, p) => {
      found((await c.query("SELECT 1 FROM kb_publication WHERE id = $1", [param(req)])).rows[0]);
      await c.query(
        `INSERT INTO kb_feedback (tenant_id, article_id, partner_id, user_id, helpful, comment) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (tenant_id, article_id, user_id) DO UPDATE SET helpful = excluded.helpful, comment = excluded.comment`,
        [p.tenantId, param(req), p.partnerId, p.userId, b.helpful, (b.comment ?? "").trim()]);
    });
    return reply.code(204).send();
  });

  app.get(`${base}/faq`, { config: read, schema: { tags, summary: "Häufige Fragen, nach Kategorie geordnet; die Antwort steht im Artikel" } }, (req) => run(req, async (c) => ({
    value: (await c.query(
      `SELECT p.id, p.title, p.summary, k.name AS category FROM kb_publication p LEFT JOIN kb_category k ON k.id = p.category_id
       WHERE p.faq ORDER BY lower(k.name) NULLS LAST, lower(p.title), p.id LIMIT 200`)).rows,
  })));

  // ── Redaktion: nur intern; Externe haben das Recht nicht und die Datenbank zeigt ihnen nichts ──
  app.post(`${base}/preview`, {
    config: write, schema: { tags, summary: "Markdown sicher darstellen, mit den Bildern des Artikels", body: { type: "object", required: ["body"], additionalProperties: false, properties: { body: { type: "string", maxLength: 50_000 }, articleId: uuid } } },
  }, (req) => run(req, async (c) => {
    const b = req.body as { body: string; articleId?: string };
    return renderMarkdown(b.body, b.articleId ? lookup(await draftFiles(c, b.articleId)) : undefined);
  }));

  app.get(`${base}/editorial`, {
    config: write, schema: { tags, summary: "Redaktionsliste", querystring: { type: "object", additionalProperties: false,
      properties: { q: { type: "string", maxLength: 100 }, status: { type: "string", enum: ["draft", "review", "published", "archived"] }, category: uuid, due: { type: "string", enum: ["true"] } } } },
  }, (req) => run(req, async (c) => {
    const q = req.query as { q?: string; status?: string; category?: string; due?: string };
    const { rows } = await c.query(
      `SELECT a.id, a.number, v.title, a.status, a.visibility, k.name AS category, a.latest_no AS "latestNo", a.published_no AS "publishedNo",
              a.review_due::text AS "reviewDue", a.review_due <= (now() AT TIME ZONE 'Europe/Berlin')::date AND a.status <> 'archived' AS due, a.updated_at AS "updatedAt", a.version, v.author_name AS "authorName",
              (SELECT count(*)::int FROM kb_feedback f WHERE f.article_id = a.id AND f.helpful) AS yes,
              (SELECT count(*)::int FROM kb_feedback f WHERE f.article_id = a.id AND NOT f.helpful) AS no
       FROM kb_article a JOIN kb_version v ON v.article_id = a.id AND v.no = a.latest_no LEFT JOIN kb_category k ON k.id = a.category_id
       WHERE ($1::text IS NULL OR a.status = $1) AND ($2::uuid IS NULL OR a.category_id = $2)
         AND ($3::text IS NULL OR lower(v.title) LIKE $3 OR lower(a.number) LIKE $3 OR lower(kb_tags_text(v.tags)) LIKE $3)
         AND ($4::boolean IS NOT TRUE OR (a.review_due <= (now() AT TIME ZONE 'Europe/Berlin')::date AND a.status <> 'archived'))
       ORDER BY a.updated_at DESC, a.id LIMIT 500`,
      [q.status ?? null, q.category ?? null, q.q?.trim() ? `%${q.q.trim().toLowerCase().replace(/[\\%_]/g, "\\$&")}%` : null, q.due === "true"]);
    return { value: rows };
  }));

  app.get(`${base}/editorial/:id`, { config: write, schema: { tags, summary: "Arbeitsfassung mit Versionen", params: idParams } }, async (req, reply) => {
    const data = await run(req, async (c, p) => {
      const a = found((await c.query(
        `SELECT a.id, a.number, a.status, a.visibility, a.category_id AS "categoryId", a.review_due::text AS "reviewDue", a.review_note AS "reviewNote", a.faq,
                a.latest_no AS "latestNo", a.published_no AS "publishedNo", a.version, v.title, v.summary, v.body, v.tags
         FROM kb_article a JOIN kb_version v ON v.article_id = a.id AND v.no = a.latest_no WHERE a.id = $1`, [param(req)])).rows[0]);
      const partners = (await c.query("SELECT b.id, b.name FROM kb_audience x JOIN business_partner b ON b.id = x.partner_id WHERE x.article_id = $1 ORDER BY lower(b.name)", [a.id])).rows;
      const versions = (await c.query(`SELECT no, title, note, author_name AS "authorName", created_at AS "createdAt" FROM kb_version WHERE article_id = $1 ORDER BY no DESC`, [a.id])).rows;
      const feedback = (await c.query(`SELECT helpful, comment, updated_at AS "at" FROM kb_feedback WHERE article_id = $1 ORDER BY updated_at DESC LIMIT 50`, [a.id])).rows;
      const tickets = p.permissions.has("ticket.read") ? (await c.query(
        "SELECT t.id, t.number, t.title, t.status FROM task_article l JOIN task t ON t.id = l.task_id WHERE l.article_id = $1 ORDER BY l.created_at DESC LIMIT 50", [a.id])).rows : [];
      return { ...a, partners, versions, feedback, tickets, files: await draftFiles(c, a.id), actions: allowedArticleActions(p, a.status) };
    });
    reply.header("etag", `W/"${data.version}"`);
    return data;
  });

  app.post(`${base}/editorial`, { config: write, schema: { tags, summary: "Artikel anlegen (Entwurf)", body: articleBody } }, async (req, reply) =>
    reply.code(201).send({ id: await run(req, (c, p) => createArticle(c, p, req.body as ArticleInput)) }));

  app.put(`${base}/editorial/:id`, { config: write, schema: { tags, summary: "Neue Version speichern; verlangt If-Match", params: idParams, body: articleBody } }, async (req, reply) => {
    await run(req, (c, p) => saveArticle(c, p, param(req), req.body as ArticleInput, req.headers["if-match"]));
    return reply.code(204).send();
  });

  app.post(`${base}/editorial/:id/status`, {
    config: write, schema: { tags, summary: "Zur Prüfung geben, veröffentlichen, zurückweisen, archivieren; verlangt If-Match", params: idParams,
      body: { type: "object", additionalProperties: false, required: ["action"], properties: { action: { type: "string", enum: Object.keys(ACTIONS) }, note: { type: "string", maxLength: 500 } } } },
  }, async (req, reply) => {
    const b = req.body as { action: ArticleAction; note?: string };
    await run(req, async (c, p) => {
      const a = found((await c.query("SELECT version FROM kb_article WHERE id = $1 FOR UPDATE", [param(req)])).rows[0]);
      assertVersion(req.headers["if-match"], a.version);
      await changeArticle(c, p, param(req), b.action, b.note);
    });
    return reply.code(204).send();
  });

  app.get(`${base}/editorial/:id/diff`, {
    config: write, schema: { tags, summary: "Zwei Versionen vergleichen", params: idParams,
      querystring: { type: "object", required: ["from", "to"], properties: { from: { type: "string", pattern: "^\\d{1,6}$" }, to: { type: "string", pattern: "^\\d{1,6}$" } } } },
  }, (req) => run(req, async (c) => {
    const q = req.query as { from: string; to: string };
    const { rows } = await c.query("SELECT no, title, summary, body, tags FROM kb_version WHERE article_id = $1 AND no = ANY($2::int[])", [param(req), [q.from, q.to]]);
    const [from, to] = [q.from, q.to].map((no) => found(rows.find((r) => r.no === Number(no))));
    const text = (v: { title: string; summary: string; body: string; tags: string[] }) => `${v.title}\n${v.summary}\n${v.tags.join(", ")}\n\n${v.body}`;
    return { value: diffLines(text(from), text(to)) };
  }));

  app.post(`${base}/editorial/:id/restore`, {
    config: write, schema: { tags, summary: "Frühere Version als neue Version übernehmen; verlangt If-Match", params: idParams,
      body: { type: "object", additionalProperties: false, required: ["no"], properties: { no: { type: "integer", minimum: 1 } } } },
  }, async (req, reply) => {
    const { no } = req.body as { no: number };
    await run(req, async (c, p) => {
      const v = found((await c.query("SELECT title, summary, body, tags FROM kb_version WHERE article_id = $1 AND no = $2", [param(req), no])).rows[0]);
      await saveArticle(c, p, param(req), { ...v, note: `Wiederhergestellt aus Version ${no}` }, req.headers["if-match"]);
    });
    return reply.code(204).send();
  });

  app.get(`${base}/categories`, { config: write, schema: { tags, summary: "Alle Kategorien" } }, (req) => run(req, async (c) => ({
    value: (await c.query("SELECT id, name, description, active, version FROM kb_category ORDER BY lower(name)")).rows,
  })));
  const category = {
    type: "object", additionalProperties: false, required: ["name"],
    properties: { name: { type: "string", maxLength: 100 }, description: { type: "string", maxLength: 500 }, active: { type: "boolean" } },
  } as const;
  const publish = { permission: "knowledge.publish" };
  for (const method of ["POST", "PUT"] as const)
    app.route({
      method, url: method === "POST" ? `${base}/categories` : `${base}/categories/:id`, config: publish,
      schema: { tags, summary: "Kategorie speichern", body: category, ...(method === "PUT" ? { params: idParams } : {}) },
      handler: async (req, reply) => {
        const b = req.body as { name: string; description?: string; active?: boolean };
        assertValid(b.name.trim() ? [] : [{ field: "name", code: "REQUIRED" } as Issue]);
        await run(req, async (c, p) => {
          const values = [b.name.trim(), (b.description ?? "").trim(), b.active ?? true];
          if (method === "POST") await c.query("INSERT INTO kb_category (name, description, active, tenant_id) VALUES ($1,$2,$3,$4)", [...values, p.tenantId]);
          else {
            const current = found((await c.query("SELECT version FROM kb_category WHERE id = $1 FOR UPDATE", [param(req)])).rows[0]);
            assertVersion(req.headers["if-match"], current.version);
            await c.query("UPDATE kb_category SET name = $1, description = $2, active = $3 WHERE id = $4", [...values, param(req)]);
          }
        });
        return reply.code(204).send();
      },
    });

  // ── Ticket und Artikel ──
  app.post(`${base}/from-ticket`, {
    config: write, schema: { tags, summary: "Entwurf aus einem Ticket; interne Notizen nur auf ausdrücklichen Wunsch",
      body: { type: "object", additionalProperties: false, required: ["ticketId"], properties: { ticketId: uuid, includeInternalNotes: { type: "boolean" } } } },
  }, async (req, reply) => {
    const b = req.body as { ticketId: string; includeInternalNotes?: boolean };
    const id = await run(req, async (c, p) => {
      assertMay(p, "ticket.internal");
      const t = found((await c.query("SELECT id, partner_id, number, title, description, resolution FROM task WHERE id = $1", [b.ticketId])).rows[0]);
      const notes = b.includeInternalNotes
        ? (await c.query("SELECT body FROM task_message WHERE task_id = $1 AND visibility = 'internal' ORDER BY seq", [t.id])).rows.map((r) => r.body as string) : [];
      const text = [
        "## Problem", t.description, "## Lösung", t.resolution || "_Noch zu ergänzen._",
        ...(notes.length ? ["## Interne Notizen", ...notes] : []),
      ].join("\n\n");
      const articleId = await createArticle(c, p, { title: t.title, body: text, visibility: "internal", note: `Aus ${t.number}` });
      await c.query("INSERT INTO task_article (tenant_id, partner_id, task_id, article_id) VALUES ($1,$2,$3,$4)", [p.tenantId, t.partner_id, t.id, articleId]);
      await audit(c, p.tenantId, p.userId, "create_from_ticket", "kb_article", articleId, { ticket: t.number, internalNotes: notes.length });
      return articleId;
    });
    return reply.code(201).send({ id });
  });

  const linkParams = { type: "object", required: ["id", "articleId"], properties: { id: uuid, articleId: uuid } } as const;
  app.post("/api/v1/tickets/:id/articles", {
    config: { permission: "ticket.write" }, schema: { tags, summary: "Artikel mit Ticket verknüpfen", params: idParams,
      body: { type: "object", additionalProperties: false, required: ["articleId"], properties: { articleId: uuid } } },
  }, async (req, reply) => {
    await run(req, async (c, p) => {
      assertMay(p, "knowledge.read");
      const t = found((await c.query("SELECT partner_id FROM task WHERE id = $1", [param(req)])).rows[0]);
      await c.query("INSERT INTO task_article (tenant_id, partner_id, task_id, article_id) VALUES ($1,$2,$3,$4)",
        [p.tenantId, t.partner_id, param(req), (req.body as { articleId: string }).articleId]);
    });
    return reply.code(204).send();
  });
  app.delete("/api/v1/tickets/:id/articles/:articleId", { config: { permission: "ticket.write" }, schema: { tags, summary: "Verknüpfung lösen", params: linkParams } }, async (req, reply) => {
    const { id, articleId } = req.params as { id: string; articleId: string };
    await run(req, async (c) => {
      if (!(await c.query("DELETE FROM task_article WHERE task_id = $1 AND article_id = $2", [id, articleId])).rowCount) throw new AppError(404, "NOT_FOUND");
    });
    return reply.code(204).send();
  });
}
