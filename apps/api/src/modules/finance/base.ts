import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { localDay } from "@nexora/domain";
import type { Client, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";

// Gemeinsame Bausteine des Finanzmoduls

export const today = () => localDay(Date.now(), "Europe/Berlin");
export const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");

/** Legt eine unveränderliche Datei ab. */
export async function storeBlob(c: Client, p: Principal, name: string, mime: string, content: Buffer): Promise<{ id: string; sha256: string }> {
  const sha256 = hash(content);
  const { rows } = await c.query("INSERT INTO finance_file (tenant_id, name, mime, content, size, sha256) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [p.tenantId, name.slice(0, 200), mime, content, content.length, sha256]);
  return { id: rows[0].id, sha256 };
}
export interface Blob { name: string; mime: string; content: Buffer; sha256: string }
export async function loadBlob(c: Client, id: string | null): Promise<Blob> {
  const row = id && (await c.query("SELECT name, mime, content, sha256 FROM finance_file WHERE id = $1", [id])).rows[0];
  if (!row) throw new AppError(404, "NOT_FOUND");
  return row;
}
/** Fremde XML-Dateien nie im Browser darstellen: immer als Download ohne Typerkennung. */
export function sendBlob(reply: FastifyReply, file: { name: string; mime: string; content: Buffer }) {
  const inline = file.mime === "application/pdf" ? "inline" : "attachment";
  const ascii = file.name.normalize("NFKD").replace(/[^\x20-\x7e]/g, "").replace(/["\\]/g, "") || "datei";
  // PDF zeigt die eigene Oberfläche eingebettet; fremde Seiten dürfen das nicht
  if (inline === "inline") reply.header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; frame-ancestors 'self'");
  return reply.header("content-type", file.mime).header("content-disposition", `${inline}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.name)}`).header("x-content-type-options", "nosniff").send(file.content);
}
export const actorName = async (c: Client, p: Principal): Promise<string> => (p.userId ? (await c.query("SELECT display_name FROM app_user WHERE id = $1", [p.userId])).rows[0]?.display_name : null) ?? "System";
export const money = { type: "string", pattern: "^-?\\d{1,12}(\\.\\d{1,2})?$" } as const;
export const exactNumber = (scale: number) => ({ type: "string", pattern: `^-?\\d{1,10}(\\.\\d{1,${scale}})?$` }) as const;
export const percent = { type: "string", pattern: "^\\d{1,3}(\\.\\d{1,2})?$" } as const;
export const string = (maxLength: number) => ({ type: "string", maxLength }) as const;
export const oneOf = (values: readonly string[]) => ({ type: "string", enum: [...values] });
/** Teil einer Anfrage, der Datei-Rohdaten trägt */
export function bodyBuffer(req: FastifyRequest): Buffer {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new AppError(422, "FILE_EMPTY");
  return req.body;
}
