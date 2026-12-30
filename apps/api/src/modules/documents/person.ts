import { escapeHtml, toCsv } from "@nexora/domain";
import type { Client, Database, Principal } from "../../db.ts";
import { systemPrincipal, enqueue, type Job, type JobContext } from "../communication/jobs.ts";
import type { ZipFile } from "./store.ts";

/** Zu welcher Person etwas gehört. Verknüpft wird nur, was die bearbeitende Person zugeordnet hat; die E-Mail-Adresse findet Verstreutes. */
export interface Subject { contactId: string | null; userId: string | null; partnerId: string | null; email: string }
export type Treatment = "erase" | "anonymise" | "keep";
interface Source {
  key: string; title: string;
  /** Abfrage über `s` (contacts, emails, users, partners); erste Spalte ist die Kennung `_id` */
  sql: string;
  treatment: Treatment;
  /** Grund beim Aufbewahren, zugleich Textschlüssel */
  reason?: string;
  /** Dokumentklasse, aus deren Regel Frist und Fundstelle stammen */
  classKey?: string;
  /** Läuft je Bestand mit den Kennungen aus `sql` */
  apply?: (c: Client, ids: string[], tenantId: string) => Promise<unknown>;
  /** Kontodaten liegen mandantenübergreifend und verlangen die Identitätsverbindung */
  auth?: boolean;
}

export const GONE = "Gelöschte Person";
const GONE_MAIL = "geloescht@invalid.example";
const mine = "s.emails <> '{}' AND lower(x.email) = ANY(s.emails)";
/** Verweise, wegen derer ein Ansprechpartner als Zeile bestehen bleibt */
const REFERENCED = ["repair_order", "project", "task", "configuration_item", "service_order", "sales_document", "opportunity", "purchase_order", "delivery", "ci_holder", "ci_protocol"];
const isReferenced = REFERENCED.map((t) => `EXISTS (SELECT 1 FROM ${t} r WHERE r.contact_id = x.id)`).join(" OR ");
/** Ein Partner, der eine Person ist, bleibt bestehen, solange Belege auf ihn zeigen */
const hasDocuments = ["repair_order", "project", "invoice", "sales_document", "supplier_invoice", "contract", "delivery", "service_order", "payment"].map((t) => `EXISTS (SELECT 1 FROM ${t} r WHERE r.${t === "supplier_invoice" ? "supplier_id" : "partner_id"} = x.id)`).join(" OR ");
const contactColumns = `x.id AS "_id", b.name AS "Partner", x.salutation AS "Anrede", x.first_name AS "Vorname", x.last_name AS "Nachname", x.job_title AS "Funktion", x.email AS "E-Mail", x.phone AS "Telefon", x.mobile AS "Mobil", CASE WHEN x.status_mail THEN 'ja' ELSE 'nein' END AS "Statusmeldungen per E-Mail", x.created_at AS "Angelegt"`;
const contactFrom = "FROM s, contact x JOIN business_partner b ON b.id = x.partner_id WHERE x.id = ANY(s.contacts)";
const partnerColumns = `x.id AS "_id", x.number AS "Nummer", x.name AS "Name", x.email AS "E-Mail", x.phone AS "Telefon", x.website AS "Internet", x.internal_note AS "Interne Notiz", x.created_at AS "Angelegt"`;
const partnerFrom = "FROM s, business_partner x WHERE x.id = ANY(s.partners) AND x.kind = 'person'";
const userColumns = `x.id AS "_id", x.display_name AS "Name", x.email AS "E-Mail", x.language AS "Sprache",
  (SELECT string_agg(p.name || ': ' || i.email, ', ') FROM user_identity i JOIN sso_provider p ON p.id = i.provider_id WHERE i.user_id = x.id) AS "Firmenanmeldung", x.created_at AS "Angelegt"`;
const active = "EXISTS (SELECT 1 FROM membership m WHERE m.user_id = x.id AND m.active)";

export const PERSON_SOURCES: readonly Source[] = [
  { key: "contact", title: "Ansprechpartner", treatment: "erase", sql: `SELECT ${contactColumns} ${contactFrom} AND NOT (${isReferenced})`,
    apply: async (c, ids) => { await c.query("UPDATE crm_activity SET contact_id = NULL WHERE contact_id = ANY($1)", [ids]); await c.query("DELETE FROM license_assignment WHERE contact_id = ANY($1)", [ids]); await c.query("DELETE FROM contact WHERE id = ANY($1)", [ids]); } },
  { key: "contact_used", title: "Ansprechpartner an Vorgängen", treatment: "anonymise", sql: `SELECT ${contactColumns} ${contactFrom} AND (${isReferenced})`,
    apply: (c, ids) => c.query("UPDATE contact SET salutation = '', first_name = '', last_name = $2, job_title = '', email = '', phone = '', mobile = '' WHERE id = ANY($1)", [ids, GONE]) },
  { key: "activity", title: "Vertriebsaktivitäten", treatment: "erase", sql: `SELECT x.id AS "_id", x.kind AS "Art", x.subject AS "Betreff", x.body AS "Inhalt", x.result AS "Ergebnis", x.due_at AS "Fällig", x.created_at AS "Angelegt" FROM s, crm_activity x WHERE x.contact_id = ANY(s.contacts)`,
    apply: (c, ids) => c.query("DELETE FROM crm_activity WHERE id = ANY($1)", [ids]) },
  { key: "call", title: "Telefonate", treatment: "anonymise", sql: `SELECT x.id AS "_id", x.started_at AS "Zeitpunkt", CASE x.direction WHEN 'in' THEN 'eingehend' ELSE 'ausgehend' END AS "Richtung", x.caller_name AS "Name", x.caller_number AS "Rufnummer", x.note AS "Notiz" FROM s, service_call x WHERE (x.contact_id = ANY(s.contacts) OR (x.contact_id IS NULL AND x.partner_id IN (SELECT id FROM business_partner WHERE id = ANY(s.partners) AND kind = 'person'))) AND (x.caller_name <> '' OR x.caller_number <> '' OR x.note <> '')`,
    apply: (c, ids) => c.query("UPDATE service_call SET caller_name = '', caller_number = '', note = '', contact_id = NULL WHERE id = ANY($1)", [ids]) },
  { key: "follow_up", title: "Rückrufe und Wiedervorlagen", treatment: "anonymise", sql: `SELECT x.id AS "_id", x.subject AS "Anliegen", x.person AS "Name", x.phone AS "Rufnummer", x.due_at AS "Fällig", x.status AS "Stand", x.result AS "Ergebnis" FROM s, follow_up x WHERE (x.contact_id = ANY(s.contacts) OR (x.contact_id IS NULL AND x.partner_id IN (SELECT id FROM business_partner WHERE id = ANY(s.partners) AND kind = 'person'))) AND x.subject <> '${GONE}'`,
    apply: (c, ids) => c.query("UPDATE follow_up SET subject = $2, person = '', phone = CASE WHEN kind = 'callback' THEN '-' ELSE '' END, result = '', contact_id = NULL, status = CASE WHEN status = 'open' THEN 'cancelled' ELSE status END, closed_at = coalesce(closed_at, now()) WHERE id = ANY($1)", [ids, GONE]) },
  { key: "license", title: "Zugeordnete Lizenzen", treatment: "erase", sql: `SELECT x.id AS "_id", l.number AS "Lizenz", x.created_at AS "Zugeordnet" FROM s, license_assignment x JOIN license l ON l.id = x.license_id WHERE x.contact_id = ANY(s.contacts)`,
    apply: (c, ids) => c.query("DELETE FROM license_assignment WHERE id = ANY($1)", [ids]) },
  { key: "device", title: "Zugeordnete Geräte", treatment: "erase", sql: `SELECT x.id AS "_id", x.number AS "Nummer", x.name AS "Gerät", x.serial_number AS "Seriennummer", h.since AS "Seit" FROM s, configuration_item x LEFT JOIN ci_holder h ON h.ci_id = x.id AND h.until IS NULL WHERE x.contact_id = ANY(s.contacts)`,
    apply: (c, ids) => c.query("UPDATE configuration_item SET contact_id = NULL WHERE id = ANY($1)", [ids]) },
  // Der Name im Verlauf stammt vom Ansprechpartner und verschwindet mit dessen Anonymisierung
  { key: "device_history", title: "Früher zugeordnete Geräte", treatment: "keep", reason: "evidence", sql: `SELECT x.id AS "_id", i.number AS "Nummer", i.name AS "Gerät", x.since AS "Von", x.until AS "Bis" FROM s, ci_holder x JOIN configuration_item i ON i.id = x.ci_id WHERE x.contact_id = ANY(s.contacts) AND x.until IS NOT NULL` },
  { key: "device_protocol", title: "Übergabeprotokolle zu Geräten", treatment: "keep", reason: "evidence", sql: `SELECT x.id AS "_id", x.number AS "Nummer", CASE x.kind WHEN 'issue' THEN 'Ausgabe' ELSE 'Rücknahme' END AS "Art", x.contact_name AS "Person", x.signed_name AS "Unterschrift", x.handed_over_at AS "Zeitpunkt",
      (SELECT string_agg(i.name || coalesce(nullif(', ' || i.condition, ', '), ''), '; ' ORDER BY i.position) FROM ci_protocol_item i WHERE i.protocol_id = x.id) AS "Geräte" FROM s, ci_protocol x WHERE x.contact_id = ANY(s.contacts)` },
  { key: "lead", title: "Leads", treatment: "anonymise", sql: `SELECT x.id AS "_id", x.number AS "Nummer", x.company AS "Unternehmen", x.first_name AS "Vorname", x.last_name AS "Nachname", x.job_title AS "Funktion", x.email AS "E-Mail", x.phone AS "Telefon", x.need AS "Bedarf", x.created_at AS "Angelegt" FROM s, sales_lead x WHERE ${mine} AND x.status <> 'converted'`,
    apply: (c, ids) => c.query("UPDATE sales_lead SET first_name = '', last_name = $2, job_title = '', email = '', phone = '', need = '' WHERE id = ANY($1)", [ids, GONE]) },
  { key: "lead_converted", title: "Übernommene Leads", treatment: "keep", reason: "contract", classKey: "business_letter", sql: `SELECT x.id AS "_id", x.number AS "Nummer", x.company AS "Unternehmen", x.first_name AS "Vorname", x.last_name AS "Nachname", x.email AS "E-Mail", x.phone AS "Telefon", x.converted_at AS "Übernommen" FROM s, sales_lead x WHERE ${mine} AND x.status = 'converted'` },
  { key: "partner", title: "Geschäftspartner (Person)", treatment: "anonymise", sql: `SELECT ${partnerColumns} ${partnerFrom} AND NOT (${hasDocuments})`,
    apply: async (c, ids) => {
      await c.query("UPDATE site SET name = $2, street = '-', address_addition = '', postal_code = '00000', city = '-', phone = '', access_note = '' WHERE partner_id = ANY($1)", [ids, GONE]);
      await c.query("UPDATE business_partner SET name = $2, name_addition = '', first_name = '', last_name = '', email = '', phone = '', website = '', vat_id = NULL, tax_number = NULL, internal_note = '', status = 'archived' WHERE id = ANY($1)", [ids, GONE]);
    } },
  { key: "partner_used", title: "Geschäftspartner (Person) mit Belegen", treatment: "keep", reason: "retention", classKey: "invoice_out", sql: `SELECT ${partnerColumns} ${partnerFrom} AND (${hasDocuments})` },
  { key: "vat_check", title: "Abfragen der USt-IdNr.", treatment: "keep", reason: "retention", classKey: "invoice_out", sql: `SELECT x.id AS "_id", x.vat_id AS "USt-IdNr.", x.name AS "Name", x.street AS "Straße", x.postal_code AS "PLZ", x.city AS "Ort", x.result AS "Ergebnis", x.created_at AS "Abgefragt" FROM s, vat_check x WHERE x.partner_id = ANY(s.partners)` },
  { key: "invoice", title: "Rechnungen", treatment: "keep", reason: "retention", classKey: "invoice_out", sql: `SELECT x.id AS "_id", x.number AS "Nummer", x.invoice_date AS "Datum", x.title AS "Titel", x.gross_total AS "Brutto" FROM s, invoice x WHERE x.partner_id = ANY(s.partners) AND x.status = 'issued'` },
  { key: "sales", title: "Angebote und Aufträge", treatment: "keep", reason: "retention", classKey: "business_letter", sql: `SELECT x.id AS "_id", x.number AS "Nummer", x.kind AS "Art", x.title AS "Titel", x.document_date AS "Datum" FROM s, sales_document x WHERE x.contact_id = ANY(s.contacts) OR x.partner_id = ANY(s.partners)` },
  { key: "repair", title: "Reparaturen", treatment: "keep", reason: "contract", sql: `SELECT x.id AS "_id", x.number AS "Nummer", x.device_name AS "Gerät", x.status AS "Status", x.created_at AS "Angelegt" FROM s, repair_order x WHERE x.contact_id = ANY(s.contacts) OR x.partner_id = ANY(s.partners)` },
  { key: "project", title: "Projekte", treatment: "keep", reason: "contract", sql: `SELECT x.id AS "_id", x.number AS "Nummer", x.title AS "Titel", x.status AS "Status", x.created_at AS "Angelegt" FROM s, project x WHERE x.contact_id = ANY(s.contacts) OR x.partner_id = ANY(s.partners)` },
  { key: "ticket", title: "Tickets", treatment: "keep", reason: "contract", sql: `SELECT x.id AS "_id", x.number AS "Nummer", x.title AS "Titel", x.description AS "Beschreibung", x.status AS "Status", x.created_at AS "Angelegt" FROM s, task x WHERE x.contact_id = ANY(s.contacts) OR x.created_by = ANY(s.users) OR x.partner_id = ANY(s.partners)` },
  { key: "message", title: "Eigene Nachrichten in Tickets", treatment: "keep", reason: "evidence", sql: `SELECT x.id AS "_id", t.number AS "Ticket", x.author_name AS "Name", x.body AS "Text", x.created_at AS "Zeitpunkt" FROM s, task_message x JOIN task t ON t.id = x.task_id WHERE x.author_id = ANY(s.users)` },
  { key: "order", title: "Serviceaufträge", treatment: "keep", reason: "retention", classKey: "service_report", sql: `SELECT x.id AS "_id", x.number AS "Nummer", x.title AS "Titel", x.status AS "Status", x.created_at AS "Angelegt" FROM s, service_order x WHERE x.contact_id = ANY(s.contacts) OR x.partner_id = ANY(s.partners)` },
  { key: "upload", title: "Hochgeladene Dateien", treatment: "keep", reason: "contract", sql: `SELECT x.id AS "_id", t.number AS "Ticket", x.file_name AS "Datei", x.uploaded_by_name AS "Name", x.created_at AS "Zeitpunkt" FROM s, attachment x JOIN task t ON t.id = x.task_id WHERE x.uploaded_by = ANY(s.users) AND x.deleted_at IS NULL` },
  { key: "mail_in", title: "Empfangene E-Mails", treatment: "anonymise", sql: `SELECT x.id AS "_id", x.received_at AS "Empfangen", x.from_address AS "Absender", x.from_name AS "Name", x.subject AS "Betreff", x.body AS "Text" FROM s, mail_inbound x WHERE s.emails <> '{}' AND lower(x.from_address) = ANY(s.emails)`,
    apply: async (c, ids, tenantId) => {
      for (const m of (await c.query("SELECT raw_storage, raw_key FROM mail_inbound WHERE id = ANY($1) AND raw_key IS NOT NULL", [ids])).rows) await enqueue(c, tenantId, "file.remove", `file.remove:${m.raw_key}`, null, { storage: m.raw_storage, key: m.raw_key });
      await c.query("UPDATE mail_inbound SET from_address = $2, from_name = '', subject = '', body = '', raw_storage = NULL, raw_key = NULL WHERE id = ANY($1)", [ids, GONE_MAIL]);
    } },
  { key: "mail_out", title: "Versendete E-Mails", treatment: "anonymise", sql: `SELECT x.id AS "_id", x.created_at AS "Erstellt", x.recipient AS "Empfänger", x.recipient_name AS "Name", x.subject AS "Betreff", x.body AS "Text", x.status AS "Status" FROM s, mail_outbound x WHERE s.emails <> '{}' AND lower(x.recipient) = ANY(s.emails) AND x.status <> 'queued' AND x.sales_file_id IS NULL AND NOT EXISTS (SELECT 1 FROM mail_file f WHERE f.mail_id = x.id) AND NOT EXISTS (SELECT 1 FROM supply_mail f WHERE f.mail_id = x.id) AND NOT EXISTS (SELECT 1 FROM service_report_mail f WHERE f.mail_id = x.id) AND NOT EXISTS (SELECT 1 FROM time_sheet f WHERE f.mail_id = x.id) AND NOT EXISTS (SELECT 1 FROM cash_receipt_mail f WHERE f.mail_id = x.id)`,
    apply: (c, ids) => c.query("UPDATE mail_outbound SET recipient = $2, recipient_name = '', sent_to = '', subject = '', body = '', sealed_body = NULL, detail = '', bounce_text = '' WHERE id = ANY($1)", [ids, GONE_MAIL]) },
  { key: "mail_undeliverable", title: "Als unzustellbar gekennzeichnete Adressen", treatment: "erase", sql: `SELECT x.id AS "_id", x.address AS "Adresse", x.code AS "Statuscode", x.created_at AS "Gekennzeichnet" FROM s, mail_undeliverable x WHERE s.emails <> '{}' AND lower(x.address) = ANY(s.emails)`,
    apply: (c, ids) => c.query("DELETE FROM mail_undeliverable WHERE id = ANY($1)", [ids]) },
  { key: "mail_letter", title: "Versendete E-Mails mit Belegen", treatment: "keep", reason: "retention", classKey: "business_letter", sql: `SELECT x.id AS "_id", x.created_at AS "Erstellt", x.recipient AS "Empfänger", x.recipient_name AS "Name", x.subject AS "Betreff", x.status AS "Status" FROM s, mail_outbound x WHERE s.emails <> '{}' AND lower(x.recipient) = ANY(s.emails) AND (x.status = 'queued' OR x.sales_file_id IS NOT NULL OR EXISTS (SELECT 1 FROM mail_file f WHERE f.mail_id = x.id) OR EXISTS (SELECT 1 FROM supply_mail f WHERE f.mail_id = x.id) OR EXISTS (SELECT 1 FROM service_report_mail f WHERE f.mail_id = x.id) OR EXISTS (SELECT 1 FROM time_sheet f WHERE f.mail_id = x.id) OR EXISTS (SELECT 1 FROM cash_receipt_mail f WHERE f.mail_id = x.id))` },
  { key: "supply_reply", title: "Antworten zu Einkaufsbelegen", treatment: "keep", reason: "retention", classKey: "business_letter", sql: `SELECT x.id AS "_id", x.received_at AS "Empfangen", x.from_address AS "Absender", x.from_name AS "Name", x.subject AS "Betreff", x.body AS "Text" FROM s, supply_reply x WHERE s.emails <> '{}' AND lower(x.from_address) = ANY(s.emails)` },
  { key: "confirmation", title: "Bestätigte Leistungsnachweise", treatment: "keep", reason: "retention", classKey: "service_report", sql: `SELECT x.id AS "_id", r.number AS "Auftrag", x.name AS "Name", x.channel AS "Weg", x.note AS "Bemerkung", x.created_at AS "Zeitpunkt" FROM s, service_report_confirmation x JOIN service_report r ON r.id = x.report_id JOIN service_order o ON o.id = r.order_id WHERE o.contact_id = ANY(s.contacts)` },
  { key: "handover", title: "Quittierte Lieferungen", treatment: "keep", reason: "retention", classKey: "delivery_note", sql: `SELECT x.id AS "_id", d.number AS "Lieferschein", x.name AS "Name", x.handed_over_at AS "Zeitpunkt" FROM s, delivery_handover x JOIN delivery d ON d.id = x.delivery_id WHERE d.contact_id = ANY(s.contacts)` },
  { key: "decision", title: "Entscheidungen zu Angeboten", treatment: "keep", reason: "retention", classKey: "business_letter", sql: `SELECT x.id AS "_id", d.number AS "Angebot", x.decision AS "Entscheidung", x.name AS "Name", x.note AS "Bemerkung", x.created_at AS "Zeitpunkt" FROM s, quote_decision x JOIN sales_document d ON d.id = x.document_id WHERE x.created_by = ANY(s.users) OR d.contact_id = ANY(s.contacts)` },
  { key: "signature_link", title: "Links zum Unterschreiben", treatment: "keep", reason: "evidence", sql: `SELECT x.id AS "_id", coalesce(d.number, o.number || '-KV' || e.revision) AS "Dokument", x.recipient_name AS "Name", x.recipient_email AS "E-Mail", x.status AS "Stand", x.opened_at AS "Geöffnet", x.created_at AS "Erstellt" FROM s CROSS JOIN signature_request x LEFT JOIN repair_estimate e ON e.id = x.estimate_id LEFT JOIN repair_order o ON o.id = e.order_id LEFT JOIN sales_document d ON d.id = x.quote_id WHERE (o.contact_id = ANY(s.contacts) OR o.partner_id = ANY(s.partners) OR d.contact_id = ANY(s.contacts) OR d.partner_id = ANY(s.partners) OR (x.recipient_email <> '' AND lower(x.recipient_email) = ANY(s.emails)))` },
  { key: "signature", title: "Unterschriebene Angebote und Voranschläge", treatment: "keep", reason: "retention", classKey: "business_letter", sql: `SELECT x.id AS "_id", x.number AS "Dokument", x.name AS "Name", x.channel AS "Weg", x.created_at AS "Zeitpunkt" FROM s CROSS JOIN signature_proof x LEFT JOIN repair_estimate e ON e.id = x.estimate_id LEFT JOIN repair_order o ON o.id = e.order_id LEFT JOIN sales_document d ON d.id = x.quote_id WHERE (o.contact_id = ANY(s.contacts) OR o.partner_id = ANY(s.partners) OR d.contact_id = ANY(s.contacts) OR d.partner_id = ANY(s.partners))` },
  { key: "rating", title: "Bewertungen", treatment: "keep", reason: "evidence", sql: `SELECT x.id AS "_id", t.number AS "Ticket", x.score AS "Bewertung", x.comment AS "Kommentar", x.created_at AS "Zeitpunkt" FROM s, ticket_rating x JOIN task t ON t.id = x.task_id WHERE x.rated_by = ANY(s.users)` },
  { key: "feedback", title: "Rückmeldungen zu Artikeln", treatment: "anonymise", sql: `SELECT x.id AS "_id", x.helpful AS "Hilfreich", x.comment AS "Kommentar", x.created_at AS "Zeitpunkt" FROM s, kb_feedback x WHERE x.user_id = ANY(s.users) AND x.comment <> ''`,
    apply: (c, ids) => c.query("UPDATE kb_feedback SET comment = '' WHERE id = ANY($1)", [ids]) },
  { key: "consent", title: "Einwilligungen", treatment: "keep", reason: "evidence", sql: `SELECT x.id AS "_id", x.purpose AS "Zweck", x.wording AS "Wortlaut", x.granted_on AS "Erteilt", x.withdrawn_on AS "Widerrufen" FROM s, doc_consent x WHERE x.contact_id = ANY(s.contacts) OR (${mine})` },
  { key: "user", title: "Benutzerkonto", treatment: "anonymise", auth: true, sql: `SELECT ${userColumns} FROM s, app_user x WHERE x.id = ANY(s.users) AND NOT ${active} AND x.display_name <> '${GONE}'` },
  { key: "user_active", title: "Aktives Benutzerkonto", treatment: "keep", reason: "active", sql: `SELECT ${userColumns} FROM s, app_user x WHERE x.id = ANY(s.users) AND ${active}` },
  { key: "notification", title: "Hinweise in der Anwendung", treatment: "keep", reason: "account", sql: `SELECT x.id AS "_id", x.event AS "Ereignis", x.data AS "Inhalt", x.created_at AS "Zeitpunkt" FROM s, notification x WHERE x.user_id = ANY(s.users)` },
  { key: "time", title: "Arbeitszeiten", treatment: "keep", reason: "employment", sql: `SELECT x.id AS "_id", x.day AS "Tag", x.description AS "Tätigkeit", x.work_seconds AS "Arbeit (Sekunden)", x.travel_seconds AS "Fahrt (Sekunden)", x.status AS "Stand" FROM s, time_entry x WHERE x.user_id = ANY(s.users)` },
  { key: "worktime", title: "Kommen, Gehen und Pausen", treatment: "keep", reason: "employment", sql: `SELECT x.id AS "_id", x.day AS "Tag", x.started_at AS "Kommen", x.ended_at AS "Gehen", x.breaks::text AS "Pausen", x.removed AS "Entfernt" FROM s, worktime_shift x WHERE x.user_id = ANY(s.users)` },
  { key: "worktime_payout", title: "Ausgezahlte Überstunden", treatment: "keep", reason: "employment", sql: `SELECT x.id AS "_id", x.day AS "Tag", x.minutes AS "Minuten", x.note AS "Notiz", x.withdrawn_at IS NOT NULL AS "Zurückgenommen" FROM s, worktime_payout x WHERE x.user_id = ANY(s.users)` },
  { key: "worktime_reduction", title: "Gekürzte Überstunden", treatment: "keep", reason: "employment", sql: `SELECT x.id AS "_id", x.month AS "Monat", x.minutes AS "Minuten", CASE x.kind WHEN 'cap' THEN 'über der Obergrenze' ELSE 'verfallen' END AS "Grund", x.limit_minutes AS "Obergrenze", x.origin_month AS "Entstanden", x.withdrawn_at IS NOT NULL AS "Zurückgenommen" FROM s, worktime_reduction x WHERE x.user_id = ANY(s.users)` },
  { key: "absence", title: "Abwesenheiten", treatment: "keep", reason: "employment", sql: `SELECT x.id AS "_id", x.kind AS "Art", x.first_day AS "Von", x.last_day AS "Bis", x.part AS "Umfang", x.from_time AS "Ab", x.to_time AS "Bis Uhrzeit" FROM s, absence x WHERE x.user_id = ANY(s.users)` },
  { key: "request", title: "Betroffenenanfragen", treatment: "keep", reason: "evidence", sql: `SELECT x.id AS "_id", x.number AS "Nummer", x.kind AS "Art", x.received_on AS "Eingang", x.status AS "Stand" FROM s, doc_request x WHERE (${mine}) OR x.contact_id = ANY(s.contacts) OR x.user_id = ANY(s.users) OR x.person_partner_id = ANY(s.partners)` },
  { key: "replay", title: "Wiederholte Löschungen", treatment: "keep", reason: "evidence", sql: `SELECT x.id AS "_id", x.number AS "Nummer", x.erased_at AS "Gelöscht", x.handled_at AS "Wiederholt" FROM s, erasure_replay x WHERE x.contact_id = ANY(s.contacts) OR x.user_id = ANY(s.users) OR x.person_partner_id = ANY(s.partners)` },
  { key: "audit", title: "Änderungsprotokoll", treatment: "keep", reason: "evidence", sql: `SELECT x.id AS "_id", x.at AS "Zeitpunkt", x.action AS "Vorgang", x.entity AS "Bereich", CASE WHEN x.entity_id = ANY(s.contacts || s.users || s.partners) THEN x.changes END AS "Änderungen" FROM s, audit_event x WHERE x.actor_id = ANY(s.users) OR x.entity_id = ANY(s.contacts || s.users || s.partners)` },
];

const args = (x: Subject) => [x.contactId ? [x.contactId] : [], x.email ? [x.email.toLowerCase()] : [], x.userId ? [x.userId] : [], x.partnerId ? [x.partnerId] : []];
/** Nach dem Zusammenführen liegen Angaben derselben Person beim stillgelegten und beim bleibenden Partner; beides gehört dazu. */
const WITH = `WITH RECURSIVE pairs AS (SELECT source_id AS a, target_id AS b FROM partner_merge UNION ALL SELECT key::uuid, value::uuid FROM partner_merge, jsonb_each_text(copies)),
  same (id) AS (SELECT unnest($1::uuid[] || $4::uuid[]) UNION SELECT CASE WHEN p.a = same.id THEN p.b ELSE p.a END FROM same JOIN pairs p ON same.id IN (p.a, p.b)),
  s AS (SELECT ARRAY(SELECT id FROM same WHERE EXISTS (SELECT 1 FROM contact k WHERE k.id = same.id)) AS contacts, $2::text[] AS emails, $3::uuid[] AS users, ARRAY(SELECT id FROM same WHERE EXISTS (SELECT 1 FROM business_partner k WHERE k.id = same.id)) AS partners)`;

export interface PlanLine { key: string; count: number; treatment: Treatment; reason: string; years: number | null; basis: string }
/** Was gelöscht, anonymisiert oder aufbewahrt wird, und warum. Dieselbe Liste steuert die Ausführung. */
export async function erasurePlan(c: Client, x: Subject): Promise<PlanLine[]> {
  // Eine Sperre auf dem Kunden der Person hält alles fest
  const held = (await c.query(
    `${WITH} SELECT EXISTS (SELECT 1 FROM s, business_partner b WHERE doc_on_hold(b.tenant_id, NULL, b.id, NULL) AND (b.id = ANY(s.partners) OR b.id IN (SELECT partner_id FROM contact WHERE id = ANY(s.contacts)))) OR doc_on_hold(current_tenant(), NULL, NULL, NULL) AS held`, args(x))).rows[0].held as boolean;
  const rules = new Map((await c.query("SELECT key, years, basis FROM doc_class_rule")).rows.map((r) => [r.key as string, r as { years: number | null; basis: string }]));
  const lines: PlanLine[] = [];
  for (const s of PERSON_SOURCES) {
    const count = (await c.query(`${WITH} SELECT count(*)::int AS n FROM (${s.sql}) q`, args(x))).rows[0].n as number;
    if (!count) continue;
    const blocked = held && s.treatment !== "keep", rule = s.classKey ? rules.get(s.classKey) : undefined;
    lines.push({ key: s.key, count, treatment: blocked ? "keep" : s.treatment, reason: blocked ? "hold" : s.reason ?? "", years: rule?.years ?? null, basis: rule?.basis ?? "" });
  }
  return lines;
}

/** Führt den Plan aus. Aufbewahrtes bleibt unberührt; Konten werden nur anonymisiert, wenn sie abgemeldet und in keinem anderen Unternehmen in Benutzung sind. */
export async function erasePerson(p: Principal, c: Client, x: Subject): Promise<{ lines: PlanLine[]; account: string | null }> {
  const lines = await erasurePlan(c, x);
  let account: string | null = null;
  // Kennungen vorab sammeln: nach dem Anonymisieren fände die E-Mail-Adresse nichts mehr
  const work: [Source, string[]][] = [];
  for (const line of lines.filter((l) => l.treatment !== "keep")) {
    const s = PERSON_SOURCES.find((k) => k.key === line.key)!;
    work.push([s, (await c.query(`${WITH} ${s.sql}`, args(x))).rows.map((r) => r._id as string)]);
  }
  // Aktivitäten vor dem Ansprechpartner, sonst verlören sie erst ihren Bezug
  for (const [s, ids] of work.sort(([a], [b]) => Number(a.key.startsWith("contact")) - Number(b.key.startsWith("contact")))) {
    if (s.auth) account = ids[0] ?? null;
    else await s.apply!(c, ids, p.tenantId);
  }
  return { lines, account };
}
export const ACCOUNT_TABLES = ["app_session", "app_grant", "oauth_request", "sso_flow", "auth_challenge", "user_identity", "passkey", "known_device", "recovery_code", "auth_token"] as const;
export async function anonymiseAccount(db: Database, p: Principal, userId: string): Promise<boolean> {
  return db.asAuth(async (c) => {
    // Unter der Sperre erneut prüfen: Konten gelten für mehrere Unternehmen
    await c.query("SELECT 1 FROM app_user WHERE id = $1 FOR UPDATE", [userId]);
    if ((await c.query("SELECT 1 FROM membership WHERE user_id = $1 AND (active OR tenant_id <> $2)", [userId, p.tenantId])).rowCount) return false;
    const { email } = (await c.query("SELECT email FROM app_user WHERE id = $1", [userId])).rows[0];
    await c.query("DELETE FROM login_failure WHERE email = $1", [email]);
    // Jede Tabelle der Anmeldung mit Bezug zur Person; ein Test vergleicht die Liste mit der Datenbank
    for (const table of ACCOUNT_TABLES) await c.query(`DELETE FROM ${table} WHERE user_id = $1`, [userId]);
    await c.query("UPDATE app_user SET email = $2, display_name = $3, password_hash = NULL, totp_secret = NULL, totp_enabled = false WHERE id = $1", [userId, `geloescht-${userId}@invalid.example`, GONE]);
    return true;
  }, p);
}

const show = (v: unknown): string => (v === null || v === undefined ? "" : v instanceof Date ? v.toISOString().replace("T", " ").slice(0, 16) + " UTC" : typeof v === "object" ? JSON.stringify(v) : String(v));
/** Auskunft: Übersicht zum Lesen, je Bereich eine Tabelle und alles zusammen als JSON. */
export async function personExport(zip: ZipFile, job: Job, { db }: JobContext, requestId: string, alive: () => Promise<void>) {
  const system = systemPrincipal(job.tenant_id);
  const request = (await db.asPrincipal(system, (c) => c.query(`SELECT number, person_name, email, contact_id AS "contactId", user_id AS "userId", person_partner_id AS "partnerId" FROM doc_request WHERE id = $1`, [requestId]))).rows[0];
  const processing = (await db.asPrincipal(system, (c) => c.query(`SELECT name, purpose, legal_basis, data_categories, recipients, retention FROM doc_processing WHERE status = 'active' ORDER BY name`))).rows;
  const company = (await db.asPrincipal(system, (c) => c.query("SELECT name FROM tenant WHERE id = $1", [job.tenant_id]))).rows[0].name as string;
  const parts: string[] = [], all: Record<string, unknown[]> = {};
  let count = 0;
  for (const s of PERSON_SOURCES) {
    await alive();
    const rows = (await db.asPrincipal(system, (c) => c.query(`${WITH} ${s.sql} LIMIT 20000`, args(request)))).rows.map(({ _id: _, ...r }) => r as Record<string, unknown>);
    if (!rows.length) continue;
    count += rows.length;
    all[s.key] = rows;
    const columns = Object.keys(rows[0]!);
    await zip.add(`daten/${s.title}.csv`, Buffer.from("\uFEFF" + toCsv([columns, ...rows.map((r) => columns.map((k) => show(r[k])))]), "utf8"));
    parts.push(`<h2>${escapeHtml(s.title)} (${rows.length})</h2><table><thead><tr>${columns.map((k) => `<th scope="col">${escapeHtml(k)}</th>`).join("")}</tr></thead><tbody>${
      rows.slice(0, 200).map((r) => `<tr>${columns.map((k) => `<td>${escapeHtml(show(r[k]).slice(0, 2000))}</td>`).join("")}</tr>`).join("")}</tbody></table>${rows.length > 200 ? "<p>Weitere Einträge stehen in der CSV-Datei.</p>" : ""}`);
  }
  await zip.add("daten.json", Buffer.from(JSON.stringify({ person: request.person_name, erstellt: new Date().toISOString(), bereiche: all }, null, 2), "utf8"));
  await zip.add("uebersicht.html", Buffer.from(`<!doctype html><html lang="de"><head><meta charset="utf-8"><title>Auskunft ${escapeHtml(request.number)}</title><style>body{font:15px/1.5 sans-serif;margin:2rem auto;max-width:70rem;padding:0 1rem}table{border-collapse:collapse;width:100%;font-size:13px}th,td{border:1px solid #999;padding:.3rem .5rem;text-align:left;vertical-align:top;overflow-wrap:anywhere}</style></head><body>
<h1>Auskunft über gespeicherte Daten</h1><p>${escapeHtml(company)} · Vorgang ${escapeHtml(request.number)} · Person ${escapeHtml(request.person_name)}</p>
<p>Diese Übersicht zeigt die in Nexora One zu Ihrer Person gespeicherten Daten. Die Ordner enthalten dieselben Angaben zum Weiterverarbeiten (CSV, JSON).</p>
${processing.length ? `<h2>Zwecke und Rechtsgrundlagen</h2><table><thead><tr><th scope="col">Verarbeitung</th><th scope="col">Zweck</th><th scope="col">Rechtsgrundlage</th><th scope="col">Daten</th><th scope="col">Empfänger</th><th scope="col">Speicherdauer</th></tr></thead><tbody>${processing.map((r) => `<tr>${Object.values(r).map((v) => `<td>${escapeHtml(show(v))}</td>`).join("")}</tr>`).join("")}</tbody></table>` : ""}
${parts.join("\n") || "<p>Es wurden keine Daten gefunden.</p>"}
<h2>Ihre Rechte</h2><p>Sie können Berichtigung, Löschung, Einschränkung der Verarbeitung und Übertragung Ihrer Daten verlangen, der Verarbeitung widersprechen und sich bei einer Datenschutz-Aufsichtsbehörde beschweren.</p></body></html>`, "utf8"));
  return { number: request.number as string, entries: count, areas: Object.fromEntries(Object.entries(all).map(([k, v]) => [k, v.length])) };
}
