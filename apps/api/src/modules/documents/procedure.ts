import type { FastifyInstance } from "fastify";
import type { StorageConfig } from "../../config.ts";
import type { Client, Database, Principal } from "../../db.ts";
import { AppError } from "../../errors.ts";
import { buildInfo } from "../../version.ts";
import { requirePrincipal } from "../auth.ts";
import type { Stores } from "../communication/storage.ts";
import { today } from "../finance/base.ts";
import { createPdf } from "../finance/documents.ts";
import { loadSeller } from "../finance/invoices.ts";
import { assertVersion, idOf, idParams } from "../rest.ts";
import { fileGenerated, markdownToPdf } from "./pdf.ts";
import { PAPER } from "./privacy.ts";

const GAP = "[AUSFÜLLEN";
const ROLE_NAMES: Record<string, string> = {
  owner: "Inhaber", service_desk: "Service Desk", technician: "Technik", dispatcher: "Einsatzplanung", sales: "Vertrieb", purchasing: "Einkauf", accounting: "Buchhaltung", auditor: "Prüfung (nur lesen)",
  customer_admin: "Kunde: Verwaltung", customer_contact: "Kunde: Ansprechpartner", customer_orderer: "Kunde: Besteller", customer_approver: "Kunde: Freigabe", customer_billing: "Kunde: Rechnungen",
};
const VERIFIED: Record<string, string> = { official: "am amtlichen Text geprüft", secondary: "nur Sekundärquelle", own: "eigene Festlegung", unchecked: "ungeprüft" };

/** Verfahrensdokumentation aus dem Zustand des Systems; was nur der Betrieb wissen kann, bleibt sichtbar offen. */
async function procedurePdf(c: Client, p: Principal, storage: StorageConfig): Promise<{ content: Buffer; gaps: number }> {
  const seller = await loadSeller(c, p, null), papers = (await c.query("SELECT key, title, body FROM doc_paper WHERE kind = 'procedure' ORDER BY position")).rows as { key: string; title: string; body: string }[];
  const gaps = papers.filter((x) => !x.body.trim() || x.body.includes(GAP)).length;
  const pdf = createPdf("Verfahrensdokumentation", seller.name, new Date()), { doc } = pdf;
  const head = (t: string) => { pdf.room(80); doc.moveDown(0.8); pdf.paragraph(t, { bold: true, size: 13 }); doc.moveDown(0.3); };
  const own = (key: string) => { const x = papers.find((q) => q.key === key); if (x) { head(x.title); markdownToPdf(pdf, x.body.trim() || `${GAP}]`); } };
  pdf.paragraph(seller.name, { color: "#475569" });
  pdf.paragraph("Verfahrensdokumentation", { bold: true, size: 18 });
  pdf.paragraph(`Stand ${today().split("-").reverse().join(".")} · Nexora One ${buildInfo.version}${buildInfo.commit ? ` (${buildInfo.commit.slice(0, 12)})` : ""}`, { color: "#475569" });
  pdf.paragraph("Aus dem Zustand des Systems erzeugt und um Angaben des Betriebs ergänzt. Keine Zertifizierung und keine Bestätigung der Ordnungsmäßigkeit.", { color: "#475569" });
  if (gaps) { doc.moveDown(0.5); pdf.paragraph(`${gaps} Abschnitte enthalten offene Angaben, erkennbar an [AUSFÜLLEN].`, { bold: true, color: "#b91c1c" }); }
  own("proc.company");

  head("Bereiche und Umfang");
  const used = async (label: string, table: string, extra = "") => ({ cells: [label, (await c.query(`SELECT count(*)::text AS n FROM ${table} ${extra}`)).rows[0].n as string] });
  pdf.table([{ title: "Bereich", width: 0.7 }, { title: "Datensätze", width: 0.3, align: "right" }], [
    await used("Geschäftspartner", "business_partner"), await used("Tickets", "task"), await used("Geräte und Systeme", "configuration_item"), await used("Serviceaufträge", "service_order"), await used("Zeiteinträge", "time_entry"), await used("Angebote und Aufträge", "sales_document"),
    await used("Verträge", "contract"), await used("Bestellungen", "purchase_order"), await used("Lieferscheine", "delivery"), await used("Eingangsrechnungen", "supplier_invoice"), await used("Festgeschriebene Ausgangsrechnungen", "invoice", "WHERE status = 'issued'"), await used("Buchungen", "journal_entry"), await used("Dokumente", "doc_record"),
  ]);
  own("proc.input"); own("proc.processing");

  head("Rollen und Berechtigungen");
  pdf.table([{ title: "Rolle", width: 0.25 }, { title: "Personen", width: 0.12, align: "right" }, { title: "Rechte", width: 0.63 }], (await c.query(
    `SELECT r.key, r.permissions, (SELECT count(*) FROM membership_role x JOIN membership m ON m.id = x.membership_id AND m.active WHERE x.role_id = r.id)::text AS people FROM role r ORDER BY r.external, r.key`)).rows
    .map((r) => ({ cells: [ROLE_NAMES[r.key as string] ?? r.key, r.people, (r.permissions as string[]).join(", ")] })));
  doc.moveDown(0.4);
  pdf.paragraph("Rechte prüft der Server bei jeder Anfrage. Mandanten und Kunden trennt zusätzlich die Datenbank (Row Level Security).");

  head("Nummernkreise");
  pdf.table([{ title: "Bereich", width: 0.4 }, { title: "Präfix", width: 0.2 }, { title: "Nächster Wert", width: 0.2, align: "right" }, { title: "Höchster Wert", width: 0.2, align: "right" }],
    (await c.query("SELECT object, prefix, next_value::text AS next, max_value::text AS max FROM number_range ORDER BY object")).rows.map((r) => ({ cells: [r.object, r.prefix, r.next, r.max] })));

  head("Aufbewahrung");
  pdf.table([{ title: "Dokumentklasse", width: 0.24 }, { title: "Frist", width: 0.12 }, { title: "Beginn", width: 0.16 }, { title: "Grundlage", width: 0.33 }, { title: "Prüfstand", width: 0.15 }],
    (await c.query("SELECT name, years, period_start, basis, verification FROM doc_class_rule WHERE active ORDER BY name")).rows.map((r) => ({ cells: [r.name, r.years ? `${r.years} Jahre` : "offen", r.period_start === "event" ? "Jahresende nach Ereignis" : "Jahresende", r.basis, VERIFIED[r.verification] ?? r.verification] })));
  const holds = (await c.query("SELECT count(*)::int AS n FROM doc_hold WHERE released_at IS NULL")).rows[0].n as number;
  doc.moveDown(0.4);
  pdf.paragraph(`Belege aus Buchhaltung, Verkauf und Lager löscht die Anwendung nie. Dokumente der Ablage entfernt nur ein freigegebener Löschlauf nach Fristende; das setzt die Datenbank durch. Offene Löschsperren: ${holds}.`);

  head("Protokollierung und Unveränderbarkeit");
  const chains = (await c.query("SELECT chain, max(chain_no) AS n, max(sealed_at) AS at, (array_agg(hash ORDER BY chain_no DESC))[1] AS head FROM doc_seal GROUP BY chain")).rows;
  const run = (await c.query("SELECT status, finished_at, finding_count FROM doc_integrity_run WHERE finished_at IS NOT NULL ORDER BY created_at DESC LIMIT 1")).rows[0];
  pdf.paragraph("Jede Änderung an Geschäftsdaten schreibt die Datenbank mit Zeitpunkt, Person, altem und neuem Wert in ein Protokoll, das sich über die Anwendung weder ändern noch löschen lässt. Festgeschriebene Rechnungen, Dokumentfassungen und Abschnitte des Protokolls sind über verkettete SHA-256-Prüfsummen gesichert. Verkettete Prüfsummen machen Änderungen erkennbar, verhindern sie aber nicht für Personen mit Vollzugriff auf die Datenbank.");
  for (const x of chains) pdf.paragraph(`${x.chain === "audit" ? "Änderungsprotokoll" : "Dokumente"}: ${x.n} Siegel, letztes ${x.at.toISOString()}, Kennwert ${x.head}`, { size: 8 });
  pdf.paragraph(run ? `Letzter Prüflauf ${run.finished_at.toISOString()}: ${run.status === "ok" ? "keine Abweichung" : `${run.finding_count} Abweichungen`}.` : "Es wurde noch kein Prüflauf ausgeführt.");

  head("Dateien und Schnittstellen");
  pdf.paragraph(`Dateien liegen im ${storage.s3 ? "S3-kompatiblen Objektspeicher" : "Dateisystem des Servers"}. Virenprüfung: ${storage.clamd ? "eingerichtet" : "nicht eingerichtet"}. Prüfexport: CSV mit Beschreibung in XML, Belegdateien und Prüfsummen.`);
  own("proc.operation"); own("proc.backup"); own("proc.control"); own("proc.exit");
  return { content: await pdf.finish(seller, gaps ? "ENTWURF – offene Angaben des Betriebs" : null), gaps };
}

export function procedureRoutes(app: FastifyInstance, { db, stores, storage }: { db: Database; stores: Stores; storage: StorageConfig }) {
  const config = { permission: "document.audit" }, tags = ["documents"];
  app.get("/api/v1/documents/procedure", { config, schema: { tags, summary: "Abschnitte der Verfahrensdokumentation, die der Betrieb ausfüllt" } }, async (req) => db.asPrincipal(requirePrincipal(req), async (c) => {
    const value = (await c.query(`${PAPER} WHERE x.kind = 'procedure' ORDER BY x.position`)).rows;
    return { value, document: (await c.query("SELECT id, number, current_version AS version, updated_at AS \"updatedAt\" FROM doc_record WHERE id = $1", [value[0]?.documentId ?? null])).rows[0] ?? null };
  }));
  app.post("/api/v1/documents/procedure", { config: { ...config, rateLimit: { max: 10, timeWindow: "1 minute" } }, schema: { tags, summary: "Verfahrensdokumentation aus dem Systemzustand erzeugen und als neue Fassung ablegen" } }, async (req, reply) => {
    const p = requirePrincipal(req);
    return reply.code(201).send(await db.asPrincipal(p, async (c) => {
      const known = (await c.query("SELECT document_id FROM doc_paper WHERE kind = 'procedure' ORDER BY position LIMIT 1 FOR UPDATE")).rows[0]?.document_id ?? null;
      const { content, gaps } = await procedurePdf(c, p, storage);
      const filed = await fileGenerated(c, p, stores, storage, known, { title: "Verfahrensdokumentation", classKey: "procedure", keywords: ["Verfahrensdokumentation"] }, `Verfahrensdokumentation_${today()}.pdf`, content, gaps ? `Offene Abschnitte: ${gaps}` : "");
      await c.query("UPDATE doc_paper SET document_id = $1 WHERE kind = 'procedure' AND document_id IS DISTINCT FROM $1", [filed.id]);
      return { ...filed, gaps };
    }));
  });
  // Vorlagen und Abschnitte teilen Tabelle und Bearbeitung; das nötige Recht folgt der Art
  app.patch("/api/v1/documents/papers/:id", {
    config: { permission: "document.read" }, schema: { tags, summary: "Vorlage oder Abschnitt bearbeiten; verlangt If-Match und je nach Art privacy.manage oder document.audit und document.write", params: idParams, body: { type: "object", additionalProperties: false, required: ["body"], properties: { body: { type: "string", maxLength: 100000 }, title: { type: "string", minLength: 1, maxLength: 200 } } } },
  }, async (req, reply) => {
    const p = requirePrincipal(req), b = req.body as { body: string; title?: string };
    await db.asPrincipal(p, async (c) => {
      const row = (await c.query("SELECT version, kind FROM doc_paper WHERE id = $1 FOR UPDATE", [idOf(req)])).rows[0];
      if (!row) throw new AppError(404, "NOT_FOUND");
      if (!(row.kind === "template" ? p.permissions.has("privacy.manage") : p.permissions.has("document.audit") && p.permissions.has("document.write"))) throw new AppError(403, "FORBIDDEN");
      assertVersion(req.headers["if-match"], row.version);
      await c.query("UPDATE doc_paper SET body = $2, title = coalesce($3, title), edited = true, updated_by_name = (SELECT display_name FROM app_user WHERE id = current_actor()) WHERE id = $1", [idOf(req), b.body, b.title?.trim() ?? null]);
    });
    return reply.code(204).send();
  });
}
