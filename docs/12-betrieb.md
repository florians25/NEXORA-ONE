# Betrieb

## Installation auf einem Server

Voraussetzungen: Linux mit Docker Compose, eine Domain, die auf den Server zeigt, offene Ports 80 und 443. Für personenbezogene Daten einen Anbieter in der EU mit AV-Vertrag wählen.

```bash
cp infra/.env.example infra/.env
```

Werte eintragen, dann:

```bash
docker compose -f infra/compose.yaml up -d --build
```

Ersten Mandanten anlegen; der Befehl gibt einen Einmal-Link aus:

```bash
docker compose -f infra/compose.yaml run --rm admin create-tenant --name "Meine Firma" --user "Vorname Nachname" --email inhaber@example.org
```

Zugang verloren (setzt auch den zweiten Faktor zurück):

```bash
docker compose -f infra/compose.yaml run --rm admin reset-access --email inhaber@example.org
```

## Update

Vorher sichern. Migrationen laufen automatisch vor dem Start der Anwendung.

```bash
git pull && docker compose -f infra/compose.yaml up -d --build
```

## Backup und Wiederherstellung

Sichern (Ziel ist `infra/backups`, änderbar mit `BACKUP_DIR` in `infra/.env`):

```bash
docker compose -f infra/compose.yaml run --rm backup
```

Wiederherstellen, nur in eine leere Datenbank möglich:

```bash
docker compose -f infra/compose.yaml run --rm backup restore.sh /backups/DATEINAME.dump.gpg
```

Die Sicherung ist mit AES-256 verschlüsselt und hat eine Prüfsumme; Dateien älter als 30 Tage werden gelöscht. Ohne Docker laufen `infra/backup.sh` und `infra/restore.sh` direkt, mit `pg_dump` mindestens in der Serverversion und `gpg`.

- **Zeitplan:** täglich per Cron oder systemd-Timer, danach Kopie an einen zweiten Ort. Beides ist noch einzurichten.
- **Getrennt aufbewahren:** Passphrase und `APP_ENCRYPTION_KEY`. Ohne den Schlüssel sind Zwei-Faktor-Einrichtungen verloren, ohne Passphrase das Backup.
- **Vorschlag:** höchstens 24 Stunden Datenverlust (RPO), Wiederherstellung in 4 Stunden (RTO). Restore vierteljährlich üben.

## Notfall: Server verloren

1. Neuen Server mit demselben Stand des Repositorys und derselben `infra/.env` vorbereiten.
2. Nur die Datenbank starten: `docker compose -f infra/compose.yaml up -d db`.
3. Neueste Sicherung nach `infra/backups` kopieren und wie oben wiederherstellen.
4. Alles mit `up -d --build` starten, `/readyz` prüfen, anmelden, Stichprobe im Änderungsprotokoll kontrollieren.
5. DNS umstellen. Bei möglichem Datenabfluss die Meldefrist nach Art. 33 DSGVO (72 Stunden) beachten.

## Überwachung

- `/healthz`: Prozess läuft. `/readyz`: Datenbank erreichbar und migriert. `/readyz` von außen überwachen.
- Logs sind JSON auf der Standardausgabe, ohne Suchbegriffe, Cookies oder Token. Einträge mit `level` ab 50 sind Fehler.
- Tracing und Alarmierung sind noch nicht enthalten (Q-02).
