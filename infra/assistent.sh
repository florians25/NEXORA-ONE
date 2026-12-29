# shellcheck shell=bash
# shellcheck disable=SC2034,SC2154
# Installationsassistent: wird von ./nexora install eingelesen und fragt nur, was wirklich nötig ist.
# Mit whiptail (auf Debian und Ubuntu vorhanden) als Dialoge, sonst als einfache Fragen im Text.
# Braucht infra/ports.sh. Setzt die Variablen new_mode, domain, portal_domain, app_port, portal_port, bind, http_port, https_port, forwarded, tenant, owner, email, skip_tenant und autobackup von cmd_install.

wiz_dialogs() { [ "${NEXORA_PLAIN:-0}" = 0 ] && [ "${TERM:-dumb}" != dumb ] && command -v whiptail >/dev/null 2>&1; }
wiz_cancel() { die 1 "Abgebrochen. Es wurde nichts eingerichtet. Später weiter mit: $(self) install"; }
wiz_rows() { printf '%s' $(($(fold -s -w 66 <<<"$1" | wc -l) + $2)); } # Fensterhöhe passend zum Text
# whiptail liest vom eigenen Terminal der Sitzung statt von der Eingabe. Bei "curl | sudo bash" kommen dort keine Tasten an (install.sh, terminal):
# In einer eigenen Sitzung ohne Terminal nimmt es die Eingabe, sofern auch der Fehlerkanal kein Terminal ist (Antwort auffangen oder nach /dev/null).
wiz_box() { ${NEXORA_DETACH:+setsid -w} whiptail --backtitle "Nexora One einrichten" --ok-button Weiter --cancel-button Abbrechen --yes-button Ja --no-button Nein "$@" 3>&1 1>&2 2>&3; }

wiz_text() { # <Titel> <Frage> <Vorgabe> → Antwort
  local answer
  if wiz_dialogs; then wiz_box --title "$1" --inputbox "\n$2" "$(wiz_rows "$2" 9)" 72 "$3" || return 1; return; fi
  printf '\n%s\n' "$1" >&2
  read -r -p "$2${3:+ [$3]}: " answer >&2 || return 1
  printf '%s' "${answer:-$3}"
}
wiz_yes() { # <Titel> <Frage>: Vorgabe ist ja
  local answer
  if wiz_dialogs; then wiz_box --title "$1" --yesno "\n$2" "$(wiz_rows "$2" 8)" 72 >/dev/null; return; fi
  printf '\n%s\n' "$1" >&2
  read -r -p "$2 (ja/nein) [ja]: " answer >&2 || return 1
  case ${answer:-ja} in [jJ]*) return 0 ;; *) return 1 ;; esac
}
wiz_note() {
  if wiz_dialogs; then wiz_box --title "$1" --msgbox "\n$2" "$(wiz_rows "$2" 8)" 72 >/dev/null; else printf '\n%s\n%s\n' "$1" "$2" >&2; fi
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

# Zeigt, was frei ist, und schlägt einen Port vor
wiz_port() { # <Variable: app_port|portal_port> <Wofür> <Vorgabe> [vergebener Port]
  local -n wanted=$1
  local text preset=${wanted:-$3} answer taken=${4:-}
  wiz_port_ok() { [ "$1" != "$taken" ] && ! port_busy "$1"; }
  wiz_port_next() { # erster freier ab $1, nicht der schon vergebene
    preset=$(port_free "$1") || preset=""
    if [ -n "$preset" ] && [ "$preset" = "$taken" ]; then preset=$(port_free $((taken + 1))) || preset=""; fi
  }
  text="Auf diesem Server sind frei: $(ports_free 9 | port_list)."
  wiz_port_ok "$preset" || wiz_port_next "$preset"
  while :; do
    answer=$(wiz_text "Schritt 1 von 3: Port" "$text Port für $2?" "$preset") || wiz_cancel
    if ! port_valid "$answer"; then text="Bitte eine Zahl von 1 bis 65535 eingeben."
    elif ! wiz_port_ok "$answer"; then
      if [ "$answer" = "$taken" ]; then text="Port $answer nimmt schon die Anwendung."; else text="Port $answer ist belegt$(port_owner "$answer")."; fi
      wiz_port_next "$answer"
      [ -z "$preset" ] || text="$text Frei und empfohlen: $preset."
    else wanted=$answer; return; fi
  done
}
# service.firma.de → portal.firma.de, firma.de → portal.firma.de
wiz_portal_name() { local rest=${1#*.}; case $rest in *.*) printf 'portal.%s' "$rest" ;; *) printf 'portal.%s' "$1" ;; esac; }
wiz_domain() { # <Variable> <Frage> <Vorgabe>
  local -n name=$1
  local answer
  while :; do
    answer=$(wiz_text "Schritt 1 von 3: Domain" "$2" "${name:-$3}") || wiz_cancel
    name=$(domain_only "$answer")
    if ! [[ $name =~ ^([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$ ]]; then wiz_note "Domain prüfen" "\"$name\" ist keine vollständige Domain."
    else return 0; fi
  done
}
# Ohne eigenen Proxy muss die Domain für das Zertifikat hierher zeigen. Nutzt how von assistant.
wiz_reachable() { # <Variable> <Frage> <Vorgabe>
  local -n reached=$1
  while :; do
    wiz_domain "$1" "$2" "$3"
    if [ "$how" != domain ] || wiz_dns_ok "$reached"; then return 0; fi
    ! wiz_yes "Domain prüfen" "$WIZ_DNS Ohne passenden Eintrag gibt es kein HTTPS-Zertifikat. Hinter einem Router ist das normal, wenn er die Ports 80 und 443 weiterleitet. Trotzdem weiter?" || return 0
  done
}
# Wo läuft der Proxy? Danach richtet sich, auf welcher Adresse die Ports offen sind. Setzt place und bind.
wiz_place() {
  local found text="Wo läuft Ihr Proxy Manager?"
  found=$(proxy_container)
  if [ -z "$place" ]; then if [ -n "$found" ]; then place=docker; else place=host; fi; fi
  [ -z "$found" ] || text="Gefunden: Container $found. $text"
  place=$(wiz_choice "Schritt 1 von 3: Proxy" "$text" "$place" \
    docker "In Docker auf diesem Server" \
    host "Direkt auf diesem Server, ohne Docker" \
    other "Auf einem anderen Rechner im Netz") || wiz_cancel
  bind=$(bind_for "$place")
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
  local how summary place="" target
  # Vorgaben aus der Befehlszeile und aus dem vorigen Durchgang bleiben stehen
  how=proxy
  while :; do
    [ "$forwarded" = 0 ] || { http_port="" https_port="" forwarded=0; }
    how=$(wiz_choice "Schritt 1 von 3: Erreichbarkeit" "Wie soll Nexora One erreichbar sein?" "$how" \
      proxy "Hinter einem Proxy Manager oder Webserver (empfohlen)" \
      domain "Ohne Proxy: eigene Domain, HTTPS automatisch" \
      local "Nur auf diesem Rechner, zum Ausprobieren") || wiz_cancel
    [ "$how" != domain ] || wiz_web_ports
    if [ "$how" != local ]; then
      wiz_reachable domain "Domain der Anwendung für Ihr Team? Zum Beispiel service.ihre-firma.de" ""
      while :; do
        wiz_reachable portal_domain "Domain des Kundenportals? Es läuft aus Sicherheitsgründen getrennt." "$(wiz_portal_name "$domain")"
        [ "$portal_domain" = "$domain" ] || break
        wiz_note "Domain prüfen" "Das Kundenportal braucht eine eigene Domain."
        portal_domain=""
      done
    fi
    [ "$how" != proxy ] || wiz_place
    if [ "$how" != domain ]; then
      wiz_port app_port "die Anwendung" 3000
      wiz_port portal_port "das Kundenportal" $((app_port + 1)) "$app_port"
    fi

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
      domain)
        summary="Anwendung:  https://$domain
Portal:     https://$portal_domain"
        ;;
      proxy)
        target=$(bind_target "$bind")
        summary="Anwendung:  https://$domain → $target:$app_port
Portal:     https://$portal_domain → $target:$portal_port"
        ;;
      local)
        summary="Anwendung:  http://localhost:$app_port (nur dieser Rechner)
Portal:     http://localhost:$portal_port"
        ;;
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
  [ "$how" != local ] || portal_domain=""
  new_mode=$how
}
