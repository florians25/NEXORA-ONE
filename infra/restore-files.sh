#!/usr/bin/env bash
# Ersetzt die Datei-Anhänge durch den Stand einer Sicherung: restore-files.sh <datei.files.tar.gpg>
# Mit <datei.files-s3.tar.gpg> werden im S3-Speicher fehlende Anhänge ergänzt; dort wird nichts gelöscht.
set -euo pipefail
: "${FILES_DIR:?}" "${BACKUP_PASSPHRASE_FILE:?}"
file="${1:?Sicherungsdatei angeben}"
case $file in
  *.files-s3.tar.gpg) : "${S3_SOURCE:?S3_ENDPOINT und Zugang fehlen in infra/.env}"; target=$S3_MIRROR_DIR ;;
  *) target=$FILES_DIR ;;
esac
decrypt() { gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --decrypt "$file"; }
[ ! -f "$file.sha256" ] || (cd "$(dirname "$file")" && echo "$(cut -d' ' -f1 "$file.sha256")  $(basename "$file")" | sha256sum --check --quiet)
decrypt | tar -tf - > /dev/null # erst vollständig prüfen, dann löschen
find "$target" -mindepth 1 -delete
decrypt | tar -C "$target" -xpf -
if [ "$target" != "$FILES_DIR" ]; then
  rclone copy "$target" "$S3_SOURCE" --size-only
  rclone check "$target" "$S3_SOURCE" --size-only --one-way
fi
echo "Anhänge wiederhergestellt."
