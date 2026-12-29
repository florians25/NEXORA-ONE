# shellcheck shell=bash
# Docker vergibt Adressbereiche für neue Netze aus einem kleinen Vorrat (etwa 30). Ist er aufgebraucht, sucht Nexora One
# sich selbst einen freien Bereich, statt fremde Netze oder die Einstellungen von Docker anzufassen.
# Wird von ./nexora eingelesen; braucht env_get, env_set, project, portal_apart, compose_all, say und die.

ip_number() { local a b c d; IFS=. read -r a b c d <<<"$1"; printf '%s' $(((a << 24) + (b << 16) + (c << 8) + d)); }
# Vergebene IPv4-Bereiche als "erste letzte": alle Docker-Netze und alles, wohin dieser Server schon Wege kennt (LAN, VPN)
subnets_used() {
  local ids net bits first hex mask
  ids=$(docker network ls -q)
  # shellcheck disable=SC2086
  docker network inspect $ids --format '{{range .IPAM.Config}}{{println .Subnet}}{{end}}' | grep -E '^[0-9.]+/[0-9]+$' |
    while IFS=/ read -r net bits; do first=$(ip_number "$net"); echo "$first $((first + (1 << (32 - bits)) - 1))"; done
  # Ziel und Maske stehen dort hexadezimal, niedrigstes Byte zuerst; Maske 0 ist die Standardroute
  awk 'NR > 1 && $8 != "00000000" { print $2, $8 }' /proc/net/route |
    while read -r hex mask; do
      first=$((0x${hex:6:2}${hex:4:2}${hex:2:2}${hex:0:2})) mask=$((0x${mask:6:2}${mask:4:2}${mask:2:2}${mask:0:2}))
      echo "$first $((first + (0xffffffff ^ mask)))"
    done
}
subnet_free() { # erste drei Stellen eines freien /24
  local used a b first from to busy
  used=$(subnets_used) || true
  for a in {201..254}; do
    for b in {0..255}; do
      first=$(ip_number "10.$a.$b.0") busy=0
      while read -r from to; do
        if [ -n "$from" ] && [ "$from" -le $((first + 255)) ] && [ "$to" -ge "$first" ]; then busy=1; break; fi
      done <<<"$used"
      [ "$busy" = 1 ] || { printf '10.%s.%s' "$a" "$b"; return 0; }
    done
  done
  return 1
}
# Vor dem ersten Start eines Netzes: Hat Docker noch genug Adressbereiche? Sonst einen eigenen festlegen.
networks_ready() {
  local name names=(internal edge egress) probe made=() full=0 error="" base
  [ -z "$(env_get DOCKER_SUBNET)" ] || return 0
  ! portal_apart || names+=(portal)
  for name in "${names[@]}"; do
    ! docker network inspect "$(project)_$name" >/dev/null 2>&1 || continue
    probe="$(project)_probe_$name"
    docker network rm "$probe" >/dev/null 2>&1 || true
    if error=$(docker network create "$probe" 2>&1); then made+=("$probe"); else full=1; break; fi
  done
  [ ${#made[@]} = 0 ] || docker network rm "${made[@]}" >/dev/null
  [ "$full" = 1 ] || return 0
  # "all predefined address pools have been fully subnetted", ältere Fassungen: "could not find an available … address pool"
  case $error in *"address pool"*) ;; *) printf '%s\n' "$error"; return 1 ;; esac
  base=$(subnet_free) || die "Docker hat keine Adressbereiche mehr für neue Netze, und unter 10.201.0.0 bis 10.254.255.0 ist keiner frei. Eigenen Bereich in infra/.env eintragen, z. B. DOCKER_SUBNET=192.168.77"
  # Schon angelegte eigene Netze haben noch den alten Bereich. Entfernt werden nur Container und Netze von Nexora One, keine Daten.
  compose_all down --remove-orphans
  env_set DOCKER_SUBNET "$base"
  echo "Docker hatte keine Adressbereiche mehr frei; Nexora One nutzt $base.0/24."
}
