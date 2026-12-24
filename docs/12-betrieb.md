# Betrieb

Installation, Update, Rückkehr zu einem früheren Stand, Sicherung und Umzug beschreibt die [Installationsanleitung](installation.md). Alle Aufgaben laufen über `./nexora`:

| Aufgabe | Befehl |
|---|---|
| Update mit Sicherung und Migration | `./nexora update` |
| Sofort sichern | `./nexora backup` |
| Zustand und Selbsttest | `./nexora status`, `./nexora doctor` |
| Zugang verloren (setzt auch den zweiten Faktor zurück) | `./nexora admin reset-access --email inhaber@example.org` |

Stand der Prüfung: Installation, Update, Rückkehr und Umzug liefen zuletzt am 23.12.2026 in einer Testumgebung, vor Portal und ERP-Modulen. Auf einem realen Server lief das System noch nie.

## Sicherungskonzept

- Mit `AUTOBACKUP=1` (Vorgabe der Installation) sichert der Dienst `backup-auto` täglich Datenbank und Anhänge, verschlüsselt mit AES-256 und mit Prüfsumme. Aufbewahrung 30 Tage.
- **S3-Speicher:** Liegen Anhänge dort statt im Volume, sind sie **nicht** Teil der Sicherung und müssen getrennt gesichert werden.
- **Zweiter Ort:** Die Kopie auf ein anderes System ist selbst einzurichten.
- **Löschungen:** Eine Sicherung enthält auch inzwischen gelöschte Personendaten. Nach dem Zurückspielen die Löschungen wiederholen, siehe [Dokumente](module/dokumente.md).
- **Getrennt aufbewahren:** `infra/.env` mit Passphrase und `APP_ENCRYPTION_KEY`. Ohne den Schlüssel sind Zwei-Faktor-Einrichtungen, das Postfach-Kennwort und Zugänge zu angebundenen Diensten verloren, ohne Passphrase die Sicherung.
- **Vorschlag:** höchstens 24 Stunden Datenverlust (RPO), Wiederherstellung in 4 Stunden (RTO). Restore vierteljährlich üben.

## Notfall: Server verloren

1. Neuen Server nach dem Abschnitt „Umzug auf einen neuen Server“ der Anleitung vorbereiten, mit derselben `infra/.env`.
2. Neueste Sicherung mit `./nexora restore` zurückspielen.
3. `./nexora doctor` ausführen, anmelden, Stichprobe im Änderungsprotokoll und bei Anhängen, Prüflauf unter **Dokumente** starten.
4. DNS umstellen. Bei möglichem Datenabfluss die Meldefrist nach Art. 33 DSGVO (72 Stunden) beachten.

## Optionale Dienste

| Dienst | Einstellung | Stand in der Docker-Installation |
|---|---|---|
| Virenprüfung | `CLAMD_HOST` | nutzbar; ClamAV selbst bereitstellen |
| S3-Speicher | `S3_*` | nutzbar |
| E-Rechnungsprüfung | `EINVOICE_TOOLS_DIR`, `EINVOICE_JAVA` | **nicht nutzbar:** Abbild ohne Java, Variablen werden nicht durchgereicht |
| Mitteilungen an die App | `APNS_*` | Variablen werden nicht durchgereicht, nur über eine eigene `infra/compose.override.yaml` |
| Ziele im eigenen Netz für Webhooks | `OUTBOUND_PRIVATE_HOSTS` | wie zuvor |

## Überwachung

- `/healthz`: Prozess läuft. `/readyz`: Datenbank erreichbar und migriert. `/readyz` von außen überwachen.
- Logs sind JSON auf der Standardausgabe, ohne Suchbegriffe, Cookies oder Token. Einträge mit `level` ab 50 sind Fehler.
- Fehlgeschlagene Hintergrundaufträge stehen unter **Kommunikation**, fehlgeschlagene Abläufe unter **Automatische Abläufe**. Beides regelmäßig ansehen.
- `backup-auto` gilt nach 26 Stunden ohne Sicherung als ungesund (`./nexora status`).
- **Es gibt keine Alarmierung und kein Tracing** (Q-02). Bis dahin `/readyz` und den Zustand der Container von außen überwachen.
