#!/usr/bin/env bash
# Tägliche Sicherung zur Uhrzeit BACKUP_TIME (UTC). Holt beim Start nach, wenn die letzte älter als ein Tag ist.
set -uo pipefail
run() { bash /scripts/backup.sh || echo "FEHLER: automatische Sicherung fehlgeschlagen" >&2; }
[ -n "$(find "${BACKUP_DIR:?}" -maxdepth 1 -name 'nexora-*.dump.gpg' -mmin -1440)" ] || run
while true; do
  now=$(date -u +%s)
  next=$(date -u -d "today ${BACKUP_TIME:-02:30}" +%s) || exit 1
  [ "$next" -gt "$now" ] || next=$((next + 86400))
  sleep $((next - now)) &
  wait $!
  run
done
