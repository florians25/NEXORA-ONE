#!/usr/bin/env bash
# Startet auf dem Bau-Mac PostgreSQL und den echten Server mit Beispieldaten. Nur für den Ablauf ios.yml.
set -euo pipefail
work=${RUNNER_TEMP:?}
brew install postgresql@17 > /dev/null
PATH="$(brew --prefix postgresql@17)/bin:$PATH"
initdb -D "$work/pg" -U postgres --auth=trust > /dev/null
pg_ctl -D "$work/pg" -l "$work/pg.log" -w start > /dev/null
psql -h 127.0.0.1 -U postgres -v owner_password=owner -v app_password=app -f infra/db-roles.sql > /dev/null
npm ci && npm run build
npm run db:migrate && npm run db:seed
APP_ENCRYPTION_KEY=$(openssl rand -base64 32)
export APP_ENCRYPTION_KEY
exec npm run start -w @nexora/api
