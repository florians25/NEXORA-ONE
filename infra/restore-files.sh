#!/usr/bin/env bash
# Ersetzt die Datei-Anhänge durch den Stand einer Sicherung: restore-files.sh <datei.files.tar.gpg>
set -euo pipefail
: "${FILES_DIR:?}" "${BACKUP_PASSPHRASE_FILE:?}"
file="${1:?Sicherungsdatei angeben}"
decrypt() { gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --decrypt "$file"; }
[ ! -f "$file.sha256" ] || (cd "$(dirname "$file")" && echo "$(cut -d' ' -f1 "$file.sha256")  $(basename "$file")" | sha256sum --check --quiet)
decrypt | tar -tf - > /dev/null # erst vollständig prüfen, dann löschen
find "$FILES_DIR" -mindepth 1 -delete
decrypt | tar -C "$FILES_DIR" -xpf -
echo "Anhänge wiederhergestellt."
