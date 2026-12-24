#!/usr/bin/env bash
# Prüft Installation, Übernahme, Update, Rückkehr, Sicherung und Umzug mit echten Containern.
# Aufruf: infra/test/e2e-install.sh   (braucht Docker, git, curl; arbeitet in einem Wegwerf-Verzeichnis)
#   TEST_PROJECT (nexora-ops-test)  BASE_PORT (3115; belegt BASE_PORT bis BASE_PORT+3)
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
cleanup() {
  local code=$?
  if [ "$code" != 0 ]; then
    for c in $(docker ps -aq --filter "label=com.docker.compose.project=$P"); do
      docker inspect --format '== {{.Name}} {{.State.Status}}' "$c"
      docker logs --tail 25 "$c" 2>&1 || true
    done
  fi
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
  tar -C "$1" --exclude=node_modules --exclude=.git --exclude=.claude --exclude=dist --exclude=infra/.env --exclude=infra/backups \
    --exclude=infra/compose.override.yaml --exclude=infra/.nexora.lock -cf - . | tar -C "$2" -xf -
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
create_partner() {
  local csrf
  csrf=$(api -D - -o /dev/null -H 'x-csrf-token: Fetch' "$BASE/api/v1/me" | tr -d '\r' | sed -n 's/^x-csrf-token: //Ip')
  api -H "x-csrf-token: $csrf" -H 'content-type: application/json' -d "{\"Name\":\"$1\",\"IsCustomer\":true}" "$BASE/odata/v4/BusinessPartners" >/dev/null
}
has_partner() { api "$BASE/odata/v4/BusinessPartners" | grep -q "$1"; }
running_version() { api "$BASE/api/v1/version" | sed -n 's/.*"version":"\([^"]*\)".*/\1/p'; }
data_intact() { # <erwartete Version>
  login
  check "Daten vorhanden" has_partner "Bestandskunde"
  check "Version $1 läuft" test "$(running_version)" = "$1"
}

# ── 1. Übernahme einer Installation aus dem bisherigen Compose-Stand ─────────
step "Alte Installation (Compose ohne Skript) aufbauen"
OLD="$WORK/alt"
if [ -n "${OLD_REF:-}" ]; then
  mkdir -p "$OLD"
  git -C "$SRC" archive "$OLD_REF" | tar -C "$OLD" -xf -
else
  copy_source "$SRC" "$OLD"
  cp "$SRC/infra/test/compose-0.1.yaml" "$OLD/infra/compose.yaml"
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
"$APP/nexora" update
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
step "Ältere Anwendung verweigert den Start auf neuerem Schema"
old_start=$(NEXORA_IMAGE=$P NEXORA_VERSION=rollback dc "$APP" run --rm -T --no-deps app </dev/null 2>&1) && die "alte Anwendung ist gestartet"
check "klare Meldung" grep -q "neuer als diese Anwendung" <<<"$old_start"
backup=$(find "$APP/infra/backups" -name 'nexora-*.dump.gpg' | sort | tail -n 1)
"$APP/nexora" restore "$backup" --yes
data_intact 0.2.0

# ── 5. Sicherung und Umzug ───────────────────────────────────────────────────
step "Sichern und in eine neue Umgebung zurückspielen"
git -C "$APP" checkout -q v0.2.0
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
