import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { localDay, normalizeVatId, salesTotals } from "@nexora/domain";
import type { Client, Database, Principal } from "../db.ts";
import { AppError, validationError } from "../errors.ts";
import { requirePrincipal } from "./auth.ts";
import { createForm, PLAIN_STYLE, type FormStyle, type Issuer } from "./form.ts";
import { assertVersion } from "./rest.ts";
import { renderSalesDocument } from "./sales/pdf.ts";
import { loadTenant } from "./scheduling.ts";

/** Angaben des Ausstellers auf jedem Beleg: Firma, Register, Steuer und Bank */
export async function loadIssuer(c: Client, p: Principal, bankAccountId: string | null = null): Promise<Issuer> {
  const t = await loadTenant(c, p) as unknown as Record<string, string | null>;
  const s = (await c.query("SELECT * FROM finance_settings")).rows[0];
  const bank = (await c.query("SELECT * FROM bank_account WHERE CASE WHEN $1::uuid IS NULL THEN is_default ELSE id = $1 END", [bankAccountId])).rows[0];
  return {
    name: t.legal_name || t.name!, addition: "", street: t.street!, postalCode: t.postal_code!, city: t.city!, country: t.country!, vatId: t.vat_id ? normalizeVatId(t.vat_id) : "", taxNumber: t.tax_number ?? "", number: "", email: t.email!, phone: t.phone!,
    contactName: s.contact_name, contactPhone: s.contact_phone || t.phone!, contactEmail: s.contact_email || t.email!, legalFooter: s.legal_footer,
    iban: bank?.iban ?? "", bic: bank?.bic ?? "", bankName: bank?.bank_name ?? "", holder: bank?.holder ?? "", creditorId: s.creditor_id,
  };
}
export async function loadStyle(c: Client): Promise<FormStyle> {
  const r = (await c.query("SELECT accent, fold_marks, signature_fields, logo, fax, website FROM letterhead")).rows[0];
  return r ? { accent: r.accent, foldMarks: r.fold_marks, signatureFields: r.signature_fields, logo: r.logo, fax: r.fax, website: r.website } : PLAIN_STYLE;
}
/** Belegarten mit eigenen Texten; die ersten drei übernehmen sie beim Anlegen, die übrigen drucken den Schlusstext. */
export const TEXT_KINDS = ["quote", "estimate", "order", "delivery", "return", "purchase_order", "supplier_inquiry", "repair_intake", "repair_estimate", "repair_report", "maintenance_report"] as const;
export type TextKind = (typeof TEXT_KINDS)[number];
const WITH_INTRO: readonly TextKind[] = ["quote", "estimate", "order"];
export const paperText = async (c: Client, kind: TextKind): Promise<{ intro: string; closing: string }> =>
  (await c.query("SELECT intro, closing FROM paper_text WHERE kind = $1", [kind])).rows[0] ?? { intro: "", closing: "" };

export interface PaperTenant { closings: Partial<Record<TextKind, string>>; name: string; address: string; phone: string; email: string; timeZone: string; issuer: Issuer; style: FormStyle }
export async function paperTenant(c: Client, p: Principal): Promise<PaperTenant> {
  const issuer = await loadIssuer(c, p), style = await loadStyle(c), { time_zone: timeZone } = await loadTenant(c, p);
  const closings = Object.fromEntries((await c.query("SELECT kind, closing FROM paper_text WHERE closing <> ''")).rows.map((r) => [r.kind, r.closing]));
  return { closings, name: issuer.name, address: [issuer.street, `${issuer.postalCode} ${issuer.city}`.trim()].filter(Boolean).join(", "), phone: issuer.phone, email: issuer.email, timeZone, issuer, style };
}

const VIEW = `SELECT accent, fold_marks AS "foldMarks", signature_fields AS "signatureFields", fax, website, logo_sha256 AS "logoSha256", version FROM letterhead`;
const DEFAULTS = { accent: PLAIN_STYLE.accent, foldMarks: PLAIN_STYLE.foldMarks, signatureFields: PLAIN_STYLE.signatureFields, fax: "", website: "", logoSha256: null, version: 0 };
const MAX_LOGO = 1024 * 1024, MAX_EDGE = 6000;
const wrong = (code: string) => validationError([{ field: "logo", code }]);

/** Art und Maße aus dem Dateikopf; der Dateiname zählt nicht. */
export function readLogo(file: Buffer): "image/png" | "image/jpeg" {
  const size = (width: number, height: number) => { if (!width || !height || width > MAX_EDGE || height > MAX_EDGE) throw wrong("LOGO_SIZE"); };
  if (file.length > 32 && file.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) { size(file.readUInt32BE(16), file.readUInt32BE(20)); return "image/png"; }
  if (file[0] !== 0xff || file[1] !== 0xd8) throw wrong("LOGO_TYPE");
  for (let at = 2; at + 9 < file.length && file[at] === 0xff;) {
    const marker = file[at + 1]!;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      size(file.readUInt16BE(at + 7), file.readUInt16BE(at + 5));
      // CMYK ist in den erzeugten PDF/A-Dateien nicht zulässig
      if (file[at + 9] === 4) throw wrong("LOGO_TYPE");
      return "image/jpeg";
    }
    at += 2 + file.readUInt16BE(at + 2);
  }
  throw wrong("LOGO_TYPE");
}

/** Musterbeleg mit erfundenem Empfänger, damit sich Logo und Farbe beurteilen lassen. */
function sample(tenant: PaperTenant): Promise<Buffer> {
  const items = [["Beratung vor Ort", "Aufnahme der Anforderungen und Abstimmung mit den Beteiligten.", "4", "Std", "95.00", "380.00"], ["Netzwerk-Switch, 24 Anschlüsse", "Einbau und Einrichtung inbegriffen.", "2", "Stk", "310.00", "620.00"]] as const;
  const today = localDay(Date.now(), tenant.timeZone);
  const totals = salesTotals(items.map(([, , quantity, , unitPrice]) => ({ kind: "item", quantity, unitPrice, discountPercent: "0", unitCost: null, taxClass: "standard", optional: false, selected: true })), "0", today);
  return renderSalesDocument({
    kind: "quote", estimate: false, number: "MUSTER", draft: true, createdAt: new Date(), title: "So sehen Ihre Belege aus", intro: "Guten Tag,\n\ndieses Muster zeigt Briefkopf, Hausfarbe und Aufbau der gedruckten Belege.", closing: "", customerReference: "", documentDate: today, validUntil: null, deliveryDate: null,
    paymentTerm: "14 Tage netto", owner: tenant.issuer.contactName, discountPercent: "0", totals, smallBusiness: false, tenant,
    partner: { name: "Musterkunde GmbH", addition: "", contact: "", customerNumber: null, address: ["Musterstraße 1", "12345 Musterstadt"], site: "" },
    items: items.map(([name, description, quantity, unit, unitPrice, total]) => ({ kind: "item", number: "", name, description, quantity, unit, unitPrice, discountPercent: "0", net: total, taxClass: "standard", optional: false, selected: true, bundle: "" })),
  });
}

export async function letterheadRoutes(app: FastifyInstance, { db }: { db: Database }) {
  const tags = ["tenant"], read = { permission: "tenant.read" }, write = { permission: "tenant.write" };
  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer", bodyLimit: MAX_LOGO }, (_req, body, done) => done(null, body));
  const view = async (c: Client) => (await c.query(VIEW)).rows[0] ?? DEFAULTS;
  /** Sperrt die Zeile; fehlt sie, entsteht sie mit den Vorgaben. */
  const change = (p: Principal, ifMatch: string | undefined, set: string, values: unknown[]) => db.asPrincipal(p, async (c) => {
    await c.query("SELECT 1 FROM tenant WHERE id = $1 FOR UPDATE", [p.tenantId]);
    const now = await view(c);
    assertVersion(ifMatch, now.version);
    if (!now.version) await c.query("INSERT INTO letterhead (tenant_id) VALUES ($1)", [p.tenantId]);
    await c.query(`UPDATE letterhead SET ${set}`, values);
    return view(c);
  });

  app.get("/api/v1/letterhead", { config: read, schema: { tags, summary: "Briefpapier: Hausfarbe, Logo, Telefax, Internet und Formularoptionen" } }, (req) => db.asPrincipal(requirePrincipal(req), view));
  app.patch("/api/v1/letterhead", {
    config: write, schema: { tags, summary: "Briefpapier ändern; verlangt If-Match", body: { type: "object", additionalProperties: false, minProperties: 1, properties: { accent: { type: "string", pattern: "^#[0-9a-fA-F]{6}$" }, foldMarks: { type: "boolean" }, signatureFields: { type: "boolean" }, fax: { type: "string", maxLength: 40 }, website: { type: "string", maxLength: 100 } } } },
  }, async (req) => {
    const b = req.body as { accent?: string; foldMarks?: boolean; signatureFields?: boolean; fax?: string; website?: string };
    return change(requirePrincipal(req), req.headers["if-match"], "accent = coalesce($1, accent), fold_marks = coalesce($2, fold_marks), signature_fields = coalesce($3, signature_fields), fax = coalesce($4, fax), website = coalesce($5, website)", [b.accent?.toLowerCase() ?? null, b.foldMarks ?? null, b.signatureFields ?? null, b.fax?.trim() ?? null, b.website?.trim() ?? null]);
  });
  app.post("/api/v1/letterhead/logo", { config: write, bodyLimit: MAX_LOGO, schema: { tags, summary: "Logo hinterlegen (PNG oder JPEG, höchstens 1 MB, application/octet-stream); verlangt If-Match" } }, async (req) => {
    const p = requirePrincipal(req), file = req.body as Buffer;
    if (!Buffer.isBuffer(file)) throw new AppError(415, "BAD_REQUEST", { hint: "application/octet-stream" });
    const type = readLogo(file);
    // Erst drucken, dann speichern: ein beschädigtes Bild darf keinen späteren Beleg verhindern
    try {
      const tenant = await db.asPrincipal(p, (c) => paperTenant(c, p)), form = createForm({ title: "Probe", issuer: tenant.issuer, style: { ...tenant.style, logo: file }, created: new Date() });
      form.reportHead([]);
      await form.finish();
    } catch { throw wrong("LOGO_TYPE"); }
    return change(p, req.headers["if-match"], "logo = $1, logo_type = $2, logo_sha256 = $3", [file, type, createHash("sha256").update(file).digest("hex")]);
  });
  app.delete("/api/v1/letterhead/logo", { config: write, schema: { tags, summary: "Logo entfernen; verlangt If-Match" } }, (req) => change(requirePrincipal(req), req.headers["if-match"], "logo = NULL, logo_type = NULL, logo_sha256 = NULL", []));
  app.get("/api/v1/letterhead/logo", { config: read, schema: { tags, summary: "Hinterlegtes Logo" } }, async (req, reply) => {
    const r = (await db.asPrincipal(requirePrincipal(req), (c) => c.query("SELECT logo, logo_type FROM letterhead WHERE logo IS NOT NULL"))).rows[0];
    if (!r) throw new AppError(404, "NOT_FOUND");
    return reply.header("content-type", r.logo_type).header("x-content-type-options", "nosniff").header("cache-control", "private, no-store").send(r.logo);
  });
  const texts = `SELECT k.kind, coalesce(t.intro, '') AS intro, coalesce(t.closing, '') AS closing, coalesce(t.version, 0) AS version FROM unnest($1::text[]) WITH ORDINALITY k(kind, n) LEFT JOIN paper_text t ON t.kind = k.kind ORDER BY k.n`;
  app.get("/api/v1/letterhead/texts", { config: read, schema: { tags, summary: "Eigene Texte je Belegart; version 0 = noch keiner hinterlegt" } }, async (req) =>
    ({ value: (await db.asPrincipal(requirePrincipal(req), (c) => c.query(texts, [TEXT_KINDS]))).rows }));
  const field = { type: "string", maxLength: 5000 } as const;
  app.put("/api/v1/letterhead/texts/:kind", {
    config: write, schema: {
      tags, summary: "Einleitung und Schlusstext einer Belegart; gilt für neue Belege. Einleitung nur bei Angebot, Kostenvoranschlag und Auftrag. Verlangt If-Match",
      params: { type: "object", required: ["kind"], properties: { kind: { type: "string", enum: TEXT_KINDS } } }, body: { type: "object", additionalProperties: false, required: ["closing"], properties: { intro: field, closing: field } },
    },
  }, async (req) => {
    const p = requirePrincipal(req), { kind } = req.params as { kind: TextKind }, b = req.body as { intro?: string; closing: string }, intro = b.intro?.trim() ?? "";
    if (intro && !WITH_INTRO.includes(kind)) throw validationError([{ field: "intro", code: "INVALID_VALUE" }]);
    return db.asPrincipal(p, async (c) => {
      await c.query("SELECT 1 FROM tenant WHERE id = $1 FOR UPDATE", [p.tenantId]);
      assertVersion(req.headers["if-match"], (await c.query("SELECT version FROM paper_text WHERE kind = $1", [kind])).rows[0]?.version ?? 0);
      return (await c.query(
        "INSERT INTO paper_text (tenant_id, kind, intro, closing) VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id, kind) DO UPDATE SET intro = excluded.intro, closing = excluded.closing RETURNING kind, intro, closing, version", [p.tenantId, kind, intro, b.closing.trim()])).rows[0];
    });
  });
  app.get("/api/v1/letterhead/preview.pdf", { config: read, schema: { tags, summary: "Musterbeleg im aktuellen Briefpapier" } }, async (req, reply) => {
    const p = requirePrincipal(req), tenant = await db.asPrincipal(p, (c) => paperTenant(c, p));
    return reply.header("content-type", "application/pdf").header("content-disposition", 'inline; filename="Musterbeleg.pdf"').header("x-content-type-options", "nosniff").header("cache-control", "private, no-store").send(await sample(tenant));
  });
}
