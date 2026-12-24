import { sign, type KeyObject } from "node:crypto";
import { connect, constants, type ClientHttp2Session, type SecureClientSessionOptions } from "node:http2";

/**
 * Versand über den Mitteilungsdienst von Apple (APNs, HTTP/2 mit Anmeldung durch ein signiertes Token).
 * Nach der öffentlichen Beschreibung umgesetzt und nur gegen einen eigenen HTTP/2-Server geprüft, nicht mit Apple.
 */
export interface ApnsConfig {
  key: KeyObject; keyId: string; teamId: string;
  /** Kennung der App (Bundle Identifier) */
  topic: string;
  /** Nur für Prüfungen: ersetzt die beiden Adressen von Apple */
  endpoint?: URL | undefined;
  tls?: SecureClientSessionOptions | undefined;
}
export interface PushMessage { token: string; environment: "sandbox" | "production"; id: string; payload: object; expiresAt: Date }
export type PushOutcome = { status: "sent" } | { status: "gone"; reason: string } | { status: "failed"; reason: string; permanent: boolean };

const HOSTS = { production: "https://api.push.apple.com", sandbox: "https://api.sandbox.push.apple.com" } as const;
/** Erlaubt sind 20 bis 60 Minuten je Token; häufigeres Erneuern lehnt der Dienst ab. */
const TOKEN_MINUTES = 40;
const TIMEOUT = 15_000;
const GONE = new Set(["BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered", "ExpiredToken"]);

const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
export function providerToken({ key, keyId, teamId }: Pick<ApnsConfig, "key" | "keyId" | "teamId">, now = Date.now()): string {
  const input = `${b64({ alg: "ES256", kid: keyId })}.${b64({ iss: teamId, iat: Math.floor(now / 1000) })}`;
  return `${input}.${sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

export class ApnsClient {
  private config: ApnsConfig;
  private sessions = new Map<string, ClientHttp2Session>();
  private bearer: { value: string; at: number } | undefined;
  constructor(config: ApnsConfig) { this.config = config; }

  private token() {
    if (!this.bearer || Date.now() - this.bearer.at > TOKEN_MINUTES * 60_000) this.bearer = { value: providerToken(this.config), at: Date.now() };
    return this.bearer.value;
  }
  /** Eine Verbindung je Umgebung, wie der Dienst es verlangt; sie hält den Prozess nicht am Leben. */
  private session(environment: PushMessage["environment"]): ClientHttp2Session {
    const origin = this.config.endpoint?.origin ?? HOSTS[environment];
    const open = this.sessions.get(origin);
    if (open && !open.closed && !open.destroyed) return open;
    const session = connect(origin, this.config.tls);
    const forget = () => { if (this.sessions.get(origin) === session) this.sessions.delete(origin); };
    session.on("error", forget).on("goaway", forget).on("close", forget);
    session.unref();
    this.sessions.set(origin, session);
    return session;
  }

  send(message: PushMessage): Promise<PushOutcome> {
    return new Promise((resolve, reject) => {
      const session = this.session(message.environment);
      const { HTTP2_HEADER_METHOD, HTTP2_HEADER_PATH, HTTP2_HEADER_STATUS } = constants;
      const stream = session.request({
        [HTTP2_HEADER_METHOD]: "POST", [HTTP2_HEADER_PATH]: `/3/device/${message.token}`, authorization: `bearer ${this.token()}`, "content-type": "application/json",
        "apns-topic": this.config.topic, "apns-push-type": "alert", "apns-priority": "10", "apns-id": message.id, "apns-expiration": String(Math.floor(message.expiresAt.getTime() / 1000)),
      });
      let status = 0, body = "";
      stream.setEncoding("utf8");
      stream.setTimeout(TIMEOUT, () => { stream.close(constants.NGHTTP2_CANCEL); reject(new Error("APNs: Zeitüberschreitung")); });
      stream.on("response", (headers) => { status = Number(headers[HTTP2_HEADER_STATUS]); });
      stream.on("data", (chunk: string) => { if (body.length < 4096) body += chunk; });
      stream.on("error", reject);
      stream.on("end", () => {
        if (status === 200) { resolve({ status: "sent" }); return; }
        let reason = "";
        try { reason = String((JSON.parse(body) as { reason?: unknown }).reason ?? ""); } catch { /* unten steht der Status */ }
        reason ||= `HTTP ${status}`;
        if (status === 410 || GONE.has(reason)) { resolve({ status: "gone", reason }); return; }
        if (status === 403) this.bearer = undefined; // beim nächsten Versuch neu unterschreiben
        resolve({ status: "failed", reason, permanent: status === 400 || status === 413 });
      });
      stream.end(JSON.stringify(message.payload));
    });
  }
  close() { for (const session of this.sessions.values()) session.close(); this.sessions.clear(); }
}
