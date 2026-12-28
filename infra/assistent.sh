# shellcheck shell=bash
# shellcheck disable=SC2034,SC2154
# Installationsassistent: wird von ./nexora install eingelesen und fragt nur, was wirklich nötig ist.
# Mit whiptail (auf Debian und Ubuntu vorhanden) als Dialoge, sonst als einfache Fragen im Text.
# Braucht infra/ports.sh. Setzt die Variablen new_mode, domain, app_port, http_port, https_port, forwarded, tenant, owner, email, skip_tenant und autobackup von cmd_install.

wiz_dialogs() { [ "${NEXORA_PLAIN:-0}" = 0 ] && [ "${TERM:-dumb}" != dumb ] && command -v whiptail >/dev/null 2>&1; }
wiz_cancel() { die 1 "Abgebrochen. Es wurde nichts eingerichtet. Später weiter mit: $(self) install"; }
wiz_rows() { printf '%s' $(($(fold -s -w 66 <<<"$1" | wc -l) + $2)); } # Fensterhöhe passend zum Text
wiz_box() { whiptail --backtitle "Nexora One einrichten" --ok-button Weiter --cancel-button Abbrechen --yes-button Ja --no-button Nein "$@" 3>&1 1>&2 2>&3; }

wiz_text() { # <Titel> <Frage> <Vorgabe> → Antwort
  local answer
  if wiz_dialogs; then wiz_box --title "$1" --inputbox "\n$2" "$(wiz_rows "$2" 9)" 72 "$3" || return 1; return; fi
  printf '\n%s\n' "$1" >&2
  read -r -p "$2${3:+ [$3]}: " answer >&2 || return 1
  printf '%s' "${answer:-$3}"
}
wiz_yes() { # <Titel> <Frage>: Vorgabe ist ja
  local answer
  if wiz_dialogs; then wiz_box --title "$1" --yesno "\n$2" "$(wiz_rows "$2" 8)" 72; return; fi
  printf '\n%s\n' "$1" >&2
  read -r -p "$2 (ja/nein) [ja]: " answer >&2 || return 1
  case ${answer:-ja} in [jJ]*) return 0 ;; *) return 1 ;; esac
}
wiz_note() {
  if wiz_dialogs; then wiz_box --title "$1" --msgbox "\n$2" "$(wiz_rows "$2" 8)" 72; else printf '\n%s\n%s\n' "$1" "$2" >&2; fi
}
wiz_choice() { # <Titel> <Frage> <Vorgabe> <Schlüssel Text>... → Schlüssel
  local title=$1 text=$2 preset=$3 answer i=0 n=1
  shift 3
  if wiz_dialogs; then wiz_box --title "$title" --notags --default-item "$preset" --menu "\n$text" "$(wiz_rows "$text" 14)" 76 $(($# / 2)) "$@" || return 1; return; fi
  printf '\n%s\n%s\n' "$title" "$text" >&2
  local keys=()
  while [ $# -gt 0 ]; do
    i=$((i + 1))
    keys+=("$1")
    [ "$1" != "$preset" ] || n=$i
    printf '  %s) %s\n' "$i" "$2" >&2
    shift 2
  done
  while :; do
    read -r -p "Auswahl [$n]: " answer >&2 || return 1
    answer=${answer:-$n}
    if [[ $answer =~ ^[0-9]+$ ]] && [ "$answer" -ge 1 ] && [ "$answer" -le "$i" ]; then printf '%s' "${keys[answer - 1]}"; return; fi
    printf 'Bitte eine Zahl von 1 bis %s eingeben.\n' "$i" >&2
  done
}

# Zeigt die Domain auf diesen Server? Hinter einem Router mit Portweiterleitung lässt sich das nicht sicher sagen.
wiz_dns_ok() {
  local found own
  found=$(getent ahosts "$1" 2>/dev/null | awk '{ print $1 }' | sort -u)
  own=$(hostname -I 2>/dev/null || true)
  [ -n "$found" ] || { WIZ_DNS="Zu $1 gibt es noch keinen DNS-Eintrag."; return 1; }
  local ip
  for ip in $found; do case " $own " in *" $ip "*) return 0 ;; esac; done
  WIZ_DNS="$1 zeigt auf $(printf '%s' "$found" | tr '\n' ' '), dieser Server hat ${own% }."
  return 1
}

# Port der Anwendung: der erste freie ist vorgeschlagen
wiz_app_port() {
  local text preset=${app_port:-3000} answer
  if ! port_busy "$preset"; then text="Port $preset ist frei."
  else
    text="Port $preset ist belegt$(port_owner "$preset")."
    preset=$(port_free "$preset") || preset=""
    [ -z "$preset" ] || text="$text Frei und empfohlen: $preset."
  fi
  while :; do
    answer=$(wiz_text "Schritt 1 von 3: Port" "$text Welchen Port verwenden?" "$preset") || wiz_cancel
    if ! port_valid "$answer"; then text="Bitte eine Zahl von 1 bis 65535 eingeben."
    elif port_busy "$answer"; then
      text="Port $answer ist belegt$(port_owner "$answer")."
      preset=$(port_free "$answer") || preset=""
      [ -z "$preset" ] || text="$text Frei und empfohlen: $preset."
    else app_port=$answer; return; fi
  done
}
# Eigene Domain: Sind 80 und 443 frei? Sonst dahinter betreiben, andere Ports mit Weiterleitung oder neu prüfen. Setzt how.
wiz_web_ports() {
  local busy http https answer
  while :; do
    http=${http_port:-80} https=${https_port:-443} busy=""
    ! port_busy "$http" || busy="Port $http ist belegt$(port_owner "$http"). "
    ! port_busy "$https" udp || busy="${busy}Port $https ist belegt$(port_owner "$https"). "
    [ -n "$busy" ] || return 0
    ! port_busy "$http" || http=$(port_free 8080) || http=8080
    ! port_busy "$https" udp || https=$(port_free 8443 udp) || https=8443
    answer=$(wiz_choice "Schritt 1 von 3: Ports" "${busy}Für HTTPS mit eigener Domain werden beide gebraucht. Was soll geschehen?" proxy \
      proxy "Hinter dem vorhandenen Webserver betreiben (empfohlen)" \
      other "Ports $http und $https nehmen; der Router leitet 80 und 443 dorthin" \
      again "Ich habe das andere Programm beendet: erneut prüfen") || wiz_cancel
    case $answer in
      proxy) how=proxy; return 0 ;;
      other) http_port=$http https_port=$https forwarded=1; return 0 ;;
    esac
  done
}

assistant() {
  local answer how summary
  # Vorgaben aus der Befehlszeile und aus dem vorigen Durchgang bleiben stehen
  how=domain
  while :; do
    [ "$forwarded" = 0 ] || { http_port="" https_port="" forwarded=0; }
    how=$(wiz_choice "Schritt 1 von 3: Erreichbarkeit" "Wie soll Nexora One erreichbar sein?" "$how" \
      domain "Im Internet unter eigener Domain, HTTPS automatisch" \
      proxy "Hinter einem vorhandenen Webserver (nginx, Traefik ...)" \
      local "Nur auf diesem Rechner, zum Ausprobieren") || wiz_cancel
    [ "$how" != domain ] || wiz_web_ports
    if [ "$how" != local ]; then
      while :; do
        answer=$(wiz_text "Schritt 1 von 3: Domain" "Unter welcher Domain? Zum Beispiel service.ihre-firma.de" "$domain") || wiz_cancel
        answer=${answer#http://}; answer=${answer#https://}; domain=${answer%%/*}
        if ! [[ $domain =~ ^([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$ ]]; then
          wiz_note "Domain prüfen" "\"$domain\" ist keine vollständige Domain."
        elif [ "$how" = domain ] && ! wiz_dns_ok "$domain"; then
          ! wiz_yes "Domain prüfen" "$WIZ_DNS Ohne passenden Eintrag gibt es kein HTTPS-Zertifikat. Hinter einem Router ist das normal, wenn er die Ports 80 und 443 weiterleitet. Trotzdem weiter?" || break
        else break; fi
      done
    fi
    [ "$how" = domain ] || wiz_app_port

    if [ "$skip_tenant" = 0 ]; then
      while :; do
        tenant=$(wiz_text "Schritt 2 von 3: Ihre Firma" "Name der Firma" "$tenant") || wiz_cancel
        [ -z "$tenant" ] || break
        wiz_note "Ihre Firma" "Bitte einen Namen eingeben. Er lässt sich später ändern."
      done
      while :; do
        owner=$(wiz_text "Schritt 2 von 3: Ihr Zugang" "Ihr Vor- und Nachname" "$owner") || wiz_cancel
        [ -z "$owner" ] || break
        wiz_note "Ihr Zugang" "Bitte Vor- und Nachnamen eingeben."
      done
      while :; do
        email=$(wiz_text "Schritt 2 von 3: Ihr Zugang" "Ihre E-Mail-Adresse zum Anmelden" "$email") || wiz_cancel
        [[ ! $email =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]] || break
        wiz_note "Ihr Zugang" "\"$email\" ist keine vollständige E-Mail-Adresse."
      done
    fi

    if [ -z "$autobackup" ]; then
      if wiz_yes "Schritt 3 von 3: Sicherung" "Jede Nacht automatisch und verschlüsselt sichern? (empfohlen)"; then autobackup=1; else autobackup=0; fi
    fi

    case $how in
      domain) summary="Adresse:    https://$domain" ;;
      proxy) summary="Adresse:    https://$domain (Ihr Webserver leitet an 127.0.0.1:$app_port weiter)" ;;
      local) summary="Adresse:    http://localhost:$app_port (nur dieser Rechner)" ;;
    esac
    [ "$how" != domain ] || [ "$forwarded" = 0 ] || summary="$summary
Router:     Port 80 auf $http_port und 443 auf $https_port weiterleiten"
    [ "$skip_tenant" = 1 ] || summary="$summary
Firma:      $tenant
Zugang:     $owner, $email"
    summary="$summary
Sicherung:  $([ "$autobackup" = 1 ] && echo "jede Nacht" || echo "nur von Hand")

Jetzt installieren? Das dauert etwa 5 bis 15 Minuten."
    if wiz_yes "Stimmt alles?" "$summary"; then break; fi
    if ! wiz_yes "Eingaben ändern" "Noch einmal von vorn? Ihre Eingaben sind vorbelegt."; then wiz_cancel; fi
    autobackup=""
  done
  new_mode=$how
}
