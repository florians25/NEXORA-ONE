import { randomBytes } from "node:crypto";
import { Resolver } from "node:dns/promises";
import type { FastifyInstance } from "fastify";
import { isEmail, judgeDmarc, judgeSpf, providerByDomain, providerByMx, singleLine, type DnsVerdict, type MailServer } from "@nexora/domain";
import type { Config } from "../../config.ts";
import type { Database } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { imapClient } from "./inbound.ts";
import { describe, PermanentError } from "./jobs.ts";
import { domainOf, isBound, loadSettings, seal, smtpTransport, type MailSettings } from "./mail.ts";
import { accessFor, type MailAccess } from "./oauth.ts";
import { assertVersion, publicSettings, saveSettings, type SettingsBody } from "./settings.ts";

// Geführte Einrichtung: Adresse und Kennwort genügen, wenn der Anbieter bekannt ist. Gesichert wird erst, was sich anmelden konnte.

/** Fragen an das DNS; austauschbar, damit Tests ohne Netz laufen */
const resolver = new Resolver({ timeout: 3_000, tries: 2 });
export const mailDns = {
  mx: async (domain: string) => (await resolver.resolveMx(domain)).sort((a, b) => a.priority - b.priority).map((r) => r.exchange),
  txt: async (domain: string) => (await resolver.resolveTxt(domain)).map((parts) => parts.join("")),
  srv: async (name: string) => (await resolver.resolveSrv(name)).sort((a, b) => a.priority - b.priority).filter((r) => r.name && r.name !== ".").map((r) => ({ host: r.name, port: r.port })),
};
/** Wartezeiten des Prüfwegs in Millisekunden */
export const checkTiming = { every: 2_000, arrive: 40_000, tagged: 8_000 };

const NO_ENTRY = new Set(["ENOTFOUND", "ENODATA"]);
async function records(domain: string, judge: (r: string[]) => DnsVerdict): Promise<DnsVerdict> {
  try { return judge(await mailDns.txt(domain)); } catch (e) { return NO_ENTRY.has((e as { code?: string }).code ?? "") ? judge([]) : "unknown"; }
}

async function suggest(address: string) {
  const domain = domainOf(address);
  const known = providerByDomain(domain) ?? providerByMx(await mailDns.mx(domain).catch(() => []));
  if (known) return { found: true, name: known.name, oauth: known.oauth ?? null, smtp: known.smtp ?? null, imap: known.imap ?? null };
  // Sonst sagt die Domain vielleicht selbst, wo ihre Server stehen (RFC 6186, RFC 8314)
  const ask = async (service: string): Promise<MailServer | null> => { const [r] = await mailDns.srv(`_${service}._tcp.${domain}`).catch(() => []); return r ? { ...r, security: "tls" } : null; };
  const [smtp, imap] = await Promise.all([ask("submissions"), ask("imaps")]);
  return { found: Boolean(smtp && imap), name: "", oauth: null, smtp, imap };
}

type Problem = "MAIL_LOGIN" | "MAIL_HOST" | "MAIL_CONNECT" | "MAIL_CERTIFICATE" | "MAIL_BLOCKED" | "MAIL_REFUSED";
export function problemOf(error: unknown): Problem {
  const e = error as { code?: string; responseCode?: number; authenticationFailed?: boolean; message?: string; cause?: { code?: string } };
  const code = `${e.code ?? ""} ${e.cause?.code ?? ""}`, text = `${code} ${e.message ?? ""}`;
  if (error instanceof PermanentError) return "MAIL_BLOCKED";
  if (e.authenticationFailed || code.includes("EAUTH") || e.responseCode === 535) return "MAIL_LOGIN";
  if (/ENOTFOUND|EAI_AGAIN|ENODATA/.test(code)) return "MAIL_HOST";
  if (/CERT|SELF_SIGNED|ALTNAME|UNABLE_TO_/i.test(text)) return "MAIL_CERTIFICATE";
  if ((e.responseCode ?? 0) >= 500) return "MAIL_REFUSED";
  return "MAIL_CONNECT";
}

const address = { type: "string", minLength: 3, maxLength: 254 } as const;
const host = { type: "string", maxLength: 253 } as const, port = { type: "integer", minimum: 1, maximum: 65535 } as const, security = { type: "string", enum: ["tls", "starttls", "none"] } as const;
const server = { type: "object", additionalProperties: false, required: ["host", "port", "security"], properties: { host, port, security } } as const;
interface SetupBody { address: string; password: string; user?: string; fromName?: string; inbound: boolean; smtp: { host: string; port: number; security: string }; imap?: { host: string; port: number; security: string } }

type State = "ok" | "warning" | "error" | "skipped";
interface Finding { key: "smtp" | "imap" | "arrival" | "tagged" | "spf" | "dkim" | "dmarc" | "sender"; state: State; code: string; value: string }
const DNS_STATE: Record<DnsVerdict, State> = { ok: "ok", missing: "error", several: "error", open: "error", monitor: "warning", unknown: "skipped" };

const headersOf = (raw: Buffer | undefined, name: string) => {
  const text = (raw?.toString("latin1") ?? "").replace(/\r?\n[ \t]+/g, " ");
  return text.split(/\r?\n/).filter((l) => l.toLowerCase().startsWith(`${name}:`)).map((l) => l.slice(name.length + 1).trim());
};
/** Name des Servers, der ganz oben über die Echtheit entschieden hat; leer, wenn DMARC dort nicht vorkommt */
const judgeName = (raw: Buffer | undefined) => {
  const value = headersOf(raw, "authentication-results")[0] ?? "", name = value.split(";")[0]!.trim().split(/\s+/)[0]!.toLowerCase();
  return /(^|[;\s])dmarc=/i.test(value) && /^[a-z0-9.-]+$/.test(name) ? name : "";
};

/** Schickt zwei Nachrichten an das eigene Postfach, eine davon mit Zusatz in der Adresse, und wartet auf sie. */
async function roundTrip(s: MailSettings, config: Config, access: MailAccess | undefined) {
  const [local, domain] = [s.inbound_address.slice(0, s.inbound_address.lastIndexOf("@")), domainOf(s.inbound_address)];
  // So lang wie der echte Ticketbezug, aber nie mit ihm zu verwechseln
  const tag = "pruefung".padEnd(44, "0"), fits = local.length + tag.length + 1 <= 64;
  const id = () => `<${randomBytes(12).toString("hex")}.pruefung@${domainOf(s.from_address)}>`;
  const plain = { id: id(), to: s.inbound_address }, tagged = { id: id(), to: `${local}+${tag}@${domain}` };
  const client = await imapClient(s, config, access);
  try {
    await client.connect();
    const lock = await client.getMailboxLock(s.imap_folder, { readOnly: true });
    try {
      const next = client.mailbox ? client.mailbox.uidNext : 1, names: string[] = [];
      for await (const m of client.fetch(`${Math.max(1, next - 30)}:*`, { uid: true, headers: ["authentication-results"] }, { uid: true })) if (m.uid < next) names.push(judgeName(m.headers));
      const transport = await smtpTransport(s, config, access);
      let taggedRefused = !fits;
      try {
        const send = (m: { id: string; to: string }) => transport.sendMail({
          from: { name: s.from_name, address: s.from_address }, to: m.to, messageId: m.id, subject: "Nexora One: Prüfung des Postfachs",
          text: "Diese Nachricht prüft den Weg vom Versand bis in Ihr Postfach. Sie können sie löschen.", headers: { "Auto-Submitted": "auto-generated" },
        });
        await send(plain);
        if (fits) await send(tagged).catch(() => { taggedRefused = true; });
      } finally { transport.close(); }
      const started = Date.now();
      let arrived: number | null = null, withTag = false, raw: Buffer | undefined;
      const over = () => Date.now() - started > (arrived === null ? checkTiming.arrive : arrived + checkTiming.tagged);
      while (!(arrived !== null && (withTag || taggedRefused)) && !over()) {
        await new Promise((done) => { setTimeout(done, checkTiming.every); });
        await client.noop();
        for await (const m of client.fetch(`${next}:*`, { uid: true, envelope: true, headers: ["authentication-results", "dkim-signature"] }, { uid: true })) {
          if (m.uid < next) continue; // „n:*“ liefert immer mindestens die letzte Nachricht
          if (m.envelope?.messageId === plain.id && arrived === null) { arrived = Date.now() - started; raw = m.headers; }
          if (m.envelope?.messageId === tagged.id) withTag = true;
        }
      }
      // Nur vorschlagen, wenn dieser Name durchgängig über den letzten Nachrichten steht
      const judged = names.filter(Boolean), trusted = judged.length >= 3 && judged.every((n) => n === judged[0]) && judged.length * 2 >= names.length ? judged[0]! : "";
      const signed = headersOf(raw, "dkim-signature").map((h) => /(?:^|;)\s*d\s*=\s*([^;\s]+)/i.exec(h)?.[1]?.toLowerCase() ?? "");
      return { arrived, withTag, signed, trusted };
    } finally { lock.release(); }
  } finally { await client.logout().catch(() => client.close()); }
}

export function setupRoutes(app: FastifyInstance, { db, config }: { db: Database; config: Config }) {
  const tags = ["communication"], limit = (max: number) => ({ permission: "tenant.write", rateLimit: { max, timeWindow: "1 minute" } });

  app.post("/api/v1/communication/setup/suggest", {
    config: limit(30), schema: { tags, summary: "Serverdaten zu einer E-Mail-Adresse vorschlagen; fragt nur das DNS", body: { type: "object", additionalProperties: false, required: ["address"], properties: { address } } },
  }, async (req) => {
    const mail = (req.body as { address: string }).address.trim();
    if (!isEmail(mail)) throw validationError([{ field: "address", code: "INVALID_EMAIL" }]);
    return suggest(mail);
  });

  app.post("/api/v1/communication/setup", {
    config: limit(10),
    schema: {
      tags, summary: "Postfach einrichten: erst anmelden, dann sichern. Neu eingerichtet gehen alle E-Mails nur an die eigene Adresse; verlangt If-Match",
      body: { type: "object", additionalProperties: false, required: ["address", "password", "inbound", "smtp"], properties: { address, password: { type: "string", minLength: 1, maxLength: 500 }, user: { type: "string", maxLength: 254 }, fromName: { type: "string", maxLength: 200 }, inbound: { type: "boolean" }, smtp: server, imap: server } },
    },
  }, async (req) => {
    const p = requirePrincipal(req), b = req.body as SetupBody, mail = singleLine(b.address, 254), user = singleLine(b.user ?? "", 254) || mail;
    const { before, me } = await db.asPrincipal(p, async (c) => ({ before: await loadSettings(c), me: (await c.query("SELECT email FROM app_user WHERE id = $1", [p.userId])).rows[0].email as string }));
    assertVersion(req.headers["if-match"], before.version);
    const missing = [...(isEmail(mail) ? [] : [{ field: "address", code: "INVALID_EMAIL" }]), ...(b.smtp.host.trim() ? [] : [{ field: "smtpHost", code: "REQUIRED" }]), ...(!b.inbound || b.imap?.host.trim() ? [] : [{ field: "imapHost", code: "REQUIRED" }])];
    if (missing.length) throw validationError(missing);
    const { version: _v, smtpPasswordSet: _s, imapPasswordSet: _i, suspended, ...current } = publicSettings(before, config) as Record<string, unknown>;
    const live = before.mode === "live" && !suspended;
    const body = {
      ...current, authMethod: "password", mode: live ? "live" : "redirect", redirectTo: before.redirect_to || me,
      fromAddress: mail, fromName: singleLine(b.fromName ?? "", 200) || before.from_name, smtpHost: singleLine(b.smtp.host, 253), smtpPort: b.smtp.port, smtpSecurity: b.smtp.security, smtpUser: user, smtpPassword: b.password,
      inboundEnabled: b.inbound,
      ...(b.inbound ? { inboundAddress: mail, imapHost: singleLine(b.imap!.host, 253), imapPort: b.imap!.port, imapSecurity: b.imap!.security, imapUser: user, imapPassword: b.password, imapFolder: before.imap_folder || "INBOX" } : {}),
    } as unknown as SettingsBody;
    const secret = (kind: "smtp" | "imap") => seal(b.password, p.tenantId, kind, config);
    const trial = {
      ...before, auth_method: "password", smtp_host: body.smtpHost, smtp_port: b.smtp.port, smtp_security: b.smtp.security, smtp_user: user, smtp_password: secret("smtp"),
      ...(b.inbound ? { imap_host: body.imapHost, imap_port: b.imap!.port, imap_security: b.imap!.security, imap_user: user, imap_password: secret("imap") } : {}),
    } as MailSettings;
    const attempt = async (kind: "smtp" | "imap", run: () => Promise<void>) => {
      try { await run(); return []; } catch (e) {
        const code = problemOf(e);
        req.log.info({ kind, reason: describe(e) }, "Postfach einrichten: Anmeldung fehlgeschlagen");
        return [{ field: code === "MAIL_LOGIN" ? "password" : `${kind}Host`, code }];
      }
    };
    const problems = (await Promise.all([
      attempt("smtp", async () => { const t = await smtpTransport(trial, config); try { await t.verify(); } finally { t.close(); } }),
      ...(b.inbound ? [attempt("imap", async () => {
        const c = await imapClient(trial, config);
        try { await c.connect(); await c.status(body.imapFolder as string, { messages: true }); } finally { await c.logout().catch(() => c.close()); }
      })] : []),
    ])).flat();
    if (problems.length) throw validationError(problems.filter((x, i) => problems.findIndex((y) => y.field === x.field) === i));
    return db.asPrincipal(p, (c) => saveSettings(c, p, config, body, before.version));
  });

  app.post("/api/v1/communication/check", {
    config: limit(10), schema: { tags, summary: "Gesichertes Postfach prüfen: Anmeldung, Weg einer Nachricht ins eigene Postfach und DNS der Absenderdomain. Sendet nur an sich selbst" },
  }, async (req) => {
    const s = await db.asPrincipal(requirePrincipal(req), loadSettings), out: Finding[] = [];
    if (!s.from_address || (s.auth_method === "password" && !s.smtp_host)) throw new AppError(409, "MAIL_NOT_SET_UP");
    if (!isBound(s, config)) throw new AppError(409, "MAIL_SUSPENDED");
    const add = (key: Finding["key"], state: State, code: string = state, value = "") => { out.push({ key, state, code, value }); };
    const attempt = async (key: "smtp" | "imap", run: () => Promise<unknown>) => { try { await run(); add(key, "ok"); return true; } catch (e) { add(key, "error", problemOf(e), describe(e)); return false; } };
    let access: MailAccess | undefined;
    const signedIn = await attempt("smtp", async () => { access = await accessFor(db, s, config); const t = await smtpTransport(s, config, access); try { await t.verify(); } finally { t.close(); } });
    let recommend: { plusAddressing?: boolean; trustedAuthserv?: string } = {}, signed: string[] | null = null;
    if (!s.inbound_enabled) add("imap", "skipped");
    else if (await attempt("imap", async () => { const c = await imapClient(s, config, access); try { await c.connect(); await c.status(s.imap_folder, { messages: true }); } finally { await c.logout().catch(() => c.close()); } }) && signedIn) {
      try {
        const way = await roundTrip(s, config, access);
        if (way.arrived === null) add("arrival", "error", "missing");
        else {
          add("arrival", "ok", "ok", String(Math.max(1, Math.round(way.arrived / 1000))));
          add("tagged", way.withTag ? "ok" : "warning");
          signed = way.signed;
          recommend = { ...(way.withTag === s.plus_addressing ? {} : { plusAddressing: way.withTag }), ...(way.trusted && !s.trusted_authserv ? { trustedAuthserv: way.trusted } : {}) };
        }
      } catch (e) { add("arrival", "error", problemOf(e), describe(e)); }
    }
    const domain = domainOf(s.from_address), provider = providerByDomain(domain);
    if (provider) add("sender", "warning", "public", provider.name);
    else {
      const [spf, dmarc] = await Promise.all([records(domain, judgeSpf), records(`_dmarc.${domain}`, judgeDmarc)]);
      add("spf", DNS_STATE[spf], spf, domain);
      // Selbst zugestellte Nachrichten unterschreibt nicht jeder Anbieter; fehlt die Unterschrift, ist das nur ein Hinweis
      if (signed) { const own = signed.some((d) => d === domain || domain.endsWith(`.${d}`) || d.endsWith(`.${domain}`)); add("dkim", own ? "ok" : "warning", own ? "ok" : signed.length ? "foreign" : "missing", domain); }
      add("dmarc", DNS_STATE[dmarc], dmarc, domain);
    }
    return { mode: s.mode, version: s.version, findings: out, recommend };
  });

  app.post("/api/v1/communication/check/apply", {
    config: limit(10),
    schema: { tags, summary: "Vorschläge der Prüfung übernehmen; verlangt If-Match", body: { type: "object", additionalProperties: false, minProperties: 1, properties: { plusAddressing: { type: "boolean" }, trustedAuthserv: { type: "string", maxLength: 253 } } } },
  }, async (req) => {
    const p = requirePrincipal(req);
    return db.asPrincipal(p, async (c) => {
      const before = await loadSettings(c);
      assertVersion(req.headers["if-match"], before.version);
      const { version: _v, smtpPasswordSet: _s, imapPasswordSet: _i, suspended: _x, ...current } = publicSettings(before, config) as Record<string, unknown>;
      return saveSettings(c, p, config, { ...current, ...(req.body as object) } as unknown as SettingsBody, before.version);
    });
  });
}
