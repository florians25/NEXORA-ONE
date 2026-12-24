# Modul Kommunikation

E-Mail, Benachrichtigungen, Anhänge und Hintergrundaufgaben. Code: `apps/api/src/modules/communication/`, Regeln ohne Datenbank: `packages/domain/src/communication.ts`, Migrationen `0005_communication.sql` und `0031_mailbox.sql`.

## Umfang

| Bereich | Was es tut |
| --- | --- |
| Aufgaben | Warteschlange in PostgreSQL, läuft im API-Prozess (`WORKER=off` schaltet ab). Wiederholung nach 30 s bis 6 h, danach Fehlerablage mit „Erneut versuchen" und „Verwerfen". |
| Benachrichtigungen | Glocke mit Zähler (Abfrage alle 30 s, nur bei sichtbarem Fenster, verlängert die Sitzung nicht), Seite mit Filter, Einstellung je Ereignis für App und E-Mail. |
| Postausgang | SMTP mit vier Versandarten: aus (Vorgabe), nur aufzeichnen, alles umleiten, echt. Freigabeliste für Domains, Vorlagen in Deutsch und Englisch mit Vorschau. |
| Eskalation | Stufen vor und nach `sla_clock.due_at`; je Stufe und Uhr genau eine Meldung. |
| Posteingang | IMAP-Abruf, Zuordnung zu Tickets, Prüfablage für alles Zweifelhafte. |
| Postfach verbinden | Anmeldung an Microsoft 365 oder Google mit OAuth 2 statt Benutzer und Kennwort, siehe unten. |
| Rückläufer | Unzustellbarkeitsnachrichten im Posteingang werden der gesendeten Nachricht zugeordnet, siehe unten. |
| Anhänge | Am Ticket oder an einer Nachricht, intern oder öffentlich, lokal oder S3-kompatibel, optional mit clamd. |

## Datenmodell

`job` · `mail_settings` (eine Zeile je Mandant) · `mail_oauth` (eigene Anwendung beim Anbieter) · `mail_oauth_token` (Verbindung und verschlüsselte Token) · `mail_cursor` (Lesestand) · `mail_template` (nur Abweichungen vom Standard) · `mail_outbound` (mit Rückläufer) · `mail_undeliverable` (unzustellbare Adressen) · `mail_inbound` · `notification` · `notification_preference` · `escalation_step` · `escalation_event` · `attachment`.

Trigger an `task`, `task_message` und `attachment` legen Aufgaben in derselben Transaktion an. Eine zurückgerollte Änderung erzeugt daher keine Nachricht.

## Rechte

| Aktion | Recht |
| --- | --- |
| Einstellungen, Postfach verbinden, Vorlagen, Eskalation, ausgehende E-Mails, Aufgaben | `tenant.write` |
| Prüfablage | `ticket.write`; Ansprechpartner anlegen zusätzlich `partner.write` |
| Anhang lesen / hochladen / löschen | `ticket.read` / `ticket.create` / `ticket.write` |
| Rückläufer am Ticket | `ticket.internal` |
| Unzustellbare Adressen sehen / Kennzeichnung aufheben | `partner.read` / `partner.write`, nur intern |
| Benachrichtigungen | jeder für sich; die Datenbank gibt nur eigene Zeilen heraus |

## Postfach mit OAuth 2

Die Firma registriert eine eigene Anwendung beim Anbieter und trägt Client-Kennung, Client-Geheimnis und Postfach unter „Postfach verbinden" ein. Danach meldet sie sich beim Anbieter an, testet die Verbindung und wählt in Postausgang und Posteingang die Anmeldung „Microsoft 365 oder Google (OAuth 2)". Code: `communication/oauth.ts`.

- **Ablauf:** Autorisierungscode mit PKCE (S256). Der Rückweg gilt nur einmal, für kurze Zeit und nur in dem Browser, der ihn begonnen hat. Eingeleitet werden kann er nur nach erneuter Bestätigung.
- **Geheimnisse:** Client-Geheimnis, Zugriffs- und Aktualisierungstoken sind wie das Kennwort verschlüsselt und an Mandant und Zweck gebunden. Keine Schnittstelle gibt sie heraus, Protokoll und Audit enthalten sie nicht.
- **Erneuerung:** Eine Zeilensperre sorgt dafür, dass gleichzeitige Aufgaben das Token nur einmal erneuern. Liefert der Anbieter ein neues Aktualisierungstoken, ersetzt es das alte.
- **Zustände:** nicht verbunden · Zugriff erteilt, noch nicht vollständig geprüft · verbunden und geprüft · neu anmelden nötig · ruht (kopierte Datenbank). „Verbunden" steht erst da, wenn der Verbindungstest an SMTP und IMAP gelungen ist. Nimmt der Anbieter das Token nicht mehr an, warten Versand und Empfang, und alle mit `tenant.write` bekommen einen Hinweis.
- **Trennen** löscht die Token. Bei Google wird zusätzlich widerrufen; bei Microsoft muss die Firma die Zustimmung im eigenen Verzeichnis entfernen.
- **Netz:** Alle Aufrufe laufen über `outbound.ts`; Server und Anschlüsse stehen fest und sind nicht einstellbar.

| | Microsoft 365 | Google |
| --- | --- | --- |
| Anmeldung | `login.microsoftonline.com/<Verzeichnis>/oauth2/v2.0/authorize` und `/token` [1][2] | `accounts.google.com/o/oauth2/v2/auth`, `oauth2.googleapis.com/token` und `/revoke` [6] |
| Berechtigungen | `https://outlook.office.com/SMTP.Send`, `https://outlook.office.com/IMAP.AccessAsUser.All`, `offline_access` [1] | `https://mail.google.com/`, `access_type=offline`, `prompt=consent` [5][6] |
| SMTP | `smtp.office365.com:587`, STARTTLS [3] | `smtp.gmail.com:587`, STARTTLS [5] |
| IMAP | `outlook.office365.com:993`, TLS [4] | `imap.gmail.com:993`, TLS [5] |
| Zu beachten | Authentifiziertes SMTP kann für Firma oder Postfach abgeschaltet sein [3] | Aktualisierungstoken enden nach 7 Tagen, solange die Anwendung im Status „Test" ist, nach 6 Monaten ohne Nutzung und bei Kennwortänderung [7] |

Quellen, nachgeschlagen im Dezember 2026 über Suchauszüge; die Seiten selbst waren aus der Entwicklungsumgebung nicht abrufbar und sind vor der ersten echten Anbindung im Volltext zu prüfen:

1. https://learn.microsoft.com/en-us/exchange/client-developer/legacy-protocols/how-to-authenticate-an-imap-pop-smtp-application-by-using-oauth
2. https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow
3. https://learn.microsoft.com/en-us/exchange/clients-and-mobile-in-exchange-online/authenticated-client-smtp-submission (der Servername `smtp.office365.com` stammt aus Antworten in Microsoft Q&A)
4. https://support.microsoft.com/en-us/outlook/pop-imap-and-smtp-settings-for-outlook-com
5. https://developers.google.com/workspace/gmail/imap/xoauth2-protocol und https://developers.google.com/workspace/gmail/imap/imap-smtp
6. https://developers.google.com/identity/protocols/oauth2/web-server
7. https://developers.google.com/identity/protocols/oauth2

## Rückläufer

Voraussetzung ist ein eingeschalteter Posteingang, in dem die Meldungen ankommen: Sie gehen an die Absenderadresse. Code: `communication/bounce.ts`.

- **Erkennung:** nur `multipart/report` mit `message/delivery-status` nach RFC 3464. Frei formulierte Meldungen ohne diesen Teil werden wie bisher als automatische Nachricht übergangen.
- **Zuordnung:** Message-ID und Empfänger müssen zu derselben Nachricht passen, die wirklich hinausging. Die Message-ID enthält 96 Bit Zufall. Alles andere löst nichts aus und steht als „Rückläufer ohne passende eigene Nachricht" im Eingang.
- **Folgen:** Kennzeichen im Postausgang, an der Rechnung und als Hinweis am Ticket. Benachrichtigt wird die zuständige Person des Tickets, sonst wer den Versand ausgelöst hat, sonst wer solche Belege versenden darf. Verzögerungen werden nur angezeigt.
- **Unzustellbare Adresse:** nur bei endgültigen Codes, die sagen, dass es die Adresse nicht gibt (RFC 3463: 5.1.1, 5.1.2, 5.1.3, 5.1.6, 5.2.1; RFC 7505: 5.1.10). Ein volles Postfach oder ein Spamfilter kennzeichnet nicht. Im Testmodus zählt der Rückläufer der Umleitungsadresse nicht für den Kunden.
- **Warnung:** Rechnung, Angebot, Nachfassen und Auftragsbestätigung verlangen bei einer gekennzeichneten Adresse eine Bestätigung (`409 MAIL_UNDELIVERABLE`, dann `confirmUndeliverable`). Automatische Nachrichten zu Tickets gehen weiter hinaus; das Ticket zeigt den Hinweis schon vor dem Antworten.
- **Aufheben:** am Ansprechpartner. Eine berichtigte Adresse ist von selbst nicht mehr betroffen.

## Entscheidungen

- **Interne Notizen** erzeugen nur einen Hinweis in der Anwendung, ohne Text. Zusätzlich weist ein Datenbank-Trigger jede Kundenmail ab, die sich auf eine interne Nachricht bezieht.
- **Genau einmal** gilt für alles innerhalb der Datenbank. Der SMTP-Versand ist mindestens einmal: Stürzt der Dienst zwischen Annahme und Vermerk ab, geht die Nachricht erneut hinaus, mit derselben Message-ID.
- **Kennwörter** sind mit `APP_ENCRYPTION_KEY` verschlüsselt, an Mandant und Zweck gebunden und nicht auslesbar. Wer Server oder Benutzer ändert, gibt das Kennwort neu ein; sonst ließe es sich an einen fremden Server schicken.
- **Kopierte Datenbank:** Die Einstellungen gelten nur für die `PUBLIC_URL`, unter der sie gesichert wurden. Eine Testkopie versendet nichts.
- **Mailserver in privaten Netzen**, andere Ports und unverschlüsselte Verbindungen sind gesperrt, solange `MAIL_PRIVATE_HOSTS` nicht `true` ist (Schutz vor Zugriffen auf interne Dienste).
- **Zuordnung eingehender Mails:** signierter Token in Antwortadresse oder Message-ID, dazu muss der Absender zum Kunden des Tickets gehören. Der Betreff ist nur ein Vorschlag in der Prüfablage. Automatische Antworten, Verteiler und eigene Adressen werden übergangen, Dubletten über die Message-ID erkannt.
- **Absender sind fälschbar.** Wer `trusted_authserv` setzt, übernimmt nur Nachrichten mit bestandener DMARC-Prüfung automatisch. Ohne diese Angabe kann jemand mit gefälschter Kundenadresse ein Ticket anlegen; an ein bestehendes Ticket gelangt er nur mit gültigem Token.
- **Erster Abruf** merkt sich nur den Stand; vorhandene Mails werden nicht zu Tickets.
- **Anhänge:** Typ nach Inhalt und Endung, kein HTML oder SVG. Ohne clamd steht „Ungeprüft" an jeder Datei. Mit clamd ist sie erst nach der Prüfung abrufbar. Dateien von Mitarbeitern sind im Dateibereich intern, bis „Für den Kunden sichtbar" gewählt ist.

## Betrieb

- Variablen: `WORKER`, `MAIL_PRIVATE_HOSTS`, `ATTACHMENT_DIR`, `ATTACHMENT_MAX_MB`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `CLAMD_HOST`, `CLAMD_PORT` (siehe `.env.example`).
- `ATTACHMENT_DIR` braucht ein beschreibbares, gesichertes Volume. Datenbank und Dateien gehören in dieselbe Sicherung.
- Der Dienst braucht ausgehende Verbindungen zu SMTP (465, 587) und IMAP (993, 143), mit OAuth 2 zusätzlich HTTPS zum Anbieter.
- Ein vorgeschalteter Proxy muss Uploads bis `ATTACHMENT_MAX_MB` durchlassen.

## Geprüft

SMTP und IMAP gegen lokale Testserver, S3 gegen versitygw, Virenprüfung gegen clamd 1.5.5 mit eigener Testsignatur. Die Prüfung mit S3 läuft nur, wenn `TEST_S3_ENDPOINT`, `TEST_S3_ACCESS_KEY` und `TEST_S3_SECRET_KEY` gesetzt sind; clamd wurde einmalig von Hand geprüft. OAuth 2 mit Ersatzservern für Autorisierung, SMTP und IMAP, Rückläufer mit selbst erzeugten Meldungen (beides `apps/api/test/mailbox.test.ts`).

## Was fehlt

- Kein öffentlicher Mailanbieter wurde angebunden oder getestet, auch Microsoft 365 und Google nicht. Eigene Anwendungen mit Dienstkonto oder Zertifikat statt Geheimnis werden nicht unterstützt.
- Rückläufer ohne maschinenlesbaren Teil werden nicht ausgewertet. Der Mahnlauf warnt nicht vor unzustellbaren Adressen; der Rückläufer erscheint erst danach.
- Eine Kennzeichnung läuft nicht von selbst ab, auch nicht nach einer erfolgreichen Zustellung.
- Keine Frist, nach der Nachrichten in Postausgang und Prüfablage gelöscht werden; das Löschkonzept steht aus.
- Anhänge erscheinen gesammelt im Dateibereich, nicht unter der einzelnen Nachricht.
- Kein Push-Kanal: Neues erscheint nach höchstens 30 Sekunden.
