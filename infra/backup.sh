#!/usr/bin/env bash
# Verschlüsselte Sicherung der Datenbank und der Datei-Anhänge.
#   DATABASE_URL       Administrator-Verbindung (muss Row Level Security umgehen, sonst wäre die Sicherung unvollständig)
#   BACKUP_PASSPHRASE_FILE  Datei mit der Passphrase
#   BACKUP_DIR         Zielverzeichnis; KEEP_DAYS (Standard 30) Aufbewahrung
#   FILES_DIR          optional: Verzeichnis der Anhänge
#   S3_SOURCE, S3_MIRROR_DIR  optional: Anhänge im S3-Speicher und ihr örtlicher Abgleich (compose.s3.yaml)
#   BACKUP_UID/_GID    optional: Eigentümer der erzeugten Dateien
#   STATE_DIR          optional: Ergebnis für die Überwachung (backup.json, backup-success.json)
set -euo pipefail
: "${DATABASE_URL:?}" "${BACKUP_PASSPHRASE_FILE:?}" "${BACKUP_DIR:?}"
umask 077
mkdir -p "$BACKUP_DIR"
base="$BACKUP_DIR/nexora-$(date -u +%Y%m%dT%H%M%SZ)"
[ ! -e "$base.dump.gpg" ] || base="$base-$$"
target="$base.dump.gpg"
created=()

encrypt() { # <ziel>, zunächst als .part
  gpg --batch --yes --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --symmetric --cipher-algo AES256 --output "$1.part"
}
finish() { # <ziel>
  # Prüfsumme zuerst: ist die Datei da, ist auch ihre Prüfsumme vollständig
  printf '%s  %s\n' "$(sha256sum < "$1.part" | cut -d' ' -f1)" "$(basename "$1")" > "$1.sha256"
  mv "$1.part" "$1"
  created+=("$1" "$1.sha256")
}
step="Vorbereitung"
state() ( # <ok|failed> <Fehler>; eigene Shell, damit die Dateien für die Überwachung lesbar werden
  [ -n "${STATE_DIR:-}" ] && [ -d "$STATE_DIR" ] || return 0
  umask 022
  bytes=0
  [ ! -f "$target" ] || bytes=$(stat -c %s "$target")
  printf '{"result":"%s","at":"%s","file":"%s","bytes":%s,"error":"%s"}\n' "$1" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$(basename "$target")" "$bytes" "$2" > "$STATE_DIR/.backup.tmp"
  [ "$1" != ok ] || cp "$STATE_DIR/.backup.tmp" "$STATE_DIR/backup-success.json"
  mv "$STATE_DIR/.backup.tmp" "$STATE_DIR/backup.json"
)
finished() {
  local code=$?
  rm -f "$base".*.part
  if [ "$code" = 0 ]; then state ok ""; else state failed "Schritt: $step" || true; fi
  exit "$code"
}
trap finished EXIT
trap 'exit 143' TERM INT

# Datenbank zuerst lesen: so liegt zu jedem gesicherten Verweis auch die Datei vor. Zu viel gesicherte Dateien schaden nicht.
# Den endgültigen Namen erhält die Datenbanksicherung zuletzt; ist sie da, ist alles vollständig.
step="Datenbank lesen und verschlüsseln"
pg_dump --format=custom --no-password "$DATABASE_URL" | encrypt "$target"
# Löschliste (nur Kennungen): nach dem Einspielen einer älteren Sicherung wiederholt sie Personenlöschungen
step="Löschliste schreiben"
if [ "$(psql "$DATABASE_URL" -Atc "SELECT to_regprocedure('export_erasures()') IS NOT NULL")" = t ]; then
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -Atc "SELECT export_erasures()" | encrypt "$base.erasures.gpg"
  finish "$base.erasures.gpg"
fi
step="Anhänge lesen und verschlüsseln"
if [ -n "${FILES_DIR:-}" ] && [ -d "$FILES_DIR" ]; then
  tar -C "$FILES_DIR" -cf - . | encrypt "$base.files.tar.gpg"
  finish "$base.files.tar.gpg"
fi
if [ -n "${S3_SOURCE:-}" ]; then
  # Der Abgleich holt nur Neues; Dateien ändern sich nie unter demselben Namen. Fremdes im selben Bucket bleibt außen vor.
  step="Anhänge aus dem S3-Speicher holen"
  rclone sync "$S3_SOURCE" "$S3_MIRROR_DIR" --size-only --include '/????????-????-????-????-????????????/*'
  step="Anhänge aus dem S3-Speicher verschlüsseln"
  tar -C "$S3_MIRROR_DIR" -cf - . | encrypt "$base.files-s3.tar.gpg"
  finish "$base.files-s3.tar.gpg"
fi
finish "$target"

step="Eigentümer setzen und alte Sicherungen entfernen"
[ -z "${BACKUP_UID:-}" ] || chown "$BACKUP_UID:${BACKUP_GID:-$BACKUP_UID}" "${created[@]}"
find "$BACKUP_DIR" -maxdepth 1 -name 'nexora-*.gpg*' -mtime "+${KEEP_DAYS:-30}" -delete
echo "$target"
