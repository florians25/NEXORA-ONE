import { randomInt, randomUUID } from "node:crypto";
import { add } from "@nexora/domain";
import { decrypt, encrypt, sha256 } from "../../crypto.ts";
import type { Config } from "../../config.ts";
import { AppError } from "../../errors.ts";
import { outbound, OutboundError } from "../../outbound.ts";

// Anbindung der technischen Sicherheitseinrichtung: fiskaly SIGN DE V2 (Beschreibung 2.2.3 des Anbieters).
// Geprüft gegen einen Ersatzserver mit denselben Pfaden und Feldern, nicht gegen den echten Dienst.
// Ohne Zugang gibt es keine Signatur; nichts hier erzeugt eine eigene.

export const TSE_URL = "https://kassensichv-middleware.fiskaly.com";
export interface TseAccess { key: string; secret: string }
/** Öffentliche Angaben der TSE für Beleg und Kassenexport */
export interface TseInfo { serial: string; algorithm: string; timeFormat: string; encoding: string; publicKey: string; certificate: string; certification: string }
export interface TseSignature { number: string; startedAt: Date; finishedAt: Date; counter: string; signature: string; qr: string }
export type TseReceiptType = "RECEIPT" | "TRAINING" | "ABORT";
export interface TseContent { type: TseReceiptType; vat: { taxKey: number; amount: string }[]; payments: { method: string; amount: string }[] }

const context = (tenantId: string) => `cash-tse:${tenantId}`;
export const sealTse = (value: string, tenantId: string, config: Config) => encrypt(value, config.encryptionKey, context(tenantId));
export const openTse = (value: string, tenantId: string, config: Config) => decrypt(value, config.encryptionKey, context(tenantId));

/** Fehler der TSE ohne Zugangsdaten; der Text ist für Betrieb und Protokoll. */
export class TseError extends Error {
  /** falscher Zugang oder falsche Angabe: ein neuer Versuch hilft nicht */
  refused: boolean;
  constructor(message: string, refused = false) { super(message.slice(0, 200)); this.refused = refused; }
}
type Json = Record<string, unknown>;
const tokens = new Map<string, { value: string; environment: string; until: number }>();

async function send(config: Config, method: string, path: string, body: object | undefined, token: string | null, timeoutMs: number, maxBytes?: number) {
  try {
    return await outbound(config, `${config.tseUrl ?? TSE_URL}/api/v2${path}`, {
      method, timeoutMs, ...(maxBytes ? { maxBytes } : {}), headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (e) { throw new TseError(e instanceof OutboundError ? e.message : "TSE nicht erreichbar"); }
}
function read(res: { status: number; body: string }): Json {
  let data: Json = {};
  try { data = JSON.parse(res.body) as Json; } catch { /* Fehlerseite eines Vorschaltservers */ }
  if (res.status >= 200 && res.status < 300 && data && typeof data === "object") return data;
  throw new TseError(`TSE antwortet mit ${res.status}${typeof data?.code === "string" ? ` (${data.code})` : ""}`, res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429);
}

async function signIn(config: Config, access: TseAccess, timeoutMs = 10_000): Promise<{ value: string; environment: string }> {
  const key = sha256(`${access.key}\n${access.secret}`), known = tokens.get(key);
  if (known && known.until > Date.now()) return known;
  const data = read(await send(config, "POST", "/auth", { api_key: access.key, api_secret: access.secret }, null, timeoutMs));
  const claims = data.access_token_claims as { env?: unknown } | undefined, seconds = Number(data.access_token_expires_in ?? 0);
  if (typeof data.access_token !== "string") throw new TseError("Anmeldung an der TSE ohne Zugangsmarke");
  const token = { value: data.access_token, environment: claims?.env === "LIVE" ? "LIVE" : "TEST", until: Date.now() + Math.max(0, (Number.isFinite(seconds) ? seconds : 0) - 60) * 1000 };
  tokens.set(key, token);
  if (tokens.size > 200) tokens.delete(tokens.keys().next().value!);
  return token;
}
async function call(config: Config, access: TseAccess, method: string, path: string, body?: object, timeoutMs = 15_000): Promise<Json> {
  const token = await signIn(config, access, timeoutMs), res = await send(config, method, path, body, token.value, timeoutMs);
  if (res.status === 401) tokens.delete(sha256(`${access.key}\n${access.secret}`));
  return read(res);
}

const text = (v: unknown) => (typeof v === "string" ? v : "");
const infoOf = (t: Json): TseInfo => ({
  serial: text(t.serial_number), algorithm: text(t.signature_algorithm), timeFormat: text(t.signature_timestamp_format), encoding: text(t.transaction_data_encoding), publicKey: text(t.public_key), certificate: text(t.certificate), certification: text(t.bsi_certification_id),
});

export interface TseSetup { tseId: string | null; clientId: string | null; puk: string; pin: string }
/**
 * Richtet eine TSE ein oder setzt eine begonnene Einrichtung fort: anlegen, persönliche PIN setzen, in Betrieb nehmen, Kasse anmelden.
 * `keep` hält jeden Zwischenstand sofort fest: Die PUK nennt der Anbieter nur einmal.
 */
export async function setUpTse(config: Config, access: TseAccess, serialNumber: string, start: TseSetup, keep: (s: TseSetup) => Promise<void>): Promise<{ setup: TseSetup; environment: string; info: TseInfo }> {
  const { environment } = await signIn(config, access), s = { ...start };
  const save = () => keep({ ...s });
  if (!s.tseId) {
    const tseId = randomUUID(), made = await call(config, access, "PUT", `/tss/${tseId}`, {}, 60_000);
    s.tseId = tseId; s.puk = text(made.admin_puk);
    await save();
  }
  const path = `/tss/${s.tseId}`;
  let state = text((await call(config, access, "GET", path)).state);
  if (state === "CREATED") { state = text((await call(config, access, "PATCH", path, { state: "UNINITIALIZED" }, 60_000)).state); }
  if (state !== "UNINITIALIZED" && state !== "INITIALIZED") throw new TseError(`TSE ist im Zustand ${state || "unbekannt"}`, true);
  if (s.puk && !s.pin) {
    const pin = String(randomInt(10_000_000, 99_999_999));
    await call(config, access, "PATCH", `${path}/admin`, { admin_puk: s.puk, new_admin_pin: pin });
    s.pin = pin;
    await save();
  }
  if (!s.pin) throw new AppError(422, "TSE_PIN_REQUIRED");
  await call(config, access, "POST", `${path}/admin/auth`, { admin_pin: s.pin });
  try {
    if (state === "UNINITIALIZED") await call(config, access, "PATCH", path, { state: "INITIALIZED" }, 60_000);
    if (!s.clientId) {
      const clientId = randomUUID();
      await call(config, access, "PUT", `${path}/client/${clientId}`, { serial_number: serialNumber });
      s.clientId = clientId;
      await save();
    }
  } finally { await call(config, access, "POST", `${path}/admin/logout`, {}).catch(() => {}); }
  return { setup: s, environment, info: infoOf(await call(config, access, "GET", path)) };
}

export interface TseTarget { access: TseAccess; tseId: string; clientId: string }
/** Die Kennung des Belegs ist auch die des Vorgangs: Eine Wiederholung derselben Stufe erzeugt keine zweite Signatur. */
export const startTransaction = (config: Config, t: TseTarget, receiptId: string) =>
  call(config, t.access, "PUT", `/tss/${t.tseId}/tx/${receiptId}?tx_revision=1`, { state: "ACTIVE", client_id: t.clientId }, 6_000);

const VAT: Record<number, string> = { 1: "NORMAL", 2: "REDUCED_1", 5: "NULL", 6: "NULL" };
/** Nicht steuerbar und steuerfrei heißen bei der TSE beide „NULL“ und dürfen dort nur einmal stehen. */
const vatOf = (vat: TseContent["vat"]) => [...Map.groupBy(vat, (v) => VAT[v.taxKey]!)].map(([vat_rate, list]) => ({ vat_rate, amount: add(...list.map((v) => v.amount)) }));
export async function finishTransaction(config: Config, t: TseTarget, receiptId: string, revision: number, content: TseContent): Promise<TseSignature> {
  const x = await call(config, t.access, "PUT", `/tss/${t.tseId}/tx/${receiptId}?tx_revision=${revision}`, {
    state: "FINISHED", client_id: t.clientId,
    schema: { standard_v1: { receipt: {
      receipt_type: content.type, amounts_per_vat_rate: vatOf(content.vat),
      amounts_per_payment_type: content.payments.map((p) => ({ payment_type: p.method === "cash" ? "CASH" : "NON_CASH", amount: p.amount, currency_code: "EUR" })),
    } } },
  }, 8_000);
  const signature = (x.signature ?? {}) as Json, log = (x.log ?? {}) as Json, end = Number(x.time_end ?? log.timestamp);
  if (!text(signature.value) || !Number.isInteger(Number(x.number)) || !Number.isFinite(end)) throw new TseError("Antwort der TSE ohne Signatur");
  return { number: String(x.number), startedAt: new Date(Number(x.time_start) * 1000), finishedAt: new Date(end * 1000), counter: String(signature.counter), signature: text(signature.value), qr: text(x.qr_code_data) };
}

/** Prüfdaten der TSE (TAR): anstoßen, Stand abfragen, laden */
export const startTseExport = async (config: Config, t: TseTarget, from: Date, to: Date) => {
  const id = randomUUID(), seconds = (d: Date) => Math.floor(d.getTime() / 1000);
  await call(config, t.access, "PUT", `/tss/${t.tseId}/export/${id}?client_id=${t.clientId}&start_date=${seconds(from)}&end_date=${seconds(to)}`, {}, 30_000);
  return id;
};
export const tseExportState = async (config: Config, t: TseTarget, id: string) => { const x = await call(config, t.access, "GET", `/tss/${t.tseId}/export/${id}`); return { state: text(x.state), error: text(x.exception) }; };
export async function tseExportFile(config: Config, t: TseTarget, id: string): Promise<Buffer> {
  const token = await signIn(config, t.access), res = await send(config, "GET", `/tss/${t.tseId}/export/${id}/file`, undefined, token.value, 120_000, 200 * 1024 * 1024);
  if (res.status !== 200) read(res);
  return res.bytes;
}
