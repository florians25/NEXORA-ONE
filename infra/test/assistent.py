#!/usr/bin/env python3
"""Bedient den Installationsassistenten an einem Pseudo-Terminal: als Text und als Dialoge (whiptail).

Aufruf: infra/test/assistent.py   (braucht bash; ohne whiptail wird der zweite Teil übersprungen)
"""
import os
import pty
import re
import select
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time

ROOT = os.path.realpath(os.path.join(os.path.dirname(__file__), "..", ".."))
RUN = r"""
set -euo pipefail
die() { shift; echo "ABGEBROCHEN: $*"; exit 1; }
self() { printf nexora; }
new_mode="" domain="" portal_domain="" portal_port="" bind="" app_port="" tenant="" owner="" email="" skip_tenant=0 autobackup="" http_port="" https_port="" forwarded=0
domain_only() { local d=${1#http://}; d=${d#https://}; printf '%s' "${d%%/*}"; }
. "$1/infra/ports.sh"
. "$1/infra/assistent.sh"
# Belegt ist, was der Test vorgibt, unabhängig vom Rechner
port_busy() { case " $BUSY " in *" $1 "*) return 0 ;; *) return 1 ;; esac; }
port_owner() { printf ' (nginx)'; }
docker() { case $1 in ps) [ -z "$NPM" ] || echo "npm-app jc21/nginx-proxy-manager:latest" ;; network) echo 172.17.0.1 ;; esac; }
hostname() { echo 192.0.2.10; }
assistant
printf 'ERGEBNIS|%s|%s|%s|%s|%s|%s|%s|\n' "$new_mode" "$domain" "$app_port" "$tenant" "$owner" "$email" "$autobackup"
printf 'PORTS|%s|%s|%s|\n' "$http_port" "$https_port" "$forwarded"
printf 'PORTAL|%s|%s|%s|\n' "$portal_domain" "$portal_port" "$bind"
"""


def piped(busy, npm, plain):
    """Wie "curl … | sudo bash": das Programm kommt über die Eingabe, das Terminal sucht install.sh"""
    terminal = re.search(r"^terminal\(\) \{.*?^\}", open(f"{ROOT}/install.sh").read(), re.S | re.M)[0]
    script = f'BUSY="{busy}" NPM="{npm}" NEXORA_PLAIN={int(plain)}\n{terminal}\nmain() {{\nterminal\n{RUN}\n}}\nmain "$@"\n'
    assert script.count("\nassistant\n") == 1
    return script.replace("\nassistant\n", '\nassistant <"$TTY"\n')


def run(answers, plain, busy="", npm="", sudo=False):
    """answers: Liste aus (Muster im Bild, Eingabe)"""
    script = piped(busy, npm, plain) if sudo else ""
    pid, fd = pty.fork()
    if pid == 0:
        os.environ.update(BUSY=busy, NPM=npm, NEXORA_PLAIN="1" if plain else "0", TERM="xterm", LINES="30", COLUMNS="100", LC_ALL="C.UTF-8")
        if sudo:
            with tempfile.NamedTemporaryFile("w", suffix=".sh", delete=False) as f:
                f.write(script)
            os.execvp("bash", ["bash", "--norc", "-ic", 'cat "$1" | sudo bash -s -- "$2"; rm -f "$1"', "test", f.name, ROOT])
        os.execvp("bash", ["bash", "-c", RUN, "test", ROOT])
    seen, fresh, end = "", "", time.time() + 30
    answers = list(answers)
    while time.time() < end:
        ready, _, _ = select.select([fd], [], [], 0.3)
        if ready:
            try:
                data = os.read(fd, 65536)
            except OSError:
                break
            if not data:
                break
            text = re.sub(r"\x1b[\[(][0-9;?]*[a-zA-Z]?", " ", data.decode(errors="replace"))
            seen += text
            fresh += text
        elif answers and re.search(answers[0][0], re.sub(r"\s+", " ", fresh)):
            fresh = ""
            os.write(fd, answers.pop(0)[1].encode())
    else:
        os.kill(pid, signal.SIGKILL)  # hängt: lieber mit dem letzten Bild scheitern
    os.close(fd)
    os.waitpid(pid, 0)
    return seen, answers


def expect(name, seen, rest, result):
    if result not in seen or rest:
        sys.exit(f"TEST FEHLGESCHLAGEN: {name}\nerwartet: {result}\noffen: {rest}\n{seen[-3000:]}")
    print(f"ok: {name}")


def lines(*pairs):
    return [(pattern, text + "\n") for pattern, text in pairs]


FIRMA = lines(("Name der Firma", 'Muster & Söhne "IT"'), ("Nachname", "Kim Beispiel"), ("zum Anmelden", "kim@example.org"))

ENDE = lines(("Jede Nacht", "ja"), ("Jetzt installieren", "ja"))
seen, rest = run(lines(
    ("Auswahl", "9"), ("von 1 bis 3", "2"), ("Domain der Anwendung", "falsch"), ("keine vollständige Domain", "https://service.nordlicht.invalid/x"),
    ("Zu service.*DNS-Eintrag", "ja"), (r"\[portal\.nordlicht\.invalid\]", ""), ("Zu portal.*DNS-Eintrag", "ja"), ("Name der Firma", ""), ("Bitte einen Namen", 'Muster & Söhne "IT"'), ("Nachname", "Kim Beispiel"), ("zum Anmelden", "kim"),
    ("keine vollständige E-Mail", "kim@example.org")) + ENDE, True)
expect("Text: Domain, Falscheingaben werden erneut gefragt", seen, rest, 'ERGEBNIS|domain|service.nordlicht.invalid||Muster & Söhne "IT"|Kim Beispiel|kim@example.org|1|')
expect("Text: Domain, Kundenportal", seen, rest, "PORTAL|portal.nordlicht.invalid|||")

# Der übliche Fall: Nginx Proxy Manager in Docker, alles mit Eingabetaste bestätigt
NPM = lines((r"Auswahl \[1\]", ""), ("Domain der Anwendung", "service.example.org"), (r"Kundenportals.*\[portal\.example\.org\]", ""), (r"Container npm-app.*Auswahl \[1\]", ""))
seen, rest = run(NPM + lines((r"sind frei: 3000, 3001, 3002.*die Anwendung\? \[3000\]", ""), (r"das Kundenportal\? \[3001\]", "")) + FIRMA + lines(
    ("Jede Nacht", ""), (r"https://service\.example\.org → 172\.17\.0\.1:3000 .*https://portal\.example\.org → 172\.17\.0\.1:3001", "")), True, npm="1")
expect("Text: hinter dem Proxy Manager in Docker", seen, rest, "ERGEBNIS|proxy|service.example.org|3000|")
expect("Text: Kundenportal auf eigenem Port", seen, rest, "PORTAL|portal.example.org|3001|172.17.0.1|")

# Belegte Ports fehlen in der Liste; falsche, belegte und doppelte Eingaben werden erneut gefragt
seen, rest = run(NPM + lines((r"sind frei: 3002, 3003, 3005.*\[3002\]", "abc"), ("1 bis 65535", "5432"), (r"5432 ist belegt \(nginx\)\. Frei und empfohlen: 5433", "3003"),
    (r"das Kundenportal\? \[3005\]", "3003"), (r"nimmt schon die Anwendung\. Frei und empfohlen: 3005", "")) + FIRMA + ENDE, True, "3000 3001 3004 5432", npm="1")
expect("Text: belegte Ports", seen, rest, "ERGEBNIS|proxy|service.example.org|3003|")
expect("Text: belegte Ports, Kundenportal", seen, rest, "PORTAL|portal.example.org|3005|172.17.0.1|")

seen, rest = run(lines(("Auswahl", "1"), ("Domain der Anwendung", "example.org"), (r"\[portal\.example\.org\]", "example.org"), ("eigene Domain", "kunden.example.org"),
    (r"Wo läuft.*Auswahl \[2\]", "3"), (r"\[3000\]", ""), (r"\[3001\]", "")) + FIRMA + lines(("Jede Nacht", "nein"), (r"192\.0\.2\.10:3000", "nein"), ("Noch einmal von vorn", "ja"),
    (r"Auswahl \[1\]", ""), (r"\[example\.org\]", ""), (r"\[kunden\.example\.org\]", ""), (r"Auswahl \[3\]", "2"), (r"\[3000\]", ""), (r"\[3001\]", ""),
    ("Name der Firma", ""), ("Nachname", ""), ("zum Anmelden", ""), ("Jede Nacht", ""), (r"127\.0\.0\.1:3001", "")), True)
expect("Text: zurück und ändern, Eingaben bleiben vorbelegt", seen, rest, 'ERGEBNIS|proxy|example.org|3000|Muster & Söhne "IT"|Kim Beispiel|kim@example.org|1|')
expect("Text: Proxy ohne Docker", seen, rest, "PORTAL|kunden.example.org|3001|127.0.0.1|")

LOKAL = lines(("Auswahl", "3"), (r"\[3000\]", ""), (r"\[3001\]", ""))
seen, rest = run(LOKAL + FIRMA + ENDE, True)
expect("Text: Ausprobieren", seen, rest, "ERGEBNIS|local||3000|")
expect("Text: Ausprobieren, Kundenportal", seen, rest, "PORTAL||3001||")
seen, rest = run(LOKAL + FIRMA + lines(("Jede Nacht", "ja"), ("Jetzt installieren", "nein"), ("Noch einmal von vorn", "nein")), True)
expect("Text: Abbruch richtet nichts ein", seen, rest, "ABGEBROCHEN: Abgebrochen. Es wurde nichts eingerichtet.")

ROUTER = lines(("Auswahl", "2"), (r"Port 80 ist belegt \(nginx\).*Ports 8081 und 443", "3"), ("Port 80 ist belegt.*Ports 8081 und 443", "2"), ("Domain der Anwendung", "service.nordlicht.invalid"), ("DNS-Eintrag", "ja"), ("Kundenportals", ""), ("DNS-Eintrag", "ja"))
seen, rest = run(ROUTER + FIRMA + lines(("Jede Nacht", "ja"), ("Port 80 auf 8081 und 443 auf 443", "ja")), True, "80 8080")
expect("Text: andere Ports mit Weiterleitung", seen, rest, "PORTS|8081|443|1|")

if shutil.which("whiptail"):
    WER = [("Name der Firma", "Testfirma\r"), ("Nachname", "Kim Beispiel\r"), ("zum Anmelden", "kim@example.org\r"), ("Jede Nacht", "\r"), ("Jetzt installieren", "\r")]
    seen, rest = run([("Wie soll", "\r"), ("Domain der Anwendung", "service.example.org\r"), ("Domain des Kundenportals", "\r"), ("Container npm-app", "\r"), ("Port für die Anwendung", "\r"), ("Port für das Kundenportal", "\r")] + WER, False, "80 443 3000", npm="1")
    expect("Dialoge: hinter dem Proxy Manager", seen, rest, "ERGEBNIS|proxy|service.example.org|3001|")
    expect("Dialoge: Kundenportal", seen, rest, "PORTAL|portal.example.org|3002|172.17.0.1|")
    seen, rest = run([("Wie soll", "\x1bOB\x1bOB\r"), ("Port für die Anwendung", "\r"), ("Port für das Kundenportal", "\r")] + WER, False)
    expect("Dialoge: Ausprobieren", seen, rest, "ERGEBNIS|local||3000|Testfirma|Kim Beispiel|kim@example.org|1|")
    seen, rest = run([("Wie soll", "\t\t\r")], False)
    expect("Dialoge: Abbrechen", seen, rest, "ABGEBROCHEN: Abgebrochen. Es wurde nichts eingerichtet.")
    if subprocess.run(["sudo", "-n", "true"], capture_output=True).returncode == 0:
        # sudo reicht hier von sich aus keine Tasten weiter; so stand der Assistent einmal unbedienbar auf der Konsole
        seen, rest = run([("Wie soll", "\x1b[B\x1b[B\t\r"), ("Port für die Anwendung", "\r"), ("Port für das Kundenportal", "\r")] + WER, False, sudo=True)
        expect("Dialoge über curl | sudo bash", seen, rest, "ERGEBNIS|local||3000|Testfirma|Kim Beispiel|kim@example.org|1|")
        seen, rest = run(LOKAL + FIRMA + ENDE, True, sudo=True)
        expect("Text über curl | sudo bash", seen, rest, "ERGEBNIS|local||3000|")
    else:
        print("übersprungen: sudo ohne Passwort geht hier nicht")
else:
    print("übersprungen: whiptail ist nicht installiert")


def ports(command):
    return subprocess.run(["bash", "-euo", "pipefail", "-c", '. "$1/infra/ports.sh"; ' + command, "test", ROOT], capture_output=True, text=True)


# Die Erkennung selbst mit echten Anschlüssen: auch auf Adressen, die nicht 127.0.0.1 sind, und nur auf Wunsch UDP
for title, family, kind, address in (("127.0.0.2", socket.AF_INET, socket.SOCK_STREAM, "127.0.0.2"), ("IPv6", socket.AF_INET6, socket.SOCK_STREAM, "::1"), ("UDP", socket.AF_INET, socket.SOCK_DGRAM, "0.0.0.0")):
    try:
        s = socket.socket(family, kind)
        s.bind((address, 0))
    except OSError:
        print(f"übersprungen: {title} gibt es hier nicht")
        continue
    with s:
        if kind == socket.SOCK_STREAM:
            s.listen()
        port = s.getsockname()[1]
        udp = "udp" if kind == socket.SOCK_DGRAM else ""
        found = ports(f"port_busy {port} {udp}").returncode == 0
        free = ports(f"port_free {port} {udp}").stdout
        ignored = kind == socket.SOCK_STREAM or ports(f"port_busy {port}").returncode != 0
    if not found or not free.isdigit() or int(free) <= port or not ignored or ports(f"port_busy {port} {udp}").returncode == 0:
        sys.exit(f"TEST FEHLGESCHLAGEN: Belegung erkennen, {title}: belegt={found}, frei={free}")
    print(f"ok: Belegung erkennen, {title}")
for value, good in (("1", True), ("65535", True), ("0", False), ("65536", False), ("080", False), ("3000x", False), ("", False)):
    if (ports(f"port_valid '{value}'").returncode == 0) != good:
        sys.exit(f"TEST FEHLGESCHLAGEN: Port {value!r}")
print("ok: gültige Ports")


def install(*args):
    """./nexora install ohne Rückfragen gegen ein Docker, das nur Auskunft gibt: endet spätestens beim Bauen. Ergebnis: Ausgabe und infra/.env"""
    with tempfile.TemporaryDirectory() as work:
        os.makedirs(f"{work}/bin")
        shutil.copytree(f"{ROOT}/infra", f"{work}/app/infra", ignore=shutil.ignore_patterns(".env", "backups", "offsite"))
        shutil.copy(f"{ROOT}/nexora", f"{work}/app/nexora")
        with open(f"{work}/bin/docker", "w") as f:
            f.write('#!/bin/sh\ncase "$*" in "compose version --short") echo 2.30.0 ;; info*) echo / ;; ps*) ;; *) exit 1 ;; esac\n')
        os.chmod(f"{work}/bin/docker", 0o755)
        done = subprocess.run([f"{work}/app/nexora", "install", *args, "--yes"], capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=60,
            env={**os.environ, "PATH": f"{work}/bin:{os.environ['PATH']}", "NEXORA_MIN_FREE_MB": "1"})
        env = open(f"{work}/app/infra/.env").read() if os.path.exists(f"{work}/app/infra/.env") else ""
        return done.returncode, done.stdout + done.stderr, env


def held(port):
    """Belegt den Port selbst; ist er es schon, umso besser"""
    s = socket.socket()
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        s.bind(("0.0.0.0", port))
        s.listen()
    except OSError:
        pass
    return s


with held(3000):
    code, text, env = install("--local")
    port = re.search(r"Die Anwendung nimmt den nächsten freien: (\d+)", text)
    portal = re.search(r"PORTAL_PORT=(\d+)", env)
    if not port or not portal or not 3000 < int(port[1]) < int(portal[1]) or f"APP_PORT={port[1]}\n" not in env or f"PUBLIC_URL=http://localhost:{port[1]}\n" not in env or f"PORTAL_URL=http://localhost:{portal[1]}\n" not in env:
        sys.exit(f"TEST FEHLGESCHLAGEN: ohne Rückfragen den freien Port nehmen\n{text}")
    print("ok: ohne Rückfragen, freier Port wird genommen und genannt")
    code, text, env = install("--behind-proxy", "https://service.example.org/", "--portal-domain", "portal.example.org", "--port", "3990", "--bind", "0.0.0.0")
    if any(f"{line}\n" not in env for line in ("DOMAIN=service.example.org", "PORTAL_URL=https://portal.example.org", "APP_PORT=3990", "PORTAL_PORT=3991", "APP_BIND=0.0.0.0")):
        sys.exit(f"TEST FEHLGESCHLAGEN: hinter Proxy ohne Rückfragen\n{text}\n{env}")
    code, text, env = install("--behind-proxy", "service.example.org", "--port", "3990")
    if "PORTAL_" in env or "APP_BIND=127.0.0.1\n" not in env:
        sys.exit(f"TEST FEHLGESCHLAGEN: ohne Portaldomain bleibt das Portal unter /portal/\n{text}\n{env}")
    print("ok: ohne Rückfragen, hinter einem Proxy mit und ohne Portaldomain")
    code, text, env = install("--domain", "service.example.org", "--portal-domain", "portal.example.org", "--http-port", "3988", "--https-port", "3989")
    if any(f"{line}\n" not in env for line in ("PORTAL_DOMAIN=portal.example.org", "PORTAL_URL=https://portal.example.org:3989")) or "PORTAL_PORT" in env:
        sys.exit(f"TEST FEHLGESCHLAGEN: eigene Domain ohne Proxy\n{text}\n{env}")
    print("ok: ohne Rückfragen, eigene Domain für das Portal ohne Proxy")
    listed = subprocess.run([f"{ROOT}/nexora", "ports"], capture_output=True, text=True).stdout
    if not re.search(r"^  3000\b", listed, re.M) or not re.search(r"^Frei zum Beispiel: \d+, \d+", listed, re.M) or re.search(r"Frei.*\b3000\b", listed):
        sys.exit(f"TEST FEHLGESCHLAGEN: nexora ports\n{listed}")
    print("ok: nexora ports")
    for args, code_wanted, message in (
        (["--behind-proxy", "a.example.org", "--portal-domain", "a.example.org"], 2, "eigene Domain"),
        (["--local", "--port", "3990", "--portal-port", "3990"], 2, "verschiedene Ports"),
        (["--local", "--portal-domain", "portal.example.org"], 2, "gehört zu --domain"),
        (["--local", "--port", "3000"], 3, r"Port 3000 ist belegt.*--port \d+"),
        (["--local", "--port", "70000"], 2, "Ungültiger Port: 70000"),
        (["--domain", "service.example.org", "--http-port", "65321", "--https-port", "3000"], 3, r"Port 3000 ist belegt.*--behind-proxy service\.example\.org --port \d+"),
    ):
        code, text, env = install(*args)
        if code != code_wanted or not re.search(message, text) or env:
            sys.exit(f"TEST FEHLGESCHLAGEN: {args}: {code}\n{text}")
        print(f"ok: ohne Rückfragen, {' '.join(args)}")
