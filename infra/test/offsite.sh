#!/usr/bin/env bash
# Prüft infra/offsite.sh gegen einen echten SFTP- und einen S3-Server in Wegwerf-Containern.
# Aufruf: infra/test/offsite.sh [arbeitsverzeichnis]   (braucht Docker und openssh-client)
set -euo pipefail
SRC=$(cd "$(dirname "$0")/.." && pwd)
WORK=${1:-$(mktemp -d)}
N=nexora-offsite-test
SECRET=Ganz-Geheimer-S3-Schluessel-4711
RCLONE=${RCLONE_IMAGE:-rclone/rclone:1.71.2}
die() { printf 'TEST FEHLGESCHLAGEN: %s\n' "$*" >&2; exit 1; }
check() { local what=$1; shift; "$@" >/dev/null || die "$what"; printf 'ok: %s\n' "$what"; }
cleanup() { docker rm -f "$N-sftp" "$N-s3" >/dev/null 2>&1 || true; docker network rm "$N" >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup
mkdir -p "$WORK"/{backups,state,key}
# Im Container schreibt root ohne DAC_OVERRIDE; gehört das Verzeichnis einem anderen Benutzer, braucht es offene Rechte
chmod 777 "$WORK/state"
[ -f "$WORK/key/id_ed25519" ] || ssh-keygen -q -t ed25519 -N "" -f "$WORK/key/id_ed25519"
docker network create "$N" >/dev/null
docker run -d --name "$N-sftp" --network "$N" -v "$WORK/key/id_ed25519.pub:/home/sicherung/.ssh/keys/a.pub:ro" atmoz/sftp:alpine sicherung::1001::ziel >/dev/null
docker run -d --name "$N-s3" --network "$N" versity/versitygw:latest --access testzugang --secret "$SECRET" posix /tmp >/dev/null
ip() { docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$1"; }
sftp_ip=$(ip "$N-sftp")
for _ in $(seq 30); do ssh-keyscan "$sftp_ip" 2>/dev/null >"$WORK/key/known_hosts" && [ -s "$WORK/key/known_hosts" ] && break; sleep 1; done
sed -i "s/^$sftp_ip /$N-sftp /" "$WORK/key/known_hosts"

common=(--rm --network "$N" --read-only --tmpfs /tmp --cap-drop ALL --cap-add DAC_READ_SEARCH -v "$SRC/offsite.sh:/scripts/offsite.sh:ro"
  -v "$WORK/backups:/backups:ro" -v "$WORK/state:/state" --entrypoint sh)
sftp=(-v "$WORK/key:/offsite:ro" -e OFFSITE_TYPE=sftp -e "OFFSITE_SFTP_HOST=$N-sftp" -e OFFSITE_SFTP_USER=sicherung -e OFFSITE_SFTP_PATH=ziel/nexora)
s3=(-e OFFSITE_TYPE=s3 -e "OFFSITE_S3_ENDPOINT=http://$N-s3:7070" -e OFFSITE_S3_BUCKET=sicherungen -e OFFSITE_S3_REGION=us-east-1 -e OFFSITE_S3_ACCESS_KEY=testzugang -e "OFFSITE_S3_SECRET_KEY=$SECRET")
run() { docker run "${common[@]}" "$RCLONE" /scripts/offsite.sh "$@"; }
fails() { ! "$@" >"$WORK/out" 2>&1; }
backup_set() { # <Zeitpunkt>
  local part
  for part in erasures.gpg files.tar.gpg dump.gpg; do
    printf 'verschlüsselt %s %s' "$1" "$part" >"$WORK/backups/nexora-$1.$part"
    (cd "$WORK/backups" && sha256sum "nexora-$1.$part" >"nexora-$1.$part.sha256")
  done
}
old=$(date -u -d '-200 days' +%Y%m%dT%H%M%SZ)
mid=$(date -u -d '-40 days' +%Y%m%dT%H%M%SZ)
new=$(date -u -d '-1 hour' +%Y%m%dT%H%M%SZ)
backup_set "$old"; backup_set "$mid"; backup_set "$new"
echo geheim >"$WORK/backups/passphrase.txt"

base=("${common[@]}")
for kind in sftp s3; do
  printf '\n## %s\n' "$kind"
  if [ "$kind" = sftp ]; then common=("${base[@]}" "${sftp[@]}"); else
    common=("${base[@]}" "${s3[@]}")
    docker run --rm --network "$N" -e RCLONE_CONFIG_Z_TYPE=s3 -e RCLONE_CONFIG_Z_PROVIDER=Other -e "RCLONE_CONFIG_Z_ENDPOINT=http://$N-s3:7070" -e RCLONE_CONFIG_Z_REGION=us-east-1 \
      -e RCLONE_CONFIG_Z_ACCESS_KEY_ID=testzugang -e "RCLONE_CONFIG_Z_SECRET_ACCESS_KEY=$SECRET" "$RCLONE" mkdir z:sicherungen
  fi
  check "$kind: Verbindungsprobe" run test
  check "$kind: Auslagerung" run once
  run list | sort >"$WORK/list"
  check "$kind: Sätze vollständig, abgelaufener Satz nicht übertragen" test "$(wc -l <"$WORK/list")" = 12
  check "$kind: nur verschlüsselte Dateien" test -z "$(grep -vE '^nexora-.*\.gpg(\.sha256)?$' "$WORK/list" || true)"
  check "$kind: Zustand festgehalten" grep -q '"result":"ok".*nexora-'"$new" "$WORK/state/offsite-success.json"
  run fetch "nexora-$new.dump.gpg" >"$WORK/fetched"
  check "$kind: Zurückholen liefert dieselben Bytes" cmp "$WORK/fetched" "$WORK/backups/nexora-$new.dump.gpg"

  # Lokal alles fort oder beschädigt: am Ziel bleibt alles
  mv "$WORK/backups" "$WORK/beiseite"; mkdir "$WORK/backups"
  check "$kind: ohne lokale Sicherung kein Erfolg" fails run once
  check "$kind: Ziel unverändert nach lokalem Verlust" test "$(run list | wc -l)" = 12
  broken=$(date -u +%Y%m%dT%H%M%SZ)
  backup_set "$broken"; echo Schaden >>"$WORK/backups/nexora-$broken.files.tar.gpg"
  check "$kind: beschädigter Satz wird abgelehnt" fails run once
  check "$kind: Fehlschlag festgehalten, letzter Erfolg bleibt" sh -c "grep -q '\"result\":\"failed\".*Prüfsumme' '$WORK/state/offsite.json' && grep -q '$new' '$WORK/state/offsite-success.json'"
  check "$kind: Ziel weiterhin unverändert" test "$(run list | wc -l)" = 12
  mv "$WORK/backups" "$WORK/verworfen-$kind"; mv "$WORK/beiseite" "$WORK/backups"

  # Aufbewahrung am Ziel: erst über der Mindestzahl, dann nur Abgelaufenes
  common+=(-e OFFSITE_KEEP_DAYS=30)
  check "$kind: Mindestzahl hält Abgelaufenes" run once
  check "$kind: nichts entfernt" test "$(run list | wc -l)" = 12
  common+=(-e OFFSITE_KEEP_MIN=1)
  check "$kind: Aufräumen" run once
  check "$kind: Zustand nennt auch nach dem Aufräumen den neuesten Satz" grep -q "\"file\":\"nexora-$new" "$WORK/state/offsite-success.json"
  check "$kind: nur der neueste Satz bleibt" test "$(run list | grep -c "$new")" = "$(run list | wc -l)"
done

printf '\n## Fehlerfälle\n'
common=("${base[@]}" "${sftp[@]}")
cp "$WORK/key/known_hosts" "$WORK/known_hosts.gut"
ssh-keygen -q -t ed25519 -N "" -f "$WORK/fremd-$$"
echo "$N-sftp $(cut -d' ' -f1,2 "$WORK/fremd-$$.pub")" >"$WORK/key/known_hosts"
check "falscher Hostschlüssel wird abgelehnt" fails run once
cat "$WORK/out"
check "Meldung nennt den Hostschlüssel" grep -qi "knownhosts\|key mismatch\|key is unknown" "$WORK/out"
: >"$WORK/key/known_hosts"
check "fehlender Hostschlüssel wird abgelehnt" fails run once
cp "$WORK/known_hosts.gut" "$WORK/key/known_hosts"
common=("${base[@]}" "${s3[@]}" -e OFFSITE_S3_ACCESS_KEY=falsch)
check "falscher S3-Zugang wird abgelehnt" fails run once
cat "$WORK/out"
check "keine Zugangsdaten in Meldung und Zustand" test -z "$(cat "$WORK/out" "$WORK"/state/*.json | grep -F "$SECRET" || true)"
# Zugangsdaten stehen nur in der Umgebung: weder das Skript noch seine Aufrufe erhalten sie als Argument
common=("${base[@]}" "${s3[@]}" -d --name "$N-loop")
docker run "${common[@]/--rm/--init}" "$RCLONE" /scripts/offsite.sh loop >/dev/null
seen=""
for _ in $(seq 20); do seen+=$(docker top "$N-loop" -eo args 2>/dev/null || true); sleep 0.1; done
docker rm -f "$N-loop" >/dev/null
check "keine Zugangsdaten in der Prozessliste" test -z "$(grep -F "$SECRET" <<<"$seen" || true)"
printf '\nAlle Prüfungen bestanden\n'
