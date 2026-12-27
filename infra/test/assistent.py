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
import sys
import time

ROOT = os.path.realpath(os.path.join(os.path.dirname(__file__), "..", ".."))
RUN = r"""
set -euo pipefail
die() { shift; echo "ABGEBROCHEN: $*"; exit 1; }
self() { printf nexora; }
new_mode="" domain="" app_port="" tenant="" owner="" email="" skip_tenant=0 autobackup=""
. "$1/infra/assistent.sh"
assistant
printf 'ERGEBNIS|%s|%s|%s|%s|%s|%s|%s|\n' "$new_mode" "$domain" "$app_port" "$tenant" "$owner" "$email" "$autobackup"
"""


def run(answers, plain):
    """answers: Liste aus (Muster im Bild, Eingabe)"""
    pid, fd = pty.fork()
    if pid == 0:
        os.environ.update(NEXORA_PLAIN="1" if plain else "0", TERM="xterm", LINES="30", COLUMNS="100", LC_ALL="C.UTF-8")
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

seen, rest = run(lines(("Auswahl", "2"), ("Unter welcher Domain", "service.example.org")) + FIRMA + lines(
    ("Jede Nacht", "nein"), ("Jetzt installieren", "nein"), ("Noch einmal von vorn", "ja"), (r"Auswahl \[2\]", "3"),
    ("Name der Firma", ""), ("Nachname", ""), ("zum Anmelden", ""), ("Jede Nacht", ""), ("Jetzt installieren", "")), True)
expect("Text: zurück und ändern, Eingaben bleiben vorbelegt", seen, rest, 'ERGEBNIS|local|service.example.org|3000|Muster & Söhne "IT"|Kim Beispiel|kim@example.org|1|')

seen, rest = run([("Auswahl", "3\n")] + FIRMA + lines(("Jede Nacht", "ja"), ("Jetzt installieren", "nein"), ("Noch einmal von vorn", "nein")), True)
expect("Text: Abbruch richtet nichts ein", seen, rest, "ABGEBROCHEN: Abgebrochen. Es wurde nichts eingerichtet.")

if shutil.which("whiptail"):
    seen, rest = run([("Wie soll", "\x1bOB\x1bOB\r"), ("Name der Firma", "Testfirma\r"), ("Nachname", "Kim Beispiel\r"), ("zum Anmelden", "kim@example.org\r"), ("Jede Nacht", "\r"), ("Jetzt installieren", "\r")], False)
    expect("Dialoge: Ausprobieren", seen, rest, "ERGEBNIS|local||3000|Testfirma|Kim Beispiel|kim@example.org|1|")
    seen, rest = run([("Wie soll", "\t\t\r")], False)
    expect("Dialoge: Abbrechen", seen, rest, "ABGEBROCHEN: Abgebrochen. Es wurde nichts eingerichtet.")
else:
    print("übersprungen: whiptail ist nicht installiert")
