import type { FastifyInstance } from "fastify";
import { ESCALATION_RECIPIENTS, isEmail, MAIL_TEMPLATES, NOTIFICATION_EVENTS, renderTemplate, singleLine, validateTemplate, type Issue, type MailLanguage } from "@nexora/domain";
import { portalUrl, type Config } from "../../config.ts";
import { audit, type Client, type Database, type Principal } from "../../db.ts";
import { AppError, assertValid, validationError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { imapClient } from "./inbound.ts";
import { describe } from "./jobs.ts";
import { accessFor, oauthRoutes, type MailAccess } from "./oauth.ts";
import { setupRoutes } from "./setup.ts";
import { isBound, loadSettings, seal, smtpTransport, type MailSettings } from "./mail.ts";

const uuid = { type: "string", format: "uuid" } as const;
const idParams = { type: "object", required: ["id"], properties: { id: uuid } } as const;
const text = (maxLength: number) => ({ type: "string", maxLength }) as const;
const port = { type: "integer", minimum: 1, maximum: 65535 } as const;
const security = { type: "string", enum: ["tls", "starttls", "none"] } as const;

export function assertVersion(ifMatch: string | undefined, version: number) {
  if (!ifMatch) throw new AppError(428, "PRECONDITION_REQUIRED");
  if (ifMatch !== `W/"${version}"`) throw new AppError(412, "CONFLICT_VERSION");
}

const FIELDS = {
  mode: "mode", authMethod: "auth_method", redirectTo: "redirect_to", allowedDomains: "allowed_domains", language: "language", fromName: "from_name", fromAddress: "from_address",
  smtpHost: "smtp_host", smtpPort: "smtp_port", smtpSecurity: "smtp_security", smtpUser: "smtp_user",
  inboundEnabled: "inbound_enabled", inboundAddress: "inbound_address", plusAddressing: "plus_addressing", autoCreate: "auto_create", autoEinvoice: "auto_einvoice", trustedAuthserv: "trusted_authserv",
  imapHost: "imap_host", imapPort: "imap_port", imapSecurity: "imap_security", imapUser: "imap_user", imapFolder: "imap_folder", pollMinutes: "poll_minutes",
} as const;
type Field = keyof typeof FIELDS;
export type SettingsBody = Record<Field, string | number | boolean | string[]> & { smtpPassword?: string; imapPassword?: string };
const settingsBody = {
  type: "object", additionalProperties: false, required: Object.keys(FIELDS),
  properties: {
    mode: { type: "string", enum: ["off", "record", "redirect", "live"] }, authMethod: { type: "string", enum: ["password", "oauth"], description: "Anmeldung an SMTP und IMAP" }, redirectTo: text(254), allowedDomains: { type: "array", maxItems: 200, items: text(253) }, language: { type: "string", enum: ["de", "en"] },
    fromName: text(200), fromAddress: text(254), smtpHost: text(253), smtpPort: port, smtpSecurity: security, smtpUser: text(254), smtpPassword: { ...text(500), description: "Fehlt = unverändert, leer = entfernen. Wird nie ausgeliefert." },
    inboundEnabled: { type: "boolean" }, inboundAddress: text(254), plusAddressing: { type: "boolean" }, autoCreate: { type: "boolean" }, autoEinvoice: { type: "boolean", description: "Lesbare E-Rechnungen in den E-Rechnungseingang übernehmen" }, trustedAuthserv: text(253),
    imapHost: text(253), imapPort: port, imapSecurity: security, imapUser: text(254), imapPassword: text(500), imapFolder: text(200), pollMinutes: { type: "integer", minimum: 1, maximum: 60 },
  },
} as const;

function validateSettings(b: SettingsBody, before: MailSettings): Issue[] {
  const issues: Issue[] = [];
  const need = (field: Field, when: boolean) => { if (when && !b[field]) issues.push({ field, code: "REQUIRED" }); };
  const mail = (field: Field) => { if (b[field] && !isEmail(String(b[field]))) issues.push({ field, code: "INVALID_EMAIL" }); };
  need("fromAddress", b.mode !== "off");
  const oauth = b.authMethod === "oauth"; // Server und Benutzer stehen dann durch den Anbieter fest
  need("smtpHost", !oauth && (b.mode === "redirect" || b.mode === "live"));
  need("redirectTo", b.mode === "redirect");
  for (const field of ["inboundAddress", "imapFolder"] as const) need(field, b.inboundEnabled === true);
  for (const field of ["imapHost", "imapUser"] as const) need(field, b.inboundEnabled === true && !oauth);
  for (const field of ["fromAddress", "redirectTo", "inboundAddress"] as const) mail(field);
  if ((b.allowedDomains as string[]).some((d) => !/^([a-z0-9-]+\.)+[a-z0-9-]{2,}$/.test(d))) issues.push({ field: "allowedDomains", code: "INVALID_DOMAIN" });
  // Ein gespeichertes Kennwort geht nur an den Server, für den es eingegeben wurde
  for (const kind of ["smtp", "imap"] as const) {
    const moved = b[`${kind}Host`] !== before[`${kind}_host`] || b[`${kind}Port`] !== before[`${kind}_port`] || b[`${kind}Security`] !== before[`${kind}_security`] || b[`${kind}User`] !== before[`${kind}_user`];
    if (moved && before[`${kind}_password`] && b[`${kind}Password`] === undefined) issues.push({ field: `${kind}Password`, code: "MAIL_PASSWORD_AGAIN" });
  }
  return issues;
}

/** Ausgabe ohne Kennwörter: nur, ob eines hinterlegt ist. */
export const publicSettings = (s: MailSettings, config: Config) => ({
  ...Object.fromEntries(Object.entries(FIELDS).map(([k, column]) => [k, s[column]])), version: s.version,
  smtpPasswordSet: s.smtp_password !== null, imapPasswordSet: s.imap_password !== null,
  // Einstellungen aus einer anderen Installation (Kopie der Datenbank) ruhen bis zum erneuten Sichern
  suspended: (s.mode !== "off" || s.inbound_enabled) && !isBound(s, config),
});

/** Prüft und sichert die Einstellungen; `expected` ist der gelesene Stand oder der Kopf If-Match. */
export async function saveSettings(c: Client, p: Principal, config: Config, raw: SettingsBody, expected: number | string | undefined) {
  const b = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, typeof v === "string" && !k.endsWith("Password") ? singleLine(v, 254) : v])) as SettingsBody;
  b.allowedDomains = [...new Set((b.allowedDomains as string[]).map((d) => d.trim().toLowerCase()).filter(Boolean))];
  const before = (await c.query<MailSettings>("SELECT * FROM mail_settings FOR UPDATE")).rows[0]!;
  assertVersion(typeof expected === "number" ? `W/"${expected}"` : expected, before.version);
  assertValid(validateSettings(b, before));
  if (b.authMethod === "oauth" && !(await c.query("SELECT 1 FROM mail_oauth")).rowCount) throw validationError([{ field: "authMethod", code: "MAIL_OAUTH_MISSING" }]);
  const passwords = (["smtp", "imap"] as const).filter((k) => b[`${k}Password`] !== undefined);
  const values: Record<string, unknown> = {
    ...Object.fromEntries(Object.entries(FIELDS).map(([k, column]) => [column, b[k as Field]])), bound_origin: config.publicUrl.origin,
    ...Object.fromEntries(passwords.map((k) => [`${k}_password`, b[`${k}Password`] ? seal(b[`${k}Password`]!, p.tenantId, k, config) : null])),
  };
  const columns = Object.keys(values);
  await c.query(`UPDATE mail_settings SET ${columns.map((column, i) => `${column} = $${i + 1}`).join(", ")}`, Object.values(values));
  for (const kind of passwords) await audit(c, p.tenantId, p.userId, "password_changed", "mail_settings", before.id, { channel: { new: kind.toUpperCase() } });
  return publicSettings(await loadSettings(c), config);
}

const SAMPLE: Record<string, [de: string, en: string]> = {
  "recipient.name": ["Erika Beispiel", "Erika Example"], "customer.name": ["Beispiel GmbH", "Example Ltd"], "ticket.number": ["8000001", "8000001"], "ticket.title": ["Drucker reagiert nicht", "Printer does not respond"],
  "ticket.description": ["Seit heute Morgen kommt nur eine Fehlermeldung.", "Since this morning there is only an error message."], "ticket.status": ["In Bearbeitung", "In progress"], "ticket.priority": ["Hoch", "High"],
  "ticket.resolution": ["Treiber aktualisiert.", "Driver updated."], "message.author": ["Alex Muster", "Alex Sample"], "message.text": ["Wir schauen uns das an.", "We are looking into it."], "actor.name": ["Alex Muster", "Alex Sample"],
  "sender.name": ["Alex Muster", "Alex Sample"], "document.number": ["3000001", "3000001"], "document.title": ["Arbeitsplätze erneuern", "Workplace renewal"], "document.total": ["1.190,00 €", "€1,190.00"], "document.valid": ["31.12.2026", "31 Dec 2026"], "portal.url": ["https://portal.example", "https://portal.example"],
  "message.subject": ["Frist läuft ab", "Due soon"], "record.number": ["8000001", "8000001"], "record.url": ["https://nexora.example/#/tickets", "https://nexora.example/#/tickets"],
  "alert.title": ["Störung: Sicherung", "Problem: Backup"], "alert.text": ["Der letzte Lauf ist fehlgeschlagen.", "The last run failed."], "system.url": ["https://nexora.example/#/system", "https://nexora.example/#/system"],
  "status.title": ["E-Mail verzögert", "Email delayed"], "status.state": ["Wird untersucht", "Investigating"], "status.url": ["https://portal.example/#/status", "https://portal.example/#/status"],
  "sla.target": ["Reaktionsfrist", "Response time"], "sla.state": ["bald fällig", "due soon"], "sla.due": ["23.12.2026, 14:00", "23 Dec 2026, 14:00"],
  "order.number": ["1500001", "1500001"], "order.title": ["Kasse tauschen", "Replace till"], "visit.time": ["Dienstag, 5. Oktober 2027, 09:00–10:00 Uhr", "Tuesday 5 October 2027, 09:00–10:00"],
  "visit.previous": ["Montag, 4. Oktober 2027, 09:00–10:00 Uhr", "Monday 4 October 2027, 09:00–10:00"], "visit.place": ["Musterweg 1, 10115 Berlin", "Musterweg 1, 10115 Berlin"], "visit.note": ["Bitte halten Sie den Zugang frei.", "Please keep the entrance clear."],
  "visit.arrival": ["gegen 09:40 Uhr", "around 09:40"], "visit.delay": ["30 Minuten", "30 minutes"], "visit.reason": ["Techniker erkrankt", "Technician is ill"], "visit.change": ["Einsatz geändert", "Assignment changed"],
  "repair.number": ["7000001", "7000001"], "repair.device": ["Notebook", "Laptop"], "repair.outcome": ["repariert", "repaired"], "repair.finished": ["12.10.2026", "12/10/2026"], "repair.way": ["Abholung", "collected"], "repair.returned": ["05.10.2027", "05/10/2027"],
  "estimate.total": ["204,68 €", "€204.68"], "estimate.valid": ["19.10.2027", "19/10/2027"], "decision.text": ["Angebot angenommen", "Quote accepted"], "record.title": ["Arbeitsplätze erneuern", "Workplace renewal"],
  "inventory.count": ["2", "2"], "inventory.list": ["5000001 Notebook (Beispiel GmbH): Ersatz fällig am 01.10.2027\n5000002 Server (Beispiel GmbH): Garantie endet am 15.10.2027", "5000001 Laptop (Example Ltd): replacement due on 01/10/2027\n5000002 Server (Example Ltd): warranty ends on 15/10/2027"],
};

export function settingsRoutes(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  const manage = { permission: "tenant.write" };
  /** Meldet sich an und öffnet den Ordner; liefert die Zahl der Nachrichten. */
  const openMailbox = async (s: MailSettings, access?: MailAccess) => {
    const client = await imapClient(s, config, access);
    try {
      await client.connect();
      const status = await client.status(s.imap_folder, { messages: true });
      return status ? (status.messages ?? null) : null;
    } finally { await client.logout().catch(() => client.close()); }
  };
  setupRoutes(app, { db, config });
  oauthRoutes(app, { db, config, tests: {
    smtp: async (s, access) => { const transport = await smtpTransport(s, config, access); try { await transport.verify(); } finally { transport.close(); } }, imap: openMailbox,
  } });

  app.get("/api/v1/communication/settings", { config: manage, schema: { tags: ["communication"], summary: "E-Mail-Einstellungen, ohne Kennwörter" } }, async (req) =>
    db.asPrincipal(requirePrincipal(req), async (c) => {
      const fetch = (await c.query(`SELECT status, last_error AS "lastError", finished_at AS "finishedAt" FROM job WHERE key = 'mail.fetch'`)).rows[0] ?? null;
      return { ...publicSettings(await loadSettings(c), config), fetch };
    }));

  app.put("/api/v1/communication/settings", { config: manage, schema: { tags: ["communication"], summary: "E-Mail-Einstellungen sichern; verlangt If-Match", body: settingsBody } }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, (c) => saveSettings(c, p, config, req.body as SettingsBody, req.headers["if-match"]));
  });

  const strict = { ...manage, rateLimit: { max: 10, timeWindow: "1 minute" } };
  app.post("/api/v1/communication/test-smtp", {
    config: strict,
    schema: { tags: ["communication"], summary: "Gesicherte SMTP-Verbindung prüfen, optional mit Testnachricht an die eigene Adresse", body: { type: "object", additionalProperties: false, properties: { send: { type: "boolean" } } } },
  }, async (req) => {
    const p = requirePrincipal(req);
    const { settings, me } = await db.asPrincipal(p, async (c) => ({ settings: await loadSettings(c), me: (await c.query("SELECT email, display_name FROM app_user WHERE id = $1", [p.userId])).rows[0] }));
    try {
      const transport = await smtpTransport(settings, config, await accessFor(db, settings, config));
      try {
        await transport.verify();
        if ((req.body as { send?: boolean }).send)
          await transport.sendMail({
            from: { name: settings.from_name, address: settings.from_address }, to: { name: me.display_name, address: me.email },
            subject: "Nexora One: Testnachricht / test message", text: "Der Postausgang ist richtig eingerichtet.\nOutgoing mail is set up correctly.", headers: { "Auto-Submitted": "auto-generated" },
          });
      } finally { transport.close(); }
      return { ok: true, detail: "" };
    } catch (e) { return { ok: false, detail: describe(e) }; }
  });
  app.post("/api/v1/communication/test-imap", { config: strict, schema: { tags: ["communication"], summary: "Gesicherte IMAP-Verbindung prüfen" } }, async (req) => {
    const settings = await db.asPrincipal(requirePrincipal(req), loadSettings);
    try {
      return { ok: true, detail: "", messages: await openMailbox(settings, await accessFor(db, settings, config)) };
    } catch (e) { return { ok: false, detail: describe(e) }; }
  });

  app.get("/api/v1/communication/outbound", {
    config: manage,
    schema: { tags: ["communication"], summary: "Ausgehende E-Mails, neueste zuerst; bounced liefert zurückgekommene", querystring: { type: "object", additionalProperties: false, properties: { status: { type: "string", enum: ["queued", "sent", "recorded", "suppressed", "failed", "bounced"] } } } },
  }, async (req) => ({
    value: (await db.asPrincipal(requirePrincipal(req), (c) => c.query(
      `SELECT m.id, m.template, m.audience, m.recipient, m.sent_to AS "sentTo", m.subject, m.body, m.status, m.detail, m.sent_at AS "sentAt", m.created_at AS "createdAt", m.task_id AS "ticketId", t.number AS "ticketNumber", m.bounce, m.bounce_code AS "bounceCode", m.bounce_text AS "bounceText", m.bounced_at AS "bouncedAt",
              (SELECT last_error FROM job j WHERE j.key = 'mail.send:' || m.id) AS "lastError"
       FROM mail_outbound m LEFT JOIN task t ON t.id = m.task_id WHERE $1::text IS NULL OR m.status = $1 OR ($1 = 'bounced' AND m.bounce <> '') ORDER BY m.created_at DESC, m.id LIMIT 200`, [(req.query as { status?: string }).status ?? null]))).rows,
  }));

  // ── Vorlagen ──
  const templateParams = { type: "object", required: ["key", "language"], properties: { key: { type: "string", enum: MAIL_TEMPLATES.map((t) => t.key) }, language: { type: "string", enum: ["de", "en"] } } } as const;
  const templateBody = { type: "object", required: ["subject", "body"], additionalProperties: false, properties: { subject: text(200), body: text(10_000) } } as const;
  app.get("/api/v1/communication/templates", { config: manage, schema: { tags: ["communication"], summary: "E-Mail-Vorlagen: eigene Texte oder mitgelieferter Standard" } }, async (req) => {
    const { rows } = await db.asPrincipal(requirePrincipal(req), (c) => c.query("SELECT key, language, subject, body, version FROM mail_template"));
    return {
      value: MAIL_TEMPLATES.flatMap((t) => (["de", "en"] as const).map((language) => {
        const own = rows.find((r) => r.key === t.key && r.language === language);
        return { key: t.key, audience: t.audience, placeholders: t.placeholders, language, custom: Boolean(own), subject: own?.subject ?? t[language].subject, body: own?.body ?? t[language].body, version: own?.version ?? 0 };
      })),
    };
  });
  app.put("/api/v1/communication/templates/:key/:language", { config: manage, schema: { tags: ["communication"], summary: "Vorlage anpassen; verlangt If-Match (W/\"0\" für den Standard)", params: templateParams, body: templateBody } }, async (req, reply) => {
    const p = requirePrincipal(req);
    const { key, language } = req.params as { key: string; language: string };
    const { subject, body } = req.body as { subject: string; body: string };
    assertValid(validateTemplate(key, { subject, body }));
    await db.asPrincipal(p, async (c) => {
      const before = (await c.query("SELECT version FROM mail_template WHERE key = $1 AND language = $2 FOR UPDATE", [key, language])).rows[0];
      assertVersion(req.headers["if-match"], before?.version ?? 0);
      if (before) await c.query("UPDATE mail_template SET subject = $3, body = $4 WHERE key = $1 AND language = $2", [key, language, subject.trim(), body.trim()]);
      else await c.query("INSERT INTO mail_template (tenant_id, key, language, subject, body) VALUES ($1,$2,$3,$4,$5)", [p.tenantId, key, language, subject.trim(), body.trim()]);
    });
    return reply.code(204).send();
  });
  app.delete("/api/v1/communication/templates/:key/:language", { config: manage, schema: { tags: ["communication"], summary: "Auf den mitgelieferten Text zurücksetzen; verlangt If-Match", params: templateParams } }, async (req, reply) => {
    const { key, language } = req.params as { key: string; language: string };
    await db.asPrincipal(requirePrincipal(req), async (c) => {
      const before = (await c.query("SELECT version FROM mail_template WHERE key = $1 AND language = $2 FOR UPDATE", [key, language])).rows[0];
      if (!before) throw new AppError(404, "NOT_FOUND");
      assertVersion(req.headers["if-match"], before.version);
      await c.query("DELETE FROM mail_template WHERE key = $1 AND language = $2", [key, language]);
    });
    return reply.code(204).send();
  });
  app.post("/api/v1/communication/templates/:key/:language/preview", { config: manage, schema: { tags: ["communication"], summary: "Vorschau mit Beispieldaten; speichert nichts", params: templateParams, body: templateBody } }, async (req) => {
    const p = requirePrincipal(req);
    const { key, language } = req.params as { key: string; language: MailLanguage };
    const t = req.body as { subject: string; body: string };
    assertValid(validateTemplate(key, t));
    const company = (await db.asPrincipal(p, (c) => c.query("SELECT name FROM tenant"))).rows[0].name;
    const values = {
      ...Object.fromEntries(Object.entries(SAMPLE).map(([k, v]) => [k, v[language === "en" ? 1 : 0]])), "company.name": company,
      "ticket.url": new URL("/#/tickets/beispiel", config.publicUrl).href, "account.url": new URL("/#/invite/beispiel", config.publicUrl).href, "confirm.url": portalUrl(config, "status-mail/beispiel"), "unsubscribe.url": portalUrl(config, "status-mail/beispiel"),
    };
    return { subject: singleLine(renderTemplate(t.subject, values)), body: renderTemplate(t.body, values) };
  });

  // ── Eskalation ──
  const stepBody = {
    type: "object", additionalProperties: false, required: ["target", "offsetMinutes", "recipients", "active"],
    properties: {
      target: { type: "string", enum: ["response", "resolution"] }, offsetMinutes: { type: "integer", minimum: -10_080, maximum: 10_080, description: "Minuten zur Frist; negativ = davor" },
      recipients: { type: "array", minItems: 1, uniqueItems: true, items: { type: "string", enum: ESCALATION_RECIPIENTS } }, active: { type: "boolean" },
    },
  } as const;
  interface StepBody { target: string; offsetMinutes: number; recipients: string[]; active: boolean }
  const STEP = `SELECT id, target, offset_minutes AS "offsetMinutes", recipients, active, version, (SELECT count(*)::int FROM escalation_event e WHERE e.step_id = s.id AND e.notified) AS triggered FROM escalation_step s`;
  app.get("/api/v1/communication/escalations", { config: manage, schema: { tags: ["communication"], summary: "Eskalationsstufen" } }, async (req) => ({
    value: (await db.asPrincipal(requirePrincipal(req), (c) => c.query(`${STEP} ORDER BY target DESC, offset_minutes`))).rows,
  }));
  app.post("/api/v1/communication/escalations", { config: manage, schema: { tags: ["communication"], summary: "Eskalationsstufe anlegen", body: stepBody } }, async (req, reply) => {
    const p = requirePrincipal(req);
    const b = req.body as StepBody;
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const { rows } = await c.query("INSERT INTO escalation_step (tenant_id, target, offset_minutes, recipients, active) VALUES ($1,$2,$3,$4,$5) RETURNING id", [p.tenantId, b.target, b.offsetMinutes, b.recipients, b.active]);
      return (await c.query(`${STEP} WHERE id = $1`, [rows[0].id])).rows[0];
    }));
  });
  const lockStep = async (c: Client, id: string, ifMatch: string | undefined) => {
    const step = (await c.query("SELECT version FROM escalation_step WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!step) throw new AppError(404, "NOT_FOUND");
    assertVersion(ifMatch, step.version);
  };
  app.put("/api/v1/communication/escalations/:id", { config: manage, schema: { tags: ["communication"], summary: "Eskalationsstufe ändern; verlangt If-Match", params: idParams, body: stepBody } }, async (req) => {
    const { id } = req.params as { id: string };
    const b = req.body as StepBody;
    return db.asPrincipal(requirePrincipal(req), async (c) => {
      await lockStep(c, id, req.headers["if-match"]);
      await c.query("UPDATE escalation_step SET target = $2, offset_minutes = $3, recipients = $4, active = $5 WHERE id = $1", [id, b.target, b.offsetMinutes, b.recipients, b.active]);
      return (await c.query(`${STEP} WHERE id = $1`, [id])).rows[0];
    });
  });
  app.delete("/api/v1/communication/escalations/:id", { config: manage, schema: { tags: ["communication"], summary: "Eskalationsstufe löschen; verlangt If-Match", params: idParams } }, async (req, reply) => {
    const { id } = req.params as { id: string };
    await db.asPrincipal(requirePrincipal(req), async (c) => { await lockStep(c, id, req.headers["if-match"]); await c.query("DELETE FROM escalation_step WHERE id = $1", [id]); });
    return reply.code(204).send();
  });
}

const eventsFor = (p: Principal) => NOTIFICATION_EVENTS.filter((e) => (p.partnerId ? e.external : !e.customerOnly));

/** Benachrichtigungen gehören dem angemeldeten Benutzer; die Datenbank lässt nur eigene Zeilen zu. */
export function notificationRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const UNREAD = "SELECT count(*)::int AS n FROM notification WHERE read_at IS NULL";
  app.get("/api/v1/notifications/unread", {
    config: { background: true }, logLevel: "warn", schema: { tags: ["notifications"], summary: "Anzahl ungelesener Benachrichtigungen; verlängert die Sitzung nicht" },
  }, async (req) => ({ unread: (await db.asPrincipal(requirePrincipal(req), (c) => c.query(UNREAD))).rows[0].n }));
  app.get("/api/v1/notifications", {
    schema: {
      tags: ["notifications"], summary: "Eigene Benachrichtigungen, neueste zuerst",
      querystring: { type: "object", additionalProperties: false, properties: { unread: { type: "string", enum: ["true"] }, event: { type: "string", enum: NOTIFICATION_EVENTS.map((e) => e.key) }, limit: { type: "string", pattern: "^[1-9]\\d{0,2}$" } } },
    },
  }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const q = req.query as { unread?: string; event?: string; limit?: string };
    const { rows } = await c.query(
      `SELECT id, event, data, task_id AS "ticketId", read_at AS "readAt", created_at AS "createdAt" FROM notification
       WHERE (NOT $1 OR read_at IS NULL) AND ($2::text IS NULL OR event = $2) ORDER BY created_at DESC, id LIMIT $3`, [q.unread === "true", q.event ?? null, Math.min(Number(q.limit ?? 100), 200)]);
    return { unread: (await c.query(UNREAD)).rows[0].n, value: rows };
  }));
  app.post("/api/v1/notifications/read", {
    schema: {
      tags: ["notifications"], summary: "Als gelesen oder ungelesen markieren; ohne ids alle",
      body: { type: "object", additionalProperties: false, properties: { ids: { type: "array", maxItems: 200, items: uuid }, read: { type: "boolean" } } },
    },
  }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const { ids, read = true } = req.body as { ids?: string[]; read?: boolean };
    await c.query("UPDATE notification SET read_at = CASE WHEN $2 THEN now() END WHERE ($1::uuid[] IS NULL OR id = ANY($1)) AND (read_at IS NULL) = $2", [ids ?? null, read]);
    return { unread: (await c.query(UNREAD)).rows[0].n };
  }));

  app.get("/api/v1/me/notification-preferences", { schema: { tags: ["notifications"], summary: "Eigene Einstellungen je Ereignis" } }, async (req) => {
    const p = requirePrincipal(req);
    const { rows } = await db.asPrincipal(p, (c) => c.query("SELECT event, in_app, email FROM notification_preference"));
    return { value: eventsFor(p).map((e) => { const own = rows.find((r) => r.event === e.key); return { event: e.key, app: own?.in_app ?? e.app, email: e.mailable && (own?.email ?? e.email), mailable: e.mailable }; }) };
  });
  app.put("/api/v1/me/notification-preferences/:event", {
    schema: {
      tags: ["notifications"], summary: "Einstellung für ein Ereignis sichern", params: { type: "object", required: ["event"], properties: { event: { type: "string", enum: NOTIFICATION_EVENTS.map((e) => e.key) } } },
      body: { type: "object", required: ["app", "email"], additionalProperties: false, properties: { app: { type: "boolean" }, email: { type: "boolean" } } },
    },
  }, async (req, reply) => {
    const p = requirePrincipal(req);
    const event = eventsFor(p).find((e) => e.key === (req.params as { event: string }).event);
    if (!event) throw new AppError(404, "NOT_FOUND");
    const b = req.body as { app: boolean; email: boolean };
    await db.asPrincipal(p, (c) => c.query(
      `INSERT INTO notification_preference (tenant_id, user_id, event, in_app, email) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (tenant_id, user_id, event) DO UPDATE SET in_app = excluded.in_app, email = excluded.email`, [p.tenantId, p.userId, event.key, b.app, event.mailable && b.email]));
    return reply.code(204).send();
  });
}
