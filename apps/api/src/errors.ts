import type { Issue } from "@nexora/domain";

export type Lang = "de" | "en";

const MESSAGES: Record<string, [de: string, en: string]> = {
  AUTH_REQUIRED: ["Bitte melden Sie sich an.", "Please sign in."],
  AUTH_INVALID: ["E-Mail-Adresse, Passwort oder Code ist falsch.", "Email address, password or code is incorrect."],
  MFA_REQUIRED: ["Bitte geben Sie den Code Ihrer Authenticator-App ein.", "Please enter the code from your authenticator app."],
  MFA_CODE_INVALID: ["Der Code ist ungültig oder wurde bereits verwendet.", "The code is invalid or was already used."],
  MFA_ALREADY_ACTIVE: ["Die Zwei-Faktor-Anmeldung ist bereits aktiv.", "Two-factor sign-in is already active."],
  TOO_MANY_ATTEMPTS: ["Zu viele Versuche. Bitte warten Sie 15 Minuten.", "Too many attempts. Please wait 15 minutes."],
  RATE_LIMITED: ["Zu viele Anfragen. Bitte versuchen Sie es gleich erneut.", "Too many requests. Please try again shortly."],
  CSRF: ["Die Sitzungsprüfung ist fehlgeschlagen. Bitte laden Sie die Seite neu.", "Session check failed. Please reload the page."],
  FORBIDDEN: ["Ihnen fehlt die Berechtigung für diese Aktion.", "You do not have permission for this action."],
  NOT_FOUND: ["Der Eintrag wurde nicht gefunden.", "The entry was not found."],
  LINK_INVALID: ["Der Link ist ungültig oder abgelaufen.", "The link is invalid or has expired."],
  PASSWORD_WRONG: ["Das aktuelle Passwort ist falsch.", "The current password is incorrect."],
  PASSWORD_TOO_SHORT: ["Das Passwort muss mindestens 12 Zeichen lang sein.", "The password must have at least 12 characters."],
  PASSWORD_TOO_LONG: ["Das Passwort darf höchstens 256 Zeichen lang sein.", "The password must have at most 256 characters."],
  PASSWORD_WEAK: ["Das Passwort ist zu leicht zu erraten.", "The password is too easy to guess."],
  PRECONDITION_REQUIRED: ["Für die Änderung fehlt der Versionsstand (If-Match).", "The change is missing its version (If-Match)."],
  CONFLICT_VERSION: ["Der Eintrag wurde inzwischen von jemand anderem geändert. Bitte laden Sie die aktuelle Version.", "The entry has been changed by someone else in the meantime. Please load the current version."],
  VALIDATION: ["Bitte prüfen Sie Ihre Eingaben.", "Please check your input."],
  REQUIRED: ["Dieses Feld ist erforderlich.", "This field is required."],
  INVALID_VALUE: ["Dieser Wert ist nicht zulässig.", "This value is not allowed."],
  INVALID_EMAIL: ["Bitte geben Sie eine gültige E-Mail-Adresse ein.", "Please enter a valid email address."],
  INVALID_URL: ["Bitte geben Sie eine Adresse mit https:// oder http:// ein.", "Please enter an address starting with https:// or http://."],
  INVALID_VAT_ID: ["Die USt-IdNr. ist formal nicht gültig.", "The VAT ID is not formally valid."],
  INVALID_COUNTRY: ["Bitte geben Sie einen zweistelligen Ländercode ein, z. B. DE.", "Please enter a two-letter country code, e.g. DE."],
  INVALID_POSTAL_CODE: ["Deutsche Postleitzahlen haben fünf Ziffern.", "German postal codes have five digits."],
  ROLE_REQUIRED: ["Bitte wählen Sie mindestens eine Rolle: Kunde, Lieferant oder Interessent.", "Please choose at least one role: customer, supplier or prospect."],
  TOO_LONG: ["Der Text ist zu lang.", "The text is too long."],
  DUPLICATE: ["Ein Eintrag mit diesen Daten existiert bereits.", "An entry with this data already exists."],
  IN_USE: ["Der Eintrag wird noch verwendet und kann nicht gelöscht werden.", "The entry is still in use and cannot be deleted."],
  REFERENCE_INVALID: ["Ein verknüpfter Eintrag existiert nicht oder passt nicht.", "A linked entry does not exist or does not match."],
  LAST_OWNER: ["Mindestens ein aktiver Inhaber muss erhalten bleiben.", "At least one active owner must remain."],
  SELF_LOCKOUT: ["Sie können Ihren eigenen Zugang nicht deaktivieren.", "You cannot deactivate your own access."],
  ROLE_ESCALATION: ["Sie können nur Rechte vergeben oder verwalten, die Sie selbst besitzen.", "You can only grant or manage permissions you hold yourself."],
  USER_SHARED: ["Dieser Benutzer gehört zu mehreren Mandanten. Bitte verwenden Sie die Betreiber-Konsole.", "This user belongs to several tenants. Please use the operator console."],
  NUMBER_RANGE_EXHAUSTED: ["Der Nummernkreis ist ausgeschöpft.", "The number range is exhausted."],
  TICKET_CLOSED: ["Dieses Ticket ist abgeschlossen. Bitte legen Sie ein neues an.", "This ticket is closed. Please create a new one."],
  TRANSITION_INVALID: ["Dieser Statuswechsel ist im aktuellen Stand nicht möglich.", "This status change is not possible in the current state."],
  INVALID_HOURS: ["Bitte Zeiten als 08:00-12:00, 13:00-17:00 angeben, aufsteigend und mindestens an einem Tag.", "Please enter times as 08:00-12:00, 13:00-17:00, ascending and on at least one day."],
  DEFAULT_REQUIRED: ["Eine Regel muss Standard bleiben. Machen Sie dafür eine andere zum Standard.", "One policy must remain the default. Make another one the default instead."],
  APPROVAL_PENDING: ["Die interne Genehmigung der Bestellung steht noch aus.", "The internal approval of the order is still pending."],
  STATE_INVALID: ["Diese Aktion ist im aktuellen Stand nicht möglich.", "This action is not possible in the current state."],
  FORM_CHANGED: ["Das Bestellformular wurde inzwischen geändert. Bitte laden Sie die Seite neu.", "The order form has changed in the meantime. Please reload the page."],
  BAD_REQUEST: ["Die Anfrage ist ungültig.", "The request is invalid."],
  NOT_IMPLEMENTED: ["Diese Abfrageoption wird nicht unterstützt.", "This query option is not supported."],
  IMPORT_ALREADY_DONE: ["Diese Datei wurde bereits importiert.", "This file has already been imported."],
  IMPORT_HAS_ERRORS: ["Die Datei enthält fehlerhafte Zeilen. Es wurde nichts importiert.", "The file contains invalid rows. Nothing was imported."],
  IMPORT_NO_COLUMNS: ["Keine bekannte Spalte gefunden. Die erste Zeile muss die Spaltenüberschriften enthalten.", "No known column found. The first line must contain the column headers."],
  IMPORT_COLUMN_TWICE: ["Eine Spalte kommt doppelt vor.", "A column appears twice."],
  IMPORT_EXTRA_CELLS: ["Die Zeile hat mehr Werte als die Kopfzeile Spalten.", "The row has more values than there are column headers."],
  CSV_EMPTY: ["Die Datei enthält keine Daten.", "The file contains no data."],
  CSV_QUOTE: ["Die Anführungszeichen in der Datei sind fehlerhaft.", "The quotation marks in the file are malformed."],
  CSV_TOO_MANY_ROWS: ["Die Datei darf höchstens 2000 Datenzeilen enthalten.", "The file may contain at most 2000 data rows."],
  CSV_TOO_MANY_COLUMNS: ["Die Datei hat zu viele Spalten.", "The file has too many columns."],
  CSV_CELL_TOO_LONG: ["Ein Feld der Datei ist zu lang.", "A field in the file is too long."],
  FILE_TOO_LARGE: ["Die Datei ist zu groß.", "The file is too large."],
  FILE_EMPTY: ["Die Datei ist leer.", "The file is empty."],
  FILE_TYPE: ["Dieser Dateityp ist nicht erlaubt oder der Inhalt passt nicht zur Endung.", "This file type is not allowed or the content does not match the extension."],
  FILE_LIMIT: ["Das Ticket hat bereits die höchste Zahl an Dateien.", "The ticket already has the maximum number of files."],
  FILE_INFECTED: ["Der Virenscanner hat in dieser Datei Schadsoftware gefunden. Der Download ist gesperrt.", "The virus scanner found malware in this file. Downloading is blocked."],
  FILE_PENDING: ["Die Datei wird noch auf Schadsoftware geprüft.", "The file is still being scanned for malware."],
  STORAGE_UNAVAILABLE: ["Der Dateispeicher ist gerade nicht erreichbar.", "File storage is currently unavailable."],
  PLACEHOLDER_UNKNOWN: ["Der Text enthält einen unbekannten Platzhalter.", "The text contains an unknown placeholder."],
  PLACEHOLDER_MISSING: ["Der Platzhalter für den Link fehlt.", "The placeholder for the link is missing."],
  INVALID_DOMAIN: ["Bitte Domains ohne @ angeben, z. B. kunde.de.", "Please enter domains without @, e.g. customer.com."],
  MAIL_PASSWORD_AGAIN: ["Bitte geben Sie das Passwort erneut ein, wenn sich Server oder Benutzer ändern.", "Please enter the password again when server or user changes."],
  ORDER_CLOSED: ["Der Auftrag ist fertiggestellt oder abgeschlossen. Zum Ändern bitte zuerst wieder öffnen.", "The order is completed or closed. Please reopen it before making changes."],
  ORDER_NOT_COMPLETED: ["Der Leistungsnachweis kann erst nach der Fertigstellung des Auftrags festgeschrieben werden.", "The service report can only be issued once the order is completed."],
  ORDER_TIMER_ACTIVE: ["Auf diesen Auftrag läuft noch ein Timer. Bitte zuerst stoppen.", "A timer is still running on this order. Please stop it first."],
  CHECKLIST_OPEN: ["Es sind noch Pflichtpunkte offen.", "Mandatory checklist items are still open."],
  APPOINTMENT_CONFLICT: ["Der Termin steht im Konflikt mit der Planung. Zum Fortfahren ist eine Begründung nötig.", "The appointment conflicts with the schedule. A reason is required to proceed."],
  APPOINTMENT_CLOSED: ["Der Termin ist bereits erledigt oder abgesagt.", "The appointment is already done or cancelled."],
  CONFLICT_OVERLAP: ["Bereits eingeteilt", "Already booked"],
  CONFLICT_ABSENCE: ["Abwesend", "Absent"],
  CONFLICT_OUTSIDE_HOURS: ["Außerhalb der Arbeitszeit", "Outside working hours"],
  CONFLICT_QUALIFICATION: ["Qualifikation fehlt", "Qualification missing"],
  TIMER_ACTIVE: ["Es läuft bereits ein Timer. Bitte zuerst stoppen oder wechseln.", "A timer is already running. Please stop or switch it first."],
  TIMER_STATE: ["Der Timer hat sich inzwischen geändert. Bitte den aktuellen Stand laden.", "The timer has changed in the meantime. Please load the current state."],
  TIME_OVERLAP: ["Die Zeit überschneidet sich mit einer anderen Buchung.", "The time overlaps with another entry."],
  TIME_RELEASED: ["Die Zeit ist freigegeben. Zum Ändern muss die Freigabe zurückgenommen werden.", "The time has been released. The release must be withdrawn before making changes."],
  TIME_IMPLAUSIBLE: ["Der Zeitabschnitt ist ungewöhnlich lang. Bitte korrigieren lassen oder die Freigabe begründen.", "The time span is unusually long. Please have it corrected or give a reason for the release."],
  TIME_IMMUTABLE: ["Rohzeiten sind unveränderlich. Bitte eine Korrektur anlegen.", "Raw times cannot be changed. Please add a correction."],
  SEGMENT_OUTDATED: ["Dieser Zeitabschnitt wurde bereits korrigiert.", "This time span has already been corrected."],
  INVALID_TIME: ["Dieser Zeitpunkt ist nicht möglich.", "This time is not possible."],
  OPERATION_REUSED: ["Dieser Vorgang wurde bereits mit anderem Inhalt übertragen.", "This operation was already submitted with different content."],
  REPORT_OUTDATED: ["Es gibt eine neuere Version des Leistungsnachweises. Bitte diese ansehen und bestätigen.", "There is a newer version of the service report. Please review and confirm that one."],
  SALES_LOCKED: ["Der Beleg ist festgeschrieben. Änderungen am Inhalt sind nur in einer neuen Fassung oder nach dem Wiederöffnen möglich.", "The document is locked. Its content can only change in a new revision or after reopening."],
  SALES_QUANTITY: ["Es ist weniger offen, als Sie übernehmen möchten. Bitte laden Sie den aktuellen Stand.", "Less is open than you are trying to take over. Please load the current state."],
  SALES_STOCKED: ["Lagerartikel werden mit der Lieferung abgerechnet, nicht aus dem Auftrag.", "Stocked goods are billed on delivery, not from the order."],
  SALES_EMPTY: ["Der Beleg enthält keine Positionen.", "The document has no items."],
  SALES_OPEN_ITEMS: ["Es ist noch nicht alles geliefert oder abgerechnet. Zum Abschließen ist eine Begründung nötig.", "Not everything has been delivered or billed yet. A reason is required to complete the order."],
  QUOTE_EXPIRED: ["Das Angebot ist abgelaufen. Bitte fordern Sie eine neue Fassung an.", "The quote has expired. Please request a new revision."],
  QUOTE_OUTDATED: ["Das angesehene Dokument ist nicht die gültige Fassung. Bitte laden Sie das Angebot neu.", "The document you viewed is not the valid revision. Please reload the quote."],
  BUNDLE_INVALID: ["Ein Bundle enthält nur einfache Artikel, und nur Bundles haben Bestandteile.", "A bundle contains simple products only, and only bundles have components."],
  BUNDLE_RESOLVE: ["Dieses Bundle enthält Lagerartikel und muss in seine Bestandteile aufgelöst werden.", "This bundle contains stocked goods and must be resolved into its components."],
  PRICE_OR_DISCOUNT: ["Bitte entweder einen Preis oder einen Rabatt angeben.", "Please enter either a price or a discount."],
  RECIPIENT_MISSING: ["Weder beim Ansprechpartner noch beim Kunden ist eine E-Mail-Adresse hinterlegt.", "Neither the contact nor the customer has an email address."],
  PARTNER_BLOCKED: ["Dieser Geschäftspartner ist gesperrt oder archiviert.", "This business partner is blocked or archived."],
  INTERNAL: ["Es ist ein unerwarteter Fehler aufgetreten.", "An unexpected error occurred."],
};

export class AppError extends Error {
  status: number;
  code: string;
  issues: Issue[];
  /** Technischer Zusatz für Entwickler, ohne vertrauliche Daten */
  hint: string | undefined;
  constructor(status: number, code: string, options: { issues?: Issue[]; hint?: string } = {}) {
    super(options.hint ? `${code}: ${options.hint}` : code);
    this.status = status;
    this.code = code;
    this.issues = options.issues ?? [];
    this.hint = options.hint;
  }
}

export const validationError = (issues: Issue[]) => new AppError(422, "VALIDATION", { issues });
export const assertValid = (issues: Issue[]) => {
  if (issues.length) throw validationError(issues);
};

export function message(code: string, lang: Lang): string {
  return (MESSAGES[code] ?? MESSAGES.INTERNAL!)[lang === "en" ? 1 : 0];
}

export function pickLang(header: string | undefined): Lang {
  return /^\s*en\b/i.test(header ?? "") ? "en" : "de";
}

/** Übersetzt Datenbank-Constraints in fachliche Fehler; Unbekanntes bleibt ein 500. */
export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const e = error as { code?: string; statusCode?: number; validation?: unknown; message?: string };
  switch (e.code) {
    case "NX001": return new AppError(409, "APPROVAL_PENDING");
    case "23505": return new AppError(409, "DUPLICATE");
    case "23503": return new AppError(409, "REFERENCE_INVALID");
    case "23514": return new AppError(422, "INVALID_VALUE");
    case "22021": // NUL-Byte in Text
    case "22P02":
    case "22003":
    case "22007":
    case "22008": return new AppError(400, "BAD_REQUEST");
    // Trigger aus 0007_service_orders.sql
    case "NX005": return new AppError(409, "ORDER_CLOSED");
    case "NX002": return new AppError(409, "APPOINTMENT_CONFLICT");
    case "NX003": return new AppError(409, "TIME_OVERLAP");
    case "NX004": return new AppError(409, "TIME_IMMUTABLE");
    // Trigger aus 0010_sales.sql
    case "NX101": return new AppError(409, "SALES_LOCKED");
    case "NX102": return new AppError(409, "SALES_QUANTITY");
    case "NX103": return new AppError(409, "TRANSITION_INVALID");
    case "NX104": return new AppError(409, "SALES_STOCKED");
    case "NX105": return new AppError(409, "BUNDLE_INVALID");
    case "42501": return new AppError(403, "FORBIDDEN");
  }
  if (e.statusCode === 429) return new AppError(429, "RATE_LIMITED");
  if (e.statusCode && e.statusCode < 500) return new AppError(e.statusCode, "BAD_REQUEST", { hint: e.message ?? "" });
  return new AppError(500, "INTERNAL");
}

export function errorBody(error: AppError, lang: Lang) {
  return {
    error: {
      code: error.code,
      message: message(error.code, lang),
      ...(error.hint ? { innererror: { hint: error.hint } } : {}),
      ...(error.issues.length
        ? {
            // Erstes Feld als target, alle weiteren in details – so ordnet OpenUI5 Meldungen Feldern zu
            details: error.issues.map((i) => ({ code: i.code, message: message(i.code, lang), target: i.field })),
          }
        : {}),
    },
  };
}
