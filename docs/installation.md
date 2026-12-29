# Installation und Updates

## Schnellstart auf Debian oder Ubuntu

Auf einem frischen Server (Debian 12 oder 13, Ubuntu 22.04 oder 24.04) genügt ein Befehl:

```bash
sudo bash -c "$(curl -fsSL https://raw.githubusercontent.com/florians25/nexora-one/HEAD/install.sh)"
```

Er richtet Docker aus der offiziellen Paketquelle ein (vorhandenes Docker bleibt unverändert), holt Nexora One nach
`/opt/nexora`, legt den Befehl `nexora` an und startet den **Installationsassistenten**. Der fragt in drei Schritten:

1. Wie erreichbar? Hinter einem Proxy Manager (empfohlen), ohne Proxy mit automatischem HTTPS oder nur zum Ausprobieren.
   Dabei zeigt er, welche [Ports](#ports) frei sind, und schlägt je einen für Anwendung und Kundenportal vor.
2. Firma, Ihr Name und Ihre E-Mail-Adresse
3. Jede Nacht sichern?

Am Ende steht ein **Einmal-Link**: öffnen, Passwort setzen, anmelden. Bis zur Zusammenfassung wird nichts eingerichtet.
Bricht die Installation ab, denselben Befehl noch einmal ausführen.

**Neue Version einspielen:**

```bash
sudo nexora update
```

**Danach sofort:** die Datei `/opt/nexora/infra/.env` an einen sicheren Ort außerhalb des Servers kopieren (Passwortmanager).
Ohne den darin stehenden Schlüssel und die Passphrase sind Sicherungen nicht lesbar und Zwei-Faktor-Einrichtungen verloren.

Ohne Rückfragen, zum Beispiel aus einem Skript:

```bash
sudo bash -c "$(curl -fsSL https://raw.githubusercontent.com/florians25/nexora-one/HEAD/install.sh)" -- --behind-proxy service.meinefirma.de --portal-domain portal.meinefirma.de --tenant-name "Meine Firma" --owner-name "Vorname Nachname" --owner-email chef@meinefirma.de --yes
```

In dieser Anleitung steht überall `./nexora` für den Aufruf im Projektverzeichnis. Nach der Installation mit `install.sh`
heißt es stattdessen `sudo nexora`, egal in welchem Verzeichnis. `nexora help` zeigt alle Befehle.

## Voraussetzungen

- Debian oder Ubuntu wie oben, oder ein anderer Linux-Server mit [Docker Engine](https://docs.docker.com/engine/install/) und Compose ab 2.20, dazu `git`
- mindestens 2 GB Arbeitsspeicher (zum Bauen und mit E-Rechnungsprüfung besser 4 GB) und 5 GB freier Speicherplatz
- der Benutzer darf Docker verwenden (Gruppe `docker` oder `sudo`; immer denselben Weg nehmen)
- für den Betrieb im Internet: eine Domain und ein Proxy Manager oder offene Ports 80 und 443; mit getrenntem Kundenportal zwei Domains
- für personenbezogene Daten: Anbieter in der EU mit AV-Vertrag

## Von Hand mit vorhandenem Docker

```bash
git clone https://github.com/florians25/nexora-one.git
cd nexora-one
./nexora install
```

Auch hier fragt der Assistent; alle Passwörter erzeugt er selbst. Der erste Bau dauert mehrere Minuten.

**Impressum und Datenschutz:** `IMPRINT_URL` und `PRIVACY_URL` in `infra/.env` auf Ihre eigenen Seiten setzen. Portal und Anmeldung zeigen die Links nur, wenn sie gesetzt sind.

Ohne Rückfragen, zum Beispiel:

```bash
./nexora install --domain nexora.meinefirma.de --tenant-name "Meine Firma" --owner-name "Vorname Nachname" --owner-email chef@meinefirma.de --yes
```

**Nur ausprobieren** (ohne Domain): `./nexora install --local`, dann <http://localhost:3000>, Kundenportal unter <http://localhost:3001>. Von einem anderen
Rechner aus per SSH-Tunnel: `ssh -L 3000:localhost:3000 benutzer@server`.

Ein zweiter Aufruf von `install` ändert keine Passwörter und löscht nichts.

## Ports

Belegte und freie Ports zeigen, auch schon vor der Installation:

```bash
sudo nexora ports
```

| Betriebsart | Ports | wenn belegt |
|---|---|---|
| Hinter einem Proxy Manager, nur zum Ausprobieren | 3000 Anwendung, 3001 Kundenportal | Die nächsten freien sind vorgeschlagen. |
| Ohne Proxy, eigene Domain | 80 und 443 | Der Assistent empfiehlt den Betrieb hinter dem vorhandenen Webserver. Oder er nimmt freie Ports ab 8080 und 8443; dann muss Ihr Router 80 und 443 dorthin leiten, sonst gibt es kein Zertifikat. |

Ohne Rückfragen (`--yes`) nimmt die Installation hinter einem Proxy und bei `--local` selbst die nächsten freien Ports und nennt sie.
Ist ein ausdrücklich gewünschter Port (`--port`, `--portal-port`) belegt, bricht sie ab und nennt einen freien.
Nachträglich ändern: `APP_PORT` und `PORTAL_PORT` in `infra/.env`, bei „nur zum Ausprobieren“ auch in `PUBLIC_URL` und `PORTAL_URL`, danach `./nexora start`.

## TLS-Zertifikat

Mit `--domain` holt der mitgelieferte Proxy (Caddy) das Zertifikat selbst und erneuert es.

**Eigenes Zertifikat:** Datei `infra/Caddyfile.eigen` anlegen:

```
import /etc/caddy/wartung.caddy

{$DOMAIN} {
	tls /certs/fullchain.pem /certs/privkey.pem
	encode zstd gzip
	reverse_proxy app:3000
	handle_errors 502 503 504 {
		import wartung
	}
}
```

Die Zeilen mit `wartung` zeigen während eines Updates die Wartungsseite. Ohne sie sehen Besucher nur eine leere Fehlerseite.

und `infra/compose.override.yaml`:

```yaml
services:
  proxy:
    volumes:
      - ./Caddyfile.eigen:/etc/caddy/Caddyfile:ro
      - /etc/nexora-certs:/certs:ro
```

Die Zertifikatsdateien müssen `root` gehören (der Proxy hat keine Sonderrechte). Danach `./nexora start`.

## Hinter einem Proxy Manager oder Reverse Proxy

Der Assistent fragt zwei Domains ab, eine für Ihr Team und eine für das Kundenportal, und zeigt am Ende, was einzutragen ist. Ohne Rückfragen:

```bash
./nexora install --behind-proxy service.meinefirma.de --portal-domain portal.meinefirma.de
```

**Nginx Proxy Manager:** zwei „Proxy Hosts“ anlegen, die Werte nennt die Installation (später: `./nexora portal status`).

| Domain | Schema | Forward Hostname | Port |
|---|---|---|---|
| service.meinefirma.de | http | 172.17.0.1 | 3000 |
| portal.meinefirma.de | http | 172.17.0.1 | 3001 |

Bei beiden unter „SSL“ ein Zertifikat anfordern und „Force SSL“ einschalten. Unter „Advanced“ `client_max_body_size 30m;` eintragen, sonst scheitern größere Dateien.

**Auf welcher Adresse die Ports offen sind** (`--bind` oder `APP_BIND` in `infra/.env`):

| Der Proxy läuft … | Adresse | |
|---|---|---|
| in Docker auf diesem Server | `172.17.0.1` | `127.0.0.1` wäre für ihn sein eigener Container. Von außen ist die Adresse nicht erreichbar. |
| direkt auf diesem Server | `127.0.0.1` | |
| auf einem anderen Rechner | `0.0.0.0` | Die Ports sind im ganzen Netz offen, auch an `ufw` vorbei. Nie im Router freigeben. Besser die interne Adresse des Servers eintragen. |

Einen Proxy in Docker erkennt die Installation am Namen seines Abbilds. Sonst fragt der Assistent, ohne Rückfragen gilt `127.0.0.1`.

Beispiel für nginx (TLS richtet Ihr Proxy ein, die Adresse muss `https` sein; für das Portal dasselbe mit Port 3001):

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    client_max_body_size 30m;   # etwas mehr als ATTACHMENT_MAX_MB
}
```

Die Anwendung vertraut Proxy-Angaben nur aus privaten Netzen. **Steht der Proxy auf einem anderen Server mit öffentlicher Adresse**, gehören diese Zeilen in `infra/.env`, danach `sudo nexora start`:

```bash
APP_BIND=0.0.0.0
TRUST_PROXY=uniquelocal,203.0.113.10   # Adresse des Proxy-Servers; sonst steht in den Protokollen der Proxy statt der Besucher
```

Die beiden Ports in der Firewall des Hosters nur für die Adresse des Proxys freigeben: Die Strecke zwischen den Servern ist unverschlüsselt. `ufw` hilft hier nicht, Docker geht daran vorbei.

## Kundenportal getrennt betreiben

Mit eigener Domain läuft das Kundenportal als eigener Container. Er kennt weder Datenbank noch Schlüssel und reicht nur
eine feste Liste von API-Aufrufen an die Anwendung weiter. Kunden melden sich nur dort an, Ihr Team nur in der Anwendung.
Die Anwendung selbst muss dann nicht aus dem Internet erreichbar sein: Ihre Domain können Sie auf Firmennetz oder VPN
beschränken. Dann erreichen allerdings auch iPhone-App, Kalender-Abo und der Meldungseingang sie nur von dort.

Neue Installationen richten das gleich ein. Bei einer vorhandenen nach dem Update:

```bash
sudo nexora portal on --domain portal.meinefirma.de
```

Zurück unter `/portal/` geht es mit `nexora portal off`. Beim Umstellen beachten:

- Kunden melden sich einmal neu an. Alte Links leitet die Anwendung um, solange sie erreichbar ist.
- Passkeys gelten nur für eine Domain. Kunden richten sie unter der neuen Adresse neu ein; Passwort und Codes gelten weiter.
- Firmenanmeldung für Kunden: Beim Anbieter die zweite Umleitungsadresse eintragen. Sie steht in den Einstellungen zur Firmenanmeldung.

Ohne Proxy (`--domain`) geht es genauso: Der mitgelieferte Proxy holt für beide Domains ein Zertifikat, einen eigenen Port braucht das Portal dann nicht. Auch die zweite Domain muss auf den Server zeigen. Ohne `--portal-domain` liegt das Portal wie bisher unter `/portal/`.

## Kasse unter eigener Adresse

Die [Kasse](module/kasse.md) liegt unter `/kasse/`. Mit eigener Adresse läuft sie als eigener Container ohne Zugang zu Datenbank und Schlüsseln:

```bash
sudo nexora pos on --domain kasse.meinefirma.de
```

Mit Proxy Manager danach den Eintrag anlegen, den der Befehl zeigt. `nexora pos status` zeigt Adresse und Port, `nexora pos off` geht zurück zu `/kasse/`. Passkeys gelten dort nicht, das Team meldet sich mit Passwort und Code an.

## Update

```bash
./nexora update
```

Das passiert der Reihe nach: neuen Stand holen, Abbild bauen (die Anwendung läuft so lange weiter), anhalten,
**sichern**, Datenbank anpassen, starten, Gesundheit prüfen. Gibt es nichts Neues, bleibt alles unangetastet.
Reißt die SSH-Verbindung ab, läuft das Update trotzdem zu Ende. Danach werden alte Versionen entfernt; die laufende, die
vorherige und insgesamt die drei neuesten bleiben für den Rückweg liegen.

| Befehl | Wirkung |
|---|---|
| `./nexora update --check` | nur nachsehen, was neu ist |
| `./nexora update --in 15` | alle Angemeldeten 15 Minuten vorher warnen, dann umstellen |
| `./nexora update --message "Neue Rechnungsvorlagen"` | eigener Zusatz in Warnung und Wartungsseite |
| `./nexora update 1.2.0` | eine bestimmte Version |

**Wenn etwas schiefgeht**, meldet das Skript, was passiert ist, und legt ein Protokoll in `infra/backups` ab.

| Ende | Bedeutung |
|---|---|
| Exit 5 | Die vorherige Version läuft wieder, die Daten sind unverändert. Nichts zu tun. |
| Exit 6 | Die Datenbank war schon umgestellt. Die Anwendung steht. Der angezeigte Befehl `./nexora restore …` stellt den Stand von vor dem Update her. |

Wer ohne Aufsicht aktualisiert, kann mit `./nexora update --restore-on-failure` das Rückspielen vorab erlauben.
Eine ältere Anwendung startet nie auf einer neueren Datenbank.

## Was Benutzer während Wartung und Störung sehen

| Lage | Interne Anwendung und Kundenportal |
|---|---|
| Wartung angekündigt oder Update wird gebaut | gelbe Warnleiste mit Uhrzeit, auch auf der Anmeldeseite, spätestens nach einer Minute |
| Wartung läuft, Seite war offen | Wartefenster; Eingaben bleiben stehen, danach geht es von selbst weiter |
| Wartung läuft, Seite wird neu geöffnet | Wartungsseite mit dem laufenden Schritt; sie öffnet die Anwendung von selbst |
| Neue Version läuft | Bitte, die offene Seite neu zu laden |
| Störung ohne Wartung | „Gerade nicht erreichbar“ statt „Wartung“ |
| Interner Fehler, falscher oder abgelaufener Link | verständliche Fehlerseite; bei internen Fehlern mit Nummer, die auch im Protokoll steht (`./nexora logs app`) |

Was beim Absenden in die Unterbrechung fällt, wiederholt die Oberfläche nie von selbst, sondern bittet darum, es zu prüfen.
Beim Austausch der Container ist der Anschluss für einige Sekunden ganz zu; offene Seiten überbrücken das.

Wartung von Hand, etwa für Arbeiten am Server:

```bash
./nexora maintenance announce "22:00" --message "Umzug auf einen neuen Server"
./nexora maintenance on
./nexora maintenance off
```

`announce` warnt nur; die Uhrzeit gilt in der Zeitzone des Servers. Beginnen müssen Sie die Wartung selbst mit `on`.
Die Betriebsüberwachung meldet in dieser Zeit keinen Ausfall. Nach zwei Stunden tut sie es wieder, falls die Wartung vergessen wurde.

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
| Proxy meldet 502 oder 504 | Er erreicht Nexora One nicht. Vom Proxy-Server aus prüfen: `curl -m 5 http://ADRESSE:PORT/readyz`. Steht er auf einem anderen Server, `APP_BIND` und Firewall prüfen: [Hinter einem Proxy](#hinter-einem-proxy-manager-oder-reverse-proxy) |
| Port belegt | siehe [Ports](#ports) |
| Zertifikat wird nicht ausgestellt | DNS zeigt auf den Server? Ports 80/443 von außen offen? `./nexora logs proxy` |
| Bauen bricht ab (Speicher) | Swap einrichten oder mehr RAM; `./nexora cleanup` entfernt alte Versionen |
| „all predefined address pools have been fully subnetted“ | Docker hat wegen vieler anderer Netze keinen Adressbereich mehr frei. Nexora One nimmt dann selbst einen freien; bei einer Fassung vor dem 29.12.2026: `cd /opt/nexora && sudo git pull && sudo nexora install`. Eigener Bereich: `DOCKER_SUBNET=10.201.0` in `infra/.env` |
| Der Assistent reagiert nicht auf Tasten | mit Strg + C abbrechen und direkt starten: `sudo nexora install`; als reiner Text: `sudo env NEXORA_PLAIN=1 nexora install` |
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
`REQUESTS_PER_MINUTE` (1200) begrenzt Anfragen je Internetadresse. Ein Büro teilt sich meist eine; erscheint dort „Zu viele Anfragen“, den Wert erhöhen. Anmeldung und andere heikle Wege haben eigene, feste Grenzen.

`/healthz` (Prozess läuft) und `/readyz` (Datenbank erreichbar und migriert) von außen überwachen. Die installierte
Version steht in `./nexora version` und angemeldet unter Benutzermenü → „Über Nexora One“. Die Anwendung fragt
nicht selbst nach Updates und meldet nichts an den Hersteller.
