#!/usr/bin/env bash
# Merkt Personenlöschungen vor, die nach der eingespielten Sicherung ausgeführt wurden: restore-erasures.sh <datei.erasures.gpg>
# Ausgeführt werden sie in der Anwendung unter Datenschutz → Löschfristen. Die Datei enthält nur Kennungen.
set -euo pipefail
: "${DATABASE_URL:?}" "${BACKUP_PASSPHRASE_FILE:?}"
file="${1:?Löschliste angeben}"
[ ! -f "$file.sha256" ] || (cd "$(dirname "$file")" && echo "$(cut -d' ' -f1 "$file.sha256")  $(basename "$file")" | sha256sum --check --quiet)
[ "$(psql "$DATABASE_URL" -Atc "SELECT to_regprocedure('import_erasures(jsonb)') IS NOT NULL")" = t ] || { echo "0"; exit 0; }
# Base64 statt Text im Befehl: der Inhalt stammt aus Mandantendaten
list=$(gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --decrypt "$file" | base64 -w0)
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -At <<<"SELECT import_erasures(convert_from(decode('$list', 'base64'), 'UTF8')::jsonb)"
