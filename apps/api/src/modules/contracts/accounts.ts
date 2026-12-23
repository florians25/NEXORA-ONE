import { add, compare, isZero, negate, subtract, type EntryType } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";

export interface Account {
  id: string; partner_id: string; contract_id: string; name: string; unit: "money" | "time"; valid_from: string; valid_to: string | null; active: boolean;
  planned_amount: string | null; grant_amount: string | null; grant_interval_months: number; overdraft_rule: "bill" | "allow" | "block"; overdraft_limit: string; overage_price: string | null;
  rollover_rule: "keep" | "limit" | "expire"; rollover_limit: string | null; rollover_clause: string; low_balance: string | null; version: number;
}
export interface DocumentRef { type: string; id: string | null; label: string }
export interface EntryInput {
  type: EntryType; amount?: string; reserved?: string; key: string; rule: string; bookedOn: string;
  serviceFrom?: string | null; serviceTo?: string | null; document?: DocumentRef | undefined; detail?: object; note?: string; originId?: string | null; approvedBy?: string;
}

/** Sperrt das Konto bis zum Ende der Transaktion und liefert die Salden aus dem Journal. */
export async function lockAccount(c: Client, id: string): Promise<Account & { balance: string; reserved: string; free: string }> {
  const a = (await c.query("SELECT a.*, a.valid_from::text AS valid_from, a.valid_to::text AS valid_to FROM contract_account a WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!a) throw new AppError(404, "NOT_FOUND");
  const s = (await c.query("SELECT coalesce(sum(amount), 0)::numeric(14,2) AS balance, coalesce(sum(reserved), 0)::numeric(14,2) AS reserved FROM contract_entry WHERE account_id = $1", [id])).rows[0];
  return { ...a, ...s, free: subtract(s.balance, s.reserved) };
}
export const usableOn = (a: Account, day: string) => a.active && a.valid_from <= day && (!a.valid_to || a.valid_to >= day);

/** Bucht ins Journal. Derselbe Schlüssel wirkt nur einmal; eine abweichende Wiederholung ist ein Fehler. */
export async function postEntry(c: Client, p: Principal, a: Pick<Account, "id" | "partner_id" | "contract_id">, e: EntryInput): Promise<{ id: string; created: boolean }> {
  await c.query("SELECT 1 FROM contract_account WHERE id = $1 FOR UPDATE", [a.id]);
  const known = (await c.query("SELECT id, type, amount, reserved FROM contract_entry WHERE account_id = $1 AND key = $2", [a.id, e.key])).rows[0];
  if (known) {
    if (known.type !== e.type || compare(known.amount, e.amount ?? "0") || compare(known.reserved, e.reserved ?? "0")) throw new AppError(409, "DUPLICATE");
    return { id: known.id, created: false };
  }
  const { rows } = await c.query(
    `INSERT INTO contract_entry (tenant_id, partner_id, contract_id, account_id, type, amount, reserved, key, rule, booked_on, service_from, service_to, document_type, document_id, document_label, detail, note, origin_id, approved_by_name)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING id`,
    [p.tenantId, a.partner_id, a.contract_id, a.id, e.type, e.amount ?? "0", e.reserved ?? "0", e.key, e.rule, e.bookedOn, e.serviceFrom ?? null, e.serviceTo ?? null,
      e.document?.type ?? "", e.document?.id ?? null, e.document?.label ?? "", JSON.stringify(e.detail ?? {}), e.note ?? "", e.originId ?? null, e.approvedBy ?? ""]);
  return { id: rows[0].id, created: true };
}

export interface Credit {
  accountId: string;
  /** Netto-Guthaben; Umsatzsteuer und Zahlung bleiben Ereignisse des Finanzmoduls */
  amount: string;
  /** Beleg, der das Guthaben begründet, z. B. { type: "payment", id, label: "ZE-100012" } */
  document: DocumentRef;
  /** eindeutig je Beleg und Teilzahlung; Wiederholung bucht nicht erneut */
  key: string;
  bookedOn: string;
  type?: "opening" | "payment";
  grossAmount?: string | null; taxAmount?: string | null;
  note?: string; approvedBy?: string;
}
/** Lädt ein Vertragskonto auf. Schnittstelle für den Zahlungseingang des Finanzmoduls; idempotent über `key`, Teilzahlungen einzeln. */
export async function creditAccount(c: Client, p: Principal, x: Credit): Promise<{ id: string; created: boolean }> {
  if (compare(x.amount, "0") <= 0) throw new AppError(422, "INVALID_VALUE");
  const a = await lockAccount(c, x.accountId);
  return postEntry(c, p, a, {
    type: x.type ?? "payment", amount: x.amount, key: x.key, rule: x.type === "opening" ? "opening_balance" : "payment_received", bookedOn: x.bookedOn, document: x.document,
    detail: { gross: x.grossAmount ?? null, tax: x.taxAmount ?? null }, ...(x.note ? { note: x.note } : {}), ...(x.approvedBy ? { approvedBy: x.approvedBy } : {}),
  });
}

/** Stornobuchung zur Ursprungsbuchung; je Buchung höchstens eine. */
export async function reverseEntry(c: Client, p: Principal, entryId: string, bookedOn: string, note: string, approvedBy = ""): Promise<string> {
  const o = (await c.query("SELECT *, service_from::text AS service_from, service_to::text AS service_to FROM contract_entry WHERE id = $1", [entryId])).rows[0];
  if (!o) throw new AppError(404, "NOT_FOUND");
  if (o.type === "reversal") throw new AppError(409, "TRANSITION_INVALID");
  const entry = await postEntry(c, p, { id: o.account_id, partner_id: o.partner_id, contract_id: o.contract_id }, {
    type: "reversal", amount: negate(o.amount), reserved: negate(o.reserved), key: `reversal/${o.id}`, rule: "reversal", bookedOn, serviceFrom: o.service_from, serviceTo: o.service_to,
    document: { type: o.document_type, id: o.document_id, label: o.document_label }, detail: { reverses: o.type }, note, originId: o.id, approvedBy,
  });
  if (!entry.created) throw new AppError(409, "DUPLICATE");
  return entry.id;
}

/** Noch gehaltene Reservierung eines Vorgangs. */
export async function reservedFor(c: Client, accountId: string, documentId: string): Promise<string> {
  return (await c.query("SELECT coalesce(sum(reserved), 0)::numeric(14,2) AS n FROM contract_entry WHERE account_id = $1 AND document_id = $2", [accountId, documentId])).rows[0].n;
}
/** Löst eine Reservierung höchstens bis zum Verbrauch auf. */
export async function releaseFor(c: Client, p: Principal, a: Account, document: DocumentRef, wanted: string, key: string, bookedOn: string, source?: object): Promise<string> {
  if (!document.id) return "0.00";
  const held = await reservedFor(c, a.id, document.id);
  const amount = compare(held, wanted) > 0 ? wanted : held;
  if (isZero(amount) || compare(amount, "0") < 0) return "0.00";
  await postEntry(c, p, a, { type: "release", reserved: negate(amount), key, rule: "reservation_used", bookedOn, document, detail: source ?? {} });
  return add(amount);
}
