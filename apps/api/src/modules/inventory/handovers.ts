import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Client, Database, Principal } from "../../db.ts";
import { signatureImage } from "../png.ts";
import { AppError } from "../../errors.ts";
import { requirePrincipal } from "../auth.ts";
import { withCiReason } from "../cmdb.ts";
import { nextNumber } from "../fields.ts";
import { recipient, sendPdf } from "../repair/papers.ts";
import { idOf, idParams, instant, uuid } from "../rest.ts";
import { actorName, invalid } from "../supply/core.ts";
import { paperTenant, renderPaper } from "../supply/pdf.ts";
import { internalOnly, lockItem } from "./items.ts";

// Ausgabe an Mitarbeitende des Kunden und Rücknahme. Jeder Vorgang ergibt ein unveränderliches Protokoll; den Verlauf der Besitzer schreibt die Datenbank.

interface Handover {
  kind: "issue" | "return"; partnerId: string; contactId: string; handedOverAt: string; signedName: string; signature?: string; note?: string; siteId?: string | null; room?: string; toStatus?: "stock" | "active";
  items: { ciId: string; version: number; condition?: string; accessories?: string }[]; licenseAssignmentIds?: string[];
}
interface Line { ciId: string | null; licenseId: string | null; number: string; name: string; serial: string; condition: string; accessories: string }

async function handOver(c: Client, p: Principal, b: Handover): Promise<{ id: string; number: string }> {
  const issue = b.kind === "issue", image = signatureImage(b.signature), note = b.note?.trim() ?? "";
  if (!b.signedName.trim()) throw invalid("signedName", "REQUIRED");
  if (!image && !note) throw invalid("signature", "REQUIRED"); // ohne Unterschrift nur mit Begründung
  if (new Date(b.handedOverAt).getTime() > Date.now() + 5 * 60_000) throw invalid("handedOverAt");
  const licenses = b.licenseAssignmentIds ?? [];
  if (!b.items.length && !licenses.length) throw invalid("items", "REQUIRED");
  if (issue && licenses.length) throw invalid("licenseAssignmentIds");
  if (new Set(b.items.map((i) => i.ciId)).size !== b.items.length) throw invalid("items");
  const person = (await c.query("SELECT trim(first_name || ' ' || last_name) AS name FROM contact WHERE id = $1 AND partner_id = $2", [b.contactId, b.partnerId])).rows[0];
  if (!person) throw new AppError(409, "REFERENCE_INVALID");
  if (b.siteId && !(await c.query("SELECT 1 FROM site WHERE id = $1 AND partner_id = $2", [b.siteId, b.partnerId])).rowCount) throw new AppError(409, "REFERENCE_INVALID");

  const lines: Line[] = [];
  // Feste Reihenfolge, damit zwei gleichzeitige Vorgänge sich nicht gegenseitig blockieren
  for (const i of [...b.items].sort((x, y) => (x.ciId < y.ciId ? -1 : 1))) {
    const item = await lockItem(c, i.ciId, `W/"${i.version}"`);
    if (item.partner_id !== b.partnerId) throw new AppError(409, "REFERENCE_INVALID");
    if (issue && (!item.present || item.status === "in_repair")) throw new AppError(409, "STATE_INVALID", { hint: item.number });
    if (issue && item.contact_id && item.contact_id !== b.contactId) throw new AppError(409, "CI_HELD", { hint: item.number });
    if (issue && item.contact_id) throw new AppError(409, "STATE_INVALID", { hint: item.number });
    if (!issue && item.contact_id !== b.contactId) throw new AppError(409, "CI_NOT_HELD", { hint: item.number });
    lines.push({ ciId: item.id, licenseId: null, number: item.number, name: item.name, serial: item.serial_number, condition: i.condition?.trim() ?? "", accessories: i.accessories?.trim() ?? "" });
  }
  if (licenses.length) {
    const { rows } = await c.query("DELETE FROM license_assignment a USING license l WHERE l.id = a.license_id AND a.id = ANY($1::uuid[]) AND a.contact_id = $2 RETURNING l.id, l.number, l.name", [licenses, b.contactId]);
    if (rows.length !== new Set(licenses).size) throw new AppError(409, "CI_NOT_HELD");
    lines.push(...rows.map((l) => ({ ciId: null, licenseId: l.id as string, number: l.number as string, name: l.name as string, serial: "", condition: "Lizenz entzogen", accessories: "" })));
  }

  const number = await nextNumber(c, "ci_protocol"), tenant = await paperTenant(c, p), at = new Intl.DateTimeFormat("de-DE", { dateStyle: "medium", timeStyle: "short", timeZone: tenant.timeZone }).format(new Date(b.handedOverAt));
  let file: Buffer;
  try {
    file = await renderPaper({
      title: issue ? "Übergabeprotokoll: Ausgabe" : "Übergabeprotokoll: Rücknahme", number, draft: false, createdAt: new Date(), createdBy: await actorName(c, p), tenant, recipient: await recipient(c, b.partnerId, b.contactId, b.siteId ?? null),
      facts: [[issue ? "Ausgegeben am" : "Zurück am", at], ["Person", person.name]], intro: issue ? "Folgende Geräte wurden ausgegeben." : "Folgende Geräte und Lizenzen wurden zurückgenommen.",
      columns: [{ title: "Gerät", width: 0.36 }, { title: "Seriennummer", width: 0.2 }, { title: "Zustand", width: 0.22 }, { title: "Zubehör", width: 0.22 }],
      rows: lines.map((l) => [`${l.name}\n${l.number}`, l.serial, l.condition, l.accessories]), totals: [], closing: [],
      signature: { name: b.signedName.trim(), at, note, image, caption: issue ? "Entgegengenommen von" : "Zurückgegeben von" },
    });
  } catch (e) { if (image && !(e as { code?: string }).code) throw invalid("signature"); throw e; } // beschädigtes Bild
  const id = (await c.query(
    `INSERT INTO ci_protocol (tenant_id, number, kind, partner_id, contact_id, contact_name, signed_name, handed_over_at, note, signature, file, sha256) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
    [p.tenantId, number, b.kind, b.partnerId, b.contactId, person.name, b.signedName.trim(), b.handedOverAt, note, image, file, createHash("sha256").update(file).digest("hex")])).rows[0].id as string;
  for (const [i, l] of lines.entries())
    await c.query("INSERT INTO ci_protocol_item (tenant_id, partner_id, protocol_id, position, ci_id, license_id, number, name, serial_number, condition, accessories) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
      [p.tenantId, b.partnerId, id, i + 1, l.ciId, l.licenseId, l.number, l.name, l.serial, l.condition, l.accessories]);
  await withCiReason(c, { reason: `${issue ? "Ausgabe" : "Rücknahme"} ${number}`, protocol: id }, () => c.query(
    `UPDATE configuration_item SET contact_id = $2, status = CASE WHEN present AND status <> 'in_repair' THEN $3 ELSE status END, site_id = coalesce($4, site_id), room = CASE WHEN $5 <> '' THEN $5 WHEN $4::uuid IS DISTINCT FROM site_id AND $4 IS NOT NULL THEN '' ELSE room END WHERE id = ANY($1::uuid[])`,
    [b.items.map((i) => i.ciId), issue ? b.contactId : null, issue ? "active" : b.toStatus ?? "stock", b.siteId ?? null, b.room?.trim() ?? ""]));
  return { id, number };
}

export const PROTOCOLS = `SELECT t.id, t.number, t.kind, t.contact_id AS "contactId", t.contact_name AS person, t.handed_over_at AS at, t.created_by_name AS "by", (SELECT count(*)::int FROM ci_protocol_item i WHERE i.protocol_id = t.id) AS items FROM ci_protocol t`;

export async function handoverRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const tags = ["inventory"], read = { permission: "ci.internal" }, write = { permission: "ci.write" };

  app.post("/api/v1/inventory/handovers", {
    bodyLimit: 1024 * 1024, config: write,
    schema: {
      tags, summary: "Geräte an eine Person ausgeben oder von ihr zurücknehmen; erzeugt das Übergabeprotokoll. Je Gerät wird die Version geprüft",
      body: {
        type: "object", additionalProperties: false, required: ["kind", "partnerId", "contactId", "handedOverAt", "signedName", "items"], properties: {
          kind: { type: "string", enum: ["issue", "return"] }, partnerId: uuid, contactId: uuid, handedOverAt: instant, signedName: { type: "string", maxLength: 200 }, signature: { type: "string", maxLength: 400_000 }, note: { type: "string", maxLength: 2000 },
          siteId: { type: ["string", "null"], format: "uuid" }, room: { type: "string", maxLength: 100 }, toStatus: { type: "string", enum: ["stock", "active"] }, licenseAssignmentIds: { type: "array", maxItems: 100, uniqueItems: true, items: uuid },
          items: { type: "array", maxItems: 100, items: { type: "object", additionalProperties: false, required: ["ciId", "version"], properties: { ciId: uuid, version: { type: "integer", minimum: 1 }, condition: { type: "string", maxLength: 500 }, accessories: { type: "string", maxLength: 500 } } } },
        },
      },
    },
  }, async (req, reply) => {
    const p = internalOnly(requirePrincipal(req));
    return reply.code(201).send(await db.asPrincipal(p, (c) => handOver(c, p, req.body as Handover)));
  });

  app.get("/api/v1/inventory/protocols/:id/pdf", { config: read, schema: { tags, summary: "Übergabeprotokoll als PDF", params: idParams } }, async (req, reply) => {
    const file = (await db.asPrincipal(internalOnly(requirePrincipal(req)), (c) => c.query("SELECT number, file FROM ci_protocol WHERE id = $1", [idOf(req)]))).rows[0];
    if (!file) throw new AppError(404, "NOT_FOUND");
    return sendPdf(reply, `Uebergabe-${file.number}`, file.file);
  });

  app.get("/api/v1/inventory/people/:id", { config: read, schema: { tags, summary: "Alles, was eine Person hat und hatte: Geräte, Lizenzen, Protokolle", params: idParams } }, async (req) => {
    const p = internalOnly(requirePrincipal(req)), id = idOf(req);
    return db.asPrincipal(p, async (c) => {
      const person = (await c.query(`SELECT k.id, trim(k.first_name || ' ' || k.last_name) AS name, k.job_title AS "jobTitle", k.email, k.phone, k.mobile, k.partner_id AS "partnerId", b.name AS partner FROM contact k JOIN business_partner b ON b.id = k.partner_id WHERE k.id = $1`, [id])).rows[0];
      if (!person) throw new AppError(404, "NOT_FOUND");
      const list = async (sql: string) => (await c.query(sql, [id])).rows;
      return {
        ...person,
        devices: await list(`SELECT i.id, i.version, i.number, i.name, i.type, i.status, i.present, i.serial_number AS serial, s.name AS site, i.room, h.since FROM configuration_item i LEFT JOIN site s ON s.id = i.site_id LEFT JOIN ci_holder h ON h.ci_id = i.id AND h.until IS NULL WHERE i.contact_id = $1 ORDER BY lower(i.name), i.id LIMIT 500`),
        licenses: await list(`SELECT a.id, l.id AS "licenseId", l.number, l.name, l.vendor, a.created_at AS since FROM license_assignment a JOIN license l ON l.id = a.license_id WHERE a.contact_id = $1 ORDER BY lower(l.name), a.id LIMIT 500`),
        history: await list(`SELECT h.id, i.id AS "ciId", i.number, i.name, i.type, h.since, h.until FROM ci_holder h JOIN configuration_item i ON i.id = h.ci_id WHERE h.contact_id = $1 AND h.until IS NOT NULL ORDER BY h.until DESC, h.id LIMIT 200`),
        protocols: await list(`${PROTOCOLS} WHERE t.contact_id = $1 ORDER BY t.created_at DESC LIMIT 200`),
        // Vorgänge der Person, soweit der Leser sie sehen darf
        tickets: p.permissions.has("ticket.read") ? await list(`SELECT id, number, title, status, created_at AS "createdAt" FROM task WHERE contact_id = $1 ORDER BY status IN ('resolved', 'closed', 'rejected', 'cancelled'), created_at DESC LIMIT 50`) : [],
        repairs: p.permissions.has("repair.read") ? await list(`SELECT id, number, device_name AS "deviceName", status, created_at AS "createdAt" FROM repair_order WHERE contact_id = $1 ORDER BY status IN ('closed', 'cancelled'), created_at DESC LIMIT 50`) : [],
      };
    });
  });
}
