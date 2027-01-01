import { randomUUID } from "node:crypto";
import { add, cashSummary, compare, countedCash, isZero, negate, subtract } from "@nexora/domain";
import type { Config } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError, validationError } from "../../errors.ts";
import { buildInfo } from "../../version.ts";
import { actorName } from "../finance/base.ts";
import { loadIssuer } from "../letterhead.ts";
import { abortReceipt, beginReceipt, cashIn, finishReceipt, journal, lockRegister, openShift, requireShift, shiftData, sign, type Register } from "./core.ts";

// Kassentag: öffnen, Zwischenstand, zählen und abschließen

export async function openRegister(db: Database, config: Config, p: Principal, registerId: string) {
  const receiptId = await db.asPrincipal(p, async (c) => {
    const r = await lockRegister(c, registerId);
    if (await openShift(c, r.id)) return null;
    const training = r.mode === "training";
    // Der gezählte Bestand des letzten Abschlusses liegt noch in der Lade; eine neue Kasse beginnt leer
    const opening = (await c.query("SELECT counted_amount::text AS amount FROM cash_shift WHERE register_id = $1 AND training = $2 ORDER BY number DESC LIMIT 1", [r.id, training])).rows[0]?.amount ?? "0.00";
    const number = (await c.query("UPDATE cash_register SET last_shift = last_shift + 1 WHERE id = $1 RETURNING last_shift", [r.id])).rows[0].last_shift;
    const s = (await c.query("INSERT INTO cash_shift (tenant_id, register_id, number, training, opened_by_name, opening_amount) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *", [p.tenantId, r.id, number, training, await actorName(c, p), opening])).rows[0];
    const id = randomUUID(), receipt = await beginReceipt(c, p, r, s, id, "opening");
    await finishReceipt(c, p, r, receipt, { kind: "opening", hash: "", payments: [{ method: "cash", amount: opening }], lines: [{ businessCase: "Anfangsbestand", name: "Anfangsbestand", quantity: "1", net: opening, tax: "0.00", gross: opening, taxRate: "0", taxKey: 5 }] });
    return id;
  });
  if (receiptId) await sign(db, config, p, receiptId);
}

const pending = async (c: Client, shiftId: string) => (await c.query("SELECT id FROM cash_receipt WHERE shift_id = $1 AND tse_state = 'pending' AND status <> 'open' ORDER BY number", [shiftId])).rows.map((r) => r.id as string);

export async function closeRegister(db: Database, config: Config, p: Principal, registerId: string, b: { counted: string; note: string; denominations?: Record<string, number> }) {
  if (b.denominations && compare(countedCash(b.denominations), b.counted) !== 0) throw validationError([{ field: "denominations", code: "CASH_COUNT_SUM" }]);
  const counted = add(b.counted, "0.00");
  const first = await db.asPrincipal(p, async (c) => {
    const r = await lockRegister(c, registerId, false), s = await requireShift(c, r.id);
    // Was noch offen ist, wurde nie bezahlt
    for (const x of (await c.query("SELECT id FROM cash_receipt WHERE shift_id = $1 AND status = 'open' ORDER BY started_at", [s.id])).rows) await abortReceipt(c, r, x.id);
    const difference = subtract(counted, await cashIn(c, s.id));
    if (!isZero(difference)) {
      const id = randomUUID(), receipt = await beginReceipt(c, p, r, s, id, "difference"), missing = difference.startsWith("-");
      const number = await finishReceipt(c, p, r, receipt, { kind: "difference", hash: "", note: b.note, payments: [{ method: "cash", amount: difference }], lines: [{ businessCase: "DifferenzSollIst", name: missing ? "Fehlbetrag" : "Überschuss", quantity: "1", net: difference, tax: "0.00", gross: difference, taxRate: "0", taxKey: 5 }] });
      if (!s.training) await journal(c, p, r, id, number, missing ? "Fehlbetrag in der Kasse" : "Überschuss in der Kasse", missing ? ["cash_difference", "cash"] : ["cash", "cash_difference"], missing ? negate(difference) : difference);
    }
    return { shiftId: s.id, sign: await pending(c, s.id) };
  });
  for (const id of first.sign) await sign(db, config, p, id);
  await db.asPrincipal(p, async (c) => {
    const r = await lockRegister(c, registerId, false), s = await openShift(c, r.id);
    if (s?.id !== first.shiftId) throw new AppError(409, "CASH_SHIFT_CLOSED");
    if (compare(await cashIn(c, s.id), counted) !== 0) throw new AppError(409, "CASH_SHIFT_CHANGED");
    const differences = (await c.query("SELECT coalesce(sum(gross), 0)::text AS amount FROM cash_receipt WHERE shift_id = $1 AND kind = 'difference'", [s.id])).rows[0].amount;
    await c.query("UPDATE cash_shift SET closed_at = now(), closed_by_name = $2, counted_amount = $3, expected_amount = $4, note = $5, master = $6, denominations = $7 WHERE id = $1",
      [s.id, await actorName(c, p), counted, subtract(counted, differences), b.note.trim(), JSON.stringify(await master(c, p, r)), b.denominations ? JSON.stringify(b.denominations) : null]);
  });
  return first.shiftId;
}

export interface Master {
  company: { name: string; street: string; postalCode: string; city: string; country: string; taxNumber: string; vatId: string };
  register: { code: string; name: string; serial: string; software: string }; tse: Partial<import("./tse.ts").TseInfo> | null;
}
/** Stammdaten im Augenblick des Abschlusses */
async function master(c: Client, p: Principal, r: Register): Promise<Master> {
  const i = await loadIssuer(c, p);
  return {
    company: { name: i.name, street: i.street, postalCode: i.postalCode, city: i.city, country: i.country, taxNumber: i.taxNumber, vatId: i.vatId },
    register: { code: r.code, name: r.name, serial: r.serial_number, software: buildInfo.version }, tse: r.tse_ready ? r.tse_info : null,
  };
}

export async function viewShift(c: Client, id: string) {
  const s = (await c.query(
    `SELECT s.id, s.register_id AS "registerId", s.number, s.training, s.opened_at AS "openedAt", s.opened_by_name AS "openedBy", s.opening_amount::text AS opening, s.closed_at AS "closedAt", s.closed_by_name AS "closedBy", s.expected_amount::text AS expected, s.counted_amount::text AS counted, s.note, s.denominations,
       r.code AS "registerCode", r.name AS "registerName", r.serial_number AS "registerSerial" FROM cash_shift s JOIN cash_register r ON r.id = s.register_id WHERE s.id = $1`, [id])).rows[0];
  if (!s) throw new AppError(404, "NOT_FOUND");
  const data = await shiftData(c, id), sums = cashSummary(data.lines, data.payments);
  const n = (await c.query("SELECT count(*) FILTER (WHERE kind = 'sale' AND status = 'finished')::int AS sales, count(*) FILTER (WHERE kind IN ('void', 'return'))::int AS voids, count(*) FILTER (WHERE status = 'aborted')::int AS aborted, count(*) FILTER (WHERE tse_state = 'failed')::int AS unsigned, min(number) AS first, max(number) AS last FROM cash_receipt WHERE shift_id = $1", [id])).rows[0];
  return { ...s, counts: n, summary: sums, expected: s.expected ?? sums.cash, difference: s.counted === null ? null : subtract(s.counted, s.expected) } as ShiftView;
}
export interface ShiftView {
  id: string; registerId: string; registerCode: string; registerName: string; registerSerial: string; number: number; training: boolean; openedAt: Date; openedBy: string; opening: string; closedAt: Date | null; closedBy: string; expected: string; counted: string | null; difference: string | null; note: string; /** Stück je Centwert */ denominations: Record<string, number> | null;
  counts: { sales: number; voids: number; aborted: number; unsigned: number; first: number | null; last: number | null }; summary: ReturnType<typeof cashSummary>;
}
