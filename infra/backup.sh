#!/usr/bin/env bash
# Verschlüsselte Sicherung der Datenbank.
#   DATABASE_URL       Administrator-Verbindung (muss Row Level Security umgehen, sonst wäre die Sicherung unvollständig)
#   BACKUP_PASSPHRASE_FILE  Datei mit der Passphrase
#   BACKUP_DIR         Zielverzeichnis; KEEP_DAYS (Standard 30) Aufbewahrung
set -euo pipefail
: "${DATABASE_URL:?}" "${BACKUP_PASSPHRASE_FILE:?}" "${BACKUP_DIR:?}"
umask 077
mkdir -p "$BACKUP_DIR"
target="$BACKUP_DIR/nexora-$(date -u +%Y%m%dT%H%M%SZ).dump.gpg"
pg_dump --format=custom --no-password "$DATABASE_URL" \
  | gpg --batch --yes --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --symmetric --cipher-algo AES256 --output "$target.part"
mv "$target.part" "$target"
sha256sum "$target" > "$target.sha256"
find "$BACKUP_DIR" -name 'nexora-*.dump.gpg*' -mtime "+${KEEP_DAYS:-30}" -delete
echo "$target"
