# Modul Kommunikation

E-Mail, Benachrichtigungen, Anhänge und Hintergrundaufgaben. Code: `apps/api/src/modules/communication/`, Regeln ohne Datenbank: `packages/domain/src/communication.ts`, Migrationen `0005_communication.sql`, `0029_notices.sql` und `0031_mailbox.sql`.

## Umfang

| Bereich | Was es tut |
| --- | --- |
| Aufgaben | Warteschlange in PostgreSQL, läuft im API-Prozess (`WORKER=off` schaltet ab). Wiederholung nach 30 s bis 6 h, danach Fehlerablage mit „Erneut versuchen" und „Verwerfen". |
| Benachrichtigungen | Glocke mit Zähler (Abfrage alle 30 s, nur bei sichtbarem Fenster, verlängert die Sitzung nicht), Seite mit Filter, Einstellung je Ereignis für App und E-Mail. |
| Ereignisse an Kunden | Termin eingeplant, bestätigt, verschoben, abgesagt, Erinnerung davor; Kostenvoranschlag wartet, Gerät abholbereit, Erinnerung an die Abholung, Gerät zurückgegeben. E-Mail nach Vorlage und Hinweis im Portal, je Ereignis unter „Ereignisse" abschaltbar. |
| Statusmeldungen | E-Mail nur an Personen, die sie einschalten; siehe [ITSM](itsm.md). |
| Ereignisse an das Team | Einsatz zugewiesen, geändert, abgesagt; anderer Terminvorschlag des Kunden (an alle, die disponieren); Entscheidung zu Angebot, Voranschlag und Datenlöschung; Aufwand über dem angenommenen Kostenvoranschlag; Fristen im Inventar, bei Lizenzen und Zertifikaten; Freigabe nötig (Artikel, Bestellungen); Artikel zur Wiedervorlage. Glocke und E-Mail nach eigener Einstellung. |
| Postausgang | SMTP mit vier Versandarten: aus (Vorgabe), nur aufzeichnen, alles umleiten, echt. Freigabeliste für Domains, Vorlagen in Deutsch und Englisch mit Vorschau. Auch Leistungsnachweise, Bestellungen und Anfragen an Lieferanten gehen hierüber; ihre Nachweise nimmt die Löschfrist aus. |
| Eskalation | Stufen vor und nach `sla_clock.due_at`; je Stufe und Uhr genau eine Meldung. |
| Posteingang | IMAP-Abruf, Zuordnung zu Tickets, Antworten von Lieferanten zum [Einkaufsbeleg](einkauf-und-lager.md#entscheidungen), Prüfablage für alles Zweifelhafte. |
| E-Rechnungen aus dem Postfach | Auf Wunsch gehen lesbare E-Rechnungen von Lieferanten direkt in den E-Rechnungseingang statt in die Prüfablage, siehe unten. |
| Postfach verbinden | Anmeldung an Microsoft 365 oder Google mit OAuth 2 statt Benutzer und Kennwort, siehe unten. |
| Rückläufer | Unzustellbarkeitsnachrichten im Posteingang werden der gesendeten Nachricht zugeordnet, siehe unten. |
| Anhänge | Am Ticket oder an einer Nachricht, intern oder öffentlich, lokal oder S3-kompatibel, optional mit clamd. |

## Datenmodell

`job` · `mail_settings` (eine Zeile je Mandant) · `mail_oauth` (eigene Anwendung beim Anbieter) · `mail_oauth_token` (Verbindung und verschlüsselte Token) · `mail_undeliverable` (unzustellbare Adressen) · `mail_cursor` (Lesestand) · `mail_template` (nur Abweichungen vom Standard) · `mail_outbound` · `mail_inbound` · `notification` · `notification_preference` · `escalation_step` · `escalation_event` · `attachment` · `notice_settings` (eine Zeile je Mandant) · `appointment_notice` (Termin, wie ihn Kunde und Einsatzkräfte zuletzt kannten) · `ci_reminder` (gemeldete Fristen je Gerät).

Trigger an `task`, `task_message`, `attachment`, `appointment`, `appointment_technician`, `repair_order` und `repair_estimate` legen Aufgaben in derselben Transaktion an. Eine zurückgerollte Änderung erzeugt daher keine Nachricht.

## Rechte

| Aktion | Recht |
| --- | --- |
| Einstellungen, Postfach verbinden, Ereignisse, Vorlagen, Eskalation, ausgehende E-Mails, Aufgaben | `tenant.write` |
| Prüfablage | `ticket.write`; Ansprechpartner anlegen zusätzlich `partner.write` |
| Anhang lesen / hochladen / löschen | `ticket.read` / `ticket.create` / `ticket.write` |
| Rückläufer am Ticket | `ticket.internal` |
| Unzustellbare Adressen sehen / Kennzeichnung aufheben | `partner.read` / `partner.write`, nur intern |
| Benachrichtigungen | jeder für sich; die Datenbank gibt nur eigene Zeilen heraus |

## Echtes Postfach einrichten

Unter *Verwaltung → Kommunikation → Postausgang*. Am besten ein eigenes Postfach wie `service@ihre-firma.de` nehmen, denn aus jeder E-Mail eines Kunden wird ein Ticket.

1. **„Postfach einrichten“**: Adresse und Kennwort eingeben. Bei bekannten Anbietern sind die Server schon eingetragen, sonst stehen sie in der Hilfe des Anbieters. Gesichert wird erst, wenn die Anmeldung gelingt. Microsoft 365 und Google laufen über „Postfach verbinden“, siehe unten.
2. **Testbetrieb**: Danach gehen alle E-Mails nur an die eigene Adresse, keine an Kunden. War der echte Versand schon eingeschaltet, bleibt er es.
3. **„Postfach prüfen“** läuft nach dem Einrichten von selbst: Anmeldung, eine Nachricht an sich selbst, Antwortadresse je Ticket, SPF, DKIM und DMARC. Jeder Punkt sagt, was zu tun ist; passende Einstellungen lassen sich übernehmen.
4. **Echter Versand**: Versandart auf „Echter Versand“ stellen und bestätigen. Das macht immer ein Mensch.

- **Erkennung** nach der Adresse, dann nach dem Posteingangsserver der Domain (MX), dann nach ihren SRV-Einträgen (RFC 6186). Sie fragt nur das DNS. Code: `communication/setup.ts`, Anbieterliste `packages/domain/src/mailbox.ts`.
- **Prüfnachrichten** bleiben im Postfach liegen und werden nie zu Tickets.
- **Grenzen:** Ob der SPF-Eintrag den eigenen Anbieter nennt und ob die DKIM-Unterschrift gültig ist, stellt die Prüfung nicht fest. Den Spam-Ordner durchsucht sie nicht.
- **ALL-INKL.COM** verlangt als Anmeldenamen den Namen des Postfachs statt der Adresse; dafür „Serverdaten selbst eintragen“ ankreuzen.

Serverdaten, nachgeschlagen im Dezember 2026 über Suchauszüge: [IONOS](https://www.ionos.de/hilfe/e-mail/allgemeine-themen/serverinformationen-fuer-imap-pop3-und-smtp/), [STRATO](https://www.strato.de/faq/article/259/Die-STRATO-E-Mail-Server.html), [Hetzner](https://docs.hetzner.com/de/konsoleh/account-management/email/setting-up-an-email-account/), [ALL-INKL.COM](https://all-inkl.com/en/support/tutorials/software/email/updating-an-ssl-certificate-email-settings/email-settings-for-a-secure-connection-via-ssltlsstarttls_384.html), [mailbox.org](https://kb.mailbox.org/en/private/e-mail/e-mail-configuration/), [mail.de](https://mail.de/en/help/messages/external_e-mail_clients/pop3-imap_settings), [Telekom](https://www.telekom.de/hilfe/apps-dienste/e-mail/einstellungen/posteingang-postausgang-server); GMX und WEB.DE nur nach [teltarif.de](https://www.teltarif.de/internet/email-adresse.html). Die MX-Endungen der Anbieter sind nicht an einer Quelle geprüft; passt eine nicht, erscheinen die Serverfelder. Angemeldet wurde sich an keinem davon.

## E-Rechnungen aus dem Postfach

*Verwaltung → Kommunikation → Posteingang → „E-Rechnungen übernehmen“*, ab Werk aus (Migration 0080). Hängt an einer Nachricht eine lesbare E-Rechnung (XML oder PDF mit eingebettetem XML), liegt sie danach mit Stand „neu“ im E-Rechnungseingang, und alle mit `purchase.write` bekommen einen Hinweis. **Übernehmen und freigeben muss immer eine Person.**

- Das gilt auch für automatische Absender wie `noreply@…`, die sonst übergangen werden. Geantwortet wird darauf nie.
- Dieselbe Datei kommt nur einmal in den Eingang, auch wenn sie in mehreren Nachrichten steckt.
- Nicht übernommen werden eigene Rechnungen, die ein Kunde zurückschickt, Weiterleitungen von Kunden, die keine Lieferanten sind (daraus wird wie bisher ein Ticket), Antworten auf ein Ticket, Nachrichten ohne bestandene DMARC-Prüfung, sofern ein vertrauter Prüfserver eingetragen ist, und mehr als 20 Nachrichten eines Absenders je Stunde.
- Text und andere Anhänge der Nachricht wandern nicht mit. Die Nachricht selbst bleibt im Postfach liegen.
- Ohne vertrauten Prüfserver ist der Absender nicht belegt. Die Bankverbindung einer Rechnung deshalb vor der ersten Zahlung prüfen.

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
- **Antworten von Lieferanten:** dasselbe Verfahren mit eigener Kennung, die für Tickets nicht gilt. Der Absender muss beim Lieferanten stehen oder den Beleg bekommen haben. Passt etwas nicht, bleibt die Nachricht in der Prüfablage und zeigt auf den vermuteten Beleg; übernommen wird dort mit `purchase.write`. Automatische Antworten mit gültiger Kennung stehen gekennzeichnet am Beleg. Hängt eine E-Rechnung an und ist deren Übernahme eingeschaltet, geht sie zusätzlich in den E-Rechnungseingang.
- **Absender sind fälschbar.** Wer `trusted_authserv` setzt, übernimmt nur Nachrichten mit bestandener DMARC-Prüfung automatisch. Ohne diese Angabe kann jemand mit gefälschter Kundenadresse ein Ticket anlegen; an ein bestehendes Ticket gelangt er nur mit gültigem Token.
- **Erster Abruf** merkt sich nur den Stand; vorhandene Mails werden nicht zu Tickets.
- **Anhänge:** Typ nach Inhalt und Endung, kein HTML oder SVG. Ohne clamd steht „Ungeprüft" an jeder Datei. Mit clamd ist sie erst nach der Prüfung abrufbar. Dateien von Mitarbeitern sind im Dateibereich intern, bis „Für den Kunden sichtbar" gewählt ist.

- **Schnelle Folgeänderungen:** Je Termin oder Reparatur gibt es eine Aufgabe. Jede Änderung schiebt sie um die Ruhezeit (Vorgabe 5 Minuten) hinaus und bricht einen laufenden Durchgang ab. Gemeldet wird der Unterschied zum zuletzt mitgeteilten Stand: Dreimal verschoben ergibt eine Nachricht, hin und zurück keine.
- **Empfänger beim Kunden** ist der Ansprechpartner des Vorgangs, sonst der des verknüpften Tickets, sonst wer es im Portal gemeldet hat. Ohne Leserecht im Portal bleibt es bei der E-Mail. Wer einen Termin selbst im Portal bestätigt, erhält darüber keine Nachricht.
- **Inhalt für Kunden:** Terminhinweis und Absagegrund sind für Kunden bestimmte Felder; interne Notizen und Begründungen von Planungskonflikten kommen nicht vor. Der einzige Betrag ist die Bruttosumme des Voranschlags, die auch im Portal steht.
- **Eigene Änderungen** meldet der Dienst den Einsatzkräften nicht. Wer einen Termin vor der Ruhezeit anlegt und wieder absagt, erzeugt keine Nachricht.
- **Terminerinnerung:** Der Vorlauf rechnet in Ortszeit des Mandanten, auch über die Zeitumstellung. Wer erst innerhalb des Vorlaufs vom Termin erfuhr, erhält keine Erinnerung.
- **Fristen im Inventar:** täglich ab 6 Uhr, je Gerät, Anlass und Datum genau einmal, eine Nachricht je Person. Empfänger ist die zuständige Person, sonst alle mit `ci.write`. Ein geändertes Datum zählt als neuer Anlass.

## Betrieb

- Für Erkennung und Prüfung braucht der Dienst einen DNS-Server, der MX, TXT und SRV beantwortet.
- Variablen: `WORKER`, `MAIL_PRIVATE_HOSTS`, `ATTACHMENT_DIR`, `ATTACHMENT_MAX_MB`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `CLAMD_HOST`, `CLAMD_PORT` (siehe `.env.example`).
- `ATTACHMENT_DIR` braucht ein beschreibbares, gesichertes Volume. Datenbank und Dateien gehören in dieselbe Sicherung.
- Der Dienst braucht ausgehende Verbindungen zu SMTP (465, 587) und IMAP (993, 143), mit OAuth 2 zusätzlich HTTPS zum Anbieter.
- Ein vorgeschalteter Proxy muss Uploads bis `ATTACHMENT_MAX_MB` durchlassen.

## Geprüft

SMTP und IMAP gegen lokale Testserver, S3 gegen versitygw, Virenprüfung gegen clamd 1.5.5 mit eigener Testsignatur. Die Prüfung mit S3 läuft nur, wenn `TEST_S3_ENDPOINT`, `TEST_S3_ACCESS_KEY` und `TEST_S3_SECRET_KEY` gesetzt sind; clamd wurde einmalig von Hand geprüft. OAuth 2 mit Ersatzservern für Autorisierung, SMTP und IMAP, Rückläufer mit selbst erzeugten Meldungen (beides `apps/api/test/mailbox.test.ts`). Einrichten und Prüfen gegen lokale Server, die Nachrichten wirklich zustellen, DNS-Antworten nachgestellt (`apps/api/test/mailbox-setup.test.ts`). Antworten von Lieferanten vom versendeten Beleg bis zur Ablage als Angebot (`apps/api/test/supplier-replies.test.ts`).

## Was fehlt

- Als geändert gilt ein Einsatz nur bei neuer Zeit oder Besetzung, nicht bei geändertem Ort oder Betreff.
- Hat ein Auftrag oder eine Reparatur keinen Ansprechpartner mit E-Mail-Adresse, geht keine Nachricht hinaus. Auftrag und Reparatur weisen darauf hin, ebenso auf eine unzustellbare Adresse, solange der Versand eingeschaltet ist.
- Kein öffentlicher Mailanbieter wurde angebunden oder getestet, auch Microsoft 365 und Google nicht. Eigene Anwendungen mit Dienstkonto oder Zertifikat statt Geheimnis werden nicht unterstützt.
- Rückläufer ohne maschinenlesbaren Teil werden nicht ausgewertet. Der Mahnlauf warnt vor Adressen, die schon als unzustellbar gelten, und sendet dorthin nicht; ein neuer Rückläufer erscheint erst nach dem Versand.
- Eine Kennzeichnung läuft nicht von selbst ab, auch nicht nach einer erfolgreichen Zustellung.
- Fristen für Postausgang und Prüfablage sind einstellbar ([Betrieb](betrieb.md)); ohne Einstellung wird nichts gelöscht. Welche Frist zulässig ist, klärt der Betrieb.
- Kein Push-Kanal: Neues erscheint nach höchstens 30 Sekunden.
