# Betrieb

Installation, Update, Rückkehr zu einem früheren Stand, Sicherung und Umzug beschreibt die [Installationsanleitung](installation.md). Alle Aufgaben laufen über `./nexora`:

| Aufgabe | Befehl |
|---|---|
| Update mit Sicherung und Migration | `./nexora update` |
| Sofort sichern | `./nexora backup` |
| Sicherungen am zweiten Ort | `./nexora offsite list`, `./nexora offsite fetch <datei>` |
| Meldewege prüfen | `./nexora alarm-test` |
| Zustand und Selbsttest | `./nexora status`, `./nexora doctor` |
| Zugang verloren (setzt auch den zweiten Faktor zurück) | `./nexora admin reset-access --email inhaber@example.org` |

Stand der Prüfung: Installation, Update, Rückkehr, Sicherung samt S3-Anhängen (gegen einen lokalen Ersatzserver) und Umzug liefen zuletzt am 27.12.2026 in einer Testumgebung. Auf einem realen Server lief das System noch nie.

## Sicherungskonzept

- Mit `AUTOBACKUP=1` (Vorgabe der Installation) sichert der Dienst `backup-auto` täglich Datenbank und Anhänge, verschlüsselt mit AES-256 und mit Prüfsumme. Aufbewahrung 30 Tage.
- **S3-Speicher:** Liegen Anhänge dort, gleicht die Sicherung sie in das Volume `files-s3` ab und legt sie als `*.files-s3.tar.gpg` neben die Datenbank; so gehen sie auch an den zweiten Ort. `./nexora restore` ergänzt im Bucket, was fehlt, und löscht dort nichts. Jede Sicherung enthält alle Anhänge: der Platz wächst mit Bestand mal Aufbewahrung. Mit `S3_BACKUP=off` bleibt die Sicherung beim Speicheranbieter.
- **Zweiter Ort:** Mit `OFFSITE_TYPE` überträgt der Dienst `offsite` jede neue Sicherung per SFTP oder S3, vorher und nachher geprüft. Er sieht nur verschlüsselte Dateien. Am besten ein Ziel bei einem anderen Anbieter wählen und dort Versionierung oder Löschschutz einschalten: Wer den Server übernimmt, kann sonst auch dort löschen.
- **Löschungen:** Eine Sicherung enthält auch inzwischen gelöschte Personendaten. `./nexora restore` merkt spätere Löschungen vor; sie sind in der Datenschutzzentrale zu wiederholen, siehe [Dokumente](module/dokumente.md).
- **Getrennt aufbewahren:** `infra/.env` mit Passphrase und `APP_ENCRYPTION_KEY`. Ohne den Schlüssel sind Zwei-Faktor-Einrichtungen, das Postfach-Kennwort und Zugänge zu angebundenen Diensten verloren, ohne Passphrase die Sicherung.
- **Vorschlag:** höchstens 24 Stunden Datenverlust (RPO), Wiederherstellung in 4 Stunden (RTO). Restore vierteljährlich üben.

## Notfall: Server verloren

1. Neuen Server nach dem Abschnitt „Umzug auf einen neuen Server“ der Anleitung vorbereiten, mit derselben `infra/.env`.
2. Neueste Sicherung vom zweiten Ort holen (`./nexora offsite fetch …`; Schlüssel aus `infra/offsite/` mitnehmen oder neu anlegen) und mit `./nexora restore` zurückspielen.
3. `./nexora doctor` ausführen, anmelden, Stichprobe im Änderungsprotokoll und bei Anhängen, Prüflauf unter **Dokumente** starten.
4. DNS umstellen. Bei möglichem Datenabfluss die Meldefrist nach Art. 33 DSGVO (72 Stunden) beachten.

## Optionale Dienste

| Dienst | Einstellung | Stand in der Docker-Installation |
|---|---|---|
| Virenprüfung | `CLAMD_HOST` | nutzbar; ClamAV selbst bereitstellen |
| S3-Speicher | `S3_*` | nutzbar, wird mitgesichert |
| E-Rechnungsprüfung | `EINVOICE_CHECK=off` baut ohne | im Abbild enthalten, vom Installationstest geprüft |
| Mitteilungen an die App | `APNS_*` | wird durchgereicht; mit Apple nicht getestet |
| Ziele im eigenen Netz für Webhooks | `OUTBOUND_PRIVATE_HOSTS` | wie zuvor |

## Überwachung

- `/healthz`: Prozess läuft. `/readyz`: Datenbank erreichbar und migriert. `/readyz` von außen überwachen.
- Logs sind JSON auf der Standardausgabe, ohne Suchbegriffe, Cookies oder Token. Einträge mit `level` ab 50 sind Fehler.
- Fehlgeschlagene Hintergrundaufträge stehen unter **Kommunikation**, fehlgeschlagene Abläufe unter **Automatische Abläufe**. Beides regelmäßig ansehen.
- **Störungen** meldet die Anwendung in der Glocke und per E-Mail. Der Dienst `watch` meldet zusätzlich über einen Webhook, auch wenn die Anwendung steht. Was als Störung gilt: [Modul Betrieb](module/betrieb.md).
- **Totmannschalter:** Fällt der ganze Server aus, kann er nichts mehr melden. Deshalb `ALERT_PING_URL` bei einem Dienst eintragen, der sich meldet, wenn der Ping ausbleibt.
- **Kennzahlen** und **Vorgangskennung**: siehe die nächsten Abschnitte.

## Kennzahlen (Prometheus)

Ab Werk aus. Mit `METRICS_TOKEN` öffnet die Anwendung einen eigenen Anschluss (9464) nur für `GET /metrics`; er verlangt `Authorization: Bearer …` und ist auf dem Server nur an `127.0.0.1` gebunden. Über die Anwendung und den TLS-Proxy ist er nicht erreichbar. Einrichten: [Installationsanleitung](installation.md#überwachung).

| Reihe | Bedeutung |
|---|---|
| `nexora_http_requests_total`, `nexora_http_request_duration_seconds` | Anfragen und Dauer je Methode und Routenmuster (`/api/v1/tickets/:id/attachments`), Anfragen auch je Status |
| `nexora_odata_operation_duration_seconds` | Dauer je Entität, auch innerhalb eines Batches |
| `nexora_db_up`, `nexora_db_pool_connections`, `nexora_db_pool_waiting`, `nexora_db_query_duration_seconds` | Datenbank und Verbindungspool |
| `nexora_jobs`, `nexora_job_oldest_due_age_seconds`, `nexora_job_runs_total`, `nexora_worker_last_seen_timestamp_seconds` | Warteschlange über alle Mandanten: Länge, ältester fälliger Auftrag, Fehlversuche |
| `nexora_backup_last_success_timestamp_seconds`, `nexora_backup_last_run_ok`, `nexora_offsite_*` | Sicherung und zweiter Ort; fehlt ohne Angaben |
| `process_*`, `nodejs_*`, `nexora_disk_free_bytes` | Speicher, CPU, Verzögerung der Ereignisschleife, freier Platz |

Beschriftungen enthalten weder Kennungen noch Mandanten, Personen oder Suchworte. Sinnvolle Alarme: `nexora_db_pool_waiting > 0` über 5 Minuten, `nexora_job_oldest_due_age_seconds > 900`, `time() - nexora_backup_last_success_timestamp_seconds > 93600`. Prometheus selbst und fertige Übersichten liefert Nexora nicht mit; gegen einen echten Prometheus-Server ist der Abruf nicht geprüft, nur das Textformat.

## Vorgangskennung und langsame Vorgänge

- Jede Anfrage übernimmt die Kennung aus `traceparent` (W3C Trace Context) oder erhält eine neue. Sie steht als `traceId` in jeder Logzeile der Anfrage und im Antwortkopf `x-trace-id`.
- Hintergrundaufträge erben die Kennung dessen, was sie ausgelöst hat (`job.trace`), Webhooks geben sie als `traceparent` weiter. So führt eine Suche nach der Kennung in `./nexora logs app` von der Anfrage bis zum Webhook.
- Ab `SLOW_REQUEST_MS` (1000) steht „langsame Anfrage“ mit Routenmuster, Zahl und Dauer der Abfragen im Log, ab `SLOW_QUERY_MS` (500) „langsame Datenbankabfrage“ mit dem Abfragetext und Platzhaltern, nie mit Werten.
- **Kein OpenTelemetry-Export.** Es gibt einen Prozess und eine Datenbank; ein Sammler dafür wäre ein weiterer Dienst, den ein kleiner Betrieb pflegen müsste. Einzelne Abschnitte einer Anfrage sind deshalb nicht als Zeitstrahl sichtbar. Andere ausgehende Aufrufe (E-Mail, Bank, Mitteilungen) tragen die Kennung nicht.

## Lasttest

`infra/test/load.mjs` fährt typische Abläufe mit N gleichzeitigen Benutzern gegen eine laufende Installation **mit Demodaten**: Ticketliste, Ticket öffnen, interne Notiz, Suche, Rechnungsliste, Dispositionstafel, Kundenportal und Auswertungen. Ein Schritt umfasst alle Anfragen, die auch die Oberfläche dafür stellt, und endet mit der letzten Antwort. Die Darstellung im Browser zählt nicht mit.

```bash
psql "$ADMIN_URL" -v factor=1 -f infra/test/load-fill.sql   # nur Wegwerfdatenbank: 20 000 Tickets, 10 000 Rechnungen, 5 000 Aufträge, 400 Verträge
node infra/test/load.mjs --users 20 --seconds 60            # Exit 0 eingehalten, 1 überschritten, 2 nicht ausführbar
```

- Die Anwendung braucht `TRUST_PROXY=loopback`, damit jeder simulierte Benutzer eine eigene Absenderadresse hat; sonst greift die Begrenzung von 1 200 Anfragen je Minute und Adresse. Angemeldet wird nur dreimal, der Test kommt also nicht in die Anmeldebegrenzung.
- Gegen andere Rechner nur mit `--remote <Name>`: Der Test erzeugt Last und schreibt Notizen.
- **Wer macht was:** Jeder fünfte Benutzer ist im Kundenportal, jeder zwanzigste ruft Auswertungen ab (Cockpit, Cashflow, Prognose, Dokumentenablage) und liest viermal so lange, alle übrigen arbeiten im Büroablauf.
- **Anlauf:** Die ersten 10 Sekunden zählen nicht (`--warmup`). Dort kommen alle auf einmal, und ein frisch gestarteter Dienst bereitet Abfragen erst beim ersten Aufruf vor.
- **Grenzwerte:** 95 % der Schritte in 400 ms, Ticket öffnen (auch im Portal) in 800 ms, Auswertungen in 1 500 ms; höchstens 0,5 % Fehler.

**Messung vom 27.12.2026** auf einer virtuellen Maschine (4 Kerne Xeon 2,3 GHz, 16 GB, Node 22.24, PostgreSQL 16, alles samt Lasttest auf demselben Rechner, sonst nichts darauf), 20 000 Tickets, 20 000 Dateien, 400 Verträge:

| Schritt, p50 / p95 / p99 in ms | 20 Benutzer, 3 s Lesezeit | 100 Benutzer, 1,5 s Lesezeit |
|---|---|---|
| Ticketliste | 15 / 22 / 24 | 15 / 77 / 127 |
| Ticket öffnen | 39 / 56 / 155 | 46 / 270 / 443 |
| Notiz schreiben | 7 / 13 / 21 | 7 / 63 / 139 |
| Suche | 28 / 42 / 49 | 26 / 93 / 171 |
| Rechnungsliste | 21 / 33 / 33 | 22 / 103 / 154 |
| Dispositionstafel | 16 / 20 / 24 | 17 / 117 / 183 |
| Portal Startseite | 13 / 21 / 26 | 14 / 79 / 162 |
| Portal Ticket | 23 / 121 / 121 | 24 / 160 / 283 |
| Portal Rechnungen | 10 / 17 / 17 | 10 / 70 / 127 |
| Cockpit | nicht erreicht | 553 / 662 / 662 |
| Cashflow | 156 (ein Aufruf) | 182 / 278 / 278 |
| Prognose | 442 (ein Aufruf) | 463 / 520 / 520 |
| Dokumentenablage | nicht erreicht | 404 / 516 / 516 |
| Anfragen je Sekunde, Fehler | 41, keine | 411, keine |
| Ergebnis | eingehalten | eingehalten |

Die Auswertungen beruhen auf je 8 bis 10 Aufrufen; ihr p95 ist der langsamste davon. Ohne Anlauf, direkt nach dem Start, lag Ticket öffnen bei p95 677 bis 1 020 ms und das Cockpit bei bis zu 1,6 s. Eine frühere Messung überschritt die Grenzen, weil fremde Prozesse auf dem Rechner liefen: Bei knapper Rechenleistung wird alles langsamer. Auf andere Hardware lassen sich die Zahlen nicht übertragen: dort selbst messen.

Aus dem Test behoben: Dispositionstafel (Index auf Termine je Auftrag, Abfrage 48 → 0,2 ms), Ablage bei 20 000 Dateien (6,1 → 1,0 s; Übersicht 3,8 → 0,5 s), Tagesverlauf im Cockpit, Sitzungsabfrage (1,5 → 0,8 ms), Abrechnungsvorschau aller Verträge in wenigen Abfragen statt sieben je Vertrag und ohne Sperre, Prognose (1,2 → 0,4 s), Dokumentenliste (0,7 → 0,3 s).

Am langsamsten bleiben bei diesem Bestand Cockpit und Prognose mit rund einer halben Sekunde. Ein Ticket öffnen sind 21 Anfragen; ein Büro hinter einer Adresse erreicht die Begrenzung bei etwa 57 geöffneten Tickets je Minute.

## CI

`.github/workflows/ci.yml` läuft bei jedem Push auf `main`, bei Pull Requests und von Hand (`gh workflow run CI`): statische Prüfungen, `npm audit`, Lizenzscan, SBOM (CycloneDX, als Artefakt), API-Tests, Browser-Tests und der Installationstest mit echten Containern. `release.yml` baut bei einem Versions-Tag `v1.2.3` Abbilder für amd64 und arm64 samt SBOM und legt sie unter `ghcr.io` ab; es führt selbst keine Tests aus, der Tag gehört also auf einen Stand mit grünem CI.

- **Lizenzscan** (`npm run licenses`, `infra/licenses.mjs`): Jede Abhängigkeit braucht eine Lizenz aus der Liste, sonst scheitert der Lauf. Ausgelieferte Pakete: MIT, ISC, Apache-2.0, BSD und ähnlich freie; reine Werkzeuge dürfen zusätzlich MPL-2.0 und CC-BY haben. Drei Einzelfälle stehen mit Begründung im Skript, darunter `@sapui5/types` unter der Entwicklerlizenz von SAP: eine Abhängigkeit des UI5-Linters, die nicht ausgeliefert wird.
- **Nicht erfasst** von Lizenzscan und SBOM der npm-Pakete: die OpenUI5-Bibliotheken (Apache-2.0), die UI5 CLI beim Bauen lädt, die Java-Prüfwerkzeuge und das Grundabbild; in der iOS-App dazu die Schrift IBM Plex Sans (SIL Open Font License 1.1, Text liegt bei der Schrift) und die Symbole aus Carbon (Apache-2.0). Die SBOM des Abbilds aus `release.yml` soll Java-Prüfwerkzeuge und Grundabbild enthalten; geprüft ist das nicht.
- **Stand:** Auf GitHub ist noch keiner der Abläufe gelaufen. Am 27.12.2026 liefen die Schritte einzeln in einem frischen Klon mit Node 24 und PostgreSQL 17, API- und Browser-Tests nur in Auswahl. `actionlint` ist ohne Befund. Der Bau für arm64 und das Hochladen sind ungeprüft.
