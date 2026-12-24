#!/bin/sh
# Legt die verschlüsselten Sicherungen an einem zweiten Ort ab (SFTP oder S3-kompatibler Speicher, mit rclone).
#   offsite.sh loop | once | list | test | fetch <datei>      Bedienung: ./nexora offsite …
# Der Dienst sieht nur verschlüsselte Dateien; Passphrase und Datenbank kennt er nicht. Zugangsdaten stehen in der
# Umgebung, nie in Aufrufen oder Meldungen. Es wird nur ergänzt: Was lokal fehlt, wird am Ziel nicht gelöscht.
# shellcheck disable=SC2015
set -eu
umask 022
backups=${BACKUP_DIR:-/backups}
state=${STATE_DIR:-/state}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export RCLONE_CONFIG="$work/leer.conf" RCLONE_LOG_LEVEL=ERROR RCLONE_CONTIMEOUT=20s RCLONE_TIMEOUT=5m RCLONE_RETRIES=3 RCLONE_TRANSFERS=2
: >"$RCLONE_CONFIG"
message=""

configure() {
  case ${OFFSITE_TYPE:-} in
    sftp)
      [ -n "${OFFSITE_SFTP_HOST:-}" ] && [ -n "${OFFSITE_SFTP_USER:-}" ] || { message="OFFSITE_SFTP_HOST und OFFSITE_SFTP_USER fehlen"; return 1; }
      # Ohne bekannten Hostschlüssel verbindet rclone ungeprüft; deshalb hier abbrechen
      [ -s /offsite/known_hosts ] || { message="Hostschlüssel fehlt (infra/offsite/known_hosts), siehe ./nexora offsite setup"; return 1; }
      [ -s /offsite/id_ed25519 ] || { message="Schlüssel fehlt (infra/offsite/id_ed25519), siehe ./nexora offsite setup"; return 1; }
      export RCLONE_CONFIG_ZIEL_TYPE=sftp RCLONE_CONFIG_ZIEL_HOST="$OFFSITE_SFTP_HOST" RCLONE_CONFIG_ZIEL_PORT="${OFFSITE_SFTP_PORT:-22}" \
        RCLONE_CONFIG_ZIEL_USER="$OFFSITE_SFTP_USER" RCLONE_CONFIG_ZIEL_KEY_FILE=/offsite/id_ed25519 RCLONE_CONFIG_ZIEL_KNOWN_HOSTS_FILE=/offsite/known_hosts
      base="ziel:${OFFSITE_SFTP_PATH:-nexora}"
      target="sftp:$OFFSITE_SFTP_HOST:${OFFSITE_SFTP_PATH:-nexora}"
      ;;
    s3)
      [ -n "${OFFSITE_S3_ENDPOINT:-}" ] && [ -n "${OFFSITE_S3_BUCKET:-}" ] && [ -n "${OFFSITE_S3_ACCESS_KEY:-}" ] && [ -n "${OFFSITE_S3_SECRET_KEY:-}" ] ||
        { message="OFFSITE_S3_ENDPOINT, _BUCKET, _ACCESS_KEY und _SECRET_KEY werden benötigt"; return 1; }
      export RCLONE_CONFIG_ZIEL_TYPE=s3 RCLONE_CONFIG_ZIEL_PROVIDER=Other RCLONE_CONFIG_ZIEL_ENDPOINT="$OFFSITE_S3_ENDPOINT" RCLONE_CONFIG_ZIEL_REGION="${OFFSITE_S3_REGION:-}" \
        RCLONE_CONFIG_ZIEL_ACCESS_KEY_ID="$OFFSITE_S3_ACCESS_KEY" RCLONE_CONFIG_ZIEL_SECRET_ACCESS_KEY="$OFFSITE_S3_SECRET_KEY" RCLONE_CONFIG_ZIEL_NO_CHECK_BUCKET=true
      base="ziel:$OFFSITE_S3_BUCKET/${OFFSITE_S3_PREFIX:-nexora}"
      target="s3:$OFFSITE_S3_ENDPOINT/$OFFSITE_S3_BUCKET/${OFFSITE_S3_PREFIX:-nexora}"
      ;;
    *) message="OFFSITE_TYPE muss sftp oder s3 sein"; return 1 ;;
  esac
}
# Aufruf mit kurzer Fehlermeldung in $message; bekannte Geheimnisse werden vorsorglich ersetzt
remote() { # <Schritt> <rclone-Argumente>
  step=$1
  shift
  rclone "$@" 2>"$work/error" && return 0
  message="$step: $(tail -n 1 "$work/error" | sed 's/^[0-9/]* [0-9:]* [A-Z]* *: *//' | redact | cut -c1-300)"
  return 1
}
redact() {
  awk 'BEGIN { n = split("OFFSITE_S3_SECRET_KEY OFFSITE_S3_ACCESS_KEY", k, " ") }
    { for (i = 1; i <= n; i++) { v = ENVIRON[k[i]]; if (v != "") while ((p = index($0, v)) > 0) $0 = substr($0, 1, p - 1) "***" substr($0, p + length(v)) } print }'
}
# Vollständige Sicherungen, älteste zuerst: die Datenbankdatei erhält ihren Namen zuletzt
sets() { for f in "$backups"/nexora-*.dump.gpg; do [ ! -s "$f" ] || basename "$f" .dump.gpg; done; }
# Zeitpunkt aus dem Namen als Zahl, z. B. 20261224023000
stamp() { printf '%s' "$1" | sed 's/^nexora-\([0-9]*\)T\([0-9]*\)Z.*/\1\2/'; }
newest() { sets | tail -n 1; }
write_state() { # <ok|failed> <Datei>
  bytes=0
  [ ! -f "$backups/$2" ] || bytes=$(stat -c %s "$backups/$2")
  printf '{"result":"%s","at":"%s","file":"%s","bytes":%s,"error":"%s","target":"%s"}\n' "$1" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$2" "$bytes" \
    "$(printf '%s' "$message" | tr -d '"\\\n\r\t')" "$(printf '%s' "${target:-}" | tr -d '"\\\n\r\t')" >"$state/.offsite.tmp"
  [ "$1" != ok ] || cp "$state/.offsite.tmp" "$state/offsite-success.json"
  mv "$state/.offsite.tmp" "$state/offsite.json"
}
field() { sed -n "s/.*\"$1\":\"\([^\"]*\)\".*/\1/p" "$state/offsite-success.json" 2>/dev/null || true; }

transfer() {
  configure || return 1
  remote "Verbindung" mkdir "$base" || return 1
  remote "Verzeichnis lesen" lsf "$base" --files-only >"$work/there" || return 1
  cutoff=0
  [ "${OFFSITE_KEEP_DAYS:-90}" = 0 ] || cutoff=$(date -u -d "@$(($(date -u +%s) - ${OFFSITE_KEEP_DAYS:-90} * 86400))" +%Y%m%d%H%M%S)
  : >"$work/first"
  : >"$work/last"
  broken=""
  for set in $(sets); do
    # Was am Ziel schon abgelaufen wäre, nicht erneut hochladen
    [ "$cutoff" = 0 ] || [ "$(stamp "$set")" -gt "$cutoff" ] || continue
    ! grep -qxF "$set.dump.gpg" "$work/there" || continue
    if (cd "$backups" && for sum in "$set".*.sha256; do sha256sum -c "$sum" >/dev/null 2>&1 || exit 1; done); then
      (cd "$backups" && for f in "$set".*.gpg "$set".*.gpg.sha256; do case $f in *.dump.gpg) ;; *) [ ! -f "$f" ] || echo "$f" ;; esac; done) >>"$work/first"
      echo "$set.dump.gpg" >>"$work/last"
    else broken="$broken $set"; fi
  done
  # Die Datenbankdatei zuletzt: liegt sie am Ziel, ist der Satz vollständig. --immutable: vorhandene Dateien nie überschreiben
  for list in first last; do
    [ -s "$work/$list" ] || continue
    remote "Übertragung" copy "$backups" "$base" --files-from-raw "$work/$list" --immutable --size-only || return 1
    remote "Vergleich nach der Übertragung" check "$backups" "$base" --files-from-raw "$work/$list" --one-way || return 1
  done
  [ -z "$broken" ] || { message="Prüfsumme stimmt nicht, nicht übertragen:$broken"; return 1; }
  [ "$cutoff" = 0 ] || prune
}
# Aufbewahrung am Ziel: richtet sich nur nach dem Alter dort, nie nach dem lokalen Bestand; die neuesten Sätze bleiben immer
prune() {
  remote "Verzeichnis lesen" lsf "$base" --files-only >"$work/there" || return 1
  sed -n 's/^\(nexora-[0-9TZ-]*\)\.dump\.gpg$/\1/p' "$work/there" | sort >"$work/sets"
  surplus=$(($(wc -l <"$work/sets") - ${OFFSITE_KEEP_MIN:-7}))
  [ "$surplus" -gt 0 ] || return 0
  for set in $(head -n "$surplus" "$work/sets"); do
    [ "$(stamp "$set")" -lt "$cutoff" ] || continue
    remote "Aufräumen am zweiten Ort" delete "$base" --include "$set.*" || return 1
    echo "Am zweiten Ort abgelaufen und entfernt: $set"
  done
}
once() {
  exec 9>"$state/offsite.lock"
  flock 9
  # Eigener Name: transfer und prune verwenden $set in ihren Schleifen (sh kennt hier keine lokalen Variablen)
  latest=$(newest)
  [ -n "$latest" ] || { message="Es gibt noch keine Sicherung"; echo "$message" >&2; flock -u 9; return 1; }
  if transfer; then
    message=""
    write_state ok "$latest.dump.gpg"
    echo "Ausgelagert: $latest"
    flock -u 9
  else
    write_state failed "$latest.dump.gpg"
    echo "FEHLER: Auslagerung: $message" >&2
    flock -u 9
    return 1
  fi
}

case ${1:-loop} in
  once) once ;;
  test)
    configure && remote "Verbindung" mkdir "$base" && remote "Verzeichnis lesen" lsf "$base" >/dev/null || { echo "FEHLER: $message" >&2; exit 1; }
    echo "Verbindung in Ordnung: $target"
    ;;
  list) configure && remote "Verzeichnis lesen" lsf "$base" --files-only --include 'nexora-*' || { echo "FEHLER: $message" >&2; exit 1; } ;;
  fetch) # schreibt die Datei auf die Standardausgabe
    case ${2:-} in nexora-*.gpg | nexora-*.sha256) ;; *) echo "FEHLER: Dateiname nexora-… erwartet" >&2; exit 2 ;; esac
    configure && remote "Herunterladen" cat "$base/$2" || { echo "FEHLER: $message" >&2; exit 1; }
    ;;
  loop)
    trap 'exit 0' TERM INT
    configure || true
    while :; do
      latest=$(newest)
      pause=60
      if [ -n "$latest" ] && { [ "$(field file)" != "$latest.dump.gpg" ] || [ "$(field target)" != "${target:-}" ]; }; then once || pause=900; fi
      sleep "$pause" &
      wait $!
    done
    ;;
  *) echo "Aufruf: offsite.sh loop | once | list | test | fetch <datei>" >&2; exit 2 ;;
esac
