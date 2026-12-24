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

Stand der Prüfung: Installation, Update, Rückkehr und Umzug liefen zuletzt am 23.12.2026 in einer Testumgebung, vor Portal und ERP-Modulen. Auf einem realen Server lief das System noch nie.

## Sicherungskonzept

- Mit `AUTOBACKUP=1` (Vorgabe der Installation) sichert der Dienst `backup-auto` täglich Datenbank und Anhänge, verschlüsselt mit AES-256 und mit Prüfsumme. Aufbewahrung 30 Tage.
- **S3-Speicher:** Liegen Anhänge dort statt im Volume, sind sie **nicht** Teil der Sicherung und müssen getrennt gesichert werden.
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
| S3-Speicher | `S3_*` | nutzbar |
| E-Rechnungsprüfung | `EINVOICE_CHECK=off` baut ohne | im Abbild enthalten, vom Installationstest geprüft |
| Mitteilungen an die App | `APNS_*` | wird durchgereicht; mit Apple nicht getestet |
| Ziele im eigenen Netz für Webhooks | `OUTBOUND_PRIVATE_HOSTS` | wie zuvor |

## Überwachung

- `/healthz`: Prozess läuft. `/readyz`: Datenbank erreichbar und migriert. `/readyz` von außen überwachen.
- Logs sind JSON auf der Standardausgabe, ohne Suchbegriffe, Cookies oder Token. Einträge mit `level` ab 50 sind Fehler.
- Fehlgeschlagene Hintergrundaufträge stehen unter **Kommunikation**, fehlgeschlagene Abläufe unter **Automatische Abläufe**. Beides regelmäßig ansehen.
- **Störungen** meldet die Anwendung in der Glocke und per E-Mail. Der Dienst `watch` meldet zusätzlich über einen Webhook, auch wenn die Anwendung steht. Was als Störung gilt: [Modul Betrieb](module/betrieb.md).
- **Totmannschalter:** Fällt der ganze Server aus, kann er nichts mehr melden. Deshalb `ALERT_PING_URL` bei einem Dienst eintragen, der sich meldet, wenn der Ping ausbleibt.
- **Kein Tracing** (Q-02).
