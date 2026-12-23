#!/usr/bin/env bash
# Stellt eine Sicherung in eine LEERE Datenbank wieder her: restore.sh <datei.dump.gpg>
#   DATABASE_URL  Administrator-Verbindung zur leeren Zieldatenbank; Rollen vorher mit db-roles.sql anlegen
# Im Betrieb mit Docker übernimmt "./nexora restore <datei>" alle Schritte.
set -euo pipefail
: "${DATABASE_URL:?}" "${BACKUP_PASSPHRASE_FILE:?}"
file="${1:?Sicherungsdatei angeben}"
[ ! -f "$file.sha256" ] || (cd "$(dirname "$file")" && echo "$(cut -d' ' -f1 "$file.sha256")  $(basename "$file")" | sha256sum --check --quiet)
tables=$(psql "$DATABASE_URL" -Atc "SELECT count(*) FROM pg_tables WHERE schemaname = 'public'")
[ "$tables" = 0 ] || { echo "Abbruch: Zieldatenbank ist nicht leer." >&2; exit 1; }
gpg --batch --quiet --pinentry-mode loopback --passphrase-file "$BACKUP_PASSPHRASE_FILE" --decrypt "$file" \
  | pg_restore --exit-on-error --single-transaction --dbname "$DATABASE_URL"
psql "$DATABASE_URL" -Atc "SELECT 'Wiederhergestellt: ' || (SELECT count(*) FROM business_partner) || ' Geschäftspartner, ' || (SELECT count(*) FROM audit_event) || ' Protokolleinträge'"
