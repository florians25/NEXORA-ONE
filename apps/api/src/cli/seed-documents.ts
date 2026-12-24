import { addDays, localDay } from "@nexora/domain";
import type { StorageConfig } from "../config.ts";
import type { Client, Database, Principal } from "../db.ts";
import { Stores } from "../modules/communication/storage.ts";
import { nextNumber } from "../modules/fields.ts";
import { createPdf } from "../modules/finance/documents.ts";
import { loadSeller } from "../modules/finance/invoices.ts";
import type { NewDocument } from "../modules/documents/files.ts";
import { fileGenerated } from "../modules/documents/pdf.ts";

/** Erfundene Dokumente, Sperre, Register, Betroffenenanfragen und Vorfall für den Demo-Mandanten. */
export async function seedDocuments(db: Database, p: Principal, partnerIds: string[], storage: StorageConfig) {
  const [bakery, office] = partnerIds as [string, string], stores = new Stores(storage);
  const today = localDay(Date.now(), "Europe/Berlin"), ago = (days: number) => addDays(today, -days);
  const file = (c: Client, record: NewDocument, name: string, content: Buffer, id: string | null = null, note = "") => fileGenerated(c, p, stores, storage, id, record, name, content, note);
  const pdf = async (c: Client, title: string, paragraphs: string[]) => {
    const seller = await loadSeller(c, p, null), out = createPdf(title, seller.name, new Date());
    out.paragraph(title, { bold: true, size: 16 });
    out.doc.moveDown();
    for (const text of paragraphs) { out.paragraph(text); out.doc.moveDown(0.5); }
    return out.finish(seller, null);
  };
  const link = async (c: Client, id: string, type: string, sql: string, args: unknown[]) => {
    const row = (await c.query(sql, args)).rows[0];
    if (row) await c.query("INSERT INTO doc_link (tenant_id, document_id, object_type, object_id) VALUES ($1,$2,$3,$4)", [p.tenantId, id, type, row.id]);
  };

  await db.asPrincipal(p, async (c) => {
    const plan: NewDocument = { title: "Netzplan Hauptsitz", classKey: "technical", partnerId: bakery, documentDate: ago(60), description: "Netzwerk der Backstube und des Büros", keywords: ["Netzwerk", "VLAN"] };
    const network = await file(c, plan, "Netzplan_Hauptsitz.pdf", await pdf(c, "Netzplan Hauptsitz", ["Der Router im Büro versorgt zwei Switches. Kassen und Büro sind durch eigene Netze getrennt."]));
    await file(c, plan, "Netzplan_Hauptsitz.pdf", await pdf(c, "Netzplan Hauptsitz", ["Der Router im Büro versorgt drei Switches. Kassen, Büro und Gäste sind durch eigene Netze getrennt.", "Der Warenwirtschaftsserver steht im Serverschrank hinter der Backstube."]), network.id, "Gästenetz ergänzt");
    await link(c, network.id, "asset", "SELECT id FROM configuration_item WHERE partner_id = $1 AND name = 'Warenwirtschaftsserver'", [bakery]);
    const contract = await file(c, { title: "Betreuungsvertrag, unterschrieben", classKey: "contract", partnerId: bakery, documentDate: ago(200), keywords: ["Unterschrift"], visibility: "customer" }, "Betreuungsvertrag_unterschrieben.pdf",
      await pdf(c, "Betreuungsvertrag", ["Vereinbart ist die Betreuung von Server und Arbeitsplätzen einschließlich Fernwartung.", "Unterschrieben von beiden Parteien. Frei erfundenes Beispiel."]));
    await link(c, contract.id, "contract", "SELECT id FROM contract WHERE partner_id = $1 ORDER BY number LIMIT 1", [bakery]);
    const guide = await file(c, { title: "Kurzanleitung Kassensystem", classKey: "technical", partnerId: bakery, documentDate: ago(20), keywords: ["Kasse", "Anleitung"], visibility: "customer" }, "Kurzanleitung_Kassensystem.pdf",
      await pdf(c, "Kurzanleitung Kassensystem", ["Bei einem Papierstau den Bondrucker ausschalten, das Papier entfernen und neu einlegen.", "Danach die Kasse neu anmelden."]));
    await link(c, guide.id, "service_order", "SELECT id FROM service_order WHERE partner_id = $1 ORDER BY number LIMIT 1", [bakery]);
    await file(c, { title: "Gesprächsnotiz Umzug Serverraum", classKey: "business_letter", partnerId: office, documentDate: ago(75) }, "Gespraechsnotiz_Umzug.txt", Buffer.from("Die Kanzlei wünscht den Umzug an einem Freitagnachmittag. Akten bleiben währenddessen erreichbar.\n"));
    // Nach Fristende: ein Dokument ist löschbar, eines durch eine Sperre geschützt
    await file(c, { title: "Angebot Telefonanlage", classKey: "business_letter", partnerId: office, documentDate: "2016-04-12" }, "Angebot_Telefonanlage.txt", Buffer.from("Angebot für eine Telefonanlage, nicht angenommen.\n"));
    const dispute = await file(c, { title: "Schriftwechsel Leitungsschaden", classKey: "business_letter", partnerId: bakery, documentDate: "2015-09-03" }, "Schriftwechsel_Leitungsschaden.txt", Buffer.from("Schriftwechsel zu einem Leitungsschaden bei Bauarbeiten.\n"));
    await c.query("INSERT INTO doc_hold (tenant_id, kind, scope, document_id, reason) VALUES ($1,'legal_hold','document',$2,'Ansprüche aus dem Leitungsschaden sind noch nicht geklärt')", [p.tenantId, dispute.id]);

    await c.query(`INSERT INTO doc_processor (tenant_id, name, service, data_categories, country, third_country, transfer_basis, transfer_note, contract_signed_on, status, next_review_on) VALUES
      ($1,'Serverwerk Hosting GmbH','Rechenzentrum für Kundensysteme','Alle auf den Servern gespeicherten Daten','DE',false,NULL,'',$2,'active',$3), ($1,'Fernhilfe Tools Inc. (erfunden)','Fernwartung','Sitzungsdaten, Name des Technikers','US',true,'scc','Standardvertragsklauseln liegen vor; Bewertung des Transfers offen',$2,'active',$3)`, [p.tenantId, ago(300), addDays(today, 65)]);
    await c.query("INSERT INTO doc_consent (tenant_id, partner_id, person_name, email, purpose, wording, channel, evidence, granted_on) VALUES ($1,$2,'Jonas Kern','jonas@lindental.example','Rundbrief mit Wartungshinweisen','Ich möchte den Rundbrief per E-Mail erhalten. Die Einwilligung kann ich jederzeit widerrufen.','web','Bestätigung über den Link in der E-Mail',$3)", [p.tenantId, bakery, ago(140)]);

    const request = async (kind: string, name: string, email: string, received: number, description: string) => {
      const row = (await c.query("INSERT INTO doc_request (tenant_id, number, kind, person_name, email, channel, description, received_on, due_on, assignee_id) VALUES ($1,$2,$3,$4,$5,'email',$6,$7::date,($7::date + interval '1 month')::date,$8) RETURNING id",
        [p.tenantId, await nextNumber(c, "doc_request"), kind, name, email, description, ago(received), p.userId])).rows[0];
      await c.query("INSERT INTO doc_case_event (tenant_id, request_id, kind, body) VALUES ($1,$2,'status','Anfrage aufgenommen')", [p.tenantId, row.id]);
    };
    await request("access", "Helena Voss", "h.voss@voss-partner.example", 6, "Bitte um Auskunft über alle gespeicherten Daten.");
    await request("erasure", "Tarek Yilmaz", "tarek@yilmaz.example", 26, "Bitte um Löschung, die Geschäftsbeziehung ist beendet.");
    const incident = (await c.query(`INSERT INTO doc_incident (tenant_id, number, title, description, role, occurred_at, known_at, deadline_at, categories, affected_groups, affected_count, data_categories, risk, assignee_id)
      VALUES ($1,$2,'Notebook im Zug vergessen','Dienstliches Notebook auf der Rückfahrt vom Kunden vergessen. Festplatte verschlüsselt.','controller',now() - interval '30 hours',now() - interval '26 hours',now() + interval '46 hours',ARRAY['confidentiality','availability'],'Ansprechpartner bei Kunden',12,'Name, dienstliche Kontaktdaten','unknown',$3) RETURNING id`,
      [p.tenantId, await nextNumber(c, "doc_incident"), p.userId])).rows[0];
    await c.query("INSERT INTO doc_case_event (tenant_id, incident_id, kind, body) VALUES ($1,$2,'status','Vorfall aufgenommen')", [p.tenantId, incident.id]);
  });
}
