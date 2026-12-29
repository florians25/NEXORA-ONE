#!/usr/bin/env bash
# Nexora One auf Debian oder Ubuntu installieren:
#   curl -fsSL https://raw.githubusercontent.com/florians25/nexora-one/HEAD/install.sh | sudo bash
# Richtet Docker ein (falls es fehlt), holt Nexora One nach /opt/nexora, legt den Befehl "nexora" an
# und startet den Installationsassistenten. Ohne Rückfragen: ... | sudo bash -s -- --domain NAME --tenant-name ... --yes
#   NEXORA_DIR   Zielverzeichnis (/opt/nexora)      NEXORA_REPO  Git-Quelle
#   --only-packages  nur Docker und Hilfsprogramme einrichten
set -euo pipefail

say() { printf '%s\n' "$*"; }
die() { printf 'FEHLER: %s\n' "$*" >&2; exit 1; }
apt_get() { DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=300 -q "$@"; }

# Terminal für Rückfragen. Bei "curl | sudo bash" gibt sudo dem Programm ein eigenes Terminal, reicht aber keine Tasten
# dorthin weiter, weil die Eingabe eine Pipe ist (Vorgabe use_pty). Dann direkt das Terminal nehmen, in dem sudo selbst läuft.
terminal() {
  local pid=$$ name parent found="" fd link
  if [ ! -t 0 ]; then
    while [ "$pid" -gt 1 ] && [ -r "/proc/$pid/status" ]; do
      name=$(awk '/^Name:/ { print $2 }' "/proc/$pid/status") parent=$(awk '/^PPid:/ { print $2 }' "/proc/$pid/status")
      if [ "$name" = sudo ]; then
        for fd in 2 1; do
          link=$(readlink "/proc/$pid/fd/$fd" 2>/dev/null || true)
          case $link in /dev/pts/* | /dev/tty*) found=$link; break ;; esac
        done
      elif [ -n "$found" ]; then break; fi
      pid=$parent
    done
  fi
  if [ -n "$found" ] && { : <"$found"; } 2>/dev/null; then TTY=$found; export NEXORA_DETACH=1; else TTY=/dev/tty; fi
  { : <"$TTY"; } 2>/dev/null
}

packages() {
  local missing=() p
  for p in git curl ca-certificates whiptail; do
    dpkg-query -W -f='${Status}' "$p" 2>/dev/null | grep -q '^install ok installed' || missing+=("$p")
  done
  if [ ${#missing[@]} -gt 0 ]; then
    say "== Hilfsprogramme installieren: ${missing[*]}"
    apt_get update >/dev/null
    apt_get install -y --no-install-recommends "${missing[@]}" >/dev/null || die "Die Pakete ${missing[*]} ließen sich nicht installieren."
  fi
}

docker_setup() { # <debian|ubuntu> <Codename>
  if command -v docker >/dev/null 2>&1; then
    docker compose version >/dev/null 2>&1 || die "Docker ist vorhanden, aber ohne das Plugin \"docker compose\". Bitte nachinstallieren: apt-get install docker-compose-plugin (oder docker-compose-v2), dann erneut starten."
    say "== Docker ist schon da und bleibt unverändert"
  else
    say "== Docker installieren (offizielle Paketquelle download.docker.com)"
    install -m 0755 -d /etc/apt/keyrings
    curl -fsSL "https://download.docker.com/linux/$1/gpg" -o /etc/apt/keyrings/docker.asc || die "download.docker.com ist nicht erreichbar."
    chmod a+r /etc/apt/keyrings/docker.asc
    printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/%s %s stable\n' "$(dpkg --print-architecture)" "$1" "$2" >/etc/apt/sources.list.d/docker.list
    apt_get update >/dev/null || die "Die Paketquelle von Docker kennt $1 $2 nicht oder ist nicht erreichbar."
    # --no-remove: vorhandene Pakete werden nie stillschweigend entfernt
    apt_get install -y --no-remove docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null ||
      die "Docker ließ sich nicht installieren. Stören vorhandene Pakete wie containerd oder podman-docker? Hinweise: https://docs.docker.com/engine/install/"
  fi
  if [ -d /run/systemd/system ]; then systemctl enable --now docker >/dev/null 2>&1 || true; fi
}

swap_setup() { # Beim Bauen braucht der Server rund 4 GB Speicher
  local ram swap answer
  ram=$(awk '/^MemTotal:/ { print int($2 / 1024) }' /proc/meminfo)
  swap=$(awk '/^SwapTotal:/ { print int($2 / 1024) }' /proc/meminfo)
  [ $((ram + swap)) -lt 3600 ] && [ ! -e /swapfile ] || return 0
  answer=nein
  if [ "$ASK" = 1 ]; then read -r -p "Der Server hat nur $ram MB Arbeitsspeicher. Eine Auslagerungsdatei mit 3 GB anlegen, damit die Installation sicher durchläuft? (ja/nein) [ja]: " answer <"$TTY" || answer=nein; fi
  case ${answer:-ja} in
    [jJ]*)
      if (umask 077; fallocate -l 3G /swapfile) && mkswap /swapfile >/dev/null && swapon /swapfile; then
        grep -q '^/swapfile ' /etc/fstab || printf '/swapfile none swap sw 0 0\n' >>/etc/fstab
        say "== Auslagerungsdatei /swapfile angelegt"
      else rm -f /swapfile; say "Hinweis: Die Auslagerungsdatei ließ sich nicht anlegen. Es geht ohne sie weiter."; fi
      ;;
    *) say "Hinweis: Wenig Arbeitsspeicher ($ram MB). Empfohlen sind 4 GB oder eine Auslagerungsdatei." ;;
  esac
}

main() {
  local dir=${NEXORA_DIR:-/opt/nexora} repo=${NEXORA_REPO:-https://github.com/florians25/nexora-one.git} only=0 args=() a id codename
  ASK=0
  # Über "curl | bash" ist die Eingabe schon belegt; gefragt wird deshalb direkt am Terminal
  if terminal; then ASK=1; fi
  for a in "$@"; do
    case $a in
      --only-packages) only=1 ;;
      --yes | -y) ASK=0; args+=("$a") ;;
      *) args+=("$a") ;;
    esac
  done
  [ "$(id -u)" = 0 ] || die "Bitte mit sudo oder als root starten."
  [ -r /etc/os-release ] || die "Unbekanntes System. Unterstützt werden Debian und Ubuntu."
  # shellcheck source=/dev/null
  id=$(. /etc/os-release && printf '%s' "$ID")
  # shellcheck source=/dev/null
  codename=$(. /etc/os-release && printf '%s' "${UBUNTU_CODENAME:-${VERSION_CODENAME:-}}")
  case $id in debian | ubuntu) ;; *) die "Dieses Programm unterstützt Debian und Ubuntu, nicht \"$id\". Mit vorhandenem Docker geht es von Hand: docs/installation.md" ;; esac
  case $(dpkg --print-architecture) in amd64 | arm64) ;; *) die "Nötig ist ein 64-Bit-System (amd64 oder arm64)." ;; esac

  # NEXORA_VERSION steht erst darin, wenn die Anwendung einmal gestartet ist. Vorher geht es mit der Installation weiter.
  if [ -f "$dir/infra/.env" ] && grep -q '^NEXORA_VERSION=.' "$dir/infra/.env"; then
    say "Nexora One ist in $dir schon installiert. Neue Version einspielen: sudo nexora update"
    exit 0
  fi
  packages
  docker_setup "$id" "$codename"
  [ "$only" = 0 ] || { say "Pakete sind eingerichtet."; exit 0; }
  docker info >/dev/null 2>&1 || die "Docker läuft nicht. Siehe: systemctl status docker"
  swap_setup

  if [ -e "$dir/nexora" ]; then
    say "== Vorhandenes Verzeichnis $dir verwenden (abgebrochene Installation fortsetzen)"
    [ ! -d "$dir/.git" ] || git -C "$dir" pull --quiet --ff-only 2>/dev/null || say "Hinweis: Der neueste Stand ließ sich nicht holen. Es geht mit dem vorhandenen weiter."
  else
    [ ! -e "$dir" ] || [ -z "$(ls -A "$dir")" ] || die "$dir ist nicht leer. Anderes Ziel wählen: NEXORA_DIR=/pfad"
    say "== Nexora One nach $dir holen"
    git clone --quiet "$repo" "$dir" || die "Nexora One ließ sich nicht herunterladen."
  fi
  if [ ! -e /usr/local/bin/nexora ] || [ -L /usr/local/bin/nexora ]; then ln -sfn "$dir/nexora" /usr/local/bin/nexora
  else say "Hinweis: /usr/local/bin/nexora gehört einem anderen Programm. Aufruf hier: $dir/nexora"; fi

  if [ "$ASK" = 1 ]; then "$dir/nexora" install ${args[@]+"${args[@]}"} <"$TTY"
  else "$dir/nexora" install ${args[@]+"${args[@]}"} </dev/null; fi
}
# Erst wenn alles übertragen ist, beginnt die Arbeit
main "$@"
