import type { Issue } from "@nexora/domain";

export type Lang = "de" | "en";

const MESSAGES: Record<string, [de: string, en: string]> = {
  AUTH_REQUIRED: ["Bitte melden Sie sich an.", "Please sign in."],
  AUTH_INVALID: ["E-Mail-Adresse, Passwort oder Code ist falsch.", "Email address, password or code is incorrect."],
  MFA_REQUIRED: ["Bitte geben Sie den Code Ihrer Authenticator-App ein.", "Please enter the code from your authenticator app."],
  MFA_CODE_INVALID: ["Der Code ist ungültig oder wurde bereits verwendet.", "The code is invalid or was already used."],
  MFA_ALREADY_ACTIVE: ["Die Zwei-Faktor-Anmeldung ist bereits aktiv.", "Two-factor sign-in is already active."],
  TOO_MANY_ATTEMPTS: ["Zu viele Versuche. Bitte warten Sie 15 Minuten.", "Too many attempts. Please wait 15 minutes."],
  LOGIN_PORTAL: ["Dieser Zugang gehört zum Kundenportal. Bitte melden Sie sich dort an; die Adresse steht in Ihrer Einladung.", "This account belongs to the customer portal. Please sign in there; the address is in your invitation."],
  LOGIN_STAFF: ["Dieser Zugang gehört zur internen Anwendung. Bitte melden Sie sich dort an.", "This account belongs to the internal application. Please sign in there."],
  MAINTENANCE: ["Nexora One wird gerade gewartet. Bitte in einigen Minuten erneut versuchen.", "Nexora One is under maintenance. Please try again in a few minutes."],
  UNAVAILABLE: ["Nexora One ist gerade nicht erreichbar. Bitte in einigen Minuten erneut versuchen.", "Nexora One is currently unavailable. Please try again in a few minutes."],
  RATE_LIMITED: ["Zu viele Anfragen. Bitte versuchen Sie es gleich erneut.", "Too many requests. Please try again shortly."],
  CSRF: ["Die Sitzungsprüfung ist fehlgeschlagen. Bitte laden Sie die Seite neu.", "Session check failed. Please reload the page."],
  FORBIDDEN: ["Ihnen fehlt die Berechtigung für diese Aktion.", "You do not have permission for this action."],
  NOT_FOUND: ["Der Eintrag wurde nicht gefunden.", "The entry was not found."],
  LINK_INVALID: ["Der Link ist ungültig oder abgelaufen.", "The link is invalid or has expired."],
  MFA_NOT_ACTIVE: ["Es ist kein zweiter Faktor eingerichtet.", "No second factor is set up."],
  MFA_MANDATORY: ["Ihr Unternehmen verlangt einen zweiten Faktor. Richten Sie zuerst einen anderen ein.", "Your company requires a second factor. Set up another one first."],
  MFA_ENROLL_REQUIRED: ["Bitte richten Sie zuerst einen zweiten Faktor ein.", "Please set up a second factor first."],
  MFA_RESET_SELF: ["Den eigenen zweiten Faktor ändern Sie in Ihrem Profil.", "You change your own second factor in your profile."],
  STEP_UP_REQUIRED: ["Bitte bestätigen Sie zuerst, dass Sie es sind.", "Please confirm first that it is you."],
  PASSKEY_EXPIRED: ["Die Aufforderung ist abgelaufen. Bitte versuchen Sie es erneut.", "The request has expired. Please try again."],
  PASSKEY_INVALID: ["Der Passkey konnte nicht geprüft werden.", "The passkey could not be verified."],
  PASSKEY_REJECTED: ["Der Passkey wurde nicht angenommen. Bitte verwenden Sie einen anderen Weg.", "The passkey was not accepted. Please use another way."],
  PASSKEY_LIMIT: ["Es sind höchstens 20 Passkeys möglich.", "At most 20 passkeys are possible."],
  FEATURE_OFF: ["Diese Funktion ist in Ihrem Unternehmen abgeschaltet.", "This feature is turned off for your company."],
  SSO_UNKNOWN: ["Für diese E-Mail-Adresse ist keine Firmenanmeldung eingerichtet.", "No company sign-in is set up for this email address."],
  SSO_UNREACHABLE: ["Der Anbieter der Firmenanmeldung ist nicht erreichbar oder falsch eingerichtet.", "The company sign-in provider cannot be reached or is set up incorrectly."],
  SSO_REJECTED: ["Die Firmenanmeldung wurde nicht bestätigt.", "The company sign-in was not confirmed."],
  SSO_EXPIRED: ["Die Firmenanmeldung ist abgelaufen. Bitte beginnen Sie neu.", "The company sign-in has expired. Please start again."],
  SSO_NOT_LINKED: ["Dieses Firmenkonto ist mit keinem Zugang verknüpft. Melden Sie sich mit Ihrem Passwort an und verknüpfen Sie es im Profil.", "This company account is not linked. Sign in with your password and link it in your profile."],
  SSO_ALREADY_LINKED: ["Dieses Firmenkonto gehört bereits zu einem anderen Zugang.", "This company account already belongs to another user."],
  SSO_EMAIL_MISMATCH: ["Das Firmenkonto hat eine andere E-Mail-Adresse als die Einladung.", "The company account has a different email address than the invitation."],
  SSO_OTHER_PERSON: ["Sie haben sich mit einem anderen Firmenkonto angemeldet.", "You signed in with a different company account."],
  SSO_ACCOUNT_SHARED: ["Ihr Zugang gehört zu mehreren Unternehmen. Melden Sie sich dafür mit Ihrem Passwort oder Passkey an.", "Your account belongs to several companies. Sign in with your password or passkey for this."],
  SSO_TENANT_BOUND: ["Die Firmenanmeldung gilt nur für dieses Unternehmen. Melden Sie sich zum Wechseln mit Passwort oder Passkey an.", "The company sign-in only applies to this company. Sign in with password or passkey to switch."],
  SSO_ONLY_LOGIN: ["Ohne Passwort oder Passkey könnten Sie sich nicht mehr anmelden.", "Without a password or passkey you could no longer sign in."],
  SSO_ISSUER: ["Bitte geben Sie eine öffentliche Adresse mit https:// an.", "Please enter a public address starting with https://."],
  SSO_DOMAIN: ["Bitte geben Sie eine Domäne wie firma.de ein.", "Please enter a domain such as company.com."],
  SSO_DOMAIN_UNCONFIRMED: ["Der TXT-Eintrag wurde nicht gefunden. Änderungen im DNS können einige Stunden dauern.", "The TXT record was not found. DNS changes can take several hours."],
  ROLE_SYSTEM: ["Standardrollen lassen sich nicht ändern. Legen Sie eine Kopie an.", "Standard roles cannot be changed. Create a copy."],
  ROLE_EXTERNAL_LIMIT: ["Kundenrollen dürfen keine internen Rechte enthalten.", "Customer roles must not contain internal permissions."],
  OAUTH_CLIENT: ["Diese App oder ihre Rücksprungadresse ist nicht bekannt.", "This app or its redirect address is not known."],
  OAUTH_EXPIRED: ["Die Anfrage der App ist abgelaufen. Bitte beginnen Sie in der App neu.", "The app's request has expired. Please start again in the app."],
  PASSWORD_WRONG: ["Das aktuelle Passwort ist falsch.", "The current password is incorrect."],
  PASSWORD_TOO_SHORT: ["Das Passwort muss mindestens 12 Zeichen lang sein.", "The password must have at least 12 characters."],
  PASSWORD_TOO_LONG: ["Das Passwort darf höchstens 256 Zeichen lang sein.", "The password must have at most 256 characters."],
  PASSWORD_WEAK: ["Das Passwort ist zu leicht zu erraten.", "The password is too easy to guess."],
  PRECONDITION_REQUIRED: ["Für die Änderung fehlt der Versionsstand (If-Match).", "The change is missing its version (If-Match)."],
  CONFLICT_VERSION: ["Der Eintrag wurde inzwischen von jemand anderem geändert. Bitte laden Sie die aktuelle Version.", "The entry has been changed by someone else in the meantime. Please load the current version."],
  VALIDATION: ["Bitte prüfen Sie Ihre Eingaben.", "Please check your input."],
  REQUIRED: ["Dieses Feld ist erforderlich.", "This field is required."],
  INVALID_VALUE: ["Dieser Wert ist nicht zulässig.", "This value is not allowed."],
  HOME_TILE_LIMIT: ["Mehr als zwölf eigene Kennzahlen sind nicht möglich. Entfernen Sie zuerst eine andere.", "No more than twelve figures of your own are possible. Remove another one first."],
  PERIOD_ORDER: ["Das Ende des Zeitraums liegt vor seinem Beginn.", "The end of the period is before its start."],
  PERIOD_TOO_LONG: ["Der Zeitraum darf höchstens zwei Jahre umfassen.", "The period may cover two years at most."],
  INVALID_EMAIL: ["Bitte geben Sie eine gültige E-Mail-Adresse ein.", "Please enter a valid email address."],
  INVALID_URL: ["Bitte geben Sie eine Adresse mit https:// oder http:// ein.", "Please enter an address starting with https:// or http://."],
  LOGO_TYPE: ["Bitte ein unbeschädigtes PNG oder JPEG im Farbraum RGB verwenden.", "Please use an intact PNG or JPEG in RGB."],
  LOGO_SIZE: ["Das Bild darf höchstens 6000 Pixel je Kante haben.", "The image must not exceed 6000 pixels per edge."],
  CI_OWN: ["Bei eigenen Geräten nicht möglich: Dafür ist ein Kunde nötig.", "Not possible for own equipment: this requires a customer."],
  EXPENSE_TAKEN: ["Mindestens ein Beleg ist nicht mehr offen. Bitte die Seite neu laden.", "At least one receipt is no longer open. Please reload the page."],
  EXPENSE_REFUNDED: ["Der Beleg ist schon erstattet. Bitte zuerst die Erstattung zurücknehmen.", "This receipt has been refunded. Please withdraw the refund first."],
  SUPPLIER_ORDER_CLOSED: ["Diese Bestellung ist nicht mehr offen. Bitte wenden Sie sich an den Besteller.", "This order is no longer open. Please contact the buyer."],
  INVALID_COUNTRY: ["Bitte geben Sie einen zweistelligen Ländercode ein, z. B. DE.", "Please enter a two-letter country code, e.g. DE."],
  INVALID_POSTAL_CODE: ["Deutsche Postleitzahlen haben fünf Ziffern.", "German postal codes have five digits."],
  ROLE_REQUIRED: ["Bitte wählen Sie mindestens eine Rolle: Kunde, Lieferant oder Interessent.", "Please choose at least one role: customer, supplier or prospect."],
  TOO_LONG: ["Der Text ist zu lang.", "The text is too long."],
  DUPLICATE: ["Ein Eintrag mit diesen Daten existiert bereits.", "An entry with this data already exists."],
  IN_USE: ["Der Eintrag wird noch verwendet und kann nicht gelöscht werden.", "The entry is still in use and cannot be deleted."],
  NOT_IN_SALES_ORDER: ["Bei Direktlieferung muss der Artikel im Kundenauftrag stehen.", "For direct delivery the product must be part of the sales order."],
  PURCHASE_ITEM_USED: ["Eine entfernte Position ist bereits einem Projekt oder einer Eingangsrechnung zugeordnet. Bitte dort zuerst lösen.", "A removed position is already assigned to a project or supplier invoice. Please detach it there first."],
  NOTHING_TO_DELIVER: ["Alles Offene ist bereits in einer Lieferung eingeplant.", "Everything still open is already planned in a delivery."],
  NOTHING_TO_ORDER: ["Dafür ist nichts mehr zu bestellen, oder es wird bereits angefragt.", "There is nothing left to order for this, or it is already being inquired about."],
  REQUEST_IN_INQUIRY: ["Dieser Bedarf wird gerade bei Lieferanten angefragt. Bitte aus der Anfrage bestellen oder sie verwerfen.", "Suppliers are currently being asked about this demand. Please order from the inquiry or discard it."],
  INQUIRY_INCOMPLETE: ["Die Anfrage braucht mindestens eine Position und einen Lieferanten.", "The inquiry needs at least one item and one supplier."],
  NOT_OFFERED: ["Dieser Lieferant hat die Position nicht angeboten.", "This supplier did not offer the item."],
  AGREEMENT_INCOMPLETE: ["Die Rahmenvereinbarung braucht mindestens eine Position.", "The agreement needs at least one item."],
  AGREEMENT_NOT_ACTIVE: ["Aus dieser Rahmenvereinbarung kann heute nicht abgerufen werden: Sie ist nicht abgeschlossen, beendet oder außerhalb ihrer Laufzeit.", "This agreement cannot be called off today: it is not concluded, closed or outside its term."],
  AGREEMENT_EXCEEDED: ["Mehr als in der Rahmenvereinbarung noch offen ist.", "More than is still open in the agreement."],
  AGREEMENT_APPROVAL: ["Der Wert erreicht die Freigabegrenze. Abschließen darf ihn nur, wer Bestellungen freigeben darf.", "The value reaches the approval limit. Only someone who may approve purchase orders can conclude it."],
  SUPPLIER_AMBIGUOUS: ["Mehrere Lieferanten heißen so. Bitte die Lieferantennummer verwenden.", "Several suppliers have this name. Please use the supplier number."],
  SPLIT_EMPTY: ["In der bisherigen Lieferung muss etwas übrig bleiben.", "Something has to remain in the original delivery."],
  COMPLETE_ONLY: ["Dieser Auftrag darf nur vollständig geliefert werden. Bitte alles Offene in eine Lieferung nehmen oder die Vorgabe am Auftrag ändern.", "This order may only be delivered in full. Please put everything still open into one delivery or change the rule on the order."],
  DATE_PAST: ["Bitte einen Zeitpunkt in der Zukunft wählen.", "Please choose a time in the future."],
  REFERENCE_INVALID: ["Ein verknüpfter Eintrag existiert nicht oder passt nicht.", "A linked entry does not exist or does not match."],
  LAST_OWNER: ["Mindestens ein aktiver Inhaber muss erhalten bleiben.", "At least one active owner must remain."],
  SELF_LOCKOUT: ["Sie können Ihren eigenen Zugang nicht deaktivieren.", "You cannot deactivate your own access."],
  ROLE_ESCALATION: ["Sie können nur Rechte vergeben oder verwalten, die Sie selbst besitzen.", "You can only grant or manage permissions you hold yourself."],
  LAST_CUSTOMER_ADMIN: ["Mindestens ein angemeldeter Kunden-Admin muss erhalten bleiben.", "At least one registered customer admin must remain."],
  EMAIL_UNAVAILABLE: ["Mit dieser E-Mail-Adresse lässt sich hier kein Zugang anlegen. Bitte wenden Sie sich an Ihren IT-Dienstleister.", "No access can be created here with this email address. Please contact your IT provider."],
  USER_LIMIT: ["Die höchste Zahl an Portalzugängen ist erreicht. Bitte wenden Sie sich an Ihren IT-Dienstleister.", "The maximum number of portal accounts has been reached. Please contact your IT provider."],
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
  IMPORT_JSON: ["Die JSON-Datei muss eine Liste von Einträgen mit einfachen Werten enthalten.", "The JSON file must contain a list of entries with plain values."],
  IMPORT_IN_LEDGER: ["Dieser Beleg liegt im Zeitraum der laufenden Buchführung. Bitte erfassen Sie ihn als Rechnung oder Buchung.", "This document falls into the active ledger period. Please record it as an invoice or posting."],
  IMPORT_TAX_RATE: ["Bei Istversteuerung wird der Steuersatz gebraucht: Die Steuer wird mit der Zahlung fällig.", "With cash accounting the tax rate is needed: the tax falls due with the payment."],
  IMPORT_ITEM_KNOWN: ["Diesen offenen Beleg gibt es hier schon.", "This open document already exists here."],
  IMPORT_CONTRACT_DIFFERS: ["Der Wert weicht von der ersten Zeile dieses Vertrags ab.", "The value differs from the first row of this contract."],
  IMPORT_CONTRACT_KNOWN: ["Dieser Vertrag wurde bereits übernommen.", "This contract has already been taken over."],
  IMPORT_CONTRACT_DRAFT: ["Privatkunde: Der Vertrag bleibt Entwurf, bis Sie die Hinweise am Vertrag bestätigen.", "Consumer: the contract stays a draft until you confirm the notes on the contract."],
  IMPORT_DOCUMENT_DIFFERS: ["Der Wert weicht von der ersten Zeile dieses Belegs ab.", "The value differs from the first row of this document."],
  IMPORT_DOCUMENT_KNOWN: ["Dieser Beleg wurde bereits übernommen.", "This document has already been taken over."],
  IMPORT_NOTHING_OPEN: ["Hier ist nichts mehr offen. Bitte die Zeile weglassen: Geliefertes bleibt im bisherigen Programm.", "Nothing is open here. Please leave out the row: delivered items stay in the previous system."],
  IMPORT_TOTAL_DIFFERS: ["Die Positionen ergeben eine andere Nettosumme.", "The items add up to a different net total."],
  IMPORT_QUOTE_LAPSED: ["Die Gültigkeit ist abgelaufen. Bitte vor dem Senden ein neues Datum eintragen.", "The validity has passed. Please enter a new date before sending."],
  IMPORT_TICKET_KNOWN: ["Dieses Ticket wurde bereits übernommen.", "This ticket has already been taken over."],
  IMPORT_PERSON_UNKNOWN: ["Diese Person gibt es nicht oder nicht eindeutig. Bitte die E-Mail-Adresse verwenden.", "This person does not exist or is not unique. Please use the email address."],
  IMPORT_CONTRACT_UNKNOWN: ["Bei diesem Kunden gibt es keinen Vertrag mit dieser Nummer. Bitte zuerst die Verträge übernehmen.", "This customer has no contract with this number. Please take over the contracts first."],
  IMPORT_CONTRACT_AMBIGUOUS: ["Mehrere Verträge haben diese Nummer. Bitte die neue Vertragsnummer verwenden.", "Several contracts have this number. Please use the new contract number."],
  IMPORT_ONE_BALANCE: ["Bitte entweder einen Betrag oder Stunden angeben.", "Please enter either an amount or hours."],
  IMPORT_ACCOUNT_UNCLEAR: ["Bitte den Namen des Vertragskontos angeben.", "Please enter the name of the contract account."],
  IMPORT_ACCOUNT_UNIT: ["Dieses Konto führt eine andere Einheit: Geld und Stunden lassen sich nicht mischen.", "This account uses another unit: money and hours cannot be mixed."],
  IMPORT_ACCOUNT_CREATED: ["Das Vertragskonto gibt es noch nicht. Es wird angelegt.", "The contract account does not exist yet. It will be created."],
  IMPORT_ACCOUNT_USED: ["Auf diesem Konto ist schon etwas gebucht. Bitte prüfen, ob das Guthaben dazukommt.", "This account already has entries. Please check whether the balance is additional."],
  IMPORT_BALANCE_KNOWN: ["Dieses Konto hat schon einen Anfangsbestand.", "This account already has an opening balance."],
  IMPORT_LOCATION_AMBIGUOUS: ["Mehrere Lagerorte heißen so. Bitte den Code verwenden.", "Several locations have this name. Please use the code."],
  IMPORT_STOCK_KNOWN: ["Für diesen Artikel gibt es an diesem Lagerort schon Bestand.", "This product already has stock at this location."],
  IMPORT_STOCK_TWICE: ["Artikel und Lagerort kommen in der Datei doppelt vor.", "Product and location appear twice in the file."],
  IMPORT_NO_COST: ["Ohne Wert je Stück gilt der letzte bekannte Einkaufspreis, sonst null Euro.", "Without a unit cost the last known purchase price applies, otherwise zero euros."],
  IMPORT_WITHDRAWN: ["Dieser Import wurde schon zurückgenommen.", "This import has already been withdrawn."],
  IMPORT_IN_USE: ["Der Import lässt sich nicht mehr zurücknehmen: Ein Teil davon ist schon in Gebrauch, zum Beispiel bezahlt, gemahnt, aktiviert, gesendet oder bearbeitet.", "The import can no longer be withdrawn: part of it is already in use, for example paid, dunned, activated, sent or worked on."],
  LEDGER_IMPORTED_ITEMS: ["Es gibt übernommene offene Posten ab diesem Tag. Bitte einen späteren Beginn wählen oder die Übernahme zurücknehmen.", "There are imported open items from this day on. Please choose a later start or withdraw the import."],
  PLAN_NO_NAME: ["Die Datei braucht mindestens die Spalte „Vorgang“.", "The file needs at least the column “Task”."],
  ASSIGNEE_UNKNOWN: ["Zu dieser Angabe gibt es keine eindeutige Person im Team. Bitte die E-Mail-Adresse verwenden.", "No single team member matches this value. Please use the e-mail address."],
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
  MAIL_OAUTH_MISSING: ["Bitte zuerst unter „Postfach verbinden“ die Client-Kennung des Mailanbieters sichern.", "Please save the mail provider's client ID under “Connect mailbox” first."],
  MAIL_DIRECTORY: ["Bitte die Verzeichnis-ID oder eine Domäne Ihres Microsoft-Verzeichnisses eintragen.", "Please enter the directory ID or a domain of your Microsoft directory."],
  MAIL_SECRET_AGAIN: ["Bitte das Client-Geheimnis eingeben; es gehört zu genau einer Client-Kennung.", "Please enter the client secret; it belongs to exactly one client ID."],
  MAIL_UNDELIVERABLE: ["An diese Adresse kam zuletzt eine Nachricht als unzustellbar zurück.", "The last message to this address was returned as undeliverable."],
  MAIL_LOGIN: ["Der Server lehnt die Anmeldung ab. Manche Anbieter verlangen ein eigenes App-Kennwort oder dass der Zugriff per IMAP erst freigeschaltet wird.", "The server rejects the login. Some providers require a separate app password or that IMAP access is enabled first."],
  MAIL_HOST: ["Diesen Server gibt es nicht. Bitte den Namen prüfen.", "This server does not exist. Please check the name."],
  MAIL_CONNECT: ["Der Server antwortet nicht. Bitte Name, Port und Verschlüsselung prüfen.", "The server does not respond. Please check name, port and encryption."],
  MAIL_CERTIFICATE: ["Das Zertifikat passt nicht zu diesem Servernamen. Bitte den Namen verwenden, den der Anbieter nennt.", "The certificate does not match this server name. Please use the name given by the provider."],
  MAIL_BLOCKED: ["Dieser Server, Port oder diese Verschlüsselung ist hier nicht erlaubt.", "This server, port or encryption is not allowed here."],
  MAIL_REFUSED: ["Der Server nimmt Nachrichten mit dieser Absenderadresse nicht an.", "The server does not accept messages with this sender address."],
  MAIL_NOT_SET_UP: ["Es ist noch kein Postfach eingerichtet.", "No mailbox has been set up yet."],
  MAIL_SUSPENDED: ["Die E-Mail-Einstellungen stammen aus einer anderen Installation. Bitte prüfen und neu sichern.", "The email settings come from another installation. Please check and save them again."],
  MAIL_PASSWORD_AGAIN: ["Bitte geben Sie das Passwort erneut ein, wenn sich Server oder Benutzer ändern.", "Please enter the password again when server or user changes."],
  ORDER_CLOSED: ["Der Auftrag ist fertiggestellt oder abgeschlossen. Zum Ändern bitte zuerst wieder öffnen.", "The order is completed or closed. Please reopen it before making changes."],
  PHOTO_FORMAT: ["In den Leistungsnachweis passen nur JPEG-Fotos. Bitte das Foto hier neu hochladen; dabei wird es umgewandelt.", "Only JPEG photos fit into the service report. Please upload the photo again here; it will be converted."],
  PHOTO_TOO_LARGE: ["Das Foto ist für den Leistungsnachweis zu groß (höchstens 4 MB). Bitte hier neu hochladen; dabei wird es verkleinert.", "The photo is too large for the service report (4 MB at most). Please upload it again here; it will be reduced."],
  PHOTO_LIMIT: ["In den Leistungsnachweis passen höchstens sechs Fotos je Seite „Vorher“ und „Nachher“.", "The service report holds at most six photos each for “before” and “after”."],
  TIME_SHEET_EMPTY: ["In diesem Monat gibt es keine Zeiten für diesen Kunden.", "There are no times for this customer in this month."],
  REPORT_REPLACED: ["Es gibt eine neuere Version des Leistungsnachweises. Bitte diese senden.", "There is a newer version of the service report. Please send that one."],
  TIMES_TOO_MANY: ["Der Zeitraum enthält mehr als 20.000 Buchungen. Bitte verkleinern.", "The period contains more than 20,000 entries. Please choose a shorter one."],
  ORDER_NOT_COMPLETED: ["Der Leistungsnachweis kann erst nach der Fertigstellung des Auftrags festgeschrieben werden.", "The service report can only be issued once the order is completed."],
  VISIT_NOT_TODAY: ["Für heute ist zu diesem Auftrag kein Termin eingeplant, zu dem eine Verspätung gemeldet werden kann.", "There is no appointment today for this order that could be reported as delayed."],
  VISIT_NEWS_OLD: ["Die Meldung ist zu alt und ging nicht mehr an den Kunden. Bitte neu melden.", "This message is too old and was not sent to the customer. Please send it again."],
  VISIT_NEWS_REPEATED: ["Das wurde dem Kunden gerade erst gemeldet.", "The customer was notified of this just now."],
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
  WORKTIME_CLOSED: ["Der Monat ist abgeschlossen. Zum Ändern muss er wieder geöffnet werden.", "The month is closed. It must be reopened before making changes."],
  WORKTIME_EARLIER_OPEN: ["Bitte zuerst die früheren Monate abschließen. Ihr Saldo wird übertragen.", "Please close the earlier months first. Their balance is carried forward."],
  WORKTIME_LATER_CLOSED: ["Ein späterer Monat ist schon abgeschlossen. Er muss zuerst wieder geöffnet werden.", "A later month is already closed. It must be reopened first."],
  WORKTIME_PAYOUT_TOO_HIGH: ["So viele Stunden sind an diesem Tag oder heute nicht auf dem Konto.", "The account does not hold that many hours on that day or today."],
  WORKTIME_OPENING_FIXED: ["Der Anfangssaldo lässt sich nur ändern, solange kein Monat abgeschlossen ist.", "The opening balance can only be changed while no month is closed."],
  WORKTIME_LEFT_CLOSED: ["Nach diesem Tag ist schon ein Monat abgeschlossen. Bitte öffnen Sie ihn zuerst wieder.", "A month after this day is already closed. Please reopen it first."],
  ABSENCE_HALF_DAY: ["Ein halber Tag gilt nur für einen einzelnen Tag.", "A half day applies to a single day only."],
  ABSENCE_TIME_ORDER: ["Das Ende muss nach dem Beginn liegen.", "The end must be after the start."],
  ABSENCE_OVERLAP: ["In dieser Zeit ist für die Person schon eine Abwesenheit eingetragen.", "An absence is already recorded for this person at that time."],
  WORKTIME_STATE: ["Der Stand hat sich inzwischen geändert. Bitte neu laden.", "The state has changed in the meantime. Please reload."],
  WORKTIME_OVERLAP: ["In dieser Zeit ist schon Arbeitszeit erfasst.", "Working time is already recorded for this period."],
  WORKTIME_FORGOTTEN: ["Die Schicht läuft schon über 24 Stunden. Bitte das Gehen nachtragen.", "The shift has been running for more than 24 hours. Please add the time you left."],
  WORKTIME_MONTH_RUNNING: ["Der Monat ist noch nicht zu Ende.", "The month is not over yet."],
  WORKTIME_SHIFT_OPEN: ["In diesem Monat ist noch jemand eingestempelt. Bitte zuerst das Gehen nachtragen.", "There is still an open shift in this month. Please add the time of leaving first."],
  WORKTIME_FUTURE: ["Arbeitszeit lässt sich nicht im Voraus erfassen.", "Working time cannot be recorded in advance."],
  WORKTIME_LATE: ["Der Stempel ist älter als 7 Tage. Bitte die Schicht in der Arbeitszeit mit Begründung nachtragen.", "The stamp is older than 7 days. Please add the shift under working time and give a reason."],
  WORKTIME_TOO_LONG: ["Höchstens 24 Stunden am Stück", "At most 24 hours at a stretch"],
  WORKTIME_ORDER: ["Gehen muss nach Kommen liegen.", "The end must be after the start."],
  WORKTIME_BREAK: ["Pausen müssen in der Schicht liegen und dürfen sich nicht überschneiden.", "Breaks must lie within the shift and must not overlap."],
  SEGMENT_OUTDATED: ["Dieser Zeitabschnitt wurde bereits korrigiert.", "This time span has already been corrected."],
  TIME_SPAN: ["Zwischen „Von“ und „Bis“ liegt weniger Zeit als angegeben.", "There is less time between “From” and “To” than stated."],
  INVALID_TIME: ["Dieser Zeitpunkt ist nicht möglich.", "This time is not possible."],
  OPERATION_REUSED: ["Dieser Vorgang wurde bereits mit anderem Inhalt übertragen.", "This operation was already submitted with different content."],
  REPORT_OUTDATED: ["Es gibt eine neuere Version des Leistungsnachweises. Bitte diese ansehen und bestätigen.", "There is a newer version of the service report. Please review and confirm that one."],
  // ITSM
  CHILDREN_OPEN: ["Es gibt noch offene Unter-Tickets. Bitte zuerst lösen oder ablösen.", "There are still open child tickets. Please resolve or detach them first."],
  TICKET_HIERARCHY: ["Diese Verknüpfung ist nicht möglich: Unter-Tickets haben keine eigenen Unter-Tickets, und ein Duplikat zeigt immer auf das führende Ticket.", "This link is not possible: child tickets cannot have children, and a duplicate always points to the leading ticket."],
  TICKET_OTHER_PARTNER: ["Das geht nur mit Tickets desselben Kunden.", "This only works with tickets of the same customer."],
  TICKET_IN_MAJOR: ["Ein ausgewähltes Ticket gehört bereits zu einem anderen Major Incident.", "A selected ticket already belongs to another major incident."],
  ITSM_CLOSED: ["Der Vorgang ist abgeschlossen und lässt sich nicht mehr ändern.", "The record is closed and can no longer be changed."],
  CHANGE_PLAN_FIXED: ["Plan, Zeitraum, Bewertung und Geräte lassen sich nur im Entwurf ändern. Bitte den Change zuerst zurückholen.", "Plan, schedule, assessment and devices can only be changed in draft. Please withdraw the change first."],
  CHANGE_TEMPLATE_FIXED: ["Ein Standard-Change folgt immer der genehmigten Vorlage. Für Abweichungen bitte einen normalen Change anlegen.", "A standard change always follows its approved template. Please create a normal change for deviations."],
  CHANGE_TEMPLATE_OUTDATED: ["Die Vorlage wurde seither geändert oder abgeschaltet. Bitte einen neuen Change aus der aktuellen Vorlage anlegen.", "The template has been changed or disabled since. Please create a new change from the current template."],
  CHANGE_APPROVAL_PENDING: ["Die nachträgliche Genehmigung fehlt noch.", "The retrospective approval is still missing."],
  CHANGE_SELF_APPROVAL: ["Den eigenen Change muss eine andere Person genehmigen.", "Your own change must be approved by another person."],
  RULE_CONDITION: ["Bitte mindestens eine Bedingung angeben.", "Please enter at least one condition."],
  MACRO_EMPTY: ["Das Makro braucht einen Text oder mindestens eine Wirkung.", "The macro needs a text or at least one action."],
  ALREADY_ESCALATED: ["Dieses Ticket ist bereits eskaliert.", "This ticket has already been escalated."],
  MESSAGE_NOT_PLANNED: ["Diese Nachricht ist nicht mehr geplant.", "This message is no longer scheduled."],
  RULE_ACTION: ["Bitte mindestens eine Wirkung angeben.", "Please enter at least one action."],
  INVALID_MATRIX: ["Mehr Auswirkung oder Dringlichkeit darf keine niedrigere Priorität ergeben.", "Higher impact or urgency must not result in a lower priority."],
  STATUS_PUBLIC_CUSTOMER: ["Öffentlich geht nur, was keinen einzelnen Kunden betrifft.", "Only items that do not concern an individual customer can be public."],
  STATUS_NO_AUDIENCE: ["Veröffentlicht wäre die Meldung für niemanden sichtbar. Bitte allgemein freigeben oder Kunden auswählen.", "Once published, nobody could see this. Please make it visible to everyone or select customers."],
  MONITOR_TARGET: ["Bitte eine öffentliche Adresse angeben: https://… oder http://… für Webseiten, Name:Port für Verbindungen. Benutzername und Passwort gehören nicht in die Adresse.", "Please enter a public address: https://… or http://… for websites, name:port for connections. User name and password do not belong in the address."],
  MONITOR_STATUS_CODES: ["Bitte Statuscodes als Zahlen oder Bereiche angeben, zum Beispiel 200-299, 401.", "Please enter status codes as numbers or ranges, for example 200-299, 401."],
  MONITOR_HEAD_TEXT: ["Bei HEAD kommt kein Text zurück. Bitte GET wählen oder die Suchwörter leeren.", "HEAD returns no text. Please choose GET or clear the search words."],
  MONITOR_LIMIT: ["Mehr als 200 aktive Prüfungen sind nicht möglich. Pausieren Sie zuerst eine andere.", "No more than 200 active checks are possible. Pause another one first."],
  STATUS_ADDRESS_TAKEN: ["Die feste Adresse /status nutzt auf dieser Installation bereits ein anderer Mandant.", "Another tenant of this installation already uses the fixed address /status."],
  MONITOR_PAUSED: ["Diese Prüfung ist pausiert.", "This check is paused."],
  RATING_NOT_RESOLVED: ["Bewerten können Sie, sobald das Ticket gelöst ist.", "You can rate once the ticket is resolved."],
  RATING_EXISTS: ["Diese Lösung wurde bereits bewertet.", "This resolution has already been rated."],
  EVENT_REJECTED: ["Die Meldung wurde nicht angenommen.", "The event was not accepted."],
  EVENT_REPLAYED: ["Diese Meldung wurde bereits verarbeitet.", "This event has already been processed."],
  IMPORT_ITEM_COLUMNS: ["Die Datei braucht mindestens die Spalten „Kunde“ und „Name“.", "The file needs at least the columns “Customer” and “Name”."],
  IMPORT_PARTNER_UNKNOWN: ["Diesen Kunden gibt es nicht.", "This customer does not exist."],
  IMPORT_PARTNER_AMBIGUOUS: ["Mehrere Kunden heißen so. Bitte die Kundennummer verwenden.", "Several customers have this name. Please use the customer number."],
  RISK_OWN: ["Eigene Einschätzung", "Own estimate"],
  RISK_CRITICALITY: ["Betroffenes Gerät mit höherer Kritikalität", "Affected device with higher criticality"],
  RISK_MANY_ITEMS: ["Zehn oder mehr Geräte betroffen", "Ten or more devices affected"],
  RISK_MANY_PARTNERS: ["Mehrere Kunden betroffen", "Several customers affected"],
  RISK_NOT_TESTED: ["Nicht vorab getestet", "Not tested beforehand"],
  RISK_NOT_REVERSIBLE: ["Nicht vollständig rückgängig zu machen", "Not fully reversible"],
  RISK_NOT_ROUTINE: ["Keine Routinearbeit", "Not routine work"],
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
  PARTNER_MERGED: ["Dieser Geschäftspartner wurde mit einem anderen zusammengeführt und ist stillgelegt.", "This business partner was merged into another one and is retired."],
  PARTNER_MERGE_BLOCKED: ["Diese Geschäftspartner lassen sich so nicht zusammenführen. Die Vorschau nennt die Gründe.", "These business partners cannot be merged as they are. The preview lists the reasons."],
  PARTNER_MERGE_CHANGED: ["Seit der Vorschau hat sich etwas geändert. Bitte prüfen Sie die neue Vorschau.", "Something has changed since the preview. Please check the new preview."],
  PARTNER_MERGE_ACCESS: ["Bitte entscheiden Sie für jeden Kundenzugang und bestätigen Sie, was Kunden danach sehen.", "Please decide on every customer account and confirm what customers will see afterwards."],
  PARTNER_BLOCKED: ["Dieser Geschäftspartner ist gesperrt oder archiviert.", "This business partner is blocked or archived."],
  // Rechnungen und Finanzen
  INVOICE_ISSUED: ["Festgeschriebene Belege lassen sich nicht ändern. Erstellen Sie eine Korrektur oder ein Storno.", "Issued documents cannot be changed. Create a correction or a cancellation."],
  INVOICE_NOT_ISSUED: ["Das geht nur bei festgeschriebenen Rechnungen.", "This is only possible for issued invoices."],
  INVOICE_SENT: ["Diese Rechnung wurde schon per E-Mail gesendet. Einzeln lässt sie sich in der Rechnung erneut senden.", "This invoice has already been sent by email. You can send it again from the invoice itself."],
  INVOICE_NOT_FINAL: ["Abschläge lassen sich nur in einer Schlussrechnung abziehen.", "Advance invoices can only be deducted in a final invoice."],
  INVOICE_CANCELLED: ["Die Rechnung ist bereits storniert.", "The invoice has already been cancelled."],
  INVOICE_FOLLOW_UP: ["Korrekturen und Stornos lassen sich nicht erneut berichtigen. Stellen Sie eine neue Rechnung aus.", "Corrections and cancellations cannot be corrected again. Issue a new invoice."],
  INVOICE_CORRECTION_OPEN: ["Zu dieser Rechnung gibt es noch einen Korrekturentwurf. Bitte zuerst festschreiben oder verwerfen.", "There is still a draft correction for this invoice. Please issue or discard it first."],
  INVOICE_OVERCORRECTED: ["Die Korrektur übersteigt den verbleibenden Rechnungsbetrag.", "The correction exceeds the remaining invoice amount."],
  INVOICE_ADVANCE_USED: ["Die Abschlagsrechnung ist bereits in einer Schlussrechnung abgezogen.", "The advance invoice is already deducted in a final invoice."],
  INVOICE_DATE_ORDER: ["Das Rechnungsdatum darf nicht in der Zukunft und nicht vor der zuletzt festgeschriebenen Rechnung liegen.", "The invoice date must not be in the future or before the most recently issued invoice."],
  INVOICE_SELLER_ADDRESS: ["Ihre vollständige Firmenanschrift fehlt in den Einstellungen.", "Your complete company address is missing in the settings."],
  INVOICE_SELLER_TAX_ID: ["In den Einstellungen fehlen Steuernummer oder USt-IdNr.", "Tax number or VAT ID is missing in the settings."],
  INVOICE_SELLER_VAT_ID: ["Für diese Behandlung muss Ihre USt-IdNr. auf der Rechnung stehen.", "This tax treatment requires your VAT ID on the invoice."],
  INVOICE_SELLER_CONTACT: ["XRechnung verlangt Name, Telefon und E-Mail eines Ansprechpartners. Bitte in den Finanzeinstellungen ergänzen.", "XRechnung requires name, phone and email of a contact. Please complete the finance settings."],
  INVOICE_BUYER_ADDRESS: ["Beim Kunden fehlt eine vollständige Rechnungsanschrift.", "The customer has no complete billing address."],
  INVOICE_BUYER_VAT_ID: ["Für diese Behandlung fehlt die USt-IdNr. des Kunden.", "This tax treatment requires the customer's VAT ID."],
  INVOICE_BUYER_REFERENCE: ["XRechnung verlangt eine Käuferreferenz, bei Behörden die Leitweg-ID.", "XRechnung requires a buyer reference, for public bodies the Leitweg-ID."],
  INVOICE_E_REQUIRED: ["Diese Rechnung muss eine E-Rechnung sein (§ 14 Abs. 2, § 27 Abs. 38 UStG). Bitte wählen Sie ZUGFeRD oder XRechnung.", "This invoice must be an e-invoice (sections 14(2) and 27(38) UStG). Please choose ZUGFeRD or XRechnung."],
  INVOICE_TURNOVER_UNKNOWN: ["Ob ein reines PDF noch zulässig ist, hängt vom Umsatz des Vorjahres ab. Bitte tragen Sie ihn in den Finanzeinstellungen ein oder wählen Sie ZUGFeRD.", "Whether a plain PDF is still permitted depends on last year's turnover. Please enter it in the finance settings or choose ZUGFeRD."],
  SMALL_BUSINESS_LIMIT: ["Eine Umsatzgrenze für Kleinunternehmer ist überschritten (§ 19 UStG). Bitte legen Sie in den Finanzeinstellungen einen Zeitraum mit Regelbesteuerung an.", "A turnover limit for small businesses has been exceeded (section 19 UStG). Please add a period with regular taxation in the finance settings."],
  CONSUMER_ONLINE: ["Kostenpflichtige Aufträge von Privatkunden nehmen wir nicht online an. Bitte melden Sie sich bei uns, dann schließen wir den Auftrag persönlich oder schriftlich ab.", "We do not accept paid orders from private customers online. Please contact us to conclude the order in person or in writing."],
  INVOICE_ROUTING_ID: ["Die Leitweg-ID ist nicht gültig (Aufbau oder Prüfziffer).", "The Leitweg-ID is not valid (format or check digits)."],
  INVOICE_BUYER_EMAIL: ["Beim Kunden fehlt eine E-Mail-Adresse für die E-Rechnung.", "The customer has no email address for the e-invoice."],
  INVOICE_LINES: ["Die Rechnung hat keine Positionen.", "The invoice has no items."],
  INVOICE_LINE_TEXT: ["Bezeichnung, Menge und Einheit müssen angegeben sein.", "Description, quantity and unit are required."],
  INVOICE_SERVICE_DATE: ["Das Leistungsdatum fehlt oder ist nicht möglich.", "The service date is missing or not possible."],
  INVOICE_TAX_OPEN: ["Die steuerliche Behandlung ist offen und braucht eine dokumentierte Entscheidung.", "The tax treatment is open and needs a documented decision."],
  INVOICE_PRECEDING: ["Der Bezug zur ursprünglichen Rechnung fehlt.", "The reference to the original invoice is missing."],
  INVOICE_ADVANCE_AMOUNT: ["Die Abzüge übersteigen den Rechnungsbetrag. Bitte zuerst die Abschlagsrechnung berichtigen.", "The deductions exceed the invoice total. Please correct the advance invoice first."],
  INVOICE_DUE: ["Die Fälligkeit liegt vor dem Rechnungsdatum.", "The due date is before the invoice date."],
  INVOICE_MIXED_OUTSIDE_SCOPE: ["Nicht steuerbare und steuerbare Leistungen brauchen bei E-Rechnungen getrennte Belege.", "E-invoices require separate documents for supplies outside the scope of VAT."],
  INVOICE_IBAN: ["Es ist kein eigenes Bankkonto hinterlegt.", "No own bank account is configured."],
  INVOICE_MANDATE: ["Für die Lastschrift fehlen ein aktives Mandat oder die Gläubiger-ID.", "Direct debit requires an active mandate and your creditor identifier."],
  BILLABLE_TAKEN: ["Mindestens eine Leistung ist gesperrt oder bereits in einer Rechnung enthalten.", "At least one service is blocked or already part of an invoice."],
  TAX_PERIOD_MISSING: ["Für das Rechnungsdatum ist kein Steuermodus oder für eine Position keine steuerliche Behandlung hinterlegt. Bitte unter Finanzen → Einstellungen ergänzen.", "There is no tax mode for the invoice date, or an item has no tax treatment. Please complete it under Finance → Settings."],
  OWNER_REQUIRED: ["Das darf nur ein Inhaber.", "Only an owner may do this."],
  TAX_PERIOD_USED: ["Ab diesem Tag gibt es bereits festgeschriebene Rechnungen.", "Invoices have already been issued from this day on."],
  ALLOCATION_INVALID: ["Die Zuordnung übersteigt den offenen Betrag oder die Zahlung.", "The allocation exceeds the open amount or the payment."],
  WRITE_OFF_REASON: ["Eine Ausbuchung braucht eine Begründung.", "A write-off needs a reason."],
  DISCOUNT_REASON: ["Das Skonto ist abgelaufen oder höher als vereinbart. Bitte begründen.", "The discount has expired or exceeds the agreed rate. Please give a reason."],
  BANK_FORMAT: ["Die Datei ist kein lesbarer Kontoauszug (CAMT.053 oder CSV).", "The file is not a readable bank statement (CAMT.053 or CSV)."],
  BANK_AMOUNT: ["Ein Betrag in der Datei ist nicht eindeutig lesbar.", "An amount in the file cannot be read unambiguously."],
  BANK_DATE: ["Ein Datum in der Datei ist nicht lesbar.", "A date in the file cannot be read."],
  BANK_BALANCE: ["Anfangssaldo, Umsätze und Endsaldo des Auszugs passen nicht zusammen.", "Opening balance, entries and closing balance of the statement do not match."],
  BANK_COLUMNS: ["Die Spalten Buchungstag und Betrag wurden nicht gefunden.", "The columns for booking date and amount were not found."],
  BANK_CURRENCY: ["Es werden nur Umsätze in Euro unterstützt.", "Only entries in euro are supported."],
  BANK_ACCOUNT_MISMATCH: ["Der Auszug gehört zu einem anderen Konto.", "The statement belongs to a different account."],
  BANK_TRANSACTION_DONE: ["Der Umsatz ist bereits bearbeitet.", "The bank entry has already been processed."],
  BANK_AMOUNT_MISMATCH: ["Der Umsatz entspricht nicht der Rückgabe zuzüglich Bankentgelt.", "The bank entry does not equal the returned amount plus bank fee."],
  INVALID_BIC: ["Der BIC ist nicht gültig.", "The BIC is not valid."],
  INVALID_CREDITOR_ID: ["Die Gläubiger-ID ist nicht gültig.", "The creditor identifier is not valid."],
  CREDITOR_ID_MISSING: ["Für Lastschriften fehlt Ihre Gläubiger-ID in den Einstellungen.", "Your creditor identifier is missing in the settings."],
  MANDATE_MISSING: ["Für mindestens einen Kunden fehlt ein aktives Mandat dieser Art.", "At least one customer has no active mandate of this type."],
  PARTNER_ACCOUNT_MISSING: ["Für mindestens einen Lieferanten fehlt eine Bankverbindung.", "At least one supplier has no bank account."],
  ITEM_NOT_PAYABLE: ["Mindestens ein Posten ist gesperrt, ausgeglichen oder passt nicht zu diesem Zahllauf.", "At least one item is blocked, settled or does not fit this payment run."],
  PAYMENT_RUN_OUTDATED: ["Posten haben sich seit der Vorbereitung geändert. Bitte den Zahllauf aufheben und neu anlegen.", "Items have changed since preparation. Please cancel the payment run and create a new one."],
  DOCUMENT_IN_USE: ["Der Beleg ist bereits bezahlt, verrechnet oder in einem Zahllauf.", "The document is already paid, cleared or part of a payment run."],
  DUNNING_NOTHING_DUE: ["Es gibt keine Posten zu mahnen.", "There are no items to remind."],
  DUNNING_OUTDATED: ["Posten haben sich seit dem Vorschlag geändert. Bitte verwerfen und neu berechnen.", "Items have changed since the proposal. Please discard it and calculate again."],
  DUNNING_ORDER: ["Jede Mahnstufe muss später beginnen als die vorige.", "Each reminder level must start later than the previous one."],
  BASE_RATE_DAY: ["Der Basiszinssatz ändert sich nur zum 1. Januar und 1. Juli.", "The base rate only changes on 1 January and 1 July."],
  JOURNAL_UNBALANCED: ["Soll und Haben gehen nicht auf.", "Debits and credits do not balance."],
  JOURNAL_SOURCE: ["Diese Buchung folgt einem Beleg oder einer Zahlung. Bitte dort korrigieren.", "This entry follows a document or payment. Please correct it there."],
  PERIOD_CLOSED: ["Der Buchungsmonat ist abgeschlossen.", "The posting period is closed."],
  BOOKING_RULE_CONDITION: ["Bitte mindestens Gegenseite, Verwendungszweck oder IBAN angeben.", "Please enter at least a counterparty, purpose or IBAN."],
  LEDGER_OFF: ["Die Buchführung ist nicht eingeschaltet oder beginnt später.", "Bookkeeping is not enabled or starts later."],
  ACCOUNT_INACTIVE: ["Dieses Konto ist gesperrt.", "This account is blocked."],
  ACCOUNT_IN_USE: ["Auf dem Konto wurde bereits gebucht oder es wird verwendet.", "The account already has postings or is in use."],
  PARTNER_REQUIRED: ["Dieses Konto verlangt einen Geschäftspartner.", "This account requires a business partner."],
  COST_CENTER_REQUIRED: ["Dieses Konto verlangt eine Kostenstelle.", "This account requires a cost centre."],
  TAX_KEY_ACCOUNT: ["Auf diesem Konto bucht das System die Steuer selbst. Bitte ohne Steuerschlüssel buchen.", "The system posts tax for this account itself. Please post without a tax key."],
  TAX_KEY_SMALL_BUSINESS: ["Für Kleinunternehmer gibt es keine Steuerschlüssel.", "Tax keys do not apply to small businesses."],
  REPORT_GROUP_INVALID: ["Diese Auswertungszeile passt nicht zur Kontenart.", "This report line does not fit the account type."],
  POSTING_NOT_DUE: ["Diese wiederkehrende Buchung ist noch nicht fällig.", "This recurring entry is not due yet."],
  POSTING_ENDED: ["Diese wiederkehrende Buchung ist beendet oder gesperrt.", "This recurring entry has ended or is blocked."],
  CLOSE_REASON: ["Es gibt offene Punkte. Bitte begründen, warum der Monat trotzdem abgeschlossen wird.", "There are open points. Please explain why the month is closed anyway."],
  ASSET_DISPOSED: ["Die Anlage ist abgegangen und lässt sich nicht mehr ändern.", "The asset has been disposed of and can no longer be changed."],
  ASSET_DEPRECIATED: ["Für die Anlage wurde bereits abgeschrieben. Kosten, Dauer und Konto stehen fest.", "The asset has already been depreciated. Cost, useful life and account are fixed."],
  ASSET_ACCOUNTS: ["Mindestens einer Anlage fehlt das Anlage- oder Abschreibungskonto.", "At least one asset has no asset or depreciation account."],
  DEPRECIATION_NOTHING: ["Bis zu diesem Monat ist nichts abzuschreiben.", "There is nothing to depreciate up to this month."],
  DEPRECIATION_ORDER: ["Für diesen oder einen späteren Monat wurde bereits abgeschrieben.", "This or a later month has already been depreciated."],
  DEPRECIATION_LATEST: ["Nur der jüngste Abschreibungslauf lässt sich zurücknehmen.", "Only the latest depreciation run can be reversed."],
  ASSET_LOW_VALUE: ["Über 800 € netto ist eine Sofortabschreibung nur mit Begründung möglich (§ 6 Abs. 2 EStG), etwa einjährige Nutzungsdauer bei Hard- und Software. Bitte tragen Sie den Grund in die Beschreibung ein.", "Above 800 € net, immediate depreciation requires a reason (section 6(2) EStG), such as a one-year useful life for hardware and software. Please enter the reason in the description."],
  VAT_SMALL_BUSINESS: ["Als Kleinunternehmer gibt es keine Umsatzsteuer auszuwerten.", "Small businesses have no VAT to evaluate."],
  LEDGER_ACCOUNT_MISSING: ["Für diese Buchung fehlt ein Konto.", "An account is missing for this entry."],
  DATEV_NUMBERS: ["Bitte zuerst Berater- und Mandantennummer in den Einstellungen eintragen.", "Please enter consultant and client number in the settings first."],
  EXPORT_TOO_LARGE: ["Der Zeitraum enthält zu viele Belege. Bitte verkleinern.", "The period contains too many documents. Please choose a shorter one."],
  MAIL_OFF: ["Der E-Mail-Versand ist ausgeschaltet. Bitte unter Kommunikation einrichten.", "Email delivery is switched off. Please set it up under Communication."],
  XML_INVALID: ["Das XML ist fehlerhaft.", "The XML is malformed."],
  XML_DOCTYPE: ["XML mit Dokumenttyp-Angaben wird aus Sicherheitsgründen nicht gelesen.", "XML with a document type declaration is rejected for security reasons."],
  XML_LIMIT: ["Das XML ist zu groß oder zu tief verschachtelt.", "The XML is too large or nested too deeply."],
  EINVOICE_FORMAT: ["Das ist keine E-Rechnung im Format CII oder UBL.", "This is not an e-invoice in CII or UBL format."],
  EINVOICE_NONE: ["Es wurde keine E-Rechnung gefunden.", "No e-invoice was found."],
  RECIPIENT_TAX_NONE: ["Eine Steuerschuld ist nur bei gültigen Rechnungen ohne ausgewiesene Steuer möglich.", "A tax liability is only possible for valid invoices without stated tax."],
  BILLABLE_SPLIT: ["Die Teilmenge muss größer als null und kleiner als die offene Menge sein.", "The part must be greater than zero and less than the open quantity."],
  EINVOICE_DUPLICATE: ["Diese Rechnung des Lieferanten ist bereits erfasst.", "This supplier invoice has already been recorded."],
  EINVOICE_AMOUNT: ["Ein Betrag ist nicht lesbar.", "An amount cannot be read."],
  EINVOICE_NUMBER: ["Die Rechnungsnummer fehlt.", "The invoice number is missing."],
  EINVOICE_DATE: ["Das Rechnungsdatum fehlt.", "The invoice date is missing."],
  EINVOICE_SELLER: ["Der Name des Ausstellers fehlt.", "The seller name is missing."],
  EINVOICE_BUYER: ["Die Rechnung ist an eine andere USt-IdNr. gerichtet.", "The invoice is addressed to a different VAT ID."],
  EINVOICE_CURRENCY: ["Es werden nur Rechnungen in Euro unterstützt.", "Only invoices in euro are supported."],
  EINVOICE_LINES: ["Die Rechnung enthält keine Positionen.", "The invoice has no items."],
  EINVOICE_SUM: ["Netto, Steuer und Brutto passen rechnerisch nicht zusammen.", "Net, tax and gross amounts do not add up."],
  EINVOICE_TAX: ["Die Steuer passt nicht zu Satz und Betrag.", "The tax does not match rate and base."],
  // Einkauf und Lager
  STOCK_INSUFFICIENT: ["Am gewählten Ort ist nicht genügend verfügbarer Bestand vorhanden.", "There is not enough available stock at the selected location."],
  SERIAL_ELSEWHERE: ["Ein Exemplar befindet sich nicht am gewählten Ort oder in einem anderen Zustand.", "A serial number is not at the selected location or is in a different state."],
  SERIAL_IN_STOCK: ["Dieses Exemplar ist bereits im Bestand.", "This serial number is already in stock."],
  SERIAL_DUPLICATE: ["Diese Seriennummer gibt es für den Artikel bereits.", "This serial number already exists for the product."],
  ASSET_EXISTS: ["Der Kunde hat bereits ein Gerät mit dieser Seriennummer. Bitte verbinden Sie es, statt ein zweites anzulegen.", "The customer already has a device with this serial number. Please link it instead of creating a second one."],
  ASSET_OTHER_SERIAL: ["Dieses Gerät gehört bereits zu einer anderen Seriennummer.", "This device already belongs to another serial number."],
  SERIAL_UNKNOWN: ["Diese Seriennummer ist für den Artikel nicht bekannt.", "This serial number is not known for the product."],
  SERIAL_COUNT: ["Die Zahl der Seriennummern muss der Menge entsprechen.", "The number of serial numbers must match the quantity."],
  SERIAL_REQUIRED: ["Für diesen Artikel ist eine Seriennummer oder Charge nötig.", "This product requires a serial or batch number."],
  DOCUMENT_FINAL: ["Der Beleg ist abgeschlossen und kann nicht mehr geändert werden. Bitte einen Folgebeleg anlegen.", "The document is final and can no longer be changed. Please create a follow-up document."],
  PRODUCT_HAS_STOCK: ["Der Artikel hat bereits Lagerbewegungen. Einheit, Lagerführung und Serienpflicht stehen damit fest.", "The product already has stock movements. Unit, stock keeping and serial tracking are therefore fixed."],
  PRODUCT_INACTIVE: ["Dieser Artikel ist nicht mehr aktiv und lässt sich nicht verkaufen.", "This item is no longer active and cannot be sold."],
  CASH_NOT_SUPPORTED: ["Bargeld nimmt nur die Registrierkasse an. Bitte dort verkaufen.", "Only the cash register takes cash. Please sell there."],
  CASH_FINAL: ["Kassenbelege und abgeschlossene Kassentage lassen sich nicht ändern. Bitte einen Storno oder einen neuen Vorgang buchen.", "Receipts and closed shifts cannot be changed. Please record a void or a new transaction."],
  CASH_RECEIPT_OPEN: ["An dieser Kasse ist noch ein Vorgang offen.", "A transaction is still open at this register."],
  CASH_SHIFT_CLOSED: ["Die Kasse ist nicht geöffnet.", "The register is not open."],
  CASH_SHIFT_OPEN: ["Die Kasse ist noch geöffnet. Bitte zuerst den Kassentag abschließen.", "The register is still open. Please close the shift first."],
  CASH_SHIFT_CHANGED: ["Seit dem Zählen wurde an der Kasse gebucht. Bitte den Bestand neu zählen.", "The register was used since the count. Please count the cash again."],
  CASH_UNBALANCED: ["Positionen und Zahlung des Belegs stimmen nicht überein.", "Items and payment of the receipt do not match."],
  CASH_LIMIT: ["Ab 10.000 € nimmt die Kasse kein Bargeld an. Dafür verlangt das Geldwäschegesetz eine Identifizierung.", "From €10,000 the register does not take cash. The Money Laundering Act requires identification."],
  CASH_BALANCE: ["So viel Bargeld ist nicht in der Kasse.", "There is not that much cash in the register."],
  CASH_TENDERED: ["Das gegebene Geld reicht nicht aus.", "The amount given is not enough."],
  CASH_INACTIVE: ["Diese Kasse ist stillgelegt.", "This register has been retired."],
  CASH_VOIDED: ["Dieser Beleg ist bereits storniert.", "This receipt has already been voided."],
  CASH_VOID_KIND: ["Dieser Beleg lässt sich nicht stornieren. Bitte eine Gegenbuchung erfassen.", "This receipt cannot be voided. Please record an opposite entry."],
  CASH_RETURN_KIND: ["Zu diesem Beleg ist keine Rückgabe mehr möglich.", "No return is possible for this receipt."],
  CASH_SPLIT: ["Der Kartenbetrag muss über 0 und unter der Summe liegen.", "The card amount must be above 0 and below the total."],
  CASH_PIN_WRONG: ["Die PIN stimmt nicht.", "The PIN is wrong."],
  CASH_PIN_MISSING: ["Für Ihren Zugang ist noch keine PIN festgelegt.", "No PIN has been set for your account yet."],
  CASH_DISCOUNT_HIGH: ["Der Rabatt ist höher als der Betrag.", "The discount is higher than the amount."],
  CASH_LINK_OFF: ["Für diesen Beleg gibt es keinen Link zum Herunterladen.", "There is no download link for this receipt."],
  CASH_BUNDLE_FIXED: ["Text und Preis eines Pakets lassen sich nur am Artikel ändern.", "Text and price of a bundle can only be changed on the product."],
  LABEL_NO_PRICE: ["Ein ausgewählter Artikel hat keinen Verkaufspreis.", "One of the selected products has no sales price."],
  CASH_PIN_WEAK: ["Bitte keine gleichen oder fortlaufenden Ziffern verwenden.", "Please avoid repeated or consecutive digits."],
  CASH_PIN_BLOCKED: ["Zu viele falsche Eingaben. Bitte melden Sie sich neu an.", "Too many wrong attempts. Please sign in again."],
  CASH_PAYMENT_FIXED: ["Diese Zahlung kommt aus der Kasse und lässt sich nur dort stornieren.", "This payment was made at the register and can only be voided there."],
  CASH_INVOICE_PAID: ["Diese Rechnung ist schon bezahlt oder der Betrag ist zu hoch.", "This invoice is already paid or the amount is too high."],
  CASH_TAX_RATE: ["Diese Position hat eine Steuer, die an der Kasse nicht vorgesehen ist. Bitte eine Rechnung schreiben.", "This item has a tax that the register does not support. Please write an invoice."],
  CASH_LIVE_FIXED: ["Die Kasse ist in Betrieb. Ihre TSE lässt sich nicht mehr wechseln; für eine neue TSE bitte eine neue Kasse anlegen.", "The register is live. Its security device can no longer be changed; please create a new register for a new device."],
  PRODUCT_USAGE: ["Bitte mindestens eines wählen: Kasse oder Dienstleistung.", "Please choose at least one: register or service."],
  SHOP_PRICE_PAST: ["Ein Ladenpreis beginnt frühestens heute.", "A shop price starts today at the earliest."],
  SHOP_PRICE_PROMOTION: ["Dieser Preis gehört zu einer Aktion und endet mit ihr.", "This price belongs to a promotion and ends with it."],
  PROMOTION_RELEASED: ["Die Aktion ist freigegeben. Artikel, Preise und Zeitraum lassen sich nicht mehr ändern.", "The promotion is released. Products, prices and dates can no longer be changed."],
  PROMOTION_DRAFT: ["Einen Bericht gibt es erst nach der Freigabe.", "A report is available once the promotion is released."],
  PROMOTION_EMPTY: ["Die Aktion enthält noch keine Artikel.", "The promotion has no products yet."],
  PROMOTION_FULL: ["Eine Aktion fasst höchstens 500 Artikel.", "A promotion holds up to 500 products."],
  PROMOTION_GROUP_EMPTY: ["In dieser Warengruppe gibt es keine Artikel für die Kasse.", "This product group has no products for the register."],
  PROMOTION_OVERLAP: ["Der Artikel hat im selben Zeitraum schon einen Aktionspreis.", "The product already has a promotional price in this period."],
  PROMOTION_NOT_CHEAPER: ["Der Aktionspreis liegt nicht unter dem Normalpreis.", "The promotional price is not below the regular price."],
  PROMOTION_TOO_LONG: ["Eine Aktion dauert höchstens ein Jahr.", "A promotion lasts one year at most."],
  PRODUCT_UNKNOWN: ["Diesen Artikel gibt es nicht.", "This product does not exist."],
  PLU_INVALID: ["Die PLU besteht aus 1 bis 5 Ziffern und beginnt nicht mit 0.", "The PLU has 1 to 5 digits and does not start with 0."],
  GROUP_LEVELS: ["Warengruppen haben zwei Ebenen. Eine Untergruppe kann keine eigenen Untergruppen haben.", "Product groups have two levels. A subgroup cannot have subgroups of its own."],
  IMPORT_MERGED: ["Derselbe Artikel steht weiter oben in der Datei. Übernommen wird nur der Lieferant.", "The same product appears further up in the file. Only the supplier is added."],
  IMPORT_GTIN_DROPPED: ["Diese GTIN gehört schon zu einem anderen Artikel. Der Artikel wird ohne GTIN übernommen.", "This GTIN already belongs to another product. The product is imported without a GTIN."],
  IMPORT_OPENING_TRACKED: ["Artikel mit Seriennummer oder Charge bitte über den Wareneingang einbuchen.", "Please receive products with serial numbers or batches through goods receipt."],
  PLU_TAKEN: ["Diese PLU hat schon ein anderer Artikel.", "Another product already uses this PLU."],
  SCAN_LIST_LONG: ["Die Liste wäre zu lang. Bitte eine Warengruppe wählen.", "The list would be too long. Please choose a product group."],
  PRODUCT_NOT_SHOP: ["Dieser Artikel ist nicht für die Kasse freigegeben.", "This product is not enabled for the register."],
  CASH_VOUCHER_UNKNOWN: ["Diesen Gutschein gibt es nicht. Bitte den Code prüfen.", "This voucher does not exist. Please check the code."],
  CASH_VOUCHER_BLOCKED: ["Dieser Gutschein ist gesperrt.", "This voucher is blocked."],
  CASH_VOUCHER_EXPIRED: ["Dieser Gutschein ist abgelaufen.", "This voucher has expired."],
  CASH_VOUCHER_EMPTY: ["Dieser Gutschein ist aufgebraucht.", "This voucher has no balance left."],
  CASH_VOUCHER_UNUSED: ["Der Betrag ist schon gedeckt. Gutscheine bezahlen Ware, keine neuen Gutscheine.", "The amount is already covered. Vouchers pay for goods, not for new vouchers."],
  CASH_VOUCHER_USED: ["Mit dem verkauften Gutschein wurde schon bezahlt. Der Beleg lässt sich nicht mehr stornieren.", "The voucher sold has already been used. The receipt can no longer be voided."],
  CASH_SLIP_SETTLED: ["Dieser Kaufzettel ist schon bezahlt oder verworfen.", "This sales slip has already been paid or discarded."],
  CASH_PICKUP_DONE: ["Dieser Abholschein ist schon erledigt oder ungültig.", "This pickup slip has already been settled or is void."],
  CASH_ONE_KIND: ["Ware, Kundenauftrag und Anzahlung bitte getrennt kassieren.", "Please take goods, customer orders and deposits separately."],
  CASH_ORDER_EMPTY: ["Zu diesem Auftrag kann im Moment nichts ausgegeben oder abgerechnet werden.", "Nothing on this order can be handed out or invoiced right now."],
  CASH_ORDER_ADVANCE: ["Eine Anzahlung zu diesem Auftrag ist noch offen. Bitte zuerst kassieren.", "A deposit for this order is still open. Please take it first."],
  CASH_ORDER_SERIAL: ["Seriennummern werden erst bei der Abholung erfasst.", "Serial numbers are recorded at pickup."],
  CASH_DEPOSIT_TAX: ["Der Auftrag enthält verschiedene Steuersätze. Bitte die Anzahlung als Abschlagsrechnung schreiben.", "The order contains different tax rates. Please write an advance invoice."],
  CASH_DEPOSIT_HIGH: ["Die Anzahlungen sind höher als der Auftrag.", "The deposits exceed the order total."],
  CASH_COUNT_SUM: ["Das Zählprotokoll ergibt einen anderen Betrag.", "The counted pieces add up to a different amount."],
  CASH_LIVE_TSE: ["Für den Echtbetrieb fehlt eine TSE. Der eingetragene Zugang ist keiner oder gehört zu einer Test-TSE.", "Live operation needs a technical security device. There is none, or it belongs to a test environment."],
  CASH_LIVE_COMPANY: ["Für den Echtbetrieb fehlen Name, Anschrift oder Steuernummer des Betriebs.", "Live operation needs the company's name, address and tax number."],
  TSE_PIN_REQUIRED: ["Für eine vorhandene TSE wird die Admin-PIN gebraucht.", "An existing security device needs its admin PIN."],
  TSE_REFUSED: ["Die TSE hat die Anfrage abgelehnt. Bitte Zugang und Angaben prüfen.", "The security device refused the request. Please check the credentials and details."],
  TSE_UNAVAILABLE: ["Die TSE ist gerade nicht erreichbar. Bitte später noch einmal versuchen; der bisherige Stand bleibt erhalten.", "The security device cannot be reached right now. Please try again later; progress so far is kept."],
  COUNTER_CUSTOMER: ["Für eine Rechnung zur Überweisung wird ein Kunde gebraucht.", "An invoice to be paid by transfer needs a customer."],
  COUNTER_CUSTOMER_LIMIT: ["Über 250 € braucht die Rechnung den Namen und die Anschrift des Kunden. Bitte einen Kunden wählen.", "Above €250 the invoice needs the customer's name and address. Please choose a customer."],
  COUNTER_ISSUE_RIGHT: ["Ihnen fehlt das Recht, Rechnungen festzuschreiben. Die Buchhaltung schließt den Entwurf ab.", "You are not allowed to issue invoices. Accounting will complete the draft."],
  COUNTER_DRAFT_GONE: ["Der Verkauf ist gebucht, sein Rechnungsentwurf wurde aber inzwischen verworfen.", "The sale is recorded, but its draft invoice has since been discarded."],
  MATERIAL_WITHOUT_PRODUCT: ["Ordnen Sie zuerst einer offenen Position einen Artikel zu.", "Assign a product to an open item first."],
  PRODUCT_NOT_STOCKED: ["Dieser Artikel wird nicht im Lager geführt.", "This product is not kept in stock."],
  CLAIM_NOTHING_LEFT: ["Von dieser Position ist nichts mehr offen: schon zurückgegeben oder bereits reklamiert.", "Nothing is left on this item: already returned or already claimed."],
  CLAIM_MIXED: ["Eine Reklamation gehört zu einem Kunden oder zu einer Bestellung. Bitte für die übrigen Positionen eine zweite anlegen.", "A claim belongs to one customer or one purchase order. Please create a second one for the other items."],
  CLAIM_UNDECIDED: ["Bitte zuerst über die Reklamation des Kunden entscheiden.", "Please decide on the customer's claim first."],
  PART_DONE: ["Dieses Teil ist schon vollständig als verwendet oder nicht verwendet gebucht.", "This part is already fully booked as used or not used."],
  REASON_TOO_SHORT: ["Bitte ausführlicher begründen, mindestens 10 Zeichen.", "Please give a more detailed reason of at least 10 characters."],
  PARTS_NOT_READY: ["Es liegt noch nichts bereit. Bitte zuerst bestellen oder den Wareneingang buchen.", "Nothing is ready yet. Please order the parts or post the goods receipt first."],
  MOVEMENT_REVERSED: ["Diese Bewegung wurde bereits zurückgebucht.", "This movement has already been reversed."],
  LOCATION_MISSING: ["Es fehlt ein aktiver Lagerort dieser Art. Bitte zuerst anlegen.", "An active location of this kind is missing. Please create one first."],
  QUANTITY_EXCEEDED: ["Die Menge übersteigt die offene Menge.", "The quantity exceeds the open quantity."],
  OVER_DELIVERY: ["Die Menge übersteigt die Bestellung über die Toleranz hinaus. Bitte begründen.", "The quantity exceeds the order beyond the tolerance. Please give a reason."],
  REASON_REQUIRED: ["Bitte geben Sie eine Begründung an.", "Please give a reason."],
  COUNT_INCOMPLETE: ["Es fehlen noch Zählergebnisse.", "Some counting results are still missing."],
  COUNT_RESERVED: ["Reservierter Bestand weicht ab. Bitte zuerst die Reservierung am Auftrag freigeben und dann neu zählen.", "Reserved stock differs. Please release the reservation on the order first and then recount."],
  COUNT_OUTDATED: ["Der Bestand hat sich seit Beginn der Zählung geändert. Die Zählliste wurde aktualisiert, bitte die markierten Zeilen neu zählen.", "Stock has changed since counting began. The list was updated, please recount the marked rows."],
  DEVIATION_REASON: ["Die Rechnung weicht von Bestellung oder Wareneingang ab. Bitte die Freigabe begründen.", "The invoice differs from the order or goods receipt. Please give a reason for the approval."],
  RECEIPT_TYPE: ["Belege bitte als PDF, JPEG, PNG oder WebP hochladen.", "Please upload receipts as PDF, JPEG, PNG or WebP."],
  RECEIPT_DONE: ["Dieser Beleg ist bereits gebucht oder verworfen.", "This receipt has already been posted or discarded."],
  RECEIPT_ENTRY: ["An diese Buchung lässt sich kein Beleg hängen, weil sie storniert ist.", "No receipt can be attached to this entry because it was reversed."],
  SPLIT_TOTAL: ["Die Teilbeträge ergeben nicht den Gesamtbetrag.", "The partial amounts do not add up to the total."],
  FILE_DUPLICATE: ["Diese Datei ist an der Rechnung bereits hinterlegt.", "This file is already attached to the invoice."],
  BUSY: ["Der Bestand wird gerade von einer anderen Buchung geändert. Bitte erneut versuchen.", "Stock is being changed by another posting right now. Please try again."],
  INTERNAL: ["Es ist ein unerwarteter Fehler aufgetreten.", "An unexpected error occurred."],
  // Verträge und Abrechnung
  ACCOUNT_OVERDRAWN: ["Das freie Guthaben reicht für diese Buchung nicht aus.", "The free balance is not sufficient for this entry."],
  ALLOCATION_MISMATCH: ["Die Aufteilung passt nicht zum offenen Betrag der freigegebenen Eingangsrechnung.", "The split does not match the open amount of the approved supplier invoice."],
  ALLOCATION_STOCKED: ["Lagerware wird mit der Ausgabe aus dem Lager zu Kosten und lässt sich nicht zusätzlich aufteilen.", "Stocked goods become costs when they leave the warehouse and cannot be split in addition."],
  ALLOCATION_DRAFT: ["Zu dieser Rechnung gibt es Entwürfe der Kostenaufteilung. Bitte verwerfen Sie diese vor der Änderung.", "There are draft cost splits for this invoice. Please discard them before changing it."],
  ALLOCATION_DEVIATES: ["Der Betrag weicht deutlich von der Vorlage ab. Bitte begründen Sie die Freigabe.", "The amount differs considerably from the template. Please give a reason for the approval."],
  NOT_RECHARGEABLE: ["Weiterberechnen ist nur für laufende Positionen nach Ist-Kosten möglich.", "Recharging is only possible for running cost-plus items."],
  CONTRACT_FINAL: ["Der Eintrag ist abgeschlossen und kann nicht mehr geändert werden.", "The entry is final and can no longer be changed."],
  CONTRACT_CLOSED: ["Der Vertrag ist beendet oder verworfen.", "The contract has ended or was discarded."],
  CONTRACT_ACTIVE: ["Nach der Aktivierung ist diese Angabe fest. Bitte ändern Sie Positionen zum Stichtag.", "This detail is fixed after activation. Please change items as of an effective date."],
  CONTRACT_EMPTY: ["Bitte erfassen Sie zuerst eine Position oder ein Vertragskonto.", "Please add an item or a contract account first."],
  CONTRACT_CORRECTED: ["Für diese Periode gibt es eine Nachberechnung. Bitte nehmen Sie zuerst diese zurück.", "There is a correction for this period. Please withdraw it first."],
  PAUSE_OVERLAP: ["In diesem Zeitraum ist der Vertrag bereits pausiert.", "The contract is already paused in this period."],
  NOTICE_PERIOD: ["Das Enddatum liegt vor dem nächstmöglichen Vertragsende.", "The end date is before the earliest possible end of the contract."],
  NOT_A_SUPPLIER: ["Der Geschäftspartner ist kein Lieferant.", "The business partner is not a supplier."],
  NOT_A_CUSTOMER: ["Der Geschäftspartner ist kein Kunde.", "The business partner is not a customer."],
  ACCOUNT_UNIT: ["Bitte wählen Sie ein Geldkonto.", "Please choose a money account."],
  PROJECT_CYCLE: ["Diese Abhängigkeit würde einen Kreis bilden. Bitte wählen Sie andere Vorgänge.", "This dependency would create a cycle. Please choose other items."],
  PROJECT_STRUCTURE: ["Das passt nicht in den Strukturplan: Phasen enthalten Arbeitspakete, Aufgaben und Meilensteine; nur Aufgaben und Meilensteine haben Abhängigkeiten.", "This does not fit the work breakdown: phases contain packages, tasks and milestones; only tasks and milestones have dependencies."],
  PROJECT_TIME: ["Auf dieses Projekt oder diesen Vorgang lässt sich keine Zeit buchen.", "Time cannot be booked on this project or item."],
  PROJECT_CLOSED: ["Das Projekt ist abgeschlossen oder der Eintrag bereits entschieden.", "The project is closed or the entry has already been decided."],
  PROJECT_OPEN_WORK: ["Es sind noch Aufgaben, Meilensteine oder laufende Zeiten offen.", "Tasks, milestones or running timers are still open."],
  PROJECT_NOT_ACCEPTED: ["Die Abnahme durch den Kunden fehlt noch.", "The customer's acceptance is still missing."],
  PROJECT_MILESTONE_OPEN: ["Der Meilenstein ist noch nicht erreicht.", "The milestone has not been reached yet."],
  PROJECT_ORDER_MISSING: ["Zum Angebot gibt es noch keinen offenen Kundenauftrag. Bitte legen Sie zuerst den Auftrag an.", "There is no open sales order for this quote yet. Please create the order first."],
  PROJECT_TIME_ITEM: ["Bitte wählen Sie die Auftragsposition in Stunden, gegen die der Aufwand zählt.", "Please choose the hourly order item the effort counts against."],
  CTL_PLAN_FINAL: ["Diese Planfassung ist freigegeben und bleibt unverändert. Bitte legen Sie eine neue Fassung an.", "This plan revision has been released and stays unchanged. Please create a new revision."],
  CTL_CENTER_CYCLE: ["Eine Kostenstelle kann nicht sich selbst oder einer eigenen Unterstelle unterstellt sein.", "A cost centre cannot report to itself or to one of its own sub-centres."],
  CTL_ALLOC_FINAL: ["Dieser Umlagelauf ist festgeschrieben oder bereits storniert. Bitte stornieren Sie ihn und legen Sie den Monat neu um.", "This allocation run is final or already reversed. Please reverse it and allocate the month again."],
  CTL_ALLOC_MONTH: ["Umlagen lassen sich erst nach Ablauf des Monats festschreiben.", "Allocations can only be posted once the month has ended."],
  CTL_ALLOC_POSTED: ["Für diesen Monat ist bereits ein Lauf festgeschrieben. Bitte stornieren Sie ihn zuerst.", "A run has already been posted for this month. Please reverse it first."],
  CTL_ALLOC_EMPTY: ["In diesem Monat gibt es nichts umzulegen. Bitte prüfen Sie Zyklen und Kosten.", "There is nothing to allocate in this month. Please check cycles and costs."],
  CTL_ALLOC_CENTER: ["Eine beteiligte Kostenstelle ist in diesem Monat nicht aktiv oder nicht gültig.", "A cost centre involved is not active or not valid in this month."],
  CTL_ALLOC_CHANGED: ["Kosten oder Zyklen haben sich seit der Vorschau geändert. Bitte prüfen Sie die neue Vorschau.", "Costs or cycles have changed since the preview. Please check the new preview."],
  CTL_ALLOC_USED: ["Der Eintrag wird bereits verwendet und kann nicht gelöscht werden. Einen Zyklus können Sie stattdessen beenden.", "The entry is already in use and cannot be deleted. You can end a cycle instead."],
  CTL_ALLOC_PERCENT: ["Feste Prozente müssen zusammen genau 100 ergeben.", "Fixed percentages must add up to exactly 100."],
  CTL_RECIPIENT: ["Mindestens eine Person darf diesen Bericht nicht sehen. Bitte Empfänger oder Rechte prüfen.", "At least one person may not see this report. Please check recipients or permissions."],
  CTL_SCHEDULE_SHARED: ["Der Bericht geht regelmäßig an andere Personen und muss deshalb geteilt bleiben.", "The report is sent to other people on a schedule and therefore has to stay shared."],
  PROJECT_BILLED: ["Dafür ist bereits eine Rate übergeben. Bitte nehmen Sie zuerst die Übergabe zurück.", "An instalment has already been handed over for this. Please withdraw it first."],
  ALREADY_INVOICED: ["Die Leistung steht bereits auf einer Rechnung. Bitte korrigieren Sie zuerst die Rechnung.", "The service is already on an invoice. Please correct the invoice first."],
  REVERSE_AT_SOURCE: ["Diese Buchung nimmt ihr Ursprung zurück: Zeitfreigabe, Reservierung, Abrechnungszeile oder Zahlung.", "This entry is reversed at its source: time approval, reservation, billing line or payment."],
  PRICE_MISSING: ["Es ist noch kein Preis hinterlegt. Bitte Preis pflegen und neu berechnen.", "No price is maintained yet. Please add a price and recalculate."],
  OVERAGE_PRICE_MISSING: ["Am Konto fehlt der Stundenpreis für Mehrverbrauch.", "The account has no hourly price for overuse."],
  CONSUMER_REVIEW: ["Verbrauchervertrag: Bitte prüfen und bestätigen Sie die Hinweise.", "Consumer contract: please review and confirm the notes."],
  CONSUMER_BUTTON: ["§ 312k BGB: Bei online abschließbaren Verträgen ist eine Kündigungsschaltfläche nötig.", "Section 312k BGB: contracts that can be concluded online require a cancellation button."],
  CONSUMER_TERM: ["Die Erstlaufzeit übersteigt zwei Jahre (§ 309 Nr. 9 BGB).", "The initial term exceeds two years (section 309 no. 9 BGB)."],
  CONSUMER_RENEWAL: ["Eine feste Verlängerung wird nicht angewandt; der Vertrag läuft unbefristet mit höchstens einem Monat Frist weiter (§ 309 Nr. 9 BGB).", "A fixed renewal is not applied; the contract continues indefinitely with at most one month's notice (section 309 no. 9 BGB)."],
  CONSUMER_NOTICE: ["Die Kündigungsfrist übersteigt einen Monat; angewandt wird ein Monat (§ 309 Nr. 9 BGB).", "The notice period exceeds one month; one month is applied (section 309 no. 9 BGB)."],
  // Abläufe, Genehmigungsketten, eigene Felder, KI-Hilfe
  APPROVAL_REQUIRED: ["Für diesen Beleg gilt eine Genehmigungskette. Bitte zuerst die Genehmigung einholen.", "An approval chain applies to this document. Please obtain the approval first."],
  APPROVAL_NOT_ENTITLED: ["Sie dürfen hier nicht entscheiden: Es ist nicht Ihre Stufe, Sie haben angefordert oder bereits entschieden.", "You cannot decide here: this is not your stage, you made the request or have already decided."],
  APPROVAL_NO_APPROVER: ["Für mindestens eine Stufe gibt es keine berechtigte Person. Bitte die Genehmigungskette prüfen.", "At least one stage has no eligible person. Please check the approval chain."],
  APPROVAL_CHANGED: ["Beleg oder Anfrage haben sich geändert. Bitte neu laden und gegebenenfalls neu anfordern.", "The document or request has changed. Please reload and request again if needed."],
  APPROVAL_NOT_NEEDED: ["Für diesen Beleg ist keine Genehmigung nötig oder sie liegt bereits vor.", "This document needs no approval or has already been approved."],
  CUSTOM_FIELD_FIXED: ["Datensatzart, Schlüssel und Typ eines Feldes stehen fest. Bitte ein neues Feld anlegen.", "Record type, key and type of a field are fixed. Please create a new field."],
  CUSTOM_OPTION_USED: ["Eine entfernte Auswahl wird an Datensätzen noch verwendet.", "A removed option is still used in records."],
  WORKFLOW_INACTIVE: ["Der Ablauf ist nicht veröffentlicht oder ausgeschaltet.", "The workflow is not published or switched off."],
  WORKFLOW_NOT_MATCHING: ["Die Bedingung des Ablaufs trifft auf diesen Datensatz nicht zu.", "The workflow condition does not match this record."],
  OUTBOUND_URL: ["Bitte eine öffentliche https-Adresse ohne Zugangsdaten angeben.", "Please enter a public https address without credentials."],
  OUTBOUND_FAILED: ["Die Gegenstelle war nicht erreichbar oder hat abgelehnt.", "The remote service was unreachable or refused the request."],
  NUMBER_RANGE_LOWER: ["Die nächste Nummer darf nur steigen und muss im Bereich bleiben.", "The next number can only increase and must stay within the range."],
  NUMBER_RANGE_LOCKED: ["Dieser Nummernkreis gehört zum Rechnungswesen und ist hier nicht änderbar.", "This number range belongs to accounting and cannot be changed here."],
  AI_OFF: ["Die KI-Hilfe ist nicht eingeschaltet.", "The AI assistant is not switched on."],
  AI_CONSENT: ["Bitte bestätigen Sie den Datenschutzhinweis.", "Please confirm the privacy notice."],
  AI_KEY_MISSING: ["Es ist kein Schlüssel hinterlegt.", "No key is configured."],
  AI_QUOTA: ["Das monatliche Kontingent ist aufgebraucht.", "The monthly quota has been used up."],
  AI_PREVIEW_CHANGED: ["Das Ticket hat sich seit der Vorschau geändert. Bitte die Vorschau neu prüfen.", "The ticket has changed since the preview. Please check the preview again."],
  AI_FAILED: ["Der KI-Dienst hat keine verwertbare Antwort geliefert.", "The AI service did not return a usable answer."],
  AI_NO_ARTICLES: ["In der Wissensdatenbank wurde nichts Passendes gefunden. Es wurde nichts gesendet.", "Nothing suitable was found in the knowledge base. Nothing was sent."],
  WF_FIELD_UNKNOWN: ["Dieses Feld gibt es nicht mehr.", "This field no longer exists."],
  WF_CONDITION_EMPTY: ["Eine Bedingungsgruppe ist leer.", "A condition group is empty."],
  WF_VALUE_MISSING: ["Der Vergleichswert fehlt.", "The comparison value is missing."],
  WF_SCHEDULE_CONDITION: ["Ein Zeitplan braucht eine Bedingung, sonst träfe er jeden Datensatz.", "A schedule needs a condition, otherwise it would match every record."],
  WF_NEVER: ["Die Bedingungen widersprechen sich; der Ablauf würde nie starten.", "The conditions contradict each other; the workflow would never start."],
  WF_NO_STEPS: ["Der Ablauf hat noch keinen Schritt.", "The workflow has no step yet."],
  WF_TOO_DEEP: ["Verzweigungen sind zu tief verschachtelt.", "Branches are nested too deeply."],
  WF_TOO_MANY: ["Der Ablauf ist zu umfangreich.", "The workflow is too large."],
  WF_UNREACHABLE: ["Dieser Schritt wird nie erreicht.", "This step is never reached."],
  WF_ACTION_OBJECT: ["Diese Aktion gibt es für die gewählte Datensatzart nicht.", "This action is not available for the chosen record type."],
  WF_BRANCH_EMPTY: ["Beide Zweige sind leer.", "Both branches are empty."],
  WF_DEAD_THEN: ["Der Ja-Zweig kann nie eintreten.", "The yes branch can never happen."],
  WF_DEAD_ELSE: ["Der Nein-Zweig kann nie eintreten.", "The no branch can never happen."],
  WF_APPROVAL_NO_EFFECT: ["Beide Ergebnisse führen zum selben Weg.", "Both results lead to the same path."],
  WF_NO_RECIPIENT: ["Es fehlt ein gültiger Empfänger.", "A valid recipient is missing."],
  WF_RECIPIENT_MAY_BE_EMPTY: ["Ist niemand zuständig, schlägt der Schritt fehl. Bitte zusätzlich eine Person oder Rolle angeben.", "The step fails if nobody is assigned. Please also add a person or role."],
  WF_NOTHING_TO_DO: ["Bitte mindestens eine Änderung angeben.", "Please enter at least one change."],
  WF_INTERNAL_FIELD: ["Interne Felder dürfen nicht an Kunden gehen.", "Internal fields must not be sent to customers."],
  WF_CUSTOMER_TICKET: ["E-Mails an Kunden sind nur bei Tickets möglich.", "Emails to customers are only possible for tickets."],
  WF_REFERENCE: ["Der Eintrag ist nicht mehr vorhanden oder nicht aktiv.", "The entry no longer exists or is not active."],
  WF_PERMISSION: ["Dafür fehlt Ihnen das Recht. Ein Ablauf darf nur, was Sie selbst dürfen.", "You lack the permission. A workflow may only do what you may do yourself."],
  WF_MAIL_OFF: ["Der echte E-Mail-Versand ist nicht eingeschaltet; E-Mails werden nicht zugestellt.", "Live email delivery is not switched on; emails will not be delivered."],
  // Geräteabgleich
  SYNC_FAILED: ["Die Quelle ist nicht erreichbar oder antwortet mit einem Fehler. Bitte Adresse prüfen und später erneut versuchen.", "The source cannot be reached or answers with an error. Please check the address and try again later."],
  SYNC_AUTH: ["Die Quelle hat die Anmeldung abgelehnt. Bitte Zugangsdaten und Berechtigungen prüfen.", "The source rejected the sign-in. Please check credentials and permissions."],
  SYNC_FORMAT: ["Die Antwort enthält keine Geräteliste an der angegebenen Stelle.", "The response contains no device list at the given place."],
  SYNC_TOO_MANY: ["Die Quelle liefert mehr als 5000 Geräte. Bitte die Abfrage eingrenzen.", "The source returns more than 5000 devices. Please narrow the query."],
  SYNC_STALE: ["Inventar oder Vorschau haben sich inzwischen geändert. Bitte neu abrufen.", "The inventory or the preview has changed in the meantime. Please fetch again."],
  // Werkstatt und Wartung
  REPAIR_SETTLED: ["Die Reparatur ist abgeschlossen. Öffnen Sie sie zuerst wieder.", "The repair is completed. Reopen it first."],
  CALL_TAKEN: ["Den Anruf hat schon jemand anderes übernommen.", "Someone else has already taken this call."],
  DIAL_NOT_CONFIGURED: ["Für Sie ist keine Durchwahl zum Wählen eingerichtet.", "No extension is set up for you to dial from."],
  DIAL_FAILED: ["Die Telefonanlage hat den Anruf nicht gestartet. Bitte am Telefon wählen.", "The phone system did not start the call. Please dial on your phone."],
  DIAL_NUMBER_MISSING: ["Der Platzhalter {number} fehlt in Adresse oder Rumpf.", "The placeholder {number} is missing in the address or body."],
  INVALID_JSON: ["Das ist kein gültiges JSON.", "This is not valid JSON."],
  FOLLOW_UP_CLOSED: ["Der Rückruf ist bereits erledigt.", "The follow-up is already closed."],
  FOLLOW_UP_CALL_ONLY: ["Nur bei Rückrufen gibt es weitere Versuche.", "Only callbacks have further attempts."],
  CUSTOMER_KNOWN: ["Es gibt bereits einen Kunden mit dieser E-Mail-Adresse oder Telefonnummer. Bitte wählen Sie ihn aus oder bestätigen Sie, dass es eine andere Person ist.", "A customer with this email address or phone number already exists. Please select them or confirm that this is someone else."],
  CONTACT_REQUIRED: ["Bitte geben Sie eine Telefonnummer oder E-Mail-Adresse an.", "Please enter a phone number or email address."],
  REPAIR_ACTIVE: ["Für dieses Gerät läuft bereits eine Reparatur.", "A repair for this device is already in progress."],
  REPAIR_NO_RECIPIENT: ["Zu diesem Kunden ist keine E-Mail-Adresse hinterlegt.", "No email address is stored for this customer."],
  REPAIR_MAIL_OFF: ["Der E-Mail-Versand ist ausgeschaltet. Es wurde keine Erinnerung verschickt.", "Email delivery is switched off. No reminder was sent."],
  REPAIR_NOT_AUTHORISED: ["Der Voranschlag ist noch nicht angenommen. Bitte die Entscheidung des Kunden abwarten oder ein Freigabelimit eintragen.", "The estimate has not been accepted yet. Wait for the customer’s decision or enter an approved limit."],
  REPAIR_BUDGET: ["Die Kosten liegen über dem freigegebenen Betrag. Bitte senden Sie einen neuen Voranschlag.", "The cost exceeds the approved amount. Please send a new estimate."],
  REPAIR_ESTIMATE_MISSING: ["Es gibt keinen offenen Voranschlag.", "There is no pending estimate."],
  REPAIR_ESTIMATE_EMPTY: ["Der Voranschlag enthält keine Positionen.", "The estimate has no items."],
  APPROVAL_DECIDED: ["Über diese Freigabe ist schon entschieden.", "This approval has already been decided."],
  EXTERNAL_IS_CUSTOMER: ["Diese Adresse gehört zum Kunden. Bitte antworten Sie ihm im Ticket.", "This address belongs to the customer. Please reply to them in the ticket."],
  CONTACT_NO_EMAIL: ["Zu dieser Person ist keine E-Mail-Adresse hinterlegt.", "This person has no email address."],
  ESTIMATE_PART_TWICE: ["Dieses Teil steht schon in einer anderen Position. Bitte dort die Menge erhöhen.", "This part is already in another line. Please increase the quantity there."],
  ESTIMATE_FREE_PRICE: ["Freie Positionen stehen bei Garantie, Vertrag und Kulanz immer mit Preis 0.", "Free lines under warranty, contract and goodwill always carry a price of 0."],
  ESTIMATE_PRODUCT_REQUIRED: ["Bitte wählen Sie einen angelegten Artikel aus der Liste. Freier Text ist hier nicht möglich.", "Please choose an existing item from the list. Free text is not possible here."],
  ESTIMATE_PRODUCT_INACTIVE: ["Dieser Artikel ist nicht mehr aktiv. Bitte wählen Sie einen anderen.", "This item is no longer active. Please choose another one."],
  REPAIR_LABOR_PRODUCT: ["Bitte wählen Sie eine aktive Dienstleistung, die nach Stunden abgerechnet wird.", "Please choose an active service that is billed by the hour."],
  REPAIR_MATERIAL_OPEN: ["Teile sind noch offen: Bitte je Teil „Verwendet“ oder „Nicht verwendet“ angeben.", "Parts are still open: please mark each part as used or not used."],
  REPAIR_MATERIAL_ISSUED: ["Entnommenes Material muss zuerst zurückgegeben werden.", "Issued material must be returned first."],
  REPAIR_CHECKS_OPEN: ["Pflichtprüfungen sind noch offen.", "Mandatory checks are still open."],
  REPAIR_CHECKS_FAILED: ["Mindestens eine Pflichtprüfung ist nicht bestanden.", "At least one mandatory check failed."],
  REPAIR_RMA_OPEN: ["Eine Herstellerabwicklung ist noch offen.", "A manufacturer return is still open."],
  REPAIR_LOAN_OPEN: ["Ein Leihgerät ist noch nicht zurück.", "A loan device has not been returned."],
  REPAIR_OLD_PART_OPEN: ["Der Verbleib eines Altteils ist noch offen.", "The whereabouts of an old part are still open."],
  REPAIR_ERASURE_OPEN: ["Eine Datenlöschung oder Entsorgung ist noch offen.", "A data erasure or disposal is still open."],
  REPAIR_OUTCOME_REQUIRED: ["Ohne Reparatur ist ein Ergebnis nötig, z. B. kein Fehler gefunden.", "Without a repair an outcome is required, e.g. no fault found."],
  REPAIR_TIME_BILLED: ["Diese Zeit wird bereits gesondert berechnet.", "This time is already billed separately."],
  ESTIMATE_NOT_OVER: ["Der Aufwand liegt nicht über dem angenommenen Betrag. Es gibt nichts festzuhalten.", "The effort does not exceed the accepted amount. There is nothing to record."],
  ESTIMATE_FINAL: ["Diese Fassung des Voranschlags ist entschieden oder ersetzt.", "This version of the estimate is decided or superseded."],
  ESTIMATE_EXPIRED: ["Der Voranschlag ist abgelaufen.", "The estimate has expired."],
  ESTIMATE_OUTDATED: ["Der Voranschlag wurde geändert. Bitte laden Sie die Seite neu.", "The estimate has changed. Please reload the page."],
  CI_STATUS_COMMAND: ["Dieser Zustand verlangt eine Begründung. Bitte verwenden Sie „Zustand ändern“.", "This state requires a reason. Please use “Change state”."],
  CI_VALUE_OWN: ["Unser eigener Einkaufspreis kann nicht für den Kunden freigegeben werden.", "Our own purchase price cannot be released to the customer."],
  CI_HELD: ["Das Gerät ist bereits an eine andere Person ausgegeben. Nehmen Sie es zuerst zurück.", "The device is already issued to someone else. Take it back first."],
  CI_NOT_HELD: ["Das Gerät ist dieser Person nicht mehr zugeordnet. Bitte laden Sie die Seite neu.", "The device is no longer assigned to this person. Please reload the page."],
  CI_COUNT_CLOSED: ["Die Inventur ist abgeschlossen und kann nicht mehr geändert werden.", "The stocktake is closed and can no longer be changed."],
  CI_COUNT_OPEN: ["Es sind noch nicht alle Geräte erfasst.", "Not all devices have been recorded yet."],
  CI_COUNT_EXISTS: ["Für diesen Kunden und Standort läuft bereits eine Inventur.", "A stocktake is already running for this customer and site."],
  CI_COUNT_CHANGED: ["Das Gerät wurde seit Beginn der Inventur geändert. Übernehmen Sie diese Abweichung nicht oder prüfen Sie sie am Gerät.", "The device has changed since the stocktake began. Do not apply this deviation or check it on the device."],
  ERASURE_NOT_APPROVED: ["Datenlöschung und Entsorgung brauchen vorher eine protokollierte Freigabe.", "Data erasure and disposal require a recorded approval first."],
  MEASUREMENT_OUT_OF_RANGE: ["Ein Messwert liegt außerhalb der Grenzen. Wählen Sie ein Ergebnis mit Mängeln.", "A measurement is out of range. Choose a result with defects."],
  METER_BACKWARDS: ["Der Zählerstand liegt unter dem letzten Stand. Bei einem Zählertausch geben Sie den Grund an.", "The meter reading is below the last one. State the reason if the meter was replaced."],
  PLAN_DAY_INVALID: ["Der neue Termin muss nach heute und vor der nächsten Fälligkeit liegen.", "The new date must be after today and before the next due date."],
  SECRET_IN_TEXT: ["Der Text enthält offenbar ein Kennwort oder eine PIN. Hinterlegen Sie es im Passwort-Tresor und hier nur den Verweis.", "The text appears to contain a password or PIN. Store it in the password vault and only keep the reference here."],
  // Dokumente und Datenschutz
  DOC_IMMUTABLE: ["Dieser Nachweis lässt sich nicht mehr ändern.", "This record can no longer be changed."],
  DOC_RETENTION: ["Das Löschen ist gesperrt: Die Aufbewahrungsfrist läuft noch, oder es fehlt ein freigegebener Löschlauf.", "Deletion is locked: the retention period is still running or there is no approved deletion run."],
  DOC_RULE_SOURCE: ["Eine kürzere Frist braucht eine Fundstelle und eine Begründung.", "A shorter period needs a source and a reason."],
  DOC_HOLD: ["Das Löschen ist gesperrt: Für diese Unterlagen gilt eine Löschsperre.", "Deletion is locked: a hold applies to these records."],
  DOC_SECOND_PERSON: ["Diese Freigabe muss eine zweite berechtigte Person erteilen. Gibt es keine, ist eine Begründung nötig.", "A second authorised person must give this approval. If there is none, a reason is required."],
  DOC_LINK_INVALID: ["Dokument und Vorgang gehören nicht zum selben Kunden, oder der Kunde lässt sich nicht mehr ändern.", "The document and the object do not belong to the same customer, or the customer can no longer be changed."],
  DOC_CASE_CLOSED: ["Der Vorgang ist abgeschlossen.", "The case is closed."],
  DOC_IDENTITY: ["Bitte dokumentieren Sie zuerst die Prüfung der Identität und ordnen Sie die Person zu.", "Please document the identity check and assign the person first."],
  RETENTION_PREVIEW: ["Inzwischen würde mehr gelöscht als in der Vorschau gezeigt. Bitte rufen Sie die Vorschau erneut auf.", "More would now be deleted than the preview showed. Please open the preview again."],
  DOC_NOTHING_DUE: ["Es gibt derzeit nichts zu löschen.", "There is nothing to delete at the moment."],
  DOC_EXPORT_GONE: ["Der Export ist nicht mehr oder noch nicht abrufbar.", "The export is no longer or not yet available."],
  DOC_INCIDENT_OPEN: ["Abschließen erst, wenn Risiko, Meldung und Benachrichtigung entschieden und ausgeführt sind.", "Close only after risk, report and notification have been decided and carried out."],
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
  const e = error as { code?: string; statusCode?: number; validation?: unknown; message?: string; line?: number };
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
    case "NX141": return new AppError(409, "ITSM_CLOSED");
    case "NX142": return new AppError(409, "CHANGE_PLAN_FIXED");
    case "NX143": return new AppError(409, "TICKET_HIERARCHY");
    case "NX144": return new AppError(409, "CHANGE_TEMPLATE_FIXED");
    case "NX191": return new AppError(409, "APPROVAL_REQUIRED");
    case "NX192": return new AppError(403, "APPROVAL_NOT_ENTITLED");
    case "NX193": return new AppError(409, "APPROVAL_NO_APPROVER");
    case "NX194": return new AppError(409, "CUSTOM_FIELD_FIXED");
    case "NX195": return new AppError(409, "APPROVAL_CHANGED");
    case "NX002": return new AppError(409, "APPOINTMENT_CONFLICT");
    case "NX003": return new AppError(409, "TIME_OVERLAP");
    case "NX004": return new AppError(409, "TIME_IMMUTABLE");
    // Trigger aus 0010_sales.sql
    case "NX181": return new AppError(409, "PROJECT_CYCLE");
    // Trigger aus 0021_controlling.sql
    // Trigger aus 0025_search_merge.sql
    case "NX221": return new AppError(409, "PARTNER_MERGED");
    case "NX211": return new AppError(409, "CTL_PLAN_FINAL");
    case "NX212": return new AppError(409, "CTL_CENTER_CYCLE");
    case "NX213": return new AppError(409, "CTL_ALLOC_FINAL");
    case "NX182": return new AppError(409, "PROJECT_STRUCTURE");
    case "NX183": return new AppError(409, "PROJECT_TIME");
    case "NX184": return new AppError(409, "PROJECT_CLOSED");
    case "NX101": return new AppError(409, "SALES_LOCKED");
    case "NX102": return new AppError(409, "SALES_QUANTITY");
    case "NX103": return new AppError(409, "TRANSITION_INVALID");
    case "NX104": return new AppError(409, "SALES_STOCKED");
    case "NX105": return new AppError(409, "BUNDLE_INVALID");
    // Trigger aus 0013_contracts.sql
    case "NX131": return new AppError(409, "ACCOUNT_OVERDRAWN");
    case "NX132": return new AppError(409, "ALLOCATION_MISMATCH");
    case "NX133": return new AppError(409, "CONTRACT_FINAL");
    case "NX134": return new AppError(409, "PAUSE_OVERLAP");
    // Trigger aus 0012_finance.sql
    case "NX120": return new AppError(409, "INVOICE_ISSUED");
    case "NX121": return new AppError(409, "TAX_PERIOD_MISSING");
    case "NX122": return new AppError(403, "OWNER_REQUIRED");
    case "NX123": return new AppError(409, "ALLOCATION_INVALID");
    case "NX124": return new AppError(409, "JOURNAL_UNBALANCED");
    case "NX125": return new AppError(409, "PERIOD_CLOSED");
    case "NX127": return new AppError(409, "ASSET_DISPOSED");
    case "NX128": return new AppError(409, "ASSET_DEPRECIATED");
    // Trigger aus 0053_working_time.sql
    case "NX531": return new AppError(409, "WORKTIME_CLOSED");
    case "NX532": return new AppError(409, "WORKTIME_STATE");
    case "NX533": return new AppError(409, "WORKTIME_OVERLAP");
    case "NX534": return new AppError(409, "WORKTIME_FORGOTTEN");
    case "NX535": return new AppError(409, "WORKTIME_EARLIER_OPEN");
    case "NX536": return new AppError(409, "WORKTIME_LATER_CLOSED");
    case "NX537": return new AppError(409, "WORKTIME_OPENING_FIXED");
    case "NX538": return new AppError(409, "WORKTIME_LEFT_CLOSED");
    case "NX539": return new AppError(409, "ABSENCE_OVERLAP");
    case "NX152": return new AppError(409, "IMPORT_IN_USE");
    // Trigger aus 0100_cash_register.sql
    case "NX153": return new AppError(409, "CASH_FINAL");
    case "NX154": return new AppError(409, "CASH_RECEIPT_OPEN");
    case "NX155": return new AppError(409, "CASH_SHIFT_CLOSED");
    case "NX156": return new AppError(409, "CASH_UNBALANCED");
    // Trigger aus 0126_shop_counter.sql
    case "NX157": return new AppError(409, "CASH_VOUCHER_EMPTY");
    case "NX158": return new AppError(409, "CASH_SLIP_SETTLED");
    case "NX126": return new AppError(409, "DOCUMENT_IN_USE");
    // Trigger aus 0011_supply.sql
    case "NX111": return new AppError(409, "STOCK_INSUFFICIENT");
    case "NX112": return new AppError(409, "SERIAL_ELSEWHERE");
    case "NX113": return new AppError(409, "SERIAL_IN_STOCK");
    case "NX114": return new AppError(409, "DOCUMENT_FINAL");
    case "NX115": return new AppError(422, "SERIAL_REQUIRED");
    case "NX116": return new AppError(409, "PRODUCT_HAS_STOCK");
    // Trigger aus 0017_repair.sql
    case "NX171": return new AppError(409, "REPAIR_SETTLED");
    case "NX172": return new AppError(409, "ESTIMATE_FINAL");
    case "NX173": return new AppError(409, "ERASURE_NOT_APPROVED");
    case "NX174": return new AppError(409, "METER_BACKWARDS");
    // Trigger aus 0026_inventory.sql
    case "NX261": return new AppError(409, "CI_COUNT_CLOSED");
    // Trigger aus 0020_documents.sql
    case "NX201": return new AppError(409, "DOC_IMMUTABLE");
    case "NX202": return new AppError(409, "DOC_RETENTION");
    case "NX203": return new AppError(409, "DOC_HOLD");
    case "NX204": return new AppError(403, "DOC_SECOND_PERSON");
    case "NX205": return new AppError(409, "DOC_LINK_INVALID");
    case "NX206": return new AppError(409, "DOC_CASE_CLOSED");
    case "40P01": return new AppError(409, "BUSY");
    case "42501": return new AppError(403, "FORBIDDEN");
  }
  // Leser aus der Domäne (Kontoauszug, XML, CSV) melden fachliche Codes, teils mit Zeile
  if (e.code && /^(BANK|XML|EINVOICE|CSV)_/.test(e.code) && MESSAGES[e.code]) return new AppError(422, e.code, e.line ? { hint: `Zeile ${e.line}` } : {});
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
