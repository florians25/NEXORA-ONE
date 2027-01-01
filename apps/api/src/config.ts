import { createPrivateKey } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { MailProvider, ProviderEndpoints } from "./modules/communication/oauth.ts";
import type { ApnsConfig } from "./modules/mobile/apns.ts";

/** Adresse im Portal für Kunden: unter /portal/ der Anwendung oder, getrennt betrieben, unter eigener Adresse */
export const portalUrl = (config: Pick<Config, "publicUrl" | "portalAddress">, route: string) =>
  config.portalAddress ? new URL(`/#/${route}`, config.portalAddress).href : new URL(`/portal/#/${route}`, config.publicUrl).href;
/** Adresse, unter der diese Instanz antwortet: Herkunft, Cookies, Passkeys und Firmenanmeldung richten sich danach */
export const siteUrl = (config: Config) => (config.site === "portal" ? config.portalAddress! : config.site === "pos" ? config.posAddress! : config.publicUrl);

/** Relative Pfade in .env beziehen sich auf das Repository, nicht auf das Arbeitsverzeichnis. */
const REPO_ROOT = resolve(import.meta.dirname, "../../..");

export interface Config {
  databaseUrl: string;
  encryptionKey: Buffer;
  publicUrl: URL;
  /** Eigene Adresse des Kundenportals (PORTAL_URL). Dann melden sich Kunden nur dort an und Mitarbeitende nur an publicUrl. */
  portalAddress?: URL | undefined;
  /** Hier hört die Portal-Schnittstelle, wenn portalAddress gesetzt ist; nur der Portaldienst darf sie erreichen */
  portalApiPort?: number;
  /** Eigene Adresse der Kasse (POS_URL); ohne sie liegt die Kasse unter /kasse/ der Anwendung */
  posAddress?: URL | undefined;
  /** Hier hört die Schnittstelle für den Kassendienst, wenn posAddress gesetzt ist */
  posApiPort?: number;
  /** "portal" oder "pos" = diese Instanz bedient nur den vorgelagerten Dienst des Kundenportals oder der Kasse */
  site?: "portal" | "pos";
  host: string;
  port: number;
  /** Adressen des Reverse-Proxys, z. B. "uniquelocal" oder CIDR; false = X-Forwarded-For ignorieren */
  trustProxy: string | false | ((address: string, hop: number) => boolean);
  webDist: string | undefined;
  /** Kundenportal unter /portal/; wird nur zusammen mit webDist ausgeliefert */
  portalDist?: string | undefined;
  /** Kasse unter /kasse/ */
  posDist?: string | undefined;
  logLevel: string;
  /** Pflichtangaben des Betreibers, im Portal vor und nach der Anmeldung verlinkt */
  legalLinks?: { imprint: string | null; privacy: string | null } | undefined;
  /** Hintergrundaufgaben in diesem Prozess ausführen */
  worker?: boolean;
  /** Mailserver in privaten Netzen und unverschlüsselte Verbindungen zulassen */
  mailPrivateHosts?: boolean;
  /** Ersatzserver für die Anmeldung am Postfach; nur Tests setzen sie, im Betrieb gelten die festen Adressen der Anbieter */
  mailOauthEndpoints?: Partial<Record<MailProvider, ProviderEndpoints>>;
  /** Ersatzserver für Microsoft Graph (Anmeldung und Abfrage); nur Tests setzen ihn, im Betrieb gelten die festen Adressen von Microsoft */
  graphEndpoints?: { login: string; graph: string };
  /** Ziele für Webhooks und KI im eigenen Netz als "host:port"; nur der Betreiber trägt sie ein */
  outboundPrivateHosts?: Set<string>;
  /** Ersatzserver für DNS-Prüfungen; nur Tests setzen ihn, im Betrieb gilt der Namensdienst des Servers */
  dnsServers?: string[];
  /** Ersatzserver für die Abfrage von USt-IdNrn.; nur Tests setzen ihn, im Betrieb gilt die Adresse des Bundeszentralamts */
  /** Ersatzserver für die TSE; nur Tests setzen ihn, im Betrieb gilt die Adresse des Anbieters */
  tseUrl?: string | undefined;
  /** Abweichende Adresse der Claude-API, z. B. ein eigenes Gateway */
  claudeUrl?: string | undefined;
  /** Anbieter der Firmenanmeldung in privaten Netzen und ohne TLS zulassen; nur für Tests und eigene Netze */
  ssoPrivateHosts?: boolean;
  /** Nachschlagen von TXT-Einträgen; Tests setzen eine eigene Antwort ein */
  resolveTxt?: (name: string) => Promise<string[][]>;
  storage?: StorageConfig;
  /** Zustandsdateien der Betriebsüberwachung (infra/); ohne Eintrag gibt es keine Angaben zu Sicherung und Speicherplatz */
  stateDir?: string | undefined;
  /** Hier hinterlegt ./nexora angekündigte und laufende Wartungen */
  maintenanceDir?: string | undefined;
  /** Kennzahlen auf eigenem Anschluss; ohne Eintrag gibt es ihn nicht */
  metrics?: { token: string; host: string; port: number } | undefined;
  /** Anfragen und Datenbankabfragen ab dieser Dauer protokollieren; 0 = aus */
  slowRequestMs?: number;
  /** Anfragen je Minute und Adresse; Anmeldung und andere heikle Wege haben eigene, feste Grenzen */
  requestsPerMinute?: number;
  slowQueryMs?: number;
  /** Mitteilungen an die App über Apple; ohne Eintrag registriert der Server keine Geräte */
  apns?: ApnsConfig | undefined;
  /** Prüfwerkzeuge für E-Rechnungen (infra/einvoice/fetch-validators.sh); ohne Eintrag bleibt jeder Beleg "nicht offiziell geprüft" */
  einvoiceTools?: { directory: string; java: string } | undefined;
}

export interface S3Config { endpoint: URL; region: string; bucket: string; accessKey: string; secretKey: string }
export interface StorageConfig {
  directory: string;
  maxBytes: number;
  /** gesetzt = neue Dateien gehen in den S3-kompatiblen Speicher */
  s3?: S3Config | undefined;
  /** clamd über TCP; ohne Eintrag gelten Dateien als ungeprüft */
  clamd?: { host: string; port: number } | undefined;
}

const requiredFrom = (env: NodeJS.ProcessEnv) => (name: string) => {
  const value = env[name];
  if (!value) throw new Error(`Umgebungsvariable ${name} fehlt (siehe .env.example)`);
  return value;
};

/** Dateiablage; auch die Demodaten brauchen nur diesen Teil. */
export function loadStorage(env: NodeJS.ProcessEnv = process.env): StorageConfig {
  const required = requiredFrom(env);
  return {
    directory: resolve(REPO_ROOT, env.ATTACHMENT_DIR || "data/attachments"),
    maxBytes: Number(env.ATTACHMENT_MAX_MB || 25) * 1024 * 1024,
    s3: env.S3_ENDPOINT
      ? { endpoint: new URL(env.S3_ENDPOINT), region: env.S3_REGION || "us-east-1", bucket: required("S3_BUCKET"), accessKey: required("S3_ACCESS_KEY"), secretKey: required("S3_SECRET_KEY") }
      : undefined,
    clamd: env.CLAMD_HOST ? { host: env.CLAMD_HOST, port: Number(env.CLAMD_PORT || 3310) } : undefined,
  };
}

/** Mitteilungen an die App: alle vier Angaben oder keine. Der Schlüssel (.p8) kommt als Datei oder, für Docker, base64-kodiert aus infra/.env. */
function loadApns(env: NodeJS.ProcessEnv): ApnsConfig | undefined {
  if (!env.APNS_KEY && !env.APNS_KEY_FILE) return undefined;
  const required = requiredFrom(env);
  const key = createPrivateKey(env.APNS_KEY ? Buffer.from(env.APNS_KEY, "base64") : readFileSync(resolve(REPO_ROOT, env.APNS_KEY_FILE!)));
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new Error("APNS_KEY bzw. APNS_KEY_FILE muss der Schlüssel (.p8) aus dem Apple-Entwicklerkonto sein");
  return { key, keyId: required("APNS_KEY_ID"), teamId: required("APNS_TEAM_ID"), topic: required("APNS_TOPIC") };
}

/** Zugang zu den Kennzahlen; ein kurzer Schlüssel wäre erratbar, deshalb startet die Anwendung dann nicht. */
function loadMetrics(env: NodeJS.ProcessEnv): Config["metrics"] {
  if (!env.METRICS_TOKEN) return undefined;
  if (!/^[\x21-\x7e]{32,}$/.test(env.METRICS_TOKEN)) throw new Error("METRICS_TOKEN braucht mindestens 32 Zeichen ohne Leerzeichen (openssl rand -hex 32)");
  return { token: env.METRICS_TOKEN, host: env.METRICS_HOST || "127.0.0.1", port: Number(env.METRICS_PORT || 9464) };
}
function milliseconds(env: NodeJS.ProcessEnv, name: string, preset: number): number {
  const value = Number(env[name] || preset);
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} muss eine Zahl in Millisekunden sein (0 = aus)`);
  return value;
}

/** Adresse eines Dienstes, der getrennt von der Anwendung läuft. Gleiche Adressen hieße gemeinsame Anmeldung, und die Trennung wäre dahin. */
function ownAddress(env: NodeJS.ProcessEnv, name: "PORTAL_URL" | "POS_URL", others: Record<string, URL | undefined>): URL | undefined {
  if (!env[name]) return undefined;
  const url = new URL(env[name]);
  if (env.NODE_ENV === "production" && url.protocol !== "https:" && url.hostname !== "localhost") throw new Error(`${name} muss in Produktion https verwenden`);
  for (const [other, taken] of Object.entries(others)) if (taken?.origin === url.origin) throw new Error(`${name} braucht eine andere Adresse oder einen anderen Port als ${other}`);
  return url;
}

function requestLimit(env: NodeJS.ProcessEnv): number {
  const value = Number(env.REQUESTS_PER_MINUTE || 1200);
  if (!Number.isInteger(value) || value < 100) throw new Error("REQUESTS_PER_MINUTE muss eine ganze Zahl ab 100 sein");
  return value;
}

function webLink(env: NodeJS.ProcessEnv, name: string): string | null {
  if (!env[name]) return null;
  const url = new URL(env[name]);
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error(`${name} muss mit https:// beginnen`);
  return url.href;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const required = requiredFrom(env);
  const encryptionKey = Buffer.from(required("APP_ENCRYPTION_KEY"), "base64");
  if (encryptionKey.length !== 32) throw new Error("APP_ENCRYPTION_KEY muss 32 Byte Base64 sein (openssl rand -base64 32)");
  const publicUrl = new URL(required("PUBLIC_URL"));
  if (env.NODE_ENV === "production" && publicUrl.protocol !== "https:" && publicUrl.hostname !== "localhost")
    throw new Error("PUBLIC_URL muss in Produktion https verwenden");
  const portalAddress = ownAddress(env, "PORTAL_URL", { PUBLIC_URL: publicUrl });
  return {
    databaseUrl: required("DATABASE_URL"),
    encryptionKey,
    publicUrl,
    portalAddress,
    portalApiPort: Number(env.PORTAL_API_PORT || 3001),
    posAddress: ownAddress(env, "POS_URL", { PUBLIC_URL: publicUrl, PORTAL_URL: portalAddress }),
    posApiPort: Number(env.POS_API_PORT || 3003),
    host: env.HOST ?? "127.0.0.1",
    port: Number(env.PORT ?? 3000),
    trustProxy: env.TRUST_PROXY || false,
    webDist: env.WEB_DIST ? resolve(REPO_ROOT, env.WEB_DIST) : undefined,
    portalDist: env.PORTAL_DIST ? resolve(REPO_ROOT, env.PORTAL_DIST) : undefined,
    posDist: env.POS_DIST ? resolve(REPO_ROOT, env.POS_DIST) : undefined,
    logLevel: env.LOG_LEVEL ?? "info",
    legalLinks: { imprint: webLink(env, "IMPRINT_URL"), privacy: webLink(env, "PRIVACY_URL") },
    worker: env.WORKER !== "off",
    mailPrivateHosts: env.MAIL_PRIVATE_HOSTS === "true",
    outboundPrivateHosts: new Set((env.OUTBOUND_PRIVATE_HOSTS ?? "").split(",").map((h) => h.trim()).filter(Boolean)),
    claudeUrl: env.CLAUDE_API_URL || undefined,
    ssoPrivateHosts: env.SSO_PRIVATE_HOSTS === "true",
    // Fehlen die Werkzeuge am angegebenen Ort, weist die Oberfläche die fehlende Prüfung aus
    einvoiceTools: env.EINVOICE_TOOLS_DIR && existsSync(resolve(REPO_ROOT, env.EINVOICE_TOOLS_DIR, "versions.json")) ? { directory: resolve(REPO_ROOT, env.EINVOICE_TOOLS_DIR), java: env.EINVOICE_JAVA || "java" } : undefined,
    storage: loadStorage(env),
    stateDir: env.STATE_DIR || undefined,
    maintenanceDir: env.MAINTENANCE_DIR || undefined,
    apns: loadApns(env),
    metrics: loadMetrics(env),
    requestsPerMinute: requestLimit(env),
    slowRequestMs: milliseconds(env, "SLOW_REQUEST_MS", 1000),
    slowQueryMs: milliseconds(env, "SLOW_QUERY_MS", 500),
  };
}
