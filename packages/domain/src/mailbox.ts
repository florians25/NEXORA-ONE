// Postfach einrichten: Serverdaten bekannter Anbieter und Beurteilung der DNS-Einträge einer Absenderdomain. Ohne Netz und Datenbank.

export interface MailServer { host: string; port: number; security: "tls" | "starttls" }
export interface MailProvider {
  key: string; name: string;
  /** Adressen direkt beim Anbieter */
  domains: string[];
  /** Endungen der Posteingangsserver, an denen eigene Domains zu erkennen sind */
  mx: string[];
  smtp?: MailServer; imap?: MailServer;
  /** Der Servername ist der gefundene Posteingangsserver selbst (Hosting mit eigenem Server je Kunde) */
  ownHost?: boolean;
  /** Anmeldung nur über den Anbieter statt mit Kennwort */
  oauth?: "microsoft" | "google";
}
const tls = (host: string, port: number): MailServer => ({ host, port, security: "tls" });
const pair = (smtp: string, imap: string) => ({ smtp: tls(smtp, 465), imap: tls(imap, 993) });

/** Stand Dezember 2026, Quellen in docs/module/kommunikation.md; vorgeschlagene Werte prüft die Einrichtung immer durch Anmelden */
export const MAIL_PROVIDERS: MailProvider[] = [
  { key: "ionos", name: "IONOS", domains: [], mx: ["ionos.de", "kundenserver.de"], ...pair("smtp.ionos.de", "imap.ionos.de") },
  { key: "strato", name: "STRATO", domains: [], mx: ["rzone.de", "strato.de"], ...pair("smtp.strato.de", "imap.strato.de") },
  { key: "hetzner", name: "Hetzner", domains: [], mx: ["your-server.de"], ...pair("mail.your-server.de", "mail.your-server.de") },
  { key: "allinkl", name: "ALL-INKL.COM", domains: [], mx: ["kasserver.com"], ownHost: true },
  { key: "mailbox", name: "mailbox.org", domains: ["mailbox.org"], mx: ["mailbox.org"], ...pair("smtp.mailbox.org", "imap.mailbox.org") },
  { key: "maildotde", name: "mail.de", domains: ["mail.de"], mx: ["mail.de"], ...pair("smtp.mail.de", "imap.mail.de") },
  { key: "telekom", name: "Telekom", domains: ["t-online.de", "magenta.de"], mx: [], ...pair("securesmtp.t-online.de", "secureimap.t-online.de") },
  { key: "gmx", name: "GMX", domains: ["gmx.de", "gmx.net", "gmx.at", "gmx.ch"], mx: [], ...pair("mail.gmx.net", "imap.gmx.net") },
  { key: "webde", name: "WEB.DE", domains: ["web.de"], mx: [], ...pair("smtp.web.de", "imap.web.de") },
  { key: "microsoft", name: "Microsoft 365", domains: ["outlook.com", "outlook.de", "hotmail.com", "hotmail.de", "live.com", "live.de"], mx: ["mail.protection.outlook.com", "mx.microsoft"], oauth: "microsoft" },
  { key: "google", name: "Google", domains: ["gmail.com", "googlemail.com"], mx: ["google.com", "googlemail.com"], oauth: "google" },
];
const within = (host: string, suffix: string) => host === suffix || host.endsWith(`.${suffix}`);

export const providerByDomain = (domain: string) => MAIL_PROVIDERS.find((p) => p.domains.includes(domain.toLowerCase())) ?? null;
/** Anbieter zum Posteingangsserver mit der höchsten Priorität */
export function providerByMx(hosts: string[]): MailProvider | null {
  const host = hosts[0]?.toLowerCase().replace(/\.$/, "");
  const found = host ? MAIL_PROVIDERS.find((p) => p.mx.some((m) => within(host, m))) : undefined;
  return found ? (found.ownHost ? { ...found, ...pair(host!, host!) } : found) : null;
}

export type DnsVerdict = "ok" | "missing" | "several" | "open" | "monitor" | "unknown";
/** SPF: genau ein Eintrag, und er darf nicht jedem erlauben zu senden (RFC 7208, Abschnitte 3.2 und 4.5) */
export function judgeSpf(records: string[]): DnsVerdict {
  const spf = records.filter((r) => /^v=spf1(\s|$)/i.test(r.trim()));
  if (!spf.length) return "missing";
  if (spf.length > 1) return "several";
  return /(^|\s)\+?all(\s|$)/i.test(spf[0]!) ? "open" : "ok";
}
/** DMARC: genau ein Eintrag unter _dmarc; p=none beobachtet nur */
export function judgeDmarc(records: string[]): DnsVerdict {
  const dmarc = records.filter((r) => /^v=DMARC1\s*(;|$)/i.test(r.trim()));
  if (!dmarc.length) return "missing";
  if (dmarc.length > 1) return "several";
  return /;\s*p\s*=\s*(quarantine|reject)\b/i.test(dmarc[0]!) ? "ok" : "monitor";
}
