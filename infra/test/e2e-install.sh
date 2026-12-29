#!/usr/bin/env bash
# Prüft Installation, Übernahme, Update, Rückkehr, Sicherung und Umzug mit echten Containern.
# Aufruf: infra/test/e2e-install.sh   (braucht Docker, git, curl; arbeitet in einem Wegwerf-Verzeichnis)
#   TEST_PROJECT (nexora-ops-test)  BASE_PORT (3115; belegt BASE_PORT bis BASE_PORT+4)
#   NEXORA_COMPOSE_EXTRA  zusätzliche Compose-Datei, z. B. für eigene Build-Einstellungen
#   OLD_REF               optional: Git-Stand, aus dem die "alte" Installation gebaut wird
set -euo pipefail

SRC=$(cd "$(dirname "$0")/../.." && pwd)
P=${TEST_PROJECT:-nexora-ops-test}
PORT=${BASE_PORT:-3115}
HTTPS=$((PORT + 1))
PORT_B=$((PORT + 2))
HTTP=$((PORT + 3))
WORK=$(mktemp -d)
PASSWORD='Umzug-Test-Passwort-2026!'
export NEXORA_MIN_FREE_MB=${NEXORA_MIN_FREE_MB:-2000} NEXORA_HEALTH_TIMEOUT=${NEXORA_HEALTH_TIMEOUT:-120}
unset COMPOSE_PROJECT_NAME

step() { printf '\n######## %s (nach %ss)\n' "$*" "$SECONDS"; }
die() { printf 'TEST FEHLGESCHLAGEN: %s\n' "$*" >&2; exit 1; }
check() { local what=$1; shift; "$@" >/dev/null || die "$what"; printf 'ok: %s\n' "$what"; }
expect_exit() { # <Code> <Beschreibung> <Befehl...>
  local want=$1 what=$2 got=0
  shift 2
  "$@" || got=$?
  [ "$got" = "$want" ] || die "$what: Exit $got statt $want"
  printf 'ok: %s (Exit %s)\n' "$what" "$got"
}
remove_project() { # nur Container, Volumes, Netze und Abbilder dieses Tests
  local project=$1 ids
  ids=$(docker ps -aq --filter "label=com.docker.compose.project=$project")
  # shellcheck disable=SC2086
  [ -z "$ids" ] || docker rm -f $ids >/dev/null
  ids=$(docker volume ls -q --filter "label=com.docker.compose.project=$project")
  # shellcheck disable=SC2086
  [ -z "$ids" ] || docker volume rm $ids >/dev/null
  ids=$(docker network ls -q --filter "label=com.docker.compose.project=$project")
  # shellcheck disable=SC2086
  [ -z "$ids" ] || docker network rm $ids >/dev/null
  ids=$(docker image ls --format '{{.Repository}}:{{.Tag}}' "$project")
  # shellcheck disable=SC2086
  [ -z "$ids" ] || docker image rm $ids >/dev/null 2>&1 || true
}
remove_peers() { docker rm -f "$P-ziel" "$P-haken" "$P-s3" >/dev/null 2>&1 || true; }
cleanup() {
  local code=$?
  if [ "$code" != 0 ]; then
    for c in $(docker ps -aq --filter "label=com.docker.compose.project=$P"); do
      docker inspect --format '== {{.Name}} {{.State.Status}}' "$c"
      docker logs --tail 25 "$c" 2>&1 || true
    done
  fi
  remove_peers
  remove_project "$P"
  remove_project "$P-b"
  rm -rf "$WORK"
  exit "$code"
}
trap cleanup EXIT
remove_project "$P"
remove_project "$P-b"

copy_source() { # <Quelle> <Ziel>
  mkdir -p "$2"
  tar -C "$1" --exclude=node_modules --exclude=.git --exclude=.claude --exclude=dist --exclude=infra/.env --exclude=infra/backups --exclude=infra/offsite \
    --exclude=infra/compose.override.yaml --exclude=infra/.nexora.lock --exclude=infra/wartung/aktiv --exclude=infra/wartung/status.json -cf - . | tar -C "$2" -xf -
}
env_of() { sed -n "s/^$2=//p" "$1/infra/.env" | tail -n 1; }
secrets_of() { grep -E '^(DB_|APP_ENCRYPTION_KEY|BACKUP_PASSPHRASE)' "$1/infra/.env" | sort | sha256sum; }
dc() { # <Verzeichnis> <compose-Argumente>: direkter Zugriff auf die Dienste der Installation in <Verzeichnis>
  local dir=$1 args=(-f "$1/infra/compose.yaml")
  shift
  [ -z "${NEXORA_COMPOSE_EXTRA:-}" ] || args+=(-f "$NEXORA_COMPOSE_EXTRA")
  COMPOSE_PROJECT_NAME=$(env_of "$dir" COMPOSE_PROJECT_NAME) docker compose "${args[@]}" "$@"
}
sql() { dc "$1" exec -T db psql -U postgres -d nexora -Atc "$2" </dev/null; }

# ── HTTP ─────────────────────────────────────────────────────────────────────
BASE=""
CURL_OPTS=()
JAR="$WORK/cookies"
api() { curl -sS --fail-with-body --max-time 20 "${CURL_OPTS[@]}" -b "$JAR" -c "$JAR" "$@"; }
accept_invite() { # <Ausgabe mit Einmal-Link>
  local token
  token=$(printf '%s\n' "$1" | sed -n 's#.*/\#/invite/\([A-Za-z0-9_-]*\).*#\1#p' | head -n 1)
  [ -n "$token" ] || die "kein Einmal-Link in der Ausgabe"
  api -H 'content-type: application/json' -d "{\"token\":\"$token\",\"password\":\"$PASSWORD\"}" "$BASE/api/v1/auth/accept-invite" >/dev/null
}
login() {
  rm -f "$JAR"
  api -H 'content-type: application/json' -d "{\"email\":\"chef@example.org\",\"password\":\"$PASSWORD\"}" "$BASE/api/v1/auth/login" >/dev/null || die "Anmeldung an $BASE"
}
csrf() { api -D - -o /dev/null -H 'x-csrf-token: Fetch' "$BASE/api/v1/me" | tr -d '\r' | sed -n 's/^x-csrf-token: //Ip'; }
create_partner() {
  api -H "x-csrf-token: $(csrf)" -H 'content-type: application/json' -d "{\"Name\":\"$1\",\"IsCustomer\":true}" "$BASE/odata/v4/BusinessPartners" >/dev/null
}
# grep -q hinter einer Pipe bräche den Sender ab und ließe den Test mit pipefail zufällig scheitern
has_partner() { grep -q "$1" <<<"$(api "$BASE/odata/v4/BusinessPartners")"; }
running_version() { api "$BASE/api/v1/version" | sed -n 's/.*"version":"\([^"]*\)".*/\1/p'; }
data_intact() { # <erwartete Version>
  login
  check "Daten vorhanden" has_partner "Bestandskunde"
  check "Version $1 läuft" test "$(running_version)" = "$1"
}

# ── Wartungsanzeige ──────────────────────────────────────────────────────────
# Beobachtet die Anwendung von außen, bis die Datei "$WORK/stopp" entsteht
observe() {
  rm -f "$WORK/stopp" "$WORK/gesehen"
  while [ ! -e "$WORK/stopp" ]; do
    curl -s --max-time 2 ${CURL_OPTS[@]+"${CURL_OPTS[@]}"} -w ' SEITE:%{http_code}\n' "$BASE/" | tr -d '\n' | grep -oE '<title>[^<]*|SEITE:[0-9]+' | tr '\n' ' ' >>"$WORK/gesehen" || true
    curl -s --max-time 2 ${CURL_OPTS[@]+"${CURL_OPTS[@]}"} "$BASE/api/v1/maintenance" >>"$WORK/gesehen" || true
    curl -s --max-time 2 ${CURL_OPTS[@]+"${CURL_OPTS[@]}"} "$BASE/wartung/status.json" >>"$WORK/gesehen" || true
    printf '\n' >>"$WORK/gesehen"
    sleep 0.3
  done
}
status_code() { curl -s -o /dev/null --max-time 5 ${CURL_OPTS[@]+"${CURL_OPTS[@]}"} -w '%{http_code}' "$BASE$1"; }
page_shown() { [ "$(status_code /)" = 503 ] && grep -q "<title>Wartung" <<<"$(curl -s --max-time 5 ${CURL_OPTS[@]+"${CURL_OPTS[@]}"} "$BASE/portal/")"; }
notice_gone() { [ ! -e "$1/infra/wartung/aktiv" ] && [ ! -e "$1/infra/wartung/status.json" ]; }
wait_page() { for _ in $(seq 20); do ! page_shown || return 0; sleep 0.5; done; return 1; }

# ── 1. Übernahme einer Installation aus dem bisherigen Compose-Stand ─────────
step "Alte Installation (Compose ohne Skript) aufbauen"
OLD="$WORK/alt"
if [ -n "${OLD_REF:-}" ]; then
  mkdir -p "$OLD"
  git -C "$SRC" archive "$OLD_REF" | tar -C "$OLD" -xf -
else
  copy_source "$SRC" "$OLD"
  cp "$SRC/infra/test/compose-0.1.yaml" "$OLD/infra/compose.yaml"
  # shellcheck disable=SC2016 # $DOMAIN gehört Caddy
  printf '{$DOMAIN} {\n\tencode zstd gzip\n\treverse_proxy app:3000\n}\n' >"$OLD/infra/Caddyfile"
fi
# Projekt, Abbild und Ports auf den Test umbiegen
sed -i "s/^name: nexora\$/name: $P/; s/image: nexora-one\$/image: $P/; s/\"80:80\", \"443:443\", \"443:443\/udp\"/\"$HTTP:80\", \"$HTTPS:443\"/" "$OLD/infra/compose.yaml"
{
  echo "DOMAIN=localhost"
  for key in DB_ADMIN_PASSWORD DB_OWNER_PASSWORD DB_APP_PASSWORD BACKUP_PASSPHRASE; do echo "$key=$(od -An -tx1 -N16 /dev/urandom | tr -d ' \n')"; done
  echo "APP_ENCRYPTION_KEY=$(head -c 32 /dev/urandom | base64)"
} >"$OLD/infra/.env"
old_dc() {
  local args=(-f "$OLD/infra/compose.yaml")
  [ -z "${NEXORA_COMPOSE_EXTRA:-}" ] || args+=(-f "$NEXORA_COMPOSE_EXTRA")
  docker compose "${args[@]}" "$@"
}
old_dc up -d --build --quiet-pull </dev/null
link=$(old_dc run --rm -T admin create-tenant --name "Altfirma" --email chef@example.org --user "Chefin Test" </dev/null)
for _ in $(seq 60); do
  old_dc exec -T proxy cat /data/caddy/pki/authorities/local/root.crt >"$WORK/caddy-root.crt" 2>/dev/null &&
    curl -sf --cacert "$WORK/caddy-root.crt" "https://localhost:$HTTPS/readyz" >/dev/null && break
  sleep 2
done
BASE="https://localhost:$HTTPS"
CURL_OPTS=(--cacert "$WORK/caddy-root.crt")
accept_invite "$link"
login
create_partner "Bestandskunde"
before=$(secrets_of "$OLD")

step "Neuen Stand darüberlegen und übernehmen (./nexora install)"
copy_source "$SRC" "$OLD"
printf 'COMPOSE_PROJECT_NAME=%s\nHTTP_PORT=%s\nHTTPS_PORT=%s\n' "$P" "$HTTP" "$HTTPS" >>"$OLD/infra/.env"
"$OLD/nexora" install --yes --no-autobackup
check "Geheimnisse unverändert" test "$(secrets_of "$OLD")" = "$before"
check "infra/.env nur für den Besitzer" test "$(stat -c %a "$OLD/infra/.env")" = 600
login
check "Daten der alten Installation sind da" has_partner "Bestandskunde"
check "TLS-Proxy gesund" test "$(docker inspect --format '{{.State.Health.Status}}' "$(dc "$OLD" ps -q proxy)")" = healthy
check "Übernahme hat vorher gesichert" test -n "$(find "$OLD/infra/backups" -name 'nexora-*.dump.gpg')"
check "Keine Wartungsanzeige nach der Übernahme" notice_gone "$OLD"
"$OLD/nexora" maintenance announce "$(date -d '+30 minutes' '+%Y-%m-%d %H:%M')" --message 'Neuer "Server"'
check "Ankündigung ist abrufbar" grep -q '"state":"planned".*Neuer \\"Server\\"' <<<"$(curl -s "${CURL_OPTS[@]}" "$BASE/api/v1/maintenance")"
"$OLD/nexora" maintenance on
check "Wartungsseite über den TLS-Proxy" wait_page
check "Schnittstelle meldet Wartung" grep -q '"code":"MAINTENANCE"' <<<"$(curl -s "${CURL_OPTS[@]}" "$BASE/api/v1/me")"
"$OLD/nexora" maintenance off
check "Anwendung ist wieder da" test "$(status_code /)" = 200
"$OLD/nexora" portal on --domain portal.localhost
KUNDEN="https://portal.localhost:$HTTPS"
kunden() { curl -s --max-time 5 --cacert "$WORK/caddy-root.crt" --resolve "portal.localhost:$HTTPS:127.0.0.1" "$@"; }
kunden_code() { kunden -o /dev/null -w '%{http_code}' "$KUNDEN$1"; }
for _ in $(seq 30); do [ "$(kunden_code /readyz)" != 200 ] || break; sleep 1; done
check "Portal unter eigener Domain mit dem mitgelieferten HTTPS" test "$(kunden_code /readyz)" = 200
check "Zugang des Teams wird dort abgewiesen" grep -q LOGIN_STAFF <<<"$(kunden -H 'content-type: application/json' -d "{\"email\":\"chef@example.org\",\"password\":\"$PASSWORD\"}" "$KUNDEN/api/v1/auth/login")"
check "Portal hat keinen offenen Port" test -z "$(docker port "$P-portal-1")"
login
check "Anwendung läuft daneben weiter" has_partner "Bestandskunde"
"$OLD/nexora" maintenance on
check "Wartungsseite auch unter der Portaldomain" test "$(kunden_code /)" = 503
"$OLD/nexora" maintenance off
"$OLD/nexora" portal off
check "Danach wieder unter /portal/" test "$(status_code /portal/)" = 200
dc "$OLD" stop app
check "Ohne Wartung heißt es: Störung" grep -q '"code":"UNAVAILABLE"' <<<"$(curl -s "${CURL_OPTS[@]}" "$BASE/api/v1/me")"
"$OLD/nexora" start
expect_exit 2 "Löschen ohne Bestätigung wird abgelehnt" "$OLD/nexora" uninstall --delete-data
check "Daten-Volume noch da" docker volume inspect "${P}_db"
"$OLD/nexora" uninstall --delete-data --confirm LOESCHEN
expect_exit 1 "Daten nach bestätigtem Löschen weg" docker volume inspect "${P}_db"

# ── 2. Neuinstallation aus einem Git-Stand ───────────────────────────────────
step "Neuinstallation (nur lokal) mit erstem Mandanten"
ORIGIN="$WORK/origin"
APP="$WORK/app"
gito() { git -C "$ORIGIN" -c user.name=Test -c user.email=test@example.invalid "$@"; }
release() { gito add -A && gito commit -qm "$1" && gito tag "v$1"; }
copy_source "$SRC" "$ORIGIN"
git -C "$ORIGIN" init -q -b main
release 0.1.0
git clone -q "$ORIGIN" "$APP"
out=$(COMPOSE_PROJECT_NAME=$P "$APP/nexora" install --local --port "$PORT" --tenant-name "Testfirma" --owner-email chef@example.org --owner-name "Chefin Test" --yes)
printf '%s\n' "$out" | sed 's#/invite/.*#/invite/(ausgeblendet)#'
BASE="http://localhost:$PORT"
CURL_OPTS=()
accept_invite "$out"
login
create_partner "Bestandskunde"
data_intact 0.1.0
PORTAL="http://localhost:$((PORT + 1))"
portal_code() { curl -s -o /dev/null --max-time 5 -w '%{http_code}' "$PORTAL$1"; }
portal_page() { [ "$(portal_code /)" = "$1" ] && grep -q "<title>$2" <<<"$(curl -s --max-time 5 "$PORTAL/")"; }
portal_env() { docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$(dc "$APP" -f "$APP/infra/compose.portal.yaml" ps -q portal)"; }
check "Kundenportal läuft auf eigenem Port" test "$(portal_code /readyz)" = 200
check "Kundenportal kennt keine Zugangsdaten" test "$(portal_env | grep -cE 'DATABASE|PASSWORD|ENCRYPTION|SECRET|KEY')" = 0
check "Kundenportal erreicht die Datenbank nicht" test -z "$(dc "$APP" -f "$APP/infra/compose.portal.yaml" exec -T portal node -e 'require("dns").lookup("db", (e) => { if (!e) console.log("erreichbar"); })' </dev/null)"
check "Interne Schnittstelle gibt es dort nicht" test "$(portal_code /api/v1/users)" = 404
check "Zugang der Inhaberin wird dort abgewiesen" grep -q LOGIN_STAFF <<<"$(curl -s -H 'content-type: application/json' -d "{\"email\":\"chef@example.org\",\"password\":\"$PASSWORD\"}" "$PORTAL/api/v1/auth/login")"
check "Alte Adresse leitet weiter" grep -qi "^location: $PORTAL/" <<<"$(curl -sI "$BASE/portal/" | tr -d '\r')"
"$APP/nexora" maintenance on
check "Wartungsseite auch im Kundenportal" portal_page 503 Wartung
"$APP/nexora" maintenance off
check "Kundenportal ist wieder da" test "$(portal_code /)" = 200
"$APP/nexora" portal off
check "Ohne eigenen Dienst liegt das Portal unter /portal/" test "$(status_code /portal/)$(portal_code /)" = 200000
"$APP/nexora" portal on --port "$((PORT + 1))"
check "Kundenportal wieder auf eigenem Port" test "$(portal_code /readyz)" = 200
"$APP/nexora" pos on --port "$((PORT + 2))"
KASSE="http://localhost:$((PORT + 2))"
check "Kasse läuft auf eigenem Port" test "$(curl -s -o /dev/null --max-time 5 -w '%{http_code}' "$KASSE/readyz")" = 200
check "Kasse liefert ihre Seite" grep -q "<title>Kasse" <<<"$(curl -s --max-time 5 "$KASSE/")"
check "Dort meldet sich die Inhaberin an" grep -q '"' <<<"$(curl -s -D - -o /dev/null -H 'content-type: application/json' -d "{\"email\":\"chef@example.org\",\"password\":\"$PASSWORD\"}" "$KASSE/api/v1/auth/login" | grep -i 'nexora-pos=' | sed 's/.*/"ok"/')"
check "Anderes als die Kasse gibt es dort nicht" test "$(curl -s -o /dev/null --max-time 5 -w '%{http_code}' "$KASSE/api/v1/users")" = 404
check "Kasse kennt keine Zugangsdaten" test "$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$(dc "$APP" -f "$APP/infra/compose.pos.yaml" ps -q pos)" | grep -cE 'DATABASE|PASSWORD|ENCRYPTION|SECRET|KEY')" = 0
check "Kasse erreicht die Datenbank nicht" test -z "$(dc "$APP" -f "$APP/infra/compose.pos.yaml" exec -T pos node -e 'require("dns").lookup("db", (e) => { if (!e) console.log("erreichbar"); })' </dev/null)"
"$APP/nexora" pos off
check "Danach liegt sie wieder unter /kasse/" test "$(status_code /kasse/)" = 200
check "Geheimnisse sind stark und verschieden" test "$(grep -E '^(DB_.*PASSWORD|BACKUP_PASSPHRASE)=' "$APP/infra/.env" | cut -d= -f2 | grep -cE '^[0-9a-f]{48}$')" = 4
dc "$APP" exec -T app sh -c 'echo anhang > /data/files/probe.txt' </dev/null
check "Anwendungscontainer ist schreibgeschützt" test "$(docker inspect --format '{{.HostConfig.ReadonlyRootfs}}' "$(dc "$APP" ps -q app)")" = true

# EINVOICE_CHECK=off baut ohne Prüfwerkzeuge
[ "${EINVOICE_CHECK:-on}" = off ] || check "Offizielle E-Rechnungsprüfung läuft im Container" dc "$APP" exec -T app node --input-type=module - <"$SRC/infra/test/einvoice-probe.mjs"

step "Installation ein zweites Mal"
sum=$(sha256sum "$APP/infra/.env")
"$APP/nexora" install --local --port "$PORT" --yes
check "Konfiguration unverändert" test "$(sha256sum "$APP/infra/.env")" = "$sum"
data_intact 0.1.0

# ── 3. Update ────────────────────────────────────────────────────────────────
step "Update auf 0.2.0 mit zusätzlicher Migration"
echo "CREATE TABLE ops_probe (id int);" >"$ORIGIN/apps/api/migrations/9001_ops_probe.sql"
release 0.2.0
check "Neue Version wird angezeigt" grep -q "0.2.0" <<<"$("$APP/nexora" update --check)"
observe &
observer=$!
"$APP/nexora" update --message "Neue Funktionen"
check "Kundenportal läuft nach dem Update" test "$(portal_code /readyz)" = 200
touch "$WORK/stopp"
wait "$observer"
check "Vorher angekündigt" grep -q '"state":"planned".*Neue Funktionen' "$WORK/gesehen"
check "Währenddessen Wartungsseite" grep -q '<title>Wartung.*SEITE:503' "$WORK/gesehen"
check "Wartungsseite kennt den Schritt" grep -q '"state":"now","kind":"update"' "$WORK/gesehen"
check "Danach keine Anzeige mehr" notice_gone "$APP"
check "Ohne Neues bleibt alles stehen" grep -q "Bereits aktuell" <<<"$("$APP/nexora" update)"
check "Migration angewendet" test "$(sql "$APP" "SELECT count(*) FROM schema_migration WHERE name = '9001_ops_probe.sql'")" = 1
data_intact 0.2.0

step "Zurück auf 0.1.0 mit der Sicherung von vor dem Update, danach wieder vor"
before_update=$(find "$APP/infra/backups" -name 'nexora-*.dump.gpg' | sort | tail -n 1)
git -C "$APP" checkout -q v0.1.0
"$APP/nexora" restore "$before_update" --version 0.1.0 --yes
check "Testmigration ist zurückgenommen" test "$(sql "$APP" "SELECT to_regclass('public.ops_probe') IS NULL")" = t
data_intact 0.1.0
git -C "$APP" checkout -q main
"$APP/nexora" update
data_intact 0.2.0

step "Alte Abbilder: nur eigene, überzählige Versionen verschwinden"
old_image() { printf 'FROM scratch\nLABEL org.opencontainers.image.title="%s" org.opencontainers.image.version="%s"\n' "$2" "$1" | docker build -q -t "$P:$1" - >/dev/null; }
for v in 0.0.1 0.0.2 0.0.3 0.0.4; do old_image "$v" "Nexora One"; sleep 1; done
old_image eigenes "Etwas anderes"
"$APP/nexora" cleanup
left=$(docker image ls --format '{{.Tag}}' "$P")
for v in 0.2.0 rollback installiert eigenes; do check "Abbild $v bleibt" grep -qx "$v" <<<"$left"; done
check "Alte Version ist entfernt" test "$(grep -cx 0.0.1 <<<"$left")" = 0
data_intact 0.2.0

step "Zweiter Lauf wird gesperrt"
exec 8>"$APP/infra/.nexora.lock"
flock -n 8
expect_exit 4 "Update während gehaltener Sperre" "$APP/nexora" update
exec 8>&-

# ── 4. Fehlschlagende Updates ────────────────────────────────────────────────
step "Update mit kaputter Migration: alte Version läuft wieder"
echo "CREATE TABLE kaputt (" >"$ORIGIN/apps/api/migrations/9002_broken.sql"
release 0.3.0
expect_exit 5 "Fehlschlag mit Rückkehr" "$APP/nexora" update
check "Keine Wartungsanzeige nach der Rückkehr" notice_gone "$APP"
data_intact 0.2.0

step "Update, das migriert und dann nicht startet: Rückspielen auf Wunsch"
rm "$ORIGIN/apps/api/migrations/9002_broken.sql"
echo "CREATE TABLE ops_probe2 (id int);" >"$ORIGIN/apps/api/migrations/9003_ops_probe.sql"
sed -i '1i throw new Error("absichtlicher Startfehler");' "$ORIGIN/apps/api/src/main.ts"
release 0.4.0
NEXORA_HEALTH_TIMEOUT=60 expect_exit 5 "Fehlschlag mit Rückspielen" "$APP/nexora" update --restore-on-failure
check "Migration zurückgenommen" test "$(sql "$APP" "SELECT to_regclass('public.ops_probe2') IS NULL")" = t
data_intact 0.2.0

step "Dasselbe ohne Erlaubnis zum Rückspielen: bleibt gestoppt, dann von Hand zurück"
NEXORA_HEALTH_TIMEOUT=60 expect_exit 6 "Fehlschlag, Eingriff nötig" "$APP/nexora" update
check "Anwendung ist gestoppt" test -z "$(dc "$APP" ps -q app)"
check "Besucher sehen die Wartungsseite" wait_page
check "Kunden sehen sie auch" portal_page 503 Wartung
step "Ältere Anwendung verweigert den Start auf neuerem Schema"
old_start=$(NEXORA_IMAGE=$P NEXORA_VERSION=rollback dc "$APP" run --rm -T --no-deps app </dev/null 2>&1) && die "alte Anwendung ist gestartet"
check "klare Meldung" grep -q "neuer als diese Anwendung" <<<"$old_start"
backup=$(find "$APP/infra/backups" -name 'nexora-*.dump.gpg' | sort | tail -n 1)
"$APP/nexora" restore "$backup" --yes
check "Wartung ist nach dem Rückspielen beendet" notice_gone "$APP"
data_intact 0.2.0

# ── 5. Sicherung und Umzug ───────────────────────────────────────────────────
step "Zweiter Ort für Sicherungen (SFTP)"
git -C "$APP" checkout -q v0.2.0
address() { docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$1"; }
wait_for() { # <Beschreibung> <Befehl...>: bis zu drei Minuten
  local what=$1
  shift
  for _ in $(seq 90); do "$@" >/dev/null 2>&1 && { printf 'ok: %s\n' "$what"; return; }; sleep 2; done
  die "$what"
}
docker run -d --name "$P-ziel" --network "${P}_egress" atmoz/sftp:alpine "sicherung:unbenutzt:1001::ziel" >/dev/null
ziel=$(address "$P-ziel")
printf 'OFFSITE_TYPE=sftp\nOFFSITE_SFTP_HOST=%s\nOFFSITE_SFTP_USER=sicherung\nOFFSITE_SFTP_PATH=ziel/nexora\n' "$ziel" >>"$APP/infra/.env"
expect_exit 1 "ohne Hostschlüssel keine Verbindung" "$APP/nexora" offsite test
wait_for "Schlüssel und Hostschlüssel angelegt" "$APP/nexora" offsite setup --yes
docker exec -i "$P-ziel" sh -c 'mkdir -p /home/sicherung/.ssh && cat > /home/sicherung/.ssh/authorized_keys && chown -R 1001 /home/sicherung/.ssh && chmod 700 /home/sicherung/.ssh && chmod 600 /home/sicherung/.ssh/authorized_keys' <"$APP/infra/offsite/id_ed25519.pub"
check "Verbindung zum zweiten Ort" "$APP/nexora" offsite test
"$APP/nexora" backup
backup=$(find "$APP/infra/backups" -name 'nexora-*.dump.gpg' | sort | tail -n 1)
on_target() { grep -qxF "$1" <<<"$("$APP/nexora" offsite list)"; }
check "Sicherung liegt am zweiten Ort" on_target "$(basename "$backup")"
check "Löschliste liegt am zweiten Ort" on_target "$(basename "${backup%.dump.gpg}").erasures.gpg"
mkdir "$WORK/beiseite"
mv "${backup%.dump.gpg}".* "$WORK/beiseite/"
"$APP/nexora" offsite fetch "$(basename "$backup")"
check "zurückgeholte Sicherung ist identisch" cmp "$backup" "$WORK/beiseite/$(basename "$backup")"

step "Störung bei stehender Anwendung: Webhook meldet, danach Entwarnung"
docker run -d --name "$P-haken" --network "${P}_egress" --entrypoint node "$P:0.2.0" -e '
  require("http").createServer((q, r) => { let b = ""; q.on("data", (c) => (b += c)).on("end", () => { console.log(q.method, q.url, b); r.end(); }); }).listen(8080)' >/dev/null
haken=$(address "$P-haken")
printf 'ALERT_WEBHOOK_URL=http://%s:8080/haken\nALERT_PING_URL=http://%s:8080/ping\nALERT_PING_MINUTES=1\nOUTBOUND_PRIVATE_HOSTS=%s:8080\n' "$haken" "$haken" "$haken" >>"$APP/infra/.env"
check "Testmeldung" "$APP/nexora" alarm-test
heard() { docker logs "$P-haken" 2>&1 | grep -cE "$1"; }
"$APP/nexora" start
wait_for "Dienst für den zweiten Ort läuft" test -n "$(dc "$APP" --profile offsite ps -q --status running offsite)"
dc "$APP" stop app
docker stop "$P-ziel" >/dev/null
# In der Datenbank steht nichts davon; die Meldung kommt allein aus der Betriebsüberwachung
expect_exit 1 "Sicherung meldet die gescheiterte Auslagerung" "$APP/nexora" backup
wait_for "Störung über den Webhook gemeldet" heard '"event":"problem","kind":"offsite"'
docker start "$P-ziel" >/dev/null
[ "$(address "$P-ziel")" = "$ziel" ] || die "Testserver hat eine neue Adresse"
wait_for "Auslagerung nachgeholt" "$APP/nexora" offsite run
wait_for "Entwarnung über den Webhook" heard '"event":"resolved","kind":"offsite"'
check "genau eine Meldung und eine Entwarnung" test "$(heard '"kind":"offsite"')" = 2
"$APP/nexora" start
check "Totmannschalter hat sich gemeldet" heard 'GET /ping'
"$APP/nexora" status | tee "$WORK/status"
check "Status nennt Sicherung und zweiten Ort" grep -q "Zweiter Ort (sftp)" "$WORK/status"
login
check "Seite Systemzustand kennt die Sicherung" grep -q '"offsite":{"type":"sftp","last":{"result":"ok"' <<<"$(api "$BASE/api/v1/system")"

step "Personenlöschung übersteht das Einspielen einer älteren Sicherung"
sql "$APP" "INSERT INTO erasure_replay (tenant_id, number, erased_at) SELECT id, 'DA-TEST', now() FROM tenant" >/dev/null
sleep 1
"$APP/nexora" restore "$backup" --yes 2>&1 | tee "$WORK/restore"
check "Hinweis auf zu wiederholende Löschungen" grep -q "1 Personenlöschungen" "$WORK/restore"
check "Löschung ist vorgemerkt" test "$(sql "$APP" "SELECT count(*) FROM erasure_replay WHERE number = 'DA-TEST' AND status = 'pending'")" = 1
data_intact 0.2.0
sed -i '/^OFFSITE_/d; /^ALERT_/d; /^OUTBOUND_/d' "$APP/infra/.env"
remove_peers

step "Anhänge im S3-Speicher: mitgesichert und nach Verlust ergänzt"
docker run -d --name "$P-s3" --network "${P}_egress" versity/versitygw:latest --access testzugang --secret nur-im-test-4711 posix /tmp >/dev/null
docker network connect "${P}_edge" "$P-s3" # Anwendung und Sicherung liegen in verschiedenen Netzen
bucket() { docker run --rm -i --network "${P}_egress" -e RCLONE_CONFIG_Z_TYPE=s3 -e RCLONE_CONFIG_Z_PROVIDER=Other -e "RCLONE_CONFIG_Z_ENDPOINT=http://$P-s3:7070" -e RCLONE_CONFIG_Z_REGION=us-east-1 \
  -e RCLONE_CONFIG_Z_ACCESS_KEY_ID=testzugang -e RCLONE_CONFIG_Z_SECRET_ACCESS_KEY=nur-im-test-4711 rclone/rclone:1.71.2 "$@"; }
wait_for "S3-Server bereit" bucket mkdir z:anhaenge
METRICS=$((PORT + 4))
metrics_token=$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')
printf 'S3_ENDPOINT=http://%s:7070\nS3_BUCKET=anhaenge\nS3_ACCESS_KEY=testzugang\nS3_SECRET_KEY=nur-im-test-4711\nMETRICS_TOKEN=%s\nMETRICS_PORT=%s\n' "$P-s3" "$metrics_token" "$METRICS" >>"$APP/infra/.env"
"$APP/nexora" start
login
partner=$(sql "$APP" "SELECT id FROM business_partner LIMIT 1")
token=$(csrf)
ticket=$(api -H "x-csrf-token: $token" -H 'content-type: application/json' -d "{\"Type\":\"incident\",\"Title\":\"S3\",\"Description\":\"Test\",\"PartnerID\":\"$partner\"}" "$BASE/odata/v4/Tickets" | sed -n 's/.*"ID":"\([^"]*\)".*/\1/p')
file=$(api -H "x-csrf-token: $token" -H 'content-type: application/octet-stream' --data-binary 'Inhalt im S3-Speicher' "$BASE/api/v1/tickets/$ticket/attachments?fileName=s3.txt" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')
check "Anhang liegt im S3-Speicher" test "$(sql "$APP" "SELECT storage FROM attachment WHERE id = '$file'")" = s3
bucket rcat z:anhaenge/fremd/datei.txt <<<"gehört nicht dazu" # Fremdes im selben Bucket
sleep 1
"$APP/nexora" backup
backup=$(find "$APP/infra/backups" -name 'nexora-*.dump.gpg' | sort | tail -n 1)
check "Sicherung enthält die Anhänge aus S3" test -s "${backup%.dump.gpg}.files-s3.tar.gpg"
bucket purge z:anhaenge
bucket mkdir z:anhaenge
expect_exit 22 "Anhang ist verloren" api -o /dev/null "$BASE/api/v1/attachments/$file/content"
sleep 1
"$APP/nexora" restore "$backup" --yes
login
check "Anhang ist aus der Sicherung zurück" test "$(api "$BASE/api/v1/attachments/$file/content")" = "Inhalt im S3-Speicher"
check "Fremdes wurde nicht mitgesichert" test -z "$(bucket lsf z:anhaenge/fremd 2>/dev/null || true)"

step "Betriebskennzahlen nur mit Schlüssel und eigenem Anschluss"
scrape() { curl -sS --max-time 10 "$@" "http://127.0.0.1:$METRICS/metrics"; }
check "ohne Schlüssel abgelehnt" test "$(scrape -o /dev/null -w '%{http_code}')" = 401
check "nennt die letzte Sicherung" grep -q '^nexora_backup_last_success_timestamp_seconds [0-9]' <<<"$(scrape -H "authorization: Bearer $metrics_token")"
check "nicht über die Anwendung erreichbar" test -z "$(curl -s -H "authorization: Bearer $metrics_token" "$BASE/metrics" | grep nexora_ || true)"
sed -i '/^S3_/d; /^METRICS_/d' "$APP/infra/.env"
"$APP/nexora" start
remove_peers

step "Sichern und in eine neue Umgebung zurückspielen"
sleep 1
"$APP/nexora" backup
backup=$(find "$APP/infra/backups" -name 'nexora-*.dump.gpg' | sort | tail -n 1)
check "Sicherung nur für den Besitzer" test "$(stat -c '%a %u' "$backup")" = "600 $(id -u)"
check "Anhänge mitgesichert" test -s "${backup%.dump.gpg}.files.tar.gpg"
"$APP/nexora" stop
NEW="$WORK/neu"
git clone -q "$ORIGIN" "$NEW"
git -C "$NEW" checkout -q v0.2.0
cp "$APP/infra/.env" "$NEW/infra/.env"
sed -i "s/^COMPOSE_PROJECT_NAME=.*/COMPOSE_PROJECT_NAME=$P-b/; s/^NEXORA_IMAGE=.*/NEXORA_IMAGE=$P-b/; s/^APP_PORT=.*/APP_PORT=$PORT_B/; s#^PUBLIC_URL=.*#PUBLIC_URL=http://localhost:$PORT_B#; s/^NEXORA_VERSION=.*//; s/^AUTOBACKUP=.*/AUTOBACKUP=1/" "$NEW/infra/.env"
"$NEW/nexora" install --no-tenant --yes
"$NEW/nexora" restore "$backup" --yes
BASE="http://localhost:$PORT_B"
data_intact 0.2.0
check "Anhang ist mit umgezogen" test "$(dc "$NEW" exec -T app cat /data/files/probe.txt </dev/null)" = anhang
for _ in $(seq 30); do
  health=$(docker inspect --format '{{.State.Health.Status}}' "$(dc "$NEW" --profile autobackup ps -q backup-auto)")
  [ "$health" != healthy ] || break
  [ -z "$(find "$NEW/infra/backups" -name 'nexora-*.dump.gpg')" ] || break
  sleep 2
done
check "automatische Sicherung läuft" test "$(docker inspect --format '{{.State.Running}}' "$(dc "$NEW" --profile autobackup ps -q backup-auto)")" = true
step "Neues Datenvolume (Weg für den PostgreSQL-Hauptversionswechsel)"
sleep 1
"$NEW/nexora" backup
latest=$(find "$NEW/infra/backups" -name 'nexora-*.dump.gpg' | sort | tail -n 1)
"$NEW/nexora" stop
echo "DB_VOLUME_SUFFIX=_neu" >>"$NEW/infra/.env"
"$NEW/nexora" restore "$latest" --yes
data_intact 0.2.0
check "altes Volume bleibt als Rückweg" docker volume inspect "${P}-b_db"
check "neues Volume in Benutzung" docker volume inspect "${P}-b_db_neu"
"$NEW/nexora" status
"$NEW/nexora" doctor
"$NEW/nexora" version
"$NEW/nexora" uninstall
check "Entfernen ohne Löschen behält die Daten" docker volume inspect "${P}-b_db"

step "Alle Prüfungen bestanden"
