#!/usr/bin/env bash
# Verschlüsselte Sicherung der Datenbank und der Datei-Anhänge.
#   DATABASE_URL       Administrator-Verbindung (muss Row Level Security umgehen, sonst wäre die Sicherung unvollständig)
#   BACKUP_PASSPHRASE_FILE  Datei mit der Passphrase
#   BACKUP_DIR         Zielverzeichnis; KEEP_DAYS (Standard 30) Aufbewahrung
#   FILES_DIR          optional: Verzeichnis der Anhänge
#   BACKUP_UID/_GID    optional: Eigentümer der erzeugten Dateien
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
  mv "$1.part" "$1"
  (cd "$(dirname "$1")" && sha256sum "$(basename "$1")") > "$1.sha256"
  created+=("$1" "$1.sha256")
}
trap 'rm -f "$base".*.part' EXIT

# Datenbank zuerst lesen: so liegt zu jedem gesicherten Verweis auch die Datei vor. Zu viel gesicherte Dateien schaden nicht.
# Den endgültigen Namen erhält die Datenbanksicherung zuletzt; ist sie da, ist alles vollständig.
pg_dump --format=custom --no-password "$DATABASE_URL" | encrypt "$target"
if [ -n "${FILES_DIR:-}" ] && [ -d "$FILES_DIR" ]; then
  tar -C "$FILES_DIR" -cf - . | encrypt "$base.files.tar.gpg"
  finish "$base.files.tar.gpg"
fi
finish "$target"

[ -z "${BACKUP_UID:-}" ] || chown "$BACKUP_UID:${BACKUP_GID:-$BACKUP_UID}" "${created[@]}"
find "$BACKUP_DIR" -maxdepth 1 -name 'nexora-*.gpg*' -mtime "+${KEEP_DAYS:-30}" -delete
echo "$target"
