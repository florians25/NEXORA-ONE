# Betrieb

Installation, Update, Rückkehr zu einem früheren Stand, Sicherung und Umzug beschreibt die [Installationsanleitung](installation.md). Alle Aufgaben laufen über `./nexora`:

| Aufgabe | Befehl |
|---|---|
| Update mit Sicherung und Migration | `./nexora update` |
| Sofort sichern | `./nexora backup` |
| Zustand und Selbsttest | `./nexora status`, `./nexora doctor` |
| Zugang verloren (setzt auch den zweiten Faktor zurück) | `./nexora admin reset-access --email inhaber@example.org` |

## Sicherungskonzept

- Der Dienst `backup` sichert täglich Datenbank und Anhänge, verschlüsselt mit AES-256 und mit Prüfsumme.
- **Zweiter Ort:** Die Kopie auf ein anderes System ist selbst einzurichten.
- **Getrennt aufbewahren:** `infra/.env` mit Passphrase und `APP_ENCRYPTION_KEY`. Ohne den Schlüssel sind Zwei-Faktor-Einrichtungen und das Postfach-Kennwort verloren, ohne Passphrase die Sicherung.
- **Vorschlag:** höchstens 24 Stunden Datenverlust (RPO), Wiederherstellung in 4 Stunden (RTO). Restore vierteljährlich üben.

## Notfall: Server verloren

1. Neuen Server nach dem Abschnitt „Umzug auf einen neuen Server“ der Anleitung vorbereiten, mit derselben `infra/.env`.
2. Neueste Sicherung mit `./nexora restore` zurückspielen.
3. `./nexora doctor` ausführen, anmelden, Stichprobe im Änderungsprotokoll und bei Anhängen.
4. DNS umstellen. Bei möglichem Datenabfluss die Meldefrist nach Art. 33 DSGVO (72 Stunden) beachten.

## Überwachung

- `/healthz`: Prozess läuft. `/readyz`: Datenbank erreichbar und migriert. `/readyz` von außen überwachen.
- Logs sind JSON auf der Standardausgabe, ohne Suchbegriffe, Cookies oder Token. Einträge mit `level` ab 50 sind Fehler.
- Tracing und Alarmierung sind noch nicht enthalten (Q-02).
