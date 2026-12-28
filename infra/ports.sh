# shellcheck shell=bash
# Belegte Ports erkennen und freie empfehlen; wird von ./nexora install eingelesen.

port_valid() { [[ $1 =~ ^[1-9][0-9]{0,4}$ ]] && [ "$1" -le 65535 ]; }

port_listed() { awk -v port=":$1" -v state="$2" 'substr($2, length($2) - 4) == port && $4 == state { found = 1 } END { exit !found }'; }

# Lauscht auf dem Port schon etwas, egal auf welcher Adresse? "udp" prüft zusätzlich UDP (HTTP/3 auf dem HTTPS-Port).
port_busy() { # <Port> [udp]
  local hex
  hex=$(printf '%04X' "$1")
  # Ohne IPv6 fehlen die Dateien mit 6. 0A = lauscht (TCP), 07 = offen (UDP)
  if { cat /proc/net/tcp /proc/net/tcp6 2>/dev/null || true; } | port_listed "$hex" 0A; then return 0; fi
  if [ "${2:-}" = udp ] && { cat /proc/net/udp /proc/net/udp6 2>/dev/null || true; } | port_listed "$hex" 07; then return 0; fi
  # Docker kann Ports auch ohne lauschendes Programm weiterleiten
  if [ -n "$(docker ps -q --filter "publish=$1" 2>/dev/null)" ]; then return 0; fi
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}

# Wer belegt den Port? " (Container web)", " (nginx)" oder nichts, wenn es sich nicht feststellen lässt
port_owner() {
  local name
  name=$(docker ps --filter "publish=$1" --format '{{.Names}}' 2>/dev/null | head -n 1 || true)
  if [ -n "$name" ]; then printf ' (Container %s)' "$name"; return 0; fi
  name=$(ss -Hltnup "sport = :$1" 2>/dev/null | sed -n 's/.*users:(("\([^"]*\)".*/\1/p' | head -n 1 || true)
  [ -z "$name" ] || printf ' (%s)' "$name"
}

# Erster freier Port ab der Angabe
port_free() { # <Port> [udp]
  local port=$1 end=$(($1 + 200))
  while [ "$port" -le 65535 ] && [ "$port" -lt "$end" ]; do
    if ! port_busy "$port" "${2:-}"; then printf '%s' "$port"; return 0; fi
    port=$((port + 1))
  done
  return 1
}
