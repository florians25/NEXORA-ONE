# Installation und Updates mit Docker

Alles läuft über ein Programm im Projektverzeichnis: `./nexora`. `./nexora help` zeigt alle Befehle.

## Voraussetzungen

- Linux-Server mit [Docker Engine](https://docs.docker.com/engine/install/) und Compose ab 2.20, dazu `git`
- mindestens 2 GB Arbeitsspeicher (zum Bauen und mit E-Rechnungsprüfung besser 4 GB) und 5 GB freier Speicherplatz
- der Benutzer darf Docker verwenden (Gruppe `docker` oder `sudo`; immer denselben Weg nehmen)
- für den Betrieb im Internet: eine Domain, die auf den Server zeigt, offene Ports 80 und 443
- für personenbezogene Daten: Anbieter in der EU mit AV-Vertrag

## Schnellstart

```bash
git clone https://github.com/florians25/nexora-one.git
cd nexora-one
./nexora install
```

Die Installation fragt nach Domain, Firmenname und Inhaber, erzeugt alle Passwörter selbst, baut die Anwendung
(beim ersten Mal mehrere Minuten) und zeigt am Ende einen **Einmal-Link**: öffnen, Passwort setzen, anmelden.

**Impressum und Datenschutz:** `IMPRINT_URL` und `PRIVACY_URL` in `infra/.env` auf Ihre eigenen Seiten setzen. Portal und Anmeldung zeigen die Links nur, wenn sie gesetzt sind.

**Danach sofort:** die Datei `infra/.env` an einen sicheren Ort außerhalb des Servers kopieren (Passwortmanager).
Ohne den darin stehenden Schlüssel und die Passphrase sind Sicherungen nicht lesbar und Zwei-Faktor-Einrichtungen verloren.

Ohne Rückfragen, zum Beispiel:

```bash
./nexora install --domain nexora.meinefirma.de --tenant-name "Meine Firma" --owner-name "Vorname Nachname" --owner-email chef@meinefirma.de --yes
```

**Nur ausprobieren** (ohne Domain): `./nexora install --local`, dann <http://localhost:3000>. Von einem anderen
Rechner aus per SSH-Tunnel: `ssh -L 3000:localhost:3000 benutzer@server`.

Ein zweiter Aufruf von `install` ändert keine Passwörter und löscht nichts.

## TLS-Zertifikat

Mit `--domain` holt der mitgelieferte Proxy (Caddy) das Zertifikat selbst und erneuert es.

**Eigenes Zertifikat:** Datei `infra/Caddyfile.eigen` anlegen:

```
{$DOMAIN} {
	tls /certs/fullchain.pem /certs/privkey.pem
	encode zstd gzip
	reverse_proxy app:3000
}
```

und `infra/compose.override.yaml`:

```yaml
services:
  proxy:
    volumes:
      - ./Caddyfile.eigen:/etc/caddy/Caddyfile:ro
      - /etc/nexora-certs:/certs:ro
```

Die Zertifikatsdateien müssen `root` gehören (der Proxy hat keine Sonderrechte). Danach `./nexora start`.

## Hinter einem vorhandenen Reverse Proxy

```bash
./nexora install --behind-proxy nexora.meinefirma.de --port 3000
```

Die Anwendung hört dann nur auf `127.0.0.1:3000`; der mitgelieferte Proxy bleibt aus. Beispiel für nginx
(TLS richtet Ihr Proxy ein, die Adresse muss `https` sein):

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    client_max_body_size 30m;   # etwas mehr als ATTACHMENT_MAX_MB
}
```

Läuft Ihr Proxy auf einem anderen Rechner, in `infra/.env` `APP_BIND` auf die interne Adresse setzen und den Port
mit der Firewall nur für den Proxy öffnen. Die Anwendung vertraut Proxy-Angaben nur aus privaten Netzen.

## Update

```bash
./nexora update
```

Das passiert der Reihe nach: neuen Stand holen, Abbild bauen (die Anwendung läuft so lange weiter), anhalten,
**sichern**, Datenbank anpassen, starten, Gesundheit prüfen. Eine bestimmte Version: `./nexora update 1.2.0`.

**Wenn etwas schiefgeht**, meldet das Skript, was passiert ist, und legt ein Protokoll in `infra/backups` ab.

| Ende | Bedeutung |
|---|---|
| Exit 5 | Die vorherige Version läuft wieder, die Daten sind unverändert. Nichts zu tun. |
| Exit 6 | Die Datenbank war schon umgestellt. Die Anwendung steht. Der angezeigte Befehl `./nexora restore …` stellt den Stand von vor dem Update her. |

Wer ohne Aufsicht aktualisiert, kann mit `./nexora update --restore-on-failure` das Rückspielen vorab erlauben.
Eine ältere Anwendung startet nie auf einer neueren Datenbank.

## Zurück zu einem früheren Stand

Hat eine neue Version die Datenbank umgestellt, geht der Weg zurück nur mit der Sicherung von davor.
**Alles, was seitdem eingegeben wurde, geht dabei verloren.** Jedes Update legt diese Sicherung selbst an.

```bash
git checkout v1.1.0
./nexora restore infra/backups/<sicherung-von-vor-dem-update>.dump.gpg --version 1.1.0
```

Zum normalen Ablauf zurück später mit `git checkout main` und `./nexora update`.

## Sicherung

```bash
./nexora backup
./nexora restore infra/backups/nexora-20270101T023000Z.dump.gpg
```

Je Sicherung entstehen drei mit AES-256 verschlüsselte Dateien (Datenbank `*.dump.gpg`, Anhänge
`*.files.tar.gpg`, Löschliste `*.erasures.gpg`) mit Prüfsummen. Bei der Installation ist die **tägliche Sicherung** eingeschaltet
(`AUTOBACKUP=1`, `BACKUP_TIME=02:30` in UTC, Aufbewahrung `BACKUP_KEEP_DAYS=30`).

**Sicherungen auf dem Server allein genügen nicht.** Einen zweiten Ort einrichten:

**SFTP** (Server oder Speicher mit SSH-Zugang). In `infra/.env`:

```
OFFSITE_TYPE=sftp
OFFSITE_SFTP_HOST=anderer-server.example
OFFSITE_SFTP_USER=sicherung
OFFSITE_SFTP_PATH=nexora
```

Dann `./nexora offsite setup`: legt einen Schlüssel an und zeigt den Fingerabdruck des Zielservers. Mit den Angaben
des Anbieters vergleichen und den angezeigten öffentlichen Schlüssel dort hinterlegen. Ohne bestätigten Hostschlüssel
wird nichts übertragen.

**S3-kompatibler Speicher:** `OFFSITE_TYPE=s3`, dazu `OFFSITE_S3_ENDPOINT`, `OFFSITE_S3_REGION`, `OFFSITE_S3_BUCKET`,
`OFFSITE_S3_ACCESS_KEY` und `OFFSITE_S3_SECRET_KEY`. Der Bucket muss vorhanden sein.

Danach prüfen und einschalten:

```bash
./nexora offsite test
./nexora start
```

Ab jetzt folgt jeder neuen Sicherung eine Kopie. Dort bleiben Sicherungen `OFFSITE_KEEP_DAYS=90` Tage (0 = immer), die
neuesten 7 in jedem Fall. Zurückholen: `./nexora offsite list`, dann `./nexora offsite fetch <nexora-….dump.gpg>`.
Bricht das ab, bleibt eine Datei `*.part` liegen; ein neuer Aufruf überschreibt sie.

Nach dem Zurückspielen nennt `restore`, wie viele **Personenlöschungen** zu wiederholen sind (Datenschutzzentrale → Löschfristen).

Restore mindestens vierteljährlich auf einem Testrechner üben (wie beim Umzug).

## Umzug auf einen neuen Server

1. Auf dem alten Server: `./nexora backup`, dann `./nexora stop`.
2. Auf dem neuen Server das Projekt in **derselben Version** holen, `infra/.env` und alle Dateien der Sicherung kopieren.
3. In der kopierten `infra/.env` die Zeile `NEXORA_VERSION=…` löschen.
4. `./nexora install --no-tenant`, dann `./nexora restore /pfad/zur/datei.dump.gpg`.
5. Anmelden, Stichprobe prüfen, DNS umstellen.

## Vorhandene Installation übernehmen (bisher `docker compose` von Hand)

`git pull`, dann einmal `./nexora install`. `infra/.env`, Passwörter und Daten bleiben; vorher wird gesichert.
Tägliche Sicherung dabei abschalten: `./nexora install --no-autobackup`.

## E-Mail und Anhänge

- **E-Mail** richtet der Inhaber in der Anwendung unter „Kommunikation“ ein (SMTP und IMAP mit Benutzer und Kennwort).
  Vorher wird nichts versendet. Die Firewall des Servers muss ausgehend Port 465 oder 587 und 993 erlauben.
  Nach einem Wechsel der Domain die Einstellungen dort neu sichern: bis dahin ruhen Versand und Abruf. So
  verschickt auch eine Testkopie der Datenbank unter anderer Adresse nichts.
- **USt-IdNr. abfragen:** ausgehend `https://api.evatr.vies.bzst.de` erlauben und die eigene USt-IdNr. in den Finanzeinstellungen hinterlegen.
- **Anhänge** liegen im Volume `files` und sind Teil der Sicherung. Größte Datei: `ATTACHMENT_MAX_MB` (Standard 25).
- **S3-Speicher** (optional): `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`. `./nexora`
  sichert diese Dateien mit und braucht dafür örtlich Platz für einen Abgleich und je Sicherung eine weitere Kopie. Bei sehr
  großen Beständen mit `S3_BACKUP=off` abschalten und beim Speicheranbieter sichern. Ein Umstieg vom Volume auf S3 verschiebt vorhandene Dateien nicht; sie bleiben lesbar.
- **Virenprüfung** (optional): `CLAMD_HOST` und `CLAMD_PORT` eines eigenen clamd. Ohne sie gelten Dateien als ungeprüft.
- **E-Rechnungsprüfung** mit KoSIT und veraPDF ist im Abbild enthalten. Beim ersten Bauen werden die Werkzeuge in festen
  Versionen von GitHub und Maven geladen. Ohne sie bauen: `EINVOICE_CHECK=off`; die Oberfläche weist die fehlende Prüfung dann aus.
- **Arbeitsspeicher der Anwendung:** `APP_MEMORY` (Standard `1536m`).
- **Webhooks ins eigene Netz:** `OUTBOUND_PRIVATE_HOSTS`, `name:port` durch Komma getrennt. Sonst sind interne Ziele gesperrt.
- **Mitteilungen an die iPhone-App:** `APNS_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_TOPIC` → [iOS-App](module/ios.md)

Alle Werte kommen in `infra/.env`, danach `./nexora start`.

## Fertige Abbilder

Der Standardweg baut auf dem Server. Sobald Versionen veröffentlicht sind (noch ist keine veröffentlicht),
kann stattdessen ein fertiges Abbild geladen werden:

```bash
./nexora install --from-registry --version 1.0.0
./nexora update 1.1.0
```

## PostgreSQL-Hauptversion wechseln

Nur wenn eine Nexora-Version das verlangt; geprüft ist PostgreSQL 17. Das alte Datenvolume bleibt als Rückweg erhalten.

1. `./nexora backup` und `./nexora stop`
2. In `infra/.env` `PG_MAJOR=<neu>` und `DB_VOLUME_SUFFIX=_pg<neu>` setzen
3. `./nexora restore <soeben erstellte Sicherung>`

PostgreSQL 18 erwartet die Daten an einem anderen Ort im Container. Das braucht zusätzlich eine angepasste
`compose.yaml` und darf nicht allein über `PG_MAJOR` versucht werden.

## Fehlerhilfe

Zuerst `./nexora doctor`, dann `./nexora status` und `./nexora logs app`.

| Meldung oder Problem | Abhilfe |
|---|---|
| Docker läuft nicht / keine Berechtigung | `sudo systemctl start docker`; Benutzer in die Gruppe `docker` aufnehmen und neu anmelden |
| Port 80 oder 443 belegt | anderes Programm beenden oder `--behind-proxy` verwenden |
| Zertifikat wird nicht ausgestellt | DNS zeigt auf den Server? Ports 80/443 von außen offen? `./nexora logs proxy` |
| Bauen bricht ab (Speicher) | Swap einrichten oder mehr RAM; `docker image prune` schafft Platz |
| „Datenbank ist neuer als diese Anwendung“ | `./nexora update` oder passende Sicherung zurückspielen |
| Zugang verloren | `./nexora admin reset-access --email chef@meinefirma.de` |
| „Volume existiert, aber infra/.env fehlt“ | die gesicherte `infra/.env` zurückkopieren |

## Entfernen

`./nexora uninstall` entfernt die Dienste, Daten bleiben. Endgültig löschen nur mit
`./nexora uninstall --delete-data --confirm LOESCHEN` (Sicherungen und `infra/.env` bleiben liegen).

## Überwachung

Störungen (Sicherung, zweiter Ort, Aufgaben, Speicher, E-Mail) erscheinen in der Glocke und per E-Mail, der Stand unter
Verwaltung → „Systemzustand“ und in `./nexora status`. Damit eine Meldung auch bei stehender Anwendung ankommt, in `infra/.env`:

```
ALERT_WEBHOOK_URL=https://…   # erhält je Störung und Entwarnung ein JSON, auch für Slack und Mattermost lesbar
ALERT_PING_URL=https://…      # Totmannschalter: bleibt der regelmäßige Aufruf aus, meldet sich der gewählte Dienst
```

Danach `./nexora start` und `./nexora alarm-test`. Ziele im eigenen Netz zusätzlich in `OUTBOUND_PRIVATE_HOSTS` eintragen (`name:port`).

**Kennzahlen für Prometheus** sind ab Werk aus. Einschalten in `infra/.env`, danach `./nexora start`:

```
METRICS_TOKEN=…               # mindestens 32 Zeichen, z. B. openssl rand -hex 32
METRICS_BIND=127.0.0.1        # andere Adresse nur in einem vertrauenswürdigen Netz: der Abruf ist unverschlüsselt
METRICS_PORT=9464
```

Prüfen: `curl -H "Authorization: Bearer …" http://127.0.0.1:9464/metrics`. Der TLS-Proxy reicht diesen Anschluss nicht weiter.
`SLOW_REQUEST_MS` (1000) und `SLOW_QUERY_MS` (500) bestimmen, ab wann Langsames im Protokoll steht; 0 schaltet ab.

`/healthz` (Prozess läuft) und `/readyz` (Datenbank erreichbar und migriert) von außen überwachen. Die installierte
Version steht in `./nexora version` und angemeldet unter Benutzermenü → „Über Nexora One“. Die Anwendung fragt
nicht selbst nach Updates und meldet nichts an den Hersteller.
