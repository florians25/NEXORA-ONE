# Modul Betrieb: Systemzustand, Störungsmeldungen, Löschfristen

Einrichten: [Installationsanleitung](../installation.md). Betriebskonzept: [Betrieb](../12-betrieb.md).

## Umfang

- **Zweiter Ort für Sicherungen**: der Dienst `offsite` überträgt neue Sicherungen per SFTP oder in einen S3-kompatiblen Speicher (`infra/offsite.sh`, rclone).
- **Betriebsüberwachung**: der Dienst `watch` (`apps/api/src/cli/watch.ts`) prüft jede Minute und meldet über Webhook und Totmannschalter, auch wenn Anwendung oder Datenbank stehen.
- **Störungsmeldungen in der Anwendung**: Glocke und E-Mail (Vorlage „Team: Störung im Betrieb“) an Personen mit `system.read`.
- **Seite „Systemzustand“** und dieselben Angaben in `./nexora status` und `./nexora doctor`.
- **Löschfristen** je Mandant für Postausgang, Prüfablage, Hinweise, Anrufe und erledigte Aufgaben (Datenschutzzentrale, „Löschfristen“).
- **Kennzahlen, Vorgangskennung und Protokoll langsamer Vorgänge** (`metrics.ts`, `trace.ts`, `observability.ts`), beschrieben im [Betriebskonzept](../12-betrieb.md).
- **Lasttest** `infra/test/load.mjs` und **Lizenzscan** `npm run licenses`.
- **Personenlöschungen nach einem Restore** werden vorgemerkt und nach Ansicht wiederholt.

## Datenmodell (Migration `0030_operations.sql`)

| Tabelle | Inhalt |
|---|---|
| `worker_pulse` | Lebenszeichen des Hintergrunddienstes, eine Zeile für die Installation, ohne Mandantenbezug |
| `system_alert` | Störung vom Auftreten bis zur Entwarnung |
| `data_retention` | eine Zeile je Mandant; leer heißt keine Löschung |
| `data_retention_run` | was wann gelöscht wurde, nur Anzahl; nicht änderbar |
| `erasure_replay` | nach einem Restore zu wiederholende Personenlöschungen |

Migration `0063_observability.sql`: `job.trace` (Vorgangskennung), `job_metrics()` (Zahlen der Warteschlange ohne Mandantenkontext, sonst leer) und Beschleunigungen aus dem Lasttest.

Rechte: `system.read` (neu, Vorgabe nur Inhaber) für Seite und Meldungen, `privacy.manage` für Fristen und Wiederholung. Frist setzen und Löschung wiederholen verlangen eine frische Bestätigung der Anmeldung.

## Was als Störung gilt

| Art | Bedingung |
|---|---|
| Sicherung | letzter Lauf gescheitert; keine vorhanden; älter als 26 Stunden (nur mit täglicher Sicherung) |
| Zweiter Ort | letzte Übertragung gescheitert; neueste Sicherung nach 6 Stunden nicht dort |
| Hintergrunddienst | 15 Minuten kein Lebenszeichen |
| Gescheiterte Aufgaben | je Aufgabenart, sobald alle Versuche verbraucht sind |
| E-Mail-Versand | Versand scheitert wiederholt, seither nichts zugestellt, 15 Minuten Karenz |
| Speicherplatz | weniger als `ALERT_DISK_MIN_MB`; Entwarnung erst ab 20 % darüber |
| Anwendung, Datenbank | 10 und 5 Minuten nicht erreichbar; nur über den Webhook |
| Betriebsüberwachung | 10 Minuten keine Angaben; nur in der Anwendung |

Je Störung gibt es eine Meldung und eine Entwarnung. Lässt sich etwas gerade nicht messen, bleibt die Störung offen. Über einen stehenden Hintergrunddienst oder Mailserver geht keine E-Mail hinaus, weil sie nicht ankäme.

## Wartung und Fehlerseiten

`./nexora` hinterlegt Ankündigung und Ablauf in `infra/wartung/status.json`, eine laufende Wartung zusätzlich in `infra/wartung/aktiv`. Beides liest die Anwendung nur.

| Stelle | Aufgabe |
|---|---|
| `GET /api/v1/maintenance` | Ankündigung mit Zeitpunkt und Text, ohne Anmeldung, weil sie auch auf die Anmeldeseite gehört |
| `infra/wartung.caddy` | antwortet, solange die Anwendung steht: Seite für Menschen, `503 MAINTENANCE` oder `UNAVAILABLE` für Oberfläche und App |
| Dienst `wartung` | dasselbe auf dem Port der Anwendung, wenn der mitgelieferte TLS-Proxy nicht läuft |
| `packages/ui/…/service/maintenance.ts` | gemeinsamer Zustand beider Oberflächen; Lesen wird nach der Unterbrechung wiederholt, Schreiben nie |
| `apps/api/src/error-page.ts` | Fehlerseite für Adressen, die ein Mensch im Browser öffnet; Programme erhalten weiter JSON |

Tests: `maintenance.test.ts`, `maintenance.spec.ts`, `infra/test/e2e-install.sh`, `infra/test/assistent.py`.

## Entscheidungen

- **Zwei Beobachter mit denselben Regeln** (`modules/operations/health.ts`): Die Anwendung kennt Personen und Mandanten, die Betriebsüberwachung läuft ohne die Anwendung. Der Webhook meldet Summen über alle Mandanten, ohne Namen.
- **Zustand als Dateien** im Volume `state`; die Anwendung liest sie nur.
- **Webhook und Ping** laufen über denselben Schutz wie andere ausgehende Aufrufe (`outbound.ts`): nur https und öffentliche Adressen, außer der Betreiber trägt das Ziel in `OUTBOUND_PRIVATE_HOSTS` ein. Die Adresse erscheint nie im Log.
- **Am zweiten Ort wird nur ergänzt.** Aufgeräumt wird dort nach dem Alter am Ziel, nie nach dem lokalen Bestand, und die neuesten `OFFSITE_KEEP_MIN` Sätze bleiben immer.
- **Vorschau und Löschung verwenden dieselbe Bedingung** in der Datenbank (`retention_due`). Würde inzwischen mehr gelöscht als gezeigt, lehnt der Server die Frist ab.
- **Bleiben immer:** E-Mails mit Belegen, wartende Nachrichten, unentschiedene Eingänge, Eingänge zu offenen Tickets, gescheiterte Aufgaben und alles unter Löschsperre.
- **Geänderte Vorgabe:** Bisher löschte die Anwendung erledigte Aufgaben nach 14 und Hinweise nach 180 Tagen ohne Einstellung. Das geschieht nur noch mit gesetzter Frist.
- **Löschliste ohne Namen**: Kennungen und eine Schlüsselprüfsumme der E-Mail-Adresse. Sie liegt verschlüsselt neben jeder Sicherung; `./nexora restore` übernimmt die neueste. Ausgeführt wird erst nach Ansicht, eine Löschsperre verhindert es.

## Bewusst nicht gebaut

- **Löschfrist für das Sicherheitsprotokoll und für alte Werte im Änderungsprotokoll.** Beides ist dieselbe unveränderliche, verkettete Tabelle `audit_event`. Löschen oder Ändern widerspricht den Projektregeln und dem [Löschkonzept](dokumente.md). Ob ältere personenbezogene Werte dort bleiben dürfen, muss der Betrieb rechtlich bewerten.

## Was fehlt

- Kein echter Anbieter für SFTP, S3, Webhook oder Totmannschalter wurde angebunden; geprüft ist gegen lokale Server.
- Anhänge im S3-Speicher werden bei jeder Sicherung vollständig verpackt, nicht nur die Änderungen; für sehr große Bestände ungeeignet.
- Kein Export an OpenTelemetry, keine fertigen Prometheus-Regeln oder Übersichten.
- Weitere feste Löschungen bleiben ohne Einstellung: ITSM-Ereignisse, KI-Anfragen, Berichtsdateien (90 Tage), Geheimnisse in Einmal-Links (72 Stunden).
- Personenlöschungen von vor Migration 0030 enthalten keine Prüfsumme der E-Mail-Adresse; wiederholt wird dann nur nach zugeordneter Person.
- Ein Hinweis zu einem weiter offenen Vorgang kann nach Ablauf der Frist erneut erscheinen, weil der frühere gelöscht ist.
- Löschläufe für Dokumente sind nach einem Restore von Hand neu vorzuschlagen.
