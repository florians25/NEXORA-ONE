#!/bin/sh
# Läuft einmalig beim ersten Start des Datenbankcontainers.
set -eu
psql -v ON_ERROR_STOP=1 -U postgres -v owner_password="$OWNER_PASSWORD" -v app_password="$APP_PASSWORD" -f /roles/db-roles.sql
