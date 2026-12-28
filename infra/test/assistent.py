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
new_mode="" domain="" app_port="" tenant="" owner="" email="" skip_tenant=0 autobackup="" http_port="" https_port="" forwarded=0
. "$1/infra/ports.sh"
. "$1/infra/assistent.sh"
# Belegt ist, was der Test vorgibt, unabhängig vom Rechner
port_busy() { case " $BUSY " in *" $1 "*) return 0 ;; *) return 1 ;; esac; }
port_owner() { printf ' (nginx)'; }
assistant
printf 'ERGEBNIS|%s|%s|%s|%s|%s|%s|%s|\n' "$new_mode" "$domain" "$app_port" "$tenant" "$owner" "$email" "$autobackup"
printf 'PORTS|%s|%s|%s|\n' "$http_port" "$https_port" "$forwarded"
"""


def run(answers, plain, busy=""):
    """answers: Liste aus (Muster im Bild, Eingabe)"""
    pid, fd = pty.fork()
    if pid == 0:
        os.environ.update(BUSY=busy, NEXORA_PLAIN="1" if plain else "0", TERM="xterm", LINES="30", COLUMNS="100", LC_ALL="C.UTF-8")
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

seen, rest = run(lines(
    ("Auswahl", "9"), ("von 1 bis 3", "1"), ("Unter welcher Domain", "falsch"), ("keine vollständige Domain", "https://service.nordlicht.invalid/x"),
    ("DNS-Eintrag", "ja"), ("Name der Firma", ""), ("Bitte einen Namen", 'Muster & Söhne "IT"'), ("Nachname", "Kim Beispiel"), ("zum Anmelden", "kim"),
    ("keine vollständige E-Mail", "kim@example.org"), ("Jede Nacht", "ja"), ("Jetzt installieren", "ja")), True)
expect("Text: Domain, Falscheingaben werden erneut gefragt", seen, rest, 'ERGEBNIS|domain|service.nordlicht.invalid||Muster & Söhne "IT"|Kim Beispiel|kim@example.org|1|')

seen, rest = run(lines(("Auswahl", "2"), ("Unter welcher Domain", "service.example.org"), ("Port 3000 ist frei", "")) + FIRMA + lines(
    ("Jede Nacht", "nein"), ("Jetzt installieren", "nein"), ("Noch einmal von vorn", "ja"), (r"Auswahl \[2\]", "3"), (r"\[3000\]", ""),
    ("Name der Firma", ""), ("Nachname", ""), ("zum Anmelden", ""), ("Jede Nacht", ""), ("Jetzt installieren", "")), True)
expect("Text: zurück und ändern, Eingaben bleiben vorbelegt", seen, rest, 'ERGEBNIS|local|service.example.org|3000|Muster & Söhne "IT"|Kim Beispiel|kim@example.org|1|')

seen, rest = run(lines(("Auswahl", "3"), ("Welchen Port", "")) + FIRMA + lines(("Jede Nacht", "ja"), ("Jetzt installieren", "nein"), ("Noch einmal von vorn", "nein")), True)
expect("Text: Abbruch richtet nichts ein", seen, rest, "ABGEBROCHEN: Abgebrochen. Es wurde nichts eingerichtet.")

# Belegte Ports: der nächste freie ist vorgeschlagen, falsche Eingaben werden erneut gefragt
seen, rest = run(lines(("Auswahl", "3"), (r"3000 ist belegt \(nginx\)\. Frei und empfohlen: 3002\..*\[3002\]", "abc"), ("1 bis 65535", "5432"),
    (r"5432 ist belegt.*empfohlen: 5433", "")) + FIRMA + lines(("Jede Nacht", "ja"), ("Jetzt installieren", "ja")), True, "3000 3001 5432")
expect("Text: belegter Port, freier wird empfohlen", seen, rest, 'ERGEBNIS|local||5433|')

seen, rest = run(lines(("Auswahl", "1"), (r"Port 80 ist belegt \(nginx\)\. Port 443 ist belegt.*Auswahl \[1\]", ""), ("Unter welcher Domain", "service.example.org"),
    ("Port 3000 ist frei", "")) + FIRMA + lines(("Jede Nacht", "ja"), ("Ihr Webserver leitet an 127.0.0.1:3000", "ja")), True, "80 443")
expect("Text: 80 und 443 belegt, dahinter betreiben", seen, rest, "ERGEBNIS|proxy|service.example.org|3000|")

ROUTER = lines(("Auswahl", "1"), ("Port 80 ist belegt.*Ports 8081 und 443", "3"), ("Port 80 ist belegt.*Ports 8081 und 443", "2"), ("Unter welcher Domain", "service.nordlicht.invalid"), ("DNS-Eintrag", "ja"))
seen, rest = run(ROUTER + FIRMA + lines(("Jede Nacht", "ja"), ("Port 80 auf 8081 und 443 auf 443", "ja")), True, "80 8080")
expect("Text: andere Ports mit Weiterleitung", seen, rest, "PORTS|8081|443|1|")

if shutil.which("whiptail"):
    seen, rest = run([("Wie soll", "\r"), (r"nginx.*Was soll", "\r"), ("Unter welcher Domain", "service.example.org\r"), ("Welchen Port", "\r"), ("Name der Firma", "Testfirma\r"), ("Nachname", "Kim Beispiel\r"),
        ("zum Anmelden", "kim@example.org\r"), ("Jede Nacht", "\r"), ("Jetzt installieren", "\r")], False, "80 443 3000")
    expect("Dialoge: 80 und 443 belegt", seen, rest, "ERGEBNIS|proxy|service.example.org|3001|")
    seen, rest = run([("Wie soll", "\x1bOB\x1bOB\r"), ("Welchen Port", "\r"), ("Name der Firma", "Testfirma\r"), ("Nachname", "Kim Beispiel\r"), ("zum Anmelden", "kim@example.org\r"), ("Jede Nacht", "\r"), ("Jetzt installieren", "\r")], False)
    expect("Dialoge: Ausprobieren", seen, rest, "ERGEBNIS|local||3000|Testfirma|Kim Beispiel|kim@example.org|1|")
    seen, rest = run([("Wie soll", "\t\t\r")], False)
    expect("Dialoge: Abbrechen", seen, rest, "ABGEBROCHEN: Abgebrochen. Es wurde nichts eingerichtet.")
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


with held(3000), held(443):
    code, text, env = install("--local")
    port = re.search(r"Verwendet wird der nächste freie: (\d+)", text)
    if not port or int(port[1]) <= 3000 or f"APP_PORT={port[1]}\n" not in env or f"PUBLIC_URL=http://localhost:{port[1]}\n" not in env:
        sys.exit(f"TEST FEHLGESCHLAGEN: ohne Rückfragen den freien Port nehmen\n{text}")
    print("ok: ohne Rückfragen, freier Port wird genommen und genannt")
    for args, code_wanted, message in (
        (["--local", "--port", "3000"], 3, r"Port 3000 ist belegt.*--port \d+"),
        (["--local", "--port", "70000"], 2, "Ungültiger Port: 70000"),
        (["--domain", "service.example.org", "--http-port", "65321"], 3, r"Port 443 ist belegt.*--behind-proxy service\.example\.org --port \d+"),
    ):
        code, text, env = install(*args)
        if code != code_wanted or not re.search(message, text) or env:
            sys.exit(f"TEST FEHLGESCHLAGEN: {args}: {code}\n{text}")
        print(f"ok: ohne Rückfragen, {' '.join(args)}")
