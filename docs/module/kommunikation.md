# Modul Kommunikation

E-Mail, Benachrichtigungen, Anhänge und Hintergrundaufgaben. Code: `apps/api/src/modules/communication/`, Regeln ohne Datenbank: `packages/domain/src/communication.ts`, Migration `0005_communication.sql`.

## Umfang

| Bereich | Was es tut |
| --- | --- |
| Aufgaben | Warteschlange in PostgreSQL, läuft im API-Prozess (`WORKER=off` schaltet ab). Wiederholung nach 30 s bis 6 h, danach Fehlerablage mit „Erneut versuchen" und „Verwerfen". |
| Benachrichtigungen | Glocke mit Zähler (Abfrage alle 30 s, nur bei sichtbarem Fenster, verlängert die Sitzung nicht), Seite mit Filter, Einstellung je Ereignis für App und E-Mail. |
| Postausgang | SMTP mit vier Versandarten: aus (Vorgabe), nur aufzeichnen, alles umleiten, echt. Freigabeliste für Domains, Vorlagen in Deutsch und Englisch mit Vorschau. |
| Eskalation | Stufen vor und nach `sla_clock.due_at`; je Stufe und Uhr genau eine Meldung. |
| Posteingang | IMAP-Abruf, Zuordnung zu Tickets, Prüfablage für alles Zweifelhafte. |
| Anhänge | Am Ticket oder an einer Nachricht, intern oder öffentlich, lokal oder S3-kompatibel, optional mit clamd. |

## Datenmodell

`job` · `mail_settings` (eine Zeile je Mandant) · `mail_cursor` (Lesestand) · `mail_template` (nur Abweichungen vom Standard) · `mail_outbound` · `mail_inbound` · `notification` · `notification_preference` · `escalation_step` · `escalation_event` · `attachment`.

Trigger an `task`, `task_message` und `attachment` legen Aufgaben in derselben Transaktion an. Eine zurückgerollte Änderung erzeugt daher keine Nachricht.

## Rechte

| Aktion | Recht |
| --- | --- |
| Einstellungen, Vorlagen, Eskalation, ausgehende E-Mails, Aufgaben | `tenant.write` |
| Prüfablage | `ticket.write`; Ansprechpartner anlegen zusätzlich `partner.write` |
| Anhang lesen / hochladen / löschen | `ticket.read` / `ticket.create` / `ticket.write` |
| Benachrichtigungen | jeder für sich; die Datenbank gibt nur eigene Zeilen heraus |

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
- Der Dienst braucht ausgehende Verbindungen zu SMTP (465, 587) und IMAP (993, 143).
- Ein vorgeschalteter Proxy muss Uploads bis `ATTACHMENT_MAX_MB` durchlassen.

## Geprüft

SMTP und IMAP gegen lokale Testserver, S3 gegen versitygw, Virenprüfung gegen clamd 1.5.5 mit eigener Testsignatur. Die Prüfung mit S3 läuft nur, wenn `TEST_S3_ENDPOINT`, `TEST_S3_ACCESS_KEY` und `TEST_S3_SECRET_KEY` gesetzt sind; clamd wurde einmalig von Hand geprüft.

## Was fehlt

- Microsoft 365 und Google verlangen OAuth 2; unterstützt ist nur Anmeldung mit Benutzer und Kennwort. Kein öffentlicher Mailanbieter wurde angebunden oder getestet.
- Unzustellbare Nachrichten (Rückläufer) werden nicht ausgewertet.
- Fristen für Postausgang und Prüfablage sind einstellbar ([Betrieb](betrieb.md)); ohne Einstellung wird nichts gelöscht. Welche Frist zulässig ist, klärt der Betrieb.
- Anhänge erscheinen gesammelt im Dateibereich, nicht unter der einzelnen Nachricht.
- Kein Push-Kanal: Neues erscheint nach höchstens 30 Sekunden.
