import { add, compare, defaultInterest, defaultStart, INTEREST_MARGIN, isEmail, nextDunningLevel, subtract, type InterestPeriod } from "@nexora/domain";
import type { FastifyInstance } from "fastify";
import type { Config } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { isUndeliverable } from "../communication/bounce.ts";
import { nextNumber } from "../fields.ts";
import { assertVersion, idOf, idParams, uuid } from "../rest.ts";
import { actorName, loadBlob, sendBlob, storeBlob, today } from "./base.ts";
import { createForm, MUTED } from "../form.ts";
import { loadIssuer, loadStyle } from "../letterhead.ts";
import { amount, day, euro, postal, type PartySnapshot, type SellerSnapshot } from "./documents.ts";
import { loadPartner, queueWithFiles } from "./invoices.ts";

// Mahnwesen: Vorschlag, Prüfung durch eine Person, Freigabe. Gebühren und Pauschalen entstehen nie automatisch.

const addDays = (value: string, days: number) => { const d = new Date(`${value}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };

/** Verzugszinsen eines Postens bis zum Stichtag; Teilzahlungen mindern ab ihrem Buchungstag. */
async function itemInterest(c: Client, itemId: string, to: string): Promise<{ from: string | null; total: string; periods: InterestPeriod[]; missingFrom: string | null; consumer: boolean }> {
  const o = (await c.query(
    `SELECT o.amount, o.due_on::text AS due, o.document_date::text AS received, o.first_dunned_on::text AS dunned, i.default_notice AS notice, coalesce(f.business, b.kind = 'company') AS business
     FROM open_item o JOIN business_partner b ON b.id = o.partner_id LEFT JOIN partner_finance f ON f.partner_id = b.id LEFT JOIN invoice i ON i.id = o.invoice_id WHERE o.id = $1`, [itemId])).rows[0];
  const consumer = !o.business, start = defaultStart({ dueOn: o.due, receivedOn: o.received, firstDunnedOn: o.dunned, consumer, notice: Boolean(o.notice) });
  if (!start || start.from > to) return { from: null, total: "0.00", periods: [], missingFrom: null, consumer };
  const changes = (await c.query(`SELECT p.paid_on::text AS day, sum(a.amount + a.discount + a.write_off)::text AS value FROM payment_allocation a JOIN payment p ON p.id = a.payment_id WHERE a.open_item_id = $1 GROUP BY p.paid_on ORDER BY p.paid_on`, [itemId])).rows;
  let open = o.amount as string;
  const balance: { from: string; amount: string }[] = [];
  for (const x of changes) if (x.day <= start.from) open = subtract(open, x.value);
  balance.push({ from: start.from, amount: open });
  for (const x of changes) if (x.day > start.from && x.day <= to) { open = subtract(open, x.value); balance.push({ from: x.day, amount: open }); }
  const rates = (await c.query(`SELECT valid_from::text AS "validFrom", rate, source FROM base_rate`)).rows;
  return { from: start.from, ...defaultInterest(balance, to, consumer, rates), consumer };
}

/** Warum ein Schreiben nicht per E-Mail ankäme */
const mailHints = async (c: Client, email: string) => (!isEmail(email) ? ["NO_EMAIL"] : await isUndeliverable(c, email) ? ["MAIL_UNDELIVERABLE"] : []);
async function propose(c: Client, p: Principal): Promise<string> {
  const now = today(), settings = (await c.query("SELECT dunning_interest FROM finance_settings")).rows[0];
  const levels = (await c.query(`SELECT level, days_after_due AS "daysAfterDue", payment_days AS "paymentDays" FROM dunning_level ORDER BY level`)).rows;
  const items = (await c.query(
    `SELECT o.id, o.partner_id, o.open_amount, o.due_on::text AS due, o.dunning_level, o.last_dunned_on::text AS last FROM open_item o LEFT JOIN partner_finance f ON f.partner_id = o.partner_id
     WHERE o.side = 'receivable' AND o.kind = 'document' AND o.open_amount > 0 AND o.due_on < $1 AND NOT o.dunning_blocked AND NOT coalesce(f.dunning_blocked, false)
       AND NOT EXISTS (SELECT 1 FROM payment_run_item x WHERE x.open_item_id = o.id AND x.active) ORDER BY o.due_on, o.number`, [now])).rows;
  // Vor Ablauf der zuletzt gesetzten Zahlungsfrist folgt keine weitere Stufe
  const due = items.map((o) => ({ ...o, level: nextDunningLevel(o.due, now, o.dunning_level, levels) }))
    .filter((o) => o.level !== null && (!o.last || now > addDays(o.last, levels.find((l) => l.level === o.dunning_level)?.paymentDays ?? 0)));
  if (!due.length) throw new AppError(409, "DUNNING_NOTHING_DUE");
  const run = (await c.query("INSERT INTO dunning_run (tenant_id, number, day, created_by_name) VALUES ($1,$2,$3,$4) RETURNING id", [p.tenantId, await nextNumber(c, "dunning"), now, await actorName(c, p)])).rows[0].id as string;
  for (const partnerId of new Set(due.map((o) => o.partner_id as string))) {
    const own = due.filter((o) => o.partner_id === partnerId), level = Math.max(...own.map((o) => o.level!)), hints: string[] = [];
    const partner = await loadPartner(c, partnerId), computed = [];
    for (const o of own) computed.push({ o, interest: await itemInterest(c, o.id, now) });
    if (computed.some((x) => x.interest.missingFrom)) hints.push("BASE_RATE_MISSING");
    hints.push(...await mailHints(c, partner.buyer.email));
    if ((await c.query("SELECT 1 FROM open_item WHERE partner_id = $1 AND side = 'receivable' AND open_amount < 0", [partnerId])).rowCount) hints.push("CREDIT_AVAILABLE");
    if (!partner.business && computed.some((x) => !x.interest.from)) hints.push("CONSUMER_NOTICE");
    // Unvollständige Zinsen werden nicht gefordert
    const claim = settings.dunning_interest && !hints.includes("BASE_RATE_MISSING");
    const notice = (await c.query(
      `INSERT INTO dunning_notice (tenant_id, run_id, partner_id, level, consumer, open_total, interest_total, pay_until, hints) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [p.tenantId, run, partnerId, level, !partner.business, add("0", ...own.map((o) => o.open_amount)), claim ? add("0", ...computed.map((x) => x.interest.total)) : "0", addDays(now, levels.find((l) => l.level === level)!.paymentDays), hints])).rows[0].id;
    for (const { o, interest } of computed)
      await c.query(
        `INSERT INTO dunning_notice_item (tenant_id, notice_id, open_item_id, level, open_amount, days_overdue, interest_from, interest, interest_detail) VALUES ($1,$2,$3,$4,$5,$6::date - $7::date,$8,$9,$10)`,
        [p.tenantId, notice, o.id, o.level, o.open_amount, now, o.due, interest.from, interest.missingFrom ? "0" : interest.total, JSON.stringify(interest.periods)]);
  }
  return run;
}

async function viewRun(c: Client, id: string) {
  const run = (await c.query(`SELECT id, version, number, day::text, status, created_by_name AS "createdBy", released_by_name AS "releasedBy", released_at AS "releasedAt", created_at AS "createdAt" FROM dunning_run WHERE id = $1`, [id])).rows[0];
  if (!run) throw new AppError(404, "NOT_FOUND");
  run.notices = (await c.query(
    `SELECT n.id, n.version, n.partner_id AS "partnerId", b.name AS "partnerName", n.level, l.name AS "levelName", n.consumer, n.selected, n.open_total AS "openTotal", n.interest_total AS "interestTotal", n.pay_until::text AS "payUntil", n.hints, n.sent_to AS "sentTo", n.file_id IS NOT NULL AS "hasFile",
            (SELECT m.status FROM mail_file f JOIN mail_outbound m ON m.id = f.mail_id WHERE f.notice_id = n.id ORDER BY m.created_at DESC LIMIT 1) AS "mailStatus",
            (SELECT json_agg(json_build_object('openItemId', i.open_item_id, 'invoiceId', o.invoice_id, 'number', o.number, 'dueOn', o.due_on, 'level', i.level, 'open', i.open_amount::text, 'daysOverdue', i.days_overdue, 'interestFrom', i.interest_from, 'interest', i.interest::text, 'periods', i.interest_detail) ORDER BY o.due_on)
             FROM dunning_notice_item i JOIN open_item o ON o.id = i.open_item_id WHERE i.notice_id = n.id) AS items
     FROM dunning_notice n JOIN business_partner b ON b.id = n.partner_id LEFT JOIN dunning_level l ON l.level = n.level WHERE n.run_id = $1 ORDER BY n.level DESC, lower(b.name)`, [id])).rows;
  return run;
}

async function noticePdf(c: Client, p: Principal, noticeId: string, draft: boolean): Promise<{ content: Buffer; seller: SellerSnapshot; buyer: PartySnapshot; notice: Record<string, string>; title: string }> {
  const n = (await c.query(`SELECT n.*, n.pay_until::text AS until, r.number, r.day::text AS day, l.name AS title, l.text FROM dunning_notice n JOIN dunning_run r ON r.id = n.run_id LEFT JOIN dunning_level l ON l.level = n.level WHERE n.id = $1`, [noticeId])).rows[0];
  if (!n) throw new AppError(404, "NOT_FOUND");
  const items = (await c.query(`SELECT i.*, i.interest_from::text AS "from", o.number, o.document_date::text AS date, o.due_on::text AS due, coalesce(o.original_amount, o.amount) AS amount FROM dunning_notice_item i JOIN open_item o ON o.id = i.open_item_id WHERE i.notice_id = $1 ORDER BY o.due_on, o.number`, [noticeId])).rows;
  const seller = await loadIssuer(c, p), { buyer } = await loadPartner(c, n.partner_id), title = n.title ?? "Zahlungserinnerung", right = "right" as const;
  const form = createForm({ title, issuer: seller, style: await loadStyle(c), created: new Date() });
  form.letterhead({ recipient: postal(buyer), facts: [["Datum", day(n.day)], ["Mahnlauf", n.number], ["Zahlbar bis", day(n.until)], ["Kunden-Nummer", buyer.number], ["Bearbeiter", seller.contactName]] });
  form.paragraph(`Guten Tag,\n\n${n.text ?? ""}`); form.gap(12);
  form.table([{ title: "Rechnung", width: 0.24 }, { title: "Datum", width: 0.15 }, { title: "Fällig", width: 0.15 }, { title: "Tage", width: 0.1, align: right }, { title: "Betrag", width: 0.18, align: right }, { title: "Offen", width: 0.18, align: right }],
    items.map((i) => ({ cells: [i.number, day(i.date), day(i.due), String(i.days_overdue), euro(i.amount), euro(i.open_amount)], carry: i.open_amount })));
  form.gap(8);
  const interest = compare(n.interest_total, "0") > 0;
  if (interest) {
    form.section(`Verzugszinsen bis ${day(n.day)}`);
    form.table([{ title: "Rechnung", width: 0.2 }, { title: "Zeitraum", width: 0.3 }, { title: "Tage", width: 0.1, align: right }, { title: "Satz", width: 0.12, align: right }, { title: "Betrag", width: 0.14, align: right }, { title: "Zinsen", width: 0.14, align: right }],
      items.flatMap((i) => (i.interest_detail as InterestPeriod[]).map((x) => ({ cells: [i.number, `${day(x.from)} – ${day(x.to)}`, String(x.days), `${amount(x.rate)} %`, euro(x.amount), euro(x.interest)] }))));
    form.gap(4);
    form.paragraph(`${n.consumer ? INTEREST_MARGIN.consumer : INTEREST_MARGIN.business} Prozentpunkte über dem Basiszinssatz (§ 288 Abs. ${n.consumer ? 1 : 2} BGB), taggenau.`, { size: 7.5, color: MUTED });
    form.gap(6);
  }
  form.totals([...(interest ? [["Offene Rechnungen", euro(n.open_total)], ["Verzugszinsen", euro(n.interest_total)]] as [string, string][] : []), ["Zu zahlen", euro(add(n.open_total, n.interest_total))]]);
  form.terms([
    ["Zahlbar bis", day(n.until)],
    ["Bankverbindung", seller.iban ? [seller.holder, `IBAN ${seller.iban.replace(/(.{4})(?=.)/g, "$1 ")}`, [seller.bic && `BIC ${seller.bic}`, seller.bankName].filter(Boolean).join(", ")].filter(Boolean).join("\n") : ""],
    ["Verwendungszweck", seller.iban ? "Bitte die Rechnungsnummern angeben." : ""],
  ]);
  form.paragraph("Haben Sie in den letzten Tagen bereits gezahlt, ist dieses Schreiben gegenstandslos.");
  return { content: await form.finish(draft ? "ENTWURF – nicht versendet" : null), seller, buyer, notice: n, title };
}

export function dunningRoutes(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  const read = { permission: "finance.read" }, write = { permission: "finance.write" }, tags = ["finance"];
  const lockRun = async (c: Client, id: string, ifMatch: string | undefined) => {
    const r = (await c.query("SELECT * FROM dunning_run WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!r) throw new AppError(404, "NOT_FOUND");
    assertVersion(ifMatch, r.version);
    if (r.status !== "proposed") throw new AppError(409, "STATE_INVALID");
    return r;
  };
  app.get("/api/v1/finance/dunning-runs", { config: read, schema: { tags, summary: "Mahnläufe, neueste zuerst" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => ({
    value: (await c.query(`SELECT r.id, r.version, r.number, r.day::text, r.status, r.created_by_name AS "createdBy", r.released_by_name AS "releasedBy", count(n.id)::int AS notices, coalesce(sum(n.open_total) FILTER (WHERE n.selected), 0)::text AS total
      FROM dunning_run r LEFT JOIN dunning_notice n ON n.run_id = r.id GROUP BY r.id ORDER BY r.created_at DESC LIMIT 100`)).rows,
  })));
  app.post("/api/v1/finance/dunning-runs", { config: write, schema: { tags, summary: "Mahnvorschlag berechnen; versendet und ändert nichts an den Posten" } }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => viewRun(c, await propose(c, p))));
  });
  app.get("/api/v1/finance/dunning-runs/:id", { config: read, schema: { tags, summary: "Mahnlauf mit Schreiben, Posten und Zinsrechnung", params: idParams } }, async (req) => db.asPrincipal(requirePrincipal(req), (c) => viewRun(c, idOf(req))));
  app.patch("/api/v1/finance/dunning-notices/:id", { config: write, schema: { tags, summary: "Schreiben im Vorschlag auswählen oder ausnehmen; verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["selected"], properties: { selected: { type: "boolean" } } } } }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      const n = (await c.query("SELECT n.version, r.status FROM dunning_notice n JOIN dunning_run r ON r.id = n.run_id WHERE n.id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!n) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], n.version);
      if (n.status !== "proposed") throw new AppError(409, "STATE_INVALID");
      await c.query("UPDATE dunning_notice SET selected = $2 WHERE id = $1", [idOf(req), (req.body as { selected: boolean }).selected]);
    });
    return reply.code(204).send();
  });
  app.get("/api/v1/finance/dunning-notices/:id/pdf", { config: read, schema: { tags, summary: "Mahnschreiben als PDF; vor der Freigabe als Entwurf gekennzeichnet", params: idParams } }, async (req, reply) => {
    const p = requirePrincipal(req);
    return sendBlob(reply, await db.asPrincipal(p, async (c) => {
      const n = (await c.query("SELECT file_id FROM dunning_notice WHERE id = $1", [idOf(req)])).rows[0];
      if (n?.file_id) return loadBlob(c, n.file_id);
      const { content, title } = await noticePdf(c, p, idOf(req), true);
      return { name: `${title} Entwurf.pdf`, mime: "application/pdf", content };
    }));
  });
  app.post("/api/v1/finance/dunning-runs/:id/release", {
    config: write, schema: { tags, summary: "Mahnlauf freigeben: Schreiben festlegen, Stufen setzen und auf Wunsch per E-Mail bereitstellen. Verlangt If-Match", params: idParams, body: { type: "object", additionalProperties: false, required: ["send"], properties: { send: { type: "boolean" } } } },
  }, async (req) => {
    const p = requirePrincipal(req), { send } = req.body as { send: boolean };
    return db.asPrincipal(p, async (c) => {
      const run = await lockRun(c, idOf(req), req.headers["if-match"]);
      const items = (await c.query(
        `SELECT i.open_item_id, i.level, i.open_amount, o.open_amount AS now, o.dunning_level AS current, o.dunning_blocked FROM dunning_notice_item i JOIN dunning_notice n ON n.id = i.notice_id JOIN open_item o ON o.id = i.open_item_id WHERE n.run_id = $1 AND n.selected ORDER BY o.id FOR UPDATE OF o`, [run.id])).rows;
      if (!items.length) throw new AppError(409, "DUNNING_NOTHING_DUE");
      if (items.some((i) => compare(i.open_amount, i.now) !== 0 || i.dunning_blocked || i.current >= i.level)) throw new AppError(409, "DUNNING_OUTDATED");
      const notices = (await c.query("SELECT id FROM dunning_notice WHERE run_id = $1 AND selected ORDER BY created_at", [run.id])).rows;
      for (const n of notices) {
        const x = await noticePdf(c, p, n.id, false), file = await storeBlob(c, p, `${x.title} ${run.number} ${x.buyer.number}.pdf`, "application/pdf", x.content);
        // Seit dem Vorschlag kann sich die Adresse geändert haben
        const problems = await mailHints(c, x.buyer.email), mail = send && !problems.length;
        await c.query("UPDATE dunning_notice SET file_id = $2, sent_to = $3, hints = array_remove(array_remove(hints, 'NO_EMAIL'), 'MAIL_UNDELIVERABLE') || $4::text[] WHERE id = $1", [n.id, file.id, mail ? x.buyer.email : "", problems]);
        if (mail)
          await queueWithFiles(c, p, config, {
            template: "dunning_notice", eventKey: `dunning:${n.id}`, recipient: x.buyer.email, name: x.buyer.name, files: [file.id], noticeId: n.id,
            values: { "document.type": x.title, "document.number": run.number, "document.total": euro(add(x.notice.open_total!, x.notice.interest_total!)), "document.due": day(x.notice.until!), "company.name": x.seller.name },
          });
      }
      for (const i of items) await c.query("UPDATE open_item SET dunning_level = $2, first_dunned_on = coalesce(first_dunned_on, $3), last_dunned_on = $3 WHERE id = $1", [i.open_item_id, i.level, today()]);
      await c.query("UPDATE dunning_run SET status = 'released', released_by_name = $2, released_at = now() WHERE id = $1", [run.id, await actorName(c, p)]);
      return viewRun(c, run.id);
    });
  });
  app.post("/api/v1/finance/dunning-runs/:id/discard", { config: write, schema: { tags, summary: "Mahnvorschlag verwerfen; verlangt If-Match", params: idParams } }, async (req, reply) => {
    await db.asPrincipal(requirePrincipal(req), async (c) => { const r = await lockRun(c, idOf(req), req.headers["if-match"]); await c.query("UPDATE dunning_run SET status = 'discarded' WHERE id = $1", [r.id]); });
    return reply.code(204).send();
  });
  app.get("/api/v1/finance/open-items/:id/interest", { config: read, schema: { tags, summary: "Verzugszinsen eines Postens bis heute, mit Zeiträumen, Sätzen und Rechtsgrundlage", params: { ...idParams, properties: { id: uuid } } } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    if (!(await c.query("SELECT 1 FROM open_item WHERE id = $1 AND side = 'receivable'", [idOf(req)])).rowCount) throw new AppError(404, "NOT_FOUND");
    return { ...(await itemInterest(c, idOf(req), today())), source: INTEREST_MARGIN.source };
  }));
}
