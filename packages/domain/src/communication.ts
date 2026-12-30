import type { Issue } from "./validation.ts";

// ── Ereignisse und Vorgaben ──

export interface NotificationEvent { key: string; /** Kunden erhalten dieses Ereignis ebenfalls */ external: boolean; app: boolean; email: boolean; /** E-Mail überhaupt möglich */ mailable: boolean; /** nur für Kunden, das Team erhält es nie */ customerOnly?: true }
/** Einzige Quelle für Ereignisse und Vorgaben; Benutzer können je Ereignis abweichen. */
export const NOTIFICATION_EVENTS: readonly NotificationEvent[] = [
  { key: "ticket_created", external: true, app: true, email: true, mailable: true },
  { key: "ticket_reply", external: true, app: true, email: true, mailable: true },
  { key: "ticket_status", external: true, app: true, email: true, mailable: true },
  { key: "ticket_assigned", external: false, app: true, email: true, mailable: true },
  { key: "sla_escalation", external: false, app: true, email: true, mailable: true },
  { key: "ticket_note", external: false, app: true, email: false, mailable: false },
  { key: "ticket_file", external: true, app: true, email: false, mailable: false },
  { key: "mail_review", external: false, app: true, email: false, mailable: false },
  { key: "mail_bounce", external: false, app: true, email: false, mailable: false },
  { key: "mail_reauth", external: false, app: true, email: false, mailable: false },
  { key: "itsm_change", external: false, app: true, email: false, mailable: false },
  { key: "itsm_major", external: false, app: true, email: false, mailable: false },
  { key: "itsm_alert", external: false, app: true, email: false, mailable: false },
  { key: "itsm_monitor", external: false, app: true, email: false, mailable: false },
  { key: "itsm_expiry", external: false, app: true, email: true, mailable: true },
  { key: "itsm_status", external: true, app: true, email: false, mailable: true },
  { key: "ticket_escalated", external: false, app: true, email: false, mailable: false },
  { key: "ticket_held", external: false, app: true, email: false, mailable: false },
  { key: "ola_overdue", external: false, app: true, email: true, mailable: true },
  { key: "einvoice_received", external: false, app: true, email: false, mailable: false },
  { key: "follow_up_due", external: false, app: true, email: false, mailable: false },
  { key: "sales_decision", external: false, app: true, email: true, mailable: true },
  { key: "sales_followup", external: false, app: true, email: false, mailable: false },
  { key: "repair_decision", external: false, app: true, email: true, mailable: true },
  { key: "estimate_overrun", external: false, app: true, email: false, mailable: false },
  { key: "maintenance_overdue", external: false, app: true, email: false, mailable: false },
  { key: "supplier_notice", external: false, app: true, email: false, mailable: false },
  { key: "parts_to_order", external: false, app: true, email: false, mailable: false },
  { key: "parts_ready", external: false, app: true, email: false, mailable: false },
  { key: "supplier_reply", external: false, app: true, email: false, mailable: false },
  { key: "expense_refund", external: false, app: true, email: false, mailable: false },
  { key: "worktime_overtime", external: false, app: true, email: false, mailable: false },
  { key: "time_sheet_due", external: false, app: true, email: false, mailable: false },
  { key: "project_acceptance", external: false, app: true, email: false, mailable: false },
  { key: "contract_alert", external: false, app: true, email: false, mailable: false },
  { key: "workflow_notice", external: false, app: true, email: true, mailable: true },
  { key: "workflow_approval", external: false, app: true, email: true, mailable: true },
  { key: "workflow_failed", external: false, app: true, email: false, mailable: false },
  { key: "report_ready", external: false, app: true, email: true, mailable: true },
  { key: "doc_alarm", external: false, app: true, email: false, mailable: false },
  { key: "doc_privacy", external: false, app: true, email: false, mailable: false },
  { key: "visit", external: true, app: true, email: true, mailable: true },
  { key: "repair_update", external: true, app: true, email: true, mailable: true, customerOnly: true },
  { key: "inventory_due", external: false, app: true, email: true, mailable: true },
  { key: "decision_needed", external: false, app: true, email: true, mailable: true },
  { key: "order_ready", external: false, app: true, email: true, mailable: true },
  { key: "knowledge_due", external: false, app: true, email: true, mailable: true },
  { key: "device_sync", external: false, app: true, email: false, mailable: false },
  { key: "system_alert", external: false, app: true, email: true, mailable: true },
];
/** Meldungen an Kunden, die der Mandant einzeln abschalten kann; je Meldung gibt es die Vorlage `customer_…`. */
export const CUSTOMER_NOTICES = ["visit_planned", "visit_confirmed", "visit_moved", "visit_cancelled", "visit_reminder", "visit_on_the_way", "visit_delayed", "repair_estimate", "repair_ready", "repair_pickup", "repair_returned"] as const;
export type CustomerNotice = (typeof CUSTOMER_NOTICES)[number];

export const ESCALATION_RECIPIENTS = ["assignee", "team", "owner"] as const;

// ── Vorlagen ──

export type MailLanguage = "de" | "en";
export interface TemplateText { subject: string; body: string }
export interface MailTemplate { key: string; audience: "customer" | "staff"; placeholders: readonly string[]; de: TemplateText; en: TemplateText }

const DOCUMENT = ["recipient.name", "company.name", "document.type", "document.number", "document.date", "document.total", "document.due"] as const;
const COMMON = ["recipient.name", "company.name", "ticket.number", "ticket.title", "ticket.status", "ticket.priority", "ticket.url"] as const;

const SUPPLIER_DOCUMENT = ["recipient.name", "company.name", "document.type", "document.number", "document.date", "message.text", "sender.name"] as const;
const SALES_DOCUMENT = ["recipient.name", "company.name", "customer.name", "document.number", "document.title", "document.total", "portal.url"] as const;

const VISIT = ["recipient.name", "company.name", "customer.name", "order.number", "order.title", "visit.time", "visit.place", "visit.note", "portal.url"] as const;
const ON_SITE = ["recipient.name", "company.name", "customer.name", "order.number", "order.title", "visit.arrival", "visit.place", "portal.url"] as const;
const REPAIR = ["recipient.name", "company.name", "customer.name", "repair.number", "repair.device", "portal.url"] as const;
/** Kundentext mit Anrede und Unterschrift */
const letter = (de: TemplateText, en: TemplateText) => ({
  de: { subject: de.subject, body: `Guten Tag {{recipient.name}},\n\n${de.body}\n\n{{company.name}}` }, en: { subject: en.subject, body: `Hello {{recipient.name}},\n\n${en.body}\n\n{{company.name}}` },
});
const WHEN_DE = "{{visit.time}}\nOrt: {{visit.place}}\nAuftrag: {{order.number}} {{order.title}}", WHEN_EN = "{{visit.time}}\nPlace: {{visit.place}}\nOrder: {{order.number}} {{order.title}}";
const WHERE_DE = "Ort: {{visit.place}}\nAuftrag: {{order.number}} {{order.title}}", WHERE_EN = "Place: {{visit.place}}\nOrder: {{order.number}} {{order.title}}";

export const MAIL_TEMPLATES: readonly MailTemplate[] = [
  {
    key: "customer_service_status", audience: "customer", placeholders: ["recipient.name", "company.name", "status.title", "status.state", "message.text", "status.url"], ...letter(
      { subject: "{{status.state}}: {{status.title}}", body: "zu „{{status.title}}“ gibt es Neues. Stand: {{status.state}}\n\n{{message.text}}\n\nAlle Meldungen: {{status.url}}\n\nSie erhalten diese Nachricht, weil Statusmeldungen per E-Mail für Sie eingeschaltet sind. Abschalten können Sie das im Kundenportal oder mit einer kurzen Nachricht an uns." },
      { subject: "{{status.state}}: {{status.title}}", body: "there is news about “{{status.title}}”. Status: {{status.state}}\n\n{{message.text}}\n\nAll updates: {{status.url}}\n\nYou receive this message because status updates by email are switched on for you. You can switch them off in the customer portal or by sending us a short note." }),
  },
  // An Außenstehende ohne Zugang: Der Name ist nicht bekannt, die Anrede entfällt
  {
    key: "status_confirm", audience: "customer", placeholders: ["company.name", "confirm.url"],
    de: { subject: "Bitte bestätigen: Statusmeldungen von {{company.name}}", body: "Guten Tag,\n\nmit dieser Adresse wurden Statusmeldungen von {{company.name}} bestellt. Bitte bestätigen Sie das hier:\n{{confirm.url}}\n\nHaben Sie nichts bestellt, müssen Sie nichts tun. Ohne Bestätigung erhalten Sie keine Meldungen, und die Adresse wird nach zwei Tagen gelöscht.\n\n{{company.name}}" },
    en: { subject: "Please confirm: status updates from {{company.name}}", body: "Hello,\n\nstatus updates from {{company.name}} were requested for this address. Please confirm here:\n{{confirm.url}}\n\nIf you did not request this, there is nothing you need to do. Without confirmation you will receive no updates and the address will be deleted after two days.\n\n{{company.name}}" },
  },
  {
    key: "status_public", audience: "customer", placeholders: ["company.name", "status.title", "status.state", "message.text", "unsubscribe.url"],
    de: { subject: "{{status.state}}: {{status.title}}", body: "Guten Tag,\n\nzu „{{status.title}}“ gibt es Neues. Stand: {{status.state}}\n\n{{message.text}}\n\n{{company.name}}\n\nKeine Statusmeldungen mehr erhalten: {{unsubscribe.url}}" },
    en: { subject: "{{status.state}}: {{status.title}}", body: "Hello,\n\nthere is news about “{{status.title}}”. Status: {{status.state}}\n\n{{message.text}}\n\n{{company.name}}\n\nStop receiving status updates: {{unsubscribe.url}}" },
  },
  {
    key: "customer_created", audience: "customer", placeholders: [...COMMON, "ticket.description"],
    de: { subject: "{{ticket.number}} eingegangen: {{ticket.title}}", body: "Guten Tag {{recipient.name}},\n\nwir haben Ihre Meldung erhalten und unter {{ticket.number}} aufgenommen.\n\n{{ticket.title}}\n{{ticket.description}}\n\nStand und Antworten: {{ticket.url}}\n\n{{company.name}}" },
    en: { subject: "{{ticket.number}} received: {{ticket.title}}", body: "Hello {{recipient.name}},\n\nwe have received your report and filed it as {{ticket.number}}.\n\n{{ticket.title}}\n{{ticket.description}}\n\nStatus and replies: {{ticket.url}}\n\n{{company.name}}" },
  },
  {
    key: "customer_reply", audience: "customer", placeholders: [...COMMON, "message.author", "message.text"],
    de: { subject: "Antwort zu {{ticket.number}}: {{ticket.title}}", body: "Guten Tag {{recipient.name}},\n\n{{message.author}} schreibt zu {{ticket.number}} (Status: {{ticket.status}}):\n\n{{message.text}}\n\nZum Ticket: {{ticket.url}}\n\n{{company.name}}" },
    en: { subject: "Reply to {{ticket.number}}: {{ticket.title}}", body: "Hello {{recipient.name}},\n\n{{message.author}} wrote regarding {{ticket.number}} (status: {{ticket.status}}):\n\n{{message.text}}\n\nOpen ticket: {{ticket.url}}\n\n{{company.name}}" },
  },
  {
    key: "customer_status", audience: "customer", placeholders: COMMON,
    de: { subject: "{{ticket.number}}: {{ticket.status}}", body: "Guten Tag {{recipient.name}},\n\nder Status Ihres Tickets {{ticket.number}} „{{ticket.title}}“ ist jetzt: {{ticket.status}}.\n\nZum Ticket: {{ticket.url}}\n\n{{company.name}}" },
    en: { subject: "{{ticket.number}}: {{ticket.status}}", body: "Hello {{recipient.name}},\n\nyour ticket {{ticket.number}} “{{ticket.title}}” is now: {{ticket.status}}.\n\nOpen ticket: {{ticket.url}}\n\n{{company.name}}" },
  },
  {
    key: "customer_resolved", audience: "customer", placeholders: [...COMMON, "ticket.resolution"],
    de: { subject: "Gelöst: {{ticket.number}} {{ticket.title}}", body: "Guten Tag {{recipient.name}},\n\nIhr Ticket {{ticket.number}} „{{ticket.title}}“ ist gelöst:\n\n{{ticket.resolution}}\n\nBitte bestätigen Sie die Lösung oder melden Sie sich, wenn das Problem weiter besteht: {{ticket.url}}\n\n{{company.name}}" },
    en: { subject: "Resolved: {{ticket.number}} {{ticket.title}}", body: "Hello {{recipient.name}},\n\nyour ticket {{ticket.number}} “{{ticket.title}}” has been resolved:\n\n{{ticket.resolution}}\n\nPlease confirm the solution or let us know if the problem persists: {{ticket.url}}\n\n{{company.name}}" },
  },
  {
    key: "external_question", audience: "staff", placeholders: ["recipient.name", "company.name", "ticket.number", "message.subject", "message.text", "sender.name"],
    de: { subject: "{{message.subject}} ({{ticket.number}})", body: "Guten Tag {{recipient.name}},\n\n{{message.text}}\n\nBitte antworten Sie direkt auf diese E-Mail.\n\n{{sender.name}}\n{{company.name}}" },
    en: { subject: "{{message.subject}} ({{ticket.number}})", body: "Hello {{recipient.name}},\n\n{{message.text}}\n\nPlease reply directly to this email.\n\n{{sender.name}}\n{{company.name}}" },
  },
  {
    key: "staff_created", audience: "staff", placeholders: [...COMMON, "ticket.description", "customer.name"],
    de: { subject: "Neu: {{ticket.number}} {{ticket.title}} ({{customer.name}})", body: "Neues Ticket von {{customer.name}}, Priorität {{ticket.priority}}:\n\n{{ticket.title}}\n{{ticket.description}}\n\n{{ticket.url}}" },
    en: { subject: "New: {{ticket.number}} {{ticket.title}} ({{customer.name}})", body: "New ticket from {{customer.name}}, priority {{ticket.priority}}:\n\n{{ticket.title}}\n{{ticket.description}}\n\n{{ticket.url}}" },
  },
  {
    key: "staff_reply", audience: "staff", placeholders: [...COMMON, "message.author", "message.text", "customer.name"],
    de: { subject: "Kundenantwort: {{ticket.number}} {{ticket.title}}", body: "{{message.author}} ({{customer.name}}) schreibt zu {{ticket.number}}:\n\n{{message.text}}\n\n{{ticket.url}}" },
    en: { subject: "Customer reply: {{ticket.number}} {{ticket.title}}", body: "{{message.author}} ({{customer.name}}) wrote regarding {{ticket.number}}:\n\n{{message.text}}\n\n{{ticket.url}}" },
  },
  {
    key: "staff_status", audience: "staff", placeholders: [...COMMON, "actor.name", "customer.name"],
    de: { subject: "{{ticket.number}}: {{ticket.status}}", body: "{{actor.name}} hat {{ticket.number}} „{{ticket.title}}“ ({{customer.name}}) geändert auf: {{ticket.status}}.\n\n{{ticket.url}}" },
    en: { subject: "{{ticket.number}}: {{ticket.status}}", body: "{{actor.name}} changed {{ticket.number}} “{{ticket.title}}” ({{customer.name}}) to: {{ticket.status}}.\n\n{{ticket.url}}" },
  },
  {
    key: "staff_assigned", audience: "staff", placeholders: [...COMMON, "actor.name", "customer.name"],
    de: { subject: "Ihnen zugewiesen: {{ticket.number}} {{ticket.title}}", body: "{{actor.name}} hat Ihnen {{ticket.number}} „{{ticket.title}}“ zugewiesen.\n\nKunde: {{customer.name}}\nPriorität: {{ticket.priority}}\n\n{{ticket.url}}" },
    en: { subject: "Assigned to you: {{ticket.number}} {{ticket.title}}", body: "{{actor.name}} assigned {{ticket.number}} “{{ticket.title}}” to you.\n\nCustomer: {{customer.name}}\nPriority: {{ticket.priority}}\n\n{{ticket.url}}" },
  },
  {
    key: "staff_escalation", audience: "staff", placeholders: [...COMMON, "customer.name", "sla.target", "sla.due", "sla.state"],
    de: { subject: "{{sla.target}} {{sla.state}}: {{ticket.number}} {{ticket.title}}", body: "{{sla.target}} für {{ticket.number}} „{{ticket.title}}“ ({{customer.name}}) ist {{sla.state}}.\n\nFrist: {{sla.due}}\nPriorität: {{ticket.priority}}\nStatus: {{ticket.status}}\n\n{{ticket.url}}" },
    en: { subject: "{{sla.target}} {{sla.state}}: {{ticket.number}} {{ticket.title}}", body: "{{sla.target}} for {{ticket.number}} “{{ticket.title}}” ({{customer.name}}) is {{sla.state}}.\n\nDue: {{sla.due}}\nPriority: {{ticket.priority}}\nStatus: {{ticket.status}}\n\n{{ticket.url}}" },
  },
  {
    key: "staff_ola", audience: "staff", placeholders: [...COMMON, "customer.name", "team.name", "ola.target"],
    de: { subject: "Interne Frist überschritten: {{ticket.number}} {{ticket.title}}", body: "{{ticket.number}} „{{ticket.title}}“ ({{customer.name}}) liegt länger als vereinbart bei {{team.name}}: {{ola.target}}.\n\nPriorität: {{ticket.priority}}\nStatus: {{ticket.status}}\n\n{{ticket.url}}" },
    en: { subject: "Internal deadline missed: {{ticket.number}} {{ticket.title}}", body: "{{ticket.number}} “{{ticket.title}}” ({{customer.name}}) has been with {{team.name}} longer than agreed: {{ola.target}}.\n\nPriority: {{ticket.priority}}\nStatus: {{ticket.status}}\n\n{{ticket.url}}" },
  },
  {
    key: "staff_order_ready", audience: "staff", placeholders: [...COMMON, "customer.name", "order.tasks"],
    de: { subject: "Bestellung bearbeiten: {{ticket.number}} {{ticket.title}}", body: "Die Bestellung {{ticket.number}} „{{ticket.title}}“ von {{customer.name}} kann bearbeitet werden.\n\nIhre Aufgaben:\n{{order.tasks}}\n\n{{ticket.url}}" },
    en: { subject: "Order to fulfil: {{ticket.number}} {{ticket.title}}", body: "Order {{ticket.number}} “{{ticket.title}}” from {{customer.name}} is ready to be worked on.\n\nYour tasks:\n{{order.tasks}}\n\n{{ticket.url}}" },
  },
  {
    key: "customer_quote", audience: "customer", placeholders: [...SALES_DOCUMENT, "document.valid"],
    de: { subject: "Angebot {{document.number}}: {{document.title}}", body: "Guten Tag {{recipient.name}},\n\nanbei erhalten Sie unser Angebot {{document.number}} „{{document.title}}“ über {{document.total}}, gültig bis {{document.valid}}.\n\nIn Ihrem Kundenportal können Sie es ansehen und annehmen: {{portal.url}}\n\n{{company.name}}" },
    en: { subject: "Quote {{document.number}}: {{document.title}}", body: "Hello {{recipient.name}},\n\nplease find attached our quote {{document.number}} “{{document.title}}” for {{document.total}}, valid until {{document.valid}}.\n\nYou can view and accept it in your customer portal: {{portal.url}}\n\n{{company.name}}" },
  },
  {
    key: "customer_quote_reminder", audience: "customer", placeholders: [...SALES_DOCUMENT, "document.valid"],
    de: { subject: "Erinnerung: Angebot {{document.number}}", body: "Guten Tag {{recipient.name}},\n\nzu unserem Angebot {{document.number}} „{{document.title}}“ haben wir noch keine Antwort erhalten. Es gilt bis {{document.valid}}.\n\nBei Fragen melden Sie sich gerne. Ansehen und annehmen: {{portal.url}}\n\n{{company.name}}" },
    en: { subject: "Reminder: quote {{document.number}}", body: "Hello {{recipient.name}},\n\nwe have not yet received a reply to our quote {{document.number}} “{{document.title}}”. It is valid until {{document.valid}}.\n\nPlease contact us with any questions. View and accept: {{portal.url}}\n\n{{company.name}}" },
  },
  {
    key: "customer_estimate", audience: "customer", placeholders: [...SALES_DOCUMENT, "document.valid"], ...letter(
      { subject: "Kostenvoranschlag {{document.number}}: {{document.title}}", body: "anbei erhalten Sie unseren Kostenvoranschlag {{document.number}} „{{document.title}}“ über voraussichtlich {{document.total}}, gültig bis {{document.valid}}.\n\nIn Ihrem Kundenportal können Sie ihn ansehen und annehmen: {{portal.url}}" },
      { subject: "Cost estimate {{document.number}}: {{document.title}}", body: "please find attached our cost estimate {{document.number}} “{{document.title}}” for an expected {{document.total}}, valid until {{document.valid}}.\n\nYou can view and accept it in your customer portal: {{portal.url}}" }),
  },
  {
    key: "customer_estimate_reminder", audience: "customer", placeholders: [...SALES_DOCUMENT, "document.valid"], ...letter(
      { subject: "Erinnerung: Kostenvoranschlag {{document.number}}", body: "zu unserem Kostenvoranschlag {{document.number}} „{{document.title}}“ haben wir noch keine Antwort erhalten. Er gilt bis {{document.valid}}.\n\nBei Fragen melden Sie sich gerne. Ansehen und annehmen: {{portal.url}}" },
      { subject: "Reminder: cost estimate {{document.number}}", body: "we have not yet received a reply to our cost estimate {{document.number}} “{{document.title}}”. It is valid until {{document.valid}}.\n\nPlease contact us with any questions. View and accept: {{portal.url}}" }),
  },
  {
    key: "customer_signature", audience: "customer", placeholders: [...SALES_DOCUMENT, "document.valid", "sign.url"], ...letter(
      { subject: "Bitte unterschreiben: {{document.number}}", body: "bitte prüfen und unterschreiben Sie {{document.number}} „{{document.title}}“ über {{document.total}}. Das geht am Telefon, Tablet oder Computer, ohne Anmeldung:\n\n{{sign.url}}\n\nDer Link ist nur für Sie bestimmt und gilt bis {{document.valid}}. Bitte leiten Sie ihn nicht weiter." },
      { subject: "Please sign: {{document.number}}", body: "please review and sign {{document.number}} “{{document.title}}” for {{document.total}}. You can do this on a phone, tablet or computer, without signing in:\n\n{{sign.url}}\n\nThe link is meant only for you and is valid until {{document.valid}}. Please do not forward it." }),
  },
  {
    key: "customer_order", audience: "customer", placeholders: SALES_DOCUMENT,
    de: { subject: "Auftragsbestätigung {{document.number}}: {{document.title}}", body: "Guten Tag {{recipient.name}},\n\nvielen Dank für Ihren Auftrag. Anbei erhalten Sie unsere Auftragsbestätigung {{document.number}} „{{document.title}}“ über {{document.total}}.\n\n{{company.name}}" },
    en: { subject: "Order confirmation {{document.number}}: {{document.title}}", body: "Hello {{recipient.name}},\n\nthank you for your order. Please find attached our order confirmation {{document.number}} “{{document.title}}” for {{document.total}}.\n\n{{company.name}}" },
  },
  {
    key: "staff_report", audience: "staff", placeholders: ["recipient.name", "company.name", "report.name", "report.date", "report.url"],
    de: { subject: "Bericht bereit: {{report.name}} ({{report.date}})", body: "Guten Tag {{recipient.name}},\n\nder Bericht „{{report.name}}“ vom {{report.date}} liegt für Sie bereit. Die Zahlen stehen aus Sicherheitsgründen nicht in dieser Nachricht:\n\n{{report.url}}\n\n{{company.name}}" },
    en: { subject: "Report ready: {{report.name}} ({{report.date}})", body: "Hello {{recipient.name}},\n\nthe report “{{report.name}}” dated {{report.date}} is ready for you. For security reasons the figures are not part of this message:\n\n{{report.url}}\n\n{{company.name}}" },
  },
  {
    key: "staff_system", audience: "staff", placeholders: ["recipient.name", "company.name", "alert.title", "alert.text", "system.url"],
    de: { subject: "{{alert.title}}", body: "Guten Tag {{recipient.name}},\n\n{{alert.text}}\n\nSystemzustand: {{system.url}}\n\n{{company.name}}" },
    en: { subject: "{{alert.title}}", body: "Hello {{recipient.name}},\n\n{{alert.text}}\n\nSystem status: {{system.url}}\n\n{{company.name}}" },
  },
  {
    key: "account_link", audience: "staff", placeholders: ["recipient.name", "company.name", "account.url"],
    de: { subject: "Ihr Zugang zu {{company.name}}", body: "Guten Tag {{recipient.name}},\n\nüber diesen Link legen Sie Ihr Passwort fest. Er ist 72 Stunden und nur einmal gültig:\n\n{{account.url}}\n\nWenn Sie diese Nachricht nicht erwartet haben, können Sie sie ignorieren.\n\n{{company.name}}" },
    en: { subject: "Your access to {{company.name}}", body: "Hello {{recipient.name}},\n\nuse this link to set your password. It is valid once and for 72 hours:\n\n{{account.url}}\n\nIf you did not expect this message, you can ignore it.\n\n{{company.name}}" },
  },
  {
    key: "password_reset", audience: "staff", placeholders: ["recipient.name", "company.name", "account.url"],
    de: { subject: "Neues Passwort für {{company.name}}", body: "Guten Tag {{recipient.name}},\n\nüber diesen Link legen Sie ein neues Passwort fest. Er ist 60 Minuten und nur einmal gültig:\n\n{{account.url}}\n\nHaben Sie das nicht angefordert, ist nichts zu tun: Ihr Passwort gilt weiter.\n\n{{company.name}}" },
    en: { subject: "New password for {{company.name}}", body: "Hello {{recipient.name}},\n\nuse this link to set a new password. It is valid once and for 60 minutes:\n\n{{account.url}}\n\nIf you did not request this, there is nothing to do: your password stays valid.\n\n{{company.name}}" },
  },
  {
    key: "security_notice", audience: "staff", placeholders: ["recipient.name", "company.name", "notice.text", "account.url"],
    de: { subject: "Sicherheitshinweis zu Ihrem Zugang", body: "Guten Tag {{recipient.name}},\n\n{{notice.text}}\n\nWaren Sie das nicht, beenden Sie unter {{account.url}} alle fremden Sitzungen, ändern Sie Ihr Passwort und melden Sie sich bei uns.\n\n{{company.name}}" },
    en: { subject: "Security notice about your account", body: "Hello {{recipient.name}},\n\n{{notice.text}}\n\nIf this was not you, end all unknown sessions at {{account.url}}, change your password and contact us.\n\n{{company.name}}" },
  },
  {
    key: "invoice_sent", audience: "customer", placeholders: DOCUMENT,
    de: { subject: "{{document.type}} {{document.number}} von {{company.name}}", body: "Guten Tag {{recipient.name}},\n\nanbei erhalten Sie die {{document.type}} {{document.number}} vom {{document.date}}.\n\nBetrag: {{document.total}}\nFällig am: {{document.due}}\n\n{{company.name}}" },
    en: { subject: "Invoice {{document.number}} from {{company.name}}", body: "Hello {{recipient.name}},\n\nplease find attached document {{document.number}} dated {{document.date}} ({{document.type}}).\n\nAmount: {{document.total}}\nDue on: {{document.due}}\n\n{{company.name}}" },
  },
  {
    key: "dunning_notice", audience: "customer", placeholders: DOCUMENT.filter((n) => n !== "document.date"),
    de: { subject: "{{document.type}} von {{company.name}}", body: "Guten Tag {{recipient.name}},\n\nzu Ihren offenen Rechnungen erhalten Sie anbei unser Schreiben „{{document.type}}“.\n\nOffen: {{document.total}}\nBitte zahlen Sie bis: {{document.due}}\n\n{{company.name}}" },
    en: { subject: "Payment reminder from {{company.name}}", body: "Hello {{recipient.name}},\n\nplease find attached our letter regarding your open invoices ({{document.type}}).\n\nOpen: {{document.total}}\nPlease pay by: {{document.due}}\n\n{{company.name}}" },
  },
  {
    key: "purchase_order_sent", audience: "customer", placeholders: SUPPLIER_DOCUMENT, ...letter(
      { subject: "{{document.type}} {{document.number}} von {{company.name}}", body: "anbei erhalten Sie unsere {{document.type}} {{document.number}} vom {{document.date}} als PDF.\n\n{{message.text}}\n\nBitte bestätigen Sie uns Preise und Liefertermin.\n\n{{sender.name}}" },
      { subject: "Purchase order {{document.number}} from {{company.name}}", body: "please find attached our purchase order {{document.number}} dated {{document.date}} as a PDF.\n\n{{message.text}}\n\nPlease confirm prices and delivery date.\n\n{{sender.name}}" }),
  },
  {
    key: "supplier_inquiry_sent", audience: "customer", placeholders: SUPPLIER_DOCUMENT, ...letter(
      { subject: "Anfrage {{document.number}} von {{company.name}}", body: "anbei erhalten Sie unsere Anfrage {{document.number}} als PDF. Bitte senden Sie uns Ihr Angebot.\n\n{{message.text}}\n\n{{sender.name}}" },
      { subject: "Request for quotation {{document.number}} from {{company.name}}", body: "please find attached our request for quotation {{document.number}} as a PDF. Please send us your offer.\n\n{{message.text}}\n\n{{sender.name}}" }),
  },
  {
    key: "purchase_agreement_sent", audience: "customer", placeholders: SUPPLIER_DOCUMENT, ...letter(
      { subject: "{{document.type}} {{document.number}} von {{company.name}}", body: "anbei erhalten Sie unsere Rahmenvereinbarung {{document.number}} vom {{document.date}} als PDF. Wir rufen die Mengen in Teilen ab.\n\n{{message.text}}\n\nBitte bestätigen Sie uns die Vereinbarung.\n\n{{sender.name}}" },
      { subject: "Framework agreement {{document.number}} from {{company.name}}", body: "please find attached our framework agreement {{document.number}} dated {{document.date}} as a PDF. We will call off the quantities in parts.\n\n{{message.text}}\n\nPlease confirm the agreement.\n\n{{sender.name}}" }),
  },
  {
    key: "purchase_order_cancelled", audience: "customer", placeholders: SUPPLIER_DOCUMENT, ...letter(
      { subject: "Storno: {{document.type}} {{document.number}} von {{company.name}}", body: "hiermit stornieren wir unsere {{document.type}} {{document.number}} vom {{document.date}}. Bitte liefern Sie nicht mehr.\n\n{{message.text}}\n\nBitte bestätigen Sie uns die Stornierung.\n\n{{sender.name}}" },
      { subject: "Cancellation: purchase order {{document.number}} from {{company.name}}", body: "we hereby cancel our purchase order {{document.number}} dated {{document.date}}. Please do not deliver.\n\n{{message.text}}\n\nPlease confirm the cancellation.\n\n{{sender.name}}" }),
  },
  {
    key: "supplier_inquiry_cancelled", audience: "customer", placeholders: SUPPLIER_DOCUMENT, ...letter(
      { subject: "Anfrage {{document.number}} erledigt", body: "unsere Anfrage {{document.number}} vom {{document.date}} hat sich erledigt. Sie müssen uns kein Angebot mehr senden. Vielen Dank für Ihre Mühe.\n\n{{message.text}}\n\n{{sender.name}}" },
      { subject: "Request for quotation {{document.number}} withdrawn", body: "our request for quotation {{document.number}} dated {{document.date}} is no longer needed. You do not have to send us an offer. Thank you for your time.\n\n{{message.text}}\n\n{{sender.name}}" }),
  },
  {
    key: "service_report_sent", audience: "customer", placeholders: ["recipient.name", "company.name", "document.number", "order.number", "order.title", "message.text", "sender.name"], ...letter(
      { subject: "Leistungsnachweis {{document.number}}: {{order.title}}", body: "anbei erhalten Sie den Leistungsnachweis {{document.number}} zu unserem Auftrag {{order.number}} „{{order.title}}“ als PDF.\n\n{{message.text}}\n\n{{sender.name}}" },
      { subject: "Service report {{document.number}}: {{order.title}}", body: "please find attached the service report {{document.number}} for our order {{order.number}} “{{order.title}}” as a PDF.\n\n{{message.text}}\n\n{{sender.name}}" }),
  },
  {
    key: "cash_receipt_sent", audience: "customer", placeholders: ["recipient.name", "company.name", "document.number", "receipt.total"], ...letter(
      { subject: "Ihr Kassenbon {{document.number}} von {{company.name}}", body: "vielen Dank für Ihren Einkauf. Anbei erhalten Sie Ihren Kassenbon {{document.number}} über {{receipt.total}} als PDF.\n\n{{company.name}}" },
      { subject: "Your receipt {{document.number}} from {{company.name}}", body: "thank you for your purchase. Please find attached your receipt {{document.number}} for {{receipt.total}} as a PDF.\n\n{{company.name}}" }),
  },
  {
    key: "time_sheet_sent", audience: "customer", placeholders: ["recipient.name", "company.name", "document.number", "sheet.month", "message.text", "sender.name"], ...letter(
      { subject: "Arbeitszeitblatt {{sheet.month}} von {{company.name}}", body: "anbei erhalten Sie das Arbeitszeitblatt für {{sheet.month}} als PDF.\n\n{{message.text}}\n\n{{sender.name}}" },
      { subject: "Time sheet {{sheet.month}} from {{company.name}}", body: "please find attached the time sheet for {{sheet.month}} as a PDF.\n\n{{message.text}}\n\n{{sender.name}}" }),
  },
  {
    key: "staff_workflow", audience: "staff", placeholders: ["recipient.name", "company.name", "message.subject", "message.text", "record.number", "record.url"],
    de: { subject: "{{message.subject}}", body: "Guten Tag {{recipient.name}},\n\n{{message.text}}\n\n{{record.number}}: {{record.url}}\n\n{{company.name}}" },
    en: { subject: "{{message.subject}}", body: "Hello {{recipient.name}},\n\n{{message.text}}\n\n{{record.number}}: {{record.url}}\n\n{{company.name}}" },
  },
  {
    key: "customer_workflow", audience: "customer", placeholders: ["recipient.name", "company.name", "message.subject", "message.text", "record.number"],
    de: { subject: "{{message.subject}}", body: "Guten Tag {{recipient.name}},\n\n{{message.text}}\n\n{{company.name}}" },
    en: { subject: "{{message.subject}}", body: "Hello {{recipient.name}},\n\n{{message.text}}\n\n{{company.name}}" },
  },
  {
    key: "customer_visit_planned", audience: "customer", placeholders: VISIT, ...letter(
      { subject: "Ihr Termin: {{visit.time}}", body: `wir haben einen Termin für Sie eingeplant:\n\n${WHEN_DE}\n\n{{visit.note}}\n\nBestätigen oder einen anderen Termin vorschlagen: {{portal.url}}` },
      { subject: "Your appointment: {{visit.time}}", body: `we have scheduled an appointment for you:\n\n${WHEN_EN}\n\n{{visit.note}}\n\nConfirm or suggest another time: {{portal.url}}` }),
  },
  {
    key: "customer_visit_confirmed", audience: "customer", placeholders: VISIT, ...letter(
      { subject: "Termin bestätigt: {{visit.time}}", body: `Ihr Termin ist bestätigt:\n\n${WHEN_DE}\n\n{{visit.note}}\n\nZum Auftrag: {{portal.url}}` },
      { subject: "Appointment confirmed: {{visit.time}}", body: `your appointment is confirmed:\n\n${WHEN_EN}\n\n{{visit.note}}\n\nOpen order: {{portal.url}}` }),
  },
  {
    key: "customer_visit_moved", audience: "customer", placeholders: [...VISIT, "visit.previous"], ...letter(
      { subject: "Termin verschoben: {{visit.time}}", body: `Ihr Termin hat sich geändert. Neu:\n\n${WHEN_DE}\n\nBisher: {{visit.previous}}\n\n{{visit.note}}\n\nBestätigen oder einen anderen Termin vorschlagen: {{portal.url}}` },
      { subject: "Appointment moved: {{visit.time}}", body: `your appointment has changed. New time:\n\n${WHEN_EN}\n\nPreviously: {{visit.previous}}\n\n{{visit.note}}\n\nConfirm or suggest another time: {{portal.url}}` }),
  },
  {
    key: "customer_visit_cancelled", audience: "customer", placeholders: [...VISIT.filter((n) => n !== "visit.note"), "visit.reason"], ...letter(
      { subject: "Termin abgesagt: {{visit.time}}", body: `dieser Termin findet nicht statt:\n\n${WHEN_DE}\n\nGrund: {{visit.reason}}\n\nZum Auftrag: {{portal.url}}` },
      { subject: "Appointment cancelled: {{visit.time}}", body: `this appointment will not take place:\n\n${WHEN_EN}\n\nReason: {{visit.reason}}\n\nOpen order: {{portal.url}}` }),
  },
  {
    key: "customer_visit_reminder", audience: "customer", placeholders: VISIT, ...letter(
      { subject: "Erinnerung an Ihren Termin: {{visit.time}}", body: `wir erinnern an Ihren Termin:\n\n${WHEN_DE}\n\n{{visit.note}}\n\nZum Auftrag: {{portal.url}}` },
      { subject: "Reminder of your appointment: {{visit.time}}", body: `this is a reminder of your appointment:\n\n${WHEN_EN}\n\n{{visit.note}}\n\nOpen order: {{portal.url}}` }),
  },
  {
    key: "customer_visit_on_the_way", audience: "customer", placeholders: ON_SITE, ...letter(
      { subject: "Wir sind auf dem Weg zu Ihnen", body: `wir sind auf dem Weg zu Ihnen.\n\nVoraussichtliche Ankunft: {{visit.arrival}}\n${WHERE_DE}\n\nZum Auftrag: {{portal.url}}` },
      { subject: "We are on our way to you", body: `we are on our way to you.\n\nExpected arrival: {{visit.arrival}}\n${WHERE_EN}\n\nOpen order: {{portal.url}}` }),
  },
  {
    key: "customer_visit_delayed", audience: "customer", placeholders: [...ON_SITE, "visit.time", "visit.delay"], ...letter(
      { subject: "Wir verspäten uns um etwa {{visit.delay}}", body: `wir kommen etwa {{visit.delay}} später als vereinbart und bitten um Entschuldigung.\n\nVoraussichtliche Ankunft: {{visit.arrival}}\nVereinbart war: {{visit.time}}\n${WHERE_DE}\n\nZum Auftrag: {{portal.url}}` },
      { subject: "We are running about {{visit.delay}} late", body: `we will arrive about {{visit.delay}} later than agreed and apologise for the delay.\n\nExpected arrival: {{visit.arrival}}\nAgreed time: {{visit.time}}\n${WHERE_EN}\n\nOpen order: {{portal.url}}` }),
  },
  {
    key: "customer_repair_estimate", audience: "customer", placeholders: [...REPAIR, "estimate.total", "estimate.valid"], ...letter(
      { subject: "Kostenvoranschlag zu {{repair.number}}: {{repair.device}}", body: "für die Reparatur {{repair.number}} ({{repair.device}}) liegt ein Kostenvoranschlag über {{estimate.total}} brutto bereit. Er gilt bis {{estimate.valid}}. Wir arbeiten weiter, sobald Sie entschieden haben.\n\nAnsehen und entscheiden: {{portal.url}}" },
      { subject: "Cost estimate for {{repair.number}}: {{repair.device}}", body: "a cost estimate of {{estimate.total}} including VAT is ready for repair {{repair.number}} ({{repair.device}}). It is valid until {{estimate.valid}}. We will continue as soon as you have decided.\n\nView and decide: {{portal.url}}" }),
  },
  {
    key: "customer_repair_ready", audience: "customer", placeholders: [...REPAIR, "repair.outcome"], ...letter(
      { subject: "Abholbereit: {{repair.device}} ({{repair.number}})", body: "Ihr Gerät {{repair.device}} ist fertig und liegt für Sie bereit.\n\nReparatur: {{repair.number}}\nErgebnis: {{repair.outcome}}\n\nDetails: {{portal.url}}" },
      { subject: "Ready: {{repair.device}} ({{repair.number}})", body: "your device {{repair.device}} is finished and ready for you.\n\nRepair: {{repair.number}}\nResult: {{repair.outcome}}\n\nDetails: {{portal.url}}" }),
  },
  {
    key: "customer_repair_pickup", audience: "customer", placeholders: [...REPAIR, "repair.finished"], ...letter(
      { subject: "Erinnerung: {{repair.device}} liegt zur Abholung bereit ({{repair.number}})", body: "Ihr Gerät {{repair.device}} ist seit dem {{repair.finished}} fertig und wartet auf die Abholung.\n\nReparatur: {{repair.number}}\n\nWenn Sie es lieber geliefert bekommen möchten, melden Sie sich bitte kurz.\n\nDetails: {{portal.url}}" },
      { subject: "Reminder: {{repair.device}} is ready for collection ({{repair.number}})", body: "your device {{repair.device}} has been finished since {{repair.finished}} and is waiting to be collected.\n\nRepair: {{repair.number}}\n\nIf you would rather have it delivered, please let us know.\n\nDetails: {{portal.url}}" }),
  },
  {
    key: "customer_repair_returned", audience: "customer", placeholders: [...REPAIR, "repair.way", "repair.returned"], ...letter(
      { subject: "Zurückgegeben: {{repair.device}} ({{repair.number}})", body: "Ihr Gerät {{repair.device}} aus der Reparatur {{repair.number}} haben wir am {{repair.returned}} zurückgegeben ({{repair.way}}).\n\nDen Reparaturbericht finden Sie hier: {{portal.url}}" },
      { subject: "Returned: {{repair.device}} ({{repair.number}})", body: "we returned your device {{repair.device}} from repair {{repair.number}} on {{repair.returned}} ({{repair.way}}).\n\nYou will find the repair report here: {{portal.url}}" }),
  },
  {
    key: "staff_visit", audience: "staff", placeholders: ["recipient.name", "company.name", "customer.name", "order.number", "order.title", "visit.change", "visit.time", "visit.previous", "visit.place", "actor.name", "record.url"],
    de: { subject: "{{visit.change}}: {{order.number}} {{visit.time}}", body: "{{visit.change}} durch {{actor.name}}:\n\n{{visit.time}}\nBisher: {{visit.previous}}\nKunde: {{customer.name}}\nOrt: {{visit.place}}\nAuftrag: {{order.number}} {{order.title}}\n\n{{record.url}}" },
    en: { subject: "{{visit.change}}: {{order.number}} {{visit.time}}", body: "{{visit.change}} by {{actor.name}}:\n\n{{visit.time}}\nPreviously: {{visit.previous}}\nCustomer: {{customer.name}}\nPlace: {{visit.place}}\nOrder: {{order.number}} {{order.title}}\n\n{{record.url}}" },
  },
  {
    key: "staff_decision", audience: "staff", placeholders: ["recipient.name", "company.name", "customer.name", "decision.text", "record.number", "record.title", "record.url"],
    de: { subject: "{{decision.text}}: {{record.number}} ({{customer.name}})", body: "{{customer.name}} hat entschieden.\n\n{{decision.text}}: {{record.number}} {{record.title}}\n\n{{record.url}}" },
    en: { subject: "{{decision.text}}: {{record.number}} ({{customer.name}})", body: "{{customer.name}} has decided.\n\n{{decision.text}}: {{record.number}} {{record.title}}\n\n{{record.url}}" },
  },
  {
    key: "staff_inventory", audience: "staff", placeholders: ["recipient.name", "company.name", "inventory.count", "inventory.list", "record.url"],
    de: { subject: "Inventar: {{inventory.count}} Fristen", body: "Guten Tag {{recipient.name}},\n\ndiese Fristen im Inventar stehen an:\n\n{{inventory.list}}\n\n{{record.url}}" },
    en: { subject: "Inventory: {{inventory.count}} due dates", body: "Hello {{recipient.name}},\n\nthese inventory dates are coming up:\n\n{{inventory.list}}\n\n{{record.url}}" },
  },
  {
    key: "staff_expiry", audience: "staff", placeholders: ["recipient.name", "company.name", "expiry.count", "expiry.list", "record.url"],
    de: { subject: "Ablaufende Lizenzen, Zertifikate und Geräte: {{expiry.count}}", body: "Guten Tag {{recipient.name}},\n\nhier läuft etwas ab:\n\n{{expiry.list}}\n\n{{record.url}}" },
    en: { subject: "Expiring licences, certificates and devices: {{expiry.count}}", body: "Hello {{recipient.name}},\n\nthe following is about to expire:\n\n{{expiry.list}}\n\n{{record.url}}" },
  },
  {
    key: "staff_decision_needed", audience: "staff", placeholders: ["recipient.name", "company.name", "decision.kind", "record.number", "record.title", "actor.name", "customer.name", "record.url"],
    de: { subject: "{{decision.kind}}: {{record.number}} {{record.title}}", body: "Guten Tag {{recipient.name}},\n\n{{actor.name}} wartet auf eine Entscheidung.\n\n{{decision.kind}}: {{record.number}} {{record.title}}\nKunde: {{customer.name}}\n\n{{record.url}}" },
    en: { subject: "{{decision.kind}}: {{record.number}} {{record.title}}", body: "Hello {{recipient.name}},\n\n{{actor.name}} is waiting for a decision.\n\n{{decision.kind}}: {{record.number}} {{record.title}}\nCustomer: {{customer.name}}\n\n{{record.url}}" },
  },
  {
    key: "staff_knowledge_due", audience: "staff", placeholders: ["recipient.name", "company.name", "article.count", "article.list", "record.url"],
    de: { subject: "Wissensdatenbank: {{article.count}} Artikel prüfen", body: "Guten Tag {{recipient.name}},\n\ndiese Artikel sind zur Wiedervorlage fällig. Bitte prüfen, ob sie noch stimmen:\n\n{{article.list}}\n\n{{record.url}}" },
    en: { subject: "Knowledge base: {{article.count}} articles to review", body: "Hello {{recipient.name}},\n\nthese articles are due for review. Please check that they are still correct:\n\n{{article.list}}\n\n{{record.url}}" },
  },
];

const PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g;

/** Ersetzt nur bekannte Platzhalter in einem Durchlauf: eingesetzte Werte werden nie selbst ausgewertet. */
export function renderTemplate(text: string, values: Readonly<Record<string, string>>): string {
  return text.replace(PLACEHOLDER, (_all, name: string) => (Object.hasOwn(values, name) ? values[name]! : ""));
}
/** Wie renderTemplate; ein Absatz aus nur einem leeren Platzhalter entfällt samt Leerzeile. */
export const renderBody = (text: string, values: Readonly<Record<string, string>>): string =>
  renderTemplate(text.replace(/\n\n\{\{\s*([^{}]*?)\s*\}\}(?=\n\n|$)/g, (all, name: string) => (Object.hasOwn(values, name) && values[name]!.trim() === "" ? "" : all)), values);
/** Betreffzeilen sind einzeilig; so gelangen keine zusätzlichen Kopfzeilen in die Nachricht. */
// eslint-disable-next-line no-control-regex
export const singleLine = (text: string, max = 200) => text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").trim().slice(0, max);

export function validateTemplate(key: string, t: TemplateText): Issue[] {
  const template = MAIL_TEMPLATES.find((m) => m.key === key);
  if (!template) return [{ field: "key", code: "INVALID_VALUE" }];
  const issues: Issue[] = [];
  for (const field of ["subject", "body"] as const) {
    if (!t[field].trim()) issues.push({ field, code: "REQUIRED" });
    else if ([...t[field].matchAll(PLACEHOLDER)].some((m) => !template.placeholders.includes(m[1]!)) || /\{\{|\}\}/.test(t[field].replace(PLACEHOLDER, "")))
      issues.push({ field, code: "PLACEHOLDER_UNKNOWN" });
  }
  // Ohne den Link wäre die Nachricht wertlos
  if ((key === "account_link" || key === "password_reset") && !issues.length && !/\{\{\s*account\.url\s*\}\}/.test(t.body)) issues.push({ field: "body", code: "PLACEHOLDER_MISSING" });
  // Ohne diese Links ließe sich weder zustimmen noch abmelden
  for (const [own, link] of [["status_confirm", "confirm.url"], ["status_public", "unsubscribe.url"]] as const) if (key === own && !issues.length && !new RegExp(`\\{\\{\\s*${link.replace(".", "\\.")}\\s*\\}\\}`).test(t.body)) issues.push({ field: "body", code: "PLACEHOLDER_MISSING" });
  if (key === "customer_signature" && !issues.length && !/\{\{\s*sign\.url\s*\}\}/.test(t.body)) issues.push({ field: "body", code: "PLACEHOLDER_MISSING" });
  return issues;
}

// ── Eingehende Nachrichten ──

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", auml: "ä", ouml: "ö", uuml: "ü", Auml: "Ä", Ouml: "Ö", Uuml: "Ü", szlig: "ß", euro: "€" };
/** Reiner Text aus HTML. Das Ergebnis wird überall als Text behandelt, nie als Markup. */
export function htmlToText(html: string): string {
  return html.replace(/<!--[^]*?(?:-->|$)/g, "").replace(/<(style|script|head|title)\b[^]*?(?:<\/\1\s*>|$)/gi, "")
    .replace(/\s+/g, " ")
    .replace(/<br\b[^<>]*>/gi, "\n").replace(/<\/(p|div|tr|h[1-6]|li|blockquote|table)\s*>/gi, "\n").replace(/<li\b[^<>]*>/gi, "- ")
    .replace(/<[^<>]*>/g, "")
    .replace(/&(#x[\da-f]{1,6}|#\d{1,7}|\w{2,8});/gi, (all, e: string) => {
      if (e[0] !== "#") return ENTITIES[e] ?? all;
      const point = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
      return point > 31 && point < 0x110000 && (point < 0xd800 || point > 0xdfff) ? String.fromCodePoint(point) : "";
    })
    .replace(/[ \t]+\n/g, "\n").replace(/\n[ \t]+/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export const REPLY_MARKER = "--- Bitte oberhalb dieser Zeile antworten / Please reply above this line ---";
const QUOTE_START = [
  /^[> \t]*-{2,}\s*Bitte oberhalb dieser Zeile antworten/m,
  /^-{3,}\s*(Ursprüngliche Nachricht|Original Message|Originalnachricht)\s*-{3,}/im,
  /^(Am|On)\s[^\n]{5,200}(\n[^\n]{0,120})?\s(schrieb|wrote)[^\n]{0,120}:\s*$/m,
  /^_{20,}\s*\n\s*(Von|From):/m,
  /^(Von|From): [^\n]+\n(Gesendet|Sent|Datum|Date): [^\n]+/m,
];
/** Schneidet den zitierten Verlauf ab; bleibt nichts übrig, gilt der ganze Text. */
export function stripQuote(text: string): string {
  const clean = text.replace(/\r\n?/g, "\n");
  const cut = Math.min(clean.length, ...QUOTE_START.map((r) => clean.search(r)).filter((i) => i >= 0));
  const own = clean.slice(0, cut).replace(/(\n[ \t]*>[^\n]*)+\s*$/, "").trim();
  return own || clean.trim();
}

// ── Dateien ──

const OFFICE = "application/vnd.openxmlformats-officedocument";
const ODF = "application/vnd.oasis.opendocument";
type Content = "pdf" | "png" | "jpeg" | "gif" | "webp" | "zip" | "ole" | "heic" | "mp4" | "gzip" | "sevenzip" | "text";
/** Erlaubte Endungen mit dem Inhalt, den die Datei wirklich haben muss. */
const FILE_TYPES: Record<string, [content: Content, mime: string]> = {
  pdf: ["pdf", "application/pdf"], png: ["png", "image/png"], jpg: ["jpeg", "image/jpeg"], jpeg: ["jpeg", "image/jpeg"], gif: ["gif", "image/gif"], webp: ["webp", "image/webp"],
  heic: ["heic", "image/heic"], mp4: ["mp4", "video/mp4"], mov: ["mp4", "video/quicktime"],
  docx: ["zip", `${OFFICE}.wordprocessingml.document`], xlsx: ["zip", `${OFFICE}.spreadsheetml.sheet`], pptx: ["zip", `${OFFICE}.presentationml.presentation`],
  odt: ["zip", `${ODF}.text`], ods: ["zip", `${ODF}.spreadsheet`], odp: ["zip", `${ODF}.presentation`],
  doc: ["ole", "application/msword"], xls: ["ole", "application/vnd.ms-excel"], ppt: ["ole", "application/vnd.ms-powerpoint"], msg: ["ole", "application/vnd.ms-outlook"],
  zip: ["zip", "application/zip"], gz: ["gzip", "application/gzip"], "7z": ["sevenzip", "application/x-7z-compressed"],
  txt: ["text", "text/plain"], log: ["text", "text/plain"], md: ["text", "text/plain"], csv: ["text", "text/csv"], json: ["text", "application/json"], xml: ["text", "application/xml"],
  yml: ["text", "text/plain"], yaml: ["text", "text/plain"], ini: ["text", "text/plain"], conf: ["text", "text/plain"], eml: ["text", "message/rfc822"], ics: ["text", "text/calendar"], vcf: ["text", "text/vcard"],
};
export const FILE_EXTENSIONS = Object.keys(FILE_TYPES);
/** Bytes, die für die Erkennung genügen */
export const SNIFF_BYTES = 4096;

function contentOf(head: Uint8Array): Content | null {
  const starts = (bytes: number[], at = 0) => bytes.every((b, i) => head[at + i] === b);
  const ascii = (at: number, length: number) => String.fromCharCode(...head.subarray(at, at + length));
  if (ascii(0, 5) === "%PDF-") return "pdf";
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (starts([0xff, 0xd8, 0xff])) return "jpeg";
  if (/^GIF8[79]a$/.test(ascii(0, 6))) return "gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") return "webp";
  if (starts([0x50, 0x4b, 3, 4]) || starts([0x50, 0x4b, 5, 6])) return "zip";
  if (starts([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return "ole";
  if (starts([0x1f, 0x8b])) return "gzip";
  if (starts([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return "sevenzip";
  if (ascii(4, 4) === "ftyp") return /^(heic|heix|mif1|msf1)$/.test(ascii(8, 4)) ? "heic" : "mp4";
  if (ascii(0, 2) === "MZ" || ascii(0, 2) === "#!" || starts([0x7f, 0x45, 0x4c, 0x46])) return null;
  // UTF-16 mit Kennung ist Text; sonst verrät ein NUL-Byte eine Binärdatei
  if (starts([0xff, 0xfe]) || starts([0xfe, 0xff])) return "text";
  return head.includes(0) ? null : "text";
}

/** MIME-Typ nach Endung, sofern der Inhalt dazu passt; sonst null. Angaben des Browsers zählen nicht. */
export function detectFileType(fileName: string, head: Uint8Array): string | null {
  const known = FILE_TYPES[/\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase() ?? ""];
  return known && contentOf(head) === known[0] ? known[1] : null;
}

/** Entfernt Pfade, Steuer- und Richtungszeichen; die Endung bleibt erhalten. */
export function safeFileName(raw: string): string {
  const name = raw.normalize("NFC").split(/[/\\]/).at(-1)!
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, "").replace(/[<>:"|?*]/g, "_")
    .replace(/\s+/g, " ").replace(/^[.\s]+/, "").replace(/[.\s]+$/, "");
  const [, base = "", extension = ""] = /^(.*?)(\.[a-z0-9]{1,8})?$/i.exec(name) ?? [];
  return `${[...(base || "datei")].slice(0, 150).join("")}${extension}`;
}
